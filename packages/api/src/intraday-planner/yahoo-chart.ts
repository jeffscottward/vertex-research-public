import { z } from "zod";

import { yahooSymbolOf } from "../signal-alerts.ts";
import type { PlannerBar } from "./sessions.ts";

/** Yahoo's longest 5-minute window, extended hours included. */
export const PLANNER_YAHOO_RANGES = { gappers: "1mo", plan: "60d" } as const;
export type PlannerYahooRange = keyof typeof PLANNER_YAHOO_RANGES;

export const plannerChartUrl = (
  symbol: string,
  range: PlannerYahooRange
): string =>
  `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbolOf(symbol))}?range=${PLANNER_YAHOO_RANGES[range]}&interval=5m&includePrePost=true`;

const column = z.array(z.number().nullable());
const ChartSchema = z.object({
  chart: z.object({
    result: z
      .tuple([
        z.object({
          indicators: z.object({
            quote: z.tuple([
              z.object({
                close: column,
                high: column,
                low: column,
                open: column,
                volume: column,
              }),
            ]),
          }),
          timestamp: z.array(z.number()),
        }),
      ])
      .rest(z.unknown()),
  }),
});

/** Ascending 5-minute bars of a Yahoo chart document; null when it holds none. Rows without a price are dropped. */
export const plannerBarsFromYahoo = (raw: unknown): PlannerBar[] | null => {
  const parsed = ChartSchema.safeParse(raw);
  if (!parsed.success) return null;
  const [{ indicators, timestamp }] = parsed.data.chart.result;
  const [quote] = indicators.quote;
  const bars = timestamp.flatMap((time, index): PlannerBar[] => {
    const [o, h, l, c] = [
      quote.open[index] ?? 0,
      quote.high[index] ?? 0,
      quote.low[index] ?? 0,
      quote.close[index] ?? 0,
    ];
    if (Math.min(o, h, l, c) <= 0) return [];
    return [
      {
        c,
        h,
        l,
        o,
        source: "yahoo",
        t: time * 1000,
        v: quote.volume[index] ?? 0,
      },
    ];
  });
  return bars.length === 0 ? null : bars.sort((a, b) => a.t - b.t);
};
