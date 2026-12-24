import type { FlowMinuteRecord } from "@darkfactory/db/server";
import { describe, expect, it, vi } from "vitest";

import { FlowFailedBreaksSchema } from "../../contracts/flow-failed-breaks.ts";
import {
  buildFlowFailedBreaks,
  readFlowFailedBreaksRows,
  startedSession,
} from "./flow-failed-breaks.ts";

const MINUTE_MS = 60_000;

const row = (
  at: number,
  high = 101,
  low = 99,
  close = 100
): FlowMinuteRecord => ({
  absorption: null,
  buyVolume: 1,
  close,
  coveredSeconds: 60,
  delta: 0,
  high,
  largePrints: 0,
  largePrintVolume: 0,
  low,
  minute: new Date(at),
  offExchangeVolume: 0,
  open: 100,
  sellVolume: 1,
  stackedBuy: 0,
  stackedSell: 0,
  symbol: "NQ",
  trades: 2,
  volume: 2,
  vwap: 100,
});

type Query = Readonly<{ from: Date; to: Date }>;

/** A repository over minute rows; `contractOf` names the contract of each minute (null: no row). */
const repositoryOf = (
  stored: readonly FlowMinuteRecord[],
  contractOf: (minute: Date) => string | null = () => "NQH7"
) => ({
  newestMinuteAt: vi.fn(async () => stored.at(-1)?.minute ?? null),
  readMinutes: vi.fn(async ({ from, to }: Query) =>
    stored.filter((item) => item.minute >= from && item.minute < to)
  ),
  readTapeSeconds: vi.fn(async ({ from, to }: Query) =>
    stored
      .filter((item) => item.minute >= from && item.minute < to)
      .flatMap(({ minute }) => {
        const contract = contractOf(minute);
        return contract === null
          ? []
          : [
              {
                contract,
                contracts: [],
                covered: "1".repeat(60),
                minute,
                symbol: "NQ" as const,
                totalTrades: 1,
                trades: [],
              },
            ];
      })
  ),
});

/** Minutes [from, to) after 09:30 New York of a December day (UTC-5). */
const session = (
  day: string,
  from: number,
  to: number,
  changes: Readonly<Record<number, readonly [number, number, number]>> = {}
): FlowMinuteRecord[] => {
  const open = Date.parse(`${day}T14:30:00Z`);
  return Array.from({ length: to - from }, (_, index) => {
    const minute = from + index;
    const [high, low, close] = changes[minute] ?? [101, 99, 100];
    return row(open + minute * MINUTE_MS, high, low, close);
  });
};

/** `now` defaults to one minute after the newest stored minute. */
const load = async (
  repository: ReturnType<typeof repositoryOf>,
  now?: Date
) => {
  const rows = await readFlowFailedBreaksRows(repository, { symbol: "NQ" });
  return FlowFailedBreaksSchema.parse(
    buildFlowFailedBreaks(
      rows,
      now ?? new Date((rows?.newest.getTime() ?? 0) + MINUTE_MS)
    )
  );
};

const MONDAY = "2026-12-14";
const TUESDAY = "2026-12-15";
const monday = session(MONDAY, 0, 445, { 100: [110, 90, 100] });

describe("startedSession", () => {
  it("keeps the last session until the next regular open", () => {
    expect(startedSession(new Date("2026-12-15T14:30:00Z"))).toBe(TUESDAY);
    expect(startedSession(new Date("2026-12-15T14:29:00Z"))).toBe(MONDAY);
    expect(startedSession(new Date("2026-12-15T23:30:00Z"))).toBe(TUESDAY);
    // Sunday evening shows Friday; early Monday too.
    expect(startedSession(new Date("2026-12-14T06:00:00Z"))).toBe("2026-12-11");
    expect(startedSession(new Date("2026-12-13T23:30:00Z"))).toBe("2026-12-11");
  });
});

