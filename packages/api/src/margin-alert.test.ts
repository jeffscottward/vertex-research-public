import { describe, expect, it } from "vitest";

import type { PortfolioMonitorOutput } from "./contracts/portfolio-monitor.ts";
import {
  assessMargin,
  assessReaderFailure,
  diffMarginAlert,
  formatMarginAlert,
  type MarginAssessment,
} from "./margin-alert.ts";

// Tuesday 2026-12-22 15:00 UTC = 10:00 New York, a regular session.
const NOW = new Date("2026-12-22T15:00:00.000Z");
const minutesBefore = (now: Date, minutes: number): string =>
  new Date(now.getTime() - minutes * 60_000).toISOString();

interface SnapshotOptions {
  asOfMinutes?: number | null;
  connected?: boolean;
  equity?: number | null;
  maintenance?: number | null;
  noPositionsMinutes?: number | null | undefined;
  now?: Date;
  reportsTime?: boolean;
  sinceMinutes?: number | null;
}

const snapshot = (options: SnapshotOptions = {}): PortfolioMonitorOutput => {
  const now = options.now ?? NOW;
  const { asOfMinutes = 1, sinceMinutes = 60 } = options;
  return {
    account: {
      count: 1,
      mode: "live",
      modeConfirmedAt: null,
      modeError: null,
      modeSource: "configured",
    },
    completed: [],
    executions: [],
    messages: [],
    orders: [],
    pnl: { daily: null, realized: null, unrealized: null },
    positions: [],
    readOnly: true,
    source: "ibkr-gateway",
    status: {
      clientId: 78,
      connected: options.connected ?? true,
      dataAsOf: now.toISOString(),
      gateway: "live",
      generatedAt: now.toISOString(),
      lastError: null,
      ...(options.reportsTime === false
        ? {}
        : {
            marginAsOf:
              asOfMinutes === null ? null : minutesBefore(now, asOfMinutes),
          }),
      ...(options.noPositionsMinutes === undefined
        ? {}
        : {
            noPositionsAsOf:
              options.noPositionsMinutes === null
                ? null
                : minutesBefore(now, options.noPositionsMinutes),
          }),
      ordersAsOf: null,
      receivedAt: now.toISOString(),
      since: sinceMinutes === null ? null : minutesBefore(now, sinceMinutes),
    },
    summary: {
      availableFunds: null,
      buyingPower: null,
      cushion: null,
      equityWithLoanValue:
        options.equity === undefined ? 10_000 : options.equity,
      excessLiquidity: null,
      grossPositionValue: null,
      initMarginReq: null,
      leverage: null,
      lookAheadExcessLiquidity: null,
      maintMarginReq:
        options.maintenance === undefined ? 1000 : options.maintenance,
      netLiquidation: null,
      settledCash: null,
      totalCashValue: null,
    },
  };
};

const at = (pct: number, options: SnapshotOptions = {}): MarginAssessment =>
  assessMargin(snapshot({ ...options, maintenance: pct * 100 }), NOW);
const readerDown = (minutes: number, now = NOW): MarginAssessment =>
  assessReaderFailure(
    "the IBKR reader did not answer",
    new Date(minutesBefore(now, minutes)),
    now
  );
const stale = (): MarginAssessment => readerDown(20);

const WARNING = "margin-use:warning";
const CRITICAL = "margin-use:critical";
const STALE = "margin-data:stale";

const stateOf = (
  activeKeys: string[],
  pendingEventId: string | null = null
) => ({
  activeKeys,
  pendingEventId,
  updatedAt: new Date(NOW.getTime() - 300_000),
});

