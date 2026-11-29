import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BASELINE,
  type CoverageRatchetDependencies,
  formatBaseline,
  type Minimums,
  planRatchet,
  runCoverageRatchet,
} from "./coverage-ratchet.ts";

const ROOT = "/repo";
const COMMENT = "Coverage ratchet.";

const minimums = (
  lines: number,
  branches: number,
  functions: number,
  statements: number
): Minimums => ({ branches, functions, lines, statements });

const measure = (pct: number | "Unknown") => ({
  covered: 5,
  pct,
  skipped: 0,
  total: 10,
});

const summaryEntry = (
  lines: number | "Unknown",
  branches: number | "Unknown",
  functions: number | "Unknown",
  statements: number | "Unknown"
) => ({
  branches: measure(branches),
  functions: measure(functions),
  lines: measure(lines),
  statements: measure(statements),
});

type Run = Readonly<{
  code: number;
  output: string[];
  errors: string[];
  written: Map<string, string>;
}>;

/** Runs the command against in-memory files. */
const run = async (
  arguments_: readonly string[],
  files: Readonly<Record<string, string>>
): Promise<Run> => {
  const output: string[] = [];
  const errors: string[] = [];
  const written = new Map<string, string>();
  const dependencies: CoverageRatchetDependencies = {
    cwd: ROOT,
    error: (line) => errors.push(line),
    output: (line) => output.push(line),
    readText: async (path) => {
      const text = files[path];
      if (text === undefined) throw new Error(`ENOENT ${path}`);
      return text;
    },
    writeText: async (path, text) => {
      written.set(path, text);
    },
  };
  const code = await runCoverageRatchet(arguments_, dependencies);
  return { code, errors, output, written };
};

const baselineText = (files: Record<string, Minimums>) =>
  formatBaseline(COMMENT, files);

describe("planRatchet", () => {
  it("removes files at 100%, raises improved minimums and never lowers one", () => {
    const plan = planRatchet(
      {
        "a.ts": minimums(90, 80, 70, 60),
        "b.ts": minimums(50, 50, 50, 50),
        "c.ts": minimums(40, 40, 40, 40),
        "d.ts": minimums(30, 30, 30, 30),
      },
      new Map([
        ["a.ts", minimums(100, 100, 100, 100)],
        ["b.ts", minimums(60, 40, 50, 55.5)],
        ["c.ts", minimums(40, 40, 40, 40)],
      ])
    );
    expect(plan.files).toEqual({
      "b.ts": minimums(60, 50, 50, 55.5),
      "c.ts": minimums(40, 40, 40, 40),
      "d.ts": minimums(30, 30, 30, 30),
    });
    expect(plan.changes).toEqual([
      { before: minimums(90, 80, 70, 60), file: "a.ts", kind: "remove" },
      {
        after: minimums(60, 50, 50, 55.5),
        before: minimums(50, 50, 50, 50),
        file: "b.ts",
        kind: "raise",
      },
    ]);
    expect(plan.unmeasured).toEqual(["d.ts"]);
  });

  it("never adds a measured file that has no entry", () => {
    const plan = planRatchet(
      {},
      new Map([["new.ts", minimums(10, 10, 10, 10)]])
    );
    expect(plan).toEqual({ changes: [], files: {}, unmeasured: [] });
  });
  it("removes a file whose old and measured values reach 100% together", () => {
    const plan = planRatchet(
      { "a.ts": minimums(90, 100, 100, 100) },
      new Map([["a.ts", minimums(100, 95, 100, 100)]])
    );
    expect(plan.files).toEqual({});
    expect(plan.changes).toEqual([
      { kind: "remove", file: "a.ts", before: minimums(90, 100, 100, 100) },
    ]);
  });
});

describe("formatBaseline", () => {
  it("writes the layout and number style of the checked-in baseline", async () => {
    const path = fileURLToPath(new URL(`../../${BASELINE}`, import.meta.url));
    const text = await readFile(path, "utf8");
    const parsed = JSON.parse(text) as {
      _comment: string;
      files: Record<string, Minimums>;
    };
    expect(formatBaseline(parsed._comment, parsed.files)).toBe(text);
  });

  it("writes an empty list as an empty object", () => {
    expect(formatBaseline(COMMENT, {})).toBe(
      `{\n  "_comment": "${COMMENT}",\n  "files": {}\n}\n`
    );
  });
});

