import { describe, expect, it } from "vitest";

import {
  MarketReadoutsGetOutputSchema,
  type SpyGammaFlip,
} from "./contracts/market-readouts.ts";
import {
  computeMarketReadouts,
  type DailyCloses,
  isStale,
  ndxCorrectionsReadout,
  postMidtermReadout,
  qqqIvHvReadout,
  santaClausReadout,
  santaWindow,
  spyTrendReadout,
  zigzagTops,
} from "./market-readouts.ts";
import { isNyseTradingDay, isoDayOf, utcDayOfIso } from "./nyse-calendar.ts";

/** NYSE sessions from `from` to `to`, both inside. */
const sessions = (from: string, to: string): string[] => {
  const days: string[] = [];
  for (let day = utcDayOfIso(from); day <= utcDayOfIso(to); day += 1)
    if (isNyseTradingDay(day)) days.push(isoDayOf(day));
  return days;
};

/** Closes on NYSE sessions from `from` to `to`, valued by `value(date, index)`. */
const series = (
  from: string,
  to: string,
  value: (date: string, index: number) => number
): DailyCloses => {
  const dates = sessions(from, to);
  return { close: dates.map(value), dates };
};

const flip: SpyGammaFlip = {
  asOf: "2026-12-11T21:00:00.000Z",
  flip: 580,
  reason: null,
  spot: 590,
  spotVsFlip: "above",
  stale: false,
};

describe("isStale", () => {
  it("counts in NYSE sessions before today", () => {
    // Monday 2026-12-14: the previous session is Friday 2026-12-11.
    expect(isStale("2026-12-11", "2026-12-14")).toBe(false);
    expect(isStale("2026-12-14", "2026-12-14")).toBe(false);
    expect(isStale("2026-12-10", "2026-12-14")).toBe(true);
    expect(isStale(null, "2026-12-14")).toBe(true);
  });
});

describe("qqqIvHvReadout (#5)", () => {
  // Alternating +1% / -1% moves: realized volatility near 16.2% (annualized, percent).
  const qqq = series("2026-10-01", "2026-12-11", (_date, index) =>
    index % 2 === 0 ? 500 : 505
  );
  const vxnAt = (level: number): DailyCloses => ({
    close: qqq.dates.map(() => level),
    dates: qqq.dates,
  });

  it("compares VXN with QQQ 21-day realized volatility against 0.65", () => {
    const below = qqqIvHvReadout(vxnAt(9), qqq, "2026-12-14");
    expect(below).toMatchObject({
      asOf: "2026-12-11",
      grade: "not_supported",
      reason: null,
      stale: false,
      state: "below_threshold",
      threshold: 0.65,
      vxn: 9,
    });
    // 21 returns of +-r (one sign once more): mean r / 21, sample variance r^2 (21 - 1/21) / 20.
    const r = Math.log(505 / 500);
    const expected =
      Math.sqrt((r * r * (21 - 1 / 21)) / 20) * Math.sqrt(252) * 100;
    expect(below.realizedVol).toBeCloseTo(expected, 9);
    expect(below.ratio).toBeCloseTo(9 / (below.realizedVol as number), 9);

    const above = qqqIvHvReadout(vxnAt(30), qqq, "2026-12-14");
    expect(above.state).toBe("at_or_above");
    expect(above.ratio).toBeGreaterThan(0.65);
  });

  it("uses the newest date both series have", () => {
    const vxn: DailyCloses = {
      close: [20, 20],
      dates: [qqq.dates.at(-3) as string, qqq.dates.at(-2) as string],
    };
    const readout = qqqIvHvReadout(vxn, qqq, "2026-12-14");
    expect(readout.asOf).toBe(qqq.dates.at(-2));
    expect(readout.state).toBe("at_or_above");
  });

  it("is unavailable without inputs, a common date or enough closes", () => {
    const empty: DailyCloses = { close: [], dates: [] };
    expect(qqqIvHvReadout(null, qqq, "2026-12-14")).toMatchObject({
      reason: "No stored VXN closes.",
      stale: true,
      state: "unavailable",
    });
    expect(qqqIvHvReadout(empty, qqq, "2026-12-14").reason).toBe(
      "No stored VXN closes."
    );
    expect(qqqIvHvReadout(vxnAt(20), null, "2026-12-14").reason).toBe(
      "No stored QQQ closes."
    );
    expect(qqqIvHvReadout(vxnAt(20), empty, "2026-12-14").reason).toBe(
      "No stored QQQ closes."
    );
    expect(
      qqqIvHvReadout({ close: [20], dates: ["2020-01-02"] }, qqq, "2026-12-14")
        .reason
    ).toBe("VXN and QQQ have no close on the same date.");
    const short: DailyCloses = {
      close: qqq.close.slice(-10),
      dates: qqq.dates.slice(-10),
    };
    expect(qqqIvHvReadout(vxnAt(20), short, "2026-12-14")).toMatchObject({
      asOf: "2026-12-11",
      reason: "Fewer than 22 QQQ closes up to 2026-12-11.",
      state: "unavailable",
    });
    const withZero: DailyCloses = {
      close: qqq.close.map((close, index) =>
        index === qqq.close.length - 3 ? 0 : close
      ),
      dates: qqq.dates,
    };
    expect(qqqIvHvReadout(vxnAt(20), withZero, "2026-12-14").state).toBe(
      "unavailable"
    );
    const flat = series("2026-10-01", "2026-12-11", () => 500);
    expect(qqqIvHvReadout(vxnAt(20), flat, "2026-12-14").reason).toBe(
      "QQQ realized volatility is zero or has a non-positive close up to 2026-12-11."
    );
  });
});

