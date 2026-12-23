import { describe, expect, it } from "vitest";

import type { CompanyFacts, XbrlRow } from "./deep-value-facts.ts";
import {
  classifyValuation,
  trailingTwelveMonths,
  type ValuationInput,
  valuationFactsFromCompanyFacts,
} from "./valuation-screen.ts";

// Synthetic SEC XBRL rows only. Fiscal year = calendar year; 10-Q year-to-date rows start on Jan 1.

const period = (
  start: string,
  end: string,
  val: number,
  form = "10-Q",
  filed = end
): XbrlRow => ({ end, filed, form, start, val });

const instant = (end: string, val: number, filed = end): XbrlRow => ({
  end,
  filed,
  form: "10-Q",
  val,
});

const facts = (tags: Record<string, XbrlRow[]>): CompanyFacts => ({
  facts: {
    "us-gaap": Object.fromEntries(
      Object.entries(tags).map(([tag, rows]) => [tag, { units: { USD: rows } }])
    ),
  },
});

// Fiscal 2025 = 1000; 9 months to 2026-09-30 = 900 against 750 a year earlier: TTM 1150.
const revenueRows = [
  period("2025-01-01", "2025-12-31", 1000, "10-K", "2026-02-20"),
  period("2024-01-01", "2024-12-31", 800, "10-K", "2025-02-20"),
  period("2025-01-01", "2025-09-30", 750),
  period("2025-07-01", "2025-09-30", 260),
  period("2026-01-01", "2026-09-30", 900),
  period("2026-07-01", "2026-09-30", 320),
];

describe("trailingTwelveMonths", () => {
  it("adds the newest year-to-date and subtracts the same period a year earlier", () => {
    expect(trailingTwelveMonths(revenueRows)).toEqual({
      through: "2026-09-30",
      value: 1150,
    });
  });

  it("uses the fiscal year when no 10-Q is newer", () => {
    expect(trailingTwelveMonths(revenueRows.slice(0, 2))).toEqual({
      through: "2025-12-31",
      value: 1000,
    });
  });

  it("uses the fiscal year when the prior-year period is missing", () => {
    const rows = revenueRows.filter((row) => row.end !== "2025-09-30");
    expect(trailingTwelveMonths(rows)).toEqual({
      through: "2025-12-31",
      value: 1000,
    });
  });

  it("matches 52/53-week years within 10 days", () => {
    const rows = [
      period("2025-01-01", "2025-12-31", 1000, "10-K"),
      period("2025-01-01", "2025-10-04", 700),
      period("2026-01-01", "2026-09-30", 900),
    ];
    expect(trailingTwelveMonths(rows)?.value).toBe(1200);
  });

  it("takes the later filing of a restated period and skips rows without a form", () => {
    const rows: XbrlRow[] = [
      { end: "2025-12-31", filed: "2026-12-01", start: "2025-01-01", val: 5 },
      period("2025-01-01", "2025-12-31", 900, "10-K", "2026-02-20"),
      period("2025-01-01", "2025-12-31", 950, "10-K", "2026-11-01"),
      { end: "2025-12-31", form: "10-K", start: "2025-01-01", val: 1 },
      { end: "2025-12-31", form: "10-K", start: "2025-01-01", val: 2 },
    ];
    expect(trailingTwelveMonths(rows)?.value).toBe(950);
  });

  it("has no value without an annual report", () => {
    expect(trailingTwelveMonths(revenueRows.slice(2))).toBeUndefined();
    expect(trailingTwelveMonths([instant("2026-09-30", 5)])).toBeUndefined();
  });
});