describe("runCoverageRatchet", () => {
  const files = {
    [BASELINE]: baselineText({
      "apps/a.ts": minimums(90, 80, 70, 60),
      "apps/b.ts": minimums(50, 50, 50, 50),
      "apps/gone.ts": minimums(1, 2, 3, 4),
    }),
    "summary.json": JSON.stringify({
      total: summaryEntry(99, 99, 99, 99),
      [`${ROOT}/apps/a.ts`]: summaryEntry(100, 100, "Unknown", 100),
      "apps/b.ts": summaryEntry(75.25, 50, 40, 50),
    }),
  };

  it("prints the plan and changes nothing without --write", async () => {
    const result = await run(["--summary", "summary.json"], files);
    expect(result).toEqual({
      code: 0,
      errors: [],
      output: [
        "  remove apps/a.ts (100% on all four measures; was lines 90, branches 80, functions 70, statements 60)",
        "  raise  apps/b.ts: lines 50, branches 50, functions 50, statements 50 -> lines 75.25, branches 50, functions 50, statements 50",
        "  keep   apps/gone.ts (not in the summary)",
        "Entries: 3 -> 2 (1 removed, 1 raised, 1 not measured).",
        `Run again with --write to update ${BASELINE}.`,
      ],
      written: new Map(),
    });
  });

  it("rewrites the baseline with --write", async () => {
    const result = await run(["--summary", "summary.json", "--write"], files);
    expect(result.code).toBe(0);
    expect(result.output.at(-1)).toBe(`Updated ${BASELINE}.`);
    expect(result.written).toEqual(
      new Map([
        [
          BASELINE,
          baselineText({
            "apps/b.ts": minimums(75.25, 50, 50, 50),
            "apps/gone.ts": minimums(1, 2, 3, 4),
          }),
        ],
      ])
    );
  });

  it("reports a baseline that is already tight", async () => {
    const result = await run(["--summary", "summary.json", "--write"], {
      [BASELINE]: baselineText({ "apps/b.ts": minimums(75.25, 50, 50, 50) }),
      "summary.json": files["summary.json"],
    });
    expect(result.code).toBe(0);
    expect(result.written.size).toBe(0);
    expect(result.output.at(-1)).toBe("The baseline is already tight.");
  });

  it.each([
    [[]],
    [["--write"]],
    [["--summary", "summary.json", "--unknown"]],
    [["--summary", "summary.json", "extra"]],
  ])("refuses the arguments %j", async (arguments_) => {
    const result = await run(arguments_, files);
    expect(result.code).toBe(2);
    expect(result.errors).toEqual([
      "Usage: bun scripts/coverage-ratchet.ts --summary <coverage-summary.json> [--write]",
    ]);
  });

  it("refuses a summary it cannot read", async () => {
    const result = await run(["--summary", "missing.json"], files);
    expect(result.code).toBe(2);
    expect(result.errors).toEqual(["Cannot read missing.json."]);
  });

  it("refuses a summary that is not JSON", async () => {
    const result = await run(["--summary", "summary.json"], {
      ...files,
      "summary.json": "{",
    });
    expect(result.code).toBe(2);
    expect(result.errors).toEqual(["summary.json is not JSON"]);
  });

  it("refuses a summary with a value out of range", async () => {
    const result = await run(["--summary", "summary.json"], {
      ...files,
      "summary.json": JSON.stringify({ "a.ts": summaryEntry(101, 1, 1, 1) }),
    });
    expect(result.code).toBe(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(
      /^summary\.json does not match the expected shape:/u
    );
  });

  it("refuses a baseline with an unknown key", async () => {
    const result = await run(["--summary", "summary.json"], {
      ...files,
      [BASELINE]: JSON.stringify({ _comment: COMMENT, extra: 1, files: {} }),
    });
    expect(result.code).toBe(2);
    expect(result.errors[0]).toMatch(
      /^scripts\/ci\/coverage-baseline\.json does not match the expected shape:/u
    );
  });
});
