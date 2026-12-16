"use client";

import { Button, StatusBadge, TableBody, TableRow } from "@darkfactory/ui";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { timestampToEpochNanoseconds } from "@darkfactory/shared/vertex";
import type { AcceptedReview } from "@darkfactory/api/vertex";
import type { SectorRotationSnapshot } from "@darkfactory/api";
import { SectorRotationChanges } from "../../components/portal/sector-rotation/sector-rotation-changes.tsx";
import { SegmentedPills } from "../../components/portal/wave4-controls.tsx";
import { ResearchTableHeading } from "../../components/research/research-table-heading.tsx";
import type { DecisionInbox, ExperienceScope } from "./ports.ts";
import { serverClock } from "./research-chat-status.ts";
import { continuityStateLabel, freshnessStatusLabel } from "./status-labels.ts";
import {
  EmptyCollection,
  ExperienceFrame,
  ResourcePanel,
  ScopeLabel,
  ScopeChooser,
  useExperienceResource,
  useExperienceServices,
} from "./shared.tsx";
import {
  ExperienceTable,
  ExperienceTableCaption,
  ExperienceTableCell,
  ExperienceTableHead,
  ExperienceTableHeader,
  experienceTableScroll,
} from "./experience-table.tsx";

type InboxKind = "approval" | "blocked" | "strategy" | "continuity";
type InboxItem = Readonly<{
  key: string;
  kind: InboxKind;
  title: string;
  detail: string;
  identity: string;
  digest: string | null;
  href:
    | "/agents#approval-requests"
    | "/agents#blocked-runs"
    | "/strategies#review-queue"
    | "/portfolio#continuity";
  action: string;
}>;
const kindLabels: Record<InboxKind, string> = {
  approval: "Agent approval requests",
  blocked: "Blocked or failed jobs",
  strategy: "Pending exact-version reviews",
  continuity: "Continuity issues",
};
const kindTones: Record<
  InboxKind,
  "warning" | "destructive" | "info" | "neutral"
> = {
  approval: "warning",
  blocked: "destructive",
  strategy: "info",
  continuity: "warning",
};
const PAGE_SIZE = 20;
const MISSING_DIGEST = "Unknown — not supplied";

const currentReview = (review: AcceptedReview, now: bigint): boolean => {
  try {
    return (
      timestampToEpochNanoseconds(review.reviewedAt) <= now &&
      now < timestampToEpochNanoseconds(review.expiresAt)
    );
  } catch {
    return false;
  }
};

type ContinuityWithheld = Extract<
  DecisionInbox["continuity"],
  { status: "unavailable" }
