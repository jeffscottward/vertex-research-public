import { describe, expect, it } from "vitest";

import {
  addFrame,
  cikFor,
  companyFactsOf,
  DURATION_TAGS,
  describePlan,
  type FactStore,
  frameUrl,
  INSTANT_TAGS,
  NO_SEC_FIELDS,
  parseCompanyTickers,
  planFrames,
  quarterRows,
  secFieldsOf,
  secUserAgent,
} from "./sec.ts";

describe("secUserAgent", () => {
  it("names Vertex Research and the configured contact", () => {
    expect(
      secUserAgent({ VERTEX_RESEARCH_CONTACT_EMAIL: " research@vertex.test " })
    ).toBe("Vertex Research research@vertex.test");
    expect(secUserAgent({})).toBe("Vertex Research owner@example.com");
    expect(
      secUserAgent({
        SEC_USER_AGENT: "Custom agent ops@vertex.test",
        VERTEX_RESEARCH_CONTACT_EMAIL: "research@vertex.test",
      })
    ).toBe("Custom agent ops@vertex.test");
  });
});

describe("company tickers", () => {
  it("maps tickers to CIKs without leading zeros; the first entry wins", () => {
    const tickers = parseCompanyTickers({
      "0": { cik_str: 90_168, ticker: "sif", title: "SIFCO INDUSTRIES INC" },
      "1": { cik_str: 1, ticker: "SIF", title: "Later duplicate" },
    });
    expect([...tickers]).toEqual([["SIF", "90168"]]);
    expect(() => parseCompanyTickers({ "0": { ticker: "SIF" } })).toThrow(
      /^SEC company_tickers changed shape \(0\.cik_str: /u
    );
  });

  it("tries the class share spellings SEC uses", () => {
    const tickers = new Map([
      ["SIF", "90168"],
      ["BRK-B", "1067983"],
      ["BF-B", "14693"],
      ["XYZ.A", "2"],
      ["ABCB", "3"],
      ["DEF", "4"],
    ]);
    expect(cikFor("SIF", tickers)).toBe("90168");
    expect(cikFor("BRK-B", tickers)).toBe("1067983");
    expect(cikFor("BF.B", tickers)).toBe("14693");
    expect(cikFor("XYZ-A", tickers)).toBe("2");
    expect(cikFor("ABC-B", tickers)).toBe("3");
    expect(cikFor("DEF-A", tickers)).toBe("4");
    expect(cikFor("NONE", tickers)).toBeNull();
  });
});

describe("planFrames", () => {
  it("reads three years of fiscal periods and the last ten quarter ends", () => {
    const plan = planFrames("2026-12-23");
    expect(plan.annual).toEqual(["CY2024", "CY2025", "CY2026"]);
    expect(plan.quarters).toHaveLength(12);
    expect(plan.quarters[0]).toBe("CY2024Q1");
    expect(plan.quarters.at(-1)).toBe("CY2026Q4");
    expect(plan.instants).toEqual([
      "CY2026Q3I",
      "CY2026Q2I",
      "CY2026Q1I",
      "CY2025Q4I",
      "CY2025Q3I",
      "CY2025Q2I",
      "CY2025Q1I",
      "CY2024Q4I",
      "CY2024Q3I",
      "CY2024Q2I",
    ]);
    expect(describePlan(plan)).toBe(
      "CY2024-CY2026, CY2024Q1-CY2026Q4, CY2024Q2I-CY2026Q3I"
    );
  });

  it("skips periods that cannot have ended yet", () => {
    const plan = planFrames("2026-02-10");
    expect(plan.annual).toEqual(["CY2024", "CY2025"]);
    expect(plan.quarters.at(-1)).toBe("CY2025Q4");
    expect(plan.instants[0]).toBe("CY2025Q4I");
    // Ten quarter ends reach into the year before the oldest duration frame.
    expect(plan.instants).toHaveLength(10);
    expect(plan.instants.at(-1)).toBe("CY2023Q3I");
  });

  it("fetches revenue and net income as durations, equity and debt as instants", () => {
    expect(DURATION_TAGS).toContain("Revenues");
    expect(DURATION_TAGS).toContain("NetIncomeLoss");
    expect(INSTANT_TAGS).toContain("StockholdersEquity");
    expect(INSTANT_TAGS).toContain("LongTermDebtNoncurrent");
    expect(frameUrl("Revenues", "CY2025Q1")).toBe(
      "https://data.sec.gov/api/xbrl/frames/us-gaap/Revenues/USD/CY2025Q1.json"
    );
  });
});

describe("addFrame", () => {
  it("keeps the facts of wanted CIKs by kind", () => {
    const store: FactStore = new Map();
    const wanted = new Set(["7", "8"]);
    expect(
      addFrame(store, wanted, "Revenues", "annual", {
        data: [
          { cik: 7, end: "2025-12-31", start: "2025-01-01", val: 100 },
          { cik: 9, end: "2025-12-31", start: "2025-01-01", val: 1 },
          { cik: 8, end: "2025-12-31", val: 5 },
        ],
      })
    ).toBe(1);
    expect(
      addFrame(store, wanted, "Revenues", "quarter", {
        data: [{ cik: 7, end: "2026-03-31", start: "2026-01-01", val: 30 }],
      })
    ).toBe(1);
    expect(
      addFrame(store, wanted, "StockholdersEquity", "instant", {
        data: [{ cik: 7, end: "2026-03-31", val: 50 }],
      })
    ).toBe(1);
    expect(store.has("8")).toBe(false);
    expect(companyFactsOf(store.get("7") ?? new Map())).toEqual({
      facts: {
        "us-gaap": {
          Revenues: {
            units: {
              USD: [
                {
                  end: "2025-12-31",
                  form: "10-K",
                  start: "2025-01-01",
                  val: 100,
                },
                {
                  end: "2026-03-31",
                  form: "10-Q",
                  start: "2026-01-01",
                  val: 30,
                },
              ],
            },
          },
          StockholdersEquity: {
            units: { USD: [{ end: "2026-03-31", val: 50 }] },
          },
        },
      },
    });
  });

  it("fails when a frame changes shape", () => {
    expect(() =>
      addFrame(new Map(), new Set(), "Revenues", "annual", { data: [{}] })
    ).toThrow(/^SEC frame Revenues changed shape \(data\.0\.cik: /u);
  });
});

describe("quarterRows", () => {
  it("chains 2 and 3 consecutive quarters into year-to-date rows", () => {
    const rows = quarterRows([
      { end: "2026-06-30", start: "2026-04-01", val: 3 },
      { end: "2026-03-31", start: "2026-01-01", val: 2 },
      { end: "2025-12-31", start: "2025-10-01", val: 1 },
      { end: "2026-09-30", start: "2026-07-01", val: 4 },
      // Overlaps the quarter before: no chain across it.
      { end: "2026-12-31", start: "2026-09-15", val: 90 },
      // Starts long after the quarter before ends.
      { end: "2027-06-30", start: "2027-04-01", val: 80 },
    ]);
    const chains = rows.filter((row) => row.val < 80);
    expect(chains).toEqual([
      { end: "2025-12-31", form: "10-Q", start: "2025-10-01", val: 1 },
      { end: "2026-03-31", form: "10-Q", start: "2025-10-01", val: 3 },
      { end: "2026-06-30", form: "10-Q", start: "2025-10-01", val: 6 },
      { end: "2026-03-31", form: "10-Q", start: "2026-01-01", val: 2 },
      { end: "2026-06-30", form: "10-Q", start: "2026-01-01", val: 5 },
      { end: "2026-09-30", form: "10-Q", start: "2026-01-01", val: 9 },
      { end: "2026-06-30", form: "10-Q", start: "2026-04-01", val: 3 },
      { end: "2026-09-30", form: "10-Q", start: "2026-04-01", val: 7 },
      { end: "2026-09-30", form: "10-Q", start: "2026-07-01", val: 4 },
    ]);
    expect(rows.filter((row) => row.val >= 80)).toEqual([
      { end: "2026-12-31", form: "10-Q", start: "2026-09-15", val: 90 },
      { end: "2027-06-30", form: "10-Q", start: "2027-04-01", val: 80 },
    ]);
  });
});

describe("secFieldsOf", () => {
  it("is all null without facts", () => {
    expect(secFieldsOf(undefined)).toBe(NO_SEC_FIELDS);
  });

  it("gives revenue without equity, and no net income for another period", () => {
    const store: FactStore = new Map();
    const wanted = new Set(["7"]);
    addFrame(store, wanted, "Revenues", "annual", {
      data: [{ cik: 7, end: "2025-12-31", start: "2025-01-01", val: 100 }],
    });
    addFrame(store, wanted, "NetIncomeLoss", "annual", {
      data: [{ cik: 7, end: "2024-12-31", start: "2024-01-01", val: 9 }],
    });
    expect(secFieldsOf(store.get("7"))).toEqual({
      ...NO_SEC_FIELDS,
      revenueTtm: 100,
      ttmThrough: "2025-12-31",
    });
  });

  it("gives equity and debt without revenue", () => {
    const store: FactStore = new Map();
    const wanted = new Set(["7"]);
    addFrame(store, wanted, "StockholdersEquity", "instant", {
      data: [{ cik: 7, end: "2026-09-30", val: 80 }],
    });
    addFrame(store, wanted, "LongTermDebtNoncurrent", "instant", {
      data: [{ cik: 7, end: "2026-09-30", val: 20 }],
    });
    expect(secFieldsOf(store.get("7"))).toEqual({
      ...NO_SEC_FIELDS,
      balanceDate: "2026-09-30",
      equity: 80,
      longTermDebt: 20,
      longTermDebtReported: true,
    });
  });

  it("leaves debt unknown when a debt tag was reported recently but not at the balance date", () => {
    const store: FactStore = new Map();
    const wanted = new Set(["7"]);
    addFrame(store, wanted, "StockholdersEquity", "instant", {
      data: [{ cik: 7, end: "2026-09-30", val: 80 }],
    });
    addFrame(store, wanted, "LongTermDebtNoncurrent", "instant", {
      data: [{ cik: 7, end: "2026-06-30", val: 20 }],
    });
    expect(secFieldsOf(store.get("7"))).toMatchObject({
      longTermDebt: null,
      longTermDebtReported: false,
    });
  });
});
