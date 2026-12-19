"use client";

import type {
  EconomicDashboardCalendarRow,
  EconomicDashboardOutput,
  EconomicDashboardPillar,
  EconomicDashboardPillarId,
  EconomicDashboardPolicyTile,
  EconomicDashboardRegime,
} from "@darkfactory/api";
import {
  Button,
  EmptyState,
  PageHeader,
  Panel,
  Skeleton,
  StatusBadge,
  type StatusBadgeProps,
} from "@darkfactory/ui";
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  RotateCcw,
  Waves,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import { OperatorAccessRequired } from "../../components/portal/agent-ops-client.tsx";
import { describeApiFailure } from "../../components/portal/api-failure.ts";
import { SegmentedPills } from "../../components/portal/portal-controls.tsx";
import {
  EconomicIndexChart,
  type IndexRangeOption,
  PillarSparkline,
  SentimentVsSpyChart,
} from "./economic-dashboard-charts.tsx";
import {
  formatCalendarDayHeader,
  formatMonthLabel,
  formatOrdinal,
  formatShortDate,
  formatSignedInt,
  formatSignedPct,
  toneTextClass,
  toneToBadgeStatus,
  verdictToBadgeStatus,
} from "./economic-dashboard-format.ts";
import {
  createBrowserEconomicDashboardGateway,
  type EconomicDashboardGateway,
} from "./economic-dashboard-gateway.ts";
import {
  PillarDetailSheet,
  SentimentDetailSheet,
} from "./economic-dashboard-sheets.tsx";

type LoadState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ message: string; type: "error" }>
  | Readonly<{ data: EconomicDashboardOutput; type: "ready" }>;

type SheetTarget =
  | Readonly<{ kind: "closed" }>
  | Readonly<{ kind: "pillar"; pillarId: EconomicDashboardPillarId }>
  | Readonly<{ kind: "sentiment" }>;

type CalendarWeekTab = "this" | "next";

export interface EconomicDashboardWorkspaceProps {
  readonly gateway?: EconomicDashboardGateway;
}

const SECTION_LINKS = [
  { href: "#summary", label: "Summary" },
  { href: "#index", label: "Economic Index" },
  { href: "#scorecard", label: "Scorecard" },
  { href: "#sentiment", label: "Sentiment" },
  { href: "#calendar", label: "Calendar" },
] as const;

const RANGE_OPTIONS = [
  { label: "1Y", value: "12" },
  { label: "2Y", value: "24" },
  { label: "5Y", value: "60" },
  { label: "Max", value: "0" },
] as const satisfies readonly { label: string; value: IndexRangeOption }[];

const DETAIL_HASH_TO_PILLAR: Readonly<
  Record<string, EconomicDashboardPillarId>
> = {
  "#detail-growth": "Growth",
  "#detail-housing": "Housing",
  "#detail-inflation": "Inflation",
  "#detail-labor": "Labor",
  "#detail-liquidity": "Liquidity",
};

const REGIME_TO_BADGE: Readonly<
  Record<EconomicDashboardRegime, StatusBadgeProps["status"]>
> = {
  Disinflation: "info",
  Goldilocks: "success",
  "Insufficient data": "neutral",
  Reflation: "warning",
  Stagflation: "destructive",
};

const parseSheetHash = (hash: string): SheetTarget => {
  const normalized = hash.toLowerCase();
  if (normalized === "#detail-sentiment") return { kind: "sentiment" };
  const pillarId = DETAIL_HASH_TO_PILLAR[normalized];
  if (pillarId !== undefined) return { kind: "pillar", pillarId };
  return { kind: "closed" };
};

const headerStatus = (
  state: LoadState
): Readonly<{ label: string; tone: StatusBadgeProps["status"] }> => {
  if (state.type === "loading") return { label: "Loading", tone: "info" };
  if (state.type === "forbidden") {
    return { label: "Restricted", tone: "warning" };
  }
  if (state.type === "error") return { label: "Error", tone: "destructive" };
  if (state.data.status === "ready") return { label: "Ready", tone: "success" };
  if (state.data.status === "partial") {
    return { label: "Partial", tone: "warning" };
  }
  return { label: "No series", tone: "neutral" };
};

