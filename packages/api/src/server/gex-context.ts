import type {
  ExposureSection,
  FlowEvent,
  GexContext,
  GexContextFactor,
  GexProfilePoint,
  OptionsAnalyticsOutput,
} from "../contracts/options-analytics.ts";
import {
  expiryCloseMs,
  normalCdf,
  normalPdf,
  optionLambda,
} from "../options/options-chain-greeks.ts";
import { nyseSession } from "../strategy-dsl-compile.ts";
import {
  type ChainRow,
  daysUntil,
  type GammaModel,
  gammaModel,
} from "./options-analytics-engine.ts";

// GEX context: the caveats a reader (or a research agent) needs before trusting an
// estimated GEX number. Pure functions over the payloads options-analytics already
// fetched; no I/O. Black-Scholes with zero rate and dividend, like the GEX estimate.
// Sign convention everywhere: dealers are long calls and short puts.

const TRADING_DAYS = 252;
export const DAYS_PER_YEAR = 365;
// Flow bias needs this share of signed premium on one side.
const FLOW_BIAS_SHARE = 0.2;
// Front/back ATM IV ratio outside 0.95-1.05 is inverted or contango.
const IV_TERM_BAND = 0.05;
// The back point for the term regime: the first expiry at least this far out.
const IV_BACK_MIN_DTE = 25;
// Flip search: spot x (1 +/- FLIP_RANGE) in FLIP_STEPS steps.
export const FLIP_RANGE = 0.3;
export const FLIP_STEPS = 120;
const DAY_MS = 86_400_000;

type StrikeOi = Pick<
  ExposureSection["strikes"][number],
  "strike" | "callOpenInterest" | "putOpenInterest" | "gex"
>;

type SideGreeks = Readonly<{
  callPrice: number;
  gamma: number;
  delta: number;
  putPrice: number;
  vanna: number;
  charm: number;
}>;

// Call-side Greeks and zero-rate Black-Scholes call/put prices; the put shares gamma,
// vanna and charm, and put delta is call delta - 1. Charm is delta change per year.
export const callGreeks = (
  spot: number,
  strike: number,
  iv: number,
  years: number
): SideGreeks => {
  const volT = iv * Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + 0.5 * iv * iv * years) / volT;
  const d2 = d1 - volT;
  const density = normalPdf(d1);
  const nd1 = normalCdf(d1);
  const nd2 = normalCdf(d2);
  return {
    callPrice: Math.max(0, spot * nd1 - strike * nd2),
    charm: (density * d2) / (2 * years),
    delta: nd1,
    gamma: density / (spot * volT),
    putPrice: Math.max(0, strike * (1 - nd2) - spot * (1 - nd1)),
    vanna: (-density * d2) / iv,
  };
};

type DealerTotals = Readonly<{
  gex: number;
  dex: number;
  lambda: number | null;
  vanna: number;
  charm: number;
}>;

type PricedStrike = Readonly<{
  row: StrikeOi;
  callIv: number;
  putIv: number;
}>;

// Strikes with an IV on both sides; the IVs do not depend on spot, so the flip search
// looks them up once instead of once per trial spot.
const pricedStrikes = (
  strikes: readonly StrikeOi[],
  model: GammaModel
): PricedStrike[] =>
  strikes.flatMap((row) => {
    const callIv = model.ivAt(row.strike, "call");
    const putIv = model.ivAt(row.strike, "put");
    return callIv === null || putIv === null ? [] : [{ callIv, putIv, row }];
  });

const totalsAt = (
  priced: readonly PricedStrike[],
  years: number,
  spot: number
): DealerTotals => {
  let gex = 0;
  let dex = 0;
  let netDelta = 0;
  let totalPremium = 0;
  let vanna = 0;
  let charm = 0;
  for (const { row, callIv, putIv } of priced) {
    const call = callGreeks(spot, row.strike, callIv, years);
    const put = callGreeks(spot, row.strike, putIv, years);
    const calls = row.callOpenInterest * 100;
    const puts = row.putOpenInterest * 100;
    const cellNetDelta = calls * call.delta + puts * (put.delta - 1);
    gex += (calls * call.gamma - puts * put.gamma) * spot * spot * 0.01;
    // DEX is the vendor-standard net delta of open interest from the holders' side
    // (calls +, puts -: put delta = call delta - 1). It does not use the dealer sign:
    // under that assumption dealer delta would always be positive and say nothing.
    netDelta += cellNetDelta;
    dex += cellNetDelta * spot;
    totalPremium += calls * call.callPrice + puts * put.putPrice;
    vanna += (calls * call.vanna - puts * put.vanna) * spot * 0.01;
    charm += ((calls * call.charm - puts * put.charm) * spot) / DAYS_PER_YEAR;
  }
  return {
    charm,
    dex,
    gex,
    lambda: optionLambda(netDelta, spot, totalPremium),
    vanna,
  };
};

