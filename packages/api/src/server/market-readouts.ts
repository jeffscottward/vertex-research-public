import type { MarketDailyColumns } from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import type { MarketContextOutput } from "../contracts/market-context.ts";
import type { SpyGammaFlip } from "../contracts/market-readouts.ts";
import { computeMarketReadouts, type DailyCloses } from "../market-readouts.ts";
import { normalizeSpotVsFlip } from "../market-regime-rules.ts";
import type { ApiContext } from "./context.ts";
import type { LoopbackStatusOptions } from "./loopback-status.ts";
import { fetchMarketContext } from "./market-context.ts";
import { requireOperator } from "./operator-access.ts";

// Seasonal and volatility readouts (marketReadouts.get) for /markets. One read of the stored daily
// series VXN, QQQ and SPY (four years, so the 10% zigzag has history before 1 January) and one read
// of markets.json for the SPY gamma flip. A failed read marks only the readouts that need it as
// unavailable, with a fixed reason (never raw upstream text). It is a separate procedure from
// marketRegime.get on purpose: these are research readouts with evidence grades, not regime
// pillars. Research only: no order path. See docs/vertex-rebuild/market-readouts.md.

/** Calendar years of daily closes read before today. */
const HISTORY_YEARS = 4;
const SERIES_IDS = ["VXN", "QQQ", "SPY"] as const;

const NY_DATE = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "America/New_York",
  year: "numeric",
});

export type MarketReadoutsOptions = Readonly<{
  marketContext?: LoopbackStatusOptions;
  now?: () => Date;
}>;

let readoutOptions: MarketReadoutsOptions = {};
/** Replaces the markets.json fetch and clock seams (tests only). */
export const setMarketReadoutsOptionsForTesting = (
  next: MarketReadoutsOptions
): void => {
  readoutOptions = next;
};

const closesOf = (
  columns: MarketDailyColumns | undefined
): DailyCloses | null =>
  columns === undefined || columns.dates.length === 0
    ? null
    : { close: columns.close, dates: columns.dates };

const noFlip = (reason: string): SpyGammaFlip => ({
  asOf: null,
  flip: null,
  reason,
  spot: null,
  spotVsFlip: null,
  stale: false,
});

/** SPY spot vs the gamma flip from the newest markets.json; a reason instead when there is none. */
export const readSpyGammaFlip = async (
  base: string | null,
  options: LoopbackStatusOptions = {}
): Promise<SpyGammaFlip> => {
  if (base === null) return noFlip("Market context is not configured.");
  let context: MarketContextOutput;
  try {
    context = await fetchMarketContext(base, options);
  } catch {
    return noFlip("Market context read failed.");
  }
  const { gex } = context;
  if (gex === null) return noFlip("Market context has no gamma section.");
  const row = gex.index.find((item) => item.symbol === "SPY");
  if (row === undefined) return noFlip("Market context has no SPY gamma row.");
  const spotVsFlip = normalizeSpotVsFlip(row);
  return {
    asOf: gex.asOf,
    flip: row.flip,
    reason: spotVsFlip === null ? "SPY spot or gamma flip is missing." : null,
    spot: row.spot,
    spotVsFlip,
    stale: context.stale,
  };
};

const api = implement(appContract).$context<ApiContext>();

const get = api.marketReadouts.get
  .use(requireOperator)
  .handler(async ({ context }) => {
    const now = (readoutOptions.now ?? (() => new Date()))();
    const today = NY_DATE.format(now);
    const from = `${Number(today.slice(0, 4)) - HISTORY_YEARS}${today.slice(4)}`;
    const store = context.repositories.marketDailySeries;
    const [series, gammaFlip] = await Promise.all([
      store === undefined
        ? Promise.resolve("Daily series storage is not configured.")
        : store
            .loadSeries(SERIES_IDS, { from })
            .catch(() => "Daily series read failed."),
      readSpyGammaFlip(context.engineStatus ?? null, {
        now: () => now,
        ...readoutOptions.marketContext,
      }),
    ]);
    const loaded = typeof series === "string" ? null : series;
    return computeMarketReadouts(
      {
        gammaFlip,
        qqq: closesOf(loaded?.get("QQQ")),
        spy: closesOf(loaded?.get("SPY")),
        storeFailure: typeof series === "string" ? series : null,
        vxn: closesOf(loaded?.get("VXN")),
      },
      today,
      now
    );
  });

export const marketReadoutsRouter = { get };
