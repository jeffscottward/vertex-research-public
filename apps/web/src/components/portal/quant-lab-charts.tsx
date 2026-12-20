"use client";
// What: Accessible, theme-token SVG chart renderers for all Quant Lab calculators.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx.
// See: apps/web/src/features/quant-lab/chart-models.ts.
import type {
  BarChartModel,
  BinomialTreeChartModel,
  ChartToken,
  DistributionChartModel,
  FanChartModel,
  HeatmapChartModel,
  MultiLineChartModel,
  QuantLabChartModel,
  ScatterChartModel,
} from "../../features/quant-lab/chart-models.ts";
import { at } from "../../features/quant-lab/stats.ts";

const W = 560;
const H = 220;
const PAD_L = 50;
const PAD_R = 18;
const PAD_T = 20;
const PAD_B = 30;
const PLOT_W = W - PAD_L - PAD_R;
const PLOT_H = H - PAD_T - PAD_B;

const TOKEN_VAR: Readonly<Record<ChartToken, string>> = {
  "chart-1": "var(--chart-1)",
  "chart-2": "var(--chart-2)",
  "chart-3": "var(--chart-3)",
  "chart-4": "var(--chart-4)",
  "chart-5": "var(--chart-5)",
  destructive: "var(--destructive)",
  info: "var(--info)",
  muted: "var(--muted-foreground)",
  success: "var(--success)",
  warning: "var(--warning)",
};

const fmtAxis = (v: number): string => {
  const abs = Math.abs(v);
  if (abs >= 1000) return v.toFixed(0);
  if (abs >= 10) return v.toFixed(1);
  if (abs >= 0.1) return v.toFixed(2);
  return v.toFixed(3);
};

const scaleX = (x: number, minX: number, maxX: number): number =>
  PAD_L + ((x - minX) / Math.max(1e-9, maxX - minX)) * PLOT_W;

const scaleY = (y: number, minY: number, maxY: number): number =>
  PAD_T + PLOT_H - ((y - minY) / Math.max(1e-9, maxY - minY)) * PLOT_H;

const paddedBounds = (values: readonly number[]): readonly [number, number] => {
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const pad = Math.max(1e-6, (maxVal - minVal) * 0.08);
  return [minVal - pad, maxVal + pad];
};

const polylinePath = (
  points: readonly Readonly<{ x: number; y: number }>[],
  minX: number,
  maxX: number,
  minY: number,
  maxY: number
): string =>
  points
    .map(
      (p, idx) =>
        `${idx === 0 ? "M" : "L"}${scaleX(p.x, minX, maxX).toFixed(1)},${scaleY(p.y, minY, maxY).toFixed(1)}`
    )
    .join(" ");

const AxisFrame = ({
  minX,
  maxX,
  minY,
  maxY,
  xLabel,
  yLabel,
  hideXBounds = false,
}: Readonly<{
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  xLabel: string;
  yLabel: string;
  hideXBounds?: boolean;
}>) => {
  const yTicks = [minY, (minY + maxY) / 2, maxY];
  return (
    <>
      {yTicks.map((val, idx) => {
        const y = scaleY(val, minY, maxY);
        return (
          <g key={idx}>
            <line
              stroke="var(--border)"
              strokeDasharray="3 4"
              strokeWidth={1}
              x1={PAD_L}
              x2={W - PAD_R}
              y1={y}
              y2={y}
            />
            <text
              fill="var(--muted-foreground)"
              fontFamily="var(--font-mono)"
              fontSize={10}
              textAnchor="end"
              x={PAD_L - 6}
              y={y + 3}
            >
              {fmtAxis(val)}
            </text>
          </g>
        );
      })}
      <line
        stroke="var(--border)"
        strokeWidth={1}
        x1={PAD_L}
        x2={W - PAD_R}
        y1={PAD_T + PLOT_H}
        y2={PAD_T + PLOT_H}
      />
      {hideXBounds ? null : (
        <>
          <text
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize={10}
            textAnchor="start"
            x={PAD_L}
            y={H - 8}
          >
            {fmtAxis(minX)}
          </text>
          <text
            fill="var(--muted-foreground)"
            fontSize={10}
            textAnchor="middle"
            x={PAD_L + PLOT_W / 2}
            y={H - 8}
          >
            {xLabel}
          </text>
          <text
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize={10}
            textAnchor="end"
            x={W - PAD_R}
            y={H - 8}
          >
            {fmtAxis(maxX)}
          </text>
        </>
      )}
      <text
        fill="var(--muted-foreground)"
        fontSize={10}
        textAnchor="start"
        x={PAD_L}
        y={12}
      >
        {yLabel}
      </text>
    </>
  );
};