// Dealer totals at a hypothetical spot over the given strikes; null when no strike has IV.
export const dealerTotals = (
  strikes: readonly StrikeOi[],
  model: GammaModel,
  spot: number
): DealerTotals | null => {
  const priced = pricedStrikes(strikes, model);
  return priced.length === 0 ? null : totalsAt(priced, model.years, spot);
};

// Estimated net GEX across the +/-30% hypothetical spot sweep (121 steps).
// Empty when no strike has IV or spot is not positive.
export const gexProfile = (
  strikes: readonly StrikeOi[],
  model: GammaModel,
  spot: number
): GexProfilePoint[] => {
  if (!Number.isFinite(spot) || spot <= 0) return [];
  const priced = pricedStrikes(strikes, model);
  if (priced.length === 0) return [];
  const low = spot * (1 - FLIP_RANGE);
  const step = (spot * 2 * FLIP_RANGE) / FLIP_STEPS;
  const points: GexProfilePoint[] = [];
  for (let index = 0; index <= FLIP_STEPS; index += 1) {
    const at = low + step * index;
    points.push({ gex: totalsAt(priced, model.years, at).gex, spot: at });
  }
  return points;
};

// Spot where a GEX profile changes sign, nearest to spot (linear interpolation).
export const flipFromProfile = (
  profile: readonly GexProfilePoint[],
  spot: number
): number | null => {
  let best: number | null = null;
  let lastNonZero: GexProfilePoint | null = null;
  let zeroStart: number | null = null;
  let zeroEnd = 0;
  for (const point of profile) {
    if (point.gex === 0) {
      if (zeroStart === null) zeroStart = point.spot;
      zeroEnd = point.spot;
      continue;
    }
    if (lastNonZero !== null && lastNonZero.gex > 0 !== point.gex > 0) {
      const crossing =
        zeroStart === null
          ? lastNonZero.spot +
            ((point.spot - lastNonZero.spot) * lastNonZero.gex) /
              (lastNonZero.gex - point.gex)
          : (zeroStart + zeroEnd) / 2;
      if (best === null || Math.abs(crossing - spot) < Math.abs(best - spot))
        best = crossing;
    }
    lastNonZero = point;
    zeroStart = null;
  }
  return best;
};

// Spot where the GEX profile changes sign, nearest to spot (linear interpolation).
export const gexFlip = (
  strikes: readonly StrikeOi[],
  model: GammaModel,
  spot: number
): number | null => flipFromProfile(gexProfile(strikes, model, spot), spot);

// Call wall: largest positive estimated GEX strike; put wall: most negative;
// king node: strike with the largest absolute estimated GEX (dealer gamma magnet).
export const gexWalls = (
  strikes: readonly StrikeOi[]
): Readonly<{
  callWall: number | null;
  putWall: number | null;
  kingNode: number | null;
}> => {
  let callWall: Readonly<{ strike: number; gex: number }> | null = null;
  let putWall: Readonly<{ strike: number; gex: number }> | null = null;
  let kingNode: Readonly<{ strike: number; absGex: number }> | null = null;
  for (const { strike, gex } of strikes) {
    if (gex !== null && gex > 0 && (callWall === null || gex > callWall.gex))
      callWall = { gex, strike };
    if (gex !== null && gex < 0 && (putWall === null || gex < putWall.gex))
      putWall = { gex, strike };
    if (gex !== null && Number.isFinite(gex) && gex !== 0) {
      const absGex = Math.abs(gex);
      if (kingNode === null || absGex > kingNode.absGex)
        kingNode = { absGex, strike };
    }
  }
  return {
    callWall: callWall?.strike ?? null,
    kingNode: kingNode?.strike ?? null,
    putWall: putWall?.strike ?? null,
  };
};

