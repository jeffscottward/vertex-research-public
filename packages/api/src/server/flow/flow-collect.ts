// What: one flow.collect run orchestrator. Composes modular source collectors (ticks, tape, depth,
// options, GEX, net drift, market premium, whale open interest) with Effect-TS step isolation and
// retention pruning.
// Research only: nothing here places, changes or cancels orders. Doc: docs/vertex-rebuild/flow-pipeline.md.
import type {
  FlowPruneTable,
  FlowRepository,
  FlowSampleRecord,
} from "@darkfactory/db/server";
import { Effect } from "effect";

import {
  FLOW_OPTION_PRINT_SYMBOLS,
  FLOW_STORAGE_FAILURE_PREFIX,
  type FlowCollectOutput,
  type FlowCollectParsedInput,
  type FlowGroupId,
  type FlowOptionPrintSymbol,
  type FlowSource,
  type FlowSymbol,
} from "../../contracts/flow.ts";
import {
  FLOW_INSTRUMENTS,
  FLOW_OPTION_STREAMS,
  type FlowGroup,
  type FlowInstrument,
  type FlowOptionStream,
  isFlowSymbol,
} from "../../flow/flow-features.ts";
import { isolateStepEffect } from "../effect-pipeline.ts";
import { collectGex, collectNetDrift } from "../flow-collect/analytics.ts";
import { collectDepth } from "../flow-collect/depth.ts";
import { collectOptions, optionTurn } from "../flow-collect/options.ts";
import {
  type Attempt,
  FLOW_DUE_SECONDS,
  FLOW_GEX_REQUESTS_PER_RUN,
  FLOW_IBKR_LIMIT,
  FLOW_NET_DRIFT_REQUESTS_PER_SYMBOL,
  FLOW_OPTION_RUN_PAGES_MAX,
  FLOW_QUANTDATA_CALLER_RESERVE,
  FLOW_QUANTDATA_SOURCE_MAX,
  FLOW_RETENTION_DAYS,
  FLOW_TAPE_DUE_SECONDS,
  FLOW_WHALE_OI_REQUESTS,
  type FlowCollectDeps,
  FlowStorageError,
  notDue,
  type Run,
  type RunState,
  sampleKey,
  secondsSince,
  storageTagged,
} from "../flow-collect/shared.ts";
import { collectTape } from "../flow-collect/tape.ts";
import { collectTicks } from "../flow-collect/ticks.ts";
import { collectMarketPremium } from "./flow-market-premium-collect.ts";
import { flowSessionDate, flowSessionOpen } from "./flow-snapshot.ts";
import { collectWhaleOpenInterest } from "./flow-whale-oi-collect.ts";

/**
 * QuantData worst case of one run: the larger net drift group, the larger option-print parity turn
 * (even vs odd), one GEX estimate, one market premium request and the whale contracts of one run.
 */
export const flowQuantDataRunWorstCase = (
  instruments: Readonly<Record<FlowSymbol, FlowInstrument>>,
  groups: Readonly<Record<FlowGroupId, FlowGroup>>,
  optionStreams: Readonly<
    Record<FlowOptionPrintSymbol, FlowOptionStream>
  > = FLOW_OPTION_STREAMS
): number => {
  const list = Object.values(instruments);
  const netDriftPerGroup = Object.keys(groups).map(
    (group) =>
      list.filter(
        (instrument) =>
          instrument.group === group && instrument.sources.includes("net_drift")
      ).length
  );
  const streams = Object.values(optionStreams);
  const evenStreams = streams.filter(
    (stream) => stream.parity === "even"
  ).length;
  const oddStreams = streams.filter((stream) => stream.parity === "odd").length;
  return (
    Math.max(0, ...netDriftPerGroup) * FLOW_NET_DRIFT_REQUESTS_PER_SYMBOL +
    Math.max(evenStreams, oddStreams) * FLOW_OPTION_RUN_PAGES_MAX +
    FLOW_GEX_REQUESTS_PER_RUN +
    1 +
    FLOW_WHALE_OI_REQUESTS
  );
};

// Net drift first (its cadence is per minute); depth before GEX, so the ES − SPX basis can use this
// run's book. Market premium and the whale contracts last: they use the starts the other sources
// left free.
const SOURCE_ORDER: readonly FlowSource[] = [
  "net_drift",
  "depth",
  "ticks",
  "options",
  "gex",
  "market_premium",
  "whale_oi",
];

type NonOptionFlowSource = Exclude<FlowSource, "options">;

