import type {
  BacktestCombo,
  ComboEdgeReason,
  ComboEdgeVerdict,
} from "@darkfactory/api";
import {
  Badge,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";

// What each run of a combination adds beyond the S&P 500 and the other runs. The server calculates
// everything (packages/api/src/portfolio-edge.ts); this file only shows it. Research only.

const VERDICT_TEXT: Readonly<Record<ComboEdgeVerdict, string>> = {
  insufficient: "Not enough data",
  "no-edge": "No edge",
  passes: "Passes screen",
  unproven: "Unproven",
};
const VERDICT_VARIANT: Readonly<
  Record<ComboEdgeVerdict, "default" | "outline" | "secondary">
> = {
  insufficient: "outline",
  "no-edge": "secondary",
  passes: "default",
  unproven: "outline",
};
const REASON_TEXT: Readonly<Record<ComboEdgeReason, string>> = {
  "different-dates": "Runs stored different days. Run the backtests again.",
  flat: "A series never moves.",
  "no-benchmark": "No market prices.",
  "too-short": "Fewer than 60 shared returns or 3 shared years.",
};

const percent = (value: number): string => `${(value * 100).toFixed(2)}%`;

/** "3.10% (t 1.4)" */
export const alphaText = (
  test: Readonly<{ alphaPerYear: number; tStat: number | null }> | null
): string => {
  if (test === null) return "Not computed";
  const t = test.tStat === null ? "exact fit" : `t ${test.tStat.toFixed(1)}`;
  return `${percent(test.alphaPerYear)} (${t})`;
};

/** "119 returns, 13.2 years" */
export const spanText = (
  test: Readonly<{ observations: number; years: number }>
): string => `${test.observations} returns, ${test.years.toFixed(1)} years`;

/** How the correlation table lined the runs up, and the fewest returns behind a cell. */
export const ComboAlignmentNote = ({
  combo,
}: Readonly<{ combo: BacktestCombo }>) => {
  if (
    combo.alignment === undefined ||
    combo.correlationObservations === undefined
  )
    return null;
  const fewest = Math.min(...combo.correlationObservations.flat());
  return (
    <p className="mt-3 text-muted-foreground text-xs">
      {combo.alignment === "shared-dates"
        ? "Correlations use the days that both runs stored."
        : "Some runs stored different days. Their correlations, the combined Sharpe and the volatility ratio use month-end values, so a correlation can read up to about 0.12 too close to 0."}{" "}
      Fewest returns behind a cell: {fewest}.
    </p>
  );
};

/** One row per run; nothing for an answer of a server without the edge test. */
export const ComboEdgeTable = ({
  combo,
}: Readonly<{ combo: BacktestCombo }>) => {
  const { benchmark } = combo;
  if (benchmark === undefined) return null;
  const market = benchmark.symbol;
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-card p-4">
      <Table className="w-full text-sm">
        <TableCaption className="mt-0 caption-top text-left font-medium text-foreground">
          What each run adds
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Slot</TableHead>
            <TableHead scope="col">Result</TableHead>
            <TableHead className="text-right" scope="col">
              Beta to {market}
            </TableHead>
            <TableHead className="text-right" scope="col">
              Alpha per year against {market}
            </TableHead>
            <TableHead className="text-right" scope="col">
              Alpha per year beyond {market} and the other runs
            </TableHead>
            <TableHead className="text-right" scope="col">
              Mean return in the worst 10% of {market} periods
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {combo.slots.map((slot, index) => {
            const { edge } = slot;
            if (edge === undefined) return null;
            const { benchmark: alone, combined, worstMarket } = edge;
            return (
              <TableRow key={slot.runId}>
                <TableHead
                  className="h-auto min-w-40 whitespace-normal"
                  scope="row"
                >
                  #{index + 1} {slot.label}
                </TableHead>
                <TableCell className="whitespace-normal">
                  <Badge variant={VERDICT_VARIANT[edge.verdict]}>
                    {VERDICT_TEXT[edge.verdict]}
                  </Badge>
                  {edge.reason === null ? null : (
                    <span className="mt-0.5 block text-muted-foreground text-xs">
                      {REASON_TEXT[edge.reason]}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums">
                  {alone === null ? "Not computed" : alone.beta.toFixed(2)}
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums">
                  {alphaText(alone)}
                  {alone === null ? null : (
                    <span className="block text-muted-foreground text-xs">
                      {spanText(alone)}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums">
                  {combined === null && edge.reason === null
                    ? "No other run"
                    : alphaText(combined)}
                  {combined === null ? null : (
                    <span className="block text-muted-foreground text-xs">
                      {spanText(combined)}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums">
                  {worstMarket === null
                    ? "Not computed"
                    : percent(worstMarket.runMeanReturn)}
                  {worstMarket === null ? null : (
                    <span className="block text-muted-foreground text-xs">
                      {market} {percent(worstMarket.benchmarkMeanReturn)},{" "}
                      {worstMarket.observations} periods
                    </span>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {benchmark.reason === null ? null : (
        <p className="mt-3 text-destructive text-xs" role="alert">
          {benchmark.reason}
        </p>
      )}
      <p className="mt-3 text-muted-foreground text-xs">
        Alpha is the return that {market} and the other runs do not explain. A
        run passes the screen with alpha above 0 and t of at least 3. Set a
        weight to 0 to test a run as a candidate. {market} is without dividends
        and the risk-free rate is 0. Earlier trials of a strategy are not
        counted. This is a screening result; it does not authorize a trade.
      </p>
    </div>
  );
};