export type FlowContext = GexContext["flow"];

// Signed premium share needed on one side; below it the flow is balanced.
const flowBias = (bullish: number, bearish: number): FlowContext["bias"] => {
  const signed = bullish + bearish;
  if (signed === 0) return "no_signed_flow";
  const net = (bullish - bearish) / signed;
  if (net >= FLOW_BIAS_SHARE) return "bullish";
  return net <= -FLOW_BIAS_SHARE ? "bearish" : "balanced";
};

// Who is spending premium: bullish (calls bought, puts sold) vs bearish, plus the
// share of premium in contracts that expire today or within a week.
export const flowContext = (
  events: readonly FlowEvent[],
  today: string
): FlowContext => {
  let bullishPremium = 0;
  let bearishPremium = 0;
  let total = 0;
  let zeroDte = 0;
  let week = 0;
  let newest: string | null = null;
  for (const event of events) {
    if (newest === null || Date.parse(event.time) > Date.parse(newest))
      newest = event.time;
    const premium = Math.abs(event.premium);
    total += premium;
    if (event.sentiment === "bullish") bullishPremium += premium;
    if (event.sentiment === "bearish") bearishPremium += premium;
    const dte = daysUntil(event.expiry, today);
    if (dte <= 0) zeroDte += premium;
    if (dte <= 7) week += premium;
  }
  return {
    bearishPremium,
    bias: flowBias(bullishPremium, bearishPremium),
    bullishPremium,
    newestTradeAt: newest,
    weekShare: total === 0 ? null : week / total,
    zeroDteShare: total === 0 ? null : zeroDte / total,
  };
};

export type IvContext = GexContext["iv"];

type IvTerm = OptionsAnalyticsOutput["volatility"]["termStructure"];

// The front expiry of the IV term: the first one 1 or more days out.
const frontPoint = (term: IvTerm): IvTerm[number] | null =>
  term.find((point) => point.dte >= 1) ?? null;

// Front (first DTE >= 1) vs back (first DTE >= 25, else the last) ATM IV.
export const ivContext = (term: IvTerm): IvContext => {
  const front = frontPoint(term);
  const back =
    term.find((point) => point.dte >= IV_BACK_MIN_DTE) ?? term.at(-1) ?? null;
  if (front === null || back === null || back.expiry === front.expiry)
    return {
      backIv: null,
      frontIv: front?.atmIv ?? null,
      regime: "no_term_data",
    };
  const ratio = front.atmIv / back.atmIv;
  return {
    backIv: back.atmIv,
    frontIv: front.atmIv,
    regime:
      ratio > 1 + IV_TERM_BAND
        ? "inverted"
        : ratio < 1 - IV_TERM_BAND
          ? "contango"
          : "flat",
  };
};

export type MarketSession = GexContext["session"];

const NEW_YORK = new Intl.DateTimeFormat("en-US", {
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  month: "2-digit",
  timeZone: "America/New_York",
  weekday: "short",
  year: "numeric",
});

export const newYorkParts = (now: Date): Record<string, string> =>
  Object.fromEntries(
    NEW_YORK.formatToParts(now).map((part) => [part.type, part.value])
  );

// The New York calendar date (YYYY-MM-DD): expiries, 0DTE and OpEx follow the US market
// day, which differs from the UTC date from 20:00 (19:00 in summer) to midnight New York.
export const newYorkDate = (now: Date): string => {
  const parts = newYorkParts(now);
  return `${parts["year"]}-${parts["month"]}-${parts["day"]}`;
};

// US equity session by New York wall time; holidays are not modelled.
export const marketSession = (now: Date): MarketSession => {
  const parts = newYorkParts(now);
  if (parts["weekday"] === "Sat" || parts["weekday"] === "Sun") return "closed";
  const minutes = Number(parts["hour"]) * 60 + Number(parts["minute"]);
  if (minutes < 4 * 60 || minutes >= 20 * 60) return "closed";
  if (minutes < 9 * 60 + 30) return "premarket";
  if (minutes < 12 * 60) return "morning";
  if (minutes < 14 * 60) return "midday";
  if (minutes < 16 * 60) return "afternoon";
  return "afterhours";
};

