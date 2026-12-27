import {
  FINVIZ_LIST_IDS,
  FINVIZ_LISTS,
  type FinvizListId,
} from "@darkfactory/api";

// The views of /finviz: one Finviz list, or the industry valuation. `?view=` keeps the view.

export type FinvizView = FinvizListId | "industries";

export const DEFAULT_FINVIZ_VIEW: FinvizView = "upgrades";

type SearchParam = string | readonly string[] | undefined;

/** Reads `?view=`; anything unknown opens the first view. */
export const parseFinvizView = (
  params: Readonly<Record<string, SearchParam>>
): FinvizView =>
  [...FINVIZ_LIST_IDS, "industries" as const].find(
    (view) => view === params["view"]
  ) ?? DEFAULT_FINVIZ_VIEW;

export const isPattern = (view: FinvizView): boolean =>
  view !== "industries" && FINVIZ_LISTS[view].kind === "pattern";

/** The chart patterns by name, for the pattern control. */
export const FINVIZ_PATTERNS = FINVIZ_LIST_IDS.filter(isPattern)
  .map((id) => ({ id, label: FINVIZ_LISTS[id].label }))
  .sort((left, right) => left.label.localeCompare(right.label));

/** The buttons of the page. "Chart patterns" opens the first pattern. */
export const FINVIZ_SECTIONS: readonly Readonly<{
  label: string;
  value: FinvizView;
}>[] = [
  { label: "Upgrades", value: "upgrades" },
  { label: "Downgrades", value: "downgrades" },
  { label: "Unusual volume", value: "unusual_volume" },
  { label: "New highs", value: "new_highs" },
  { label: "Chart patterns", value: "channel_up" },
  { label: "Industry valuation", value: "industries" },
];

/** The button that is active for `view`. */
export const sectionOf = (view: FinvizView): FinvizView =>
  isPattern(view) ? "channel_up" : view;

const compact = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
  notation: "compact",
});

/** What a cell shows when Finviz has no value. */
const NO_VALUE = "None";

const orNone = (
  value: number | null,
  format: (value: number) => string
): string => (value === null ? NO_VALUE : format(value));

export const compactText = (value: number | null): string =>
  orNone(value, (number) => compact.format(number));

export const usdCompactText = (value: number | null): string =>
  orNone(value, (number) => `$${compact.format(number)}`);

/** A price below 1 USD keeps 4 decimals. */
export const priceText = (value: number | null): string =>
  orNone(value, (number) => `$${number.toFixed(number < 1 ? 4 : 2)}`);

export const percentText = (value: number | null): string =>
  orNone(value, (number) => `${number.toFixed(2)}%`);

export const signedPercentText = (value: number | null): string =>
  orNone(value, (number) => `${number > 0 ? "+" : ""}${number.toFixed(2)}%`);

export const ratioText = (value: number | null): string =>
  orNone(value, (number) => number.toFixed(2));

/** Volume of the session as a multiple of the average, or null without both. */
export const relativeVolume = (
  volume: number | null,
  average: number | null
): number | null =>
  volume === null || average === null || average <= 0 ? null : volume / average;
