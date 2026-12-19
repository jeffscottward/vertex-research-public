"use client";

import type {
  EconomicDashboardPillar,
  EconomicDashboardSentiment,
} from "@darkfactory/api";
import {
  Button,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScroll,
} from "@darkfactory/ui";
import { Check, ChevronDown, ChevronUp, Copy } from "lucide-react";
import { useEffect, useState } from "react";

import { TerminalDrawer } from "../../components/portal/portal-controls.tsx";
import {
  PillarMiniChart,
  SentimentVsSpyChart,
} from "./economic-dashboard-charts.tsx";
import {
  formatMonthLabel,
  formatOrdinal,
  formatShortDate,
  formatSignedInt,
  toneTextClass,
  toneToBadgeStatus,
  verdictToBadgeStatus,
} from "./economic-dashboard-format.ts";

export interface PillarDetailSheetProps {
  readonly onClose: () => void;
  readonly open: boolean;
  readonly pillar: EconomicDashboardPillar | null | undefined;
}

export interface SentimentDetailSheetProps {
  readonly onClose: () => void;
  readonly open: boolean;
  readonly sentiment: EconomicDashboardSentiment;
}

const CopyLinkButton = ({ label }: Readonly<{ label: string }>) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    const href = window.location.href;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(href).then(
        () => setCopied(true),
        () => setCopied(false)
      );
      return;
    }
    setCopied(false);
  };

  return (
    <Button
      aria-label={label}
      className="min-h-11"
      data-action="copy-sheet-link"
      onClick={handleCopy}
      size="sm"
      variant="outline"
    >
      {copied ? (
        <>
          <Check aria-hidden="true" className="size-4" />
          Copied
        </>
      ) : (
        <>
          <Copy aria-hidden="true" className="size-4" />
          Copy link
        </>
      )}
    </Button>
  );
};

