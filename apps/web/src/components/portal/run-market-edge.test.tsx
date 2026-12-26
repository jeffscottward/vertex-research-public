import type { RunMarketEdge } from "@darkfactory/api";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  marketEdgeProblem,
  missingClosesText,
  RunMarketEdgePanel,
} from "./run-market-edge.tsx";

const ready: RunMarketEdge = {
  edge: {
    alphaPerYear: 0.021,
    beta: 0.417,
    observations: 1781,
    tStat: 1.34,
    years: 15.1,
  },
  missing: { days: 0, gaps: [], gapsTotal: 0, runDays: 1782 },
  reason: null,
  shared: { from: "2011-06-03", returns: 1781, to: "2026-07-10" },
  sourceReason: null,
  symbol: "SPY",
};
const textOf = (marketEdge: RunMarketEdge): string =>
  renderToStaticMarkup(<RunMarketEdgePanel marketEdge={marketEdge} />)
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ");

describe("RunMarketEdgePanel", () => {
  it("shows beta, alpha with t, returns and years", () => {
    const text = textOf(ready);
    expect(text).toContain("Against SPY");
    expect(text).toContain("Beta to SPY 0.42");
    expect(text).toContain("Alpha per year 2.10% (t 1.3)");
    expect(text).toContain("Returns 1,781");
    expect(text).toContain("Years 15.1");
    expect(text).toContain("midnight counts as the close of that date");
    expect(text).toContain("does not authorize a trade");
    expect(text).not.toContain("missing");
    const edge = { ...(ready.edge as NonNullable<RunMarketEdge["edge"]>) };
    expect(textOf({ ...ready, edge: { ...edge, beta: -0.001 } })).toContain(
      "Beta to SPY 0.00"
    );
  });

  it("names the dates of missing closes", () => {
    const missing = {
      days: 4,
      gaps: [
        { days: 3, from: "2020-03-02", to: "2020-03-04" },
        { days: 1, from: "2021-06-01", to: "2021-06-01" },
      ],
      gapsTotal: 2,
      runDays: 1782,
    };
    const sentence =
      "SPY closes are missing on 4 of 1,782 trading days of this run: 2020-03-02 to 2020-03-04 (3 days), 2021-06-01. These days are left out, not filled.";
    expect(textOf({ ...ready, missing })).toContain(sentence);
    expect(missingClosesText({ ...missing, gapsTotal: 3 }, "SPY")).toContain(
      "2021-06-01, and 1 more gap."
    );
    expect(missingClosesText({ ...missing, gapsTotal: 9 }, "SPY")).toContain(
      "and 7 more gaps."
    );
  });

  it("says why there is no alpha", () => {
    const none: RunMarketEdge = { ...ready, edge: null };
    expect(marketEdgeProblem(ready)).toBeNull();
    for (const [change, wording] of [
      [
        { reason: "no-benchmark", sourceReason: "The store is down." },
        "Not computed. The store is down.",
      ],
      [{ reason: "no-benchmark" }, "Not computed. No stored SPY closes."],
      [{ reason: "different-dates" }, "share fewer than 90% of their days"],
      [{ reason: "benchmark-gaps" }, "missing on more than 10%"],
      [{ reason: "no-equity" }, "has no equity curve"],
      [{ reason: "not-daily" }, "not stored once per day"],
      [{ reason: "flat" }, "The equity or SPY never moves."],
      [
        {
          reason: "too-short",
          shared: { from: "2026-01-02", returns: 39, to: "2026-03-02" },
        },
        "The run and SPY share 39 returns, 2026-01-02 to 2026-03-02. At least 60 returns and 3 years are needed.",
      ],
      [{ reason: "too-short", shared: null }, "share too few days"],
    ] as const)
      expect(textOf({ ...none, ...change })).toContain(wording);
  });
});
