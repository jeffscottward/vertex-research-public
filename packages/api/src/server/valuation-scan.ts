import {
  DatabasePersistenceError,
  type OpenbbRepository,
  type ValuationScanListValue,
  type ValuationScanRepository,
} from "@darkfactory/db/server";
import { implement, ORPCError } from "@orpc/server";

import { appContract } from "../contract.ts";
import {
  OPENBB_INSIDER_CLUSTER_SPAN_DAYS,
  SEC_FORM4_DEFAULT_DAYS,
} from "../contracts/openbb.ts";
import {
  VALUATION_SCAN_INSIDER_DAYS,
  VALUATION_SCAN_KEEP_RUNS,
  type ValuationScanInsider,
  type ValuationScanListFilter,
  type ValuationScanListOutput,
} from "../contracts/valuation-scan.ts";
import { VALUATION_SMALL_CAP_LIMIT } from "../contracts/valuation-screen.ts";
import { evaluateForm4Overdue } from "../openbb-overdue.ts";
import {
  insiderBuyingByCik,
  listCounts,
  scanRecordOf,
  scanRowOutput,
} from "../valuation-scan.ts";
import type { ApiContext } from "./context.ts";
import { requireOperator } from "./operator-access.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

// Whole-market valuation scan procedures (valuationScan.*). Operator-only. collect (scan
// collector, operator agent WRITE key; a read key gets 403 from requireOperator and a session gets
// 403 here) classifies every pushed row and replaces the run of its date. list (portal read)
// returns the newest run filtered by list, P/S and market cap, each row with the insider-buying
// flag from the stored SEC Form 4 purchases of the last 30 days. sectors names the sector of the
// symbols of an IBKR scan from the same run. Research only: no order path.

const api = implement(appContract).$context<ApiContext>();

const DAY_MS = 86_400_000;

type Failures = Readonly<{
  FORBIDDEN: (options?: { message?: string }) => Error;
  STORAGE_ERROR: (options?: { message?: string }) => Error;
}>;

const repositoryFor = (
  context: ApiContext,
  failures: Failures
): ValuationScanRepository => {
  const repository = context.repositories.valuationScan;
  if (repository === undefined)
    throw failures.STORAGE_ERROR({
      message: storageNotConfiguredMessage("Valuation scan"),
    });
  return repository;
};

/** Maps a database failure to the contract's STORAGE_ERROR ("request not confirmed"). */
const storage = async <T>(failures: Failures, work: () => Promise<T>) => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof DatabasePersistenceError)
      throw failures.STORAGE_ERROR();
    throw error;
  }
};

const LISTS: Readonly<
  Record<ValuationScanListFilter, readonly ValuationScanListValue[]>
> = {
  full: ["full"],
  fullAndWide: ["full", "wide"],
  wide: ["wide"],
};

const NY_DATE = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "America/New_York",
  year: "numeric",
});

type InsiderRead = Readonly<{
  coverage: ValuationScanListOutput["insider"];
  byCik: ReadonlyMap<string, ValuationScanInsider> | null;
}>;

const UNAVAILABLE: InsiderRead = {
  byCik: null,
  coverage: {
    available: false,
    days: VALUATION_SCAN_INSIDER_DAYS,
    lastOkAt: null,
    newestCompleteDay: null,
    overdue: true,
  },
};

/**
 * Insider purchases of the last 30 days per issuer, with the sec-form4 coverage. The flag is an
 * addition to the scan: when the Form 4 store is missing or fails, the rows still load and the
 * page says the insider data is unavailable.
 */