const ChartShell = ({
  title,
  subtitle,
  legend,
  children,
}: Readonly<{
  title: string;
  subtitle: string;
  legend?: readonly Readonly<{ label: string; token: ChartToken }>[];
  children: React.ReactNode;
}>) => (
  <div className="rounded-xl border border-border bg-card p-4">
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
      <span className="font-medium text-foreground text-xs">{title}</span>
      <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
        {subtitle}
      </span>
    </div>
    {children}
    {legend !== undefined && legend.length > 0 ? (
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        {legend.map((item) => (
          <span className="inline-flex items-center gap-1.5" key={item.label}>
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: TOKEN_VAR[item.token] }}
            />
            {item.label}
          </span>
        ))}
      </div>
    ) : null}
  </div>
);

const MultiLineSvg = ({ model }: Readonly<{ model: MultiLineChartModel }>) => {
  const allX = [
    ...model.series.flatMap((s) => s.points.map((p) => p.x)),
    ...model.references.filter((r) => r.axis === "x").map((r) => r.value),
    ...model.highlights.map((h) => h.x),
  ];
  const allY = [
    ...model.series.flatMap((s) => s.points.map((p) => p.y)),
    ...model.references.filter((r) => r.axis === "y").map((r) => r.value),
    ...model.highlights.map((h) => h.y),
  ];
  const minX = Math.min(...allX);
  const maxX = Math.max(...allX);
  const [minY, maxY] = paddedBounds(allY);
  const baseY = PAD_T + PLOT_H;

  return (
    <ChartShell
      legend={model.series.map((s) => ({ label: s.label, token: s.token }))}
      subtitle={model.subtitle}
      title={model.title}
    >
      <svg
        aria-label={model.ariaLabel}
        className="h-auto w-full rounded-md border border-border/60 bg-background"
        role="img"
        viewBox={`0 0 ${W} ${H}`}
      >
        <AxisFrame
          maxX={maxX}
          maxY={maxY}
          minX={minX}
          minY={minY}
          xLabel={model.xLabel}
          yLabel={model.yLabel}
        />
        {model.references.map((ref) =>
          ref.axis === "y" ? (
            <g key={`y-${ref.label}`}>
              <line
                stroke={TOKEN_VAR[ref.token]}
                strokeDasharray="4 4"
                strokeWidth={1.2}
                x1={PAD_L}
                x2={W - PAD_R}
                y1={scaleY(ref.value, minY, maxY)}
                y2={scaleY(ref.value, minY, maxY)}
              />
              <text
                fill={TOKEN_VAR[ref.token]}
                fontFamily="var(--font-mono)"
                fontSize={10}
                textAnchor="end"
                x={W - PAD_R - 4}
                y={scaleY(ref.value, minY, maxY) - 4}
              >
                {ref.label}
              </text>
            </g>
          ) : (
            <g key={`x-${ref.label}`}>
              <line
                stroke={TOKEN_VAR[ref.token]}
                strokeDasharray="4 4"
                strokeWidth={1.2}
                x1={scaleX(ref.value, minX, maxX)}
                x2={scaleX(ref.value, minX, maxX)}
                y1={PAD_T}
                y2={baseY}
              />
              <text
                fill={TOKEN_VAR[ref.token]}
                fontFamily="var(--font-mono)"
                fontSize={10}
                textAnchor="middle"
                x={scaleX(ref.value, minX, maxX)}
                y={PAD_T + 10}
              >
                {ref.label}
              </text>
            </g>
          )
        )}
        {model.series.map((s) => {
          const d = polylinePath(s.points, minX, maxX, minY, maxY);
          const firstX = scaleX(
            at(
              s.points.map((p) => p.x),
              0
            ),
            minX,
            maxX
          );
          const lastX = scaleX(
            at(
              s.points.map((p) => p.x),
              s.points.length - 1
            ),
            minX,
            maxX
          );
          return (
            <g key={s.label}>
              {s.area ? (
                <path
                  d={`${d} L${lastX.toFixed(1)},${baseY} L${firstX.toFixed(1)},${baseY} Z`}
                  fill={TOKEN_VAR[s.token]}
                  fillOpacity={0.14}
                />
              ) : null}
              <path
                d={d}
                fill="none"
                stroke={TOKEN_VAR[s.token]}
                strokeDasharray={s.dashed ? "5 4" : undefined}
                strokeWidth={2}
              />
            </g>
          );
        })}
        {model.highlights.map((h) => {
          const cx = scaleX(h.x, minX, maxX);
          const cy = scaleY(h.y, minY, maxY);
          return (
            <g key={h.label}>
              <circle
                cx={cx}
                cy={cy}
                fill={TOKEN_VAR[h.token]}
                r={4.5}
                stroke="var(--background)"
                strokeWidth={1.5}
              />
              <text
                fill={TOKEN_VAR[h.token]}
                fontFamily="var(--font-mono)"
                fontSize={10}
                textAnchor={cx > W * 0.72 ? "end" : "start"}
                x={cx > W * 0.72 ? cx - 6 : cx + 6}
                y={Math.max(PAD_T + 12, cy - 6)}
              >
                {h.label}
              </text>
            </g>
          );
        })}
      </svg>
    </ChartShell>
  );
};

