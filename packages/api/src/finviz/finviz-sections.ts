import type { FinvizField } from "../contracts/finviz.ts";

// Groups the Finviz grid for the page. A label with no known section goes to "Other", so a new
// Finviz cell is shown without a code change.

/** Sections in page order with their labels as Finviz writes them (stock and ETF pages). */
const SECTIONS: readonly (readonly [string, readonly string[]])[] = [
  [
    "Valuation",
    [
      "Market Cap",
      "Enterprise Value",
      "P/E",
      "Forward P/E",
      "PEG",
      "P/S",
      "P/B",
      "P/C",
      "P/FCF",
      "EV/EBITDA",
      "EV/Sales",
    ],
  ],
  [
    "Estimates and targets",
    [
      "Target Price",
      "Recom",
      "EPS next Q",
      "EPS this Y",
      "EPS next Y",
      "EPS next 5Y",
      "Earnings",
      "EPS/Sales Surpr.",
    ],
  ],
  [
    "Growth",
    [
      "EPS (ttm)",
      "Income",
      "Sales",
      "EPS past 3/5Y",
      "Sales past 3/5Y",
      "EPS Y/Y TTM",
      "Sales Y/Y TTM",
      "EPS Q/Q",
      "Sales Q/Q",
    ],
  ],
  [
    "Profitability",
    ["Gross Margin", "Oper. Margin", "Profit Margin", "ROA", "ROE", "ROIC"],
  ],
  [
    "Balance sheet and dividends",
    [
      "Book/sh",
      "Cash/sh",
      "Quick Ratio",
      "Current Ratio",
      "Debt/Eq",
      "LT Debt/Eq",
      "Dividend Est.",
      "Dividend TTM",
      "Dividend Ex-Date",
      "Dividend Gr. 3/5Y",
      "Payout",
    ],
  ],
  [
    "Ownership and short interest",
    [
      "Insider Own",
      "Insider Trans",
      "Inst Own",
      "Inst Trans",
      "Shs Outstand",
      "Shs Float",
      "Short Float",
      "Short Ratio",
      "Short Interest",
    ],
  ],
  [
    "Technicals",
    [
      "SMA20",
      "SMA50",
      "SMA200",
      "RSI (14)",
      "ATR (14)",
      "Volatility",
      "Beta",
      "52W High",
      "52W Low",
    ],
  ],
  [
    "Performance",
    [
      "Perf Week",
      "Perf Month",
      "Perf Quarter",
      "Perf Half Y",
      "Perf YTD",
      "Perf Year",
      "Perf 3Y",
      "Perf 5Y",
      "Perf 10Y",
      "Return% 1Y",
      "Return% 3Y",
      "Return% 5Y",
      "Return% 10Y",
      "Return% SI",
    ],
  ],
  [
    "Trading",
    [
      "Price",
      "Prev Close",
      "Change %",
      "Volume",
      "Avg Volume",
      "Rel Volume",
      "Trades",
      "Option/Short",
    ],
  ],
  [
    "Fund",
    [
      "AUM",
      "NAV/sh",
      "Expense",
      "Total Holdings",
      "Category",
      "Sponsor",
      "Fund Family",
      "Asset Type",
      "ETF Type",
      "Index Weighting",
      "Active/Passive",
      "Inverse/Leveraged",
      "Sector/Theme",
      "Region",
      "Growth/Value",
      "Bond Type",
      "Average Maturity",
      "Commodity Type",
      "Quant Type",
      "ESG Type",
      "Dividend Type",
      "Structure Type",
      "Tags",
      "Flows% 1M",
      "Flows% 3M",
      "Flows% YTD",
      "Flows% 1Y",
      "Flows% 3Y",
      "Flows% 5Y",
    ],
  ],
  ["Company", ["Index", "Employees", "IPO"]],
];

const OTHER = "Other";

export type FinvizSection = Readonly<{
  title: string;
  fields: readonly FinvizField[];
}>;

/** Fields with a value, by section. Sections without a field are left out. */
export const finvizSections = (
  fields: readonly FinvizField[]
): readonly FinvizSection[] => {
  const shown = fields.filter(({ value }) => value !== "");
  const known = new Set(SECTIONS.flatMap(([, labels]) => labels));
  return [
    ...SECTIONS.map(([title, labels]) => ({
      // Two cells can share a label ("EPS next Y" is a value and a growth rate): both are kept.
      fields: labels.flatMap((label) =>
        shown.filter((field) => field.label === label)
      ),
      title,
    })),
    { fields: shown.filter(({ label }) => !known.has(label)), title: OTHER },
  ].filter((section) => section.fields.length > 0);
};
