import type {
  OpenbbForm4Owner,
  OpenbbInsiderPurchase,
  ValuationScanStoredRow,
} from "@darkfactory/db/server";
import { describe, expect, it } from "vitest";

import { OPENBB_INSIDER_CLUSTER_MAX } from "./contracts/openbb.ts";
import {
  type ValuationScanCollectRow,
  ValuationScanListInputSchema,
} from "./contracts/valuation-scan.ts";
import {
  insiderBuyingByCik,
  listCounts,
  scanRecordOf,
  scanRowOutput,
} from "./valuation-scan.ts";

// SIFCO-like small cap: market cap 40, revenue 100 (P/S 0.4), net income 2, equity 50, debt 5.
const sifRow = (
  overrides: Partial<ValuationScanCollectRow> = {}
): ValuationScanCollectRow => ({
  balanceDate: "2026-09-30",
  cik: "90168",
  equity: 50,
  industry: "Metal Fabrications",
  longTermDebt: 5,
  longTermDebtReported: true,
  marketCap: 40,
  name: "SIFCO Industries",
  netIncomeTtm: 2,
  price: 6.5,
  revenueTtm: 100,
  sector: "Industrials",
  symbol: "SIF",
  ttmThrough: "2026-09-30",
  ...overrides,
});

const purchase = (
  overrides: Partial<OpenbbInsiderPurchase> = {}
): OpenbbInsiderPurchase => ({
  acceptedAt: new Date("2026-12-10T21:00:00.000Z"),
  accessionNumber: "0000090168-26-000001",
  issuerCik: "0000090168",
  issuerName: "SIFCO Industries",
  issuerSymbol: "SIF",
  plan10b51: false,
  price: 6,
  shares: 1000,
  url: "https://www.sec.gov/a",
  ...overrides,
});

const owner = (
  accessionNumber: string,
  ownerCik: string
): OpenbbForm4Owner => ({
  accessionNumber,
  officerTitle: null,
  ownerCik,
  ownerName: `Owner ${ownerCik}`,
});

const SINCE = new Date("2026-11-23T00:00:00.000Z");

describe("scanRecordOf", () => {
  it("stores the rule values and the list of a pushed row", () => {
    expect(scanRecordOf(sifRow())).toMatchObject({
      list: "full",
      longTermDebtToEquity: 0.1,
      netMargin: 0.02,
      priceToBook: 0.8,
      priceToSales: 0.4,
      symbol: "SIF",
    });
  });

  it("keeps unknown values null (no SEC match)", () => {
    expect(
      scanRecordOf(
        sifRow({
          cik: null,
          equity: null,
          longTermDebt: null,
          revenueTtm: null,
        })
      )
    ).toMatchObject({
      list: "undecided",
      longTermDebtToEquity: null,
      priceToBook: null,
      priceToSales: null,
    });
  });
});

describe("listCounts", () => {
  it("counts the stocks per list", () => {
    expect(
      listCounts([
        { list: "full" },
        { list: "wide" },
        { list: "wide" },
        { list: "outside" },
        { list: "undecided" },
      ])
    ).toEqual({ full: 1, outside: 1, undecided: 1, wide: 2 });
  });
});

describe("insiderBuyingByCik", () => {
  it("tallies buyers, filings and value per issuer and marks cluster buys", () => {
    const purchases = [
      purchase(),
      purchase({ price: 7, shares: 100 }),
      purchase({
        acceptedAt: new Date("2026-12-12T21:00:00.000Z"),
        accessionNumber: "a2",
      }),
      purchase({
        acceptedAt: new Date("2026-12-11T21:00:00.000Z"),
        accessionNumber: "a3",
        price: null,
      }),
      // Before the window: ignored.
      purchase({
        acceptedAt: new Date("2026-11-01T21:00:00.000Z"),
        accessionNumber: "old",
      }),
      // A purchase whose owners are missing still counts as a filing.
      purchase({ accessionNumber: "b1", issuerCik: "77", shares: null }),
    ];
    const owners = [
      owner("0000090168-26-000001", "1"),
      owner("a2", "2"),
      owner("a3", "3"),
      owner("old", "4"),
    ];
    const flags = insiderBuyingByCik(purchases, owners, SINCE);
    expect(flags.get("90168")).toEqual({
      buyers: 3,
      cluster: true,
      filings: 3,
      lastAcceptedAt: "2026-12-12T21:00:00.000Z",
      value: 6000 + 700 + 6000,
      valueIncomplete: true,
    });
    expect(flags.get("77")).toEqual({
      buyers: 0,
      cluster: false,
      filings: 1,
      lastAcceptedAt: "2026-12-10T21:00:00.000Z",
      value: 0,
      valueIncomplete: true,
    });
  });

  it("marks every cluster, past the 200 that openbb.insiderClusters shows", () => {
    const purchases: OpenbbInsiderPurchase[] = [];
    const owners: OpenbbForm4Owner[] = [];
    const issuers = OPENBB_INSIDER_CLUSTER_MAX + 5;
    for (let issuer = 1; issuer <= issuers; issuer += 1)
      for (const buyer of ["1", "2", "3"]) {
        const accessionNumber = `${issuer}-${buyer}`;
        purchases.push(
          purchase({ accessionNumber, issuerCik: String(issuer) })
        );
        owners.push(owner(accessionNumber, buyer));
      }
    const flags = insiderBuyingByCik(purchases, owners, SINCE);
    expect(flags.size).toBe(issuers);
    expect([...flags.values()].every((flag) => flag.cluster)).toBe(true);
  });
});

const stored = (
  overrides: Partial<ValuationScanStoredRow> = {}
): ValuationScanStoredRow => ({
  ...scanRecordOf(sifRow()),
  asOf: "2026-12-22",
  ...overrides,
});

describe("scanRowOutput", () => {
  const flag = {
    buyers: 1,
    cluster: false,
    filings: 1,
    lastAcceptedAt: "2026-12-10T21:00:00.000Z",
    value: 6000,
    valueIncomplete: false,
  };

  it("recomputes the rules and attaches the insider flag by CIK", () => {
    const row = scanRowOutput(stored(), new Map([["90168", flag]]));
    expect(row).toMatchObject({
      insider: flag,
      list: "full",
      symbol: "SIF",
      underFiveBillion: true,
    });
    expect(row.rules.map((rule) => rule.status)).toEqual([
      "pass",
      "pass",
      "pass",
      "pass",
    ]);
  });

  it("has no flag without insider data, without a CIK or without purchases", () => {
    expect(scanRowOutput(stored(), null).insider).toBeNull();
    expect(
      scanRowOutput(stored({ cik: null }), new Map([["90168", flag]])).insider
    ).toBeNull();
    expect(scanRowOutput(stored(), new Map()).insider).toBeNull();
  });
});

describe("ValuationScanListInputSchema", () => {
  it("reads smallCapOnly from a query string or a boolean and fills the defaults", () => {
    expect(ValuationScanListInputSchema.parse({})).toEqual({
      insider: "any",
      limit: 500,
      list: "fullAndWide",
      priceToSalesUnder: "2",
      smallCapOnly: false,
    });
    expect(
      ValuationScanListInputSchema.parse({ smallCapOnly: "true" }).smallCapOnly
    ).toBe(true);
    expect(
      ValuationScanListInputSchema.parse({ smallCapOnly: "false" }).smallCapOnly
    ).toBe(false);
    expect(
      ValuationScanListInputSchema.parse({ smallCapOnly: true }).smallCapOnly
    ).toBe(true);
  });
});
