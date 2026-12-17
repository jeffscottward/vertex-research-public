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
