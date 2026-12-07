// What: GEX context and net-drift bucket collectors for flow.collect.
// Used by: packages/api/src/server/flow-collect.ts.
import {
  FLOW_EXPIRY_PARTS,
  FLOW_FILTER_PROFILE,
  type FlowExpiryPart,
  type FlowGroupId,
  type FlowIndexOptionTicker,
} from "../../contracts/flow.ts";
import type { OptionsAnalyticsOutput } from "../../contracts/options-analytics.ts";
import type { FlowInstrument } from "../../flow/flow-features.ts";
import {
  type FlowNetDriftBucket,
  type FlowNetDriftRow,
  netDriftRequest,
  newestBucketAt,
  parseNetDrift,
} from "../../flow/flow-net-drift.ts";
import { flowClockText, flowSessionDate } from "../flow/flow-snapshot.ts";
import type { QuantDataClient, QuantDataResult } from "../quantdata-client.ts";
import {
  type Attempt,
  failed,
  notDue,
  type RunState,
  secondsSince,
  store,
} from "./shared.ts";

type IvRegime = OptionsAnalyticsOutput["context"]["iv"]["regime"];

// Write direction of `flow_gex.iv_regime`, the one place: the stored word for
// `no_term_data` stays `unknown`, so a rollback reads every row.
const storedIvRegime = (
  regime: IvRegime
): Exclude<IvRegime, "no_term_data"> | "unknown" =>
  regime === "no_term_data" ? "unknown" : regime;

type GexBasis = Readonly<{ basis: number } | { basis: null; reason: string }>;

// Symbol price minus options-ticker spot, or which of the two inputs was missing.
const gexBasis = (
  state: RunState,
  instrument: FlowInstrument,
  spot: number | null
): GexBasis => {
  if (instrument.kind === "etf") return { basis: 0 };
  const price = state.prices.get(instrument.symbol);
  if (price === undefined)
    return {
      basis: null,
      reason: `no ${instrument.symbol} price in this run`,
    };
  if (spot === null)
    return {
      basis: null,
      reason: `QuantData sent no ${instrument.optionsTicker} spot`,
    };
  return { basis: price - spot };
};

export const collectGex = async (
  state: RunState,
  instrument: FlowInstrument
): Promise<Attempt> => {
  const { analytics } = state.deps;
  if (analytics === null) return notDue("QuantData not configured");
  let output: OptionsAnalyticsOutput;
  try {
    output = await analytics(instrument.optionsTicker);
  } catch (error) {
    return failed(error);
  }
  const { context, exposure } = output;
  // A GEX row is stored only with a sign: the stored regime is positive or negative.
  if (
    exposure.status !== "ok" ||
    (context.regime !== "positive" && context.regime !== "negative")
  )
    return {
      events: 0,
      items: 0,
      message:
        exposure.message ??
        (context.regime === "zero"
          ? "Not stored: net GEX is exactly 0 (no sign)"
          : "Not stored: no GEX estimate"),
      record: true,
      status: exposure.status === "unavailable" ? "unavailable" : "empty",
    };
  const gex = gexBasis(state, instrument, output.spot);
  const items = await store(
    state,
    [
      {
        at: state.deps.now,
        basis: gex.basis,
        callWall: context.levels.callWall,
        flip: context.levels.flip,
        ivRegime: storedIvRegime(context.iv.regime),
        kingNode: context.levels.kingNode,
        maxPain: exposure.maxPain,
        netDex: context.greeks.netDex,
        putWall: context.levels.putWall,
        regime: context.regime,
        spot: output.spot,
        symbol: instrument.symbol,
        ticker: instrument.optionsTicker,
        totalGex: exposure.totalGex,
        zeroDteShare: context.flow.zeroDteShare,
      },
    ],
    (rows) => state.deps.repository.insertGex(rows)
  );
  return {
    events: 0,
    items,
    message: `${context.regime} gamma${gex.basis === null ? `; basis not computed: ${gex.reason}` : ""}`,
    record: true,
    status: "ok",
  };
};