const readInsider = async (
  openbb: OpenbbRepository | undefined,
  now: Date
): Promise<InsiderRead> => {
  if (openbb === undefined) return UNAVAILABLE;
  const since = new Date(now.getTime() - VALUATION_SCAN_INSIDER_DAYS * DAY_MS);
  const indexFrom = new Date(
    Date.parse(`${NY_DATE.format(now)}T00:00:00Z`) -
      SEC_FORM4_DEFAULT_DAYS * DAY_MS
  )
    .toISOString()
    .slice(0, 10);
  // The cluster rule looks 10 days back from each filing, so read that much before the window
  // (as openbb.insiderClusters does); the tallies still count only filings from `since`.
  const from = new Date(
    since.getTime() - OPENBB_INSIDER_CLUSTER_SPAN_DAYS * DAY_MS
  );
  try {
    const [{ purchases, owners }, [runs], days] = await Promise.all([
      openbb.insiderPurchases(from),
      openbb.lastRunsFor(["sec-form4"]),
      openbb.form4IndexDays(indexFrom),
    ]);
    const lastOk = runs?.latestUsable?.finishedAt ?? null;
    const form4 = evaluateForm4Overdue({ days, lastOkAt: lastOk, now });
    return {
      byCik: insiderBuyingByCik(purchases, owners, since),
      coverage: {
        available: true,
        days: VALUATION_SCAN_INSIDER_DAYS,
        lastOkAt: lastOk?.toISOString() ?? null,
        newestCompleteDay: form4.newestCompleteDay,
        overdue: form4.overdue,
      },
    };
  } catch {
    return UNAVAILABLE;
  }
};

const collect = api.valuationScan.collect
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    // Collector only: one push per day writes the run for the whole deployment.
    if (context.agentApiKeyPresented !== true)
      throw failures.FORBIDDEN({
        message: "valuationScan.collect needs an agent API key",
      });
    // A future date would stay the newest run and hide every later one.
    if (input.asOf > NY_DATE.format(new Date()))
      throw new ORPCError("BAD_REQUEST", {
        message: "asOf is after today in New York",
      });
    const repository = repositoryFor(context, failures);
    const records = input.rows.map(scanRecordOf);
    const counts = listCounts(records);
    const { stored } = await storage(failures, () =>
      repository.replaceRun(
        {
          asOf: input.asOf,
          collectedAt: new Date(input.collectedAt),
          counts,
          source: input.source,
          universe: input.universe,
        },
        records,
        VALUATION_SCAN_KEEP_RUNS
      )
    );
    return { asOf: input.asOf, counts, stored };
  });

const list = api.valuationScan.list
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const repository = repositoryFor(context, failures);
    const now = new Date();
    const [run, insider] = await Promise.all([
      storage(failures, () => repository.latestRun()),
      readInsider(context.repositories.openbb, now),
    ]);
    if (run === null)
      return { insider: insider.coverage, matched: 0, rows: [], run: null };
    const stored = await storage(failures, () =>
      repository.rowsOf(run.asOf, {
        lists: LISTS[input.list],
        marketCapUnder: input.smallCapOnly ? VALUATION_SMALL_CAP_LIMIT : null,
        priceToSalesUnder: Number(input.priceToSalesUnder),
      })
    );
    const rows = stored
      .map((row) => scanRowOutput(row, insider.byCik))
      .filter((row) =>
        input.insider === "any"
          ? true
          : input.insider === "buying"
            ? row.insider !== null
            : row.insider?.cluster === true
      );
    return {
      insider: insider.coverage,
      matched: rows.length,
      rows: rows.slice(0, input.limit),
      run: { ...run, collectedAt: run.collectedAt.toISOString() },
    };
  });

/** Stored forms of a class share: IBKR writes BRK.B, the stock universe BRK-B or BRK.B. */
const storedForms = (symbol: string): string[] => {
  const [root, suffix] = symbol.split(/[.-]/u);
  return suffix === undefined
    ? [symbol]
    : [`${root}-${suffix}`, `${root}.${suffix}`];
};

const sectors = api.valuationScan.sectors
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const repository = repositoryFor(context, failures);
    const run = await storage(failures, () => repository.latestRun());
    if (run === null) return { asOf: null, items: [] };
    const symbols = [...new Set(input.symbols)];
    const rows = await storage(failures, () =>
      repository.sectorsOf(run.asOf, symbols.flatMap(storedForms))
    );
    const bySymbol = new Map(rows.map((row) => [row.symbol, row]));
    return {
      asOf: run.asOf,
      items: symbols.flatMap((symbol) => {
        const row = storedForms(symbol)
          .map((form) => bySymbol.get(form))
          .find((found) => found !== undefined);
        return row === undefined
          ? []
          : [{ industry: row.industry, sector: row.sector, symbol }];
      }),
    };
  });

export const valuationScanRouter = { collect, list, sectors };
