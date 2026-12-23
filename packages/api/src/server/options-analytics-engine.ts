// Pure volatility, exposure and flow calculations (port of Gamma Forge market/service.py
// build_volatility/exposure/flow_dashboard_snapshot). Input is raw QuantData `data`
// values; every field is checked before use. No I/O, no clock reads.

import {
  type ExposureSection,
  type FlowEvent,
  type FlowSection,
  IV_SKEW_TARGET_DELTAS,
  IV_SURFACE_MONEYNESS,
  type StrikeProfileRow,
  type StrikeProfiles,
  type VolatilitySection,
} from "../contracts/options-analytics.ts";

const DAY_MS = 86_400_000;
const SKEW_MAX_DELTA_DISTANCE = 18;
const SURFACE_STRIKE_TOLERANCE = 0.025;
const SURFACE_MAX_EXPIRIES = 12;
const MAX_IV = 5; // 500 %; larger values are provider artifacts on deep ITM rows.
const MAX_FLOW_EVENTS = 100;

export type ChainRow = Readonly<{
  expiry: string;
  strike: number;
  right: "call" | "put";
  delta: number | null;
  iv: number | null;
}>;

export type OpenInterestRow = Readonly<{
  strike: number;
  callOpenInterest: number;
  putOpenInterest: number;
}>;

