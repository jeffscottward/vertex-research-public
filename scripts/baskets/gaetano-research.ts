// Standalone Gaetano Research tracking bucket snapshot (2026-12-18 closing prices).
// Kept separate from the AI Buildout ETF. Tracking and research only: no orders, no shares,
// no arming, and no broker linkage.
import {
  type BasketMemberInput,
  type BasketSeed,
  validateBasketMembers,
} from "@darkfactory/db/server";

export type GaetanoSleeveId =
  | "networking"
  | "physical-ai"
  | "hyperscalers"
  | "other";

export type GaetanoOptionsGrade = "A" | "B" | "C" | "D";

export type GaetanoTradabilityTier =
  | "liquid-leaps"
  | "tradable-options"
  | "watchlist-only";

export type GaetanoSleeveSummary = Readonly<{
  id: GaetanoSleeveId;
  label: string;
  /** Whole-portfolio percentage printed on the 2026-12-18 snapshot. */
  wholePct: number;
  /** Invested-book percentage printed on the 2026-12-18 snapshot. */
  investedPct: number;
}>;

export type GaetanoHolding = Readonly<{
  symbol: string;
  sleeve: GaetanoSleeveId;
  /** Percentage of the whole portfolio (including 42.35% cash). */
  wholePct: number;
  /** Percentage of the invested equity book (57.65% of whole portfolio). */
  investedPct: number;
  /** Options-chain liquidity grade from the 2026-12-20 defined-risk screen. */
  optionsGrade: GaetanoOptionsGrade;
  /** Tradability classification under Vertex options-only / defined-risk rules. */
  tradability: GaetanoTradabilityTier;
}>;

export type GaetanoResearchSnapshot = Readonly<{
  presetId: "gaetano-research";
  bucketSymbol: "GAETANO";
  bucketName: "Gaetano Research";
  asOf: "2026-12-18";
  pricingBasis: "closing-prices";
  marketNoteId: "79b89859-a708-45b2-8d41-bb7ed870e835";
  cashPct: 42.35;
  investedPct: 57.65;
  sleeves: readonly GaetanoSleeveSummary[];
  holdings: readonly GaetanoHolding[];
}>;

const GAETANO_HOLDINGS: readonly GaetanoHolding[] = Object.freeze<
  GaetanoHolding[]