describe("flow.failedBreaks assembly", () => {
  it("builds levels from the previous session and the night and marks the sweep", async () => {
    const repository = repositoryOf([
      ...monday,
      ...session(TUESDAY, -930, 60, {
        [-200]: [106, 94, 100],
        32: [111, 99, 100],
      }),
    ]);
    const document = await load(repository);
    expect(document).toMatchObject({
      asOf: "2026-12-15T15:29:00.000Z",
      levelNotes: [],
      levels: { onh: 106, onl: 94, pdh: 110, pdl: 90 },
      minutes: { expected: 60, recorded: 59 },
      priorSession: MONDAY,
      session: TUESDAY,
      state: "ok",
    });
    expect(document.signals).toEqual([
      {
        close: 100,
        extreme: 111,
        extremeAt: "2026-12-15T15:02:00.000Z",
        level: 110,
        levels: ["PDH", "ONH", "SH"],
        provisional: false,
        side: "short",
        t: "2026-12-15T15:05:00.000Z",
      },
    ]);
  });

  it("does not use the newest minute, which may still change", async () => {
    const bars = session(TUESDAY, -930, 35, { 32: [111, 99, 100] });
    expect((await load(repositoryOf([...monday, ...bars]))).signals).toEqual(
      []
    );
    const next = session(TUESDAY, 35, 36);
    expect(
      (await load(repositoryOf([...monday, ...bars, ...next]))).signals
    ).toHaveLength(1);
  });

  it("keeps the finished session after the evening open", async () => {
    const document = await load(
      repositoryOf([
        ...monday,
        ...session(TUESDAY, -930, 450, { 32: [111, 99, 100] }),
        ...session("2026-12-16", -930, -900),
      ])
    );
    expect(document).toMatchObject({
      asOf: "2026-12-15T22:00:00.000Z",
      minutes: { expected: 390, recorded: 390 },
      session: TUESDAY,
      state: "ok",
    });
    expect(document.signals).toHaveLength(1);
  });

  it("drops levels of another contract", async () => {
    const stored = [...monday, ...session(TUESDAY, -930, 60)];
    const tuesday = Date.parse("2026-12-15T00:00:00Z");
    const rolled = await load(
      repositoryOf(stored, (at) => (at.getTime() < tuesday ? "NQZ6" : "NQH7"))
    );
    // Monday evening traded the old contract too, so the night is dropped with the day.
    expect(rolled).toMatchObject({
      levelNotes: ["contract_roll"],
      levels: { onh: null, onl: null, pdh: null, pdl: null },
      priorSession: null,
      state: "partial",
    });
    const evening = Date.parse("2026-12-14T22:30:00Z");
    const atNight = await load(
      repositoryOf(stored, (at) => (at.getTime() < evening ? "NQZ6" : "NQH7"))
    );
    expect(atNight).toMatchObject({
      levelNotes: ["contract_roll"],
      levels: { onh: 101, onl: 99, pdh: null, pdl: null },
    });
  });

  it("drops levels when a contract name is not stored", async () => {
    const stored = [...monday, ...session(TUESDAY, -930, 60)];
    // The collector stores the bare symbol when IBKR did not name the contract.
    for (const name of [null, "NQ"])
      expect(await load(repositoryOf(stored, () => name))).toMatchObject({
        levelNotes: ["contract_not_stored"],
        levels: { onh: null, pdh: null },
        state: "partial",
      });
    const open = Date.parse("2026-12-15T14:30:00Z");
    const some = await load(
      repositoryOf(stored, (at) => (at.getTime() < open ? null : "NQH7"))
    );
    expect(some.levelNotes).toEqual(["contract_not_stored"]);
  });

  it("drops the previous day when it misses minutes, but accepts an early close", async () => {
    const short = [
      ...session(MONDAY, 0, 379),
      ...session(TUESDAY, -930, 60, { 32: [111, 99, 100] }),
    ];
    const document = await load(repositoryOf(short));
    expect(document).toMatchObject({
      levelNotes: ["prior_incomplete"],
      levels: { onh: 101, pdh: null, pdl: null },
      priorSession: null,
      state: "partial",
    });
    expect(document.signals.map((signal) => signal.levels)).toEqual([
      ["ONH", "SH"],
    ]);
    const thanksgivingFriday = session("2026-11-27", 0, 210, {
      5: [120, 80, 100],
    });
    const monday30 = session("2026-11-30", -930, 60);
    expect(
      await load(repositoryOf([...thanksgivingFriday, ...monday30]))
    ).toMatchObject({
      levels: { pdh: 120, pdl: 80 },
      priorSession: "2026-11-27",
      state: "ok",
    });
  });

  it("marks signals after a missing minute as provisional", async () => {
    const all = session(TUESDAY, -930, 90, {
      5: [111, 99, 100],
      62: [130, 99, 100],
    });
    const gapAt = Date.parse("2026-12-15T14:50:00Z");
    const document = await load(
      repositoryOf([
        ...monday,
        ...all.filter((item) => item.minute.getTime() !== gapAt),
      ])
    );
    expect(
      document.signals.map((signal) => [signal.t, signal.provisional])
    ).toEqual([
      ["2026-12-15T14:40:00.000Z", false],
      ["2026-12-15T15:35:00.000Z", true],
    ]);
    expect(document.state).toBe("ok");
  });

  it("marks signals after a partly recorded minute as provisional", async () => {
    const partAt = Date.parse("2026-12-15T14:50:00Z");
    const provisionalWith = async (coveredSeconds: number) => {
      const tuesday = session(TUESDAY, -930, 90, {
        5: [111, 99, 100],
        62: [130, 99, 100],
      }).map((item) =>
        item.minute.getTime() === partAt ? { ...item, coveredSeconds } : item
      );
      const document = await load(repositoryOf([...monday, ...tuesday]));
      expect(document).toMatchObject({
        minutes: { expected: 90, recorded: 89 },
        state: "ok",
      });
      return document.signals.map((signal) => [signal.t, signal.provisional]);
    };
    expect(await provisionalWith(54)).toEqual([
      ["2026-12-15T14:40:00.000Z", false],
      ["2026-12-15T15:35:00.000Z", true],
    ]);
    // An out-of-order print costs a complete minute 2 to 4 covered seconds for good; that is no gap.
    expect(await provisionalWith(55)).toEqual([
      ["2026-12-15T14:40:00.000Z", false],
      ["2026-12-15T15:35:00.000Z", false],
    ]);
  });

  it("measures missing minutes against the clock, so a stopped tape is partial", async () => {
    const repository = repositoryOf([...monday, ...session(TUESDAY, -930, 60)]);
    expect(
      await load(repository, new Date("2026-12-15T16:30:00Z"))
    ).toMatchObject({
      asOf: "2026-12-15T15:29:00.000Z",
      minutes: { expected: 120, recorded: 59 },
      state: "partial",
    });
  });

  it("is partial when the tape stopped before a later session started", async () => {
    const repository = repositoryOf([
      ...monday,
      ...session(TUESDAY, -930, 450, { 32: [111, 99, 100] }),
    ]);
    const stale = await load(repository, new Date("2026-12-16T19:00:00Z"));
    expect(stale).toMatchObject({
      laterSession: "2026-12-16",
      levelNotes: [],
      minutes: { expected: 390, recorded: 390 },
      session: TUESDAY,
      state: "partial",
    });
    expect(stale.signals).toHaveLength(1);
    // As inside a session, 10 minutes without a row are tolerated: 09:40 is ok, 09:41 is not.
    for (const [now, laterSession, state] of [
      ["2026-12-16T14:40:59Z", null, "ok"],
      ["2026-12-16T14:41:00Z", "2026-12-16", "partial"],
      ["2026-12-17T13:00:00Z", "2026-12-16", "partial"],
      ["2026-12-19T19:00:00Z", "2026-12-18", "partial"],
    ] as const)
      expect(await load(repository, new Date(now))).toMatchObject({
        laterSession,
        state,
      });
  });

  it("stays ok until the next session starts: before 09:30, on a weekend and on a holiday", async () => {
    // Thursday 2027-03-25; Good Friday 2027-03-26 is an NYSE holiday (New York is at UTC-4).
    const summer = (day: string, from: number, to: number) =>
      session(day, from - 60, to - 60);
    const repository = repositoryOf([
      ...summer("2027-03-24", 0, 445),
      ...summer("2027-03-25", -930, 450),
    ]);
    for (const now of [
      "2027-03-25T21:00:00Z", // Thursday 17:00
      "2027-03-26T12:00:00Z", // Good Friday 08:00
      "2027-03-26T18:00:00Z", // Good Friday 14:00
      "2027-03-27T18:00:00Z", // Saturday 14:00
      "2027-03-28T18:00:00Z", // Sunday 14:00
      "2027-03-29T13:29:00Z", // Monday 09:29
    ])
      expect(await load(repository, new Date(now))).toMatchObject({
        laterSession: null,
        session: "2027-03-25",
        state: "ok",
      });
    expect(
      await load(repository, new Date("2027-03-29T18:00:00Z"))
    ).toMatchObject({ laterSession: "2027-03-29", state: "partial" });
  });

  it("drops the overnight levels when much of the night is missing", async () => {
    expect(
      await load(repositoryOf([...monday, ...session(TUESDAY, -400, 60)]))
    ).toMatchObject({
      levelNotes: ["night_incomplete"],
      levels: { onh: null, onl: null, pdh: 110, pdl: 90 },
      state: "partial",
    });
  });

  it("names every reason when several levels are missing", async () => {
    const stored = [...session(MONDAY, 0, 300), ...session(TUESDAY, -400, 60)];
    expect(await load(repositoryOf(stored))).toMatchObject({
      levelNotes: ["prior_incomplete", "night_incomplete"],
      levels: { onh: null, onl: null, pdh: null, pdl: null },
    });
  });

  it("names a roll and a missing contract name together", async () => {
    const stored = [...monday, ...session(TUESDAY, -930, 60)];
    const evening = Date.parse("2026-12-14T22:30:00Z");
    const open = Date.parse("2026-12-15T14:30:00Z");
    const document = await load(
      repositoryOf(stored, (at) => {
        if (at.getTime() < evening) return "NQZ6";
        return at.getTime() < open ? null : "NQH7";
      })
    );
    expect(document.levelNotes).toEqual([
      "contract_not_stored",
      "contract_roll",
    ]);
  });

  it("does not let trading after an early close hide missing minutes", async () => {
    const monday30 = session("2026-11-30", -930, 60);
    const friday = session("2026-11-27", 0, 225, { 5: [120, 80, 100] });
    expect(await load(repositoryOf([...friday, ...monday30]))).toMatchObject({
      levels: { pdh: 120 },
      state: "ok",
    });
    expect(
      await load(repositoryOf([...friday.slice(24), ...monday30]))
    ).toMatchObject({
      levelNotes: ["prior_incomplete"],
      levels: { pdh: null },
    });
  });

  it("finds the contract when the newest minute has no name yet", async () => {
    const stored = [...monday, ...session(TUESDAY, -930, 60)];
    const newest = stored.at(-1)?.minute.getTime();
    const document = await load(
      repositoryOf(stored, (at) => (at.getTime() === newest ? null : "NQH7"))
    );
    expect(document).toMatchObject({ levelNotes: [], state: "ok" });
  });

  it("has no time when the started session has no stored minute", async () => {
    // Only Wednesday night is stored: the page still shows Tuesday, which has no rows.
    expect(
      await load(repositoryOf(session("2026-12-16", -930, -100)))
    ).toMatchObject({
      asOf: null,
      minutes: { expected: 390, recorded: 0 },
      session: TUESDAY,
      state: "partial",
    });
  });

  it("does not run the rule on a holiday or an early close", async () => {
    const early = repositoryOf(session("2026-12-24", -930, 60));
    expect(await load(early)).toMatchObject({
      session: "2026-12-24",
      signals: [],
      state: "not_a_full_session",
    });
    expect(early.readMinutes).not.toHaveBeenCalled();
    // Monday 2027-01-18 is Martin Luther King Jr. Day.
    const holiday = repositoryOf(session("2027-01-18", 0, 60));
    expect(await load(holiday)).toMatchObject({
      laterSession: null,
      session: "2027-01-18",
      state: "not_a_full_session",
    });
    // The tape stopped on the holiday: on Tuesday 14:00 the document names the session without data.
    expect(await load(holiday, new Date("2027-01-19T19:00:00Z"))).toMatchObject(
      {
        laterSession: "2027-01-19",
        session: "2027-01-18",
        state: "not_a_full_session",
      }
    );
  });

  it("answers empty when nothing is stored", async () => {
    expect(await load(repositoryOf([]))).toMatchObject({
      asOf: null,
      session: null,
      state: "empty",
    });
  });
});
