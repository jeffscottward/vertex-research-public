"use client";

import {
  PICK_LIST_SCREEN_MAX_MEMBERS,
  type PickListOutput,
  type PickListProposalOutput,
  type PickListProposalRowOutput,
  type PickListProposalTier,
} from "@darkfactory/api";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  StatusBadge,
  type StatusBadgeProps,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import { RefreshCw, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import {
  RiskCapBar,
  SegmentedPills,
  TerminalSplitPane,
} from "../terminal-controls.tsx";
import {
  describePickListFailure,
  type PickListGateway,
} from "./pick-lists-client.ts";

// Buy proposal from the bucketed pick lists (pickLists.proposal). Read-only: this panel has no
// order control and sends nothing but the proposal request. The optional NLV field stays in this
// browser tab; it only turns % NLV into dollars and a spread count.

const TIER_LABELS: Readonly<Record<PickListProposalTier, string>> = {
  full: "Full size",
  half: "Half size",
  none: "No entry",
};

const TIER_TONE: Readonly<
  Record<PickListProposalTier, StatusBadgeProps["status"]>
> = {
  full: "success",
  half: "warning",
  none: "neutral",
};

const usd = new Intl.NumberFormat("en-US", {
  currency: "USD",
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
  style: "currency",
});

const percent = (value: number): string => `${value.toFixed(2)}%`;

/** A positive NLV typed in the field (commas allowed), else null. */
export const parseNlv = (text: string): number | null => {
  const trimmed = text.replaceAll(",", "").trim();
  const value = Number(trimmed);
  return trimmed !== "" && Number.isFinite(value) && value > 0 ? value : null;
};

// A row has no spread structure exactly when no entry is proposed; the Why column gives the cause.
const noStructureLabel = (row: PickListProposalRowOutput): string =>
  row.tier === "none" ? "No entry" : "No spread estimate from the server";

/** Whole spreads that fit the row's max-loss budget at this NLV; null without NLV or structure. */
export const spreadsFor = (
  row: PickListProposalRowOutput,
  nlv: number | null
): number | null => {
  const structure = row.structure;
  if (nlv === null || structure === null || structure.maxLossPerSpread <= 0)
    return null;
  return Math.floor(
    ((row.maxLossPctNlv / 100) * nlv) / structure.maxLossPerSpread
  );
};

/** The Spreads cell: the count, or the one reason no count exists. */
export const spreadsText = (
  row: PickListProposalRowOutput,
  nlv: number | null
): string => {
  if (row.structure === null) return noStructureLabel(row);
  if (nlv === null) return "Enter NLV to size";
  const spreads = spreadsFor(row, nlv);
  if (spreads === null) return "Max loss estimate is 0";
  return spreads === 0 ? "0 (one spread is over the cap)" : String(spreads);
};

/** Changes whenever a bucket is added, renamed or gets a new snapshot. */
export const bucketKey = (lists: readonly PickListOutput[]): string =>
  lists
    .flatMap((list) =>
      list.bucketSymbol === null
        ? []
        : [`${list.bucketSymbol}:${list.latest.id}`]
    )
    .sort()
    .join("|");

const StructureCells = ({
  row,
}: Readonly<{ row: PickListProposalRowOutput }>) => {
  const structure = row.structure;
  // One cell across Structure, Est. debit and Max loss: the three share one cause.
  if (structure === null)
    return (
      <TableCell className="text-muted-foreground" colSpan={3}>
        {`No structure: ${noStructureLabel(row).toLowerCase()}. See the Why column.`}
      </TableCell>
    );
  return (
    <>
      <TableCell className="min-w-44">
        <span className="block font-medium">Call debit spread</span>
        <span className="block">{`${structure.expiry} (${structure.dte} DTE)`}</span>
        <span className="block font-mono">{`Buy ${structure.longStrike}C / sell ${structure.shortStrike}C`}</span>
        <span className="block text-muted-foreground text-xs">{`Delta ${structure.longDelta.toFixed(2)} / ${structure.shortDelta.toFixed(2)}`}</span>
      </TableCell>
      <TableCell className="text-right">
        {usd.format(structure.estDebit)}
      </TableCell>
      <TableCell className="text-right">
        <span className="block">{usd.format(structure.maxLossPerSpread)}</span>
        <span className="block text-muted-foreground text-xs">
          {`max profit ${usd.format(structure.maxProfitPerSpread)}`}
        </span>
      </TableCell>
    </>
  );
};

const ProposalRow = ({
  nlv,
  onSelect,
  row,
  selected,
}: Readonly<{
  nlv: number | null;
  onSelect: (symbol: string) => void;
  row: PickListProposalRowOutput;
  selected: boolean;
}>) => {
  return (
    <TableRow
      className={
        selected ? "bg-[var(--vx-viz-gold-accent)]/10" : "hover:bg-muted/40"
      }
      data-selected={String(selected)}
      data-tier={row.tier}
    >
      <TableHead
        className="h-auto whitespace-normal font-medium font-mono"
        scope="row"
      >
        {row.symbol}
      </TableHead>
      <TableCell className="font-mono text-xs">
        {row.buckets.join(", ")}
      </TableCell>
      <TableCell className="text-right font-mono tabular-nums">
        {row.last === null ? "No daily close" : row.last.toFixed(2)}
      </TableCell>
      <TableCell>
        <StatusBadge status={TIER_TONE[row.tier]}>
          {TIER_LABELS[row.tier]}
        </StatusBadge>
      </TableCell>
      <StructureCells row={row} />
      <TableCell className="text-right font-mono tabular-nums">
        {row.tier === "none" ? "No entry" : percent(row.maxLossPctNlv)}
      </TableCell>
      <TableCell className="text-right font-mono tabular-nums">
        {spreadsText(row, nlv)}
      </TableCell>
      <TableCell>
        <Button
          aria-label={`Inspect ${row.symbol} gate`}
          aria-pressed={selected}
          onClick={() => onSelect(row.symbol)}
          size="sm"
          type="button"
          variant={selected ? "secondary" : "outline"}
        >
          {row.tier === "none" ? "Gate Fail" : "All Pass"}
        </Button>
      </TableCell>
    </TableRow>
  );
};

export const PickListProposalPanel = ({
  gateway,
  lists,
}: Readonly<{
  gateway: PickListGateway;
  lists: readonly PickListOutput[];
}>) => {
  const fieldId = useId();
  const key = bucketKey(lists);
  // The last good proposal stays on screen while a refresh runs or after it fails.
  const [data, setData] = useState<PickListProposalOutput | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [nlvText, setNlvText] = useState("");
  const [bucketFilter, setBucketFilter] = useState("all");
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    request.current += 1;
    const current = request.current;
    setLoading(true);
    try {
      const next = await gateway.proposal();
      if (current !== request.current) return;
      setData(next);
      setFailure(null);
    } catch (error) {
      if (current === request.current)
        setFailure(describePickListFailure(error));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [gateway]);

  // Always ask the server: it decides whose buckets count (the read-only agent viewer has no
  // lists of its own and reads the operator buckets). The key only triggers a reload.
  useEffect(() => {
    void load();
  }, [key, load]);

  const nlv = parseNlv(nlvText);
  const proposed = data?.rows.filter((row) => row.tier !== "none") ?? [];
  const filteredRows =
    data?.rows.filter((row) =>
      bucketFilter === "all"
        ? true
        : bucketFilter === "proposed"
          ? row.tier !== "none"
          : row.buckets.includes(bucketFilter)
    ) ?? [];
  const activeRow =
    filteredRows.find((row) => row.symbol === selectedSymbol) ??
    filteredRows[0];

  return (
    <Card aria-label="Buy proposal" role="region">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle headingLevel={2}>Buy proposal</CardTitle>
            <CardDescription>
              Defined-risk option structures for the members of every bucket.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label
              className="flex items-center gap-2 text-xs"
              htmlFor={fieldId}
            >
              <span className="text-muted-foreground">
                NLV for sizing (USD, optional; stays in this tab)
              </span>
              <Input
                className="h-11 w-36 font-mono"
                id={fieldId}
                inputMode="decimal"
                onChange={(event) => setNlvText(event.target.value)}
                placeholder="100000"
                value={nlvText}
              />
            </label>
            <Button
              loading={loading}
              loadingLabel="Building proposal"
              onClick={() => void load()}
              type="button"
              variant="secondary"
            >
              <RefreshCw aria-hidden="true" className="size-4" />
              Refresh proposal
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center gap-2.5 rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-warning-foreground text-xs">
          <ShieldAlert aria-hidden="true" className="size-4 shrink-0" />
          <p>
            <strong>Proposal only — no orders.</strong> Nothing on this page
            places, stages or changes an order. Trading stays an owner decision.
          </p>
        </div>
        {failure === null ? null : (
          <p className="text-destructive text-sm" role="alert">
            {failure}
          </p>
        )}
        {data === null ? null : data.buckets.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No buckets yet. Make a bucket from a list below to get a buy
            proposal.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedPills
                ariaLabel="Filter proposal buckets"
                onChange={setBucketFilter}
                options={[
                  { count: data.rows.length, label: "All", value: "all" },
                  {
                    count: proposed.length,
                    label: "Proposed",
                    value: "proposed",
                  },
                  ...data.buckets.map((bucket) => ({
                    label: bucket.symbol,
                    value: bucket.symbol,
                  })),
                ]}
                value={bucketFilter}
              />
              <p className="text-xs">
                <span role="status">
                  {`${data.rows.length} names · ${proposed.length} proposed · total max loss ${percent(data.totalMaxLossPct)} NLV · computed ${data.computedAt}`}
                </span>
                {nlv === null ? null : (
                  <span data-nlv-total="">
                    {` · at this NLV: ${usd.format((data.totalMaxLossPct / 100) * nlv)}`}
                  </span>
                )}
              </p>
            </div>
            <details className="rounded-md border border-border bg-muted/30 px-3 text-muted-foreground text-xs">
              <summary className="flex min-h-11 cursor-pointer items-center font-medium">
                {`Sizing rules: Options only · ≤ ${data.rules.maxLossGatePct}% NLV max loss · ${data.rules.dteMin}–${data.rules.dteMax} DTE`}
              </summary>
              <p className="mt-1.5 border-border border-t pt-1.5">
                {`Rules: options only, defined risk. Max loss per new position ≤ ${data.rules.maxLossGatePct}% NLV; premium per name ≤ ${data.rules.namePremiumCapPct}% NLV (< 365 DTE). Full size ${data.rules.fullMaxLossPct}% NLV, half size ${data.rules.halfMaxLossPct}% NLV. Call debit spread ${data.rules.dteMin}-${data.rules.dteMax} DTE, long ~${data.rules.longDelta} delta, short ~${data.rules.shortDelta} delta. Estimates: Black-Scholes on 1-year realized volatility, r = ${data.rules.riskFreeRate * 100}%. Strikes and expiry are picked from the live chain at entry.`}
              </p>
            </details>
            {activeRow === undefined ? (
              <p className="rounded-lg border border-border p-4 text-muted-foreground text-sm">
                No names match this bucket filter.
              </p>
            ) : (
              <TerminalSplitPane
                detail={
                  <div
                    className="space-y-3"
                    data-slot="pick-list-gate-inspector"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-semibold text-sm">
                        Gate Inspector · {activeRow.symbol}
                      </h3>
                      <StatusBadge status={TIER_TONE[activeRow.tier]}>
                        {TIER_LABELS[activeRow.tier]}
                      </StatusBadge>
                    </div>
                    <RiskCapBar
                      currentPct={
                        activeRow.tier === "none" ? 0 : activeRow.maxLossPctNlv
                      }
                      label="Position Max Loss Cap"
                      limitPct={data.rules.maxLossGatePct}
                    />
                    <div className="rounded-lg border border-border bg-card p-3">
                      <p className="font-medium text-muted-foreground text-xs">
                        Gate Reasoning (Unclipped)
                      </p>
                      <p className="mt-1 text-sm leading-relaxed">
                        {activeRow.notes}
                      </p>
                    </div>
                  </div>
                }
                main={
                  <Table>
                    <TableCaption className="sr-only">
                      Buy proposal by bucket member (proposal only, no orders)
                    </TableCaption>
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col">Symbol</TableHead>
                        <TableHead scope="col">Bucket</TableHead>
                        <TableHead className="text-right" scope="col">
                          Last
                        </TableHead>
                        <TableHead scope="col">Size</TableHead>
                        <TableHead scope="col">Structure</TableHead>
                        <TableHead className="text-right" scope="col">
                          Est. debit
                        </TableHead>
                        <TableHead className="text-right" scope="col">
                          Max loss / spread
                        </TableHead>
                        <TableHead className="text-right" scope="col">
                          Max loss % NLV
                        </TableHead>
                        <TableHead className="text-right" scope="col">
                          Spreads at NLV
                        </TableHead>
                        <TableHead scope="col">Gate</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredRows.map((row) => (
                        <ProposalRow
                          key={row.symbol}
                          nlv={nlv}
                          onSelect={setSelectedSymbol}
                          row={row}
                          selected={activeRow.symbol === row.symbol}
                        />
                      ))}
                    </TableBody>
                  </Table>
                }
              />
            )}
            {data.notProposed.length === 0 ? null : (
              <p className="text-muted-foreground text-sm">
                {`Not proposed (first ${PICK_LIST_SCREEN_MAX_MEMBERS} names per run): ${data.notProposed.join(", ")}.`}
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
};
