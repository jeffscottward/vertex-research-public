// What: UI lab fixtures for the research lens pages: rotation matrix, sector rotation, deep value,
// congress trades, smart money, risk caps, market context (volatility, GEX, macro, news) and the
// valuation screen (fake values; real ticker symbols only as labels).
// Every value is fictional and deterministic. Never put real account data or real people here.
// Used by: apps/web/src/lab/entries/lenses.tsx.
import {
  type CongressTradesFeedOutput,
  type CongressTradeWindow,
  type DeepValueOutput,
  type DeepValueRow,
  type DeepValueScoreOutput,
  type GexIndexRow,
  type MacroSeries,
  type MarketContextOutput,
  type MarketRegimeOutput,
  type MarketVolatilityOutput,
  REGIME_CREDIT_STALE_SECONDS,
  REGIME_DAILY_STALE_SECONDS,
  REGIME_ETF_VOL_INDEX_IDS,
  REGIME_GAMMA_PUSH_STALE_SECONDS,
  REGIME_INDEX_SYMBOLS,
  REGIME_RESEARCH_ONLY_NOTE,
  type RotationCell,
  type RotationIndustry,
  type RotationMatrixOutput,
  type RotationPeriod,
  SECTOR_ROTATION_SECTORS,
  type SectorBreadthCalendar,
  type SectorRotationMapInput,
  type SectorRotationMapOutput,
  type SectorRotationPoint,
  type SectorRotationQuadrant,
  type SectorRotationSeries,
  type SmartMoneyRankingOutput,
  type SmartMoneyRankingRow,
  type SmartMoneySort,
  type SmartMoneyUnusualActivityOutput,
  VALUATION_LIMITS,
  VALUATION_RULE_IDS,
  type ValuationList,
  type ValuationScanInsider,
  type ValuationScanListOutput,
  type ValuationScanRow,
  type ValuationScreenRow,
  type VolatilitySeries,
} from "@darkfactory/api";

import type { SectorRotationUniversePreset } from "../../components/portal/sector-rotation/sector-rotation-client.ts";
import type { SmartMoneySettings } from "../../components/portal/smart-money/smart-money-params.ts";
import type { ValuationScanGateway } from "../../components/portal/valuation-scan-client.ts";
import type { ValuationScreenGateway } from "../../components/portal/valuation-screen-client.ts";
import {
  createSeededRandom,
  LAB_NOW,
  labBasePrice,
  labDaysAgo,
  labMinutesAgo,
  roundTo,
} from "./core.ts";

// ---------------------------------------------------------------- rotation matrix

const PERIOD_BARS: Readonly<Record<RotationPeriod, number>> = {
  "1D": 1,
  "1M": 21,
  "3M": 63,
  "6M": 126,
};

/** Fictional sectors -> industries -> [large, mid, small] symbols. */
const LAB_ROTATION_TREE = [
  {
    industries: [
      {
        large: "NVDA",
        mid: "MSFT",
        name: "Demo Semiconductors",
        small: "AAPL",
      },
      { large: "MSFT", mid: "AAPL", name: "Demo Software", small: "NVDA" },
    ],
    sector: "Technology",
  },
  {
    industries: [
      { large: "TSLA", mid: "AMZN", name: "Demo Autos", small: "IWM" },
      { large: "AMZN", mid: "TSLA", name: "Demo Online Retail", small: "QQQ" },
    ],
    sector: "Consumer Discretionary",
  },
  {
    industries: [
      { large: "GLD", mid: "SLV", name: "Demo Precious Metals", small: "DIA" },
    ],
    sector: "Materials",
  },
  {
    industries: [
      { large: "USO", mid: "SPY", name: "Demo Oil Producers", small: "IWM" },
    ],
    sector: "Energy",
  },
] as const;

const CAP_SIZES = { large: 180e9, mid: 6e9, small: 900e6 } as const;