const FanSvg = ({ model }: Readonly<{ model: FanChartModel }>) => {
  const minX = Math.min(...model.steps);
  const maxX = Math.max(...model.steps);
  const allY = [
    ...model.outerLow,
    ...model.outerHigh,
    model.baselineValue,
    ...model.samplePaths.flat(),
  ];
  const [minY, maxY] = paddedBounds(allY);
  const bandPath = (low: readonly number[], high: readonly number[]) => {
    const top = model.steps.map(
      (s, i) =>
        `${i === 0 ? "M" : "L"}${scaleX(s, minX, maxX).toFixed(1)},${scaleY(at(high, i), minY, maxY).toFixed(1)}`
    );
    const bottom = [...model.steps].reverse().map((s, revIdx) => {
      const i = model.steps.length - 1 - revIdx;
      return `L${scaleX(s, minX, maxX).toFixed(1)},${scaleY(at(low, i), minY, maxY).toFixed(1)}`;
    });
    return `${top.join(" ")} ${bottom.join(" ")} Z`;
  };
  const medianLine = polylinePath(
    model.steps.map((x, i) => ({ x, y: at(model.median, i) })),
    minX,
    maxX,
    minY,
    maxY
  );
  const baseLineY = scaleY(model.baselineValue, minY, maxY);

  return (
    <ChartShell
      legend={[
        { label: "Median / center", token: "chart-1" },
        { label: "Inner band (P25–P75 / ±1σ)", token: "info" },
        { label: "Outer band (P5–P95 / ±2σ)", token: "muted" },
      ]}
      subtitle={model.subtitle}
      title={model.title}
    >
      <svg
        aria-label={model.ariaLabel}
        className="h-auto w-full rounded-md border border-border/60 bg-background"
        role="img"
        viewBox={`0 0 ${W} ${H}`}
      >
        <AxisFrame
          maxX={maxX}
          maxY={maxY}
          minX={minX}
          minY={minY}
          xLabel={model.xLabel}
          yLabel={model.yLabel}
        />
        <path
          d={bandPath(model.outerLow, model.outerHigh)}
          fill="var(--info)"
          fillOpacity={0.14}
        />
        <path
          d={bandPath(model.innerLow, model.innerHigh)}
          fill="var(--info)"
          fillOpacity={0.26}
        />
        {model.samplePaths.map((path, idx) => (
          <path
            d={polylinePath(
              path.map((y, i) => ({ x: at(model.steps, i), y })),
              minX,
              maxX,
              minY,
              maxY
            )}
            fill="none"
            key={idx}
            stroke="var(--chart-2)"
            strokeOpacity={0.45}
            strokeWidth={1.1}
          />
        ))}
        <line
          stroke="var(--muted-foreground)"
          strokeDasharray="4 4"
          strokeWidth={1}
          x1={PAD_L}
          x2={W - PAD_R}
          y1={baseLineY}
          y2={baseLineY}
        />
        <text
          fill="var(--muted-foreground)"
          fontFamily="var(--font-mono)"
          fontSize={10}
          textAnchor="end"
          x={W - PAD_R - 4}
          y={baseLineY - 4}
        >
          {model.baselineLabel}
        </text>
        <path
          d={medianLine}
          fill="none"
          stroke="var(--chart-1)"
          strokeWidth={2.2}
        />
      </svg>
    </ChartShell>
  );
};

