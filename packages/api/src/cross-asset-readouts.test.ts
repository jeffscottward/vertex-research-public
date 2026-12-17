import type { MarketDailyColumns } from "@darkfactory/db/server";
import { describe, expect, it } from "vitest";

import { CrossAssetOutputSchema } from "./contracts/cross-asset.ts";
import {
  btcGoldReadout,
  CROSS_ASSET_INPUT_IDS,
  CROSS_ASSET_USO_SCAN_IDS,
  computeCrossAssetReadouts,
  finishedWeeks,
  hgxPeakReadout,
  kwebDxyReadout,
  spxDbcReadout,
  spxHgxReadout,
  unavailableCrossAssetReadouts,
  usoScanReadout,
} from "./cross-asset-readouts.ts";

const DAY = 86_400_000;
const shift = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY)
    .toISOString()
    .slice(0, 10);
const weekday = (date: string): number =>
  new Date(`${date}T00:00:00Z`).getUTCDay();

type Row = Readonly<{
  date: string;
  close: number;
  open?: number | null;
  high?: number | null;
  low?: number | null;
}>;

const columns = (rows: readonly Row[]): MarketDailyColumns => ({
  adjClose: rows.map(() => null),
  close: rows.map((row) => row.close),
  dates: rows.map((row) => row.date),
  high: rows.map((row) => row.high ?? null),
  low: rows.map((row) => row.low ?? null),
  open: rows.map((row) => row.open ?? null),
});

/** Weekday rows (or every day) from `from` to `to`, close = value(index, date). */
const daily = (
  from: string,
  to: string,
  value: (index: number, date: string) => number,
  everyDay = false
): Row[] => {
  const rows: Row[] = [];
  for (let date = from; date <= to; date = shift(date, 1)) {
    if (!everyDay && (weekday(date) === 0 || weekday(date) === 6)) continue;
    rows.push({ close: value(rows.length, date), date });
  }
  return rows;
};

