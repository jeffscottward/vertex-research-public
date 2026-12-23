// What: the failed-break part of the NQ liquidity heatmap panel: the SVG markers and the section below
// the chart with the session table, the data status and the study verdict (flow.failedBreaks).
// Research only: it names a price pattern and shows the tested result; it offers no action.
// Used by: apps/web/src/components/portal/flow/flow-liquidity-heatmap-panel.tsx.
// See: docs/vertex-rebuild/designs/nq-failed-break/design.md.
"use client";

import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import {
  FAILED_BREAK_HEADERS,
  type FailedBreakMark,
  type FailedBreaksView,
  failedBreakRows,
  failedBreakStatusLine,
  failedBreakVerdictLine,
} from "../../../features/flow/failed-break-view-model.ts";

const markColor = (up: boolean): string =>
  up ? "var(--vx-viz-bull)" : "var(--vx-viz-bear)";

/** Legend entries of the chart. */
export const FailedBreakLegend = () => (
  <>
    <span className="inline-flex items-center gap-1">
      <span aria-hidden="true">
        <span style={{ color: markColor(true) }}>▲</span>
        <span style={{ color: markColor(false) }}>▼</span>
      </span>
      <span>Failed break (hollow: provisional)</span>
    </span>
    <span className="inline-flex items-center gap-1">
      <span
        aria-hidden="true"
        className="inline-block w-3.5 border-[var(--vx-viz-gold)] border-t-2 border-dashed"
      />
      <span>Swept level</span>
    </span>
  </>
);

/** Triangles at the confirmation close and dashed lines at the swept level. */
export const FailedBreakMarks = ({
  marks,
}: Readonly<{ marks: readonly FailedBreakMark[] }>) =>
  marks.map((mark) => (
    <g data-flow-failed-break={mark.up ? "up" : "down"} key={mark.key}>
      <title>{mark.label}</title>
      {mark.line === null ? null : (
        <line
          stroke="var(--vx-viz-gold)"
          strokeDasharray="5 3"
          strokeWidth={1.75}
          x1={mark.line.x1}
          x2={mark.line.x2}
          y1={mark.line.y}
          y2={mark.line.y}
        />
      )}
      <polygon
        fill={mark.provisional ? "var(--vx-viz-canvas)" : markColor(mark.up)}
        points={mark.points}
        stroke={mark.provisional ? markColor(mark.up) : "var(--vx-viz-canvas)"}
        strokeWidth={1.5}
      />
    </g>
  ));

export const FailedBreaksSection = ({
  refreshMs,
  view,
}: Readonly<{ refreshMs: number; view: FailedBreaksView | null }>) => {
  if (view === null) return null;
  const { document, failure } = view;
  const rows = document === null ? [] : failedBreakRows(document);
  return (
    <section
      aria-label="Failed breaks of NQ"
      className="min-w-0 space-y-2"
      data-flow-failed-breaks={document?.state ?? "loading"}
    >
      <h3 className="font-medium text-sm">Failed breaks (NQ)</h3>
      <p
        className="text-muted-foreground text-xs"
        data-flow-failed-breaks-verdict=""
      >
        {failedBreakVerdictLine(document)}
      </p>
      {failure === null ? null : (
        <p className="text-sm" data-flow-failed-breaks-error="" role="alert">
          {`Failed breaks not loaded: ${failure.code}: ${failure.message} · retrying every ${Math.round(refreshMs / 1000)} s`}
        </p>
      )}
      {document === null ? null : (
        <p className="text-sm" data-flow-failed-breaks-status="">
          {failedBreakStatusLine(document)}
        </p>
      )}
      {rows.length === 0 ? null : (
        <Table
          className="text-sm"
          containerClassName="max-h-64 max-w-full overflow-auto"
          containerProps={{
            "aria-label": "Failed breaks of the NQ session",
            role: "region",
            tabIndex: 0,
          }}
        >
          <TableCaption className="sr-only">
            Failed breaks of the NQ session, newest first. A price pattern, not
            a trade signal.
          </TableCaption>
          <TableHeader>
            <TableRow>
              {FAILED_BREAK_HEADERS.map((header, index) => (
                <TableHead
                  className={index >= 3 ? "text-right" : undefined}
                  key={header}
                  scope="col"
                >
                  {header}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow data-flow-failed-breaks-row="" key={row.key}>
                <TableCell className="tabular-nums">{row.time}</TableCell>
                <TableCell>
                  <span
                    aria-hidden="true"
                    className="mr-1.5"
                    style={{ color: markColor(row.up) }}
                  >
                    {row.up ? "▲" : "▼"}
                  </span>
                  {row.pattern}
                  {row.provisional ? " (provisional)" : ""}
                </TableCell>
                <TableCell>{row.level}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {row.levelPrice}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {row.extreme}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {row.close}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
};
