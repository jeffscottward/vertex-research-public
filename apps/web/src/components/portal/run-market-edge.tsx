import type { RunMarketEdge } from "@darkfactory/api";
import { useId } from "react";

import { alphaText } from "./portfolio-combos-edge.tsx";

// One backtest against SPY, on both backtest detail pages. The server calculates everything
// (packages/api/src/run-market-edge.ts); this file only shows it. Research only.

type Missing = RunMarketEdge["missing"];

const count = (value: number, noun: string): string =>
  `${value.toLocaleString("en-US")} ${noun}${value === 1 ? "" : "s"}`;

/** Why there is no alpha; null when there is one. */
export const marketEdgeProblem = ({
  reason,
  shared,
  sourceReason,
  symbol,
}: RunMarketEdge): string | null => {
  switch (reason) {
    case null:
      return null;
    case "no-benchmark":
      return `Not computed. ${sourceReason ?? `No stored ${symbol} closes.`}`;
    case "no-equity":
      return "Not computed. This result has no equity curve.";
    case "not-daily":
      return `Not computed. The equity is not stored once per day at the New York close, so it cannot be compared with ${symbol} closes.`;
    case "benchmark-gaps":
      return `Not computed. ${symbol} closes are missing on more than 10% of the trading days.`;
    case "different-dates":
      return `Not computed. The run and ${symbol} share fewer than 90% of their days, for example because the NYSE is closed on the stored days.`;
    case "flat":
      return `Not computed. The equity or ${symbol} never moves.`;
    case "too-short":
      return `Not computed. ${
        shared === null
          ? `The run and ${symbol} share too few days.`
          : `The run and ${symbol} share ${count(shared.returns, "return")}, ${shared.from} to ${shared.to}.`
      } At least 60 returns and 3 years are needed.`;
  }
};

/** The days without a close, with their dates; null when none is missing. */
export const missingClosesText = (
  { days, gaps, gapsTotal, runDays }: Missing,
  symbol: string
): string | null => {
  if (days === 0) return null;
  const dates = gaps.map(({ from, to, ...gap }) =>
    from === to ? from : `${from} to ${to} (${count(gap.days, "day")})`
  );
  const more =
    gapsTotal > gaps.length
      ? `, and ${count(gapsTotal - gaps.length, "more gap")}`
      : "";
  return `${symbol} closes are missing on ${days.toLocaleString("en-US")} of ${count(runDays, "trading day")} of this run: ${dates.join(", ")}${more}. These days are left out, not filled.`;
};

export const RunMarketEdgePanel = ({
  marketEdge,
}: Readonly<{ marketEdge: RunMarketEdge }>) => {
  const headingId = useId();
  const { edge, missing, symbol } = marketEdge;
  const gaps = missingClosesText(missing, symbol);
  return (
    <section
      aria-labelledby={headingId}
      className="grid gap-2"
      data-market-edge=""
    >
      <h3 className="font-semibold text-base" id={headingId}>
        Against {symbol}
      </h3>
      {edge === null ? (
        <p className="text-sm">{marketEdgeProblem(marketEdge)}</p>
      ) : (
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          {[
            // Adding 0 turns a rounded -0 into 0.
            [
              `Beta to ${symbol}`,
              (Number(edge.beta.toFixed(2)) + 0).toFixed(2),
            ],
            ["Alpha per year", alphaText(edge)],
            ["Returns", edge.observations.toLocaleString("en-US")],
            ["Years", edge.years.toFixed(1)],
          ].map(([label, value]) => (
            <div
              className="flex justify-between gap-4 border-b py-1"
              key={label}
            >
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-medium tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {gaps === null ? null : <p className="text-sm">{gaps}</p>}
      <p className="text-muted-foreground text-xs">
        Alpha is the return that {symbol} does not explain. An alpha above 0
        with t below 3 is unproven. {symbol} is without dividends and the
        risk-free rate is 0, so the alpha of a result that counts dividends
        reads too high. An equity value stamped at midnight counts as the close
        of that date. This compares with {symbol} only; Portfolio Combos also
        tests against the other runs. Research only; it does not authorize a
        trade.
      </p>
    </section>
  );
};