>;
// Title and cause of a continuity read that returned no record. Each text claims only what the
// read proves; the protocol word itself is never printed.
const continuityWithheld = (
  read: ContinuityWithheld
): Readonly<{ title: string; cause: string }> => {
  // No head row for the stream id. A mistyped id gives the same answer as a stream that the
  // source has not opened, so the text names both.
  if (read.state === "not-yet-received")
    return {
      title: "No head recorded for this continuity stream",
      cause:
        "No head recorded for this stream: the source has not opened it, or this stream id is not the one the source uses. Check the stream id, then refresh reads",
    };
  switch (read.reason) {
    case "not-found":
      return {
        title: "No continuity record found",
        cause:
          "The server found no continuity record for this stream. Check the stream id, then refresh reads",
      };
    case "capability-disabled":
      return {
        title: "Continuity reads turned off",
        cause:
          "The server reported that continuity reads are turned off for this account and environment. Ask the operator to turn them on",
      };
    case "source-unavailable":
      return {
        title: "Continuity source not readable",
        cause:
          "The server reported that the continuity source could not be read and gave no further cause. Refresh reads",
      };
  }
};
const actionableInbox = (
  inbox: DecisionInbox,
  scope: ExperienceScope,
  now: bigint
): readonly InboxItem[] => {
  const items: InboxItem[] = [];
  const scopedReviews = inbox.reviews.filter(
    (review) =>
      review.accountAlias === scope.accountAlias &&
      review.environment === scope.environment &&
      review.purpose === "research"
  );
  const superseded = new Set(
    scopedReviews
      .map((review) => review.supersedesReviewId)
      .filter((id) => id !== null)
  );
  for (const artifact of inbox.agents) {
    const run = artifact.value;
    if (run.approvalRequests.length > 0) {
      items.push({
        key: `approval:${artifact.artifactId}`,
        kind: "approval",
        title: `${run.agentRole}: approval requested`,
        detail: run.approvalRequests
          .map((request) => `${request.kind} · ${request.requestId}`)
          .join("; "),
        identity: artifact.artifactId,
        digest: artifact.sha256,
        href: "/agents#approval-requests",
        action: "Inspect approval requests",
      });
    }
    if (run.status === "blocked" || run.status === "failed") {
      items.push({
        key: `blocked:${artifact.artifactId}`,
        kind: "blocked",
        title: `${run.agentRole}: ${run.status}`,
        detail:
          run.errors.length === 0
            ? "The source supplied no error code. Inspect this exact run before proposing further work."
            : run.errors
                .map(
                  (error) =>
                    `${error.code}${error.retryable ? " · source marks retryable" : " · not marked retryable"}`
                )
                .join("; "),
        identity: artifact.artifactId,
        digest: artifact.sha256,
        href: "/agents#blocked-runs",
        action: "Inspect blocked or failed run",
      });
    }
  }
  for (const artifact of inbox.strategies) {
    const reviewed = scopedReviews.some(
      (review) =>
        review.artifactId === artifact.artifactId &&
        review.artifactSha256 === artifact.sha256 &&
        review.strategyVersion === artifact.artifactId &&
        !superseded.has(review.reviewId) &&
        currentReview(review, now)
    );
    if (!reviewed) {
      items.push({
        key: `strategy:${artifact.artifactId}`,
        kind: "strategy",
        title: `${artifact.value.strategyId}: exact-version review needed`,
        detail: `${artifact.value.sleeve} · display version ${artifact.value.version}. No current, unsuperseded research decision matching this immutable artifact and hash was supplied. A different version or expired review does not resolve this item.`,
        identity: artifact.artifactId,
        digest: artifact.sha256,
        href: "/strategies#review-queue",
        action: "Open strategy review queue",
      });
    }
  }
  const read = inbox.continuity;
  if (read.status === "unavailable") {
    const withheld = continuityWithheld(read);
    items.push({
      key: "continuity:unavailable",
      kind: "continuity",
      title: withheld.title,
      detail: `${withheld.cause}${read.checkedAt === undefined ? "" : ` (server checked ${serverClock(read.checkedAt)})`}. No continuous stream or complete portfolio is inferred.`,
      identity: "No continuity record supplied",
      digest: null,
      href: "/portfolio#continuity",
      action: "Inspect portfolio continuity",
    });
  } else if (
    read.continuity.accountAlias !== scope.accountAlias ||
    read.continuity.environment !== scope.environment
  ) {
    items.push({
      key: "continuity:mismatch",
      kind: "continuity",
      title: "Continuity scope mismatch",
      detail:
        "The source returned continuity for a different scope. Private details are withheld; completeness cannot be established.",
      identity: "Mismatched record withheld",
      digest: null,
      href: "/portfolio#continuity",
      action: "Read the intended portfolio scope",
    });
  } else if (
    read.continuity.state !== "continuous" ||
    read.continuity.freshness.status !== "fresh"
  ) {
    const continuity = read.continuity;
    items.push({
      key: "continuity:attention",
      kind: "continuity",
      title: `Continuity: ${continuityStateLabel(continuity.state)}`,
      detail: `Freshness ${freshnessStatusLabel(continuity.freshness.status)} · evaluated ${continuity.evaluatedAt} · high-water ${continuity.highWaterSequence} · owner epoch ${continuity.ownerEpoch}. New risk remains inhibited. This page cannot reconcile or repair the native-owner stream.`,
      identity: continuity.streamId,
      digest: continuity.highWaterEventHash,
      href: "/portfolio#continuity",
      action: "Inspect portfolio continuity",
    });
  }
  return items;
};