describe("assessMargin", () => {
  it.each([
    [49.9, "ok"],
    [50, "warning"],
    [79.9, "warning"],
    [80, "critical"],
    [120, "critical"],
  ] as const)("rates %s%% of equity as %s", (pct, useLevel) => {
    const result = at(pct);
    expect(result).toMatchObject({ dataState: "fresh", useLevel });
    expect(result.usePct).toBeCloseTo(pct);
  });

  it("rates no requirement as ok and a requirement without equity as critical", () => {
    expect(at(0, { equity: 0 })).toMatchObject({ useLevel: "ok", usePct: 0 });
    expect(at(10, { equity: -5 })).toMatchObject({
      useLevel: "critical",
      usePct: null,
    });
  });

  it("calls margin data stale after 20 minutes, although the connection is live", () => {
    expect(at(10, { asOfMinutes: 19 }).dataState).toBe("fresh");
    expect(at(90, { asOfMinutes: 20 })).toMatchObject({
      dataState: "stale",
      staleReason: "the last IBKR account update is 20 min old",
      useLevel: null,
      usePct: null,
    });
  });

  it("counts the age of a zero margin from the last time without positions", () => {
    const zero = (noPositionsMinutes?: number | null, asOfMinutes = 200) =>
      at(0, { asOfMinutes, noPositionsMinutes });
    // No position now, or a first position 19 minutes ago: IBKR had no 20 minutes to send values.
    for (const minutes of [0, 19])
      expect(zero(minutes)).toMatchObject({
        dataState: "fresh",
        useLevel: "ok",
        usePct: 0,
      });
    // Null: a position during the whole session. Undefined: a reader before 1.3.0.
    for (const minutes of [20, null, undefined])
      expect(zero(minutes)).toMatchObject({
        dataState: "stale",
        staleReason: "the last IBKR account update is 200 min old",
        usePct: null,
      });
    // A newer account value counts, although the last time without positions is old.
    expect(zero(300, 19).dataState).toBe("fresh");
    // A margin requirement comes from a position, so only its own time counts.
    expect(at(10, { asOfMinutes: 200, noPositionsMinutes: 0 }).dataState).toBe(
      "stale"
    );
  });

  it("rates the account with the highest use, not the total", () => {
    const total = snapshot({ equity: 110_000, maintenance: 9500 });
    const highestMarginUse = {
      complete: true,
      equityWithLoanValue: 10_000,
      maintMarginReq: 9500,
    };
    expect(assessMargin(total, NOW).useLevel).toBe("ok");
    expect(assessMargin({ ...total, highestMarginUse }, NOW)).toMatchObject({
      useLevel: "critical",
      usePct: 95,
    });
    // Null: no account sent values.
    expect(
      assessMargin({ ...total, highestMarginUse: null }, NOW)
    ).toMatchObject({ dataState: "stale", useLevel: null });
  });

  it("raises a known high use of incomplete accounts, but never calls a low one ok", () => {
    const partial = (maintMarginReq: number) =>
      assessMargin(
        {
          ...snapshot(),
          highestMarginUse: {
            complete: false,
            equityWithLoanValue: 10_000,
            maintMarginReq,
          },
        },
        NOW
      );
    expect(partial(9500)).toMatchObject({ useLevel: "critical", usePct: 95 });
    expect(partial(1000)).toMatchObject({
      dataState: "stale",
      staleReason: "IBKR sent no margin values for one of the accounts",
      useLevel: null,
      usePct: null,
    });
    const message = formatMarginAlert("alert", partial(6000));
    expect(message.title).toBe(
      "Vertex: margin use at least 60.0% of equity (warning)"
    );
    expect(message.body).toContain("so the real use can be higher.");
    // Values around the limit do not repeat the stale alert.
    expect(diffMarginAlert(partial(5100), stateOf([STALE]), NOW)).toMatchObject(
      { action: "alert", nextActiveKeys: [STALE, WARNING] }
    );
    expect(
      diffMarginAlert(partial(4900), stateOf([STALE, WARNING]), NOW).action
    ).toBe("noop");
    // 60% is only the lowest possible value: it does not clear a critical alert.
    const active = stateOf([CRITICAL, WARNING]);
    expect(diffMarginAlert(partial(6000), active, NOW).action).toBe("noop");
    expect(diffMarginAlert(at(60), active, NOW).action).toBe("prune-active");
  });

  it.each([
    ["no maintenance margin", { maintenance: null }],
    ["no equity", { equity: null }],
    ["no margin time", { asOfMinutes: null }],
  ])("treats %s as stale, never as zero", (_name, options) => {
    expect(assessMargin(snapshot(options), NOW)).toMatchObject({
      dataState: "stale",
      staleReason: "IBKR sent no margin values",
      usePct: null,
    });
  });

  it("waits for a short disconnect and reports a long or undated one", () => {
    const down = (sinceMinutes: number | null) =>
      assessMargin(snapshot({ connected: false, sinceMinutes }), NOW);
    expect(down(19)).toMatchObject({ dataState: "waiting", staleReason: null });
    expect(down(20)).toMatchObject({
      dataState: "stale",
      staleReason: "the IBKR gateway is not connected (20 min)",
    });
    expect(down(null).staleReason).toBe("the IBKR gateway is not connected");
    const wrongMode = snapshot({ connected: false });
    expect(
      assessMargin(
        {
          ...wrongMode,
          account: {
            count: 1,
            mode: null,
            modeConfirmedAt: null,
            modeError: "mismatch",
            modeSource: null,
          },
        },
        NOW
      ).staleReason
    ).toBe("the gateway is logged in to the wrong kind of account (60 min)");
  });

  it("gives a failed reader the same 20 minutes, so a restart is not an outage", () => {
    expect(readerDown(19)).toMatchObject({
      dataState: "waiting",
      staleReason: null,
    });
    expect(readerDown(20)).toMatchObject({
      accountMode: null,
      dataState: "stale",
      staleReason: "the IBKR reader did not answer (20 min)",
    });
  });

  it("still rates margin use when an old reader sends no margin time", () => {
    expect(at(60, { reportsTime: false })).toMatchObject({
      asOf: null,
      dataState: "not-reported",
      useLevel: "warning",
    });
  });

  it.each([
    ["first minutes of the session", "2026-12-22T14:49:00.000Z", "off-hours"],
    ["20 minutes after the open", "2026-12-22T14:50:00.000Z", "stale"],
    ["last minute of the session", "2026-12-22T20:59:00.000Z", "stale"],
    ["close", "2026-12-22T21:00:00.000Z", "off-hours"],
    ["early close", "2026-12-24T18:00:00.000Z", "off-hours"],
    ["before an early close", "2026-12-24T17:59:00.000Z", "stale"],
    ["holiday", "2026-12-25T16:00:00.000Z", "off-hours"],
    ["weekend", "2026-12-26T16:00:00.000Z", "off-hours"],
    ["summer time", "2026-07-07T13:50:00.000Z", "stale"],
  ])("limits the stale check to the session: %s", (_name, iso, dataState) => {
    const now = new Date(iso);
    const old = assessMargin(snapshot({ asOfMinutes: 30, now }), now);
    expect(old.dataState).toBe(dataState);
    // Outside the session the last known values still count.
    expect(old.usePct).toBe(dataState === "stale" ? null : 10);
    expect(readerDown(30, now).dataState).toBe(dataState);
  });
});