export const labRotationMatrix = (
  period: RotationPeriod
): RotationMatrixOutput => {
  const random = createSeededRandom(`rotation-${period}`);
  const scale = Math.sqrt(PERIOD_BARS[period]);
  const ret = () => roundTo((random() - 0.45) * 4 * scale, 1);
  const industries: RotationIndustry[] = [];
  for (const branch of LAB_ROTATION_TREE)
    for (const industry of branch.industries) {
      const cells: RotationIndustry["cells"] = {};
      for (const cap of ["large", "mid", "small"] as const) {
        const value = ret();
        const brief = {
          marketCap: CAP_SIZES[cap],
          ret: value,
          symbol: industry[cap],
        };
        const cell: RotationCell = {
          breadth: roundTo(35 + random() * 40, 1),
          laggards: [],
          leaders: [brief],
          n: 6,
          retCapWeighted: roundTo(value * 1.1, 1),
          retMedian: value,
          symbols: [brief],
        };
        cells[cap] = cell;
      }
      const median = ret();
      industries.push({
        breadth: roundTo(30 + random() * 50, 1),
        cells,
        industry: industry.name,
        laggards: [],
        leaders: [],
        n: 12,
        retCapWeighted: roundTo(median * 1.2, 1),
        retMedian: median,
        sector: branch.sector,
        standouts: [],
      });
    }
  const ranked = [...industries]
    .sort((left, right) => Number(right.retMedian) - Number(left.retMedian))
    .map((industry, index) => ({
      ...industry,
      quintile: Math.min(5, index + 1),
      rank: index + 1,
    }));
  const brief = (industry: RotationIndustry) => ({
    industry: industry.industry,
    n: industry.n,
    retMedian: industry.retMedian,
    sector: industry.sector,
  });
  return {
    asOf: labDaysAgo(0),
    bars: PERIOD_BARS[period],
    bottom: ranked.slice(-2).map(brief),
    capLabels: {
      large: "Mega/Large (≥$10B)",
      mid: "Mid ($2–10B)",
      small: "Small ($0.3–2B)",
    },
    generatedAt: labMinutesAgo(90),
    industries: ranked,
    n: ranked.length * 12,
    ours: [
      {
        cap: "large",
        cell1M: "leading",
        cell3M: "leading",
        covered: true,
        industry: "Demo Semiconductors",
        opportunity: true,
        roles: ["wish"],
        sector: "Technology",
        symbol: "NVDA",
      },
      { covered: true, roles: ["held"], symbol: "GLD" },
    ],
    period,
    receivedAt: labMinutesAgo(5),
    sectors: LAB_ROTATION_TREE.map((branch) => {
      const value = ret();
      return {
        breadth: roundTo(30 + random() * 50, 1),
        industries: branch.industries.map((industry) => industry.name),
        laggards: [],
        leaders: [],
        n: branch.industries.length * 12,
        retCapWeighted: roundTo(value * 1.15, 1),
        retMedian: value,
        sector: branch.sector,
      };
    }),
    source: {
      bars: "Demo daily closes (fake data)",
      metadata: "Demo screener (fake data)",
    },
    standouts: [
      {
        cap: "large",
        industry: "Demo Semiconductors",
        marketCap: 180e9,
        ret: roundTo(12 * scale, 1),
        sector: "Technology",
        symbol: "NVDA",
        z: 2.8,
      },
    ],
    top: ranked.slice(0, 2).map(brief),
    universeSize: 1200,
  };
};

// ---------------------------------------------------------------- sector rotation

/** Ratio and momentum above or below 100 pick the quadrant. */
export const labQuadrant = (
  ratio: number,
  momentum: number
): SectorRotationQuadrant => {
  if (ratio >= 100) return momentum >= 100 ? "leading" : "weakening";
  return momentum >= 100 ? "improving" : "lagging";
};

/** Twelve points that drift around 100/100, one per week (or day). */
const labRotationSeries = (
  symbol: string,
  name: string | null,
  step: number
): SectorRotationSeries => {
  const random = createSeededRandom(`sector-${symbol}`);
  let ratio = 98 + random() * 4;
  let momentum = 98 + random() * 4;
  const points: SectorRotationPoint[] = [];
  for (let index = 11; index >= 0; index -= 1) {
    ratio = roundTo(ratio + (random() - 0.5) * 0.8, 2);
    momentum = roundTo(momentum + (random() - 0.5) * 0.8, 2);
    points.push({
      date: labDaysAgo(index * step),
      momentum,
      quadrant: labQuadrant(ratio, momentum),
      ratio,
    });
  }
  return {
    latest: {
      date: labDaysAgo(0),
      momentum,
      periods: 1,
      quadrant: labQuadrant(ratio, momentum),
      ratio,
      since: labDaysAgo(0),
    },
    name,
    points,
    symbol,
  };
};

export const labSectorRotationMap = (
  input: SectorRotationMapInput
): SectorRotationMapOutput => {
  const timeframe = input.timeframe ?? "weekly";
  const step = timeframe === "daily" ? 1 : 7;
  const universe = input.universe ?? { kind: "sectors" };
  const series =
    universe.kind === "custom"
      ? universe.symbols.map((symbol) => labRotationSeries(symbol, null, step))
      : SECTOR_ROTATION_SECTORS.map((sector) =>
          labRotationSeries(sector.symbol, sector.name, step)
        );
  return {
    asOf: labDaysAgo(0),
    benchmark: input.benchmark ?? "SPY",
    errors: [],
    generatedAt: labMinutesAgo(60),
    params: {
      momentumLag: 4,
      momentumSmoothing: 3,
      rsSmoothing: 4,
      trendWindow: 26,
    },
    series,
    source: universe.kind === "custom" ? "computed" : "stored",
    timeframe,
    universe: universe.kind,
  };
};

export const LAB_SECTOR_UNIVERSES: readonly SectorRotationUniversePreset[] = [
  {
    id: "sectors",
    label: `Sector ETFs (${SECTOR_ROTATION_SECTORS.length})`,
    universe: { kind: "sectors" },
  },
  {
    id: "watchlist",
    label: "Watchlist: Demo watchlist (6)",
    universe: {
      kind: "custom",
      symbols: ["AAPL", "NVDA", "MSFT", "TSLA", "AMZN", "QQQ"],
    },
  },
  {
    id: "basket-demo",
    label: "Basket: Demo metals basket (3)",
    universe: { kind: "custom", symbols: ["GLD", "SLV", "USO"] },
  },
];

