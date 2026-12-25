import type {
  OpenbbForm4Owner,
  OpenbbInsiderPurchase,
  ValuationScanRowRecord,
  ValuationScanStoredRow,
} from "@darkfactory/db/server";

import type {
  ValuationScanCollectRow,
  ValuationScanInsider,
  ValuationScanListCounts,
  ValuationScanRow,
} from "./contracts/valuation-scan.ts";
import type { ValuationRuleId } from "./contracts/valuation-screen.ts";
import { insiderClusters } from "./insider-clusters.ts";
import { classifyValuation } from "./valuation-screen.ts";

// Pure parts of the whole-market valuation scan (valuationScan.*): the four rules and the list of
// each pushed row (the same classifyValuation as the per-symbol screen, with the market cap from
// the collector), the list counts of a run, and the insider-buying flag per SEC issuer from the
// stored Form 4 purchases. Research only: no order path.

const metricsOf = (
  row: Pick<
    ValuationScanCollectRow,
    | "equity"
    | "longTermDebt"
    | "marketCap"
    | "netIncomeTtm"
    | "price"
    | "revenueTtm"
  >
) =>
  classifyValuation({
    equity: row.equity,
    longTermDebt: row.longTermDebt,
    marketCap: row.marketCap,
    netIncomeTtm: row.netIncomeTtm,
    price: row.price,
    revenueTtm: row.revenueTtm,
  });

/** The stored row of one pushed stock: its inputs, the four rule values and its list. */
export const scanRecordOf = (
  row: ValuationScanCollectRow
): ValuationScanRowRecord => {
  const { list, rules } = metricsOf(row);
  const value = Object.fromEntries(
    rules.map((rule) => [rule.id, rule.value])
  ) as Record<ValuationRuleId, number | null>;
  return {
    ...row,
    list,
    longTermDebtToEquity: value.longTermDebtToEquity,
    netMargin: value.netMargin,
    priceToBook: value.priceToBook,
    priceToSales: value.priceToSales,
  };
};

/** Stocks per list in a run. */
export const listCounts = (
  records: readonly Pick<ValuationScanRowRecord, "list">[]
): ValuationScanListCounts => {
  const counts = { full: 0, outside: 0, undecided: 0, wide: 0 };
  for (const record of records) counts[record.list] += 1;
  return counts;
};

/** CIK strings compare without leading zeros (SEC files and frames differ). */
const cikKey = (cik: string): string => cik.replace(/^0+/u, "");

/**
 * Open-market purchases (code P) per issuer CIK whose filing was accepted at or after `since`:
 * distinct buyers (reporting owners), filings, value and the newest acceptance. `cluster` marks
 * issuers with an insider cluster buy (3 or more persons within 10 days) in the same window.
 */
export const insiderBuyingByCik = (
  purchases: readonly OpenbbInsiderPurchase[],
  owners: readonly OpenbbForm4Owner[],
  since: Date
): Map<string, ValuationScanInsider> => {
  const ownersOf = new Map<string, string[]>();
  for (const owner of owners) {
    const list = ownersOf.get(owner.accessionNumber) ?? [];
    list.push(owner.ownerCik);
    ownersOf.set(owner.accessionNumber, list);
  }
  interface Tally {
    buyers: Set<string>;
    filings: Set<string>;
    last: Date;
    value: number;
    valueIncomplete: boolean;
  }
  const tallies = new Map<string, Tally>();
  for (const purchase of purchases) {
    if (purchase.acceptedAt.getTime() < since.getTime()) continue;
    const key = cikKey(purchase.issuerCik);
    const tally = tallies.get(key) ?? {
      buyers: new Set<string>(),
      filings: new Set<string>(),
      last: purchase.acceptedAt,
      value: 0,
      valueIncomplete: false,
    };
    for (const owner of ownersOf.get(purchase.accessionNumber) ?? [])
      tally.buyers.add(owner);
    tally.filings.add(purchase.accessionNumber);
    if (purchase.acceptedAt > tally.last) tally.last = purchase.acceptedAt;
    if (purchase.price === null || purchase.shares === null)
      tally.valueIncomplete = true;
    else tally.value += purchase.price * purchase.shares;
    tallies.set(key, tally);
  }
  const clustered = new Set(
    // Every cluster: the display limit of openbb.insiderClusters would drop flags in a busy month.
    insiderClusters(
      purchases,
      owners,
      since,
      undefined,
      Number.POSITIVE_INFINITY
    ).map((cluster) => cikKey(cluster.issuerCik))
  );
  const out = new Map<string, ValuationScanInsider>();
  for (const [key, tally] of tallies)
    out.set(key, {
      buyers: tally.buyers.size,
      cluster: clustered.has(key),
      filings: tally.filings.size,
      lastAcceptedAt: tally.last.toISOString(),
      value: tally.value,
      valueIncomplete: tally.valueIncomplete,
    });
  return out;
};

/**
 * The output row: the stored inputs and list, the rules recomputed from the inputs (the same
 * deterministic classifyValuation that stored the list, so they agree unless the rule code changes
 * between a collect and a read; the next daily collect stores the new list), and the insider flag.
 */
export const scanRowOutput = (
  stored: ValuationScanStoredRow,
  insider: ReadonlyMap<string, ValuationScanInsider> | null
): ValuationScanRow => {
  const metrics = metricsOf(stored);
  return {
    balanceDate: stored.balanceDate,
    cik: stored.cik,
    equity: stored.equity,
    industry: stored.industry,
    insider:
      insider === null || stored.cik === null
        ? null
        : (insider.get(cikKey(stored.cik)) ?? null),
    list: stored.list,
    longTermDebt: stored.longTermDebt,
    longTermDebtReported: stored.longTermDebtReported,
    marketCap: stored.marketCap,
    name: stored.name,
    netIncomeTtm: stored.netIncomeTtm,
    price: stored.price,
    revenueTtm: stored.revenueTtm,
    rules: [...metrics.rules],
    sector: stored.sector,
    symbol: stored.symbol,
    ttmThrough: stored.ttmThrough,
    underFiveBillion: metrics.underFiveBillion,
  };
};