const DistributionSvg = ({
  model,
}: Readonly<{ model: DistributionChartModel }>) => {
  const allX = [
    ...model.bars.flatMap((b) => [b.x0, b.x1]),
    ...model.curves.flatMap((c) => c.points.map((p) => p.x)),
    ...model.cutoffs.map((c) => c.x),
  ];
  const allY = [
    0,
    ...model.bars.map((b) => b.height),
    ...model.curves.flatMap((c) => c.points.map((p) => p.y)),
  ];
  const minX = Math.min(...allX);
  const maxX = Math.max(...allX);
  const maxY = Math.max(1e-6, Math.max(...allY) * 1.12);
  const baseY = PAD_T + PLOT_H;

  return (
    <ChartShell
      legend={[
        ...model.curves.map((c) => ({ label: c.label, token: c.token })),
        ...model.cutoffs.map((c) => ({ label: c.label, token: c.token })),
      ]}
      subtitle={model.subtitle}
      title={model.title}
    >
      <svg
        aria-label={model.ariaLabel}
        className="h-auto w-full rounded-md border border-border/60 bg-background"
        role="img"
        viewBox={`0 0 ${W} ${H}`}
      >
        <AxisFrame
          maxX={maxX}
          maxY={maxY}
          minX={minX}
          minY={0}
          xLabel={model.xLabel}
          yLabel="Density"
        />
        {model.bars.map((bar, idx) => {
          const x = scaleX(bar.x0, minX, maxX);
          const w = Math.max(2, scaleX(bar.x1, minX, maxX) - x - 1);
          const y = scaleY(bar.height, 0, maxY);
          return (
            <rect
              fill={bar.tail ? "var(--destructive)" : "var(--info)"}
              fillOpacity={bar.tail ? 0.42 : 0.25}
              height={Math.max(0, baseY - y)}
              key={idx}
              rx={1}
              width={w}
              x={x}
              y={y}
            />
          );
        })}
        {model.curves.map((curve) => {
          const d = polylinePath(curve.points, minX, maxX, 0, maxY);
          return (
            <path
              d={d}
              fill="none"
              key={curve.label}
              stroke={TOKEN_VAR[curve.token]}
              strokeDasharray={curve.dashed ? "5 4" : undefined}
              strokeWidth={2}
            />
          );
        })}
        {model.cutoffs.map((cut, idx) => {
          const x = scaleX(cut.x, minX, maxX);
          return (
            <g key={cut.label}>
              <line
                stroke={TOKEN_VAR[cut.token]}
                strokeDasharray="4 3"
                strokeWidth={1.6}
                x1={x}
                x2={x}
                y1={PAD_T}
                y2={baseY}
              />
              <text
                fill={TOKEN_VAR[cut.token]}
                fontFamily="var(--font-mono)"
                fontSize={10}
                textAnchor={x > W * 0.72 ? "end" : "start"}
                x={x > W * 0.72 ? x - 4 : x + 4}
                y={PAD_T + 12 + idx * 12}
              >
                {cut.label}
              </text>
            </g>
          );
        })}
      </svg>
    </ChartShell>
  );
};