// ---------------------------------------------------------------- deep value

const labDeepValueRow = (
  symbol: string,
  rank: number,
  total: number
): DeepValueRow => {
  const price = roundTo(labBasePrice(symbol) / 20, 2);
  return {
    asOf: labDaysAgo(1),
    coverage: 4,
    criteria: {
      entry: { evidence: "Demo: near 52-week low.", score: total > 6 ? 2 : 0 },
      risk: { evidence: "Demo: debt ÷ equity 0.40.", score: total > 5 ? 2 : 1 },
      timeHorizon: { evidence: "Demo: 30 months of cash runway.", score: 2 },
      upside: { evidence: "Demo: EV/sales below peer median.", score: 1 },
    },
    errors: [],
    flags: price < 5 ? [{ id: "low-price", label: "Low price (< $5)" }] : [],
    industry: "Demo Industrials",
    marketCap: roundTo(price * 60e6, 0),
    metrics: { evSales: roundTo(0.4 + rank * 0.3, 2) },
    name: `Demo ${symbol} Holdings (fake)`,
    normalized: roundTo((total / 8) * 16, 1),
    price,
    rank,
    reasons: [`Time horizon: Demo runway for ${symbol} (fake).`],
    roles:
      rank === 1 ? ["wish list", "low-price universe"] : ["low-price universe"],
    symbol,
    total,
  };
};

const DEEP_VALUE_SYMBOLS = ["SLV", "IWM", "USO", "AMZN", "NVDA", "AAPL"];

export const labDeepValue = (): DeepValueOutput => ({
  counts: {
    ours: 1,
    scored: DEEP_VALUE_SYMBOLS.length,
    universe: DEEP_VALUE_SYMBOLS.length,
    withErrors: 0,
  },
  criteria: [
    { id: "timeHorizon", label: "Time horizon", lens: "TRUE", proxy: "Runway" },
    { id: "risk", label: "Risk", lens: "TRUE", proxy: "Debt ÷ equity" },
    { id: "upside", label: "Upside", lens: "TRUE", proxy: "Peer median" },
    { id: "entry", label: "Entry", lens: "TRUE", proxy: "52-week range" },
  ],
  cutoffs: {
    flags: { penny: 1 },
    note: "Demo cutoffs for the UI lab.",
    scoring: { runwayMonths: [12, 24] },
    universe: {
      maxMarketCap: 1e9,
      maxPrice: 10,
      minDollarVolume: 100e3,
      minMarketCap: 50e6,
    },
  },
  generatedAt: labMinutesAgo(120),
  method: "Demo TRUE SLAP lens (fake data)",
  receivedAt: labMinutesAgo(5),
  rows: DEEP_VALUE_SYMBOLS.map((symbol, index) =>
    labDeepValueRow(symbol, index + 1, 8 - index)
  ),
  sources: { fundamentals: "Demo filings", prices: "Demo prices" },
});

export const labDeepValueScore = (symbol: string): DeepValueScoreOutput => {
  const {
    rank: _rank,
    errors: _errors,
    ...row
  } = labDeepValueRow(symbol, 2, 6);
  return { ...row, errors: [], peerMedian: { evSales: 1.3, n: 9 }, roles: [] };
};

// ---------------------------------------------------------------- congress trades

const LAB_MEMBERS = [
  { chamber: "house", member: "Rep. Demo Member (fake)" },
  { chamber: "senate", member: "Sen. Sample Legislator (fake)" },
  { chamber: "house", member: "Rep. Fixture Representative (fake)" },
  { chamber: "senate", member: "Sen. Test Delegate (fake)" },
] as const;

// null cycles to "other".
const LAB_TRADE_TYPES = [
  "purchase",
  "sale",
  "sale_partial",
  "exchange",
  "purchase",
  null,
] as const;
const LAB_HOLDERS = ["self", "spouse", "joint", null] as const;
const LAB_TICKERS = ["DEMO", "FAKE", "TEST", null] as const;

// Lab links point at the real disclosure sites; these document ids do not exist.
const labCongressUrl = (chamber: "house" | "senate", docId: string): string =>
  chamber === "house"
    ? `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/${docId}.pdf`
    : `https://efdsearch.senate.gov/search/view/ptr/${docId}/`;