describe("valuationFactsFromCompanyFacts", () => {
  it("reads TTM revenue and net income, and equity and long-term debt at one date", () => {
    const result = valuationFactsFromCompanyFacts(
      facts({
        LongTermDebtNoncurrent: [
          instant("2026-09-30", 200),
          instant("2025-12-31", 260),
        ],
        NetIncomeLoss: [
          period("2025-01-01", "2025-12-31", 100, "10-K"),
          period("2025-01-01", "2025-09-30", 70),
          period("2026-01-01", "2026-09-30", 90),
        ],
        Revenues: revenueRows,
        StockholdersEquity: [
          instant("2026-09-30", 500),
          instant("2025-12-31", 450),
        ],
      })
    );
    expect(result).toEqual({
      balanceDate: "2026-09-30",
      equity: 500,
      longTermDebt: 200,
      longTermDebtReported: true,
      netIncomeTtm: { through: "2026-09-30", value: 120 },
      revenueTtm: { through: "2026-09-30", value: 1150 },
    });
  });

  it("takes the newest equity across the equity tags", () => {
    const newer = valuationFactsFromCompanyFacts(
      facts({
        StockholdersEquity: [instant("2026-06-30", 400)],
        StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest:
          [instant("2026-09-30", 420)],
      })
    );
    expect(newer).toMatchObject({ balanceDate: "2026-09-30", equity: 420 });
    const older = valuationFactsFromCompanyFacts(
      facts({
        StockholdersEquity: [instant("2026-09-30", 400)],
        StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest:
          [instant("2026-06-30", 420)],
      })
    );
    expect(older).toMatchObject({ balanceDate: "2026-09-30", equity: 400 });
  });

  it("leaves net income out when it ends on another date than revenue", () => {
    const result = valuationFactsFromCompanyFacts(
      facts({
        NetIncomeLoss: [period("2024-01-01", "2024-12-31", 50, "10-K")],
        Revenues: revenueRows,
      })
    );
    expect(result.netIncomeTtm).toBeUndefined();
  });

  it("picks the revenue tag with the newest period", () => {
    const result = valuationFactsFromCompanyFacts(
      facts({
        RevenueFromContractWithCustomerExcludingAssessedTax: revenueRows,
        Revenues: [period("2023-01-01", "2023-12-31", 10, "10-K")],
      })
    );
    expect(result).toEqual({
      revenueTtm: { through: "2026-09-30", value: 1150 },
    });
  });

  it("counts debt as 0 when the filer never reported a debt tag", () => {
    const result = valuationFactsFromCompanyFacts(
      facts({ StockholdersEquity: [instant("2026-09-30", 500)] })
    );
    expect(result).toMatchObject({
      longTermDebt: 0,
      longTermDebtReported: false,
    });
  });

  it("leaves debt unknown when a debt tag was reported in the 400 days before but not at the date", () => {
    const result = valuationFactsFromCompanyFacts(
      facts({
        LongTermDebtNoncurrent: [instant("2026-06-30", 40)],
        StockholdersEquity: [instant("2026-09-30", 500)],
      })
    );
    expect(result).toMatchObject({ longTermDebtReported: false });
    expect(result.longTermDebt).toBeUndefined();
  });

  it("counts debt last reported over 400 days before as paid off", () => {
    const result = valuationFactsFromCompanyFacts(
      facts({
        LongTermDebtNoncurrent: [instant("2025-03-31", 40)],
        StockholdersEquity: [instant("2026-09-30", 500)],
      })
    );
    expect(result).toMatchObject({
      longTermDebt: 0,
      longTermDebtReported: false,
    });
  });

  it("takes the largest other debt tag at the date, never a sum of overlapping tags", () => {
    const result = valuationFactsFromCompanyFacts(
      facts({
        LongTermLineOfCredit: [instant("2026-09-30", 500)],
        SeniorNotes: [instant("2026-09-30", 150)],
        StockholdersEquity: [instant("2026-09-30", 500)],
      })
    );
    expect(result).toMatchObject({
      longTermDebt: 500,
      longTermDebtReported: true,
    });
  });

  it("counts long-term debt as 0 when all debt at the date is current", () => {
    const result = valuationFactsFromCompanyFacts(
      facts({
        LongTermDebtCurrent: [instant("2026-09-30", 560)],
        LongTermDebtNoncurrent: [instant("2026-06-30", 550)],
        StockholdersEquity: [instant("2026-09-30", 500)],
      })
    );
    expect(result).toMatchObject({
      longTermDebt: 0,
      longTermDebtReported: true,
    });
  });

  it("falls back to total long-term debt at the balance date", () => {
    const result = valuationFactsFromCompanyFacts(
      facts({
        LongTermDebt: [instant("2026-09-30", 300)],
        StockholdersEquity: [instant("2026-09-30", 500)],
      })
    );
    expect(result).toMatchObject({
      longTermDebt: 300,
      longTermDebtReported: true,
    });
  });

  it("reads nothing from an empty document", () => {
    expect(valuationFactsFromCompanyFacts({ facts: {} })).toEqual({});
  });
});