const COLLECTORS: Readonly<
  Record<
    NonOptionFlowSource,
    (state: RunState, instrument: FlowInstrument) => Promise<Attempt>
  >
> = {
  depth: collectDepth,
  gex: collectGex,
  market_premium: async (state) => ({
    ...(await collectMarketPremium({
      client: state.deps.quantData,
      dryRun: state.dryRun,
      now: state.deps.now,
      repository: state.deps.repository,
      seed: state.seed,
      sessionDate: flowSessionDate(state.deps.now),
    })),
    events: 0,
  }),
  net_drift: collectNetDrift,
  ticks: (state, instrument) =>
    instrument.ticks === "stream"
      ? collectTape(state, instrument)
      : collectTicks(state, instrument),
  whale_oi: (state) =>
    collectWhaleOpenInterest({
      client: state.deps.quantData,
      dryRun: state.dryRun,
      now: state.deps.now,
      repository: state.deps.repository,
      signal: state.deps.signal,
    }),
};

/** Seconds after the last attempt before a source of an instrument is due again. */
const dueSeconds = (instrument: FlowInstrument, source: FlowSource): number =>
  source === "ticks" && instrument.ticks === "stream"
    ? FLOW_TAPE_DUE_SECONDS
    : FLOW_DUE_SECONDS[source];

/** Why a source must wait for this run (GEX stagger, QuantData starts), or null. */
const runGate = (state: RunState, source: FlowSource): Attempt | null => {
  if (source === "gex" && state.gexDone)
    return notDue("staggered: GEX ran for another symbol in this run");
  const needed = FLOW_QUANTDATA_SOURCE_MAX[source];
  const client = state.deps.quantData;
  if (needed === undefined || client === null) return null;
  const free = client.freeStarts();
  if (free >= needed) return null;
  return notDue(
    `budget: ${free} QuantData starts free beyond the reserve of ${FLOW_QUANTDATA_CALLER_RESERVE}, ${needed} needed`
  );
};

const attempt = async (
  state: RunState,
  instrument: FlowInstrument,
  source: NonOptionFlowSource
): Promise<Attempt> => {
  const open =
    state.seed || flowSessionOpen(source, instrument.symbol, state.deps.now);
  if (!state.seed) {
    if (!open) return notDue("market closed");
    const age = secondsSince(
      state,
      state.last.get(sampleKey(instrument.symbol, source))
    );
    if (age < dueSeconds(instrument, source))
      return notDue(`not due (last attempt ${Math.round(age)} s ago)`);
  }
  const held = runGate(state, source);
  if (held !== null) return held;
  if (source === "gex") state.gexDone = true;
  return await COLLECTORS[source](state, instrument);
};

const attemptOptions = async (
  state: RunState,
  stream: FlowOptionStream
): Promise<Attempt> => {
  const open =
    state.seed || flowSessionOpen("options", stream.symbol, state.deps.now);
  if (!state.seed) {
    // Live options runs follow even/odd parity; post-close gap draining (!open) checks stored
    // gaps first so empty symbols still report "market closed", then enforces parity in
    // collectOptions so at most 3 option streams ever run in one tick.
    if (open && !optionTurn(stream, state.deps.now))
      return notDue(
        `staggered: ${stream.optionsTicker} options runs on ${stream.parity} minutes`
      );
    const age = secondsSince(
      state,
      state.last.get(sampleKey(stream.symbol, "options"))
    );
    if (age < FLOW_DUE_SECONDS.options)
      return notDue(`not due (last attempt ${Math.round(age)} s ago)`);
  }
  const held = runGate(state, "options");
  if (held !== null) return held;
  return await collectOptions(state, stream, open);
};

/** Per symbol and source: the newest stored sample (last) and the newest ok sample (lastOk). */
const lastAttempts = async (
  repository: FlowRepository,
  symbols: readonly FlowOptionPrintSymbol[]
): Promise<
  Readonly<{ last: Map<string, Date>; lastOk: Map<string, Date> }>
> => {
  const last = new Map<string, Date>();
  const lastOk = new Map<string, Date>();
  for (const symbol of symbols) {
    const { latest, latestOk } = isFlowSymbol(symbol)
      ? await repository.latestSamples(symbol)
      : await repository.latestSamples(symbol, ["options"]);
    for (const sample of latest)
      last.set(sampleKey(symbol, sample.source), sample.at);
    for (const sample of latestOk)
      lastOk.set(sampleKey(symbol, sample.source), sample.at);
  }
  return { last, lastOk };
};