const labCongressDocId = (chamber: "house" | "senate", index: number) =>
  chamber === "house"
    ? String(90_000_000 + index)
    : `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

type LabFiling = CongressTradesFeedOutput["filings"][number];

/** One fake trade row for a parsed lab filing; the index picks the varied fields. */
const labCongressTrade = (
  index: number,
  ago: number,
  filing: LabFiling
): CongressTradesFeedOutput["trades"][number] => {
  const ticker = LAB_TICKERS[index % LAB_TICKERS.length] ?? null;
  const traded = index % 4 !== 3;
  return {
    amends: filing.amends,
    amountHigh: 15_000,
    amountLabel: "$1,001 - $15,000",
    amountLow: 1001,
    asset: `${ticker ?? "Demo bond"} fixture asset (fake)`,
    assetType: ticker === null ? null : "ST",
    chamber: filing.chamber,
    delayDays: traded ? 10 + index : null,
    docId: filing.docId,
    filedOn: filing.filedOn,
    holder: LAB_HOLDERS[index % LAB_HOLDERS.length] ?? null,
    member: filing.member,
    rowNumber: 1,
    ticker,
    transactionDate: traded ? labDaysAgo(ago + 10 + index) : null,
    transactionType: LAB_TRADE_TYPES[index % LAB_TRADE_TYPES.length] ?? "other",
    url: filing.url,
  };
};

export const labCongressFeed = (
  days: CongressTradeWindow
): CongressTradesFeedOutput => {
  const count = Math.max(3, Math.round(days / 3));
  const roster = Array.from({ length: 8 }, () => LAB_MEMBERS)
    .flat()
    .slice(0, count);
  const filings: CongressTradesFeedOutput["filings"] = [];
  const trades: CongressTradesFeedOutput["trades"] = [];
  for (const [index, person] of roster.entries()) {
    const { chamber, member } = person;
    const docId = labCongressDocId(chamber, index);
    const ago = Math.floor((index * days) / count);
    const filedOn = labDaysAgo(ago);
    const url = labCongressUrl(chamber, docId);
    // Every fifth filing is a scanned image the parser cannot read.
    const parsed = index % 5 !== 4;
    filings.push({
      amends: index % 7 === 6,
      chamber,
      docId,
      filedOn,
      member,
      parserVersion: "lab-1",
      reason: parsed ? null : "scanned_image",
      rowCount: parsed ? 1 : 0,
      stateDistrict: chamber === "house" ? "ZZ01" : null,
      status: parsed ? "parsed" : "unparsed",
      url,
    });
    if (!parsed) continue;
    trades.push(labCongressTrade(index, ago, filings.at(-1) as LabFiling));
  }

  const unparsed = filings.filter((filing) => filing.status === "unparsed");
  return {
    coverage: [
      {
        chamber: "house",
        lastOkAt: LAB_NOW,
        lastRunAt: new Date(LAB_NOW.getTime() - 5 * 60_000),
        lastStatus: "ok",
        overdue: false,
      },
      {
        chamber: "senate",
        lastOkAt: new Date(LAB_NOW.getTime() - 40 * 3_600_000),
        lastRunAt: new Date(LAB_NOW.getTime() - 2 * 3_600_000),
        lastStatus: "failed",
        overdue: true,
      },
    ],
    filings,
    members: [...new Set(filings.map((filing) => filing.member))].sort(),
    receivedAt: LAB_NOW,
    source: "Demo disclosure ledger (fake data)",
    trades,
    unparsed: {
      byReason: {
        layout_unknown: 0,
        no_transactions: 0,
        scanned_image: unparsed.length,
      },
      total: unparsed.length,
    },
  };
};

// ---------------------------------------------------------------- smart money

/** Fake large-trade premium per ticker for one session: [ticker, bullish, bearish, trades, volume]. */
const LAB_SMART_MONEY_BASE = [
  ["DEMO", 4_200_000, 900_000, 14, 6400],
  ["FAKE", 650_000, 3_100_000, 9, 3900],
  ["TEST", 1_800_000, 1_750_000, 11, 5200],
  ["SMPL", 2_400_000, 300_000, 6, 2100],
  ["FXTR", 120_000, 1_400_000, 4, 1300],
  ["MOCK", 900_000, 0, 2, 450],
] as const;

/** The newest `count` weekdays up to LAB_NOW, newest first. */
const labWeekdays = (count: number): string[] => {
  const days: string[] = [];
  for (let ago = 0; days.length < count; ago += 1) {
    const day = labDaysAgo(ago);
    const weekday = new Date(`${day}T12:00:00.000Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) days.push(day);
  }
  return days;
};

const SMART_MONEY_SORT_KEYS: Readonly<
  Record<SmartMoneySort, (row: SmartMoneyRankingRow) => number>
> = {
  net_bearish: (row) => -row.netPremium,
  net_bullish: (row) => row.netPremium,
  total: (row) => row.premium,
};

