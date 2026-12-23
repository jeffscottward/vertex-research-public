"use client";
// What: Quant lab view: the watchlist's gappers ranked by gap, relative volume and catalyst.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx.
// See: docs/vertex-rebuild/intraday-planner.md.
import {
  type Gapper,
  type GapperCatalyst,
  type GapperCatalystKind,
  type GapperFiling,
  type GapperRvol,
  GAPPER_SCORE_WEIGHTS,
  INTRADAY_PLANNER_MIN_GAPS,
  type IntradayPlannerGappersOutput,
} from "@darkfactory/api";
import {
  Badge,
  Button,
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
} from "./intraday-planner-format.ts";
import { ChoiceSelect } from "./setup-replay-workspace.tsx";
import { usePlannerRead } from "./use-planner-read.ts";

const CATALYST_LABELS: Readonly<Record<GapperCatalystKind, string>> = {
  analyst: "Analyst action",
  deal: "Deal",
  distress: "Distress",
  earnings: "Earnings or guidance",
  executive: "Executive change",
  headline: "Untagged headline",
  legal: "Legal or regulatory",
  offering: "Share offering",
  "other-8k": "Other 8-K",
};

const catalystText = (catalyst: GapperCatalyst): string => {
  if (catalyst.status === "found") return CATALYST_LABELS[catalyst.kind];
  return catalyst.status === "none"
    ? "None since the prior close"
    : "None found, but not every source was read";
};

const rvolText = (rvol: GapperRvol): string =>
  rvol.status === "ready"
    ? `${rvol.value.toFixed(2)}x ${rvol.basis} (${rvol.baselineSessions} sessions, ${rvol.source})`
    : `No volume ratio: ${rvol.reason}`;

const fillText = (fill: Gapper["fill"]): string =>
  fill === null
    ? "No stored daily bars for this gap"
    : `${rateText(fill.rate)}, ${countText(fill.count)} past gaps of ${fill.bucket}%`;

const filingText = (filing: GapperFiling): string =>
  `${filing.title}${filing.items.length === 0 ? "" : ` (${filing.items.map((item) => item.code).join(", ")})`}, ${
    filing.dateOnly
      ? `${filing.filedAt.toISOString().slice(0, 10)}, time not stored`
      : newYorkText(filing.filedAt)
  }`;

const linkClass = "underline underline-offset-4";

const Evidence = ({ gapper }: { readonly gapper: Gapper }) => (
  <ul className="space-y-1 text-xs">
    {gapper.filings.map((filing) => (
      <li key={filing.url}>
        <a
          className={linkClass}
          href={filing.url}
          rel="noreferrer"
          target="_blank"
        >
          {filingText(filing)}
        </a>
      </li>
    ))}
    {gapper.headlines.map((headline) => (
      <li key={`${headline.source}:${headline.title}`}>
        {headline.url === null ? (
          headline.title
        ) : (
          <a
            className={linkClass}
            href={headline.url}
            rel="noreferrer"
            target="_blank"
          >
            {headline.title}
          </a>
        )}
        , {newYorkText(headline.publishedAt)}
      </li>
    ))}
    {gapper.sourceErrors.map((error) => (
      <li className="text-muted-foreground" key={error}>
        Not read: {error}
      </li>
    ))}
  </ul>
);

const GapperRow = ({
  gapper,
  rank,
}: Readonly<{ gapper: Gapper; rank: number }>) => (
  <TableRow data-gapper={gapper.symbol}>
    <TableCell className="align-top">{rank}</TableCell>
    <TableCell className="align-top">
      <span className="font-semibold">{gapper.symbol}</span>
      <span className="block text-muted-foreground text-xs">
        {priceText(gapper.lastPrice)} at {newYorkText(gapper.lastAt)}
      </span>
    </TableCell>
    <TableCell className="align-top font-mono tabular-nums">
      {percentText(gapper.gapPct)}
      <span className="block font-sans text-muted-foreground text-xs">
        {gapper.openIndicated ? "Indicated" : "At the open"}
      </span>
    </TableCell>
    <TableCell className="align-top">
      <span className="font-mono font-semibold tabular-nums">
        {gapper.score.toFixed(0)}
      </span>
      <span className="block text-muted-foreground text-xs">
        Gap {gapper.scoreParts.gap}, volume {gapper.scoreParts.rvol}, catalyst{" "}
        {gapper.scoreParts.catalyst}
      </span>
    </TableCell>
    <TableCell className="min-w-56 space-y-2 whitespace-normal align-top">
      <p className="flex flex-wrap items-center gap-2">
        {catalystText(gapper.catalyst)}
        {gapper.catalyst.status === "found" ? (
          <Badge variant="outline">
            {gapper.catalyst.secConfirmed ? "8-K filed" : "Headlines only"}
          </Badge>
        ) : null}
      </p>
      <Evidence gapper={gapper} />
    </TableCell>
    <TableCell className="min-w-32 whitespace-normal align-top text-xs">
      {rvolText(gapper.rvol)}
    </TableCell>
    <TableCell className="min-w-32 whitespace-normal align-top text-xs">
      {fillText(gapper.fill)}
    </TableCell>
  </TableRow>
);

