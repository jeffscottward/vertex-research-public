"use client";

import type {
  EconomicDashboardIndexPoint,
  EconomicDashboardPillar,
  EconomicDashboardSentiment,
  EconomicDashboardSpyWeeklyPoint,
} from "@darkfactory/api";

export type IndexRangeOption = "12" | "24" | "60" | "0";

export interface EconomicIndexChartProps {
  readonly indexSeries: readonly EconomicDashboardIndexPoint[];
  readonly range: IndexRangeOption;
  readonly spyWeekly: readonly EconomicDashboardSpyWeeklyPoint[];
}

export interface PillarSparklineProps {
  readonly inverted: boolean;
  readonly label: string;
  readonly values: readonly (number | null)[];
}

export interface PillarMiniChartProps {
  readonly inverted: boolean;
  readonly pillarName: string;
  readonly series: EconomicDashboardPillar["series24m"];
}

export interface SentimentVsSpyChartProps {
  readonly series: EconomicDashboardSentiment["series2y"];
}

const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const shortMonth = (ym: string): string => {
  const [year = "", month = ""] = ym.split("-");
  const label = MONTH_ABBR[Number(month) - 1];
  return label === undefined ? ym : `${label} '${year.slice(2)}`;
};

const monthToMs = (ym: string): number => {
  const parts = ym.split("-");
  return Date.UTC(Number(parts[0]), Number(parts[1]) - 1, 15);
};

const dateToMs = (iso: string): number => {
  const parts = iso.split("-");
  return Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
};

const computeSymmetricBounds = (
  values: readonly number[]
): Readonly<{ max: number; min: number; step: number }> => {
  let maxDist = 10;
  for (const v of values) {
    maxDist = Math.max(maxDist, Math.abs(v - 50));
  }
  const span = Math.min(50, Math.ceil((maxDist + 3) / 10) * 10);
  return { max: 50 + span, min: 50 - span, step: span >= 40 ? 20 : 10 };
};