/** A fake smart-money ranking over the newest 1, 5 or 20 lab sessions; the server-side filters run here. */
export const labSmartMoneyRanking = ({
  sessions,
  sort,
  ticker,
}: SmartMoneySettings): SmartMoneyRankingOutput => {
  const dates = labWeekdays(sessions);
  const all = LAB_SMART_MONEY_BASE.map(
    ([symbol, bullish, bearish, trades, volume], index) => {
      // Each later ticker trades on fewer of the sessions, so the Sessions column varies.
      const present = Math.max(1, sessions - index);
      return {
        bearishPremium: bearish * present,
        bullishPremium: bullish * present,
        netPremium: (bullish - bearish) * present,
        premium: (bullish + bearish) * present,
        rank: 0,
        sessionsPresent: present,
        ticker: symbol,
        tradeCount: trades * present,
        volume: volume * present,
      };
    }
  );
  const key = SMART_MONEY_SORT_KEYS[sort];
  const rows = all
    .filter((row) => ticker === "" || row.ticker === ticker)
    .sort((left, right) => key(right) - key(left))
    .map((row, index) => ({ ...row, rank: index + 1 }));
  const sum = (pick: (row: SmartMoneyRankingRow) => number) =>
    rows.reduce((total, row) => total + pick(row), 0);
  const capturedAt = new Date(LAB_NOW.getTime() - 10 * 60_000);
  return {
    capturedAt,
    coverage: {
      capturedAt,
      lastAttemptAt: capturedAt,
      lastMessage: null,
      overdueSince: null,
      sessionDate: labDaysAgo(0),
      state: "fresh",
      status: "partial",
    },
    delay: "Demo intraday capture, about 15 minutes behind (fake data)",
    history: {
      from: labDaysAgo(400),
      noData: 9,
      pending: 14,
      stored: 262,
      weekdays: 285,
    },
    receivedAt: LAB_NOW,
    rows,
    sessions: dates.map((sessionDate, index) => ({
      capturedAt:
        index === 0
          ? capturedAt
          : new Date(`${dates[index - 1]}T13:00:00.000Z`),
      sessionDate,
      status: index === 0 ? "partial" : "complete",
    })),
    source: "Demo large options trades (fake data)",
    totals: {
      bearishPremium: sum((row) => row.bearishPremium),
      bullishPremium: sum((row) => row.bullishPremium),
      netPremium: sum((row) => row.netPremium),
      premium: sum((row) => row.premium),
      tickers: rows.length,
    },
  };
};

const LAB_UNUSUAL_CONTRACTS = [
  ["NVDA", "2026-12-18", 145, "call", "bullish", 5_200_000, 67_000, 5000, 14],
  ["NDX", "2026-12-18", 21_200, "call", "bullish", 3_800_000, 48_000, 3200, 9],
  ["SPY", "2026-12-18", 580, "put", "bearish", 2_900_000, 62_000, 6500, 11],
  ["QQQ", "2026-12-18", 515, "call", "bullish", 2_100_000, 29_500, 2200, 7],
  ["IWM", "2026-12-18", 230, "put", "bearish", 1_700_000, 34_000, 3800, 5],
  ["SPX", "2026-12-18", 5900, "call", "bullish", 4_400_000, 18_200, 1400, 6],
] as const;

/** Fictional unusual option contracts for /lab/smart-money (matches O25 mock). */
export const labSmartMoneyUnusualActivity = (
  ticker = ""
): SmartMoneyUnusualActivityOutput => {
  const windowEnd = new Date(LAB_NOW.getTime() - 10 * 60_000);
  const windowStart = new Date(windowEnd.getTime() - 24 * 3_600_000);
  const rows = LAB_UNUSUAL_CONTRACTS.filter(
    ([sym]) => ticker === "" || sym === ticker
  )
    .map(
      ([
        sym,
        expiry,
        strike,
        right,
        sentiment,
        premium,
        volume,
        oi,
        trades,
      ]) => ({
        bearishPremium: sentiment === "bearish" ? premium : 0,
        bullishPremium: sentiment === "bullish" ? premium : 0,
        contract: `${sym} ${expiry} ${strike}${right === "call" ? "C" : "P"}`,
        expiry,
        lastTradedAt: windowEnd,
        openInterest: oi,
        premium,
        right,
        sentiment,
        strike,
        ticker: sym,
        trades,
        unusual: true,
        volOiRatio: Number((volume / oi).toFixed(2)),
        volume,
        volumeOverOi: volume > oi,
      })
    )
    .sort((a, b) => b.premium - a.premium);
  return {
    coveredTickers: ["SPY", "SPX", "QQQ", "NDX", "IWM", "NVDA"],
    delay: "Demo stored option prints (fake data)",
    hours: 24,
    receivedAt: LAB_NOW,
    rows,
    source: "QuantData order-flow/consolidated (fake lab data)",
    windowEnd,
    windowStart,
  };
};

// ---------------------------------------------------------------- market context

const volSeries = (value: number, change1d: number, pct1y: number) =>
  ({
    asOf: labDaysAgo(0),
    change1d,
    pct1y,
    stale: false,
    value,
  }) satisfies VolatilitySeries;

export const LAB_MARKET_VOLATILITY: MarketVolatilityOutput = {
  implied: { band: "normal", impliedPct: 1.1, multiple: 0.38 },
  sourceErrors: [],
  spread: volSeries(6.5, -1, 70),
  spx: {
    movePct: -0.42,
    price: 5812.4,
    quoteTime: `${labDaysAgo(0)}T20:00:00.000Z`,
    sessionDate: labDaysAgo(0),
    sessionOpen: false,
  },
  vix: volSeries(17.4, 0.6, 58),
  vixeq: volSeries(23.9, -0.4, 61),
  vvix: volSeries(94.2, 1.8, 47),
};