const emptyText = (
  { quoteErrors, scanned, watchlistSize }: IntradayPlannerGappersOutput,
  minGapPct: number
): string => {
  if (watchlistSize === 0)
    return "The watchlist is empty. Add symbols to scan for gaps.";
  return `No gap of ${minGapPct}% or more in ${scanned - quoteErrors.length} quoted symbols.`;
};

const Results = ({
  minGapPct,
  output,
}: Readonly<{ minGapPct: number; output: IntradayPlannerGappersOutput }>) => (
  <div className="space-y-3">
    <p className="text-muted-foreground text-sm">
      {output.day}: {PHASE_LABELS[output.phase].toLowerCase()}, read{" "}
      {newYorkText(output.asOf)}. {output.scanned} of {output.watchlistSize}{" "}
      watchlist symbols scanned.
    </p>
    {output.gappers.length === 0 ? (
      <p className="text-sm">{emptyText(output, minGapPct)}</p>
    ) : (
      <div className="rounded-xl border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Rank</TableHead>
              <TableHead>Symbol</TableHead>
              <TableHead>Gap</TableHead>
              <TableHead>Score</TableHead>
              <TableHead>Catalyst since the prior close</TableHead>
              <TableHead>Relative volume</TableHead>
              <TableHead>Same-day fill history</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {output.gappers.map((gapper, index) => (
              <GapperRow gapper={gapper} key={gapper.symbol} rank={index + 1} />
            ))}
          </TableBody>
        </Table>
      </div>
    )}
    {output.quoteErrors.length === 0 ? null : (
      <p className="text-muted-foreground text-xs">
        No quote:{" "}
        {output.quoteErrors
          .map(({ reason, symbol }) => `${symbol} (${reason})`)
          .join(", ")}
        .
      </p>
    )}
    <p className="text-muted-foreground text-xs">
      Score: up to {GAPPER_SCORE_WEIGHTS.catalyst} points for the catalyst,{" "}
      {GAPPER_SCORE_WEIGHTS.gap} for the gap (full at 10%) and{" "}
      {GAPPER_SCORE_WEIGHTS.rvol} for relative volume (full at 5x). Fixed
      weights that sort what to read first; they are not fitted and do not
      predict direction. Express any view with defined-risk options; no shares,
      no order.
    </p>
  </div>
);

type Query = Readonly<{
  minGapPct: (typeof INTRADAY_PLANNER_MIN_GAPS)[number];
}>;

export const GapperTriage = ({
  gateway,
}: {
  readonly gateway: IntradayPlannerGateway;
}) => {
  // A new object reads again, so Refresh sets an equal copy.
  const [query, setQuery] = useState<Query>({ minGapPct: 2 });
  const state = usePlannerRead(gateway.gappers, query);
  return (
    <section
      aria-labelledby="quant-lab-gapper-triage"
      className="space-y-4"
      id="gapper-triage"
    >
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2
            className="font-semibold text-base text-foreground"
            id="quant-lab-gapper-triage"
          >
            Gapper catalyst triage
          </h2>
          <p className="text-muted-foreground text-xs">
            Watchlist stocks that gapped against the prior close, with the SEC
            8-K filings and headlines since then.
          </p>
        </div>
        <div className="w-40">
          <ChoiceSelect
            format={(gap) => `${gap}% or more`}
            label="Gap"
            onChange={(minGapPct) => setQuery({ minGapPct })}
            options={INTRADAY_PLANNER_MIN_GAPS}
            value={query.minGapPct}
          />
        </div>
        <Button
          className="min-h-11"
          onClick={() => setQuery({ ...query })}
          type="button"
          variant="outline"
        >
          Refresh
        </Button>
      </div>
      <div role="status">
        {state.kind === "loading" ? (
          <p className="text-muted-foreground text-sm">
            Reading quotes, filings and headlines…
          </p>
        ) : null}
        {state.kind === "error" ? (
          <p className="rounded-md border border-destructive-border bg-destructive-subtle px-3 py-2 text-destructive text-sm">
            {state.message}
          </p>
        ) : null}
      </div>
      {state.kind === "ready" ? (
        <Results minGapPct={query.minGapPct} output={state.output} />
      ) : null}
    </section>
  );
};