export const EconomicIndexChart = ({
  indexSeries,
  range,
  spyWeekly,
}: EconomicIndexChartProps) => {
  const limit = Number(range);
  const nonNull = indexSeries.filter(
    (pt): pt is EconomicDashboardIndexPoint & Readonly<{ composite: number }> =>
      pt.composite !== null
  );
  const rows = limit > 0 ? nonNull.slice(-limit) : nonNull;

  if (rows.length === 0) {
    return (
      <div
        className="flex h-[280px] items-center justify-center rounded-md border border-border bg-muted/30 px-4 text-center text-muted-foreground text-sm"
        data-chart="economic-index-empty"
      >
        Not enough stored monthly history to draw the Economic Index chart.
      </div>
    );
  }

  const width = 880;
  const height = 280;
  const padL = 42;
  const padR = 52;
  const padT = 18;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const bounds = computeSymmetricBounds(rows.map((r) => r.composite));
  const yOf = (val: number): number =>
    padT + ((bounds.max - val) / (bounds.max - bounds.min)) * plotH;
  const y50 = yOf(50);

  const slotW = plotW / rows.length;
  const barW = Math.max(3, slotW * 0.72);
  const xBar = (i: number): number => padL + i * slotW + (slotW - barW) / 2;

  const monthTimes = rows.map((r) => monthToMs(r.month));
  const firstMs = Math.min(...monthTimes);
  const lastMs = Math.max(...monthTimes);
  const tSpan = Math.max(1, lastMs - firstMs);
  const spyInWindow = spyWeekly.filter((pt) => {
    const t = dateToMs(pt.date);
    return t >= firstMs - 15 * 86_400_000 && t <= lastMs + 15 * 86_400_000;
  });

  const spyCloses = spyInWindow.map((p) => p.close);
  const logLo =
    spyCloses.length > 0 ? Math.log(Math.min(...spyCloses) * 0.95) : 0;
  const logHi =
    spyCloses.length > 0 ? Math.log(Math.max(...spyCloses) * 1.05) : 1;
  const ySpy = (price: number): number =>
    padT + ((logHi - Math.log(price)) / Math.max(1e-6, logHi - logLo)) * plotH;
  const xSpy = (iso: string): number =>
    rows.length === 1
      ? padL + plotW / 2
      : padL +
        ((Math.min(lastMs, Math.max(firstMs, dateToMs(iso))) - firstMs) /
          tSpan) *
          plotW;

  const yTicks: number[] = [];
  for (let v = bounds.min; v <= bounds.max; v += bounds.step) yTicks.push(v);

  const xLabelEvery = Math.max(1, Math.ceil(rows.length / 6));
  const spyColor = (sig: EconomicDashboardSpyWeeklyPoint["signal"]): string =>
    sig === "Bullish"
      ? "var(--success)"
      : sig === "Bearish"
        ? "var(--destructive)"
        : "var(--muted-foreground)";

  const spyTicks =
    spyCloses.length > 0
      ? [
          Math.min(...spyCloses),
          Math.sqrt(Math.min(...spyCloses) * Math.max(...spyCloses)),
          Math.max(...spyCloses),
        ]
      : [];

  return (
    <div className="h-[280px] w-full" data-chart="economic-index">
      <svg
        aria-label="Economic Index monthly bars centered on 50 with S&P 500 log-scale trend line"
        className="h-full w-full"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        viewBox={`0 0 ${width} ${height}`}
      >
        {yTicks.map((tick) => {
          const y = yOf(tick);
          return (
            <g key={tick}>
              <line
                stroke={tick === 50 ? "var(--foreground)" : "var(--border)"}
                strokeOpacity={tick === 50 ? 0.85 : 0.6}
                strokeWidth={tick === 50 ? 1.2 : 1}
                x1={padL}
                x2={width - padR}
                y1={y}
                y2={y}
              />
              <text
                className="fill-muted-foreground font-mono text-[11px]"
                textAnchor="end"
                x={padL - 8}
                y={y + 4}
              >
                {tick}
              </text>
            </g>
          );
        })}

        {spyTicks.map((price, idx) => (
          <text
            className="fill-muted-foreground font-mono text-[11px]"
            key={`spy-tick-${idx}`}
            textAnchor="start"
            x={width - padR + 8}
            y={ySpy(price) + 4}
          >
            {Math.round(price)}
          </text>
        ))}

        {rows.map((pt, i) => {
          const val = pt.composite;
          const top = Math.min(y50, yOf(val));
          const h = Math.max(1.5, Math.abs(yOf(val) - y50));
          const color = val >= 50 ? "var(--chart-1)" : "var(--destructive)";
          return (
            <rect
              fill={pt.isInitial ? "transparent" : color}
              fillOpacity={pt.isInitial ? 0 : 0.55}
              height={h}
              key={pt.month}
              rx={1.5}
              stroke={color}
              strokeWidth={pt.isInitial ? 1.6 : 0}
              width={barW}
              x={xBar(i)}
              y={top}
            />
          );
        })}

        {spyInWindow.flatMap((prev, idx) => {
          const next = spyInWindow[idx + 1];
          return next === undefined
            ? []
            : [
                <line
                  key={next.date}
                  stroke={spyColor(next.signal)}
                  strokeLinecap="round"
                  strokeWidth={2}
                  x1={xSpy(prev.date)}
                  x2={xSpy(next.date)}
                  y1={ySpy(prev.close)}
                  y2={ySpy(next.close)}
                />,
              ];
        })}

        {rows.map((pt, i) =>
          i % xLabelEvery === 0 || i === rows.length - 1 ? (
            <text
              className="fill-muted-foreground font-mono text-[11px]"
              key={`lbl-${pt.month}`}
              textAnchor="middle"
              x={xBar(i) + barW / 2}
              y={height - 8}
            >
              {shortMonth(pt.month)}
            </text>
          ) : null
        )}
      </svg>
    </div>
  );
};