const ScatterSvg = ({ model }: Readonly<{ model: ScatterChartModel }>) => {
  const allX = [
    ...model.cloud.map((p) => p.x),
    ...model.curve.map((p) => p.x),
    ...model.highlights.map((h) => h.x),
  ];
  const allY = [
    ...model.cloud.map((p) => p.y),
    ...model.curve.map((p) => p.y),
    ...model.highlights.map((h) => h.y),
  ];
  const [minX, maxX] = paddedBounds(allX);
  const [minY, maxY] = paddedBounds(allY);

  return (
    <ChartShell
      legend={[
        { label: model.curveLabel, token: "chart-1" },
        ...model.highlights.map((h) => ({ label: h.label, token: h.token })),
      ]}
      subtitle={model.subtitle}
      title={model.title}
    >
      <svg
        aria-label={model.ariaLabel}
        className="h-auto w-full rounded-md border border-border/60 bg-background"
        role="img"
        viewBox={`0 0 ${W} ${H}`}
      >
        <AxisFrame
          maxX={maxX}
          maxY={maxY}
          minX={minX}
          minY={minY}
          xLabel={model.xLabel}
          yLabel={model.yLabel}
        />
        {model.cloud.map((p, idx) => (
          <circle
            cx={scaleX(p.x, minX, maxX)}
            cy={scaleY(p.y, minY, maxY)}
            fill="var(--info)"
            fillOpacity={0.55}
            key={idx}
            r={3.2}
          />
        ))}
        <path
          d={polylinePath(model.curve, minX, maxX, minY, maxY)}
          fill="none"
          stroke="var(--chart-1)"
          strokeWidth={2.2}
        />
        {model.highlights.map((h) => {
          const cx = scaleX(h.x, minX, maxX);
          const cy = scaleY(h.y, minY, maxY);
          return (
            <g key={h.label}>
              <circle
                cx={cx}
                cy={cy}
                fill={TOKEN_VAR[h.token]}
                r={5}
                stroke="var(--background)"
                strokeWidth={1.5}
              />
              <text
                fill={TOKEN_VAR[h.token]}
                fontFamily="var(--font-mono)"
                fontSize={10}
                textAnchor={cx > W * 0.7 ? "end" : "start"}
                x={cx > W * 0.7 ? cx - 7 : cx + 7}
                y={Math.max(PAD_T + 12, cy - 6)}
              >
                {h.label}
              </text>
            </g>
          );
        })}
      </svg>
    </ChartShell>
  );
};