export const toNumber = (value: unknown): number | null => {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

export const entries = (value: unknown): [string, unknown][] =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.entries(value)
    : [];

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

// QuantData IV is in percent (42.8 = 42.8 %); values <= 5 are taken as decimals.
export const ivDecimal = (value: unknown): number | null => {
  const parsed = toNumber(value);
  if (parsed === null || parsed <= 0) return null;
  const decimal = parsed > 5 ? parsed / 100 : parsed;
  return decimal <= MAX_IV ? decimal : null;
};

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const daysUntil = (expiry: string, today: string): number =>
  Math.round(
    (Date.parse(`${expiry}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) /
      DAY_MS
  );

// term-structure data: { "YYYY-MM-DD": { "<strike>": { CALL: {delta, iv}, PUT: {...} } } }.
// Keeps only expiries on or after `today`.
export const parseChain = (
  data: unknown,
  today: string
): { rows: ChainRow[]; expired: number } => {
  const rows: ChainRow[] = [];
  let expired = 0;
  for (const [expiry, strikes] of entries(data)) {
    if (!(ISO_DATE.test(expiry) && !Number.isNaN(Date.parse(expiry)))) continue;
    if (expiry < today) {
      expired += 1;
      continue;
    }
    for (const [strikeKey, sides] of entries(strikes)) {
      const strike = toNumber(strikeKey);
      if (strike === null || strike <= 0) continue;
      for (const [side, right] of [
        ["CALL", "call"],
        ["PUT", "put"],
      ] as const) {
        const values = field(sides, side);
        if (values === undefined || values === null) continue;
        const delta = toNumber(field(values, "delta"));
        rows.push({
          delta: delta !== null && delta >= -1 && delta <= 1 ? delta : null,
          expiry,
          iv: ivDecimal(field(values, "iv")),
          right,
          strike,
        });
      }
    }
  }
  rows.sort(
    (a, b) =>
      a.expiry.localeCompare(b.expiry) ||
      a.strike - b.strike ||
      a.right.localeCompare(b.right)
  );
  return { expired, rows };
};

// open-interest-by-strike data: { "<strike>": { callOpenInterest, putOpenInterest } }.
export const parseOpenInterest = (data: unknown): OpenInterestRow[] => {
  const rows: OpenInterestRow[] = [];
  for (const [strikeKey, cell] of entries(data)) {
    const strike = toNumber(strikeKey);
    if (strike === null || strike <= 0) continue;
    const call = Math.max(
      0,
      Math.trunc(toNumber(field(cell, "callOpenInterest")) ?? 0)
    );
    const put = Math.max(
      0,
      Math.trunc(toNumber(field(cell, "putOpenInterest")) ?? 0)
    );
    if (call === 0 && put === 0) continue;
    rows.push({ callOpenInterest: call, putOpenInterest: put, strike });
  }
  return rows.sort((a, b) => a.strike - b.strike);
};

const groupByExpiry = (rows: readonly ChainRow[]): Map<string, ChainRow[]> => {
  const groups = new Map<string, ChainRow[]>();
  for (const row of rows) {
    const list = groups.get(row.expiry) ?? [];
    list.push(row);
    groups.set(row.expiry, list);
  }
  return groups;
};

// The ATM contract of one expiry: the row closest to spot, with |delta| closest to 0.5 as
// tie-break weight.
export const atmContract = (
  group: readonly ChainRow[],
  spot: number | null
): (ChainRow & { readonly iv: number }) | null => {
  let best: { score: number; row: ChainRow & { iv: number } } | null = null;
  for (const row of group) {
    const { iv } = row;
    if (iv === null) continue;
    const distance = spot === null ? 0 : Math.abs(row.strike - spot);
    const deltaDistance =
      row.delta === null ? 1 : Math.abs(Math.abs(row.delta) - 0.5);
    const score = distance + deltaDistance;
    if (best === null || score < best.score)
      best = { row: { ...row, iv }, score };
  }
  return best?.row ?? null;
};

export const termStructure = (
  rows: readonly ChainRow[],
  spot: number | null,
  today: string
): VolatilitySection["termStructure"] => {
  const points: VolatilitySection["termStructure"] = [];
  for (const [expiry, group] of groupByExpiry(rows)) {
    const atm = atmContract(group, spot);
    if (atm !== null)
      points.push({
        atmIv: atm.iv,
        dte: Math.max(0, daysUntil(expiry, today)),
        expiry,
      });
  }
  return points;
};

interface SkewCandidate {
  delta: number;
  distance: number;
  iv: number;
  target: number;
}

// The contract nearest one target delta (puts for negative targets), within the limit.
const skewCandidate = (
  group: readonly ChainRow[],
  target: number
): SkewCandidate | null => {
  const right = target < 0 ? "put" : "call";
  let best: SkewCandidate | null = null;
  for (const row of group) {
    if (row.right !== right || row.iv === null || row.delta === null) continue;
    const distance = Math.abs(row.delta * 100 - target);
    if (best === null || distance < best.distance)
      best = {
        delta: Math.round(row.delta * 100),
        distance,
        iv: row.iv,
        target,
      };
  }
  return best !== null && best.distance <= SKEW_MAX_DELTA_DISTANCE
    ? best
    : null;
};

// IV at fixed deltas (puts negative, calls positive) per expiry. When several
// targets pick the same contract, only the nearest target keeps it.
export const skew = (rows: readonly ChainRow[]): VolatilitySection["skew"] => {
  const points: VolatilitySection["skew"] = [];
  for (const [expiry, group] of groupByExpiry(rows)) {
    const candidates = IV_SKEW_TARGET_DELTAS.map((target) =>
      skewCandidate(group, target)
    ).filter((candidate) => candidate !== null);
    const owner = new Map<number, SkewCandidate>();
    for (const candidate of candidates) {
      const current = owner.get(candidate.delta);
      if (current === undefined || candidate.distance < current.distance)
        owner.set(candidate.delta, candidate);
    }
    for (const candidate of candidates)
      if (owner.get(candidate.delta) === candidate)
        points.push({
          delta: candidate.delta,
          expiry,
          iv: candidate.iv,
          target: candidate.target,
        });
  }
  return points;
};

// Out-of-the-money IV at fixed moneyness (strike / spot): puts below 1, calls above,
// the mean of both at 1. Null when no strike lies within 2.5 % of the target.
export const ivSurface = (
  rows: readonly ChainRow[],
  spot: number | null,
  today: string
): VolatilitySection["surface"] => {
  const moneyness = [...IV_SURFACE_MONEYNESS];
  if (spot === null || spot <= 0) return { moneyness, rows: [] };
  const surfaceRows: VolatilitySection["surface"]["rows"] = [];
  for (const [expiry, group] of groupByExpiry(rows)) {
    if (surfaceRows.length >= SURFACE_MAX_EXPIRIES) break;
    const pick = (target: number, right: "call" | "put"): number | null => {
      let best: { distance: number; iv: number } | null = null;
      for (const row of group) {
        if (row.right !== right || row.iv === null) continue;
        const distance = Math.abs(row.strike - target);
        if (best === null || distance < best.distance)
          best = { distance, iv: row.iv };
      }
      return best !== null && best.distance <= target * SURFACE_STRIKE_TOLERANCE
        ? best.iv
        : null;
    };
    const ivs = moneyness.map((m) => {
      const target = spot * m;
      if (m < 1) return pick(target, "put");
      if (m > 1) return pick(target, "call");
      const both = [pick(target, "put"), pick(target, "call")].filter(
        (iv): iv is number => iv !== null
      );
      return both.length === 0
        ? null
        : both.reduce((a, b) => a + b, 0) / both.length;
    });
    if (ivs.some((iv) => iv !== null))
      surfaceRows.push({
        dte: Math.max(0, daysUntil(expiry, today)),
        expiry,
        ivs,
      });
  }
  return { moneyness, rows: surfaceRows };
};

// Total option-holder payout in dollars at expiry if the price settles at `price`: every call
// below it and every put above it pays its intrinsic value (aggregate OI proxy, 100 shares a
// contract).
export const holderPayout = (
  rows: readonly OpenInterestRow[],
  price: number
): number => {
  let payout = 0;
  for (const row of rows) {
    payout += Math.max(0, price - row.strike) * row.callOpenInterest * 100;
    payout += Math.max(0, row.strike - price) * row.putOpenInterest * 100;
  }
  return payout;
};

// Strike of minimum total option-holder payout at expiry (aggregate OI proxy).
export const maxPain = (rows: readonly OpenInterestRow[]): number | null => {
  let best: { strike: number; pain: number } | null = null;
  for (const candidate of rows) {
    const pain = holderPayout(rows, candidate.strike);
    if (best === null || pain < best.pain)
      best = { pain, strike: candidate.strike };
  }
  return best?.strike ?? null;
};

// Strikes within 50-150 % of spot (all strikes when none is in range or spot is unknown):
// the strike set for GEX, the levels and the other dealer Greeks.
export const inRangeStrikes = <Row extends OpenInterestRow>(
  rows: readonly Row[],
  spot: number | null
): readonly Row[] => {
  if (spot === null || spot <= 0) return rows;
  const inRange = rows.filter(
    (row) => row.strike >= spot * 0.5 && row.strike <= spot * 1.5
  );
  return inRange.length > 0 ? inRange : rows;
};

// Display set: up to 55 strikes nearest spot (within 50-150 % of spot) plus the
// 25 largest OI strikes, sorted, at most 80.
export const displayStrikes = <Row extends OpenInterestRow>(
  rows: readonly Row[],
  spot: number | null
): Row[] => {
  if (rows.length === 0) return [];
  const pool = inRangeStrikes(rows, spot);
  let near: Row[];
  if (spot !== null && spot > 0) {
    near = [...pool]
      .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot))
      .slice(0, 55);
  } else {
    near = rows.slice(0, 40);
  }
  const top = [...pool]
    .sort(
      (a, b) =>
        b.callOpenInterest +
        b.putOpenInterest -
        (a.callOpenInterest + a.putOpenInterest)
    )
    .slice(0, 25);
  const selected = new Map<number, Row>();
  for (const row of [...near, ...top]) selected.set(row.strike, row);
  return [...selected.values()]
    .sort((a, b) => a.strike - b.strike)
    .slice(0, 80);
};

// Black-Scholes gamma with zero rate and dividend.
export const blackScholesGamma = (
  spot: number,
  strike: number,
  iv: number,
  years: number
): number => {
  const sqrtT = Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + 0.5 * iv * iv * years) / (iv * sqrtT);
  return (
    Math.exp(-0.5 * d1 * d1) / Math.sqrt(2 * Math.PI) / (spot * iv * sqrtT)
  );
};

export type GammaModel = Readonly<{
  // Expiry whose IVs feed the estimate (first with DTE >= 1).
  expiry: string;
  // Years used for every strike (at least half a day).
  years: number;
  // Front ATM IV, null when the front expiry has no IV near spot.
  atmIv: number | null;
  // IV at a strike for one side; the front ATM IV when the strike has none.
  ivAt: (strike: number, right: "call" | "put") => number | null;
}>;

// The IV inputs shared by the GEX estimate and the GEX context.
// Gamma uses the IV of the nearest expiry with DTE >= 1 at that strike (ATM IV as fallback).
export const gammaModel = (
  chain: readonly ChainRow[],
  spot: number,
  today: string
): GammaModel | null => {
  const expiries = [...new Set(chain.map((row) => row.expiry))];
  const expiry =
    expiries.find((item) => daysUntil(item, today) >= 1) ?? expiries[0];
  if (expiry === undefined) return null;
  const front = chain.filter((row) => row.expiry === expiry && row.iv !== null);
  const atmIv = termStructure(front, spot, today)[0]?.atmIv ?? null;
  // One lookup per strike and side: the flip search asks for every strike 121 times, and a
  // linear scan over a large index chain (SPX) cost hundreds of ms per request. Built in
  // reverse so the first row of a duplicate strike wins, like a linear find.
  const ivs = new Map(
    [...front]
      .reverse()
      .map((row) => [`${row.right} ${row.strike}`, row.iv] as const)
  );
  return {
    atmIv,
    expiry,
    ivAt: (strike, right) => ivs.get(`${right} ${strike}`) ?? atmIv,
    years: Math.max(daysUntil(expiry, today), 0.5) / 365,
  };
};

type StrikeGex = ExposureSection["strikes"][number];

export type ExposureEstimate = Readonly<{
  // The section the page shows: at most 80 display strikes, totals over `strikes`.
  section: Omit<ExposureSection, "status" | "message">;
  // Every strike within 50-150 % of spot with its estimated GEX (inRangeStrikes).
  strikes: readonly StrikeGex[];
}>;

const normalizeZero = (value: number): number => (value === 0 ? 0 : value);

const pinGexExtremes = (
  display: readonly StrikeGex[],
  all: readonly StrikeGex[]
): StrikeGex[] => {
  let callWall: { gex: number; row: StrikeGex } | null = null;
  let putWall: { gex: number; row: StrikeGex } | null = null;
  let king: { absGex: number; row: StrikeGex } | null = null;
  for (const row of all) {
    if (row.gex === null) continue;
    if (row.gex > 0 && (callWall === null || row.gex > callWall.gex)) {
      callWall = { gex: row.gex, row };
    }
    if (row.gex < 0 && (putWall === null || row.gex < putWall.gex)) {
      putWall = { gex: row.gex, row };
    }
    const absGex = Math.abs(row.gex);
    if (absGex > 0 && (king === null || absGex > king.absGex)) {
      king = { absGex, row };
    }
  }
  const byStrike = new Map(display.map((row) => [row.strike, row]));
  for (const extreme of [callWall?.row, putWall?.row, king?.row]) {
    if (extreme !== undefined) byStrike.set(extreme.strike, extreme);
  }
  return [...byStrike.values()].sort((a, b) => a.strike - b.strike);
};

// Estimated GEX per strike, dollars per 1 % move:
// callGex = callOI * gamma_c * scale, putGex = -putOI * gamma_p * scale, gex = callGex + putGex.
// Assumes dealers are long calls and short puts; aggregate OI spans all expiries.
// Totals and gross gamma share cover every in-range strike; the display list is a subset with
// call wall, put wall, and king node pinned so visual markers never miss an extreme strike.
export const exposure = (
  oiRows: readonly OpenInterestRow[],
  chain: readonly ChainRow[],
  spot: number | null,
  today: string
): ExposureEstimate => {
  const pain = maxPain(oiRows);
  const rows = inRangeStrikes(oiRows, spot);
  const model =
    spot === null || spot <= 0 ? null : gammaModel(chain, spot, today);
  if (spot === null || model === null) {
    const strikes = rows.map(
      (row): StrikeGex => ({
        ...row,
        callGex: null,
        gex: null,
        putGex: null,
        shareOfGrossGammaPct: null,
      })
    );
    return {
      section: {
        gexExpiry: null,
        maxPain: pain,
        strikes: displayStrikes(strikes, spot),
        totalCallGex: null,
        totalGex: null,
        totalPutGex: null,
      },
      strikes,
    };
  }
  const scale = 100 * spot * spot * 0.01;
  let totalCall = 0;
  let totalPut = 0;
  let totalGross = 0;
  let any = false;
  type RawStrike =
    | (OpenInterestRow & {
        callGex: null;
        gex: null;
        putGex: null;
      })
    | (OpenInterestRow & {
        callGex: number;
        gex: number;
        putGex: number;
      });
  const rawStrikes = rows.map((row): RawStrike => {
    const callIv = model.ivAt(row.strike, "call");
    const putIv = model.ivAt(row.strike, "put");
    if (callIv === null || putIv === null) {
      return { ...row, callGex: null, gex: null, putGex: null };
    }
    const callGex = normalizeZero(
      row.callOpenInterest *
        blackScholesGamma(spot, row.strike, callIv, model.years) *
        scale
    );
    const putGex = normalizeZero(
      -(
        row.putOpenInterest *
        blackScholesGamma(spot, row.strike, putIv, model.years) *
        scale
      )
    );
    const gex = normalizeZero(callGex + putGex);
    totalCall += callGex;
    totalPut += putGex;
    totalGross += Math.abs(callGex) + Math.abs(putGex);
    any = true;
    return { ...row, callGex, gex, putGex };
  });
  const strikes = rawStrikes.map((row): StrikeGex => {
    if (row.gex === null) {
      return { ...row, shareOfGrossGammaPct: null };
    }
    const gross = Math.abs(row.callGex) + Math.abs(row.putGex);
    const shareOfGrossGammaPct =
      totalGross === 0 ? 0 : Math.round((gross / totalGross) * 1000) / 10;
    return { ...row, shareOfGrossGammaPct };
  });
  const totalCallGex = any ? normalizeZero(totalCall) : null;
  const totalPutGex = any ? normalizeZero(totalPut) : null;
  const totalGex = any ? normalizeZero(totalCall + totalPut) : null;
  return {
    section: {
      gexExpiry: model.expiry,
      maxPain: pain,
      strikes: pinGexExtremes(displayStrikes(strikes, spot), strikes),
      totalCallGex,
      totalGex,
      totalPutGex,
    },
    strikes,
  };
};

const SENTIMENTS = new Set(["bullish", "bearish", "neutral"]);

const flowTime = (value: unknown): string | null => {
  const numeric = toNumber(value);
  const ms =
    numeric ?? (typeof value === "string" ? Date.parse(value) : Number.NaN);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

const flowType = (value: unknown): string | null => {
  if (typeof value !== "string" || value.trim() === "") return null;
  const lower = value.trim().toLowerCase();
  if (lower.includes("block")) return "block";
  if (lower.includes("sweep")) return "sweep";
  return lower.slice(0, 24);
};

// order-flow/consolidated data: an array of trade rows (contractType, strikePrice, ...).
export const parseFlow = (data: unknown, symbol: string): FlowEvent[] => {
  if (!Array.isArray(data)) return [];
  const events: FlowEvent[] = [];
  for (const row of data) {
    const rawRight = String(field(row, "contractType") ?? "").toLowerCase();
    const right = rawRight === "call" || rawRight === "put" ? rawRight : null;
    const strike = toNumber(field(row, "strikePrice"));
    const expiry = String(field(row, "expirationDate") ?? "").slice(0, 10);
    const premium = toNumber(field(row, "premium"));
    const time = flowTime(field(row, "tradeTime"));
    if (
      right === null ||
      strike === null ||
      !ISO_DATE.test(expiry) ||
      premium === null ||
      time === null
    )
      continue;
    const rawVolume = toNumber(field(row, "volume"));
    const volume =
      rawVolume === null ? null : Math.max(0, Math.trunc(rawVolume));
    const rawOpenInterest = toNumber(field(row, "openInterest"));
    const openInterest =
      rawOpenInterest === null
        ? null
        : Math.max(0, Math.trunc(rawOpenInterest));
    // Honor QuantData's OI = 0 third state: when OI is 0 or absent, Vol > OI is not reported.
    const rawVolOverOi = field(row, "isVolumeGreaterThanOpenInterest");
    const volumeOverOi =
      openInterest === null || openInterest <= 0
        ? null
        : typeof rawVolOverOi === "boolean"
          ? rawVolOverOi
          : volume === null
            ? null
            : volume > openInterest;
    const size = Math.max(
      0,
      Math.trunc(toNumber(field(row, "size")) ?? rawVolume ?? 0)
    );
    const sentiment = String(field(row, "sentimentType") ?? "").toLowerCase();
    events.push({
      contract: `${symbol} ${expiry} ${strike}${right === "call" ? "C" : "P"}`,
      expiry,
      flowType: flowType(field(row, "tradeConsolidationType")),
      openInterest,
      premium,
      right,
      sentiment: SENTIMENTS.has(sentiment)
        ? (sentiment as FlowEvent["sentiment"])
        : "neutral",
      size,
      strike,
      time,
      unusual: field(row, "isUnusual") === true,
      volume,
      volumeOverOi,
    });
  }
  return events.sort((a, b) => b.time.localeCompare(a.time));
};

// Hourly call/put premium buckets plus totals; keeps the newest 100 events.
export const summarizeFlow = (
  events: readonly FlowEvent[]
): Pick<FlowSection, "callPremium" | "putPremium" | "events" | "buckets"> => {
  const buckets = new Map<string, FlowSection["buckets"][number]>();
  let callPremium = 0;
  let putPremium = 0;
  for (const event of events) {
    const start = `${event.time.slice(0, 13)}:00:00.000Z`;
    const bucket = buckets.get(start) ?? {
      callPremium: 0,
      netPremium: 0,
      putPremium: 0,
      start,
      trades: 0,
    };
    if (event.right === "call") {
      bucket.callPremium += event.premium;
      callPremium += event.premium;
    } else {
      bucket.putPremium += event.premium;
      putPremium += event.premium;
    }
    bucket.netPremium = bucket.callPremium - bucket.putPremium;
    bucket.trades += 1;
    buckets.set(start, bucket);
  }
  return {
    buckets: [...buckets.values()].sort((a, b) =>
      a.start.localeCompare(b.start)
    ),
    callPremium,
    events: events.slice(0, MAX_FLOW_EVENTS),
    putPremium,
  };
};

// A flow print the strike profiles and the options chain count: a strike above 0, a premium of
// 0 or more and an expiry on or after `today` (New York date).
export const isCountedPrint = (event: FlowEvent, today: string): boolean =>
  event.strike > 0 && event.premium >= 0 && event.expiry >= today;

// Totals of counted prints of one strike, right and sentiment: one page print, or one group of
// the stored-prints query.
export type FlowPrintGroup = Readonly<{
  strike: number;
  right: "call" | "put";
  sentiment: FlowEvent["sentiment"];
  contracts: number;
  premium: number;
  trades: number;
}>;

// The flow behind the profiles: its groups and the coverage the reader sees.
export type StrikeProfileFlowInput = Readonly<{
  source: StrikeProfiles["flow"]["source"];
  groups: readonly FlowPrintGroup[];
  oldestTradeAt: string | null;
  newestTradeAt: string | null;
  complete: boolean;
}>;

interface StrikeFlowTally {
  bearishPremium: number;
  bullishPremium: number;
  callVolume: number;
  putVolume: number;
  strike: number;
  trades: number;
}

// Flow per strike. Contracts count per right; premium counts per sentiment (neutral adds to
// neither side); every print adds to `trades`.
const strikeFlows = (groups: readonly FlowPrintGroup[]): StrikeFlowTally[] => {
  const tallies = new Map<number, StrikeFlowTally>();
  for (const group of groups) {
    const tally = tallies.get(group.strike) ?? {
      bearishPremium: 0,
      bullishPremium: 0,
      callVolume: 0,
      putVolume: 0,
      strike: group.strike,
      trades: 0,
    };
    if (group.right === "call") tally.callVolume += group.contracts;
    else tally.putVolume += group.contracts;
    if (group.sentiment === "bullish") tally.bullishPremium += group.premium;
    else if (group.sentiment === "bearish")
      tally.bearishPremium += group.premium;
    tally.trades += group.trades;
    tallies.set(group.strike, tally);
  }
  return [...tallies.values()];
};

// The ladder strikes, ascending: the exposure display strikes (the GEX table rows) plus the
// max-pain strike, at most 81. No OI: no ladder.
export const profileStrikes = (
  oiRows: readonly OpenInterestRow[],
  spot: number | null,
  maxPainStrike: number | null
): number[] => {
  const strikes = displayStrikes(inRangeStrikes(oiRows, spot), spot).map(
    (row) => row.strike
  );
  if (maxPainStrike !== null && !strikes.includes(maxPainStrike))
    strikes.push(maxPainStrike);
  return strikes.sort((a, b) => a - b);
};

// The flow of `flow` on the given ladder rows; prints at other strikes count as off-ladder.
export const withProfileFlow = (
  rows: readonly StrikeProfileRow[],
  flow: StrikeProfileFlowInput
): StrikeProfiles => {
  const flows = new Map(
    strikeFlows(flow.groups).map((tally) => [tally.strike, tally])
  );
  let trades = 0;
  for (const tally of flows.values()) trades += tally.trades;
  let onLadder = 0;
  const strikes = rows.map((row): StrikeProfileRow => {
    const tally = flows.get(row.strike);
    onLadder += tally?.trades ?? 0;
    return {
      ...row,
      bearishPremium: tally?.bearishPremium ?? 0,
      bullishPremium: tally?.bullishPremium ?? 0,
      callVolume: tally?.callVolume ?? 0,
      putVolume: tally?.putVolume ?? 0,
      trades: tally?.trades ?? 0,
    };
  });
  return {
    flow: {
      complete: flow.complete,
      newestTradeAt: flow.newestTradeAt,
      offLadderTrades: trades - onLadder,
      oldestTradeAt: flow.oldestTradeAt,
      source: flow.source,
      trades,
    },
    strikes,
  };
};

// The strike profiles: ladder rows with their OI and holder payout (over every OI row), then
// the flow of `flow`.
export const strikeProfiles = (
  input: Readonly<{
    oiRows: readonly OpenInterestRow[];
    spot: number | null;
    maxPainStrike: number | null;
    flow: StrikeProfileFlowInput;
  }>
): StrikeProfiles => {
  const { oiRows, spot, maxPainStrike, flow } = input;
  const oi = new Map(oiRows.map((row) => [row.strike, row]));
  const ladder = profileStrikes(oiRows, spot, maxPainStrike);
  return withProfileFlow(
    ladder.map((strike) => ({
      bearishPremium: 0,
      bullishPremium: 0,
      callOpenInterest: oi.get(strike)?.callOpenInterest ?? 0,
      callVolume: 0,
      holderPayout: holderPayout(oiRows, strike),
      putOpenInterest: oi.get(strike)?.putOpenInterest ?? 0,
      putVolume: 0,
      strike,
      trades: 0,
    })),
    flow
  );
};

// The counted prints of the snapshot's order-flow page as profile flow. `firstPageOnly`: the
// provider has more pages.
export const pageProfileFlow = (
  events: readonly FlowEvent[],
  today: string,
  firstPageOnly: boolean
): StrikeProfileFlowInput => {
  const counted = events.filter((event) => isCountedPrint(event, today));
  const times = counted.map((event) => event.time).sort();
  return {
    complete: !firstPageOnly,
    groups: counted.map((event) => ({
      contracts: event.size,
      premium: event.premium,
      right: event.right,
      sentiment: event.sentiment,
      strike: event.strike,
      trades: 1,
    })),
    newestTradeAt: times.at(-1) ?? null,
    oldestTradeAt: times[0] ?? null,
    source: "quantdata_page",
  };
};