// Third Friday of a UTC month (month is 0-based and may be 12 for next January).
const thirdFriday = (year: number, month: number): string => {
  const first = new Date(Date.UTC(year, month, 1));
  const firstFriday = 1 + ((5 - first.getUTCDay() + 7) % 7);
  return new Date(Date.UTC(year, month, firstFriday + 14))
    .toISOString()
    .slice(0, 10);
};

// Monthly OpEx: the third Friday of this month, or of next month once it has passed.
export const nextMonthlyOpex = (today: string): string => {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1;
  const current = thirdFriday(year, month);
  return current >= today ? current : thirdFriday(year, month + 1);
};

const SESSION_LABELS: Readonly<Record<MarketSession, string>> = {
  afterhours: "After hours",
  afternoon: "PM session",
  closed: "Market closed",
  midday: "Midday",
  morning: "Morning",
  premarket: "Pre-market",
};

const compactMoney = (value: number): string => {
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "+";
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
  return `${sign}$${abs.toFixed(0)}`;
};

const moves = (value: number): string =>
  `${value >= 0 ? "+" : ""}${value.toFixed(1)} day-moves`;

const percent = (value: number): string => `${(value * 100).toFixed(0)}%`;

// Dealers hedge against a change of their delta: a rise is hedged by selling, a fall by buying.
const hedgeSide = (deltaChange: number): string =>
  deltaChange > 0 ? "dealers sell" : "dealers buy";

export type GexContextInput = Readonly<{
  // Estimated net GEX over `strikes` (the regime sign); null when it could not be estimated.
  totalGex: number | null;
  // Every strike within 50-150 % of spot with its estimated GEX. The page's display list
  // (at most 80 strikes) is deliberately not an input, so no total can come from it.
  strikes: readonly StrikeOi[];
  chain: readonly ChainRow[];
  spot: number | null;
  term: OptionsAnalyticsOutput["volatility"]["termStructure"];
  events: readonly FlowEvent[];
  flowHours: number;
  flowOk: boolean;
  // QuantData had more flow pages (nextSearchAfter); totals cover the first page only.
  flowPartial: boolean;
  // Epoch ms of the oldest chain or OI fetch behind these numbers; null when unknown.
  fetchedAt: number | null;
  now: Date;
}>;

type Levels = GexContext["levels"];
type Greeks = GexContext["greeks"];

const NO_LEVELS: Levels = {
  callWall: null,
  callWallMoves: null,
  dailyMove: null,
  flip: null,
  flipMoves: null,
  kingNode: null,
  putWall: null,
  putWallMoves: null,
};
const NO_GREEKS: Greeks = {
  netCharm: null,
  netDex: null,
  netLambda: null,
  netVanna: null,
};

// Why the dealer Greeks (and the levels) were not computed: the first missing input.
export const greeksMissingCause = (
  spot: number | null,
  strikeCount: number,
  model: Pick<GammaModel, "atmIv"> | null
): string => {
  if (spot === null || spot <= 0) return "no spot price";
  if (strikeCount === 0) return "no strike open interest";
  if (model === null) return "no option chain rows";
  if (model.atmIv === null) return "no front ATM IV";
  return "no strike could be priced";
};

const dealerContext = (
  input: GexContextInput,
  today: string
): Readonly<{
  levels: Levels;
  greeks: Greeks;
  profile: GexProfilePoint[];
  // Null exactly when the three Greeks were computed.
  greeksCause: string | null;
}> => {
  const { spot, strikes } = input;
  const model =
    spot === null || spot <= 0 || strikes.length === 0
      ? null
      : gammaModel(input.chain, spot, today);
  const atmIv = model?.atmIv ?? null;
  // With a front ATM IV every strike has an IV (ivAt falls back to it), so totals exist.
  const totals =
    spot === null || model === null || atmIv === null
      ? null
      : dealerTotals(strikes, model, spot);
  if (spot === null || model === null || atmIv === null || totals === null)
    return {
      greeks: NO_GREEKS,
      greeksCause: greeksMissingCause(spot, strikes.length, model),
      levels: NO_LEVELS,
      profile: [],
    };
  const walls = gexWalls(strikes);
  const profile = gexProfile(strikes, model, spot);
  const flip = flipFromProfile(profile, spot);
  const dailyMove = (spot * atmIv) / Math.sqrt(TRADING_DAYS);
  const distance = (level: number | null): number | null =>
    level === null ? null : (level - spot) / dailyMove;
  return {
    greeks: {
      netCharm: totals.charm,
      netDex: totals.dex,
      netLambda: totals.lambda,
      netVanna: totals.vanna,
    },
    greeksCause: null,
    levels: {
      callWall: walls.callWall,
      callWallMoves: distance(walls.callWall),
      dailyMove,
      flip,
      flipMoves: distance(flip),
      kingNode: walls.kingNode,
      putWall: walls.putWall,
      putWallMoves: distance(walls.putWall),
    },
    profile,
  };
};