const BarsSvg = ({ model }: Readonly<{ model: BarChartModel }>) => {
  const allY = [
    0,
    ...model.items.map((i) => i.value),
    ...model.items.flatMap((i) =>
      i.secondaryValue === undefined ? [] : [i.secondaryValue]
    ),
    ...(model.band === undefined ? [] : [model.band, -model.band]),
  ];
  const [minY, maxY] = paddedBounds(allY);
  const zeroY = scaleY(0, minY, maxY);
  const slotW = PLOT_W / Math.max(1, model.items.length);
  const hasSecond = model.secondaryLegend !== undefined;

  return (
    <ChartShell
      legend={
        hasSecond
          ? [
              { label: model.primaryLegend, token: "chart-1" },
              { label: model.secondaryLegend, token: "chart-2" },
            ]
          : [{ label: model.primaryLegend, token: "chart-1" }]
      }
      subtitle={model.subtitle}
      title={model.title}
    >
      <svg
        aria-label={model.ariaLabel}
        className="h-auto w-full rounded-md border border-border/60 bg-background"
        role="img"
        viewBox={`0 0 ${W} ${H}`}
      >
        <AxisFrame
          hideXBounds
          maxX={model.items.length}
          maxY={maxY}
          minX={1}
          minY={minY}
          xLabel=""
          yLabel={model.yLabel}
        />
        <line
          stroke="var(--foreground)"
          strokeOpacity={0.3}
          strokeWidth={1}
          x1={PAD_L}
          x2={W - PAD_R}
          y1={zeroY}
          y2={zeroY}
        />
        {model.band === undefined ? null : (
          <>
            <line
              stroke="var(--destructive)"
              strokeDasharray="4 4"
              strokeWidth={1}
              x1={PAD_L}
              x2={W - PAD_R}
              y1={scaleY(model.band, minY, maxY)}
              y2={scaleY(model.band, minY, maxY)}
            />
            <line
              stroke="var(--destructive)"
              strokeDasharray="4 4"
              strokeWidth={1}
              x1={PAD_L}
              x2={W - PAD_R}
              y1={scaleY(-model.band, minY, maxY)}
              y2={scaleY(-model.band, minY, maxY)}
            />
          </>
        )}
        {model.items.map((item, idx) => {
          const cx = PAD_L + slotW * (idx + 0.5);
          const barW = Math.min(34, slotW * (hasSecond ? 0.34 : 0.55));
          const yVal = scaleY(item.value, minY, maxY);
          const h1 = Math.abs(zeroY - yVal);
          const top1 = Math.min(zeroY, yVal);
          const x1 = hasSecond ? cx - barW - 2 : cx - barW / 2;
          return (
            <g key={item.label}>
              <rect
                fill={TOKEN_VAR[item.token]}
                fillOpacity={0.82}
                height={Math.max(1.5, h1)}
                rx={2}
                width={barW}
                x={x1}
                y={top1}
              />
              {item.secondaryValue === undefined ? null : (
                <rect
                  fill="var(--chart-2)"
                  fillOpacity={0.82}
                  height={Math.max(
                    1.5,
                    Math.abs(zeroY - scaleY(item.secondaryValue, minY, maxY))
                  )}
                  rx={2}
                  width={barW}
                  x={cx + 2}
                  y={Math.min(zeroY, scaleY(item.secondaryValue, minY, maxY))}
                />
              )}
              <text
                fill="var(--muted-foreground)"
                fontFamily="var(--font-mono)"
                fontSize={10}
                textAnchor="middle"
                x={cx}
                y={H - 8}
              >
                {item.label}
              </text>
            </g>
          );
        })}
      </svg>
    </ChartShell>
  );
};

const HEATMAP_TONE_CLASS: Readonly<Record<"pos" | "neg" | "neutral", string>> =
  {
    neg: "border-destructive-border bg-destructive-subtle text-foreground",
    neutral: "border-border bg-muted/40 text-foreground",
    pos: "border-success-border bg-success-subtle text-foreground",
  };