export const TodayDecisionInbox = ({
  inbox,
  scope,
}: {
  readonly inbox: DecisionInbox;
  readonly scope: ExperienceScope;
}) => {
  const [kind, setKind] = useState<"all" | InboxKind>("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // Review currency is evaluated at this read, never represented as a grant of authority.
  const items = useMemo(
    () => actionableInbox(inbox, scope, BigInt(Date.now()) * 1_000_000n),
    [inbox, scope]
  );
  const counts = useMemo(() => {
    const totals: Record<InboxKind, number> = {
      approval: 0,
      blocked: 0,
      continuity: 0,
      strategy: 0,
    };
    for (const item of items) totals[item.kind] += 1;
    return totals;
  }, [items]);
  const matches = useMemo(() => {
    const text = query.trim().toLowerCase();
    return items.filter(
      (item) =>
        (kind === "all" || item.kind === kind) &&
        (text.length === 0 ||
          `${item.title} ${item.detail} ${item.identity}`
            .toLowerCase()
            .includes(text))
    );
  }, [items, kind, query]);
  const pageCount = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = matches.slice(
    currentPage * PAGE_SIZE,
    (currentPage + 1) * PAGE_SIZE
  );
  const selected =
    visible.find((item) => item.key === selectedKey) ?? visible[0];

  return (
    <section
      className="rounded-xl border border-border bg-card px-5 pt-4 pb-5 text-card-foreground [&>:first-child]:mt-0 [:not(.grid,.flex)>&+&]:mt-6"
      aria-labelledby="decision-inbox-title"
    >
      <ResearchTableHeading id="decision-inbox-title" title="Decision inbox">
        <p>
          Supplied approval requests, blocked or failed jobs, pending
          exact-version research reviews and continuity issues. Running or
          completed status alone does not require a decision.
        </p>
        <p>Links do not include the account scope or private artifact IDs.</p>
      </ResearchTableHeading>
      <div className="my-4 flex flex-wrap items-center justify-between gap-3">
        <SegmentedPills
          ariaLabel="Item type"
          onChange={(next) => {
            setKind(next);
            setPage(0);
          }}
          options={[
            { count: items.length, label: "All", value: "all" },
            { count: counts.approval, label: "Approvals", value: "approval" },
            {
              count: counts.strategy,
              label: "Strategy verdicts",
              value: "strategy",
            },
            { count: counts.blocked, label: "Blocked", value: "blocked" },
            {
              count: counts.continuity,
              label: "Continuity",
              value: "continuity",
            },
          ]}
          value={kind}
        />
        <div className="flex flex-wrap items-center gap-2">
          <input
            aria-label="Search decision inbox"
            autoComplete="off"
            className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-foreground text-sm shadow-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-64"
            maxLength={160}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
            placeholder="Filter decisions..."
            type="search"
            value={query}
          />
          {query.length > 0 || kind !== "all" ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setQuery("");
                setKind("all");
                setPage(0);
              }}
            >
              Clear filters
            </Button>
          ) : null}
        </div>
      </div>
      {items.length === 0 ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <EmptyCollection title="No pending items supplied">
            This read contains no pending item in the supported categories. It
            does not confirm portfolio status, current broker connectivity or
            permission to trade.
          </EmptyCollection>
          <aside
            aria-label="Evidence preview"
            className="rounded-lg border border-border bg-muted/20 p-4 text-sm"
          >
            <h3 className="font-semibold text-foreground text-sm">
              Evidence inspector
            </h3>
            <p className="mt-2 text-muted-foreground">
              Select a decision item once supplied to inspect its condition,
              immutable source identity, and digest. Research context only;
              nothing here authorizes a trade.
            </p>
          </aside>
        </div>
      ) : selected === undefined ? (
        <EmptyCollection title="No matching decisions">
          Change the item type or clear the search. Other supplied items may
          still require a decision.
        </EmptyCollection>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <div
              className={experienceTableScroll}
              role="region"
              aria-label="Decision inbox; scroll horizontally for all fields"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: axe scrollable-region-focusable: keyboard users must be able to focus and scroll this overflow region.
              tabIndex={0}
            >
              <ExperienceTable aria-labelledby="decision-inbox-title">
                <ExperienceTableCaption>
                  Pending decisions — supplied records only
                </ExperienceTableCaption>
                <ExperienceTableHeader>
                  <TableRow>
                    <ExperienceTableHead scope="col">
                      Item type
                    </ExperienceTableHead>
                    <ExperienceTableHead scope="col">
                      Decision
                    </ExperienceTableHead>
                    <ExperienceTableHead scope="col">
                      Condition
                    </ExperienceTableHead>
                    <ExperienceTableHead scope="col">
                      Source identity
                    </ExperienceTableHead>
                    <ExperienceTableHead scope="col">
                      Source hash
                    </ExperienceTableHead>
                    <ExperienceTableHead scope="col">
                      Next action
                    </ExperienceTableHead>
                  </TableRow>
                </ExperienceTableHeader>
                <TableBody>
                  {visible.map((item) => {
                    const isSelected = selected?.key === item.key;
                    return (
                      <TableRow
                        className={isSelected ? "bg-primary/10" : undefined}
                        data-inbox-item={item.key}
                        key={item.key}
                      >
                        <ExperienceTableCell>
                          <StatusBadge status={kindTones[item.kind]}>
                            {kindLabels[item.kind]}
                          </StatusBadge>
                        </ExperienceTableCell>
                        <ExperienceTableHead scope="row">
                          <button
                            aria-pressed={isSelected}
                            className="inline-flex min-h-11 cursor-pointer items-center text-left font-medium text-foreground underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={() => setSelectedKey(item.key)}
                            type="button"
                          >
                            {item.title}
                          </button>
                        </ExperienceTableHead>
                        <ExperienceTableCell>{item.detail}</ExperienceTableCell>
                        <ExperienceTableCell>
                          {item.kind === "strategy" ? (
                            <span className="text-muted-foreground text-sm leading-relaxed">
                              Immutable strategy version
                              <br />
                            </span>
                          ) : null}
                          {item.identity}
                        </ExperienceTableCell>
                        <ExperienceTableCell>
                          {item.digest ?? MISSING_DIGEST}
                        </ExperienceTableCell>
                        <ExperienceTableCell>
                          <a className="vx-text-link" href={item.href}>
                            {item.action}
                          </a>
                        </ExperienceTableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </ExperienceTable>
            </div>

            <aside
              aria-label="Evidence preview"
              className="flex flex-col justify-between gap-4 rounded-lg border border-border bg-muted/20 p-4 text-sm"
              data-inbox-inspector=""
            >
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2 border-border border-b pb-3">
                  <div className="min-w-0 space-y-1">
                    <StatusBadge status={kindTones[selected.kind]}>
                      {kindLabels[selected.kind]}
                    </StatusBadge>
                    <h3 className="font-semibold text-base text-foreground">
                      {selected.title}
                    </h3>
                  </div>
                  <Button asChild size="sm" variant="outline">
                    <Link href={selected.href} prefetch={false}>
                      {selected.action}
                    </Link>
                  </Button>
                </div>
                <div className="space-y-2 rounded-md border border-border bg-card p-3">
                  <p className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                    Condition &amp; evidence
                  </p>
                  <p className="text-foreground text-sm leading-relaxed">
                    {selected.detail}
                  </p>
                </div>
                <dl className="grid gap-3 rounded-md border border-border bg-card p-3 text-xs">
                  <div>
                    <dt className="text-muted-foreground">Source identity</dt>
                    <dd className="mt-0.5 break-all font-mono text-foreground">
                      {selected.identity}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Source hash</dt>
                    <dd className="mt-0.5 break-all font-mono text-foreground">
                      {selected.digest ?? MISSING_DIGEST}
                    </dd>
                  </div>
                </dl>
              </div>
              <p className="text-muted-foreground text-xs">
                Research context only; nothing here authorizes a trade.
              </p>
            </aside>
          </div>
          <nav
            className="text-(length:--text-sm) my-4 flex flex-wrap items-center gap-4 border-border border-t pt-4 @min-[42rem]:[&>p]:mr-auto [&>p]:flex-[1_1_100%] @min-[42rem]:[&>p]:basis-auto"
            aria-label="Decision inbox pages"
          >
            <Button
              type="button"
              variant="outline"
              disabled={currentPage === 0}
              onClick={() => setPage(currentPage - 1)}
            >
              Previous
            </Button>
            <p role="status">
              Page {currentPage + 1} of {pageCount}
              {" · "}
              {matches.length} matching items
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={currentPage + 1 >= pageCount}
              onClick={() => setPage(currentPage + 1)}
            >
              Next
            </Button>
          </nav>
        </div>
      )}
    </section>
  );
};

const ScopedToday = ({ scope }: { readonly scope: ExperienceScope }) => {
  const services = useExperienceServices();
  const { resource, state } = useExperienceResource(services.reads.inbox);
  useEffect(() => {
    void resource.load(scope);
    return () => resource.clear();
  }, [resource, scope]);
  return (
    <div className="grid gap-8">
      <div className="my-4 flex flex-wrap items-center gap-4 [&>label]:flex-[1_1_16rem]">
        <ScopeLabel scope={scope} />
        <Button
          variant="outline"
          type="button"
          disabled={state.type === "loading"}
          onClick={() => void resource.load(scope)}
        >
          Refresh decision inbox
        </Button>
      </div>
      <ResourcePanel
        state={state}
        title="Decision inbox"
        retry={() => void resource.load(scope)}
      >
        {(inbox) => <TodayDecisionInbox inbox={inbox} scope={scope} />}
      </ResourcePanel>
    </div>
  );
};

export interface TodayWorkspaceProps {
  // Sector rotation card loader; defaults to the browser API client.
  readonly sectorRotation?: (() => Promise<SectorRotationSnapshot>) | undefined;
}

export const TodayWorkspace = ({
  sectorRotation,
}: TodayWorkspaceProps = {}) => {
  const [scope, setScope] = useState<ExperienceScope | null>(null);
  return (
    <ExperienceFrame title="Decision inbox">
      <SectorRotationChanges load={sectorRotation} />
      <ScopeChooser
        onSelect={setScope}
        onRetire={() => setScope(null)}
        label="Decision inbox account scope"
      />
      {scope === null ? null : (
        <ScopedToday key={JSON.stringify(scope)} scope={scope} />
      )}
    </ExperienceFrame>
  );
};