type FactorParts = Omit<
  GexContext,
  "factors" | "dealerSignAssumption" | "profile"
>;

const levelFactor = (levels: Levels): GexContextFactor => {
  // Moves are null exactly when the level is null (dailyMove always exists with levels).
  const known = (
    [
      ["flip", levels.flipMoves],
      ["call wall", levels.callWallMoves],
      ["put wall", levels.putWallMoves],
    ] as const
  ).flatMap(([name, value]) => (value === null ? [] : [{ name, value }]));
  const parts = known.map(({ name, value }) => `${name} ${moves(value)}`);
  const near = known.some(({ value }) => Math.abs(value) <= 1);
  return {
    detail:
      "Distance from spot in one-day implied moves (spot x front ATM IV / sqrt 252); beyond one day-move a level rarely matters today. Uses every strike within 50-150% of spot. Estimate: fixed IV per strike, one front-expiry time for all OI. Hedging zones, not reversal signals.",
    key: "levels",
    label: "Spot vs levels",
    tone: near ? "caution" : "neutral",
    value:
      parts.length === 0 ? "No flip or walls" : parts.join(" · ").slice(0, 80),
  };
};

const NO_FLOW_MEANING =
  "Without flow, a GEX level says where hedging changes, not which way price goes.";

const flowFactor = (
  flow: GexContext["flow"],
  regime: GexContext["regime"],
  input: GexContextInput
): GexContextFactor => {
  const window = `last ${input.flowHours} h`;
  if (flow.bias === "not_received")
    return {
      detail: `The QuantData option-flow request for the ${window} failed; the next load of this page retries it. ${NO_FLOW_MEANING}`,
      key: "flow",
      label: "Flow (who is paying)",
      tone: "alert",
      value: "Not received: QuantData flow request failed",
    };
  if (flow.bias === "no_signed_flow")
    return {
      detail: `QuantData returned ${input.events.length} trades for the ${window} and none has a bullish or bearish sentiment. ${NO_FLOW_MEANING}`,
      key: "flow",
      label: "Flow (who is paying)",
      tone: "alert",
      value: `No signed flow in ${window}`,
    };
  const net = flow.bullishPremium - flow.bearishPremium;
  const fights =
    (regime === "positive" && flow.bias === "bearish") ||
    (regime === "negative" && flow.bias === "bullish");
  const partial = input.flowPartial
    ? ` · first page only, ${input.events.length} trades`
    : "";
  return {
    detail: `Bullish premium (calls bought, puts sold) minus bearish premium, ${window}.${input.flowPartial ? " QuantData had more trades: totals cover its first page only." : ""} Follow the flow instead of fading into a GEX level; a level against strong flow can break.`,
    key: "flow",
    label: "Flow (who is paying)",
    tone: fights || input.flowPartial ? "caution" : "neutral",
    value: `${flow.bias === "balanced" ? "Balanced" : flow.bias === "bullish" ? "Bulls" : "Bears"} ${compactMoney(net)} net${partial}`,
  };
};

const DEALER_SIGN_FACTOR: GexContextFactor = {
  detail:
    "The GEX, flip, wall, vanna and charm signs here assume customers sell calls and buy puts (dealers long calls, short puts). If customers bought the calls, the sign flips.",
  key: "dealerSign",
  label: "Dealer sign",
  tone: "caution",
  value: "Assumed: long calls, short puts",
};

const REGIME_VALUES: Readonly<Record<GexContext["regime"], string>> = {
  negative: "Negative GEX, not a dump promise",
  no_data: "Not computed: no GEX estimate",
  positive: "Positive GEX, not a range promise",
  zero: "Not computed: net GEX is 0",
};