const HeatmapGrid = ({ model }: Readonly<{ model: HeatmapChartModel }>) => (
  <ChartShell subtitle={model.subtitle} title={model.title}>
    <div
      aria-label={model.ariaLabel}
      className="overflow-x-auto rounded-md border border-border/60 bg-background p-3"
      role="img"
    >
      <table className="w-full border-separate border-spacing-1.5 text-xs">
        <thead>
          <tr>
            <th className="p-1 text-left font-medium text-muted-foreground" />
            {model.colLabels.map((col) => (
              <th
                className="p-1.5 text-center font-medium text-muted-foreground"
                key={col}
              >
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {model.cells.map((rowCells, rIdx) => (
            <tr key={model.rowLabels[rIdx]}>
              <th className="p-1.5 text-left font-medium text-muted-foreground">
                {model.rowLabels[rIdx]}
              </th>
              {rowCells.map((cell, cIdx) => (
                <td
                  className={`rounded-md border px-2 py-2.5 text-center font-mono font-semibold tabular-nums ${HEATMAP_TONE_CLASS[cell.tone]}`}
                  key={cIdx}
                >
                  {cell.display}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </ChartShell>
);

const BinomialTreeSvg = ({
  model,
}: Readonly<{ model: BinomialTreeChartModel }>) => {
  const depth = Math.max(1, model.depth);
  const nodePos = (step: number, upMoves: number) => {
    const x = PAD_L + 12 + (step / depth) * (PLOT_W - 24);
    const span = PLOT_H - 20;
    const center = PAD_T + PLOT_H / 2;
    const offset = (upMoves - step / 2) * (span / depth);
    return { x, y: center - offset };
  };

  return (
    <ChartShell subtitle={model.subtitle} title={model.title}>
      <svg
        aria-label={model.ariaLabel}
        className="h-auto w-full rounded-md border border-border/60 bg-background"
        role="img"
        viewBox={`0 0 ${W} ${H}`}
      >
        {model.nodes
          .filter((n) => n.step < depth)
          .map((n) => {
            const from = nodePos(n.step, n.upMoves);
            const up = nodePos(n.step + 1, n.upMoves + 1);
            const down = nodePos(n.step + 1, n.upMoves);
            return (
              <g key={`e-${n.step}-${n.upMoves}`}>
                <line
                  stroke="var(--border)"
                  strokeWidth={1.3}
                  x1={from.x}
                  x2={up.x}
                  y1={from.y}
                  y2={up.y}
                />
                <line
                  stroke="var(--border)"
                  strokeWidth={1.3}
                  x1={from.x}
                  x2={down.x}
                  y1={from.y}
                  y2={down.y}
                />
              </g>
            );
          })}
        {model.nodes.map((n) => {
          const pos = nodePos(n.step, n.upMoves);
          return (
            <g key={`n-${n.step}-${n.upMoves}`}>
              <circle
                cx={pos.x}
                cy={pos.y}
                fill="var(--card)"
                r={16}
                stroke="var(--chart-1)"
                strokeWidth={1.5}
              />
              <text
                fill="var(--foreground)"
                fontFamily="var(--font-mono)"
                fontSize={8.5}
                textAnchor="middle"
                x={pos.x}
                y={pos.y - 1}
              >
                {n.spot.toFixed(0)}
              </text>
              <text
                fill="var(--chart-2)"
                fontFamily="var(--font-mono)"
                fontSize={8}
                textAnchor="middle"
                x={pos.x}
                y={pos.y + 9}
              >
                C {n.callValue.toFixed(1)}
              </text>
            </g>
          );
        })}
      </svg>
      <p className="mt-2 font-mono text-[11px] text-muted-foreground tabular-nums">
        {model.convergenceLabel}
      </p>
    </ChartShell>
  );
};

export const QuantLabChart = ({
  model,
}: Readonly<{ model: QuantLabChartModel | null }>) => {
  if (model === null) return null;
  if (model.kind === "multi-line") return <MultiLineSvg model={model} />;
  if (model.kind === "fan") return <FanSvg model={model} />;
  if (model.kind === "distribution") return <DistributionSvg model={model} />;
  if (model.kind === "scatter") return <ScatterSvg model={model} />;
  if (model.kind === "bars") return <BarsSvg model={model} />;
  if (model.kind === "heatmap") return <HeatmapGrid model={model} />;
  return <BinomialTreeSvg model={model} />;
};