const PillarSectionsTables = ({
  pillar,
}: Readonly<{ pillar: EconomicDashboardPillar }>) => (
  <div className="space-y-5" data-slot="pillar-full-data">
    {pillar.sections.map((section) => (
      <section className="space-y-3" key={section.title}>
        <div>
          <h3 className="font-semibold text-foreground text-sm">
            {section.title}
          </h3>
          <p className="text-muted-foreground text-xs">{section.note}</p>
        </div>
        {section.groups.map((group, groupIdx) => (
          <div className="space-y-2" key={group.name ?? `group-${groupIdx}`}>
            {group.name === null ? null : (
              <h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                {group.name}
              </h4>
            )}
            <TableScroll
              label={`${pillar.title} ${section.title} indicators`}
              minWidth="26rem"
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">Indicator</TableHead>
                    <TableHead className="text-right" scope="col">
                      Latest
                    </TableHead>
                    <TableHead className="text-right" scope="col">
                      Prior
                    </TableHead>
                    <TableHead className="text-right" scope="col">
                      Trend
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {group.rows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="max-w-[14rem]">
                        <div className="font-medium text-foreground text-xs">
                          {row.name}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {row.description}
                        </div>
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        <div>{row.latestDisplay}</div>
                        <div className="mt-0.5 flex items-center justify-end gap-1 text-[11px] text-muted-foreground">
                          <span>{row.asOf ?? "No date"}</span>
                          {row.stale ? (
                            <StatusBadge plain status="warning">
                              Stale
                            </StatusBadge>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="text-right font-mono text-muted-foreground text-xs tabular-nums">
                        {row.priorDisplay ?? "No prior"}
                      </TableCell>
                      <TableCell className="text-right">
                        <StatusBadge
                          plain
                          status={toneToBadgeStatus(row.trendTone)}
                        >
                          {row.trendLabel}
                        </StatusBadge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableScroll>
          </div>
        ))}
      </section>
    ))}
  </div>
);

export const PillarDetailSheet = ({
  onClose,
  open,
  pillar,
}: PillarDetailSheetProps) => {
  const [showFullData, setShowFullData] = useState(false);

  useEffect(() => {
    setShowFullData(false);
  }, [pillar?.id, open]);

  if (pillar === null || pillar === undefined) return null;

  return (
    <TerminalDrawer
      description={pillar.subtitle}
      onClose={onClose}
      open={open}
      title={pillar.title}
    >
      <div className="space-y-5" data-sheet={`pillar-${pillar.id}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <span className="font-mono font-semibold text-3xl text-foreground tabular-nums">
              {pillar.score === null ? "No score" : pillar.score}
            </span>
            <StatusBadge status={toneToBadgeStatus(pillar.statusTone)}>
              {pillar.statusLabel}
            </StatusBadge>
            <StatusBadge plain status={verdictToBadgeStatus(pillar.verdict)}>
              {pillar.verdict}
            </StatusBadge>
          </div>
          <CopyLinkButton label={`Copy link to ${pillar.title} detail`} />
        </div>

        <div className="grid grid-cols-3 gap-2 rounded-lg border border-border bg-card p-3 text-xs">
          <div>
            <div className="text-muted-foreground">1M change</div>
            <div className="mt-0.5 font-medium font-mono tabular-nums">
              {formatSignedInt(pillar.momChange)}
            </div>
          </div>
          <div>
            <div className="text-muted-foreground">3M change</div>
            <div className="mt-0.5 font-medium font-mono tabular-nums">
              {formatSignedInt(pillar.threeMonthChange)}
            </div>
          </div>
          <div>
            <div className="text-muted-foreground">Percentile</div>
            <div className="mt-0.5 font-medium font-mono tabular-nums">
              {formatOrdinal(pillar.percentile)}
            </div>
          </div>
        </div>

        <p className="text-foreground text-sm leading-relaxed">
          {pillar.summary}
        </p>

        <div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/30 p-3 text-xs">
          <div>
            <div className="text-muted-foreground">Official economic data</div>
            <div
              className={`mt-1 font-medium ${toneTextClass(pillar.dataTone)}`}
            >
              {pillar.dataDirection}
            </div>
          </div>
          <div>
            <div className="text-muted-foreground">Market pricing</div>
            <div
              className={`mt-1 font-medium ${toneTextClass(pillar.marketTone)}`}
            >
              {pillar.marketDirection}
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
            24-month pillar history
          </div>
          <PillarMiniChart
            inverted={pillar.invertedForComposite}
            pillarName={pillar.title}
            series={pillar.series24m}
          />
        </div>

        {pillar.baseEffects.length > 0 ? (
          <section className="space-y-2" data-slot="pillar-base-effects">
            <h3 className="font-semibold text-foreground text-sm">
              Base effects ahead
            </h3>
            <div className="space-y-2">
              {pillar.baseEffects.map((effect) => (
                <div
                  className="rounded-lg border border-border bg-card p-3 text-xs"
                  key={effect.name}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {effect.name}
                    </span>
                    <span className="font-mono text-muted-foreground tabular-nums">
                      {effect.currentDisplay}
                      {effect.watchMonth === null
                        ? ""
                        : ` · watch ${formatMonthLabel(effect.watchMonth)}`}
                    </span>
                  </div>
                  <p className="mt-1 text-muted-foreground">{effect.note}</p>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {pillar.staleCount > 0 ? (
          <p
            className="rounded-md border border-border bg-muted/40 px-3 py-2 text-muted-foreground text-xs"
            data-slot="pillar-stale-note"
          >
            {pillar.staleCount} indicator
            {pillar.staleCount === 1 ? "" : "s"} in this pillar exceeded the
            staleness threshold.
          </p>
        ) : null}

        <div className="pt-1">
          <Button
            aria-expanded={showFullData}
            className="min-h-11 w-full justify-between"
            data-action="toggle-pillar-full-data"
            onClick={() => setShowFullData((prev) => !prev)}
            variant="secondary"
          >
            <span>{showFullData ? "Hide full data" : "Show full data"}</span>
            {showFullData ? (
              <ChevronUp aria-hidden="true" className="size-4" />
            ) : (
              <ChevronDown aria-hidden="true" className="size-4" />
            )}
          </Button>
        </div>

        {showFullData ? <PillarSectionsTables pillar={pillar} /> : null}
      </div>
    </TerminalDrawer>
  );
};

export const SentimentDetailSheet = ({
  onClose,
  open,
  sentiment,
}: SentimentDetailSheetProps) => {
  const [showInputs, setShowInputs] = useState(false);

  useEffect(() => {
    setShowInputs(false);
  }, [open]);

  return (
    <TerminalDrawer
      description="Weekly composite of four cohorts (0 = extreme fear, 100 = extreme greed). Not part of the Economic Index."
      onClose={onClose}
      open={open}
      title="Investor Sentiment detail"
    >
      <div className="space-y-5" data-sheet="sentiment">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <span className="font-mono font-semibold text-3xl text-foreground tabular-nums">
              {sentiment.score === null ? "No score" : sentiment.score}
            </span>
            <StatusBadge status={toneToBadgeStatus(sentiment.moodTone)}>
              {sentiment.moodLabel}
            </StatusBadge>
          </div>
          <CopyLinkButton label="Copy link to Investor Sentiment detail" />
        </div>

        <div className="grid grid-cols-3 gap-2 rounded-lg border border-border bg-card p-3 text-xs">
          <div>
            <div className="text-muted-foreground">1W change</div>
            <div className="mt-0.5 font-medium font-mono tabular-nums">
              {formatSignedInt(sentiment.wowChange)}
            </div>
          </div>
          <div>
            <div className="text-muted-foreground">13W change</div>
            <div className="mt-0.5 font-medium font-mono tabular-nums">
              {formatSignedInt(sentiment.change13w)}
            </div>
          </div>
          <div>
            <div className="text-muted-foreground">Percentile</div>
            <div className="mt-0.5 font-medium font-mono tabular-nums">
              {formatOrdinal(sentiment.percentile)}
            </div>
          </div>
        </div>

        <p className="text-foreground text-sm leading-relaxed">
          {sentiment.trendSummary}
          {sentiment.asOfWeek === null
            ? ""
            : ` Week ending ${formatShortDate(sentiment.asOfWeek)}.`}
        </p>

        <SentimentVsSpyChart series={sentiment.series2y} />

        <section className="space-y-2.5" data-slot="sentiment-cohorts">
          <h3 className="font-semibold text-foreground text-sm">
            Four cohorts
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {sentiment.cohorts.map((cohort) => {
              const barWidth = cohort.score === null ? 0 : cohort.score;
              return (
                <div
                  className="space-y-2 rounded-lg border border-border bg-card p-3"
                  key={cohort.id}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground text-xs">
                      {cohort.name}
                    </span>
                    <StatusBadge
                      plain
                      status={toneToBadgeStatus(cohort.moodTone)}
                    >
                      {cohort.moodLabel}
                    </StatusBadge>
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-mono font-semibold text-foreground text-xl tabular-nums">
                      {cohort.score === null ? "No score" : cohort.score}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      0–100 scale
                    </span>
                  </div>
                  <div
                    aria-hidden="true"
                    className="h-2 w-full overflow-hidden rounded-full bg-muted"
                  >
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${barWidth}%` }}
                    />
                  </div>
                  <p className="text-muted-foreground text-xs">
                    {cohort.description}
                  </p>
                </div>
              );
            })}
          </div>
        </section>

        <section className="space-y-2.5" data-slot="sentiment-gaps">
          <h3 className="font-semibold text-foreground text-sm">
            Gaps to watch
          </h3>
          <div className="space-y-2">
            {sentiment.gaps.map((gap) => (
              <div
                className="rounded-lg border border-border bg-card p-3 text-xs"
                key={gap.id}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    {gap.name}
                  </span>
                  <span className="font-mono font-semibold text-foreground tabular-nums">
                    {formatSignedInt(gap.value)}
                  </span>
                </div>
                <p className="mt-1 text-muted-foreground">
                  {gap.interpretation}
                </p>
              </div>
            ))}
          </div>
        </section>

        <div className="pt-1">
          <Button
            aria-expanded={showInputs}
            className="min-h-11 w-full justify-between"
            data-action="toggle-sentiment-inputs"
            onClick={() => setShowInputs((prev) => !prev)}
            variant="secondary"
          >
            <span>{showInputs ? "Hide inputs" : "Show all inputs"}</span>
            {showInputs ? (
              <ChevronUp aria-hidden="true" className="size-4" />
            ) : (
              <ChevronDown aria-hidden="true" className="size-4" />
            )}
          </Button>
        </div>

        {showInputs ? (
          <div className="space-y-4" data-slot="sentiment-inputs-tables">
            {sentiment.cohorts.map((cohort) => (
              <section className="space-y-2" key={cohort.id}>
                <h4 className="font-semibold text-foreground text-xs uppercase tracking-wide">
                  {cohort.name}
                </h4>
                <TableScroll label={`${cohort.name} inputs`} minWidth="24rem">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col">Input</TableHead>
                        <TableHead className="text-right" scope="col">
                          Latest
                        </TableHead>
                        <TableHead className="text-right" scope="col">
                          Score
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cohort.inputs.map((input) => (
                        <TableRow key={input.id}>
                          <TableCell className="max-w-[14rem]">
                            <div className="font-medium text-foreground text-xs">
                              {input.name}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              {input.description}
                            </div>
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums">
                            <div>{input.latestDisplay}</div>
                            {input.stale ? (
                              <StatusBadge plain status="warning">
                                Stale
                              </StatusBadge>
                            ) : null}
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums">
                            <StatusBadge
                              plain
                              status={toneToBadgeStatus(input.tone)}
                            >
                              {input.score === null ? "No score" : input.score}
                            </StatusBadge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableScroll>
              </section>
            ))}
          </div>
        ) : null}
      </div>
    </TerminalDrawer>
  );
};
