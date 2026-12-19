"use client";

import {
  computeOptionPayoffProfile,
  type DailyRedeploymentPlanOutput,
  type DailyRedeploymentPositionOutput,
} from "@darkfactory/api";
import { cn } from "@darkfactory/ui";

import { donutArc } from "./portfolio-monitor-model.ts";

const BUCKET_COLORS = [
  { fill: "fill-amber-500", swatch: "bg-amber-500" },
  { fill: "fill-emerald-500", swatch: "bg-emerald-500" },
  { fill: "fill-sky-500", swatch: "bg-sky-500" },
  { fill: "fill-indigo-500", swatch: "bg-indigo-500" },
  { fill: "fill-rose-500", swatch: "bg-rose-500" },
  { fill: "fill-teal-500", swatch: "bg-teal-500" },
] as const;

const colorAt = (index: number) =>
  BUCKET_COLORS[index % BUCKET_COLORS.length] as (typeof BUCKET_COLORS)[number];

const CARD = "space-y-3 rounded-md border border-border bg-card p-4";

const USD_FORMATTER = new Intl.NumberFormat("en-US", {
  currency: "USD",
  maximumFractionDigits: 0,
  style: "currency",
});

const formatUsd = (value: number): string => USD_FORMATTER.format(value);

export const RedeploymentAllocationDonut = ({
  buckets,
  cashReservePct,
}: {
  readonly buckets: DailyRedeploymentPlanOutput["buckets"];
  readonly cashReservePct: number;
}) => {
  const colorByBucketId = new Map(
    buckets.map((bucket, index) => [bucket.id, colorAt(index)] as const)
  );
  const positiveBuckets = buckets.filter((bucket) => bucket.targetPct > 0);
  const totalTarget = positiveBuckets.reduce(
    (sum, bucket) => sum + bucket.targetPct,
    0
  );

  let angle = 0;
  const arcs =
    totalTarget > 0
      ? positiveBuckets.map((bucket) => {
          const start = angle;
          angle += (bucket.targetPct / totalTarget) * Math.PI * 2;
          return {
            bucket,
            color: colorByBucketId.get(
              bucket.id
            ) as (typeof BUCKET_COLORS)[number],
            path: donutArc(100, 100, 88, 52, start, angle),
          };
        })
      : [];

  return (
    <section
      aria-labelledby="redeploy-donut-title"
      className={CARD}
      data-testid="redeployment-allocation-donut"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2
          className="font-semibold text-base text-foreground"
          id="redeploy-donut-title"
        >
          Target risk allocation
        </h2>
        <span className="font-mono text-muted-foreground text-xs">
          {`Cash reserve: ${cashReservePct.toFixed(1)}% NLV`}
        </span>
      </div>

      {arcs.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No active target risk buckets in this snapshot (100% cash reserve).
        </p>
      ) : (
        <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
          <svg
            aria-label="Target risk budget allocation donut chart"
            className="size-44 shrink-0"
            role="img"
            viewBox="0 0 200 200"
          >
            {arcs.map(({ bucket, color, path }) => (
              <path
                className={cn(color.fill, "stroke-background")}
                d={path}
                key={bucket.id}
                strokeWidth={2}
              >
                <title>
                  {`${bucket.name}: target ${bucket.targetPct.toFixed(1)}%, current ${bucket.currentPct.toFixed(1)}%`}
                </title>
              </path>
            ))}
            <text
              className="fill-foreground font-mono font-semibold text-xs"
              textAnchor="middle"
              x="100"
              y="97"
            >
              {`${totalTarget.toFixed(1)}%`}
            </text>
            <text
              className="fill-muted-foreground text-[10px]"
              textAnchor="middle"
              x="100"
              y="112"
            >
              risk budget
            </text>
          </svg>

          <ul className="w-full space-y-2 text-sm">
            {buckets.map((bucket) => {
              const color = colorByBucketId.get(
                bucket.id
              ) as (typeof BUCKET_COLORS)[number];
              const deltaPrefix = bucket.deltaPct > 0 ? "+" : "";
              return (
                <li
                  className="flex items-center justify-between gap-2 border-border/60 border-b pb-1.5 last:border-b-0"
                  key={bucket.id}
                >
                  <span className="flex items-center gap-2 text-foreground">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-2.5 shrink-0 rounded-full",
                        bucket.targetPct > 0
                          ? color.swatch
                          : "bg-muted-foreground/40"
                      )}
                    />
                    <span>{bucket.name}</span>
                  </span>
                  <span className="font-mono text-muted-foreground text-xs">
                    {`${bucket.currentPct.toFixed(1)}% -> ${bucket.targetPct.toFixed(1)}% (${deltaPrefix}${bucket.deltaPct.toFixed(1)}%)`}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
};

export const RedeploymentPhasedGantt = ({
  phases,
  positions,
}: {
  readonly phases: DailyRedeploymentPlanOutput["phases"];
  readonly positions: DailyRedeploymentPlanOutput["positions"];
}) => {
  const maxDay = Math.max(
    7,
    ...phases.map((phase) => phase.startDayOffset + phase.durationDays)
  );
  const countsByPhase = new Map<string, number>();
  for (const pos of positions) {
    countsByPhase.set(pos.phaseId, (countsByPhase.get(pos.phaseId) ?? 0) + 1);
  }

  return (
    <section
      aria-labelledby="redeploy-gantt-title"
      className={CARD}
      data-testid="redeployment-phased-gantt"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2
          className="font-semibold text-base text-foreground"
          id="redeploy-gantt-title"
        >
          Phased deployment timeline
        </h2>
        <span className="font-mono text-muted-foreground text-xs">
          {`Horizon: T+0 to T+${maxDay}d`}
        </span>
      </div>

      {phases.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No staged deployment phases scheduled in this snapshot.
        </p>
      ) : (
        <div className="space-y-3">
          {phases.map((phase) => {
            const leftPct = (phase.startDayOffset / maxDay) * 100;
            const widthPct = Math.max(8, (phase.durationDays / maxDay) * 100);
            const count = countsByPhase.get(phase.id) ?? 0;
            const isAuto = phase.executionMode === "auto_eligible_intraday";
            return (
              <div className="space-y-1" key={phase.id}>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    {phase.label}
                    <span className="ml-2 font-mono text-muted-foreground">
                      {`(${count} ${count === 1 ? "position" : "positions"})`}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "rounded-full border px-2 py-0.5 font-mono text-[11px]",
                      isAuto
                        ? "border-success-border bg-success-subtle text-success-foreground"
                        : "border-border bg-muted text-muted-foreground"
                    )}
                  >
                    {isAuto ? "Auto-eligible intraday" : "Manual approval"}
                  </span>
                </div>
                <div className="relative h-5 w-full overflow-hidden rounded bg-muted">
                  <svg
                    aria-label={`${phase.label}: day T+${phase.startDayOffset} for ${phase.durationDays} days`}
                    className="h-full w-full"
                    preserveAspectRatio="none"
                    role="img"
                    viewBox="0 0 100 16"
                  >
                    <rect
                      className={isAuto ? "fill-emerald-500" : "fill-amber-500"}
                      height="12"
                      rx="2"
                      width={Math.min(100 - leftPct, widthPct)}
                      x={leftPct}
                      y="2"
                    />
                  </svg>
                </div>
                <p className="text-muted-foreground text-xs">
                  {`T+${phase.startDayOffset}d -> T+${phase.startDayOffset + phase.durationDays}d · ${phase.triggerCondition}`}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};

export const OptionPayoffChart = ({
  position,
}: {
  readonly position: DailyRedeploymentPositionOutput;
}) => {
  const effectiveContracts = position.contracts ?? 0;
  const profile = computeOptionPayoffProfile({
    contracts: effectiveContracts,
    legs: position.legs,
    spotPrice: position.spotPrice,
    structure: position.structure,
  });

  const width = 560;
  const height = 240;
  const padL = 56;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const prices = profile.points.map((pt) => pt.underlyingPrice);
  const minX = Math.min(...prices);
  const maxX = Math.max(...prices);
  const spanX = Math.max(1e-4, maxX - minX);

  const hasShortLeg = position.legs.some((leg) => leg.side === "short");
  const allY = profile.points.flatMap((pt) =>
    hasShortLeg
      ? [pt.longLegPnlUsd, pt.shortLegPnlUsd, pt.netPnlUsd, 0]
      : [pt.longLegPnlUsd, pt.netPnlUsd, 0]
  );
  const minY = Math.min(...allY);
  const maxY = Math.max(...allY);
  const spanY = Math.max(1, maxY - minY);

  const xOf = (price: number): number =>
    padL + ((price - minX) / spanX) * plotW;
  const yOf = (pnl: number): number => padT + ((maxY - pnl) / spanY) * plotH;

  const toPolyline = (pick: (pt: (typeof profile.points)[number]) => number) =>
    profile.points
      .map(
        (pt) =>
          `${xOf(pt.underlyingPrice).toFixed(1)},${yOf(pick(pt)).toFixed(1)}`
      )
      .join(" ");

  const zeroY = yOf(0);
  const spotX = xOf(position.spotPrice);
  const scaleLabel =
    position.contracts === null
      ? "Per-contract preview (contracts redacted)"
      : profile.scaleMode === "per_contract"
        ? "0 staged (per-contract preview)"
        : `${profile.effectiveContracts} ${profile.effectiveContracts === 1 ? "contract" : "contracts"}`;

  return (
    <div className="space-y-2" data-testid="option-payoff-chart">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">
          Expiration payoff (both sides + combined net)
        </span>
        <span className="font-mono text-muted-foreground">{scaleLabel}</span>
      </div>

      <svg
        aria-label={`Option payoff diagram for ${position.symbol} ${position.structure}`}
        className="w-full rounded border border-border bg-background"
        role="img"
        viewBox={`0 0 ${width} ${height}`}
      >
        <line
          className="stroke-border"
          strokeDasharray="4 3"
          x1={padL}
          x2={width - padR}
          y1={zeroY}
          y2={zeroY}
        />
        <line
          className="stroke-amber-500"
          strokeDasharray="3 3"
          strokeWidth={1.5}
          x1={spotX}
          x2={spotX}
          y1={padT}
          y2={height - padB}
        />
        {profile.breakevens
          .filter((be) => be >= minX && be <= maxX)
          .map((be) => {
            const beX = xOf(be);
            return (
              <g key={be}>
                <line
                  className="stroke-muted-foreground"
                  strokeDasharray="2 2"
                  x1={beX}
                  x2={beX}
                  y1={padT}
                  y2={height - padB}
                />
                <text
                  className="fill-muted-foreground font-mono text-[9px]"
                  textAnchor="middle"
                  x={beX}
                  y={padT - 4}
                >
                  {`BE ${be.toFixed(1)}`}
                </text>
              </g>
            );
          })}

        <polyline
          className="fill-none stroke-sky-500"
          points={toPolyline((pt) => pt.longLegPnlUsd)}
          strokeDasharray="5 3"
          strokeWidth={1.5}
        />
        {hasShortLeg ? (
          <polyline
            className="fill-none stroke-rose-500"
            points={toPolyline((pt) => pt.shortLegPnlUsd)}
            strokeDasharray="5 3"
            strokeWidth={1.5}
          />
        ) : null}
        <polyline
          className="fill-none stroke-emerald-500"
          points={toPolyline((pt) => pt.netPnlUsd)}
          strokeWidth={2.5}
        />

        <text
          className="fill-muted-foreground font-mono text-[10px]"
          textAnchor="end"
          x={padL - 6}
          y={padT + 4}
        >
          {formatUsd(maxY)}
        </text>
        <text
          className="fill-muted-foreground font-mono text-[10px]"
          textAnchor="end"
          x={padL - 6}
          y={zeroY + 3}
        >
          $0
        </text>
        <text
          className="fill-muted-foreground font-mono text-[10px]"
          textAnchor="end"
          x={padL - 6}
          y={height - padB}
        >
          {formatUsd(minY)}
        </text>
        <text
          className="fill-muted-foreground font-mono text-[10px]"
          textAnchor="start"
          x={padL}
          y={height - 10}
        >
          {`$${minX.toFixed(0)}`}
        </text>
        <text
          className="fill-amber-500 font-mono text-[10px]"
          textAnchor="middle"
          x={spotX}
          y={height - 10}
        >
          {`Spot $${position.spotPrice.toFixed(2)}`}
        </text>
        <text
          className="fill-muted-foreground font-mono text-[10px]"
          textAnchor="end"
          x={width - padR}
          y={height - 10}
        >
          {`$${maxX.toFixed(0)}`}
        </text>
      </svg>

      <div className="flex flex-wrap gap-3 text-muted-foreground text-xs">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 bg-emerald-500" />
          Net structure
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 border-sky-500 border-t-2 border-dashed" />
          Long leg
        </span>
        {hasShortLeg ? (
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 border-rose-500 border-t-2 border-dashed" />
            Short leg
          </span>
        ) : null}
        <span className="font-mono text-foreground">
          {`Max profit: ${
            profile.scaleMode === "per_contract"
              ? profile.perContractMaxProfitUsd === null
                ? "Unlimited"
                : formatUsd(profile.perContractMaxProfitUsd)
              : profile.maxProfitUsd === null
                ? "Unlimited"
                : formatUsd(profile.maxProfitUsd)
          }`}
        </span>
        <span className="font-mono text-foreground">
          {`Max loss: ${formatUsd(profile.scaleMode === "per_contract" ? profile.perContractMaxLossUsd : profile.maxLossUsd)}`}
        </span>
        <span className="font-mono text-foreground">
          {`Breakeven: ${profile.breakevens.length > 0 ? profile.breakevens.map((be) => `$${be.toFixed(2)}`).join(", ") : "None"}`}
        </span>
      </div>
    </div>
  );
};