describe("santaWindow", () => {
  it("takes the session before the last five December sessions and the second January session", () => {
    // 25 Dec 2026 and 1 Jan 2027 are Fridays and holidays.
    expect(santaWindow(2026)).toEqual({
      anchorDate: "2026-12-23",
      endDate: "2027-01-05",
      firstDate: "2026-12-24",
    });
    expect(santaWindow(2024)).toEqual({
      anchorDate: "2024-12-23",
      endDate: "2025-01-03",
      firstDate: "2024-12-24",
    });
  });
});

describe("santaClausReadout (#23)", () => {
  const rising = (to: string) =>
    series("2026-11-02", to, (_date, index) => 600 + index);

  it("is upcoming in December before the first window day", () => {
    expect(santaClausReadout(rising("2026-12-11"), "2026-12-14")).toEqual({
      anchorDate: "2026-12-23",
      asOf: "2026-12-11",
      endDate: "2027-01-05",
      firstDate: "2026-12-24",
      grade: "strong",
      reason: null,
      result: null,
      returnPct: null,
      season: 2026,
      stale: false,
      state: "upcoming",
      warningGrade: "not_supported",
    });
  });

  it("is open inside the window, with the return so far", () => {
    const spy = rising("2026-12-29");
    const anchor = spy.close[spy.dates.indexOf("2026-12-23")] as number;
    const readout = santaClausReadout(spy, "2026-12-29");
    expect(readout.state).toBe("open");
    expect(readout.returnPct).toBeCloseTo(
      (spy.close.at(-1) as number) / anchor - 1,
      12
    );
  });

  it("is closed from the end day, as a rally or no rally", () => {
    const up = rising("2027-01-05");
    const closed = santaClausReadout(up, "2027-01-05");
    expect(closed).toMatchObject({
      result: "rally",
      season: 2026,
      state: "closed",
    });
    const down = series("2026-11-02", "2027-01-08", (_d, index) => 700 - index);
    expect(santaClausReadout(down, "2027-03-02")).toMatchObject({
      result: "no_rally",
      stale: true,
      state: "closed",
    });
  });

  it("is unavailable without closes or without the anchor or end close", () => {
    expect(santaClausReadout(null, "2026-12-14")).toMatchObject({
      asOf: null,
      reason: "No stored SPY closes.",
      state: "unavailable",
    });
    expect(
      santaClausReadout({ close: [], dates: [] }, "2026-12-14").state
    ).toBe("unavailable");
    const noAnchor = series("2026-12-24", "2026-12-29", () => 600);
    expect(santaClausReadout(noAnchor, "2026-12-29").reason).toBe(
      "No stored SPY close on 2026-12-23."
    );
    const full = rising("2027-01-08");
    const noEnd: DailyCloses = {
      close: full.close.filter((_c, i) => full.dates[i] !== "2027-01-05"),
      dates: full.dates.filter((date) => date !== "2027-01-05"),
    };
    expect(santaClausReadout(noEnd, "2027-01-08").reason).toBe(
      "No stored SPY close on 2027-01-05."
    );
  });
});

