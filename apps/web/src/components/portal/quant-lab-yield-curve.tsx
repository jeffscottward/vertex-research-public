"use client";
// What: the Quant lab US Treasury yield-curve panel, read from the stored OpenBB fed-rates series through openbb.macro.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx.
// See: apps/web/src/features/quant-lab/yield-curve.ts; docs/vertex-rebuild/openbb.md (fed-rates).
import {
  YIELD_CURVE_TIMING_CONTEXT_NOTE,
  type YieldCurveTiming,
} from "@darkfactory/api";
import {
  Panel,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import { useEffect, useState } from "react";

import type { OpenbbGateway } from "../../features/openbb/gateway.ts";
import { nyDate } from "../../features/openbb/view-model.ts";
import {
  TREASURY_SERIES_IDS,
  YIELD_CURVE_HISTORY_DAYS,
  type YieldCurveRow,
  type YieldCurveView,
  yieldCurveView,
} from "../../features/quant-lab/yield-curve.ts";

export type YieldCurveGateway = Pick<OpenbbGateway, "macro">;

type State =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{ kind: "ready"; view: YieldCurveView }>;

const percent = (value: number) => `${value.toFixed(2)}%`;
const points = (value: number | null, missing: string) =>
  value === null ? missing : `${value >= 0 ? "+" : ""}${value.toFixed(2)} pp`;

const YC_W = 540;
const YC_H = 190;
const YC_PAD_L = 44;
const YC_PAD_R = 18;
const YC_PAD_T = 18;
const YC_PAD_B = 26;

const YieldCurveChart = ({
  rows,
  inverted,
}: Readonly<{ rows: readonly YieldCurveRow[]; inverted: boolean }>) => {
  const yields = rows.flatMap((r) =>
    r.yearAgo === null ? [r.latest] : [r.latest, r.yearAgo]
  );
  const minY = Math.min(...yields) - 0.25;
  const maxY = Math.max(...yields) + 0.25;
  const plotW = YC_W - YC_PAD_L - YC_PAD_R;
  const plotH = YC_H - YC_PAD_T - YC_PAD_B;
  const xFor = (i: number) =>
    rows.length <= 1
      ? YC_PAD_L + plotW / 2
      : YC_PAD_L + (i / (rows.length - 1)) * plotW;
  const yFor = (val: number) =>
    YC_PAD_T + plotH - ((val - minY) / Math.max(0.01, maxY - minY)) * plotH;

  const latestPath = rows
    .map(
      (r, i) =>
        `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(r.latest).toFixed(1)}`
    )
    .join(" ");
  const yearAgoPoints = rows
    .map((r, i) => (r.yearAgo === null ? null : { i, val: r.yearAgo }))
    .filter((p): p is { i: number; val: number } => p !== null);
  const yearAgoPath = yearAgoPoints
    .map(
      (p, idx) =>
        `${idx === 0 ? "M" : "L"}${xFor(p.i).toFixed(1)},${yFor(p.val).toFixed(1)}`
    )
    .join(" ");

  return (
    <div className="rounded-lg border border-border/60 bg-background p-3">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">
          US Treasury term structure
        </span>
        <span className="font-mono text-[11px] text-muted-foreground">
          {inverted ? "Curve inverted" : "Normal slope"} · Latest vs 1Y earlier
        </span>
      </div>
      <svg
        aria-label="US Treasury yield curve chart"
        className="h-auto w-full"
        role="img"
        viewBox={`0 0 ${YC_W} ${YC_H}`}
      >
        {[minY, (minY + maxY) / 2, maxY].map((val, idx) => {
          const y = yFor(val);
          return (
            <g key={idx}>
              <line
                stroke="var(--border)"
                strokeDasharray="3 4"
                strokeWidth={1}
                x1={YC_PAD_L}
                x2={YC_W - YC_PAD_R}
                y1={y}
                y2={y}
              />
              <text
                fill="var(--muted-foreground)"
                fontFamily="var(--font-mono)"
                fontSize={10}
                textAnchor="end"
                x={YC_PAD_L - 6}
                y={y + 3}
              >
                {val.toFixed(1)}%
              </text>
            </g>
          );
        })}
        {yearAgoPath === "" ? null : (
          <path
            d={yearAgoPath}
            fill="none"
            stroke="var(--muted-foreground)"
            strokeDasharray="5 4"
            strokeWidth={1.6}
          />
        )}
        <path
          d={latestPath}
          fill="none"
          stroke={inverted ? "var(--destructive)" : "var(--chart-1)"}
          strokeWidth={2.2}
        />
        {rows.map((r, i) => (
          <g key={r.tenor}>
            <circle
              cx={xFor(i)}
              cy={yFor(r.latest)}
              fill={inverted ? "var(--destructive)" : "var(--chart-1)"}
              r={3.5}
            />
            <text
              fill="var(--muted-foreground)"
              fontFamily="var(--font-mono)"
              fontSize={10}
              textAnchor="middle"
              x={xFor(i)}
              y={YC_H - 6}
            >
              {r.tenor}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
};

const timingSummary = (
  label: string,
  timing: YieldCurveTiming
): string | null => {
  if (
    timing.state === "inverted" &&
    timing.invertedSince !== null &&
    timing.daysInState !== null
  ) {
    const qualifier = timing.windowTruncated ? "at least " : "";
    return `${label}: inverted since ${qualifier}${timing.invertedSince} (${timing.daysInState}d)`;
  }
  if (
    timing.state === "uninverted_recently" &&
    timing.uninvertedOn !== null &&
    timing.daysSinceUninversion !== null
  ) {
    return `${label}: un-inverted on ${timing.uninvertedOn} (${timing.daysSinceUninversion}d ago)`;
  }
  return null;
};

export const QuantLabYieldCurve = ({
  gateway,
  now,
}: Readonly<{ gateway: YieldCurveGateway; now: () => Date }>) => {
  const [state, setState] = useState<State>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    const currentNow = now();
    gateway
      .macro(nyDate(currentNow, -YIELD_CURVE_HISTORY_DAYS), TREASURY_SERIES_IDS)
      .then(
        (output) => {
          if (live)
            setState({
              kind: "ready",
              view: yieldCurveView(output.series, nyDate(currentNow)),
            });
        },
        () => {
          if (live) setState({ kind: "error" });
        }
      );
    return () => {
      live = false;
    };
  }, [gateway, now]);

  return (
    <Panel
      data-section="yield-curve"
      description="US Treasury par yields from the stored OpenBB fed-rates job (Federal Reserve), latest and one year earlier."
      headingId="quant-lab-yield-curve"
      id="yield-curve"
      title="US Treasury yield curve"
    >
      <div role="status">
        {state.kind === "loading" ? (
          <p className="text-muted-foreground text-sm">
            Loading Treasury yields…
          </p>
        ) : null}
        {state.kind === "error" ? (
          <p className="text-sm">
            Treasury yields could not be read. The stored OpenBB series are for
            operators; try again later.
          </p>
        ) : null}
        {state.kind === "ready" && state.view.rows.length === 0 ? (
          <p className="text-sm">
            No Treasury series is stored yet. They arrive with the fed-rates
            ingest job.
          </p>
        ) : null}
      </div>
      {state.kind === "ready" && state.view.rows.length > 0 ? (
        <div className="space-y-3">
          <p className="text-sm" data-slot="yield-curve-spreads">
            2s10s {points(state.view.spread2s10s, "needs 2Y and 10Y")} · 3m10y{" "}
            {points(state.view.spread3m10y, "needs 3M and 10Y")}
            {state.view.inverted ? " · inverted" : ""}
          </p>
          {(() => {
            const notes = [
              timingSummary("2s10s", state.view.timing2s10s),
              timingSummary("3m10y", state.view.timing3m10y),
            ].filter((item): item is string => item !== null);
            return notes.length > 0 ? (
              <p
                className="text-muted-foreground text-xs"
                data-slot="yield-curve-timing"
              >
                {notes.join(" · ")}. {YIELD_CURVE_TIMING_CONTEXT_NOTE}
              </p>
            ) : null;
          })()}
          <YieldCurveChart
            inverted={state.view.inverted}
            rows={state.view.rows}
          />
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tenor</TableHead>
                <TableHead>Latest</TableHead>
                <TableHead>As of</TableHead>
                <TableHead>A year earlier</TableHead>
                <TableHead>Change</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {state.view.rows.map((row) => (
                <TableRow key={row.tenor}>
                  <TableCell>{row.tenor}</TableCell>
                  <TableCell>{percent(row.latest)}</TableCell>
                  <TableCell>{row.latestDate}</TableCell>
                  <TableCell>
                    {row.yearAgo === null
                      ? "No stored point"
                      : percent(row.yearAgo)}
                  </TableCell>
                  <TableCell>{points(row.change, "No stored point")}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </Panel>
  );
};