describe("diffMarginAlert", () => {
  const next = (assessment: MarginAssessment, active: string[]) => {
    const { action, nextActiveKeys } = diffMarginAlert(
      assessment,
      stateOf(active),
      NOW
    );
    return [action, nextActiveKeys];
  };

  it("stays silent below the limit and on the first healthy check", () => {
    expect(diffMarginAlert(at(10), null, NOW)).toEqual({
      action: "noop",
      message: null,
      nextActiveKeys: [],
    });
  });

  it("alerts once per level, then again only when the level rises", () => {
    expect(next(at(55), [])).toEqual(["alert", [WARNING]]);
    expect(next(at(60), [WARNING])).toEqual(["noop", [WARNING]]);
    expect(next(at(85), [WARNING])).toEqual(["alert", [CRITICAL, WARNING]]);
    expect(next(at(99), [CRITICAL, WARNING])).toEqual([
      "noop",
      [CRITICAL, WARNING],
    ]);
  });

  it("clears each level below its own lower limit", () => {
    expect(next(at(75), [CRITICAL, WARNING])).toEqual([
      "noop",
      [CRITICAL, WARNING],
    ]);
    expect(next(at(74.9), [CRITICAL, WARNING])).toEqual([
      "prune-active",
      [WARNING],
    ]);
    expect(next(at(45), [WARNING])).toEqual(["noop", [WARNING]]);
    expect(next(at(44.9), [WARNING])).toEqual(["recovery", []]);
  });

  it("keeps a margin use alert active while the data is stale", () => {
    expect(next(stale(), [WARNING])).toEqual(["alert", [STALE, WARNING]]);
    expect(next(at(10), [STALE, WARNING])).toEqual(["recovery", []]);
    expect(next(at(60), [STALE, WARNING])).toEqual(["prune-active", [WARNING]]);
  });

  it("neither raises nor clears on missing data that is not stale yet or off-hours", () => {
    const night = new Date("2026-12-22T04:00:00.000Z");
    for (const missing of [readerDown(5), readerDown(60, night)]) {
      expect(missing.usePct).toBeNull();
      expect(next(missing, [])).toEqual(["noop", []]);
      expect(next(missing, [STALE, WARNING])).toEqual([
        "noop",
        [STALE, WARNING],
      ]);
    }
  });

  it("uses the last known values off-hours, but does not call them current", () => {
    const night = new Date("2026-12-22T04:00:00.000Z");
    const known = (maintenance: number) =>
      assessMargin(
        snapshot({ asOfMinutes: 60, maintenance, now: night }),
        night
      );
    expect(next(known(6000), [])).toEqual(["alert", [WARNING]]);
    expect(next(known(1000), [STALE, WARNING])).toEqual([
      "prune-active",
      [STALE],
    ]);
  });

  it("clears a stale alert when the reader is replaced by one without a margin time", () => {
    expect(next(at(10, { reportsTime: false }), [STALE])).toEqual([
      "recovery",
      [],
    ]);
  });

  it("holds during the delivery lease, retries after it, and drops an obsolete message", () => {
    const leased = { ...stateOf([], "e1"), updatedAt: NOW };
    expect(diffMarginAlert(at(90), leased, NOW).action).toBe("in-flight");
    expect(diffMarginAlert(at(90), stateOf([], "e1"), NOW).action).toBe(
      "alert"
    );
    expect(diffMarginAlert(at(10), stateOf([], "e1"), NOW).action).toBe(
      "clear-pending"
    );
  });
});