const gexRow = (symbol: "SPY" | "QQQ", spot: number, net: number) =>
  ({
    callWall: roundTo(spot * 1.02, 0),
    fadeNote: null,
    flip: roundTo(spot * 1.01, 2),
    netChex: -4e8,
    netDex: 2.5e9,
    netGex: net,
    netVex: 1.2e9,
    notes: [`Demo note for ${symbol} (fake data)`],
    putWall: roundTo(spot * 0.97, 0),
    regime: net < 0 ? "amplified" : "dampened",
    spot,
    spotVsFlip: "below",
    status: "ok",
    symbol,
    zeroDte: {
      callWall: roundTo(spot * 1.01, 0),
      expiry: labDaysAgo(0),
      flip: roundTo(spot * 1.005, 2),
      netGex: roundTo(net / 10, 0),
      putWall: roundTo(spot * 0.99, 0),
    },
  }) satisfies GexIndexRow;

const macro = (
  id: string,
  label: string,
  value: number,
  group: MacroSeries["group"]
): MacroSeries => ({
  change1d: -0.02,
  change1m: 0.12,
  change1w: 0.05,
  change1y: -0.3,
  date: labDaysAgo(1),
  group,
  id,
  label,
  pct1y: 64,
  source: "Demo macro feed",
  sourceUrl: "https://example.test/macro",
  stale: false,
  status: "ok",
  units: "%",
  value,
});

export const LAB_MARKET_CONTEXT: MarketContextOutput = {
  generatedAt: labMinutesAgo(2),
  gex: {
    asOf: labMinutesAgo(10),
    index: [
      gexRow("SPY", labBasePrice("SPY"), -8.4e9),
      gexRow("QQQ", labBasePrice("QQQ"), 3.1e9),
    ],
    label: "Demo GEX estimate (fake data).",
    oiSession: labDaysAgo(1),
  },
  macro: {
    asOf: labMinutesAgo(20),
    events: [{ date: labDaysAgo(-2), name: "Demo jobs report", time: "08:30" }],
    regimes: [{ id: "curve", label: "normal", rule: "10y-2y < 0 inverted" }],
    series: [
      macro("DEMO10Y", "Demo 10-year yield", 4.21, "rates"),
      macro("DEMO2Y", "Demo 2-year yield", 3.94, "rates"),
    ],
  },
  missing: [],
  news: {
    asOf: labMinutesAgo(4),
    headlines: [
      {
        materiality: "medium",
        publishedAt: labMinutesAgo(30),
        publisher: "Demo Wire",
        sentiment: 0.2,
        theme: "Demo rates theme",
        title: "Demo headline: index drifts in quiet session (fake)",
        url: "https://example.test/news/1",
      },
    ],
    themes: [
      {
        count24h: 14,
        count72h: 31,
        id: "demo_rates",
        label: "Demo rates theme",
        sentiment24h: 0.12,
        shock: false,
      },
    ],
  },
  sections: {
    gex: { stateAt: labMinutesAgo(12), status: "ok" },
    macro: { stateAt: labMinutesAgo(20), status: "ok" },
    news: { stateAt: labMinutesAgo(5), status: "ok" },
  },
  stale: false,
};

