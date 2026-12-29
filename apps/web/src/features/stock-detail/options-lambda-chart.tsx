"use client";

import {
  isPastQuote,
  type OptionsChainOutput,
  type OptionsChainRow,
} from "@darkfactory/api";
import { useId, useState } from "react";

import { TerminalSelect } from "../../components/portal/terminal-controls.tsx";

import {
  atmIndex,
  type StrikeWindow,
  windowRows,
} from "./options-chain-table.tsx";

// Options Lambda (elasticity / omega) chart by strike for one expiry: plots Call Λ (> 0)
// and Put Λ (< 0) across the active strike window with a horizontal zero line, a Spot
// marker, an accessible strike inspector readout, a visually hidden data table, and an
// explicit no-data state when no contract has a computable Lambda. Research only.

const WIDTH = 680;
const HEIGHT = 220;
const PAD_LEFT = 56;
const PAD_RIGHT = 20;
const PAD_TOP = 24;
const PAD_BOTTOM = 30;
const PLOT_LEFT = PAD_LEFT;
const PLOT_RIGHT = WIDTH - PAD_RIGHT;
const PLOT_TOP = PAD_TOP;
const PLOT_BOTTOM = HEIGHT - PAD_BOTTOM;
const PLOT_W = PLOT_RIGHT - PLOT_LEFT;
const PLOT_H = PLOT_BOTTOM - PLOT_TOP;
const LABEL_MARGIN = 44;

export const LAMBDA_TOOLTIP_LABEL =
  "Lambda (Λ) — % option move per 1% underlying move";
export interface OptionsLambdaChartProps {
  readonly chain: OptionsChainOutput;
  readonly strikes: StrikeWindow;
}

const formatLambda = (value: number): string => {
  const rounded = value.toFixed(2);
  if (Number(rounded) === 0) return "0.00";
  return value > 0 ? `+${rounded}` : rounded;
};

const formatStrike = (strike: number): string => `$${strike.toFixed(2)}`;

/** Formats one side's Lambda value or names the exact reason it is absent. */
export const formatLambdaSide = (
  row: OptionsChainRow,
  side: "call" | "put"
): string => {
  const contract = row[side];
  if (contract === null) return "no contract";
  if (contract.greeks === null) return "no greeks";
  if (contract.greeks.lambda === null)
    return isPastQuote(contract.sources.quote) ? "no live price" : "no price";
  return formatLambda(contract.greeks.lambda);
};

/** Builds continuous polyline segments across strikes, breaking over null points. */
export const buildLineSegments = (
  points: readonly Readonly<{ x: number; y: number | null }>[]
): readonly string[] => {
  const segments: string[] = [];
  let current: string[] = [];
  for (const point of points) {
    if (point.y === null) {
      if (current.length >= 2) segments.push(current.join(" "));
      current = [];
    } else {
      current.push(`${point.x.toFixed(1)},${point.y.toFixed(1)}`);
    }
  }
  if (current.length >= 2) segments.push(current.join(" "));
  return segments;
};

type PlotPoint = Readonly<{
  strike: number;
  x: number;
  callY: number | null;
  putY: number | null;
  callText: string;
  putText: string;
}>;

type ChartGeometry = Readonly<{
  zeroY: number;
  yTicks: readonly Readonly<{ value: number; y: number }>[];
  xTicks: readonly Readonly<{ strike: number; x: number }>[];
  spotX: number | null;
  spotLabelX: number | null;
  callSegments: readonly string[];
  putSegments: readonly string[];
  plotPoints: readonly PlotPoint[];
}>;