// What a regime without a sign means; the regimes with a sign need no prefix.
const REGIME_CAUSES: Readonly<Partial<Record<GexContext["regime"], string>>> = {
  no_data:
    "No net GEX: open interest, option-chain IV or the spot price was not received from QuantData (the exposure message names which). ",
  zero: "Net GEX over the strikes within 50-150% of spot is exactly 0, so it has no sign. ",
};

const regimeFactor = (regime: GexContext["regime"]): GexContextFactor => {
  const cause = REGIME_CAUSES[regime];
  return {
    detail: `${cause ?? ""}Positive GEX does not guarantee a range and negative GEX does not guarantee a selloff. Either regime can trend; check flow, the other Greeks and IV first.`,
    key: "regime",
    label: "Regime (estimate)",
    tone: cause === undefined ? "neutral" : "alert",
    value: REGIME_VALUES[regime],
  };
};

const freshnessFactor = (
  flow: GexContext["flow"],
  input: GexContextInput
): GexContextFactor => {
  const now = input.now.getTime();
  const minutesAgo = (ms: number): number =>
    Math.max(0, Math.round((now - ms) / 60_000));
  const tradeMinutes =
    flow.newestTradeAt === null
      ? null
      : minutesAgo(Date.parse(flow.newestTradeAt));
  const fetched =
    input.fetchedAt === null
      ? "Chain and OI are cached up to 5 min."
      : `Chain and OI fetched ${minutesAgo(input.fetchedAt)} min ago (cached up to 5 min).`;
  return {
    detail: `Open interest is QuantData's previous-session snapshot (it updates overnight), so new positions from today are missing. ${fetched}`,
    key: "freshness",
    label: "Freshness",
    tone: "caution",
    value: `OI prior session · ${flow.bias === "not_received" ? "flow not received" : tradeMinutes === null ? "no recent trades" : `newest trade ${tradeMinutes} min ago`}`,
  };
};

// The flow share of the front expiries, or why there is none.
const flowShareText = (
  flow: GexContext["flow"],
  input: GexContextInput
): string => {
  if (!input.flowOk)
    return "Flow request failed, so there is no 0DTE or 7-day flow share.";
  if (flow.zeroDteShare === null || flow.weekShare === null)
    return `No flow premium in the ${input.flowHours} h window, so there is no 0DTE or 7-day flow share.`;
  return `Flow share in the ${input.flowHours} h window${input.flowPartial ? " (first flow page only)" : ""}: ${percent(flow.zeroDteShare)} 0DTE, ${percent(flow.weekShare)} within 7 days.`;
};

const expiryFactor = (
  expiry: GexContext["expiry"],
  flow: GexContext["flow"],
  input: GexContextInput,
  // An expiry of today closed already; prior-session OI still holds its contracts.
  closedToday: boolean
): GexContextFactor => {
  const zeroDteToday = expiry.nextExpiryDte === 0;
  return {
    detail: `OI is aggregated across all expiries, so the 0DTE vs monthly split of these levels is not reported by the source. Levels from the front expiry roll off at its close. ${flowShareText(flow, input)}`,
    key: "expiryMix",
    label: "Expiry mix",
    tone: zeroDteToday || closedToday ? "caution" : "neutral",
    value: closedToday
      ? `Today's expiry closed; OI still counts it${expiry.nextExpiry === null ? "" : ` · next in ${expiry.nextExpiryDte}d`}`
      : expiry.nextExpiry === null
        ? "No listed expiry"
        : zeroDteToday
          ? "0DTE today: levels roll off at close"
          : `Next expiry in ${expiry.nextExpiryDte}d`,
  };
};

const formatNetLambda = (value: number): string => {
  const rounded = Number(value.toFixed(1));
  if (rounded === 0) return "0.0x";
  return `${rounded > 0 ? `+${rounded.toFixed(1)}` : rounded.toFixed(1)}x`;
};

