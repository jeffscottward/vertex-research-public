"use client";
// What: Quant lab view: gap-fill rates, opening-range breakout statistics and today's reference levels.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx.
// See: docs/vertex-rebuild/intraday-planner.md.
import {
  type GapFillRow,
  type InstantBacktestSeriesListOutput,
  INTRADAY_PLANNER_BAR_MINUTES,
  INTRADAY_PLANNER_RANGE_MINUTES,
  INTRADAY_PLANNER_TARGET_RS,
  INTRADAY_PLANNER_YEARS,
  type IntradayPlannerPlanOutput,
  IntradayPlannerSymbolSchema,
  type OrbFilter,
  type OrbRow,
  type PlannerToday,
} from "@darkfactory/api";
import {
  Badge,
  Panel,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import { useState } from "react";

import type { IntradayPlannerGateway } from "./intraday-planner-client.ts";
import {
  countText,
  newYorkText,
  percentText,
  PHASE_LABELS,
  priceText,
  rateText,
  signedR,
} from "./intraday-planner-format.ts";
import { ChoiceSelect } from "./setup-replay-workspace.tsx";
import { usePlannerRead } from "./use-planner-read.ts";

type Choices = Readonly<{
  barMinutes: (typeof INTRADAY_PLANNER_BAR_MINUTES)[number];
  rangeMinutes: (typeof INTRADAY_PLANNER_RANGE_MINUTES)[number];
  symbol: string;
  targetR: (typeof INTRADAY_PLANNER_TARGET_RS)[number];
  years: (typeof INTRADAY_PLANNER_YEARS)[number];
}>;

const DEFAULT_SYMBOL = "SPY";

const FILTER_LABELS: Readonly<Record<OrbFilter, string>> = {
  "against-gap": "Against the gap (0.25% or more)",
  all: "All breakouts",
  "high-rvol": "Opening volume 1.5x or more",
  "with-gap": "With the gap (0.25% or more)",
};

const CHART_WIDTH = 560;
const CHART_HEIGHT = 200;
const CHART_LEFT = 40;
const CHART_BOTTOM = 26;
const CHART_TOP = 14;
const PLOT_HEIGHT = CHART_HEIGHT - CHART_TOP - CHART_BOTTOM;
const yOf = (rate: number) => CHART_TOP + (1 - rate) * PLOT_HEIGHT;

const CHART_SIDES = [
  { direction: "up", fill: "var(--vx-gold)", label: "Gap up" },
  { direction: "down", fill: "var(--muted-foreground)", label: "Gap down" },
] as const;

/** Same-day fill rate per bucket as bars, with the 95% interval as a line. */
const GapFillChart = ({ rows }: { readonly rows: readonly GapFillRow[] }) => {
  const buckets = [...new Set(rows.map((row) => row.bucket))];
  const step = (CHART_WIDTH - CHART_LEFT) / buckets.length;
  const width = step * 0.32;
  return (
    <figure className="space-y-2">
      <svg
        aria-label="Same-day gap-fill rate by gap size"
        className="h-auto w-full rounded-md border border-border bg-background"
        role="img"
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
      >
        {[0, 0.5, 1].map((rate) => (
          <g key={rate}>
            <line
              stroke="var(--border)"
              x1={CHART_LEFT}
              x2={CHART_WIDTH}
              y1={yOf(rate)}
              y2={yOf(rate)}
            />
            <text
              className="fill-muted-foreground text-[11px]"
              textAnchor="end"
              x={CHART_LEFT - 6}
              y={yOf(rate) + 4}
            >
              {rate * 100}%
            </text>
          </g>
        ))}
        {buckets.map((bucket, index) => (
          <text
            className="fill-muted-foreground text-[11px]"
            key={bucket}
            textAnchor="middle"
            x={CHART_LEFT + step * (index + 0.5)}
            y={CHART_HEIGHT - 8}
          >
            {bucket}%
          </text>
        ))}
        {CHART_SIDES.flatMap(({ direction, fill }, side) =>
          rows
            .filter((row) => row.direction === direction)
            .map((row) => {
              const rate = row.filledSameDay;
              if (rate === null) return null;
              const x =
                CHART_LEFT +
                step * (buckets.indexOf(row.bucket) + 0.5) +
                (side - 1) * width;
              const middle = x + width / 2;
              return (
                <g
                  data-gap-bar={`${direction}:${row.bucket}`}
                  key={`${direction}:${row.bucket}`}
                >
                  <rect
                    fill={fill}
                    fillOpacity={0.75}
                    height={rate.rate * PLOT_HEIGHT}
                    width={width - 2}
                    x={x}
                    y={yOf(rate.rate)}
                  />
                  <line
                    stroke="var(--foreground)"
                    x1={middle}
                    x2={middle}
                    y1={yOf(rate.high)}
                    y2={yOf(rate.low)}
                  />
                </g>
              );
            })
        )}
      </svg>
      <figcaption className="flex flex-wrap gap-x-4 text-muted-foreground text-xs">
        {CHART_SIDES.map(({ direction, fill, label }) => (
          <span className="inline-flex items-center gap-1.5" key={direction}>
            <span
              aria-hidden="true"
              className="inline-block size-2.5 rounded-full"
              style={{ background: fill }}
            />
            {label}
          </span>
        ))}
        <span>Line: 95% interval</span>
      </figcaption>
    </figure>
  );
};

const Tile = ({
  detail,
  label,
  value,
}: Readonly<{ detail: string; label: string; value: string }>) => (
  <div className="rounded-xl border border-border bg-card px-4 py-3">
    <dt className="text-muted-foreground text-xs">{label}</dt>
    <dd className="mt-1 font-mono font-semibold text-foreground text-lg tabular-nums">
      {value}
    </dd>
    <dd className="text-muted-foreground text-xs">{detail}</dd>
  </div>
);

const rangeTile = (plan: PlannerToday) =>
  plan.openingRange === null
    ? plan.phase === "premarket" || plan.phase === "opening-range"
      ? { detail: "Not complete yet", value: "Pending" }
      : { detail: "Opening bars are missing", value: "No range" }
    : {
        detail:
          plan.openingRange.rvol === null
            ? "Fewer than 5 sessions to compare its volume with"
            : `Volume ${plan.openingRange.rvol.toFixed(2)}x its average`,
        value: `${priceText(plan.openingRange.low)} to ${priceText(plan.openingRange.high)}`,
      };

const breakoutText = ({ breakout }: PlannerToday): string =>
  breakout === null
    ? "No close outside the range so far."
    : `First close outside the range: ${breakout.side} at ${priceText(breakout.price)}, ${newYorkText(breakout.at)}.`;

const TodayView = ({ plan }: { readonly plan: PlannerToday }) => (
  <div className="space-y-4">
    <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Tile
        detail={`${plan.openIndicated ? "Indicated open" : "Open"} ${priceText(plan.open)}, prior close ${priceText(plan.priorClose)}`}
        label={`Gap on ${plan.day}`}
        value={percentText(plan.gapPct)}
      />
      <Tile
        detail={
          plan.fill === null
            ? "The gap is under 0.1% or over 40%"
            : `Past gaps of this size: ${countText(plan.fill.count)}`
        }
        label="Same-day fill rate"
        value={plan.fill === null ? "No bucket" : rateText(plan.fill.rate)}
      />
      <Tile
        detail={newYorkText(plan.lastAt)}
        label={plan.filled ? "Last price, gap filled" : "Last price, gap open"}
        value={priceText(plan.lastPrice)}
      />
      <Tile label="Opening range" {...rangeTile(plan)} />
    </dl>
    {plan.sides.length === 0 ? null : (
      <>
        <p className="text-sm">{breakoutText(plan)}</p>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Breakout side</TableHead>
              <TableHead>Trigger</TableHead>
              <TableHead>Invalid beyond</TableHead>
              <TableHead>Target</TableHead>
              <TableHead>Defined-risk structure</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plan.sides.map((side) => (
              <TableRow data-planner-side={side.side} key={side.side}>
                <TableCell className="capitalize">{side.side}</TableCell>
                <TableCell className="font-mono tabular-nums">
                  {priceText(side.trigger)}
                </TableCell>
                <TableCell className="font-mono tabular-nums">
                  {priceText(side.stop)}
                </TableCell>
                <TableCell className="font-mono tabular-nums">
                  {priceText(side.target)}
                </TableCell>
                <TableCell className="whitespace-normal">
                  {side.structure}: buy the strike near{" "}
                  {priceText(side.trigger)}, sell the strike near{" "}
                  {priceText(side.target)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </>
    )}
    <p className="text-muted-foreground text-xs">
      Levels of the underlying for defined-risk options research. The debit paid
      is the largest loss of a debit spread. No shares, no order, no advice to
      trade.
    </p>
  </div>
);

const GapFillTable = ({ rows }: { readonly rows: readonly GapFillRow[] }) => (
  <Table>
    <TableHeader>
      <TableRow>
        <TableHead>Gap</TableHead>
        <TableHead>Sessions</TableHead>
        <TableHead>Filled same day</TableHead>
        <TableHead>Filled within 5 sessions</TableHead>
        <TableHead>Closed beyond the open</TableHead>
        <TableHead>Median extension</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {rows.map((row) => (
        <TableRow key={`${row.direction}:${row.bucket}`}>
          <TableCell>
            {row.direction === "up" ? "Up" : "Down"} {row.bucket}%
          </TableCell>
          <TableCell>{countText(row.count)}</TableCell>
          <TableCell>{rateText(row.filledSameDay)}</TableCell>
          <TableCell>{rateText(row.filledWithin5)}</TableCell>
          <TableCell>{rateText(row.continued)}</TableCell>
          <TableCell>
            {row.medianExtensionPct === null
              ? "No cases"
              : `${row.medianExtensionPct.toFixed(2)}%`}
          </TableCell>
        </TableRow>
      ))}
    </TableBody>
  </Table>
);

const OrbTable = ({ rows }: { readonly rows: readonly OrbRow[] }) => (
  <Table>
    <TableHeader>
      <TableRow>
        <TableHead>Breakout</TableHead>
        <TableHead>Sessions</TableHead>
        <TableHead>Target first</TableHead>
        <TableHead>Stop / time exits</TableHead>
        <TableHead>Held at the close</TableHead>
        <TableHead>Average</TableHead>
        <TableHead>Median</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {rows.map((row) => (
        <TableRow key={`${row.side}:${row.filter}`}>
          <TableCell className="whitespace-normal">
            {row.side === "long" ? "Long" : "Short"}:{" "}
            {FILTER_LABELS[row.filter]}
          </TableCell>
          <TableCell>{countText(row.count)}</TableCell>
          <TableCell>{rateText(row.targetFirst)}</TableCell>
          <TableCell>
            {row.stopFirst} / {row.timeExit}
          </TableCell>
          <TableCell>{rateText(row.heldAtClose)}</TableCell>
          <TableCell>{signedR(row.averageR)}</TableCell>
          <TableCell>{signedR(row.medianR)}</TableCell>
        </TableRow>
      ))}
    </TableBody>
  </Table>
);

const PlanView = ({ plan }: { readonly plan: IntradayPlannerPlanOutput }) => {
  const { gapFill, intraday, today } = plan;
  return (
    <div className="space-y-4" data-intraday-plan={plan.symbol}>
      <Panel
        actions={
          today.status === "ready" ? (
            <Badge variant="outline">{PHASE_LABELS[today.plan.phase]}</Badge>
          ) : null
        }
        headingLevel={3}
        title={`${plan.symbol} session plan`}
      >
        {today.status === "ready" ? (
          <TodayView plan={today.plan} />
        ) : (
          <p className="text-sm">No session plan: {today.reason}.</p>
        )}
      </Panel>
      <Panel
        contentClassName="space-y-4"
        description={`${gapFill.sessions.toLocaleString("en-US")} sessions, ${gapFill.from} to ${gapFill.to}. ${gapFill.flat} opened within 0.1% of the prior close and ${gapFill.excluded} moved 40% or more (split suspected); neither is counted. Source: ${gapFill.source}.`}
        headingLevel={3}
        title="Gap-fill history"
      >
        <GapFillChart rows={gapFill.rows} />
        <GapFillTable rows={gapFill.rows} />
      </Panel>
      {intraday.status === "ready" ? (
        <Panel
          description={`${intraday.sessions} sessions, ${intraday.from} to ${intraday.to} (${intraday.sources.map(({ sessions, source }) => `${source} ${sessions}`).join(", ")}). ${intraday.noBreakout} had no breakout; ${intraday.skipped} were left out for missing bars. Moves of the underlying without costs or option prices.`}
          headingLevel={3}
          title="Opening-range breakouts"
        >
          <OrbTable rows={intraday.rows} />
        </Panel>
      ) : (
        <Panel headingLevel={3} title="Opening-range breakouts">
          <p className="text-sm">{intraday.reason}.</p>
        </Panel>
      )}
    </div>
  );
};

const PlannerForSymbols = ({
  gateway,
  symbols,
}: Readonly<{
  gateway: IntradayPlannerGateway;
  symbols: readonly string[];
}>) => {
  const [choices, setChoices] = useState<Choices>(() => ({
    barMinutes: 5,
    rangeMinutes: 15,
    symbol: symbols.includes(DEFAULT_SYMBOL)
      ? DEFAULT_SYMBOL
      : (symbols[0] as string),
    targetR: 1,
    years: 5,
  }));
  const state = usePlannerRead(gateway.plan, choices);
  const change = (next: Partial<Choices>) =>
    setChoices((current) => ({ ...current, ...next }));
  const shown = state.kind === "loading" ? state.previous : null;
  return (
    <>
      <form
        aria-label="Planner choices"
        className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 xl:grid-cols-5"
        onSubmit={(event) => event.preventDefault()}
      >
        <ChoiceSelect
          format={(symbol) => symbol}
          label="Symbol"
          onChange={(symbol) => change({ symbol })}
          options={symbols}
          value={choices.symbol}
        />
        <ChoiceSelect
          format={(years) => (years === 1 ? "1 year" : `${years} years`)}
          label="Gap history"
          onChange={(years) => change({ years })}
          options={INTRADAY_PLANNER_YEARS}
          value={choices.years}
        />
        <ChoiceSelect
          format={(minutes) => `${minutes} minutes`}
          label="Opening range"
          onChange={(rangeMinutes) =>
            // A 5-minute range has no 15-minute bar.
            change(
              rangeMinutes === 5
                ? { barMinutes: 5, rangeMinutes }
                : { rangeMinutes }
            )
          }
          options={INTRADAY_PLANNER_RANGE_MINUTES}
          value={choices.rangeMinutes}
        />
        <ChoiceSelect
          format={(minutes) => `${minutes}-minute close`}
          label="Breakout bar"
          onChange={(barMinutes) => change({ barMinutes })}
          options={INTRADAY_PLANNER_BAR_MINUTES.filter(
            (minutes) => choices.rangeMinutes % minutes === 0
          )}
          value={choices.barMinutes}
        />
        <ChoiceSelect
          format={(targetR) => `${targetR}R`}
          label="Target"
          onChange={(targetR) => change({ targetR })}
          options={INTRADAY_PLANNER_TARGET_RS}
          value={choices.targetR}
        />
      </form>
      <div role="status">
        {state.kind === "loading" ? (
          <p className="text-muted-foreground text-sm">
            Reading {choices.symbol} bars…
          </p>
        ) : null}
        {state.kind === "error" ? (
          <p className="rounded-md border border-destructive-border bg-destructive-subtle px-3 py-2 text-destructive text-sm">
            {state.message}
          </p>
        ) : null}
      </div>
      {state.kind === "ready" ? <PlanView plan={state.output} /> : null}
      {shown === null ? null : (
        <div aria-busy="true" className="opacity-60">
          <PlanView plan={shown} />
        </div>
      )}
    </>
  );
};

/** Stored daily series of US stocks and ETFs: the symbols the planner accepts. */
const plannerSymbols = ({
  series,
}: InstantBacktestSeriesListOutput): string[] =>
  series
    .filter(
      ({ symbol, timeframe }) =>
        timeframe === "1d" &&
        IntradayPlannerSymbolSchema.safeParse(symbol).success
    )
    .map(({ symbol }) => symbol);

const SymbolLoader = ({
  gateway,
}: {
  readonly gateway: IntradayPlannerGateway;
}) => {
  const state = usePlannerRead(gateway.series, undefined);
  if (state.kind !== "ready")
    return (
      <p className="text-sm" role="status">
        {state.kind === "loading"
          ? "Reading the stored series…"
          : state.message}
      </p>
    );
  const symbols = plannerSymbols(state.output);
  if (symbols.length === 0)
    return (
      <p className="text-sm">
        No stored daily bars of a US stock or ETF. Import a series with bun run
        vertex:bars:import.
      </p>
    );
  return <PlannerForSymbols gateway={gateway} symbols={symbols} />;
};

export const IntradayPlanner = ({
  gateway,
}: {
  readonly gateway: IntradayPlannerGateway;
}) => (
  <section
    aria-labelledby="quant-lab-gap-orb-planner"
    className="space-y-4"
    id="gap-orb-planner"
  >
    <div className="rounded-xl border border-border bg-card px-4 py-3">
      <h2
        className="font-semibold text-base text-foreground"
        id="quant-lab-gap-orb-planner"
      >
        Gap-fill and ORB planner
      </h2>
      <p className="text-muted-foreground text-xs">
        How often past opening gaps filled and how opening-range breakouts
        ended, next to today&apos;s levels. Statistics of past bars, not a
        forecast.
      </p>
    </div>
    <SymbolLoader gateway={gateway} />
  </section>
);