/** sp500 symbols read net drift on even minutes of the run time, nasdaq100 symbols on odd minutes. */
export const netDriftTurn = (group: FlowGroupId, now: Date): boolean =>
  Math.floor(now.getTime() / 60_000) % 2 === (group === "sp500" ? 0 : 1);

/** A net drift bucket is ok while its newest bucket started at most this long before now. */
const NET_DRIFT_OK_SECONDS = 300;

type NetDriftPart =
  | Readonly<{ ok: true; buckets: readonly FlowNetDriftBucket[] }>
  | Readonly<{ ok: false; reserved: boolean; text: string }>;

const netDriftPart = async (
  state: RunState,
  client: QuantDataClient,
  ticker: FlowIndexOptionTicker,
  part: FlowExpiryPart,
  sessionDate: string
): Promise<NetDriftPart> => {
  const result: QuantDataResult = await client.request(
    "netDrift",
    netDriftRequest(sessionDate, ticker, part),
    30_000
  );
  if (!result.ok) {
    const until = new Date(
      state.deps.now.getTime() +
        (result.retryAfterSeconds ?? client.cooldownSeconds()) * 1000
    );
    return {
      ok: false,
      reserved: result.reason === "reserved",
      text:
        result.reason === "rate_limited"
          ? `rate limited until ${flowClockText(until)} ET`
          : result.message,
    };
  }
  const parsed = parseNetDrift(result.data);
  return parsed.ok
    ? parsed
    : { ok: false, reserved: false, text: parsed.message };
};

const storeNetDrift = (
  state: RunState,
  ticker: FlowIndexOptionTicker,
  part: FlowExpiryPart,
  buckets: readonly FlowNetDriftBucket[]
): Promise<number> =>
  store(
    state,
    buckets.map(
      (bucket): FlowNetDriftRow => ({
        ...bucket,
        filterProfile: FLOW_FILTER_PROFILE,
        part,
        ticker,
      })
    ),
    (rows) => state.deps.repository.upsertNetDrift(rows)
  );

export const collectNetDrift = async (
  state: RunState,
  instrument: FlowInstrument
): Promise<Attempt> => {
  const { group } = instrument;
  if (!(state.seed || netDriftTurn(group, state.deps.now)))
    return notDue(
      `staggered: ${group} net drift runs on ${group === "sp500" ? "even" : "odd"} minutes`
    );
  const client = state.deps.quantData;
  if (client === null) return notDue("QuantData not configured");
  const ticker = instrument.optionsTicker;
  const sessionDate = flowSessionDate(state.deps.now);
  const [totalPart, zeroPart] = FLOW_EXPIRY_PARTS;
  const total = await netDriftPart(
    state,
    client,
    ticker,
    totalPart,
    sessionDate
  );
  if (!total.ok && total.reserved)
    return notDue("budget: QuantData starts kept free for other callers");
  if (!total.ok)
    return {
      events: 0,
      items: 0,
      message: total.text.slice(0, 300),
      record: true,
      status: "unavailable",
    };
  const zero = await netDriftPart(state, client, ticker, zeroPart, sessionDate);
  const items =
    (await storeNetDrift(state, ticker, totalPart, total.buckets)) +
    (zero.ok ? await storeNetDrift(state, ticker, zeroPart, zero.buckets) : 0);
  const zeroCount = zero.ok ? zero.buckets.length : 0;
  const newest = newestBucketAt(total.buckets);
  const head = `${ticker} total ${total.buckets.length} buckets, 0DTE ${zeroCount}`;
  const tail = zero.ok ? "" : `; 0DTE failed (${zero.text})`;
  if (newest === null)
    return {
      events: 0,
      items,
      message: `${head}, 2 requests${tail}`.slice(0, 300),
      record: true,
      status: "empty",
    };
  const fresh = secondsSince(state, newest) <= NET_DRIFT_OK_SECONDS;
  return {
    events: 0,
    items,
    message:
      `${head}, newest ${flowClockText(newest)} NY, 2 requests${tail}`.slice(
        0,
        300
      ),
    record: true,
    status: fresh ? "ok" : "empty",
  };
};