// `cause` is why the Greeks are null when spot, OI, or IV is missing; netLambda is also
// null when total option premium is zero (e.g. zero OI across priced strikes).
const greekFactors = (
  greeks: Greeks,
  session: MarketSession,
  ivHigh: boolean,
  cause: string
): GexContextFactor[] => {
  const missing = `Not computed: ${cause}`;
  const lambdaMissing =
    greeks.netDex === null
      ? missing
      : "Not computed: no positive option premium";
  const detail = (
    value: number | null,
    text: string,
    reason = missing
  ): string => (value === null ? `${reason}. ${text}` : text);
  return [
    {
      detail: detail(
        greeks.netDex,
        "Net delta of open options in dollars, holders' side (calls +, puts -; same OI, IV and strikes within 50-150% of spot as GEX). Positioning sets the delta dealers must hedge; GEX is only how fast it changes."
      ),
      key: "dex",
      label: "Open-interest delta (DEX)",
      tone: "neutral",
      value: greeks.netDex === null ? missing : compactMoney(greeks.netDex),
    },
    {
      detail: detail(
        greeks.netLambda,
        "OI-weighted net elasticity (% option value move per +1% spot move, holders' side: calls +, puts -; same OI, IV and strikes within 50-150% of spot as GEX). Measures aggregate leverage embedded in open options.",
        lambdaMissing
      ),
      key: "lambda",
      label: "Open-interest lambda (Λ)",
      tone: "neutral",
      value:
        greeks.netLambda === null
          ? lambdaMissing
          : formatNetLambda(greeks.netLambda),
    },
    {
      detail: detail(
        greeks.netCharm,
        `Estimated change of dealer delta per day as time passes; dealers hedge against it. Rule of thumb: charm acts most in the PM session and into expiry. Now: ${SESSION_LABELS[session]}.`
      ),
      key: "charm",
      label: `Charm · ${SESSION_LABELS[session]}`,
      tone:
        session === "afternoon" && greeks.netCharm !== null
          ? "caution"
          : "neutral",
      value:
        greeks.netCharm === null
          ? missing
          : greeks.netCharm === 0
            ? `${compactMoney(0)}/day, flat`
            : `${compactMoney(greeks.netCharm)}/day as time passes: ${hedgeSide(greeks.netCharm)}`,
    },
    {
      detail: detail(
        greeks.netVanna,
        "Estimated change of dealer delta if IV rises 1 point; dealers hedge against it, and an IV drop reverses the hedge. Vanna matters most when IV is elevated."
      ),
      key: "vanna",
      label: "Vanna",
      tone: ivHigh && greeks.netVanna !== null ? "caution" : "neutral",
      value:
        greeks.netVanna === null
          ? missing
          : greeks.netVanna === 0
            ? `${compactMoney(0)} per IV pt, flat`
            : `${compactMoney(greeks.netVanna)} per IV pt · IV up: ${hedgeSide(greeks.netVanna)}, IV down: ${hedgeSide(-greeks.netVanna)}`,
    },
  ];
};

const IV_REGIME_LABELS: Readonly<
  Record<Exclude<IvContext["regime"], "no_term_data">, string>
> = {
  contango: "Contango",
  flat: "Flat",
  inverted: "Inverted",
};

const IV_DETAIL =
  "Front ATM IV vs the first expiry 25+ days out. Inverted (front above back) means stress and a larger vanna effect. Historical IV rank is not in this feed.";

// `term` is the term that `iv` was built from (ivContext): it says why there is no pair.
const ivFactor = (iv: IvContext, term: IvTerm): GexContextFactor => {
  const front = frontPoint(term);
  if (front === null)
    return {
      detail: `Front and back expiry IV are missing: no expiry 1 or more days out has an ATM IV in the QuantData chain. ${IV_DETAIL}`,
      key: "ivRegime",
      label: "IV regime",
      tone: "alert",
      value: "Not computed: no front expiry IV",
    };
  // ivContext sets both IVs exactly when the regime has term data. Without it the back
  // expiry it selected is the front expiry itself, for one of two reasons.
  if (iv.backIv === null || iv.regime === "no_term_data")
    return front.dte >= IV_BACK_MIN_DTE
      ? {
          detail: `No separate back expiry: the front expiry (${front.dte} days out, ATM IV ${percent(front.atmIv)}) is also the first one ${IV_BACK_MIN_DTE}+ days out. ${IV_DETAIL}`,
          key: "ivRegime",
          label: "IV regime",
          tone: "alert",
          value: `Not computed: front is the first expiry ${IV_BACK_MIN_DTE}+ days out`,
        }
      : {
          detail: `No back expiry: the front expiry (ATM IV ${percent(front.atmIv)}) is the last one with an ATM IV in the QuantData chain. ${IV_DETAIL}`,
          key: "ivRegime",
          label: "IV regime",
          tone: "alert",
          value: "Not computed: no expiry after the front",
        };
  return {
    detail: IV_DETAIL,
    key: "ivRegime",
    label: "IV regime",
    tone: iv.regime === "inverted" ? "caution" : "neutral",
    value: `${IV_REGIME_LABELS[iv.regime]} ${percent(front.atmIv)} vs ${percent(iv.backIv)}`,
  };
};