export const PillarSparkline = ({
  inverted,
  label,
  values,
}: PillarSparklineProps) => {
  const valid = values.filter((v): v is number => v !== null);
  if (valid.length < 2) {
    return (
      <span className="font-mono text-muted-foreground text-xs">No trend</span>
    );
  }
  const w = 72;
  const h = 24;
  const lo = Math.min(50, ...valid);
  const hi = Math.max(50, ...valid);
  const span = Math.max(1, hi - lo);
  const yOf = (v: number): number => h - 3 - ((v - lo) / span) * (h - 6);
  const xOf = (i: number): number =>
    (i * (w - 4)) / Math.max(1, values.length - 1) + 2;

  let first = 0;
  let last = 0;
  for (const [idx, val] of valid.entries()) {
    if (idx === 0) first = val;
    last = val;
  }
  const favorable = inverted ? last <= first : last >= first;
  const stroke = favorable ? "var(--success)" : "var(--destructive)";

  // Break segments cleanly across null gaps
  const segments: string[] = [];
  let current: string[] = [];
  let lastX = 0;
  let lastY = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v === null || v === undefined) {
      if (current.length >= 2) segments.push(current.join(" "));
      current = [];
      continue;
    }
    const x = xOf(i);
    const y = yOf(v);
    current.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    lastX = x;
    lastY = y;
  }
  if (current.length >= 2) segments.push(current.join(" "));

  return (
    <svg
      aria-label={`${label} 12-month sparkline`}
      className="inline-block align-middle"
      height={h}
      role="img"
      viewBox={`0 0 ${w} ${h}`}
      width={w}
    >
      <line
        stroke="var(--border)"
        strokeDasharray="2 2"
        strokeWidth={1}
        x1={0}
        x2={w}
        y1={yOf(50)}
        y2={yOf(50)}
      />
      {segments.map((pts, idx) => (
        <polyline
          fill="none"
          key={`${label}-seg-${idx}`}
          points={pts}
          stroke={stroke}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.6}
        />
      ))}
      <circle cx={lastX} cy={lastY} fill={stroke} r={2.2} />
    </svg>
  );
};

export const PillarMiniChart = ({
  inverted,
  pillarName,
  series,
}: PillarMiniChartProps) => {
  const rows = series.filter(
    (
      pt
    ): pt is Readonly<{ isInitial: boolean; month: string; score: number }> =>
      pt.score !== null
  );
  if (rows.length === 0) {
    return (
      <div
        className="flex h-[180px] items-center justify-center rounded-md border border-border bg-muted/30 px-4 text-center text-muted-foreground text-sm"
        data-chart="pillar-mini-empty"
      >
        Not enough stored history to plot {pillarName} over 24 months.
      </div>
    );
  }
  const width = 440;
  const height = 180;
  const padL = 36;
  const padR = 12;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const bounds = computeSymmetricBounds(rows.map((r) => r.score));
  const yOf = (val: number): number =>
    padT + ((bounds.max - val) / (bounds.max - bounds.min)) * plotH;
  const y50 = yOf(50);
  const slotW = plotW / rows.length;
  const barW = Math.max(4, slotW * 0.72);
  const ticks: number[] = [];
  for (let v = bounds.min; v <= bounds.max; v += bounds.step) ticks.push(v);

  return (
    <div className="h-[180px] w-full" data-chart="pillar-mini">
      <svg
        aria-label={`${pillarName} 24-month diffusion score bars`}
        className="h-full w-full"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        viewBox={`0 0 ${width} ${height}`}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              stroke={tick === 50 ? "var(--foreground)" : "var(--border)"}
              strokeOpacity={tick === 50 ? 0.85 : 0.55}
              strokeWidth={1}
              x1={padL}
              x2={width - padR}
              y1={yOf(tick)}
              y2={yOf(tick)}
            />
            <text
              className="fill-muted-foreground font-mono text-[10px]"
              textAnchor="end"
              x={padL - 6}
              y={yOf(tick) + 3.5}
            >
              {tick}
            </text>
          </g>
        ))}
        {rows.map((pt, idx) => {
          const val = pt.score;
          const good = inverted ? val < 50 : val >= 50;
          const color = good ? "var(--success)" : "var(--destructive)";
          const x = padL + idx * slotW + (slotW - barW) / 2;
          return (
            <rect
              fill={pt.isInitial ? "transparent" : color}
              fillOpacity={pt.isInitial ? 0 : 0.65}
              height={Math.max(1.5, Math.abs(yOf(val) - y50))}
              key={pt.month}
              rx={1.5}
              stroke={color}
              strokeWidth={pt.isInitial ? 1.5 : 0}
              width={barW}
              x={x}
              y={Math.min(y50, yOf(val))}
            />
          );
        })}
        {(() => {
          const labelIndices = new Set([
            0,
            Math.floor(rows.length / 2),
            rows.length - 1,
          ]);
          return rows.map((pt, idx) =>
            labelIndices.has(idx) ? (
              <text
                className="fill-muted-foreground font-mono text-[10px]"
                key={pt.month}
                textAnchor="middle"
                x={padL + idx * slotW + slotW / 2}
                y={height - 6}
              >
                {shortMonth(pt.month)}
              </text>
            ) : null
          );
        })()}
      </svg>
    </div>
  );
};