const streakText = (
  direction: EconomicDashboardOutput["summary"]["streakDirection"],
  months: number
): string => {
  if (direction === "none" || months === 0) return "";
  if (direction === "above") return `above 50 for ${months} mo.`;
  if (direction === "below") return `below 50 for ${months} mo.`;
  return `at 50 for ${months} mo.`;
};

const indexLabelTone = (
  label: EconomicDashboardOutput["summary"]["indexLabel"]
): StatusBadgeProps["status"] => {
  if (label === "Expansion") return "success";
  if (label === "Contraction") return "destructive";
  return "neutral";
};

const PolicyTileCard = ({
  tile,
  title,
}: Readonly<{ tile: EconomicDashboardPolicyTile; title: string }>) => (
  <div className="rounded-lg border border-border bg-card p-3.5">
    <div className="font-medium text-[11px] text-muted-foreground uppercase tracking-wide">
      {title}
    </div>
    <div
      className={`mt-1 font-semibold text-sm ${toneTextClass(tile.tone)}`}
      data-policy-label={title}
    >
      {tile.label}
    </div>
    {tile.sinceDate === null ? null : (
      <div className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
        since {formatShortDate(tile.sinceDate)}
      </div>
    )}
    <p className="mt-1.5 text-muted-foreground text-xs">{tile.detail}</p>
  </div>
);

const MethodologyNoteToggle = ({
  id,
  note,
  summary,
}: Readonly<{ id: string; note: string; summary: string }>) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-border border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs">
        <span>{summary}</span>
        <Button
          aria-expanded={open}
          className="min-h-11"
          data-notes-toggle={id}
          onClick={() => setOpen((prev) => !prev)}
          size="sm"
          variant="ghost"
        >
          <span>{open ? "Hide notes" : "Notes"}</span>
          {open ? (
            <ChevronUp aria-hidden="true" className="size-4" />
          ) : (
            <ChevronDown aria-hidden="true" className="size-4" />
          )}
        </Button>
      </div>
      {open ? (
        <p
          className="mt-2 rounded-md border border-border bg-muted/40 p-3 text-muted-foreground text-xs leading-relaxed"
          data-notes-body={id}
        >
          {note}
        </p>
      ) : null}
    </div>
  );
};

