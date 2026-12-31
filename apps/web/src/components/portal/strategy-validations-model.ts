import {
  type InstantBacktestSeries,
  STRATEGY_VALIDATION_CASES_MAX,
  type StrategyValidationReport,
  type StrategyValidationSubmitInput,
  StrategyValidationSubmitInputSchema,
} from "@darkfactory/api";

import { isoDate } from "./backtest-runs-model.ts";

// Pure parts of the sealed validation section of the Optimizations page: the start form as a submit
// input, and the report values as text and chart paths.

export const VALIDATION_FAMILY_LABELS: Readonly<
  Record<StrategyValidationSubmitInput["family"], string>
> = {
  "macro-regime": "Macro regime",
  "swing-mean-reversion": "Swing mean reversion",
  "trend-following": "Trend following",
};

/**
 * The gate in words. The gate also fails while a required check has no input (the option twin, always):
 * that is "Incomplete", not a bad result.
 */
export const gateLabel = (
  status: StrategyValidationReport["gate"]["status"],
  failed: number | null
): string =>
  status === "fail"
    ? failed === 0
      ? "Incomplete"
      : "Fail"
    : status === "pass"
      ? "Pass"
      : "Pilot only";

export type ValidationRuleKind = "smaCross" | "breakout" | "dsl";

export const RULE_KIND_OPTIONS: readonly Readonly<{
  label: string;
  value: ValidationRuleKind;
}>[] = [
  { label: "Moving-average cross", value: "smaCross" },
  { label: "Breakout", value: "breakout" },
  { label: "Saved definitions", value: "dsl" },
];

/** The value lists of a fixed rule: one case is made for each combination. */
export const RULE_LISTS = {
  breakout: [
    { key: "entryLookback", label: "Entry lookbacks (bars)", short: "entry" },
    { key: "exitLookback", label: "Exit lookbacks (bars)", short: "exit" },
    {
      key: "trendSma",
      label: "Trend averages (bars, 0 = off)",
      short: "trend",
    },
  ],
  smaCross: [
    { key: "fast", label: "Fast averages (bars)", short: "fast" },
    { key: "slow", label: "Slow averages (bars)", short: "slow" },
  ],
} as const;

type FixedRuleKind = keyof typeof RULE_LISTS;
type ListKey = (typeof RULE_LISTS)[FixedRuleKind][number]["key"];

export type ValidationForm = Readonly<{
  name: string;
  family: StrategyValidationSubmitInput["family"];
  ruleKind: ValidationRuleKind;
  lists: Readonly<Record<ListKey, string>>;
  /** Ids of the chosen saved definitions. */
  definitionIds: readonly string[];
  symbol: string;
  from: string;
  to: string;
  costBps: number;
  /** Text, because an empty count must be filled in: nobody may skip the question. */
  priorCount: string;
  priorVariance: string;
  trainBars: number;
  testBars: number;
  warmupBars: number;
}>;

export const DEFAULT_VALIDATION_FORM: ValidationForm = {
  costBps: 5,
  definitionIds: [],
  family: "trend-following",
  from: "",
  lists: {
    entryLookback: "20, 55",
    exitLookback: "10, 20",
    fast: "10, 20, 50",
    slow: "100, 150, 200",
    trendSma: "0, 200",
  },
  name: "",
  priorCount: "",
  priorVariance: "",
  ruleKind: "smaCross",
  symbol: "",
  testBars: 252,
  to: "",
  trainBars: 1008,
  warmupBars: 500,
};

/** The form with a series chosen: its symbol and its whole date range. */
export const withSeries = (
  form: ValidationForm,
  series: InstantBacktestSeries
): ValidationForm => ({
  ...form,
  from: isoDate(series.firstT),
  symbol: series.symbol,
  to: isoDate(series.lastT),
});

const listEntries = (text: string): string[] => [
  ...new Set(
    text
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "")
  ),
];

type Case = StrategyValidationSubmitInput["cases"][number];

/** One case for each combination of the value lists; a fast average at or above the slow one is left out. */
const fixedRuleCases = (
  kind: FixedRuleKind,
  lists: ValidationForm["lists"]
): Case[] => {
  let combinations: Readonly<{ id: string; rule: Record<string, number> }>[] = [
    { id: "", rule: {} },
  ];
  for (const { key, short } of RULE_LISTS[kind])
    combinations = combinations.flatMap(({ id, rule }) =>
      listEntries(lists[key]).map((value) => ({
        id: `${id}${id === "" ? "" : ", "}${short} ${value}`,
        rule: { ...rule, [key]: Number(value) },
      }))
    );
  return combinations
    .filter(
      ({ rule }) =>
        kind === "breakout" || Number(rule["fast"]) < Number(rule["slow"])
    )
    .map(({ id, rule }) => ({ id, rule: { ...rule, kind } }) as Case);
};