const buildChartGeometry = (
  rows: readonly OptionsChainRow[],
  spot: number | null,
  finiteValues: readonly number[]
): ChartGeometry => {
  const rawMin = Math.min(0, ...finiteValues);
  const rawMax = Math.max(0, ...finiteValues);
  const span = Math.max(rawMax - rawMin, 1);
  const yMin = rawMin - span * 0.08;
  const yMax = rawMax + span * 0.08;
  const ySpan = yMax - yMin;

  const firstStrike = (rows[0] as OptionsChainRow).strike;
  const lastStrike = (rows.at(-1) as OptionsChainRow).strike;
  const strikeSpan = lastStrike - firstStrike;

  const xOf = (strike: number): number =>
    strikeSpan > 0
      ? PLOT_LEFT + ((strike - firstStrike) / strikeSpan) * PLOT_W
      : PLOT_LEFT + PLOT_W / 2;

  const yOf = (value: number): number =>
    PLOT_BOTTOM - ((value - yMin) / ySpan) * PLOT_H;

  const plotPoints: readonly PlotPoint[] = rows.map((row) => {
    const callLambda = row.call?.greeks?.lambda ?? null;
    const putLambda = row.put?.greeks?.lambda ?? null;
    return {
      callText: formatLambdaSide(row, "call"),
      callY: callLambda === null ? null : yOf(callLambda),
      putText: formatLambdaSide(row, "put"),
      putY: putLambda === null ? null : yOf(putLambda),
      strike: row.strike,
      x: xOf(row.strike),
    };
  });

  const spotInRange =
    spot !== null && spot >= firstStrike && spot <= lastStrike;
  const spotX = spotInRange ? xOf(spot) : null;
  const spotLabelX =
    spotX === null
      ? null
      : Math.min(
          Math.max(spotX, PLOT_LEFT + LABEL_MARGIN),
          PLOT_RIGHT - LABEL_MARGIN
        );

  const tickIndices =
    plotPoints.length <= 5
      ? plotPoints.map((_, i) => i)
      : [
          ...new Set([
            0,
            Math.floor((plotPoints.length - 1) * 0.25),
            Math.floor((plotPoints.length - 1) * 0.5),
            Math.floor((plotPoints.length - 1) * 0.75),
            plotPoints.length - 1,
          ]),
        ];
  const zeroY = yOf(0);
  const yTicks = [rawMax, 0, rawMin]
    .filter(
      (tick, idx, arr) =>
        arr.findIndex((value) => Math.abs(value - tick) < 1e-6) === idx
    )
    .map((value) => ({ value, y: yOf(value) }))
    .filter(
      (tick) => Math.abs(tick.value) < 1e-6 || Math.abs(tick.y - zeroY) >= 12
    );

  return {
    callSegments: buildLineSegments(
      plotPoints.map((p) => ({ x: p.x, y: p.callY }))
    ),
    plotPoints,
    putSegments: buildLineSegments(
      plotPoints.map((p) => ({ x: p.x, y: p.putY }))
    ),
    spotLabelX,
    spotX,
    xTicks: tickIndices.map((idx) => {
      const point = plotPoints[idx] as PlotPoint;
      return { strike: point.strike, x: point.x };
    }),
    yTicks,
    zeroY,
  };
};