const CalendarSection = ({
  asOf,
  calendar,
}: Readonly<{
  asOf: string;
  calendar: EconomicDashboardOutput["calendar"];
}>) => {
  const [weekTab, setWeekTab] = useState<CalendarWeekTab>("this");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const rows = weekTab === "this" ? calendar.thisWeek : calendar.nextWeek;
  const weekLabel =
    weekTab === "this" ? calendar.thisWeekLabel : calendar.nextWeekLabel;

  const groupedByDate = useMemo(() => {
    const groups: {
      date: string;
      rows: EconomicDashboardCalendarRow[];
    }[] = [];
    for (const row of rows) {
      const last = groups.at(-1);
      if (last !== undefined && last.date === row.date) {
        last.rows.push(row);
      } else {
        groups.push({ date: row.date, rows: [row] });
      }
    }
    return groups;
  }, [rows]);

  const weekOptions = [
    { count: calendar.thisWeek.length, label: "This week", value: "this" },
    { count: calendar.nextWeek.length, label: "Next week", value: "next" },
  ] as const;

  return (
    <Panel
      actions={
        <SegmentedPills
          ariaLabel="Economic calendar week"
          onChange={(next) => {
            setWeekTab(next);
            setExpandedId(null);
          }}
          options={weekOptions}
          value={weekTab}
        />
      }
      className="scroll-mt-[calc(var(--sticky-tabs-top)+4rem)]"
      description={`Scheduled U.S. data releases, ${weekLabel}. Times ET. Select a release for context.`}
      id="calendar"
      title="Exhibit 4 — U.S. Economic Calendar"
    >
      {groupedByDate.length === 0 ? (
        <EmptyState
          description="No U.S. macro releases are scheduled in the stored calendar for this window."
          title="No scheduled releases"
        />
      ) : (
        <div className="space-y-4" data-slot="calendar-groups">
          {groupedByDate.map((group) => (
            <div className="space-y-1.5" key={group.date}>
              <div className="flex items-center gap-2 rounded-md bg-muted/50 px-3 py-1.5 font-medium text-muted-foreground text-xs uppercase tracking-wide">
                <span>{formatCalendarDayHeader(group.date)}</span>
                {group.date === asOf ? (
                  <StatusBadge plain status="info">
                    Today
                  </StatusBadge>
                ) : null}
              </div>
              <div className="divide-y divide-border rounded-lg border border-border bg-card">
                {group.rows.map((row) => {
                  const isOpen = expandedId === row.id;
                  return (
                    <div key={row.id}>
                      <button
                        aria-expanded={isOpen}
                        className="flex min-h-11 w-full flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        data-calendar-row={row.id}
                        onClick={() =>
                          setExpandedId((prev) =>
                            prev === row.id ? null : row.id
                          )
                        }
                        type="button"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-3">
                          <span className="w-16 shrink-0 font-mono text-muted-foreground text-xs tabular-nums">
                            {row.timeEt}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-foreground text-sm">
                              {row.name}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-1">
                              {row.pillars.map((pillar) => (
                                <StatusBadge
                                  key={pillar}
                                  plain
                                  status="neutral"
                                >
                                  {pillar}
                                </StatusBadge>
                              ))}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <div className="text-right font-mono text-xs tabular-nums">
                            <div className="font-medium text-foreground">
                              {row.lastDisplay}
                            </div>
                            {row.priorDisplay === null ? null : (
                              <div className="text-[11px] text-muted-foreground">
                                prior {row.priorDisplay}
                              </div>
                            )}
                          </div>
                          <StatusBadge
                            plain
                            status={toneToBadgeStatus(row.trendTone)}
                          >
                            {row.trendLabel}
                          </StatusBadge>
                        </div>
                      </button>
                      {isOpen ? (
                        <div
                          className="border-border border-t bg-muted/30 px-4 py-3 text-xs"
                          data-calendar-why={row.id}
                        >
                          <p className="text-foreground leading-relaxed">
                            {row.why}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            Source: {row.source}
                          </p>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
      <MethodologyNoteToggle
        id="calendar"
        note="Release dates come from stored Fed, Treasury, and rig macro calendars, matched against 25 U.S. release patterns to display recent prints and 3-month trends from FRED."
        summary="Times are usual release times, ET."
      />
    </Panel>
  );
};

const DashboardSkeleton = () => (
  <div className="space-y-5" data-slot="economic-dashboard-loading">
    <Skeleton className="h-44 w-full rounded-lg" />
    <Skeleton className="h-80 w-full rounded-lg" />
    <Skeleton className="h-72 w-full rounded-lg" />
  </div>
);

const ScorecardRow = ({
  onSelect,
  pillar,
}: Readonly<{
  onSelect: (pillarId: EconomicDashboardPillarId) => void;
  pillar: EconomicDashboardPillar;
}>) => (
  <button
    aria-label={`Open ${pillar.title} detail`}
    className="grid min-h-14 w-full grid-cols-1 items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:grid-cols-[minmax(10rem,1.4fr)_minmax(7rem,1fr)_4.5rem_4.5rem_5rem_1.5rem]"
    data-pillar-row={pillar.id}
    onClick={() => onSelect(pillar.id)}
    type="button"
  >
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-foreground text-sm">
          {pillar.title}
        </span>
        {pillar.staleCount > 0 ? (
          <StatusBadge plain status="warning">
            {pillar.staleCount} stale
          </StatusBadge>
        ) : null}
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs">
        <span className={toneTextClass(pillar.statusTone)}>
          {pillar.statusLabel}
        </span>
        <span aria-hidden="true" className="text-muted-foreground">
          ·
        </span>
        <StatusBadge plain status={verdictToBadgeStatus(pillar.verdict)}>
          {pillar.verdict}
        </StatusBadge>
      </div>
    </div>
    <div className="flex items-center sm:justify-center">
      <PillarSparkline
        inverted={pillar.invertedForComposite}
        label={pillar.title}
        values={pillar.sparkline12m}
      />
    </div>
    <div className="flex items-baseline justify-between sm:block sm:text-right">
      <span className="text-muted-foreground text-xs sm:hidden">Score</span>
      <span className="font-mono font-semibold text-base text-foreground tabular-nums">
        {pillar.score === null ? "No score" : pillar.score}
      </span>
    </div>
    <div className="flex items-baseline justify-between sm:block sm:text-right">
      <span className="text-muted-foreground text-xs sm:hidden">3M Δ</span>
      <span className="font-mono text-muted-foreground text-xs tabular-nums">
        {formatSignedInt(pillar.threeMonthChange)}
      </span>
    </div>
    <div className="flex items-baseline justify-between sm:block sm:text-right">
      <span className="text-muted-foreground text-xs sm:hidden">
        Percentile
      </span>
      <span className="font-mono text-muted-foreground text-xs tabular-nums">
        {formatOrdinal(pillar.percentile)}
      </span>
    </div>
    <ChevronRight
      aria-hidden="true"
      className="hidden size-4 text-muted-foreground sm:block"
    />
  </button>
);

const SummaryPanel = ({
  asOf,
  summary,
}: Readonly<{
  asOf: string;
  summary: EconomicDashboardOutput["summary"];
}>) => {
  const streak = streakText(summary.streakDirection, summary.streakMonths);
  return (
    <Panel
      className="scroll-mt-[calc(var(--sticky-tabs-top)+4rem)]"
      description={`As of ${formatShortDate(asOf)} · ${formatMonthLabel(summary.latestMonth)}${summary.isInitial ? " (initial)" : ""}`}
      id="summary"
      title="Economic Index Summary"
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <div className="flex flex-wrap items-baseline gap-3">
            <span
              className="font-mono font-semibold text-5xl text-foreground tabular-nums"
              data-testid="index-score"
            >
              {summary.indexScore === null ? "No score" : summary.indexScore}
            </span>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={indexLabelTone(summary.indexLabel)}>
                  {summary.indexLabel}
                </StatusBadge>
                <StatusBadge plain status={REGIME_TO_BADGE[summary.regime]}>
                  Regime: {summary.regime}
                </StatusBadge>
              </div>
              <div className="font-mono text-muted-foreground text-xs tabular-nums">
                {formatSignedInt(summary.momChange)} m/m
                {streak ? ` · ${streak}` : ""}
                {" · 50 = neutral"}
              </div>
            </div>
          </div>

          <div className="flex gap-6 font-mono text-xs tabular-nums">
            <div>
              <div className="font-sans text-muted-foreground">Prior</div>
              <div className="mt-0.5 font-semibold text-base text-foreground">
                {summary.priorScore === null ? "No score" : summary.priorScore}
              </div>
            </div>
            <div>
              <div className="font-sans text-muted-foreground">3M ago</div>
              <div className="mt-0.5 font-semibold text-base text-foreground">
                {summary.threeMonthsAgoScore === null
                  ? "No score"
                  : summary.threeMonthsAgoScore}
              </div>
            </div>
          </div>
        </div>

        <p className="text-base text-foreground leading-relaxed">
          {summary.headline}
        </p>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <PolicyTileCard
            tile={summary.policyStrip.spyTrend}
            title="S&P 500 Trend"
          />
          <PolicyTileCard
            tile={summary.policyStrip.riskTolerance}
            title="Risk Tolerance"
          />
          <PolicyTileCard
            tile={summary.policyStrip.fedPolicy}
            title="The Fed"
          />
          <PolicyTileCard
            tile={summary.policyStrip.fiscalPolicy}
            title="Government"
          />
        </div>
      </div>
    </Panel>
  );
};

const IndexPanel = ({
  indexSeries,
  onRangeChange,
  range,
  spyTrend,
}: Readonly<{
  indexSeries: EconomicDashboardOutput["indexSeries"];
  onRangeChange: (value: IndexRangeOption) => void;
  range: IndexRangeOption;
  spyTrend: EconomicDashboardOutput["spyTrend"];
}>) => (
  <Panel
    actions={
      <SegmentedPills
        ariaLabel="Economic index chart range"
        onChange={onRangeChange}
        options={RANGE_OPTIONS}
        value={range}
      />
    }
    className="scroll-mt-[calc(var(--sticky-tabs-top)+4rem)]"
    description="Monthly 5-pillar Economic Diffusion Index bars (50 = neutral) with weekly S&P 500 (SPY) trend-call overlay."
    id="index"
    title="Exhibit 1 — Economic Index vs. S&P 500"
  >
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-card p-3 font-mono text-xs tabular-nums sm:grid-cols-4">
        <div>
          <div className="font-sans text-muted-foreground">
            At call{" "}
            {spyTrend.sinceDate === null
              ? ""
              : `(${formatShortDate(spyTrend.sinceDate)})`}
          </div>
          <div className="mt-0.5 font-semibold text-foreground text-sm">
            {spyTrend.startPrice === null
              ? "Not reported"
              : spyTrend.startPrice.toFixed(2)}
          </div>
        </div>
        <div>
          <div className="font-sans text-muted-foreground">Last SPY</div>
          <div className="mt-0.5 font-semibold text-foreground text-sm">
            {spyTrend.lastPrice === null
              ? "Not reported"
              : spyTrend.lastPrice.toFixed(2)}
          </div>
        </div>
        <div>
          <div className="font-sans text-muted-foreground">
            Change since call
          </div>
          <div className="mt-0.5 font-semibold text-foreground text-sm">
            {formatSignedPct(spyTrend.pctChange)}
          </div>
        </div>
        <div>
          <div className="font-sans text-muted-foreground">Days active</div>
          <div className="mt-0.5 font-semibold text-foreground text-sm">
            {spyTrend.days === null ? "Not reported" : spyTrend.days}
          </div>
        </div>
      </div>

      <EconomicIndexChart
        indexSeries={indexSeries}
        range={range}
        spyWeekly={spyTrend.weekly}
      />

      <MethodologyNoteToggle
        id="index"
        note="Each pillar blends 60% market pricing and 40% official economic data (leading series weighted 2x, Inflation inverted in the composite). The SPY trend state switches Bullish when SPY closes above its 200-day SMA with its 50-day SMA at or above the 200-day SMA, and Bearish when SPY closes below its 200-day SMA while either the 50-day SMA is below the 200-day SMA or the 200-day SMA 20-day slope is negative. Research record only, not a performance record."
        summary="Bars: Economic Index (50 = neutral). Line: SPY, log scale."
      />
    </div>
  </Panel>
);

const ScorecardPanel = ({
  biggestMoves,
  onSelectPillar,
  pillars,
}: Readonly<{
  biggestMoves: EconomicDashboardOutput["summary"]["biggestMoves"];
  onSelectPillar: (pillarId: EconomicDashboardPillarId) => void;
  pillars: EconomicDashboardOutput["pillars"];
}>) => (
  <Panel
    className="scroll-mt-[calc(var(--sticky-tabs-top)+4rem)]"
    description="Select any pillar to inspect its 24-month history, official data vs. market pricing tables, and base effects ahead."
    id="scorecard"
    title="Exhibit 2 — Component Scorecard"
  >
    <div className="space-y-4">
      {biggestMoves.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-3.5 py-2 text-xs"
          data-slot="biggest-moves"
        >
          <span className="font-medium text-muted-foreground uppercase tracking-wide">
            Biggest moves this month
          </span>
          {biggestMoves.map((move) => (
            <StatusBadge
              key={move.pillar}
              plain
              status={move.favorable ? "success" : "destructive"}
            >
              {move.pillar} {formatSignedInt(move.momChange)}
            </StatusBadge>
          ))}
        </div>
      ) : null}

      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="hidden grid-cols-[minmax(10rem,1.4fr)_minmax(7rem,1fr)_4.5rem_4.5rem_5rem_1.5rem] gap-3 border-border border-b bg-muted/40 px-4 py-2 font-medium text-[11px] text-muted-foreground uppercase tracking-wide sm:grid">
          <span>Component</span>
          <span className="text-center">12M</span>
          <span className="text-right">Score</span>
          <span className="text-right">3M Δ</span>
          <span className="text-right">Pctile</span>
          <span />
        </div>
        <div className="divide-y divide-border">
          {pillars.map((pillar) => (
            <ScorecardRow
              key={pillar.id}
              onSelect={onSelectPillar}
              pillar={pillar}
            />
          ))}
        </div>
      </div>

      <MethodologyNoteToggle
        id="scorecard"
        note="Scores run from 0 to 100 (50 = neutral). Percentiles use a trailing 10-year non-repainting history. Divergent means official data and market pricing point in opposite directions."
        summary="Scores 0–100; 50 = neutral. 3M Δ = change vs. three months earlier."
      />
    </div>
  </Panel>
);

const SentimentPanel = ({
  onOpenDetail,
  sentiment,
}: Readonly<{
  onOpenDetail: () => void;
  sentiment: EconomicDashboardOutput["sentiment"];
}>) => (
  <Panel
    actions={
      <Button
        className="min-h-11"
        data-action="open-sentiment-detail"
        onClick={onOpenDetail}
        size="sm"
        variant="secondary"
      >
        Sentiment detail
        <ChevronRight aria-hidden="true" className="size-4" />
      </Button>
    }
    className="scroll-mt-[calc(var(--sticky-tabs-top)+4rem)]"
    description="Weekly composite of Main Street, Top 1%, Retail, and Institutional positioning (0 = extreme fear, 100 = extreme greed). Not part of the Economic Index."
    id="sentiment"
    title="Exhibit 3 — Investor Sentiment"
  >
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div className="flex flex-wrap items-baseline gap-3">
          <span
            className="font-mono font-semibold text-4xl text-foreground tabular-nums"
            data-testid="sentiment-score"
          >
            {sentiment.score === null ? "No score" : sentiment.score}
          </span>
          <StatusBadge status={toneToBadgeStatus(sentiment.moodTone)}>
            {sentiment.moodLabel}
          </StatusBadge>
          <span className="font-mono text-muted-foreground text-xs tabular-nums">
            {formatSignedInt(sentiment.wowChange)} w/w
            {sentiment.asOfWeek === null
              ? ""
              : ` · week ending ${formatShortDate(sentiment.asOfWeek)}`}
          </span>
        </div>
        <div className="flex gap-6 font-mono text-xs tabular-nums">
          <div>
            <div className="font-sans text-muted-foreground">
              13-week change
            </div>
            <div className="mt-0.5 font-semibold text-foreground text-sm">
              {formatSignedInt(sentiment.change13w)}
            </div>
          </div>
          <div>
            <div className="font-sans text-muted-foreground">Percentile</div>
            <div className="mt-0.5 font-semibold text-foreground text-sm">
              {formatOrdinal(sentiment.percentile)}
            </div>
          </div>
        </div>
      </div>

      <p className="text-muted-foreground text-xs">{sentiment.trendSummary}</p>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {sentiment.cohorts.map((cohort) => (
          <div
            className="flex items-center justify-between rounded-lg border border-border bg-card px-3 py-2 text-xs"
            key={cohort.id}
          >
            <span className="font-medium text-foreground">{cohort.name}</span>
            <span className="font-mono font-semibold tabular-nums">
              {cohort.score === null ? "No score" : cohort.score}
            </span>
          </div>
        ))}
      </div>

      <SentimentVsSpyChart series={sentiment.series2y} />

      <MethodologyNoteToggle
        id="sentiment"
        note="Weekly Friday resampling over trailing 10-year non-repainting percentiles across 17 inputs in four cohorts: Main Street, Top 1%, Retail Investors, and Institutions. K-Gap = Top 1% minus Main Street; Smart-Money Gap = Institutions minus Retail."
        summary="Shaded green above 50 (greed), red below 50 (fear)."
      />
    </div>
  </Panel>
);

export const EconomicDashboardWorkspace = ({
  gateway,
}: EconomicDashboardWorkspaceProps) => {
  const [resolvedGateway] = useState<EconomicDashboardGateway>(
    () => gateway ?? createBrowserEconomicDashboardGateway()
  );
  const [state, setState] = useState<LoadState>({ type: "loading" });
  const [reloadCount, setReloadCount] = useState(0);
  const [range, setRange] = useState<IndexRangeOption>("24");
  const [sheet, setSheet] = useState<SheetTarget>({ kind: "closed" });

  useEffect(() => {
    let active = true;
    void reloadCount;
    setState({ type: "loading" });
    resolvedGateway.get().then(
      (data) => {
        if (active) setState({ data, type: "ready" });
      },
      (error: unknown) => {
        if (!active) return;
        const failure = describeApiFailure(error);
        setState(
          failure.kind === "forbidden"
            ? { type: "forbidden" }
            : { message: `${failure.code}: ${failure.message}`, type: "error" }
        );
      }
    );
    return () => {
      active = false;
    };
  }, [resolvedGateway, reloadCount]);

  useEffect(() => {
    const syncHash = () => {
      setSheet(parseSheetHash(window.location.hash));
    };
    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => {
      window.removeEventListener("hashchange", syncHash);
    };
  }, []);

  const openPillarSheet = useCallback((pillarId: EconomicDashboardPillarId) => {
    setSheet({ kind: "pillar", pillarId });
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}#detail-${pillarId.toLowerCase()}`
    );
  }, []);

  const openSentimentSheet = useCallback(() => {
    setSheet({ kind: "sentiment" });
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}#detail-sentiment`
    );
  }, []);

  const closeSheet = useCallback(() => {
    setSheet({ kind: "closed" });
    if (window.location.hash.toLowerCase().startsWith("#detail-")) {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}`
      );
    }
  }, []);

  const status = headerStatus(state);
  const activePillar =
    state.type === "ready" && sheet.kind === "pillar"
      ? state.data.pillars.find((p) => p.id === sheet.pillarId)
      : null;

  return (
    <div
      className="space-y-6"
      data-slot="sticky-tabs"
      data-workspace="economic-dashboard"
    >
      <PageHeader
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild className="min-h-11" size="sm" variant="outline">
              <Link href="/markets" prefetch={false}>
                <Waves aria-hidden="true" className="size-4" />
                Market context
              </Link>
            </Button>
            <Button asChild className="min-h-11" size="sm" variant="outline">
              <Link href="/calendar" prefetch={false}>
                <CalendarDays aria-hidden="true" className="size-4" />
                Full calendar
              </Link>
            </Button>
            <Button
              className="min-h-11"
              disabled={state.type === "loading"}
              onClick={() => setReloadCount((c) => c + 1)}
              variant="secondary"
            >
              <RotateCcw aria-hidden="true" className="size-4" />
              Refresh
            </Button>
          </div>
        }
        description="5-pillar U.S. Economic Diffusion Index, S&P 500 trend overlay, investor sentiment cohorts, and scheduled U.S. macro releases. Free public data; read-only research context."
        status={
          <StatusBadge data-macro-status={status.label} status={status.tone}>
            {status.label}
          </StatusBadge>
        }
        title="Economic dashboard"
      />

      {state.type === "loading" ? <DashboardSkeleton /> : null}
      {state.type === "forbidden" ? (
        <OperatorAccessRequired feature="market-context" />
      ) : null}
      {state.type === "error" ? (
        <Panel title="Could not load economic dashboard">
          <div className="space-y-3" role="alert">
            <p className="text-foreground text-sm">{state.message}</p>
            <Button
              className="min-h-11"
              onClick={() => setReloadCount((c) => c + 1)}
              variant="outline"
            >
              <RotateCcw aria-hidden="true" className="size-4" />
              Try again
            </Button>
          </div>
        </Panel>
      ) : null}

      {state.type === "ready" ? (
        <>
          <nav
            aria-label="Economic dashboard sections"
            className="sticky top-(--sticky-tabs-top) z-10 -mx-1 flex flex-wrap items-center gap-1.5 border-border border-b bg-background/95 px-1 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/80"
            data-slot="macro-jump-nav"
          >
            {SECTION_LINKS.map((item) => (
              <a
                className="inline-flex min-h-11 items-center rounded-md border border-transparent px-3 py-1.5 font-medium text-muted-foreground text-xs transition-colors hover:border-border hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                href={item.href}
                key={item.href}
              >
                {item.label}
              </a>
            ))}
          </nav>

          {state.data.sourceNotices.length > 0 ? (
            <div
              className="space-y-1 rounded-lg border border-border bg-muted/40 px-4 py-3 text-muted-foreground text-xs"
              data-slot="source-notices"
              role="note"
            >
              {state.data.sourceNotices.map((notice) => (
                <p key={notice}>{notice}</p>
              ))}
            </div>
          ) : null}

          {state.data.status === "no_data" ? (
            <EmptyState
              action={
                <Button
                  className="min-h-11"
                  onClick={() => setReloadCount((c) => c + 1)}
                  variant="secondary"
                >
                  <RotateCcw aria-hidden="true" className="size-4" />
                  Refresh
                </Button>
              }
              description="No stored FRED macro series or daily ETF history was found in PostgreSQL yet. Run the OpenBB macro-dashboard-fred and cross-asset jobs, then refresh."
              title="Economic series not populated"
            />
          ) : (
            <div className="space-y-6">
              <SummaryPanel
                asOf={state.data.asOf}
                summary={state.data.summary}
              />
              <IndexPanel
                indexSeries={state.data.indexSeries}
                onRangeChange={setRange}
                range={range}
                spyTrend={state.data.spyTrend}
              />
              <ScorecardPanel
                biggestMoves={state.data.summary.biggestMoves}
                onSelectPillar={openPillarSheet}
                pillars={state.data.pillars}
              />
              <SentimentPanel
                onOpenDetail={openSentimentSheet}
                sentiment={state.data.sentiment}
              />
              <CalendarSection
                asOf={state.data.asOf}
                calendar={state.data.calendar}
              />
            </div>
          )}

          <p
            className="text-muted-foreground text-xs"
            data-slot="research-only-note"
            role="note"
          >
            {state.data.researchOnlyNote}
          </p>

          <PillarDetailSheet
            onClose={closeSheet}
            open={sheet.kind === "pillar"}
            pillar={activePillar}
          />
          <SentimentDetailSheet
            onClose={closeSheet}
            open={sheet.kind === "sentiment"}
            sentiment={state.data.sentiment}
          />
        </>
      ) : null}
    </div>
  );
};