const eventsFactor = (expiry: GexContext["expiry"]): GexContextFactor => ({
  detail:
    "Monthly OpEx (third Friday) removes a large block of OI and resets levels. Earnings, CPI and FOMC dates are not in this feed: check them (/markets lists BLS releases) before trusting any level.",
  key: "events",
  label: "Events",
  tone: expiry.monthlyOpexDays <= 2 ? "caution" : "neutral",
  value:
    expiry.monthlyOpexDays === 0
      ? "Monthly OpEx today"
      : `Monthly OpEx in ${expiry.monthlyOpexDays}d (${expiry.nextMonthlyOpex.slice(5)})`,
});

const buildFactors = (
  parts: FactorParts,
  input: GexContextInput,
  closedToday: boolean,
  greeksCause: string
): GexContextFactor[] =>
  [
    DEALER_SIGN_FACTOR,
    regimeFactor(parts.regime),
    freshnessFactor(parts.flow, input),
    expiryFactor(parts.expiry, parts.flow, input, closedToday),
    levelFactor(parts.levels),
    flowFactor(parts.flow, parts.regime, input),
    ...greekFactors(
      parts.greeks,
      parts.session,
      parts.iv.regime === "inverted",
      greeksCause
    ),
    ivFactor(parts.iv, input.term),
    eventsFactor(parts.expiry),
  ].map((factor) => ({ ...factor, value: factor.value.slice(0, 80) }));

export const buildGexContext = (input: GexContextInput): GexContext => {
  const today = newYorkDate(input.now);
  const { levels, greeks, greeksCause, profile } = dealerContext(input, today);
  const total = input.totalGex;
  // Exactly zero has no sign to report; it is a state of its own, not a missing estimate.
  const regime =
    total === null
      ? "no_data"
      : total === 0
        ? "zero"
        : total > 0
          ? "positive"
          : "negative";
  // An expiry counts until its NYSE close (13:00 New York on an early-close day), not until
  // the end of its date. A date without a session falls back to 16:00 New York.
  const open = (expiry: string): boolean =>
    (nyseSession(Date.parse(`${expiry}T00:00:00Z`) / DAY_MS)?.close.getTime() ??
      expiryCloseMs(expiry)) > input.now.getTime();
  const expiries = [...new Set(input.chain.map((row) => row.expiry))];
  const nextExpiry = expiries.filter(open).sort()[0] ?? null;
  const closedToday = expiries.includes(today) && !open(today);
  const thisOpex = nextMonthlyOpex(today);
  const opex = open(thisOpex)
    ? thisOpex
    : nextMonthlyOpex(
        new Date(Date.parse(`${today}T00:00:00Z`) + DAY_MS)
          .toISOString()
          .slice(0, 10)
      );
  const parts: FactorParts = {
    expiry: {
      monthlyOpexDays: daysUntil(opex, today),
      nextExpiry,
      nextExpiryDte: nextExpiry === null ? null : daysUntil(nextExpiry, today),
      nextMonthlyOpex: opex,
    },
    flow: input.flowOk
      ? flowContext(input.events, today)
      : { ...flowContext([], today), bias: "not_received" },
    greeks,
    iv: ivContext(input.term),
    levels,
    regime,
    session: marketSession(input.now),
  };
  return {
    ...parts,
    dealerSignAssumption: "dealers long calls, short puts",
    // The cause is read only for a null Greek, and dealerContext sets it for each of them.
    factors: buildFactors(parts, input, closedToday, greeksCause ?? ""),
    profile,
  };
};