describe("postMidtermReadout (#24)", () => {
  const spyTo = (to: string) =>
    series("2026-09-01", to, (_date, index) => 600 + index);

  it("is active from 30 September of a midterm year, with the return since the anchor", () => {
    const spy = spyTo("2026-12-11");
    const readout = postMidtermReadout(spy, "2026-12-14");
    const anchor = spy.close[spy.dates.indexOf("2026-09-30")] as number;
    expect(readout).toMatchObject({
      anchorDate: "2026-09-30",
      endDate: "2027-06-30",
      grade: "weak",
      startDate: "2026-09-30",
      state: "active",
    });
    expect(readout.returnPct).toBeCloseTo(
      (spy.close.at(-1) as number) / anchor - 1,
      12
    );
  });

  it("stays active to 30 June of the next year and anchors on the last close before a weekend", () => {
    const spy = series("2030-09-01", "2031-06-30", (_d, index) => 1 + index);
    expect(postMidtermReadout(spy, "2031-06-30")).toMatchObject({
      anchorDate: "2030-09-30",
      startDate: "2030-09-30",
      state: "active",
    });
    // 30 September 2034 is a Saturday: the Friday close anchors the window.
    const weekend = series("2034-09-01", "2034-10-10", () => 1);
    expect(postMidtermReadout(weekend, "2034-10-10").anchorDate).toBe(
      "2034-09-29"
    );
  });

  it("is inactive outside a window, with the next start", () => {
    expect(postMidtermReadout(null, "2026-05-01")).toMatchObject({
      anchorDate: null,
      reason: "No stored SPY closes.",
      returnPct: null,
      startDate: "2026-09-30",
      state: "inactive",
    });
    expect(postMidtermReadout(null, "2027-08-01")).toMatchObject({
      endDate: "2031-06-30",
      startDate: "2030-09-30",
      state: "inactive",
    });
    expect(postMidtermReadout(null, "2025-03-01").startDate).toBe("2026-09-30");
    const july = series("2027-07-01", "2027-08-02", () => 600);
    expect(postMidtermReadout(july, "2027-08-02")).toMatchObject({
      asOf: "2027-08-02",
      reason: null,
      startDate: "2030-09-30",
      state: "inactive",
    });
  });

  it("is unavailable in a window without closes or without an anchor close within 7 days", () => {
    expect(postMidtermReadout(null, "2026-12-14")).toMatchObject({
      reason: "No stored SPY closes.",
      state: "unavailable",
    });
    expect(
      postMidtermReadout({ close: [], dates: [] }, "2026-12-14").state
    ).toBe("unavailable");
    const late = series("2026-10-15", "2026-12-11", () => 600);
    expect(postMidtermReadout(late, "2026-12-14").reason).toBe(
      "No stored SPY close in the 7 days up to 2026-09-30."
    );
    const gap: DailyCloses = {
      close: [600, ...late.close],
      dates: ["2026-09-10", ...late.dates],
    };
    expect(postMidtermReadout(gap, "2026-12-14").state).toBe("unavailable");
  });
});

describe("zigzagTops", () => {
  it("confirms a top on a 10% fall and needs a 10% rise before the next top", () => {
    const closes = [100, 110, 98, 105, 99, 120, 107, 108];
    // Top 110 confirmed at 98 (-10.9%); 105 is not a top (no 10% rise from 98);
    // 120 follows a rise of more than 10% from 98 and is confirmed at 107 (-10.8%).
    expect(zigzagTops(closes, 0.1)).toEqual([
      { confirmed: 2, index: 1 },
      { confirmed: 6, index: 5 },
    ]);
    expect(zigzagTops([100, 101, 102], 0.1)).toEqual([]);
  });
});