export const SentimentVsSpyChart = ({ series }: SentimentVsSpyChartProps) => {
  const valid = series.filter(
    (
      pt
    ): pt is Readonly<{
      sentiment: number;
      spyClose: number | null;
      weekEnd: string;
    }> => pt.sentiment !== null
  );
  if (valid.length < 2) {
    return (
      <div
        className="flex h-[240px] items-center justify-center rounded-md border border-border bg-muted/30 px-4 text-center text-muted-foreground text-sm"
        data-chart="sentiment-empty"
      >
        Not enough weekly sentiment history to draw the 2-year chart.
      </div>
    );
  }
  const width = 880;
  const height = 240;
  const padL = 40;
  const padR = 52;
  const padT = 16;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const ySent = (val: number): number =>
    padT + ((95 - Math.min(95, Math.max(5, val))) / 90) * plotH;
  const y50 = ySent(50);
  const xOf = (i: number): number =>
    padL + (i / Math.max(1, valid.length - 1)) * plotW;

  const sentPts = valid
    .map((pt, i) => `${xOf(i).toFixed(1)},${ySent(pt.sentiment).toFixed(1)}`)
    .join(" ");

  const spyValues = valid
    .map((pt) => pt.spyClose)
    .filter((v): v is number => v !== null && v > 0);
  const logLo =
    spyValues.length > 0 ? Math.log(Math.min(...spyValues) * 0.96) : 0;
  const logHi =
    spyValues.length > 0 ? Math.log(Math.max(...spyValues) * 1.04) : 1;
  const ySpy = (price: number): number =>
    padT + ((logHi - Math.log(price)) / Math.max(1e-6, logHi - logLo)) * plotH;

  const spySegments: string[] = [];
  let curSpy: string[] = [];
  for (let i = 0; i < valid.length; i += 1) {
    const close = valid[i]?.spyClose;
    if (close === null || close === undefined || close <= 0) {
      if (curSpy.length >= 2) spySegments.push(curSpy.join(" "));
      curSpy = [];
      continue;
    }
    curSpy.push(`${xOf(i).toFixed(1)},${ySpy(close).toFixed(1)}`);
  }
  if (curSpy.length >= 2) spySegments.push(curSpy.join(" "));

  const labelStep = Math.max(1, Math.floor((valid.length - 1) / 4));
  return (
    <div className="h-[240px] w-full" data-chart="sentiment-vs-spy">
      <svg
        aria-label="Weekly Investor Sentiment 0 to 100 compared against S&P 500 over 2 years"
        className="h-full w-full"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        viewBox={`0 0 ${width} ${height}`}
      >
        {[10, 30, 50, 70, 90].map((tick) => (
          <g key={tick}>
            <line
              stroke={tick === 50 ? "var(--foreground)" : "var(--border)"}
              strokeOpacity={tick === 50 ? 0.85 : 0.55}
              strokeWidth={1}
              x1={padL}
              x2={width - padR}
              y1={ySent(tick)}
              y2={ySent(tick)}
            />
            <text
              className="fill-muted-foreground font-mono text-[11px]"
              textAnchor="end"
              x={padL - 8}
              y={ySent(tick) + 4}
            >
              {tick}
            </text>
          </g>
        ))}

        {/* Translucent shading: success above 50, destructive below 50 */}
        <rect
          fill="var(--success)"
          fillOpacity={0.07}
          height={Math.max(0, y50 - padT)}
          width={plotW}
          x={padL}
          y={padT}
        />
        <rect
          fill="var(--destructive)"
          fillOpacity={0.07}
          height={Math.max(0, padT + plotH - y50)}
          width={plotW}
          x={padL}
          y={y50}
        />

        {spySegments.map((pts, idx) => (
          <polyline
            fill="none"
            key={`spy-seg-${idx}`}
            points={pts}
            stroke="var(--muted-foreground)"
            strokeDasharray="4 3"
            strokeWidth={1.6}
          />
        ))}

        <polyline
          fill="none"
          points={sentPts}
          stroke="var(--foreground)"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
        />

        {valid.map((pt, i) =>
          i % labelStep === 0 || i === valid.length - 1 ? (
            <text
              className="fill-muted-foreground font-mono text-[11px]"
              key={`sent-lbl-${pt.weekEnd}`}
              textAnchor="middle"
              x={xOf(i)}
              y={height - 6}
            >
              {pt.weekEnd.slice(2)}
            </text>
          ) : null
        )}
      </svg>
    </div>
  );
};
