// What: the Whale view of the option tape: contracts that meet the whale rules over the stored days
// and the open interest result of the next trading day. Research only; never a trade signal.
"use client";

import type { ApiClient, FlowOptionTicker } from "@darkfactory/api";
import {
  StatusBadge,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";

import {
  WHALE_CAUTION,
  WHALE_HEADERS,
  WHALE_RULES_LINE,
  whaleCoverage,
  whaleEmptyLine,
  whaleIncompleteLine,
  whaleMetrics,
  whaleRows,
} from "../../../features/flow/option-whales-view-model.ts";
import { useOptionWhales } from "../../../features/flow/use-option-whales.ts";
import {
  VERTEX_VIZ_CANVAS_CLASS,
  VERTEX_VIZ_SURFACE_CLASS,
} from "../../../features/viz/vertex-viz-tokens.ts";

const DIRECTION_CLASS = {
  bearish: "text-[var(--vx-viz-bear)]",
  bullish: "text-[var(--vx-viz-bull)]",
  neutral: "text-[var(--vx-viz-muted)]",
} as const;

function CellPair({
  detail,
  value,
}: Readonly<{ detail: string; value: string }>) {
  return (
    <>
      <span className="block font-mono text-[var(--vx-viz-ink)] text-xs tabular-nums">
        {value}
      </span>
      {detail === "" ? null : (
        <span className="block text-[var(--vx-viz-muted)] text-xs">
          {detail}
        </span>
      )}
    </>
  );
}

export type FlowOptionWhalesViewProps = Readonly<{
  loadWhales: ApiClient["flow"]["optionWhales"];
  /** A new value reads the list again. */
  refresh: number;
  ticker: FlowOptionTicker;
}>;

export function FlowOptionWhalesView({
  loadWhales,
  refresh,
  ticker,
}: FlowOptionWhalesViewProps) {
  const { current, error } = useOptionWhales(loadWhales, ticker, refresh);
  const rows = current ? whaleRows(current) : [];
  const incomplete = current ? whaleIncompleteLine(current) : null;
  return (
    <div className="space-y-4" data-option-whales="">
      <div className={`space-y-1.5 p-3 ${VERTEX_VIZ_SURFACE_CLASS}`}>
        <p className="text-[var(--vx-viz-ink)] text-sm">{WHALE_RULES_LINE}</p>
        <p className="text-[var(--vx-viz-gold)] text-sm">{WHALE_CAUTION}</p>
      </div>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      {current === null ? (
        error ? null : (
          <p className="text-muted-foreground text-sm">
            Loading whale contracts for {ticker}.
          </p>
        )
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
            {whaleMetrics(current).map((metric) => (
              <div
                className={`p-3 ${VERTEX_VIZ_SURFACE_CLASS}`}
                key={metric.label}
              >
                <dt className="text-[var(--vx-viz-muted)] text-xs">
                  {metric.label}
                </dt>
                <dd className="mt-1 font-mono font-semibold text-[var(--vx-viz-ink)] text-sm tabular-nums">
                  {metric.value}
                </dd>
              </div>
            ))}
          </dl>
          {incomplete === null ? null : (
            <p className="text-[var(--vx-viz-gold)] text-sm" role="status">
              {incomplete}
            </p>
          )}
          {rows.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {whaleEmptyLine(ticker)} {whaleCoverage(current)}
            </p>
          ) : (
            <div className={`overflow-x-auto ${VERTEX_VIZ_CANVAS_CLASS}`}>
              <Table>
                <TableCaption className="text-[var(--vx-viz-muted)]">
                  {whaleCoverage(current)}
                </TableCaption>
                <TableHeader className="bg-[var(--vx-viz-surface)]">
                  <TableRow className="border-[var(--vx-viz-grid)] border-b hover:bg-transparent">
                    {WHALE_HEADERS.map((header) => (
                      <TableHead
                        className="text-[var(--vx-viz-muted)] text-xs"
                        key={header}
                      >
                        {header}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow
                      className="border-[var(--vx-viz-grid)]/60 border-b align-top hover:bg-[var(--vx-viz-surface)]/70"
                      key={row.key}
                    >
                      <TableCell className="whitespace-nowrap">
                        <CellPair detail={row.day} value={row.contract} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <StatusBadge status={row.resultTone}>
                          {row.result}
                        </StatusBadge>
                        <span className="mt-1 block text-[var(--vx-viz-muted)] text-xs tabular-nums">
                          {row.resultDetail}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <CellPair
                          detail={row.premiumDetail}
                          value={row.premium}
                        />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <CellPair detail={row.sizeDetail} value={row.size} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <CellPair
                          detail={row.expirationDetail}
                          value={row.expiration}
                        />
                      </TableCell>
                      <TableCell
                        className={`whitespace-nowrap text-xs ${DIRECTION_CLASS[row.sentiment]}`}
                      >
                        {row.direction}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