describe("ndxCorrectionsReadout (#25)", () => {
  /** Flat 100 from 2023 with `drops` dips to 85 (five sessions each) in 2026. */
  const path = (drops: number): DailyCloses => {
    const dates = sessions("2023-01-03", "2026-12-11");
    const first = dates.indexOf("2026-02-02");
    const close = dates.map((_date, index) => {
      const offset = index - first;
      const dip = Math.floor(offset / 20);
      return offset >= 0 && dip < drops && offset % 20 < 5 ? 85 : 100;
    });
    return { close, dates };
  };

  it("counts the 10% corrections confirmed in the year of the newest close", () => {
    const three = ndxCorrectionsReadout(path(3), "2026-12-14");
    expect(three.year).toBe(2026);
    expect(three.count).toBe(3);
    expect(three.state).toBe("three_or_more");
    expect(three.reason).toBeNull();
    expect(three.grade).toBe("descriptive");
    expect(three.corrections[0]).toMatchObject({ topClose: 100 });

    const none = ndxCorrectionsReadout(path(0), "2026-12-14");
    expect(none).toMatchObject({
      corrections: [],
      count: 0,
      state: "fewer_than_three",
    });
  });

  it("says when the history starts too late for an early top", () => {
    const short = series("2026-03-02", "2026-12-11", () => 100);
    expect(ndxCorrectionsReadout(short, "2026-12-14").reason).toContain(
      "less than a year"
    );
  });

  it("is unavailable without closes", () => {
    expect(ndxCorrectionsReadout(null, "2026-12-14")).toMatchObject({
      count: null,
      reason: "No stored QQQ closes.",
      state: "unavailable",
      year: null,
    });
    expect(
      ndxCorrectionsReadout({ close: [], dates: [] }, "2026-12-14").state
    ).toBe("unavailable");
  });
});

describe("spyTrendReadout (#27)", () => {
  const spy = (values: number[]): DailyCloses => ({
    close: values,
    dates: sessions("2026-12-01", "2026-12-11").slice(-values.length),
  });

  it("reads the 5-day moving-average slope next to the gamma flip", () => {
    const rising = spyTrendReadout(
      spy([100, 101, 102, 103, 104, 106]),
      flip,
      "2026-12-14"
    );
    expect(rising).toMatchObject({
      asOf: "2026-12-11",
      gammaFlip: flip,
      grade: "not_tested",
      sma5: 103.2,
      sma5Previous: 102,
      state: "rising",
    });
    expect(rising.slopePct).toBeCloseTo(103.2 / 102 - 1, 12);
    expect(
      spyTrendReadout(spy([106, 104, 103, 102, 101, 100]), flip, "2026-12-14")
        .state
    ).toBe("falling");
    expect(
      spyTrendReadout(
        spy([100, 100, 100, 100, 100, 100.004]),
        flip,
        "2026-12-14"
      ).state
    ).toBe("flat");
  });

  it("is unavailable with fewer than six closes", () => {
    expect(spyTrendReadout(null, flip, "2026-12-14")).toMatchObject({
      reason: "No stored SPY closes.",
      state: "unavailable",
    });
    expect(
      spyTrendReadout({ close: [], dates: [] }, flip, "2026-12-14").reason
    ).toBe("No stored SPY closes.");
    expect(spyTrendReadout(spy([1, 2, 3]), flip, "2026-12-14").reason).toBe(
      "Fewer than 6 SPY closes."
    );
  });
});

describe("computeMarketReadouts", () => {
  const now = new Date("2026-12-14T15:00:00.000Z");

  it("returns all five readouts in the contract shape", () => {
    const spy = series("2022-12-14", "2026-12-11", (_d, i) => 400 + i * 0.1);
    const output = computeMarketReadouts(
      { gammaFlip: flip, qqq: spy, spy, storeFailure: null, vxn: spy },
      "2026-12-14",
      now
    );
    expect(MarketReadoutsGetOutputSchema.parse(output)).toEqual(output);
    expect(output).toMatchObject({
      generatedAt: "2026-12-14T15:00:00.000Z",
      gradesAsOf: "2026-12-14",
      today: "2026-12-14",
    });
  });

  it("puts a store failure on every unavailable readout only", () => {
    const output = computeMarketReadouts(
      {
        gammaFlip: flip,
        qqq: null,
        spy: null,
        storeFailure: "Daily series read failed.",
        vxn: null,
      },
      "2026-05-01",
      now
    );
    expect(output.qqqIvHv.reason).toBe("Daily series read failed.");
    expect(output.santaClaus.reason).toBe("Daily series read failed.");
    expect(output.ndxCorrections.reason).toBe("Daily series read failed.");
    expect(output.spyTrend.reason).toBe("Daily series read failed.");
    // Outside a window the post-midterm state needs no closes; the reason says why there is no date.
    expect(output.postMidterm).toMatchObject({
      reason: "Daily series read failed.",
      state: "inactive",
    });
  });
});