>([
  // Networking (9.88% whole / 17.14% invested)
  {
    investedPct: 5.89,
    optionsGrade: "B",
    sleeve: "networking",
    symbol: "COHR",
    tradability: "tradable-options",
    wholePct: 3.39,
  },
  {
    investedPct: 3.63,
    optionsGrade: "B",
    sleeve: "networking",
    symbol: "CRDO",
    tradability: "tradable-options",
    wholePct: 2.09,
  },
  {
    investedPct: 2.1,
    optionsGrade: "B",
    sleeve: "networking",
    symbol: "GFS",
    tradability: "tradable-options",
    wholePct: 1.21,
  },
  {
    investedPct: 1.97,
    optionsGrade: "B",
    sleeve: "networking",
    symbol: "SMTC",
    tradability: "tradable-options",
    wholePct: 1.14,
  },
  {
    investedPct: 1.96,
    optionsGrade: "A",
    sleeve: "networking",
    symbol: "AAOI",
    tradability: "liquid-leaps",
    wholePct: 1.13,
  },
  {
    investedPct: 1.31,
    optionsGrade: "B",
    sleeve: "networking",
    symbol: "LITE",
    tradability: "tradable-options",
    wholePct: 0.75,
  },
  {
    investedPct: 0.29,
    optionsGrade: "D",
    sleeve: "networking",
    symbol: "ALMU",
    tradability: "watchlist-only",
    wholePct: 0.16,
  },
  // Physical AI (12.65% whole / 21.95% invested)
  {
    investedPct: 5.92,
    optionsGrade: "B",
    sleeve: "physical-ai",
    symbol: "OUST",
    tradability: "tradable-options",
    wholePct: 3.41,
  },
  {
    investedPct: 3.65,
    optionsGrade: "C",
    sleeve: "physical-ai",
    symbol: "AMBA",
    tradability: "watchlist-only",
    wholePct: 2.11,
  },
  {
    investedPct: 3.43,
    optionsGrade: "C",
    sleeve: "physical-ai",
    symbol: "INDI",
    tradability: "watchlist-only",
    wholePct: 1.97,
  },
  {
    investedPct: 3.37,
    optionsGrade: "D",
    sleeve: "physical-ai",
    symbol: "VPG",
    tradability: "watchlist-only",
    wholePct: 1.94,
  },
  {
    investedPct: 2.32,
    optionsGrade: "A",
    sleeve: "physical-ai",
    symbol: "QCOM",
    tradability: "liquid-leaps",
    wholePct: 1.34,
  },
  {
    investedPct: 0.9,
    optionsGrade: "B",
    sleeve: "physical-ai",
    symbol: "CAT",
    tradability: "tradable-options",
    wholePct: 0.52,
  },
  {
    investedPct: 0.71,
    optionsGrade: "C",
    sleeve: "physical-ai",
    symbol: "BKSY",
    tradability: "watchlist-only",
    wholePct: 0.41,
  },
  {
    investedPct: 0.64,
    optionsGrade: "C",
    sleeve: "physical-ai",
    symbol: "CGNX",
    tradability: "watchlist-only",
    wholePct: 0.37,
  },
  {
    investedPct: 0.6,
    optionsGrade: "C",
    sleeve: "physical-ai",
    symbol: "MBLY",
    tradability: "watchlist-only",
    wholePct: 0.35,
  },
  {
    investedPct: 0.4,
    optionsGrade: "C",
    sleeve: "physical-ai",
    symbol: "INOD",
    tradability: "watchlist-only",
    wholePct: 0.23,
  },
  // Hyperscalers (20.46% whole / 35.49% invested)
  {
    investedPct: 8.66,
    optionsGrade: "A",
    sleeve: "hyperscalers",
    symbol: "META",
    tradability: "liquid-leaps",
    wholePct: 4.99,
  },
  {
    investedPct: 8.57,
    optionsGrade: "A",
    sleeve: "hyperscalers",
    symbol: "GOOG",
    tradability: "liquid-leaps",
    wholePct: 4.94,
  },
  {
    investedPct: 7.46,
    optionsGrade: "A",
    sleeve: "hyperscalers",
    symbol: "MSFT",
    tradability: "liquid-leaps",
    wholePct: 4.3,
  },
  {
    investedPct: 7.14,
    optionsGrade: "A",
    sleeve: "hyperscalers",
    symbol: "AMZN",
    tradability: "liquid-leaps",
    wholePct: 4.12,
  },
  {
    investedPct: 3.66,
    optionsGrade: "A",
    sleeve: "hyperscalers",
    symbol: "ORCL",
    tradability: "liquid-leaps",
    wholePct: 2.11,
  },
  // Other (14.66% whole / 25.43% invested)
  {
    investedPct: 6.82,
    optionsGrade: "B",
    sleeve: "other",
    symbol: "LMND",
    tradability: "tradable-options",
    wholePct: 3.93,
  },
  {
    investedPct: 5.54,
    optionsGrade: "D",
    sleeve: "other",
    symbol: "CAI",
    tradability: "watchlist-only",
    wholePct: 3.19,
  },
  {
    investedPct: 5.13,
    optionsGrade: "B",
    sleeve: "other",
    symbol: "TEM",
    tradability: "tradable-options",
    wholePct: 2.96,
  },
  {
    investedPct: 3.15,
    optionsGrade: "D",
    sleeve: "other",
    symbol: "OMDA",
    tradability: "watchlist-only",
    wholePct: 1.81,
  },
  {
    investedPct: 2.89,
    optionsGrade: "C",
    sleeve: "other",
    symbol: "VICR",
    tradability: "watchlist-only",
    wholePct: 1.67,
  },
  {
    investedPct: 1.02,
    optionsGrade: "C",
    sleeve: "other",
    symbol: "NKTR",
    tradability: "watchlist-only",
    wholePct: 0.59,
  },
  {
    investedPct: 0.87,
    optionsGrade: "A",
    sleeve: "other",
    symbol: "AKAM",
    tradability: "liquid-leaps",
    wholePct: 0.5,
  },
]);

const GAETANO_SLEEVES: readonly GaetanoSleeveSummary[] = Object.freeze<
  GaetanoSleeveSummary[]
>([
  {
    id: "networking",
    investedPct: 17.14,
    label: "Networking",
    wholePct: 9.88,
  },
  {
    id: "physical-ai",
    investedPct: 21.95,
    label: "Physical AI",
    wholePct: 12.65,
  },
  {
    id: "hyperscalers",
    investedPct: 35.49,
    label: "Hyperscalers",
    wholePct: 20.46,
  },
  {
    id: "other",
    investedPct: 25.43,
    label: "Other",
    wholePct: 14.66,
  },
]);

export const GAETANO_RESEARCH_SNAPSHOT: GaetanoResearchSnapshot = Object.freeze(
  {
    asOf: "2026-12-18",
    bucketName: "Gaetano Research",
    bucketSymbol: "GAETANO",
    cashPct: 42.35,
    holdings: GAETANO_HOLDINGS,
    investedPct: 57.65,
    marketNoteId: "79b89859-a708-45b2-8d41-bb7ed870e835",
    presetId: "gaetano-research",
    pricingBasis: "closing-prices",
    sleeves: GAETANO_SLEEVES,
  }
);

/**
 * Builds the validated tracking-only `GAETANO` BasketSeed for `scripts/baskets/seed.ts`.
 * The 29 individual invested percentages sum to 100.00% exactly, so each holding maps
 * directly to a 4-decimal custom weight summing to 1.0000 (`validateBasketMembers`).
 */
export const buildGaetanoBasketSeed = (): BasketSeed => {
  const members: BasketMemberInput[] = validateBasketMembers(
    GAETANO_RESEARCH_SNAPSHOT.holdings.map((holding) => ({
      symbol: holding.symbol,
      weight: (holding.investedPct / 100).toFixed(4),
    }))
  );
  return {
    members,
    name: GAETANO_RESEARCH_SNAPSHOT.bucketName,
    symbol: GAETANO_RESEARCH_SNAPSHOT.bucketSymbol,
  };
};