// Market cap = 10 x 100 = 1000 in every case below.
const base: ValuationInput = {
  equity: 400,
  longTermDebt: 100,
  netIncomeTtm: 50,
  price: 10,
  revenueTtm: 1000,
  sharesOutstanding: 100,
};

const statuses = (input: ValuationInput) =>
  classifyValuation(input).rules.map((rule) => `${rule.id}:${rule.status}`);

describe("classifyValuation", () => {
  it("puts a cheap, low-debt, profitable name in the full list", () => {
    const result = classifyValuation(base);
    expect(result).toMatchObject({
      list: "full",
      marketCap: 1000,
      underFiveBillion: true,
    });
    expect(result.rules).toEqual([
      { id: "priceToSales", limit: 2, status: "pass", value: 1 },
      { id: "longTermDebtToEquity", limit: 0.5, status: "pass", value: 0.25 },
      { id: "netMargin", limit: 0, status: "pass", value: 0.05 },
      { id: "priceToBook", limit: 5, status: "pass", value: 2.5 },
    ]);
  });

  it("uses a market cap from the data source over price x shares", () => {
    const result = classifyValuation({ ...base, marketCap: 500 });
    expect(result.marketCap).toBe(500);
    expect(result.rules[0]).toMatchObject({ status: "pass", value: 0.5 });
    expect(
      classifyValuation({ ...base, marketCap: Number.NaN }).marketCap
    ).toBe(1000);
  });

  it("puts a P/S pass with a failed rule in the wide list (indebted retailer shape)", () => {
    expect(classifyValuation({ ...base, longTermDebt: 400 }).list).toBe("wide");
  });

  it("puts a P/S fail in the outside list (premium beverage shape)", () => {
    const result = classifyValuation({ ...base, revenueTtm: 200 });
    expect(result.list).toBe("outside");
    expect(result.rules[0]).toMatchObject({ status: "fail", value: 5 });
  });

  it("fails a value equal to its limit", () => {
    expect(statuses({ ...base, revenueTtm: 500 })[0]).toBe("priceToSales:fail");
    expect(
      statuses({ ...base, equity: 200, longTermDebt: 200, netIncomeTtm: 0 })
    ).toEqual([
      "priceToSales:pass",
      "longTermDebtToEquity:fail",
      "netMargin:fail",
      "priceToBook:fail",
    ]);
  });

  it("fails P/B and debt/equity on negative or zero equity", () => {
    for (const equity of [-50, 0]) {
      const result = classifyValuation({ ...base, equity });
      expect(result.list).toBe("wide");
      expect(statuses({ ...base, equity }).slice(1)).toEqual([
        "longTermDebtToEquity:fail",
        "netMargin:pass",
        "priceToBook:fail",
      ]);
    }
  });

  it("is unknown when P/S is unknown, even with a failed rule", () => {
    expect(classifyValuation({ ...base, price: null }).list).toBe("undecided");
    expect(
      classifyValuation({ ...base, netIncomeTtm: -5, revenueTtm: null }).list
    ).toBe("undecided");
    expect(classifyValuation({ ...base, revenueTtm: -1 }).list).toBe(
      "undecided"
    );
  });

  it("is unknown when P/S passes and no rule fails but one is unknown", () => {
    const result = classifyValuation({ ...base, longTermDebt: null });
    expect(result.list).toBe("undecided");
    expect(result.rules[1]).toMatchObject({ status: "noData", value: null });
  });

  it("has no market cap or size tag without price or shares", () => {
    expect(classifyValuation({})).toMatchObject({
      list: "undecided",
      marketCap: null,
      underFiveBillion: null,
    });
  });

  it("tags names at or above $5B", () => {
    expect(
      classifyValuation({ ...base, sharesOutstanding: 5e8 }).underFiveBillion
    ).toBe(false);
  });
});
