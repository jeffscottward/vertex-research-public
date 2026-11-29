import { describe, expect, it } from "vitest";

import { sectorBreadthMinEligible } from "./contracts/sector-breadth.ts";
import { SECTOR_ROTATION_SECTORS } from "./contracts/sector-rotation.ts";
import {
  calendarSessions,
  cellOf,
  checkMembership,
  diffMembership,
  freshnessOf,
  type MembershipRow,
  memberDays,
  membershipSha256Input,
  parseSp500Wikitext,
  type SectorKey,
  targetSession,
} from "./sector-breadth.ts";

// A New York wall-clock time in late November (EST, UTC-5).
const ny = (date: string, hour: number, minute = 0): Date =>
  new Date(
    Date.parse(`${date}T00:00:00Z`) + ((hour + 5) * 60 + minute) * 60_000
  );

const HEADER = [
  "![[Ticker symbol|Symbol]]",
  "! Security !! [[Global Industry Classification Standard|GICS]] Sector !! GICS Sub-Industry",
].join("\n");

const row = (symbol: string, name: string, sector: string): string =>
  `|| {{NyseSymbol|${symbol}}}\n|| [[${name}]]\n|| ${sector} \n|| Something`;

const table = (rows: readonly string[], close = "\n|}"): string =>
  [
    "== S&P 500 component stocks ==",
    '{| class="wikitable sortable" id="constituents"',
    "|-",
    HEADER,
    ...rows.flatMap((text) => ["|-", text]),
  ].join("\n") + close;

describe("parseSp500Wikitext", () => {
  it("reads symbols and GICS sectors by header name, with every cell form", () => {
    const result = parseSp500Wikitext(
      table([
        row("MMM", "3M", "Industrials"),
        // The separator follows the company name on the same line (the EMCOR row).
        "|| {{NyseSymbol|EME}}\n|| [[EMCOR]] || Industrials\n|| Construction",
        row("BRK.B", "Berkshire Hathaway", "Financials"),
        "|| [[Alphabet Inc.|GOOGL]]\n|| Alphabet <small>(Class A)</small>\n|| Communication Services",
        "| GOOG\n| Alphabet (Class C)\n| Communication Services",
        // A broken nested tag leaves no "<" or ">" in the cell text.
        row("NEE", "NextEra", "Utilities<br<br>>"),
      ])
    );
    expect(result).toEqual({
      ok: true,
      rows: [
        { sector: "XLI", symbol: "MMM" },
        { sector: "XLI", symbol: "EME" },
        { sector: "XLF", symbol: "BRK-B" },
        { sector: "XLC", symbol: "GOOGL" },
        { sector: "XLC", symbol: "GOOG" },
        { sector: "XLU", symbol: "NEE" },
      ],
    });
  });

  it("reads a table that has no closing line", () => {
    expect(
      parseSp500Wikitext(
        table([row("AAPL", "Apple", "Information Technology")], "")
      )
    ).toEqual({ ok: true, rows: [{ sector: "XLK", symbol: "AAPL" }] });
  });

  it.each([
    ["no table", "text only", "no table in the section"],
    ["no header", '{| class="x"\n|-\n|| A || B\n|}', "no header row"],
    [
      "no sector column",
      '{| class="x"\n|-\n! Symbol !! Security\n|-\n|| A || B\n|}',
      "no Symbol or GICS Sector column",
    ],
    [
      "no symbol column",
      '{| class="x"\n|-\n! Ticker !! GICS Sector\n|-\n|| A || Energy\n|}',
      "no Symbol or GICS Sector column",
    ],
    [
      "a bad symbol",
      table([row("1BAD", "Bad", "Energy")]),
      "row 1: bad symbol",
    ],
    ["a row without cells", table(["junk"]), "row 1: bad symbol"],
    [
      "a row without a sector cell",
      table(["|| {{NyseSymbol|XOM}}"]),
      'XOM: sector "" is not one of the 11 GICS sectors',
    ],
    [
      "an unknown sector",
      table([row("XOM", "Exxon", "Oil")]),
      'XOM: sector "Oil" is not one of the 11 GICS sectors',
    ],
  ])("refuses %s", (_name, wikitext, reason) => {
    expect(parseSp500Wikitext(wikitext)).toEqual({ ok: false, reason });
  });
});