export const OptionsLambdaChart = ({
  chain,
  strikes,
}: OptionsLambdaChartProps) => {
  const headingId = useId();
  const titleId = useId();
  const selectId = useId();
  const [selectedStrike, setSelectedStrike] = useState<number | null>(null);

  const atm = atmIndex(chain.rows, chain.spot);
  const rows = windowRows(chain.rows, atm, strikes);
  const finiteValues = rows.flatMap((row) => {
    const out: number[] = [];
    const callLambda = row.call?.greeks?.lambda ?? null;
    const putLambda = row.put?.greeks?.lambda ?? null;
    if (callLambda !== null) out.push(callLambda);
    if (putLambda !== null) out.push(putLambda);
    return out;
  });

  if (finiteValues.length === 0) {
    return (
      <section
        aria-labelledby={headingId}
        className="border-border border-b px-4 py-3"
        data-lambda-chart="empty"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="font-medium text-sm" id={headingId}>
            Lambda (Λ) by strike
          </h3>
          <span
            className="text-muted-foreground text-xs"
            title={LAMBDA_TOOLTIP_LABEL}
          >
            {LAMBDA_TOOLTIP_LABEL}
          </span>
        </div>
        <p className="mt-2 text-muted-foreground text-xs" role="status">
          Not computed: Lambda (Λ) requires spot price, implied volatility, and
          a positive option price that is not a closing, off-hours or stored
          one.
        </p>
      </section>
    );
  }

  const geometry = buildChartGeometry(rows, chain.spot, finiteValues);
  const atmStrike = chain.rows[atm]?.strike ?? null;
  const activeRow =
    (selectedStrike === null
      ? undefined
      : rows.find((row) => row.strike === selectedStrike)) ??
    rows.find((row) => row.strike === atmStrike) ??
    (rows[0] as OptionsChainRow);
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-2 border-border border-b px-4 py-3"
      data-lambda-chart="ready"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="font-medium text-sm" id={headingId}>
            Lambda (Λ) by strike
          </h3>
          <span
            className="text-muted-foreground text-xs"
            title={LAMBDA_TOOLTIP_LABEL}
          >
            {LAMBDA_TOOLTIP_LABEL}
          </span>
        </div>
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums"
          data-lambda-readout=""
        >
          <div className="inline-flex items-center gap-1.5">
            <label className="text-muted-foreground" htmlFor={selectId}>
              Strike
            </label>
            <TerminalSelect
              ariaLabel="Strike"
              className="min-w-28 font-mono"
              id={selectId}
              onChange={(value) => setSelectedStrike(Number(value))}
              options={rows.map((row) => ({
                label: `${formatStrike(row.strike)}${row.strike === atmStrike ? " (ATM)" : ""}`,
                value: String(row.strike),
              }))}
              size="compact"
              value={String(activeRow.strike)}
            />
          </div>
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span
              aria-hidden="true"
              className="inline-block size-2 rounded-full"
              style={{ backgroundColor: "var(--chart-1)" }}
            />
            Call Λ:{" "}
            <strong className="font-medium font-mono text-foreground">
              {formatLambdaSide(activeRow, "call")}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span
              aria-hidden="true"
              className="inline-block size-2 border-2"
              style={{ borderColor: "var(--chart-2)" }}
            />
            Put Λ:{" "}
            <strong className="font-medium font-mono text-foreground">
              {formatLambdaSide(activeRow, "put")}
            </strong>
          </span>
        </div>
      </div>

      <figure className="m-0">
        <svg
          aria-labelledby={titleId}
          className="h-auto w-full max-w-full overflow-visible text-foreground"
          role="img"
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        >
          <title id={titleId}>
            {`${chain.symbol} ${chain.expiry} ${LAMBDA_TOOLTIP_LABEL}`}
          </title>

          <line
            stroke="currentColor"
            strokeOpacity={0.3}
            strokeWidth={1}
            x1={PLOT_LEFT}
            x2={PLOT_RIGHT}
            y1={geometry.zeroY}
            y2={geometry.zeroY}
          />

          {geometry.yTicks.map((tick) => (
            <g key={tick.value}>
              <line
                stroke="currentColor"
                strokeOpacity={0.12}
                strokeWidth={1}
                x1={PLOT_LEFT}
                x2={PLOT_RIGHT}
                y1={tick.y}
                y2={tick.y}
              />
              <text
                className="fill-muted-foreground font-mono text-[10px]"
                dominantBaseline="middle"
                textAnchor="end"
                x={PLOT_LEFT - 6}
                y={tick.y}
              >
                {formatLambda(tick.value)}
              </text>
            </g>
          ))}

          {geometry.spotX !== null && geometry.spotLabelX !== null ? (
            <g data-lambda-spot="">
              <line
                stroke="currentColor"
                strokeDasharray="3 3"
                strokeOpacity={0.5}
                strokeWidth={1}
                x1={geometry.spotX}
                x2={geometry.spotX}
                y1={PLOT_TOP}
                y2={PLOT_BOTTOM}
              />
              <text
                className="fill-muted-foreground font-mono text-[10px]"
                textAnchor="middle"
                x={geometry.spotLabelX}
                y={PLOT_TOP - 8}
              >
                Spot {formatStrike(chain.spot as number)}
              </text>
            </g>
          ) : null}

          {geometry.callSegments.map((segment) => (
            <polyline
              data-lambda-series="call"
              fill="none"
              key={`call-${segment}`}
              points={segment}
              stroke="var(--chart-1)"
              strokeWidth={2}
            />
          ))}

          {geometry.putSegments.map((segment) => (
            <polyline
              data-lambda-series="put"
              fill="none"
              key={`put-${segment}`}
              points={segment}
              stroke="var(--chart-2)"
              strokeDasharray="5 3"
              strokeWidth={2}
            />
          ))}

          {geometry.plotPoints.map((point) => {
            const isSelected = activeRow.strike === point.strike;
            const callRadius = isSelected ? 4.5 : 3;
            const putSize = isSelected ? 8 : 6;
            const putHalf = putSize / 2;
            return (
              <g data-lambda-strike={point.strike} key={point.strike}>
                <title>
                  {`Strike ${formatStrike(point.strike)} · Call Λ: ${point.callText} · Put Λ: ${point.putText}`}
                </title>
                {point.callY === null ? null : (
                  <circle
                    cx={point.x}
                    cy={point.callY}
                    fill="var(--chart-1)"
                    r={callRadius}
                    stroke="var(--card)"
                    strokeWidth={1.5}
                  />
                )}
                {point.putY === null ? null : (
                  <rect
                    fill="var(--card)"
                    height={putSize}
                    stroke="var(--chart-2)"
                    strokeWidth={1.75}
                    width={putSize}
                    x={point.x - putHalf}
                    y={point.putY - putHalf}
                  />
                )}
              </g>
            );
          })}

          {geometry.xTicks.map((tick) => (
            <text
              className="fill-muted-foreground font-mono text-[10px]"
              key={tick.strike}
              textAnchor="middle"
              x={tick.x}
              y={HEIGHT - 8}
            >
              {formatStrike(tick.strike)}
            </text>
          ))}
        </svg>

        <figcaption className="sr-only">
          {`${chain.symbol} ${chain.expiry} ${LAMBDA_TOOLTIP_LABEL}. Calls show positive leverage above zero (solid line, circles); puts show negative leverage below zero (dashed line, squares).`}
        </figcaption>

        {/* sr-only on a wrapper: a table does not shrink to 1 px and would widen narrow pages. */}
        <div className="sr-only">
          <table>
            <caption>{`${chain.symbol} Lambda (Λ) by strike`}</caption>
            <thead>
              <tr>
                <th scope="col">Strike</th>
                <th scope="col">Call Lambda (Λ)</th>
                <th scope="col">Put Lambda (Λ)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.strike}>
                  <th scope="row">{formatStrike(row.strike)}</th>
                  <td>{formatLambdaSide(row, "call")}</td>
                  <td>{formatLambdaSide(row, "put")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </figure>
    </section>
  );
};
