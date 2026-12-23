"use client";

import type { ValuationScreenRow } from "@darkfactory/api";
import {
  Button,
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
import { RotateCcw, Save } from "lucide-react";
import { useState } from "react";

import { TickerLink } from "../ticker-link.tsx";
import { useValuationScreen } from "./use-valuation-screen.ts";
import type { ValuationScanGateway } from "./valuation-scan-client.ts";
import { ValuationScanSection } from "./valuation-scan-section.tsx";
import {
  createBrowserValuationScreenGateway,
  type ValuationScreenGateway,
} from "./valuation-screen-client.ts";
import {
  dataDates,
  formatCap,
  formatPercent,
  formatRatio,
  LIST_LABELS,
  LIST_STATUS,
  peerView,
  RULE_LABELS,
  ruleSummary,
} from "./valuation-screen-model.ts";

// Valuation screen: the four Finviz "Valuation" filters from IG reel DeuEgdKxJMe (Steven Jacobson).
// Each ticker lands in one list: full screen, wide net (P/S < 2 only), outside or unknown. The
// creator's claims are unverified. Research only: no order, basket or plays action here.

const RowCells = ({ row }: Readonly<{ row: ValuationScreenRow }>) => (
  <>
    <TableCell>
      <StatusBadge status={LIST_STATUS[row.list]}>
        {LIST_LABELS[row.list]}
      </StatusBadge>
    </TableCell>
    {row.rules.map((rule) => (
      <TableCell
        className={rule.status === "fail" ? "text-destructive" : undefined}
        key={rule.id}
        title={`${RULE_LABELS[rule.id]}: ${rule.status}`}
      >
        {rule.id === "netMargin"
          ? formatPercent(rule.value)
          : formatRatio(rule.value)}
      </TableCell>
    ))}
    <TableCell>
      {formatCap(row.marketCap)}
      {row.underFiveBillion === true ? (
        <span className="ml-1 text-muted-foreground text-xs">(under $5B)</span>
      ) : null}
    </TableCell>
    <TableCell>{formatPercent(row.return1y, true)}</TableCell>
    <TableCell className="min-w-56 max-w-72 whitespace-normal text-xs">
      {ruleSummary(row)}
      <span className="block text-muted-foreground">{dataDates(row)}</span>
    </TableCell>
  </>
);

const HEADERS = [
  "Symbol",
  "List",
  "P/S",
  "LT debt/equity",
  "Net margin",
  "P/B",
  "Market cap",
  "1-year return",
  "Why",
] as const;

const ScreenTable = ({
  label,
  rows,
  failed,
  pending,
  onRetry,
}: Readonly<{
  label: string;
  rows: readonly ValuationScreenRow[];
  failed: readonly (readonly [string, string, boolean])[];
  pending: readonly string[];
  onRetry: (symbol: string) => void;
}>) => (
  <TableScroll label={label} minWidth="64rem">
    <Table className="w-full text-sm">
      <TableCaption className="sr-only">{label}</TableCaption>
      <TableHeader>
        <TableRow>
          {HEADERS.map((header) => (
            <TableHead key={header} scope="col">
              {header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.symbol}>
            <TableHead
              className="h-auto whitespace-normal font-medium"
              scope="row"
            >
              <TickerLink symbol={row.symbol} />
              {row.name === null ? null : (
                <span className="block font-normal text-muted-foreground text-xs">
                  {row.name}
                </span>
              )}
            </TableHead>
            <RowCells row={row} />
          </TableRow>
        ))}
        {failed.map(([symbol, message, retryable]) => (
          <TableRow key={symbol}>
            <TableHead
              className="h-auto whitespace-normal font-medium"
              scope="row"
            >
              {symbol}
            </TableHead>
            <TableCell colSpan={HEADERS.length - 1}>
              <span className="text-destructive">
                Could not screen {symbol}: {message}
              </span>
              {retryable ? (
                <Button
                  className="ml-2"
                  onClick={() => onRetry(symbol)}
                  size="sm"
                  variant="outline"
                >
                  <RotateCcw aria-hidden="true" className="size-4" />
                  Retry {symbol}
                </Button>
              ) : null}
            </TableCell>
          </TableRow>
        ))}
        {pending.map((symbol) => (
          <TableRow key={symbol}>
            <TableHead
              className="h-auto whitespace-normal font-medium"
              scope="row"
            >
              {symbol}
            </TableHead>
            <TableCell
              aria-busy="true"
              className="text-muted-foreground"
              colSpan={HEADERS.length - 1}
            >
              Screening…
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  </TableScroll>
);

export const ValuationScreenWorkspace = ({
  gateway: injected,
  now = () => new Date(),
  scanGateway,
}: Readonly<{
  gateway?: ValuationScreenGateway;
  now?: () => Date;
  /** The whole-market scan; the browser gateway when not given. */
  scanGateway?: ValuationScanGateway;
}>) => {
  const [gateway] = useState(
    () => injected ?? createBrowserValuationScreenGateway()
  );
  const [showAll, setShowAll] = useState(false);
  const {
    favoriteSymbols,
    favorites,
    peers,
    retry,
    save,
    saveFavorites,
    states,
  } = useValuationScreen({ gateway, now });

  const favoriteView = peerView(favoriteSymbols, states, true);
  const favoriteRows = favoriteSymbols.flatMap((symbol) => {
    const state = states.get(symbol);
    return state?.type === "ready" ? [state.row] : [];
  });
  const view = peerView(peers, states, showAll);
  const pendingOf = (symbols: readonly string[]) =>
    symbols.filter((symbol) => {
      const state = states.get(symbol);
      return state === undefined || state.type === "loading";
    });

  const canSave = favorites.type === "ready" && !favorites.saved;
  const pendingTotal = view.counts.pending + favoriteView.counts.pending;

  return (
    <div className="space-y-6">
      <PageHeader
        description="Four valuation rules from a Finviz screener reel, applied to your consumer favorites, consumer peers and the whole US market."
        status={
          favorites.type === "loading" || pendingTotal > 0 ? (
            <StatusBadge status="info">Screening</StatusBadge>
          ) : (
            <StatusBadge status="neutral">Screened</StatusBadge>
          )
        }
        title="Valuation screen"
      />

      <Panel headingId="valuation-rules-heading" title="Rules and lists">
        <ul className="grid gap-1 text-sm sm:grid-cols-2">
          <li>Price to sales under 2</li>
          <li>Long-term debt to equity under 0.5</li>
          <li>Positive net profit margin (trailing twelve months)</li>
          <li>Price to book under 5</li>
        </ul>
        <p className="mt-3 text-sm">
          <strong>Full screen</strong>: all four pass. <strong>Wide net</strong>
          : P/S under 2 but another rule fails. <strong>Outside</strong>: P/S 2
          or more. <strong>Missing data</strong>: a rule has no value, so the
          list cannot be decided. The creator mostly reviews names under $5B
          market cap; that is a tag, not a filter.
        </p>
        <p className="mt-2 text-muted-foreground text-xs">
          Source: Instagram reel DeuEgdKxJMe (Steven Jacobson); his counts are
          unverified. Data: SEC filings and daily closes. Values can differ from
          Finviz (data dates, trailing-twelve-month method). Research only; a
          list never authorizes a trade.
        </p>
      </Panel>

      <ValuationScanSection gateway={scanGateway} />

      <Panel
        actions={
          canSave ? (
            <Button
              disabled={save === "saving"}
              onClick={saveFavorites}
              size="sm"
              variant="outline"
            >
              <Save aria-hidden="true" className="size-4" />
              Save as pick list
            </Button>
          ) : (
            <a
              className="text-sm underline-offset-2 hover:underline"
              href="/pick-lists"
            >
              Edit on Pick lists
            </a>
          )
        }
        description={
          favorites.type === "loading"
            ? undefined
            : favorites.loadFailed
              ? "Could not read your pick lists; showing the defaults."
              : favorites.saved
                ? "Your pick list “Consumer favorites”."
                : "Defaults. Save them as the pick list “Consumer favorites” to keep and edit them."
        }
        flush
        headingId="valuation-favorites-heading"
        title="Consumer favorites"
      >
        {typeof save === "object" ? (
          <p className="px-4 py-2 text-destructive text-sm" role="alert">
            Could not save: {save.error}
          </p>
        ) : null}
        {save === "saved" ? (
          <p className="px-4 py-2 text-sm" role="status">
            Saved as the pick list “Consumer favorites”.
          </p>
        ) : null}
        {favorites.type === "loading" ? (
          <p
            aria-busy="true"
            className="p-4 text-muted-foreground text-sm"
            role="status"
          >
            Loading favorites…
          </p>
        ) : (
          <ScreenTable
            failed={favoriteView.failed}
            label="Consumer favorites"
            onRetry={retry}
            pending={pendingOf(favoriteSymbols)}
            rows={favoriteRows}
          />
        )}
      </Panel>

      <Panel
        actions={
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              checked={showAll}
              className="size-4"
              onChange={(event) => setShowAll(event.target.checked)}
              type="checkbox"
            />
            Show every peer
          </label>
        }
        description={`${peers.length} consumer names (beverages, apparel, retail, restaurants, leisure). Full screen first, then wide net; highest 1-year return first.`}
        flush
        headingId="valuation-peers-heading"
        title="Consumer peers in the screen"
      >
        <p
          // One announcement when screening ends, not one per arriving row.
          aria-live={pendingTotal > 0 ? "off" : "polite"}
          className="border-b px-4 py-2 text-muted-foreground text-xs"
          role="status"
        >
          {view.counts.loaded} screened, {view.counts.failed} failed,{" "}
          {view.counts.pending} pending; {view.ready.length} shown
        </p>
        <ScreenTable
          failed={view.failed}
          label="Consumer peers in the screen"
          onRetry={retry}
          pending={[]}
          rows={view.ready}
        />
      </Panel>
    </div>
  );
};