const KEYS = SECTOR_ROTATION_SECTORS.map((sector) => sector.symbol);

/** `count` members spread over the 11 sectors (A0000, A0001, …). */
const members = (count: number): MembershipRow[] =>
  Array.from({ length: count }, (_, index) => ({
    sector: KEYS[index % KEYS.length] as SectorKey,
    symbol: `A${String(index).padStart(4, "0")}`,
  }));

describe("checkMembership", () => {
  it("accepts 495 to 510 rows and refuses 494 and 511", () => {
    for (const count of [495, 510])
      expect(
        checkMembership(members(count), [], { skipChangeBudget: false }).ok
      ).toBe(true);
    for (const count of [494, 511])
      expect(
        checkMembership(members(count), [], { skipChangeBudget: false })
      ).toEqual({
        ok: false,
        reason: `${count} rows (expected 495 to 510)`,
      });
  });

  it("refuses repeated symbols and a missing sector", () => {
    const repeated = [...members(500), { sector: "XLK", symbol: "A0000" }];
    expect(
      checkMembership(repeated as MembershipRow[], [], {
        skipChangeBudget: false,
      })
    ).toEqual({ ok: false, reason: "1 repeated symbols" });
    const noEnergy = members(560).filter((row) => row.sector !== "XLE");
    expect(
      checkMembership(noEnergy.slice(0, 500), [], { skipChangeBudget: false })
    ).toEqual({ ok: false, reason: "no members in XLE" });
  });

  it("counts added, removed and moved members against the change budget", () => {
    const stored = members(500);
    const ten = [
      ...stored.slice(0, 496),
      { sector: "XLK", symbol: "NEW1" },
      { sector: "XLK", symbol: "NEW2" },
      { sector: "XLK", symbol: "NEW3" },
      { sector: "XLK", symbol: "NEW4" },
    ] as MembershipRow[];
    // 4 added + 4 removed = 8; moving 2 more makes 10, still inside the budget.
    const moved = ten.map((row, index) =>
      index < 2 ? { ...row, sector: "XLRE" as SectorKey } : row
    );
    expect(checkMembership(moved, stored, { skipChangeBudget: false })).toEqual(
      {
        diff: {
          added: ["NEW1", "NEW2", "NEW3", "NEW4"],
          moved: ["A0000", "A0001"],
          removed: ["A0496", "A0497", "A0498", "A0499"],
        },
        ok: true,
      }
    );
    const eleven = moved.map((row, index) =>
      index === 2 ? { ...row, sector: "XLRE" as SectorKey } : row
    );
    expect(
      checkMembership(eleven, stored, { skipChangeBudget: false })
    ).toEqual({
      ok: false,
      reason:
        "11 changes (budget 10): 4 added, 4 removed, 3 moved: +NEW1, +NEW2, +NEW3, +NEW4, -A0496, -A0497, -A0498, -A0499, ~A0000, ~A0001, ~A0002",
    });
    expect(checkMembership(eleven, stored, { skipChangeBudget: true }).ok).toBe(
      true
    );
  });

  it("lists at most 20 symbols in a rejection", () => {
    const next = members(500).map((row) => ({
      ...row,
      symbol: row.symbol.replace("A", "B"),
    }));
    const result = checkMembership(next, members(500), {
      skipChangeBudget: false,
    });
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({
      reason: expect.stringMatching(/^1000 changes .*, and more$/u),
    });
  });
});

describe("diffMembership and membershipSha256Input", () => {
  it("returns empty lists for the same members in another order", () => {
    const rows = members(20);
    expect(diffMembership([...rows].reverse(), rows)).toEqual({
      added: [],
      moved: [],
      removed: [],
    });
    expect(membershipSha256Input([...rows].reverse())).toBe(
      membershipSha256Input(rows)
    );
    expect(membershipSha256Input(rows.slice(0, 2))).toBe(
      "A0000,XLB\nA0001,XLC"
    );
  });
});

/** Closes on consecutive NYSE sessions of November 2026 and later, oldest first. */
const SESSIONS = calendarSessions("2026-12-31", 40);
const closesOf = (values: readonly number[]) =>
  values.map((close, index) => ({
    close,
    date: SESSIONS[index] as string,
  }));