type SavedDefinition = Extract<Case["rule"], { kind: "dsl" }>["definition"];

/** How many cases the form makes. */
export const caseCount = (form: ValidationForm): number =>
  form.ruleKind === "dsl"
    ? form.definitionIds.length
    : fixedRuleCases(form.ruleKind, form.lists).length;

const FIELD_LABELS: Readonly<
  Record<keyof StrategyValidationSubmitInput, string>
> = {
  cases: "Cases",
  costBps: "Cost per side",
  family: "Strategy family",
  from: "From",
  name: "Name",
  priorTrials: "Variants tried before",
  settings: "Windows",
  symbol: "Symbol",
  to: "To",
};

/**
 * The submit input of the form, or what to correct. `definitions` holds the content of each chosen
 * saved definition by its id.
 */
export const toValidationInput = (
  form: ValidationForm,
  definitions: ReadonlyMap<string, SavedDefinition>
):
  | Readonly<{ input: StrategyValidationSubmitInput }>
  | Readonly<{ error: string }> => {
  if (form.priorCount.trim() === "")
    return {
      error:
        "Enter how many variants of this idea were tried before. Enter 0 if there were none.",
    };
  if (form.symbol === "")
    return { error: "There are no stored daily bars to test on." };
  // A wrong entry must not drop its cases without a word.
  const wrong =
    form.ruleKind === "dsl"
      ? undefined
      : RULE_LISTS[form.ruleKind]
          .flatMap(({ key }) => listEntries(form.lists[key]))
          .find((entry) => !/^\d+$/u.test(entry));
  if (wrong !== undefined)
    return { error: `“${wrong}” is not a whole number of bars.` };
  const count = caseCount(form);
  if (count === 0)
    return {
      error:
        form.ruleKind === "dsl"
          ? "Choose at least one saved definition."
          : "The value lists make no case. A fast average must be shorter than the slow one.",
    };
  if (count > STRATEGY_VALIDATION_CASES_MAX)
    return {
      error: `The value lists make ${count} cases. The limit is ${STRATEGY_VALIDATION_CASES_MAX}.`,
    };
  const cases =
    form.ruleKind === "dsl"
      ? [...definitions].map(([id, definition]) => ({
          id: `${definition.name} (${id})`.slice(-120),
          rule: { definition, kind: "dsl" as const },
        }))
      : fixedRuleCases(form.ruleKind, form.lists);
  const input: StrategyValidationSubmitInput = {
    cases,
    costBps: form.costBps,
    family: form.family,
    from: form.from,
    name: form.name.trim(),
    priorTrials: {
      count: Number(form.priorCount),
      sharpeVariance:
        form.priorVariance.trim() === "" ? null : Number(form.priorVariance),
    },
    settings: {
      testBars: form.testBars,
      trainBars: form.trainBars,
      warmupBars: form.warmupBars,
    },
    symbol: form.symbol,
    to: form.to,
  };
  const issue =
    StrategyValidationSubmitInputSchema.safeParse(input).error?.issues[0];
  if (issue === undefined) return { input };
  const field = issue.path[0] as keyof StrategyValidationSubmitInput;
  return { error: `${FIELD_LABELS[field]}: ${issue.message}` };
};

/** A share as a percentage with a sign for a gain: 0.1234 -> "+12.3%". */
export const signedPercent = (value: number): string =>
  `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)}%`;

/** A probability or share without a sign: 0.25 -> "25%". */
export const percent = (value: number): string =>
  `${(value * 100).toFixed(0)}%`;

const CHART_POINTS = 600;

export type CurveChart = Readonly<{
  strategy: string;
  buyHold: string;
  low: number;
  high: number;
}>;

/** SVG paths of both curves on one log scale, with at most CHART_POINTS points each. */
export const curveChart = (
  curve: StrategyValidationReport["curve"],
  width: number,
  height: number
): CurveChart => {
  const last = curve.t.length - 1;
  const step = Math.max(1, Math.ceil(last / CHART_POINTS));
  const picks = curve.t.flatMap((_time, index) =>
    index % step === 0 || index === last ? [index] : []
  );
  const all = [...curve.strategy, ...curve.buyHold];
  const low = all.reduce((least, value) => Math.min(least, value));
  const high = all.reduce((most, value) => Math.max(most, value));
  const span = Math.log(high / low) || 1;
  const path = (values: readonly number[]) =>
    picks
      .map((index, position) => {
        const x = (index / last) * width;
        const y =
          height - (Math.log((values[index] as number) / low) / span) * height;
        return `${position === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join("");
  return {
    buyHold: path(curve.buyHold),
    high,
    low,
    strategy: path(curve.strategy),
  };
};
