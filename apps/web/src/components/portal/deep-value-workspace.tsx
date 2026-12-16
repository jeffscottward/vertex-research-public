"use client";

import type {
  DeepValueCriterion,
  DeepValueOutput,
  DeepValueRow,
  DeepValueScoreOutput,
} from "@darkfactory/api";
import {
  Button,
  Input,
  PageHeader,
  Panel,
  StatusBadge,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScroll,
} from "@darkfactory/ui";
import { ExternalLink, RefreshCw, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { TickerLink } from "../ticker-link.tsx";

import { writeQuery } from "./backtest-lab-query.ts";
import {
  clampMinTotal,
  DEEP_VALUE_ROLE_FILTERS,
  DEFAULT_SETTINGS,
  type DeepValueFilter,
  type DeepValueSettings,
  MAX_FILTER_TEXT,
  MAX_TOTAL,
  normalizeSymbol,
} from "./deep-value-params.ts";
import { utcTime } from "./owner-market-notes-model.ts";
import {
  createBrowserResearchLensesGateway,
  describeResearchLensFailure,
  isRetryableResearchLensFailure,
  type ResearchLensesGateway,
} from "./research-lenses-client.ts";
import {
  SegmentedPills,
  TerminalPagination,
  TerminalSplitPane,
  TerminalSwitch,
} from "./terminal-controls.tsx";

// Deep value screen (port of the vertex-research ?view=deep-value lens): TRUE SLAP scorecard from IG reel
// Dew5OAejyOH (@willbchou). 8 criteria, 0-2 points each, with written evidence. Every proxy and cutoff is
// ours, not the reel's; the creator's claims are unverified. Research only; no orders.

// Shown until the stored ranking loads (and for an on-demand score without it).
const FALLBACK_CRITERIA: readonly DeepValueCriterion[] = [
  { id: "timeHorizon", label: "Time horizon", lens: "TRUE", proxy: "" },
  { id: "risk", label: "Risk", lens: "TRUE", proxy: "" },
  { id: "upside", label: "Upside", lens: "TRUE", proxy: "" },
  { id: "entry", label: "Entry", lens: "TRUE", proxy: "" },
  { id: "substance", label: "Substance", lens: "SLAP", proxy: "" },
  { id: "longevity", label: "Longevity", lens: "SLAP", proxy: "" },
  { id: "alignment", label: "Alignment", lens: "SLAP", proxy: "" },
  { id: "price", label: "Price", lens: "SLAP", proxy: "" },
];

const UNIVERSE_ROLE = "low-price universe";
// Flags that hide a row when "Hide penny / illiquid / dilution" is on.
const HIDDEN_FLAGS: Readonly<Record<string, true>> = {
  dilution: true,
  illiquid: true,
  penny: true,
};
const PAGE_SIZE = 25;
// Longest ticker the shared pattern accepts: five letters, a dot or dash and a class letter.
const MAX_TICKER_LENGTH = 7;
const SCORE_PRESETS = [
  { label: "All", value: "0" },
  { label: "Score ≥ 12", value: "12" },
  { label: "Score ≥ 14", value: "14" },
] as const;

/** Filter rows by role, text, flags and minimum total. "ours" = every role except the optional universe. */
export const filterDeepValueRows = (
  rows: readonly DeepValueRow[],
  { role, text, hideFlagged, minTotal }: DeepValueFilter
): DeepValueRow[] => {
  const needle = text.trim().toLowerCase();
  return rows.filter((row) => {
    const roleMatch =
      role === "all" ||
      (role === "ours"
        ? row.roles.some((entry) => entry !== UNIVERSE_ROLE)
        : row.roles.includes(role));
    const haystack =
      `${row.symbol} ${row.name ?? ""} ${row.industry ?? ""}`.toLowerCase();
    const flagged = row.flags.some((flag) => HIDDEN_FLAGS[flag.id] === true);
    return (
      roleMatch &&
      (needle === "" || haystack.includes(needle)) &&
      !(hideFlagged && flagged) &&
      row.total >= minTotal
    );
  });
};

/** A score request with no answer after this long shows the error state with Retry. */
export const DEEP_VALUE_SCORE_TIMEOUT_MS = 30_000;

export const formatMoney = (value: number | null): string => {
  if (value === null) return "no market cap from source";
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(0)}M`;
  return `$${Math.round(value / 1e3)}k`;
};

const noPriceReason = (asOf: string | null): string =>
  asOf === null
    ? "Price not received from the data source."
    : `No price in the data dated ${asOf}.`;

const SCORE_TONES: Readonly<Record<string, string>> = {
  "0": "bg-red-500/15",
  "1": "bg-amber-500/15",
  "2": "bg-green-600/20",
};

const scoreTone = (score: number | null | undefined): string =>
  SCORE_TONES[String(score)] ?? "text-muted-foreground";

const Scorecard = ({
  row,
  criteria,
}: {
  readonly row: DeepValueRow | DeepValueScoreOutput;
  readonly criteria: readonly DeepValueCriterion[];
}) => (
  <section
    aria-label={`${row.symbol} scorecard`}
    className="space-y-2 rounded-md border border-border p-3"
  >
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="font-medium">
        {row.rank === undefined ? "" : `#${row.rank} `}
        <TickerLink symbol={row.symbol} />{" "}
        <span className="text-muted-foreground text-sm">{row.name ?? ""}</span>
      </h3>
      <span className="font-semibold">
        {row.total}/16{" "}
        <span className="font-normal text-muted-foreground text-xs">
          ({row.coverage}/8 criteria with data)
        </span>
      </span>
    </div>
    <p className="text-muted-foreground text-xs">
      {row.price === null ? "no price" : `$${row.price.toFixed(2)}`} ·{" "}
      {row.marketCap === null ? "" : "cap "}
      {formatMoney(row.marketCap)} ·{" "}
      {row.industry ?? "industry not reported by the data source"} ·{" "}
      {row.roles.join(", ") || "requested"} ·{" "}
      {row.asOf === null
        ? "price date not reported"
        : `prices as of ${row.asOf}`}
    </p>
    {row.flags.length === 0 ? null : (
      <ul aria-label="Risk flags" className="space-y-0.5 text-sm">
        {row.flags.map((flag) => (
          <li key={flag.id}>⚠️ {flag.label}</li>
        ))}
      </ul>
    )}
    <table className="w-full text-sm">
      <caption className="sr-only">{row.symbol} criteria</caption>
      <thead>
        <tr className="border-border border-b text-left text-muted-foreground text-xs">
          <th scope="col">Lens</th>
          <th scope="col">Criterion</th>
          <th scope="col">Score</th>
          <th scope="col">Evidence</th>
        </tr>
      </thead>
      <tbody>
        {criteria.map((criterion) => {
          const result = row.criteria[criterion.id];
          return (
            <tr className="border-border border-b align-top" key={criterion.id}>
              <td className="pr-2 text-xs">{criterion.lens}</td>
              <th
                className="pr-2 text-left font-normal"
                scope="row"
                title={criterion.proxy}
              >
                {criterion.label}
              </th>
              <td
                className={`px-2 text-center font-mono ${scoreTone(result?.score)}`}
              >
                {result?.score ?? "no data"}
              </td>
              <td className="pl-2">
                {result?.evidence ?? "No data for this criterion."}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
    {row.errors === undefined || row.errors.length === 0 ? null : (
      <p className="text-muted-foreground text-xs">
        Source gaps: {row.errors.join("; ")}
      </p>
    )}
    <p className="flex gap-3 text-xs">
      <a
        className="underline-offset-2 hover:underline"
        href={`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(row.symbol)}&type=10-K`}
        rel="noreferrer noopener"
        target="_blank"
      >
        SEC filings ↗
      </a>
      <a
        className="underline-offset-2 hover:underline"
        href={`https://finviz.com/quote.ashx?t=${encodeURIComponent(row.symbol)}`}
        rel="noreferrer noopener"
        target="_blank"
      >
        Finviz ↗
      </a>
    </p>
  </section>
);

type RankingState =
  | Readonly<{ type: "loading" }>
  // at: failure time (ISO). lastScored: date of the scorecard this page showed before, if any.
  | Readonly<{
      type: "error";
      message: string;
      at: string;
      lastScored: string | null;
    }>
  | Readonly<{ type: "ready"; scorecard: DeepValueOutput }>;

const rankingFailureText = (
  failure: Extract<RankingState, { type: "error" }>
): string => {
  const before =
    failure.lastScored === null
      ? "No scorecard was loaded on this page before."
      : `The scorecard loaded before was scored ${failure.lastScored}.`;
  return `Stored ranking did not load at ${utcTime(failure.at)}: ${failure.message} ${before} Select Try again to load it again.`;
};

const RankCell = ({ row }: { readonly row: DeepValueRow }) =>
  row.rank === undefined ? (
    <TableCell
      title={`The stored scorecard gives ${row.symbol} no rank position (${row.coverage}/8 criteria with data).`}
    >
      unranked
    </TableCell>
  ) : (
    <TableCell>{row.rank}</TableCell>
  );

const PriceCell = ({ row }: { readonly row: DeepValueRow }) =>
  row.price === null ? (
    <TableCell title={noPriceReason(row.asOf)}>no price</TableCell>
  ) : (
    <TableCell>{`$${row.price.toFixed(2)}`}</TableCell>
  );

type AdhocState =
  | Readonly<{ type: "idle" }>
  // startedAt: request time (ISO).
  | Readonly<{ type: "loading"; startedAt: string }>
  // retry: false when asking again cannot change the answer (see isRetryableResearchLensFailure).
  | Readonly<{ type: "error"; message: string; retry: boolean }>
  | Readonly<{ type: "done"; row: DeepValueScoreOutput }>;

/** One score call that rejects after DEEP_VALUE_SCORE_TIMEOUT_MS with the request time in the message. */
const scoreWithTimeout = (
  gateway: ResearchLensesGateway,
  symbol: string,
  startedAt: string
): Promise<DeepValueScoreOutput> => {
  let timeout: number | undefined;
  // Executor form: the app's TypeScript lib predates Promise.withResolvers.
  const expired = new Promise<never>((_resolve, reject) => {
    timeout = window.setTimeout(
      () =>
        reject({
          message: `Score for ${symbol} requested at ${utcTime(startedAt)}. No answer after ${DEEP_VALUE_SCORE_TIMEOUT_MS / 1000} s.`,
        }),
      DEEP_VALUE_SCORE_TIMEOUT_MS
    );
  });
  return Promise.race([gateway.score(symbol), expired]).finally(() =>
    window.clearTimeout(timeout)
  );
};

const AdhocResult = ({
  adhoc,
  criteria,
  onRetry,
  symbol,
}: {
  readonly adhoc: AdhocState;
  readonly criteria: readonly DeepValueCriterion[];
  readonly onRetry: () => void;
  readonly symbol: string | null;
}) => (
  <>
    {adhoc.type === "loading" ? (
      <p aria-busy="true" className="text-muted-foreground text-sm">
        Scoring {symbol}: requested at {utcTime(adhoc.startedAt)}. Waits up to{" "}
        {DEEP_VALUE_SCORE_TIMEOUT_MS / 1000} s for an answer.
      </p>
    ) : null}
    {adhoc.type === "error" ? (
      <div className="flex flex-wrap items-center gap-2" role="alert">
        <p className="text-sm">Could not score: {adhoc.message}</p>
        {adhoc.retry ? (
          <Button onClick={onRetry} size="sm" variant="outline">
            Retry
          </Button>
        ) : null}
      </div>
    ) : null}
    {adhoc.type === "done" ? (
      <>
        {adhoc.row.peerMedian === null ? (
          <p className="text-muted-foreground text-xs">
            No stored industry median for this ticker: Upside uses the 52-week
            high fallback.
          </p>
        ) : null}
        <Scorecard criteria={criteria} row={adhoc.row} />
      </>
    ) : null}
  </>
);

export interface DeepValueWorkspaceProps {
  readonly gateway?: ResearchLensesGateway;
  /** Settings restored from the URL; the workspace keeps the URL in sync. */
  readonly initial?: DeepValueSettings;
}

export const DeepValueWorkspace = ({
  gateway: suppliedGateway,
  initial = DEFAULT_SETTINGS,
}: DeepValueWorkspaceProps) => {
  const [gateway] = useState(
    () => suppliedGateway ?? createBrowserResearchLensesGateway()
  );
  const [ranking, setRanking] = useState<RankingState>({ type: "loading" });
  const [role, setRole] = useState<string>(initial.role);
  const [text, setText] = useState(initial.text);
  const [hideFlagged, setHideFlagged] = useState(initial.hideFlagged);
  const [minTotal, setMinTotal] = useState(initial.minTotal);
  const [page, setPage] = useState(1);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [ticker, setTicker] = useState(initial.symbol ?? "");
  const [symbol, setSymbol] = useState<string | null>(initial.symbol);
  const [tickerError, setTickerError] = useState(false);
  // Bumped on every submit, so scoring the same ticker again asks the server again.
  const [scoreRequest, setScoreRequest] = useState(0);
  const [adhoc, setAdhoc] = useState<AdhocState>({ type: "idle" });
  // Date of the last scorecard that loaded, kept so a failed reload can name it.
  const lastScored = useRef<string | null>(null);

  const load = useCallback(async () => {
    setRanking({ type: "loading" });
    try {
      const scorecard = await gateway.deepValue();
      lastScored.current = scorecard.generatedAt.slice(0, 10);
      return setRanking({ scorecard, type: "ready" });
    } catch (error) {
      return setRanking({
        at: new Date().toISOString(),
        lastScored: lastScored.current,
        message: describeResearchLensFailure(error),
        type: "error",
      });
    }
  }, [gateway]);

  useEffect(() => {
    void load();
    return;
  }, [load]);

  useEffect(() => {
    if (symbol === null) {
      setAdhoc({ type: "idle" });
      return;
    }
    let live = true;
    const startedAt = new Date().toISOString();
    setAdhoc({ startedAt, type: "loading" });
    void scoreWithTimeout(gateway, symbol, startedAt)
      .then(
        (row): AdhocState => ({ row, type: "done" }),
        (error: unknown): AdhocState => ({
          message: describeResearchLensFailure(error),
          retry: isRetryableResearchLensFailure(error),
          type: "error",
        })
      )
      .then((next) => {
        // A newer ticker wins over a slower, older score.
        if (live) setAdhoc(next);
        return;
      });
    return () => {
      live = false;
    };
  }, [gateway, symbol, scoreRequest]);

  useEffect(() => {
    // Only this page's keys change; foreign params such as ?theme= survive.
    writeQuery(
      // Same key order as deepValueSearch, so fresh URLs read the same (entries keep the order).
      Object.fromEntries([
        ["symbol", symbol],
        ["show", role],
        ["min", minTotal],
        ["hide", hideFlagged ? "1" : null],
        ["q", text.trim() === "" ? null : text],
      ]),
      { min: DEFAULT_SETTINGS.minTotal, show: DEFAULT_SETTINGS.role }
    );
  }, [hideFlagged, minTotal, role, symbol, text]);

  const scorecard = ranking.type === "ready" ? ranking.scorecard : null;
  const criteria =
    scorecard === null || scorecard.criteria.length === 0
      ? FALLBACK_CRITERIA
      : scorecard.criteria;
  const rows = useMemo(
    () =>
      filterDeepValueRows(scorecard?.rows ?? [], {
        hideFlagged,
        minTotal,
        role,
        text,
      }),
    [scorecard, role, text, hideFlagged, minTotal]
  );

  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const visibleRows = rows.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE
  );
  const activeRow =
    visibleRows.find((entry) => entry.symbol === selectedSymbol) ??
    visibleRows[0];

  const resetFilters = () => {
    setRole(DEFAULT_SETTINGS.role);
    setText(DEFAULT_SETTINGS.text);
    setHideFlagged(DEFAULT_SETTINGS.hideFlagged);
    setMinTotal(DEFAULT_SETTINGS.minTotal);
    setPage(1);
  };

  const status =
    ranking.type === "loading" ? (
      <StatusBadge status="info">Loading</StatusBadge>
    ) : ranking.type === "error" ? (
      <StatusBadge status="destructive">
        Load failed {utcTime(ranking.at)}
      </StatusBadge>
    ) : (
      <StatusBadge status="neutral">
        Scored {ranking.scorecard.generatedAt.slice(0, 10)}
      </StatusBadge>
    );

  const scoreForm = (
    <form
      aria-label="Score a ticker"
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const next = normalizeSymbol(ticker);
        if (next === null && ticker.trim() !== "") {
          setTickerError(true);
          return;
        }
        setTickerError(false);
        setSymbol(next);
        setScoreRequest((count) => count + 1);
      }}
    >
      <label className="flex items-center gap-2 text-sm">
        <span>Score any ticker</span>
        <Input
          aria-describedby={tickerError ? "deep-value-ticker-error" : undefined}
          aria-invalid={tickerError}
          className="w-28"
          maxLength={MAX_TICKER_LENGTH}
          onChange={(event) => {
            setTicker(event.target.value);
            setTickerError(false);
          }}
          placeholder="e.g. SIRI"
          value={ticker}
        />
      </label>
      <Button disabled={adhoc.type === "loading"} size="sm" type="submit">
        {adhoc.type === "loading" ? "Scoring…" : "Score"}
      </Button>
      {symbol === null ? null : (
        <Button
          onClick={() => {
            setTicker("");
            setTickerError(false);
            setSymbol(null);
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Clear
        </Button>
      )}
      {tickerError ? (
        <p
          className="w-full text-destructive text-sm"
          id="deep-value-ticker-error"
          role="alert"
        >
          Enter a ticker like AAPL or BRK.B
        </p>
      ) : null}
    </form>
  );

  const screenControls = (
    <div className="flex flex-wrap items-center gap-2">
      <SegmentedPills
        ariaLabel="Show universe"
        onChange={(next) => {
          setRole(next);
          setPage(1);
        }}
        options={DEEP_VALUE_ROLE_FILTERS.map((entry) => ({
          label: entry,
          value: entry,
        }))}
        value={role}
      />
      <SegmentedPills
        ariaLabel="Score threshold presets"
        onChange={(next) => {
          setMinTotal(Number(next));
          setPage(1);
        }}
        options={SCORE_PRESETS}
        value={String(minTotal)}
      />
      <label className="flex items-center gap-1.5 text-muted-foreground text-xs">
        <span>Min score</span>
        <Input
          aria-label="Min score"
          className="h-11 w-20 font-mono tabular-nums"
          max={MAX_TOTAL}
          min={0}
          onChange={(event) => {
            setMinTotal(clampMinTotal(Number(event.target.value)));
            setPage(1);
          }}
          type="number"
          value={minTotal}
        />
      </label>
      <TerminalSwitch
        checked={hideFlagged}
        label="Hide penny / illiquid / dilution"
        onCheckedChange={(checked) => {
          setHideFlagged(checked);
          setPage(1);
        }}
      />
      <Input
        aria-label="Filter symbol, name or industry"
        className="h-11 min-w-0 flex-1 sm:w-48 sm:flex-none"
        maxLength={MAX_FILTER_TEXT}
        onChange={(event) => {
          setText(event.target.value);
          setPage(1);
        }}
        placeholder="Search symbol or industry…"
        type="search"
        value={text}
      />
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          <Button
            disabled={ranking.type === "loading"}
            onClick={() => void load()}
            size="sm"
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            Refresh
          </Button>
        }
        description="Small caps ranked by the TRUE timing and SLAP strategic lenses, plus a scorecard for any ticker."
        status={status}
        title="Deep value screen"
      />

      <Panel
        actions={scoreForm}
        contentClassName={symbol === null ? "hidden" : "space-y-2"}
        headingId="deep-value-score-heading"
        title="Ticker scorecard"
      >
        <AdhocResult
          adhoc={adhoc}
          criteria={criteria}
          onRetry={() => setScoreRequest((count) => count + 1)}
          symbol={symbol}
        />
      </Panel>

      <Panel
        actions={screenControls}
        description={
          scorecard === null ? undefined : (
            <>
              {scorecard.counts.scored} names scored{" "}
              {scorecard.generatedAt.slice(0, 16).replace("T", " ")} UTC (
              {scorecard.counts.ours} of ours, {scorecard.counts.universe} from
              the optional low-price universe: price ≤ $
              {scorecard.cutoffs.universe.maxPrice}, cap{" "}
              {formatMoney(scorecard.cutoffs.universe.minMarketCap)} to{" "}
              {formatMoney(scorecard.cutoffs.universe.maxMarketCap)}, ≥{" "}
              {formatMoney(scorecard.cutoffs.universe.minDollarVolume)}/day; our
              cutoffs, not the reel's). Ranked by total score; names with fewer
              than 6 scored criteria rank last.
            </>
          )
        }
        flush
        headingId="deep-value-ranking-heading"
        title="TRUE SLAP ranking"
      >
        {ranking.type === "loading" ? (
          <p
            aria-busy="true"
            className="p-4 text-muted-foreground text-sm"
            role="status"
          >
            Loading ranking…
          </p>
        ) : null}
        {ranking.type === "error" ? (
          <div className="space-y-2 p-4" role="alert">
            <p className="text-sm">{rankingFailureText(ranking)}</p>
            <Button onClick={() => void load()} size="sm" variant="secondary">
              <RotateCcw aria-hidden="true" className="size-4" />
              Try again
            </Button>
          </div>
        ) : null}

        {scorecard === null ? null : (
          <>
            <p
              className="border-b px-4 py-2 text-muted-foreground text-xs"
              role="status"
            >
              {rows.length} shown · Page {currentPage} of {totalPages} (
              {PAGE_SIZE} / page)
            </p>
            {activeRow === undefined ? (
              <div className="flex flex-wrap items-center gap-3 p-4 text-sm">
                <p>No scored name matches these filters.</p>
                <Button onClick={resetFilters} size="sm" variant="outline">
                  Reset filters
                </Button>
              </div>
            ) : (
              <TerminalSplitPane
                className="rounded-none border-0"
                detail={
                  <div className="space-y-3" data-slot="deep-value-drawer">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-semibold text-sm">
                        Scorecard Drawer · {activeRow.symbol} ({activeRow.total}
                        /{activeRow.coverage * 2})
                      </h3>
                      <Link
                        className="inline-flex min-h-11 items-center gap-1 rounded-md border border-border px-2.5 font-medium text-xs hover:bg-muted"
                        href={`/charts?symbol=${encodeURIComponent(activeRow.symbol)}`}
                        prefetch={false}
                      >
                        Open Chart
                        <ExternalLink aria-hidden="true" className="size-3.5" />
                      </Link>
                    </div>
                    <div className="rounded-lg border border-border bg-card p-3">
                      <p className="font-medium text-muted-foreground text-xs">
                        Why It Passed
                      </p>
                      <p className="mt-1 text-sm leading-relaxed">
                        {activeRow.reasons.join(" · ") ||
                          "No criterion scored 2."}
                      </p>
                    </div>
                    <Scorecard criteria={criteria} row={activeRow} />
                  </div>
                }
                main={
                  <>
                    <TableScroll label="TRUE SLAP ranking" minWidth="48rem">
                      <Table className="w-full text-sm">
                        <TableCaption className="sr-only">
                          TRUE SLAP ranking
                        </TableCaption>
                        <TableHeader>
                          <TableRow className="border-border border-b text-left text-muted-foreground text-xs">
                            <TableHead scope="col">#</TableHead>
                            <TableHead scope="col">Symbol</TableHead>
                            <TableHead className="text-right" scope="col">
                              Total
                            </TableHead>
                            {criteria.map((criterion) => (
                              <TableHead
                                className="text-center"
                                key={criterion.id}
                                scope="col"
                                title={criterion.proxy}
                              >
                                {criterion.label}
                              </TableHead>
                            ))}
                            <TableHead className="text-right" scope="col">
                              Price
                            </TableHead>
                            <TableHead className="text-right" scope="col">
                              Cap
                            </TableHead>
                            <TableHead scope="col">Flags</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {visibleRows.map((row) => {
                            const selected = activeRow?.symbol === row.symbol;
                            return (
                              <TableRow
                                className={
                                  selected
                                    ? "border-border border-b bg-[var(--vx-viz-gold-accent)]/10 [&>td]:align-middle [&>th]:align-middle"
                                    : "border-border border-b hover:bg-muted/40 [&>td]:align-middle [&>th]:align-middle"
                                }
                                data-selected={String(selected)}
                                key={row.symbol}
                              >
                                <RankCell row={row} />
                                <TableHead
                                  className="h-auto whitespace-normal text-left font-normal"
                                  scope="row"
                                >
                                  <div className="flex items-center gap-1.5">
                                    <TickerLink symbol={row.symbol} />
                                    <Button
                                      aria-label={`Scorecard for ${row.symbol}`}
                                      aria-pressed={selected}
                                      onClick={() =>
                                        setSelectedSymbol(row.symbol)
                                      }
                                      size="sm"
                                      type="button"
                                      variant={selected ? "secondary" : "ghost"}
                                    >
                                      Inspect
                                    </Button>
                                  </div>
                                  <span className="text-muted-foreground text-xs">
                                    {row.roles
                                      .filter(
                                        (entry) => entry !== UNIVERSE_ROLE
                                      )
                                      .join(", ")}
                                  </span>
                                </TableHead>
                                <TableCell className="text-right font-mono tabular-nums">
                                  <b>{row.total}</b>
                                  <span className="text-muted-foreground text-xs">
                                    /{row.coverage * 2}
                                  </span>
                                </TableCell>
                                {criteria.map((criterion) => {
                                  const result = row.criteria[criterion.id];
                                  return (
                                    <TableCell
                                      className={`text-center font-mono tabular-nums ${scoreTone(result?.score)}`}
                                      key={criterion.id}
                                      title={
                                        result?.evidence ??
                                        `No data for ${criterion.label}`
                                      }
                                    >
                                      {result?.score ?? "no data"}
                                    </TableCell>
                                  );
                                })}
                                <PriceCell row={row} />
                                <TableCell className="text-right font-mono tabular-nums">
                                  {formatMoney(row.marketCap)}
                                </TableCell>
                                <TableCell className="space-x-1 whitespace-normal">
                                  {row.flags.length === 0 ? (
                                    <span className="rounded-full border border-success-border/40 bg-success-subtle px-2 py-0.5 text-success-foreground text-xs">
                                      Clean
                                    </span>
                                  ) : (
                                    row.flags.map((flag) => (
                                      <span
                                        className="rounded-full border border-warning-border/40 bg-warning-subtle px-2 py-0.5 text-warning-foreground text-xs"
                                        key={flag.id}
                                        title={flag.label}
                                      >
                                        {flag.id}
                                      </span>
                                    ))
                                  )}
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </TableScroll>
                    <TerminalPagination
                      onPageChange={setPage}
                      page={currentPage}
                      pageSize={PAGE_SIZE}
                      totalItems={rows.length}
                    />
                  </>
                }
              />
            )}
            <p className="border-t px-4 py-3 text-muted-foreground text-xs">
              Sources: {Object.values(scorecard.sources).join("; ")}.{" "}
              {scorecard.cutoffs.note}
            </p>
          </>
        )}
      </Panel>

      <p className="max-w-4xl text-muted-foreground text-xs">
        Method from IG reel Dew5OAejyOH (@willbchou). <b>TRUE</b> = timing lens
        (Time horizon, Risk, Upside, Entry). <b>SLAP</b> = strategic lens
        (Substance, Longevity, Alignment, Price). Each criterion scores 0–2 with
        written evidence. The reel gives no numbers: every proxy and cutoff here
        is ours, not the reel's, and the creator's claims are unverified.
        Research only; no orders.
      </p>
    </div>
  );
};