describe("memberDays", () => {
  it("writes one row per session with 20 closes, inside the window", () => {
    const values = Array.from({ length: 22 }, (_, index) => index + 1);
    const days = memberDays(closesOf(values), { from: null, to: "2099-01-01" });
    expect(days.map((day) => day.session)).toEqual(SESSIONS.slice(19, 22));
    expect(days[0]).toEqual({
      above: true,
      close: 20,
      session: SESSIONS[19],
      sma20: 10.5,
    });
    expect(
      memberDays(closesOf(values), {
        from: SESSIONS[20] as string,
        to: SESSIONS[20] as string,
      }).map((day) => day.session)
    ).toEqual([SESSIONS[20]]);
  });

  it("has no row with 19 closes, counts equal as not above and skips non-sessions", () => {
    expect(
      memberDays(closesOf(new Array(19).fill(5)), {
        from: null,
        to: "2099-01-01",
      })
    ).toEqual([]);
    const flat = closesOf(new Array(20).fill(5));
    // A weekend timestamp (2026-11-28 is a Saturday) is not a session and not a close.
    flat.splice(5, 0, { close: 999, date: "2026-11-28" });
    expect(memberDays(flat, { from: null, to: "2099-01-01" })).toEqual([
      { above: false, close: 5, session: SESSIONS[19], sma20: 5 },
    ]);
  });
});

describe("sessions and freshness", () => {
  it("sets T after the close plus 30 minutes, on early-close days too", () => {
    expect(targetSession(ny("2026-11-25", 16, 29))).toBe("2026-11-24");
    expect(targetSession(ny("2026-11-25", 16, 30))).toBe("2026-11-25");
    // 2026-11-27 closes at 13:00.
    expect(targetSession(ny("2026-11-27", 13, 29))).toBe("2026-11-25");
    expect(targetSession(ny("2026-11-27", 13, 30))).toBe("2026-11-27");
    // Sunday and Thanksgiving are not sessions.
    expect(targetSession(ny("2026-11-29", 20))).toBe("2026-11-27");
    expect(targetSession(ny("2026-11-26", 20))).toBe("2026-11-25");
  });

  it("lists the sessions that end at T, oldest first", () => {
    expect(calendarSessions("2026-11-30", 4)).toEqual([
      "2026-11-24",
      "2026-11-25",
      "2026-11-27",
      "2026-11-30",
    ]);
    expect(calendarSessions("2026-11-30", 65)).toHaveLength(65);
  });

  it("is current at T, pending on T's evening before 19:30 and stale otherwise", () => {
    const at = ny("2026-11-30", 17);
    expect(freshnessOf("2026-11-30", "2026-11-30", at)).toBe("current");
    expect(freshnessOf("2026-11-27", "2026-11-30", at)).toBe("pending");
    expect(freshnessOf(null, "2026-11-30", ny("2026-11-30", 19, 29))).toBe(
      "pending"
    );
    expect(
      freshnessOf("2026-11-27", "2026-11-30", ny("2026-11-30", 19, 30))
    ).toBe("stale");
    expect(freshnessOf("2026-11-25", "2026-11-27", at)).toBe("stale");
  });
});

describe("cells", () => {
  it("needs 90% of the members, rounded up", () => {
    expect([0, 10, 20, 21, 60, 76].map(sectorBreadthMinEligible)).toEqual([
      0, 9, 18, 19, 54, 69,
    ]);
  });

  it("maps counts to ok, low-coverage and no-data", () => {
    expect(cellOf({ above: 9, eligible: 19, members: 21 })).toEqual({
      status: "ok",
      value: 47,
    });
    expect(cellOf({ above: 9, eligible: 18, members: 21 })).toEqual({
      status: "low-coverage",
      value: null,
    });
    expect(cellOf({ above: 0, eligible: 0, members: 21 })).toEqual({
      status: "no-data",
      value: null,
    });
    expect(cellOf({ above: 0, eligible: 0, members: 0 })).toEqual({
      status: "no-data",
      value: null,
    });
    expect(cellOf({ above: 0, eligible: 20, members: 20 })).toEqual({
      status: "ok",
      value: 0,
    });
  });
});