/** One close per day, constant within each Monday-Sunday week: weekly(weekIndex). */
const byWeek = (
  from: string,
  to: string,
  weekly: (week: number) => number,
  everyDay = false
): Row[] =>
  daily(
    from,
    to,
    (_index, date) =>
      weekly(
        Math.floor(
          (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
            (7 * DAY)
        )
      ),
    everyDay
  );

// asOf is a Monday, so the newest finished week is the one before it.
const AS_OF = "2026-12-14";
const START = "2025-06-02"; // a Monday

describe("finishedWeeks", () => {
  it("drops the current week and a newest week without its last expected day", () => {
    const rows = daily("2026-11-23", "2026-12-15", () => 1);
    expect(finishedWeeks(columns(rows), AS_OF, 5).map((w) => w.week)).toEqual([
      "2026-11-23",
      "2026-11-30",
      "2026-12-07",
    ]);
    // BTC: the week of 12-07 needs its Sunday (12-13) row.
    const btc = daily("2026-11-30", "2026-12-12", () => 1, true);
    expect(finishedWeeks(columns(btc), AS_OF, 0).map((w) => w.week)).toEqual([
      "2026-11-30",
    ]);
    // A holiday Friday: the week counts once a later week has a row.
    const holiday = [
      { close: 1, date: "2026-11-26" },
      { close: 2, date: "2026-11-30" },
    ];
    expect(finishedWeeks(columns(holiday), AS_OF, 5)).toEqual([
      { close: 1, week: "2026-11-23" },
    ]);
  });
});

describe("btcGoldReadout (#7)", () => {
  const gold = columns(daily(START, "2026-12-11", () => 2));
  // BTC weekly: rise, a fall (down-cross), then a sharp rise in the newest week (up-cross).
  const btcWeekly = (week: number): number => {
    if (week < 70) return 100 + week;
    if (week < 79) return 120 - 5 * (week - 70);
    return 200;
  };
  const btcRows = byWeek(START, "2026-12-13", btcWeekly, true).map((row) => ({
    ...row,
    low: row.date === "2026-10-20" ? null : row.close - 1,
  }));

  it("finds the up-cross, the last down-cross and its low", () => {
    const out = btcGoldReadout(
      new Map([
        ["BTC-USD", columns(btcRows)],
        ["GC=F", gold],
      ]),
      AS_OF
    );
    expect(out.status).toBe("ok");
    expect(out.week).toBe("2026-12-07");
    expect(out.cross).toBe("up");
    expect(out.side).toBe("above");
    expect(out.ratio).toBe(100);
    expect(out.roc4).toBeGreaterThan(0);
    expect(out.previousRoc4).toBeLessThanOrEqual(0);
    expect(out.lastDownCross?.week).toBeDefined();
    expect(out.lastDownCross?.lowBroken).toBe(true);
    expect(out.grade).toBe("not supported");
    expect(out.inputs).toEqual([
      { id: "BTC-USD", lastDate: "2026-12-13" },
      { id: "GC=F", lastDate: "2026-12-11" },
    ]);
    expect(out.stale).toBe(false);
  });

  it("reports a down-cross with an unbroken low and no cross", () => {
    const falling = byWeek(
      START,
      "2026-12-13",
      (week) => (week < 70 ? 100 + week : 160 - 10 * (week - 70)),
      true
    );
    const down = btcGoldReadout(
      new Map([
        ["BTC-USD", columns(falling)],
        ["GC=F", gold],
      ]),
      AS_OF
    );
    expect(down.side).toBe("below");
    expect(down.cross).toBeNull();
    expect(down.lastDownCross?.lowBroken).toBe(true);
    const flat = byWeek(
      START,
      "2026-12-13",
      (week) => (week < 79 ? 100 + week : 50),
      true
    );
    const once = btcGoldReadout(
      new Map([
        ["BTC-USD", columns(flat)],
        ["GC=F", gold],
      ]),
      AS_OF
    );
    expect(once.cross).toBe("down");
    expect(once.lastDownCross).toEqual({
      btcLow: 50,
      lowBroken: false,
      week: "2026-12-07",
    });
    const rising = byWeek(START, "2026-12-13", (week) => 100 + week, true);
    const none = btcGoldReadout(
      new Map([
        ["BTC-USD", columns(rising)],
        ["GC=F", gold],
      ]),
      AS_OF
    );
    expect(none.lastDownCross).toBeNull();
    expect(none.cross).toBeNull();
  });

  it("is unavailable without inputs or enough weeks", () => {
    expect(btcGoldReadout(new Map(), AS_OF)).toMatchObject({
      reason: "BTC-USD, GC=F not stored",
      roc4: null,
      stale: false,
      status: "insufficient_data",
    });
    const current = columns(daily("2026-12-14", "2026-12-14", () => 1, true));
    expect(
      btcGoldReadout(
        new Map([
          ["BTC-USD", current],
          ["GC=F", current],
        ]),
        AS_OF
      ).reason
    ).toBe("no finished paired week");
    const short = columns(daily("2026-11-23", "2026-12-13", () => 1, true));
    expect(
      btcGoldReadout(
        new Map([
          ["BTC-USD", short],
          ["GC=F", gold],
        ]),
        AS_OF
      ).reason
    ).toBe("fewer than 6 consecutive paired weeks");
  });
});

describe("spxHgxReadout (#9)", () => {
  const up = columns(byWeek(START, "2026-12-11", (week) => 100 + week));

  it("counts the weeks below zero up to the cap", () => {
    const down = columns(
      byWeek(START, "2026-12-11", (week) => 500 - week).filter(
        (row) => !row.date.startsWith("2025-06")
      )
    );
    const out = spxHgxReadout(
      new Map([
        ["SPX", up],
        ["HGX", down],
      ]),
      AS_OF
    );
    expect(out).toMatchObject({
      correlation: -1,
      previousCorrelation: -1,
      status: "ok",
      weeksBelowZero: 52,
    });
    expect(out.week).toBe("2026-12-07");
    expect(out.grade).toBe("weak");
  });

  it("stops the streak at a positive or undefined correlation", () => {
    const vShape = columns(
      byWeek(START, "2026-12-11", (week) =>
        week < 70 ? 100 + week : 300 - week
      )
    );
    expect(
      spxHgxReadout(
        new Map([
          ["SPX", up],
          ["HGX", vShape],
        ]),
        AS_OF
      ).weeksBelowZero
    ).toBeGreaterThan(0);
    const flatThenDown = columns(
      byWeek(START, "2026-12-11", (week) => (week < 70 ? 100 : 169 - week))
    );
    const out = spxHgxReadout(
      new Map([
        ["SPX", up],
        ["HGX", flatThenDown],
      ]),
      AS_OF
    );
    expect(out.weeksBelowZero).toBe(10);
    const same = spxHgxReadout(
      new Map([
        ["SPX", up],
        ["HGX", up],
      ]),
      AS_OF
    );
    expect(same).toMatchObject({ correlation: 1, weeksBelowZero: 0 });
  });

  it("is unavailable when inputs, weeks or variance are missing", () => {
    expect(spxHgxReadout(new Map([["SPX", up]]), AS_OF).reason).toBe(
      "HGX not stored"
    );
    const short = columns(daily("2026-11-02", "2026-12-11", (index) => index));
    expect(
      spxHgxReadout(
        new Map([
          ["SPX", short],
          ["HGX", short],
        ]),
        AS_OF
      ).reason
    ).toBe("fewer than 11 paired weeks");
    const current = columns(daily("2026-12-14", "2026-12-14", () => 1));
    expect(
      spxHgxReadout(
        new Map([
          ["SPX", current],
          ["HGX", current],
        ]),
        AS_OF
      ).reason
    ).toBe("fewer than 11 paired weeks");
    const flat = columns(daily(START, "2026-12-11", () => 5));
    expect(
      spxHgxReadout(
        new Map([
          ["SPX", flat],
          ["HGX", up],
        ]),
        AS_OF
      ).reason
    ).toBe("zero variance in the correlation window");
  });
});

describe("hgxPeakReadout (#10)", () => {
  const hgxRows = daily("2021-01-04", "2026-12-11", (index) =>
    index < 1000 ? 100 + index : 1100 - (index - 1000) / 2
  );
  const spxRows = daily("2021-01-04", "2026-12-11", (index) => 1000 + index);

  it("measures the drawdown from the 5-year peak and the SPX change since", () => {
    const out = hgxPeakReadout(
      new Map([
        ["HGX", columns(hgxRows)],
        ["SPX", columns(spxRows)],
      ]),
      AS_OF
    );
    const peak = hgxRows[1000] as Row;
    expect(out).toMatchObject({
      peakClose: 1100,
      peakDate: peak.date,
      status: "ok",
      tradingDaysSincePeak: hgxRows.length - 1001,
    });
    expect(out.hgxChangePct).toBeLessThan(0);
    expect(out.spxChangePct).toBeGreaterThan(0);
  });

  it("is unavailable without inputs, rows or an SPX close before the peak", () => {
    expect(hgxPeakReadout(new Map(), AS_OF).reason).toBe("HGX, SPX not stored");
    const old = columns(daily("2015-01-05", "2016-01-05", () => 1));
    expect(
      hgxPeakReadout(
        new Map([
          ["HGX", old],
          ["SPX", old],
        ]),
        AS_OF
      ).reason
    ).toBe("fewer than 1000 HGX rows in 5 years");
    const lateSpx = columns(daily("2026-01-05", "2026-12-11", () => 1));
    expect(
      hgxPeakReadout(
        new Map([
          ["HGX", columns(hgxRows)],
          ["SPX", lateSpx],
        ]),
        AS_OF
      ).reason
    ).toBe("no SPX close on or before the HGX peak");
  });
});

describe("usoScanReadout (#11)", () => {
  const from = "2026-10-01";
  const uso = daily(from, "2026-12-11", (index) => 50 + index);

  it("sorts correlations lowest first, nulls last, and flags <= -0.75", () => {
    const series = new Map<string, MarketDailyColumns>([["USO", columns(uso)]]);
    series.set(
      "SOXX",
      columns(daily(from, "2026-12-11", (index) => 500 - index))
    );
    series.set(
      "JETS",
      columns(daily(from, "2026-12-11", (index) => 20 + index))
    );
    series.set(
      "XLE",
      columns(daily(from, "2026-12-11", (index) => 80 + (index % 3)))
    );
    series.set("XLK", columns(daily(from, "2026-12-11", () => 7)));
    series.set(
      "XLB",
      columns(daily("2026-12-01", "2026-12-11", (index) => index))
    );
    const out = usoScanReadout(series, AS_OF);
    expect(out.status).toBe("ok");
    expect(out.date).toBe("2026-12-11");
    expect(out.rows[0]).toEqual({ correlation: -1, flagged: true, id: "SOXX" });
    expect(out.rows[2]).toEqual({ correlation: 1, flagged: false, id: "JETS" });
    expect(out.rows.slice(3).every((row) => row.correlation === null)).toBe(
      true
    );
    expect(out.rows).toHaveLength(CROSS_ASSET_USO_SCAN_IDS.length);
    expect(out.flaggedCount).toBe(1);
  });

  it("is unavailable without 20 USO rows", () => {
    expect(usoScanReadout(new Map(), AS_OF)).toMatchObject({
      reason: "USO has fewer than 20 rows",
      rows: [],
    });
  });
});

describe("kwebDxyReadout (#12)", () => {
  const from = "2026-08-03";
  const kwebRows = (last: Row): Row[] => [
    ...daily(from, "2026-12-10", (index) => 40 - index / 10).map((row) => ({
      ...row,
      low: row.close - 0.5,
      open: row.close,
    })),
    last,
  ];
  const dxyRows = (last: Row): Row[] => [
    ...daily(from, "2026-12-10", (index) => 95 + index / 20).map((row) => ({
      ...row,
      high: row.close + 0.1,
    })),
    last,
  ];

  it("flags the full setup", () => {
    const kweb = columns(
      kwebRows({ close: 31, date: "2026-12-11", low: 20, open: 30 })
    );
    const dxy = columns(
      dxyRows({ close: 99.5, date: "2026-12-11", high: null }).filter(
        (row) => row.date !== "2026-08-04"
      )
    );
    const out = kwebDxyReadout(
      new Map([
        ["KWEB", kweb],
        ["DXY", dxy],
      ]),
      AS_OF
    );
    expect(out).toMatchObject({
      date: "2026-12-11",
      dxyDown: true,
      dxyStretched: true,
      kwebBullishReversal: true,
      kwebNewLow: true,
      setup: true,
      status: "ok",
    });
    expect(out.correlation60).toBeLessThan(0);
    expect(out.dxyChange20Pct).toBeGreaterThan(0);
  });

  it("clears flags without an open, a low or a stretch", () => {
    const kweb = columns(
      kwebRows({ close: 45, date: "2026-12-11", low: null, open: null })
    );
    const dxy = columns(dxyRows({ close: 90, date: "2026-12-11" }));
    const out = kwebDxyReadout(
      new Map([
        ["KWEB", kweb],
        ["DXY", dxy],
      ]),
      AS_OF
    );
    expect(out).toMatchObject({
      dxyDown: true,
      dxyStretched: false,
      kwebBullishReversal: false,
      kwebNewLow: false,
      setup: false,
    });
    const flat = columns(daily(from, "2026-12-11", () => 1));
    const constant = kwebDxyReadout(
      new Map([
        ["KWEB", flat],
        ["DXY", flat],
      ]),
      AS_OF
    );
    expect(constant).toMatchObject({
      correlation20: null,
      correlation60: null,
      dxyDown: false,
    });
  });

  it("is unavailable without inputs or 61 shared dates", () => {
    expect(kwebDxyReadout(new Map(), AS_OF).reason).toBe(
      "KWEB, DXY not stored"
    );
    const short = columns(daily("2026-11-02", "2026-12-11", () => 1));
    expect(
      kwebDxyReadout(
        new Map([
          ["KWEB", short],
          ["DXY", short],
        ]),
        AS_OF
      ).reason
    ).toBe("fewer than 61 shared dates");
  });
});

describe("spxDbcReadout (#13)", () => {
  const spx = byWeek(
    "2011-12-26",
    "2026-12-11",
    (week) => 1000 * 1.002 ** week
  );
  const dbc = byWeek("2011-12-26", "2026-12-11", () => 10);

  it("measures the distance from the 2012-2021 line", () => {
    const out = spxDbcReadout(
      new Map([
        ["SPX", columns(spx)],
        ["DBC", columns(dbc)],
      ]),
      AS_OF
    );
    expect(out.status).toBe("ok");
    expect(out.week).toBe("2026-12-07");
    expect(Math.abs(out.distancePct ?? 99)).toBeLessThan(0.01);
    expect(out.side).toBe("above");
    expect(out.change52wPct).toBeCloseTo(100 * (1.002 ** 52 - 1), 2);
    const dropped = [
      ...spx.slice(0, -20).filter((row) => !row.date.startsWith("2025-12")),
      ...spx.slice(-20).map((row) => ({ ...row, close: row.close / 2 })),
    ];
    const below = spxDbcReadout(
      new Map([
        ["SPX", columns(dropped)],
        ["DBC", columns(dbc)],
      ]),
      AS_OF
    );
    expect(below.side).toBe("below");
    expect(below.change52wPct).toBeNull();
  });

  it("is unavailable without inputs or 400 fit weeks", () => {
    expect(spxDbcReadout(new Map(), AS_OF).reason).toBe("SPX, DBC not stored");
    const late = columns(daily("2020-01-06", "2026-12-11", () => 1));
    expect(
      spxDbcReadout(
        new Map([
          ["SPX", late],
          ["DBC", late],
        ]),
        AS_OF
      ).reason
    ).toBe("fewer than 400 paired weeks in 2012-2021");
  });
});

describe("computeCrossAssetReadouts", () => {
  it("returns six schema-valid readouts and marks stale inputs", () => {
    const old = columns(daily("2026-11-02", "2026-12-04", () => 1));
    const out = computeCrossAssetReadouts(new Map([["USO", old]]), AS_OF);
    expect(CrossAssetOutputSchema.parse(out)).toEqual(out);
    expect(out.usoScan.stale).toBe(true);
    expect(out.btcGold.status).toBe("insufficient_data");
    expect(CROSS_ASSET_INPUT_IDS).toHaveLength(21);
  });

  it("gives every readout the same reason when storage fails", () => {
    const out = unavailableCrossAssetReadouts(
      AS_OF,
      "Missing: daily price series read failed."
    );
    expect(CrossAssetOutputSchema.parse(out)).toEqual(out);
    for (const key of [
      "btcGold",
      "hgxPeak",
      "kwebDxy",
      "spxDbc",
      "spxHgx",
      "usoScan",
    ] as const) {
      expect(out[key]).toMatchObject({
        reason: "Missing: daily price series read failed.",
        status: "insufficient_data",
      });
    }
  });
});