export const LAB_MARKET_REGIME: MarketRegimeOutput = {
  etfs: REGIME_INDEX_SYMBOLS.map((symbol) => {
    const hasGamma = symbol === "SPY" || symbol === "QQQ";
    const base = labBasePrice(symbol);
    const asOfDay = labDaysAgo(1);
    return {
      breadth90: {
        ageSeconds: 3600,
        armedOn: null,
        asOf: labMinutesAgo(15),
        detail: "Demo NYSE Breadth-90 IDLE.",
        latestAdvPct: 58.2,
        latestDate: asOfDay,
        latestFinal: true,
        latestKind: "NEUTRAL",
        latestUpPct: 61.4,
        scope: "market_wide",
        sessionsLeft: null,
        signalState: "IDLE",
        source: "breadth90",
        stale: false,
        staleLimitSeconds: REGIME_DAILY_STALE_SECONDS,
        state: "idle",
        strict: false,
      },
      credit: {
        ageSeconds: 86_400,
        asOf: asOfDay,
        detail: "Demo US HY OAS 3.25% — calm.",
        hyOas: 3.25,
        hyOasBps: 325,
        hyOasChange20dBps: -8,
        hyOasPct1y: 28,
        igOas: 0.94,
        scope: "market_wide",
        source: "openbb_macro:HY_OAS",
        stale: false,
        staleLimitSeconds: REGIME_CREDIT_STALE_SECONDS,
        state: "calm",
      },
      dealerGamma: {
        ageSeconds: hasGamma ? 300 : null,
        asOf: hasGamma ? labMinutesAgo(5) : null,
        callWall: hasGamma ? roundTo(base * 1.03, 2) : null,
        detail: hasGamma
          ? `Demo ${symbol} positive gamma.`
          : `No dealer gamma feed for ${symbol}.`,
        flip: hasGamma ? roundTo(base * 0.985, 2) : null,
        netGex: hasGamma ? 950_000_000 : null,
        oiSession: hasGamma ? asOfDay : null,
        putWall: hasGamma ? roundTo(base * 0.96, 2) : null,
        scope: "etf",
        source: hasGamma ? "market_context_gex" : "none",
        spot: hasGamma ? roundTo(base, 2) : null,
        spotVsFlip: hasGamma ? "above" : null,
        stale: false,
        staleLimitSeconds: REGIME_GAMMA_PUSH_STALE_SECONDS,
        state: hasGamma ? "positive" : "not_covered",
        upstreamRegime: hasGamma ? "dampened" : null,
      },
      hasStaleInputs: false,
      missingCount: 0,
      mixedDrivers: [],
      staleCount: 0,
      summary: "risk_on",
      symbol,
      trend: {
        ageSeconds: 3600,
        asOf: asOfDay,
        close: roundTo(base, 2),
        detail: `Demo ${symbol} above SMA50 and SMA200.`,
        pctVsSma50: 2.1,
        pctVsSma200: 7.4,
        scope: "etf",
        sessions: 252,
        sma50: roundTo(base * 0.979, 2),
        sma50AboveSma200: true,
        sma200: roundTo(base * 0.931, 2),
        source: "market_daily_series",
        stale: false,
        staleLimitSeconds: REGIME_DAILY_STALE_SECONDS,
        state: "uptrend",
      },
      volatility: {
        ageSeconds: 900,
        asOf: asOfDay,
        atmIv30d: 0.165,
        detail: "Demo VIX 15.80 (calm), contango.",
        etfVolIndex: symbol === "SPY" ? 15.8 : 19.2,
        etfVolIndexId: REGIME_ETF_VOL_INDEX_IDS[symbol],
        ivPercentile: 32,
        scope: "market_wide",
        source: "openbb_vol_context",
        stale: false,
        staleLimitSeconds: REGIME_DAILY_STALE_SECONDS,
        state: "calm",
        termStructure: "contango",
        vix: 15.8,
        vix3mVix6m: 0.96,
        vix9dVix: 0.91,
        vixVix3m: 0.89,
      },
    };
  }),
  generatedAt: LAB_NOW.toISOString(),
  overall: {
    missingPillarCount: 0,
    staleEtfs: [],
    stalePillarCount: 0,
    summary: "risk_on",
  },
  researchOnlyNote: REGIME_RESEARCH_ONLY_NOTE,
};

// ---------------------------------------------------------------- sector breadth

/** The 65 weekdays that end today (fictional sessions; holidays are not skipped in the lab). */
const labBreadthSessions = (): string[] => {
  const out: string[] = [];
  for (let back = 0; out.length < 65; back += 1) {
    const day = labDaysAgo(back);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) out.unshift(day);
  }
  return out;
};

/**
 * A fake breadth calendar: a seeded walk per sector, a launch session 20 sessions back, one
 * low-coverage cell and one empty session column. MOCK data, not market data.
 */
export const labSectorBreadthCalendar = (): SectorBreadthCalendar => {
  const sessions = labBreadthSessions();
  const gap = sessions[30] as string;
  const sectors = SECTOR_ROTATION_SECTORS.map((sector, index) => {
    const random = createSeededRandom(`breadth:${sector.symbol}`);
    const members = 20 + ((index * 7) % 60);
    let share = 0.3 + random() * 0.4;
    return {
      cells: sessions.map((session, at) => {
        share = Math.min(1, Math.max(0, share + (random() - 0.5) * 0.18));
        if (session === gap)
          return {
            above: 0,
            eligible: 0,
            members,
            session,
            status: "no-data" as const,
            value: null,
          };
        if (index === 2 && at === sessions.length - 3)
          return {
            above: 3,
            eligible: Math.floor(members * 0.7),
            members,
            session,
            status: "low-coverage" as const,
            value: null,
          };
        const above = Math.round(share * members);
        return {
          above,
          eligible: members,
          members,
          session,
          status: "ok" as const,
          value: Math.round((100 * above) / members),
        };
      }),
      name: sector.name,
      symbol: sector.symbol,
    };
  });
  return {
    asOf: sessions.at(-1) as string,
    expectedSession: sessions.at(-1) as string,
    freshness: "current",
    lastRun: {
      at: LAB_NOW.toISOString(),
      status: "complete",
      summary: "503 of 503 due members read, 0 failed, 0 not reached",
    },
    launchSession: sessions[45] as string,
    membership: {
      acceptedAt: LAB_NOW.toISOString(),
      lastAttempt: {
        at: LAB_NOW.toISOString(),
        reason: null,
        status: "accepted",
      },
      memberCount: 503,
      revisionId: 1_000_001,
    },
    sectors,
    sessions,
  };
};

// Valuation screen.
type Shape = Readonly<{
  list: ValuationList;
  values: readonly [number | null, number | null, number | null, number | null];
  marketCap: number | null;
  return1y: number | null;
}>;