describe("formatMarginAlert", () => {
  it("names the use, the level, the data time and the account mode", () => {
    expect(formatMarginAlert("alert", at(83.14))).toEqual({
      body: [
        "Maintenance margin: 83.1% of equity (warning at 50%, critical at 80%).",
        "At 100% IBKR can liquidate positions.",
        "Margin data as of 2026-12-22 14:59 UTC.",
        "Account: live. Read-only alert: no order was changed. Details: /portfolio",
      ].join("\n"),
      kind: "alert",
      title: "Vertex: margin use 83.1% of equity (critical)",
    });
    expect(formatMarginAlert("alert", at(10, { equity: -5 })).title).toBe(
      "Vertex: margin use above equity (critical)"
    );
  });

  it("says that there are no current values when the data is stale", () => {
    const message = formatMarginAlert("alert", stale());
    expect(message.title).toBe("Vertex: margin data is stale");
    expect(message.body).toContain(
      "No current margin values: the IBKR reader did not answer (20 min)."
    );
    expect(message.body).toContain("Account: mode not reported by the reader.");
  });

  it("reports a recovery with the current use", () => {
    expect(formatMarginAlert("recovery", at(40))).toMatchObject({
      kind: "recovery",
      title: "Vertex: margin alert cleared",
    });
  });
});