const recordSample = async (
  state: RunState,
  symbol: FlowOptionPrintSymbol,
  source: FlowSource,
  result: Attempt
): Promise<void> => {
  if (state.dryRun || !result.record) return;
  const sample: FlowSampleRecord = {
    at: state.deps.now,
    items: result.items,
    message: result.message,
    source,
    status: result.status,
    symbol,
  };
  try {
    await state.deps.repository.recordSample(sample);
  } catch {
    // The run entry still reports the attempt; the next run retries the source.
  }
};

/** An error of one source becomes its sample; the run goes on with the next source. */
const isolated = (run: () => Promise<Attempt>): Promise<Attempt> =>
  Effect.runPromise(
    isolateStepEffect(run, (error) => ({
      events: 0,
      items: 0,
      message:
        error instanceof FlowStorageError
          ? `${FLOW_STORAGE_FAILURE_PREFIX} (${error.causeName})`
          : `collector failed (${error instanceof Error ? error.name : typeof error})`,
      record: true,
      status: "unavailable",
    }))
  );

const pruneIfDue = async (state: RunState): Promise<number> => {
  const { now, repository } = state.deps;
  if (state.dryRun || !state.deps.pruneDue || state.deps.signal?.aborted)
    return 0;
  const cutoff = (table: FlowPruneTable): Date =>
    new Date(now.getTime() - FLOW_RETENTION_DAYS[table] * 86_400_000);
  return await repository.prune({
    flow_book: cutoff("flow_book"),
    flow_book_snapshots: cutoff("flow_book_snapshots"),
    flow_events: cutoff("flow_events"),
    flow_gex: cutoff("flow_gex"),
    flow_large_trades: cutoff("flow_large_trades"),
    flow_minutes: cutoff("flow_minutes"),
    flow_net_drift: cutoff("flow_net_drift"),
    flow_option_gaps: cutoff("flow_option_gaps"),
    flow_option_prints: cutoff("flow_option_prints"),
    flow_samples: cutoff("flow_samples"),
    flow_tape_second_bubbles: cutoff("flow_tape_second_bubbles"),
  });
};

export const runFlowCollect = async (
  input: FlowCollectParsedInput,
  deps: FlowCollectDeps
): Promise<FlowCollectOutput> => {
  const requested = input.symbols ?? [...FLOW_OPTION_PRINT_SYMBOLS];
  const flowSymbols = requested.filter(isFlowSymbol);
  const { last, lastOk } = await lastAttempts(
    deps.repository,
    FLOW_OPTION_PRINT_SYMBOLS
  );
  const state: RunState = {
    deps: { ...deps, repository: storageTagged(deps.repository) },
    dryRun: input.dryRun,
    gexDone: false,
    last,
    lastOk,
    pacing: undefined,
    prices: new Map(),
    seed: input.seed,
    streamedSnapshots: new Map(),
  };
  const runs: Run[] = [];
  for (const source of SOURCE_ORDER) {
    if (deps.signal?.aborted) break;
    if (source === "options") {
      for (const symbol of requested) {
        if (deps.signal?.aborted) break;
        const result = await isolated(() =>
          attemptOptions(state, FLOW_OPTION_STREAMS[symbol])
        );
        await recordSample(state, symbol, "options", result);
        runs.push({
          events: result.events,
          items: result.items,
          message: result.message,
          source: "options",
          status: result.status,
          symbol,
        });
      }
      continue;
    }
    for (const symbol of flowSymbols) {
      if (deps.signal?.aborted) break;
      if (!FLOW_INSTRUMENTS[symbol].sources.includes(source)) continue;
      const result = await isolated(() =>
        attempt(state, FLOW_INSTRUMENTS[symbol], source)
      );
      await recordSample(state, symbol, source, result);
      runs.push({
        events: result.events,
        items: result.items,
        message: result.message,
        source,
        status: result.status,
        symbol,
      });
    }
  }
  const pruned = await pruneIfDue(state);
  return {
    at: deps.now.toISOString(),
    budget: {
      ibkrLimit: FLOW_IBKR_LIMIT,
      ibkrRecent: state.pacing?.recentRequests ?? null,
      quantDataFree: deps.quantData?.freeStarts() ?? null,
      quantDataReserve: FLOW_QUANTDATA_CALLER_RESERVE,
      runSeconds: Math.round(deps.elapsedMs() / 1000),
    },
    busy: false,
    dryRun: input.dryRun,
    pruned,
    runs,
  };
};