// P/S, LT debt/equity, net margin, P/B. Fake numbers chosen to show every list.
const SHAPES: readonly Shape[] = [
  {
    list: "outside",
    marketCap: 80e9,
    return1y: 0.14,
    values: [8.7, 0, 0.23, 8.5],
  },
  {
    list: "wide",
    marketCap: 6e9,
    return1y: 0.45,
    values: [0.9, 1.0, 0.06, 6.4],
  },
  {
    list: "wide",
    marketCap: 4.6e9,
    return1y: 0.9,
    values: [1.2, 0, 0.05, 8.3],
  },
  {
    list: "full",
    marketCap: 3.2e9,
    return1y: 0.31,
    values: [0.6, 0.05, 0.06, 1.8],
  },
  {
    list: "full",
    marketCap: 9.5e9,
    return1y: -0.12,
    values: [0.9, 0, 0.12, 2.0],
  },
  {
    list: "undecided",
    marketCap: null,
    return1y: null,
    values: [null, null, null, null],
  },
];

const status = (
  id: (typeof VALUATION_RULE_IDS)[number],
  value: number | null
) => {
  if (value === null) return "noData" as const;
  const pass =
    id === "netMargin"
      ? value > VALUATION_LIMITS[id]
      : value < VALUATION_LIMITS[id];
  return pass ? ("pass" as const) : ("fail" as const);
};

/** A deterministic fake row: the shape follows the symbol's character codes. */
export const labValuationRow = (symbol: string): ValuationScreenRow => {
  const code = [...symbol].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const shape = SHAPES[code % SHAPES.length] as Shape;
  return {
    balanceDate: shape.list === "undecided" ? null : "2026-09-30",
    equity: shape.list === "undecided" ? null : 1e9,
    errors: [],
    list: shape.list,
    longTermDebt: shape.values[1] === null ? null : shape.values[1] * 1e9,
    longTermDebtReported: shape.list === "undecided" ? null : true,
    marketCap: shape.marketCap,
    name: `${symbol} Demo Co (fake)`,
    netIncomeTtm: null,
    nonUsdFiler: false,
    price: shape.list === "undecided" ? null : 42,
    priceAsOf: "2026-12-14",
    return1y: shape.return1y,
    revenueTtm: null,
    rules: VALUATION_RULE_IDS.map((id, index) => ({
      id,
      limit: VALUATION_LIMITS[id],
      status: status(id, shape.values[index] ?? null),
      value: shape.values[index] ?? null,
    })),
    symbol,
    ttmThrough: shape.list === "undecided" ? null : "2026-09-30",
    underFiveBillion: shape.marketCap === null ? null : shape.marketCap < 5e9,
  };
};

export const labValuationScreenGateway: ValuationScreenGateway = {
  favorites: () => Promise.resolve(null),
  saveFavorites: () => Promise.resolve(),
  screen: (symbol) => Promise.resolve(labValuationRow(symbol)),
};

// Whole-market valuation scan: fake rows built on the per-symbol fake rows (SIF and WGO land in
// the full list, GIII in the wide net).
const labScanRow = (
  symbol: string,
  insider: ValuationScanInsider | null
): ValuationScanRow => {
  const row = labValuationRow(symbol);
  return {
    balanceDate: row.balanceDate,
    cik: null,
    equity: row.equity,
    industry: "Demo industry (fake)",
    insider,
    list: row.list,
    longTermDebt: row.longTermDebt,
    longTermDebtReported: row.longTermDebtReported,
    marketCap: row.marketCap,
    name: `${symbol} Demo Co (fake)`,
    netIncomeTtm: row.netIncomeTtm,
    price: row.price,
    revenueTtm: row.revenueTtm,
    rules: row.rules,
    sector: "Demo sector (fake)",
    symbol,
    ttmThrough: row.ttmThrough,
    underFiveBillion: row.underFiveBillion,
  };
};

export const LAB_VALUATION_SCAN: ValuationScanListOutput = {
  insider: {
    available: true,
    days: 30,
    lastOkAt: "2026-12-14T12:00:00.000Z",
    newestCompleteDay: "2026-12-13",
    overdue: false,
  },
  matched: 3,
  rows: [
    labScanRow("SIF", {
      buyers: 3,
      cluster: true,
      filings: 4,
      lastAcceptedAt: "2026-12-12T21:05:00.000Z",
      value: 412_000,
      valueIncomplete: false,
    }),
    labScanRow("WGO", null),
    labScanRow("GIII", {
      buyers: 1,
      cluster: false,
      filings: 1,
      lastAcceptedAt: "2026-12-02T20:30:00.000Z",
      value: 95_000,
      valueIncomplete: true,
    }),
  ],
  run: {
    asOf: "2026-12-14",
    collectedAt: "2026-12-14T23:00:00.000Z",
    counts: { full: 2, outside: 4100, undecided: 900, wide: 1 },
    source: "Demo scan (fake data)",
    stored: 5003,
    universe: 5600,
  },
};

export const labValuationScanGateway: ValuationScanGateway = {
  list: () => Promise.resolve(LAB_VALUATION_SCAN),
};
