import { describe, expect, it } from "vitest";

import {
  COVERAGE_BEFORE,
  type CoverageBaselineGuardDependencies,
  loosenings,
  runCoverageBaselineGuard,
} from "./coverage-baseline-guard.ts";
import type { CoverageSplitProofDependencies } from "./coverage-split-proof.ts";

const BASELINE = "scripts/ci/coverage-baseline.json";
const TARGET = "origin/vertex/rebuild-darkfactory-20260921";

const entry = (
  lines: number,
  branches: number,
  functions: number,
  statements: number
) => ({ lines, branches, functions, statements });

const baseline = (files: Readonly<Record<string, unknown>>) =>
  JSON.stringify({ _comment: "ratchet", files });

const BASE_FILES = {
  "src/a.ts": entry(50, 50, 50, 50),
  "src/b.ts": entry(10, 20, 30, 40),
};

const counts = (covered: number, total: number) => ({
  total,
  covered,
  skipped: 0,
  pct: total > 0 ? Math.floor((100_000 * covered) / total / 10) / 100 : 100,
});

const file = (covered: number, total: number) => ({
  lines: counts(covered, total),
  branches: counts(covered, total),
  functions: counts(covered, total),
  statements: counts(covered, total),
});

/** src/a.ts split into src/part.ts: 3/6 and 2/4, 50% together. */
const SUMMARY = JSON.stringify({
  total: file(5, 10),
  "/repo/src/a.ts": file(3, 6),
  "/repo/src/part.ts": file(2, 4),
});

const SPLIT_FILES = {
  ...BASE_FILES,
  "src/a.ts": entry(50, 50, 50, 50),
  "src/part.ts": entry(50, 50, 50, 50),
};

type Run = Readonly<{
  arguments_?: readonly string[];
  head?: string | undefined;
  base?: string | undefined;
  mergeBase?: string | undefined;
  nameStatus?: string | undefined;
  summary?: string;
  proof?: number;
}>;

const guard = async (run: Run = {}) => {
  const head = "head" in run ? run.head : baseline(BASE_FILES);
  const base = "base" in run ? run.base : baseline(BASE_FILES);
  const output: string[] = [];
  const errors: string[] = [];
  const gitCalls: (readonly string[])[] = [];
  const proofCalls: {
    arguments_: readonly string[];
    before: string;
    after: string;
  }[] = [];
  const dependencies: CoverageBaselineGuardDependencies = {
    git: async (gitArguments) => {
      gitCalls.push(gitArguments);
      const [command, object = ""] = gitArguments;
      if (command === "merge-base") {
        return "mergeBase" in run ? run.mergeBase : "main\n";
      }
      if (command === "rev-parse") {
        return `${(gitArguments[2] ?? "").replace("^{commit}", "")}\n`;
      }
      if (command === "diff") {
        return "nameStatus" in run
          ? run.nameStatus
          : `M\tsrc/a.ts\nA\tsrc/part.ts\nM\t${BASELINE}\n`;
      }
      return object.startsWith("HEAD:") ? head : base;
    },
    readText: async (path) => {
      if (path !== "summary.json") throw new Error(`ENOENT: ${path}`);
      return run.summary ?? SUMMARY;
    },
    output: (line) => output.push(line),
    error: (line) => errors.push(line),
    proveSplit: async (
      arguments_,
      proofDependencies: CoverageSplitProofDependencies
    ) => {
      proofCalls.push({
        arguments_,
        before: await proofDependencies.readText(COVERAGE_BEFORE),
        after: await proofDependencies.readText("summary.json"),
      });
      proofDependencies.output("Result: PROVED");
      return run.proof ?? 0;
    },
  };
  const code = await runCoverageBaselineGuard(
    run.arguments_ ?? ["--coverage-summary", "summary.json"],
    dependencies
  );
  return { code, output, errors, gitCalls, proofCalls };
};

describe("loosenings", () => {
  it("allows removed entries and raised or equal minimums", () => {
    expect(
      loosenings(
        { "src/a.ts": entry(1, 2, 3, 4), "src/gone.ts": entry(0, 0, 0, 0) },
        { "src/a.ts": entry(1, 3, 3, 100) }
      )
    ).toEqual([]);
  });

  it("names new entries, lowered minimums and entries that are not numbers", () => {
    expect(
      loosenings(
        { "src/a.ts": entry(10, 20, 30, 40), "src/b.ts": entry(1, 1, 1, 1) },
        {
          "src/a.ts": entry(9, 20, 29.99, 40),
          "src/b.ts": { lines: "1", branches: -1, functions: 101 },
          "src/new.ts": entry(0, 0, 0, 0),
          "src/null.ts": null,
          toString: entry(0, 0, 0, 0),
        }
      )
    ).toEqual([
      "src/a.ts: lines fell from 10 to 9",
      "src/a.ts: functions fell from 30 to 29.99",
      "src/b.ts: lines is not a number from 0 to 100",
      "src/b.ts: branches is not a number from 0 to 100",
      "src/b.ts: functions is not a number from 0 to 100",
      "src/b.ts: statements is not a number from 0 to 100",
      "src/new.ts: new entry",
      "src/null.ts: new entry",
      "src/null.ts: lines is not a number from 0 to 100",
      "src/null.ts: branches is not a number from 0 to 100",
      "src/null.ts: functions is not a number from 0 to 100",
      "src/null.ts: statements is not a number from 0 to 100",
      "toString: new entry",
    ]);
  });
});

describe("runCoverageBaselineGuard", () => {
  it("passes a baseline that only tightens against the merge base", async () => {
    const result = await guard({
      head: baseline({ "src/a.ts": entry(60, 50, 50, 50) }),
    });

    expect(result.output).toEqual([
      `Coverage baseline guard: ${BASELINE} at main and at HEAD`,
      "Entries: 2 at the base, 1 at HEAD.",
      "No entry added and no minimum lowered.",
      "Result: NOT LOOSENED",
    ]);
    expect(result.gitCalls).toEqual([
      ["merge-base", "HEAD", TARGET],
      ["rev-parse", "--verify", "main^{commit}"],
      ["show", `main:${BASELINE}`],
      ["show", `HEAD:${BASELINE}`],
    ]);
    expect(result.code).toBe(0);
  });

  it("uses the base that --base names", async () => {
    const result = await guard({ arguments_: ["--base=abc123"] });

    expect(result.gitCalls.slice(0, 2)).toEqual([
      ["rev-parse", "--verify", "abc123^{commit}"],
      ["show", `abc123:${BASELINE}`],
    ]);
    expect(result.code).toBe(0);
  });

  it("fails a lowered minimum in a change that is no split", async () => {
    const result = await guard({
      head: baseline({ ...BASE_FILES, "src/b.ts": entry(9, 20, 30, 40) }),
      nameStatus: `M\t${BASELINE}\nM\tsrc/b.ts\nM\tsrc/c.ts\nD\tsrc/d.ts\n`,
    });

    expect(result.output.slice(2)).toEqual([
      "Loosened:",
      "  - src/b.ts: lines fell from 10 to 9",
      "Only a proved pure-move split of a listed file (ADR-017) may add entries or lower minimums:",
      "  - src/d.ts: status D; a split only changes the original file and adds new files",
      "  - a split changes exactly one existing file besides the baseline; this change modifies 2 (src/b.ts, src/c.ts)",
      "  - a split adds at least one new file; this change adds none",
      "Result: LOOSENED",
    ]);
    expect(result.proofCalls).toEqual([]);
    expect(result.code).toBe(1);
  });

  it("fails a new entry when only the baseline changed", async () => {
    const result = await guard({
      head: baseline({ ...BASE_FILES, "src/new.ts": entry(0, 0, 0, 0) }),
      nameStatus: `M\t${BASELINE}\n`,
    });

    expect(result.output).toContain(
      "  - a split changes exactly one existing file besides the baseline; this change modifies 0"
    );
    expect(result.code).toBe(1);
  });

  it("fails a split of a file the base baseline does not list", async () => {
    const result = await guard({
      head: baseline({ ...BASE_FILES, "src/part.ts": entry(0, 0, 0, 0) }),
      nameStatus: "M\tsrc/c.ts\nA\tsrc/part.ts\n",
    });

    expect(result.output).toContain(
      `  - src/c.ts is not listed in ${BASELINE} at the base`
    );
    expect(result.code).toBe(1);
  });

  it("needs the coverage summary for a change with the shape of a split", async () => {
    const result = await guard({
      head: baseline(SPLIT_FILES),
      arguments_: [],
    });

    expect(result.output.slice(-3)).toEqual([
      "Only a proved pure-move split of a listed file (ADR-017) may add entries or lower minimums:",
      "  - the split check needs --coverage-summary <coverage-summary.json> of HEAD (the coverage lane writes coverage/coverage-summary.json)",
      "Result: LOOSENED",
    ]);
    expect(result.code).toBe(1);
  });

  it("passes a split the proof proves when the split files meet the original minimums together", async () => {
    const result = await guard({ head: baseline(SPLIT_FILES) });

    expect(result.output).toEqual([
      `Coverage baseline guard: ${BASELINE} at main and at HEAD`,
      "Entries: 2 at the base, 3 at HEAD.",
      "Loosened:",
      "  - src/part.ts: new entry",
      "Split shape: src/a.ts into src/part.ts",
      "  lines: 5/10 = 50% together; src/a.ts had the minimum 50% at the base",
      "  branches: 5/10 = 50% together; src/a.ts had the minimum 50% at the base",
      "  functions: 5/10 = 50% together; src/a.ts had the minimum 50% at the base",
      "  statements: 5/10 = 50% together; src/a.ts had the minimum 50% at the base",
      "Result: PROVED",
      "Result: LOOSENED BY A PROVED SPLIT",
    ]);
    expect(result.gitCalls[4]).toEqual([
      "diff",
      "--name-status",
      "--no-renames",
      "main..HEAD",
    ]);
    expect(result.proofCalls).toEqual([
      {
        arguments_: [
          "--base",
          "main",
          "--from",
          "src/a.ts",
          "--to",
          "src/part.ts",
          "--coverage-before",
          COVERAGE_BEFORE,
          "--coverage-after",
          "summary.json",
        ],
        before: JSON.stringify({
          "src/a.ts": {
            lines: { total: 10, covered: 5, pct: 50 },
            branches: { total: 10, covered: 5, pct: 50 },
            functions: { total: 10, covered: 5, pct: 50 },
            statements: { total: 10, covered: 5, pct: 50 },
          },
        }),
        after: SUMMARY,
      },
    ]);
    expect(result.code).toBe(0);
  });

  it("leaves the limit line of test-invariants to the split proof", async () => {
    const result = await guard({
      head: baseline(SPLIT_FILES),
      nameStatus: `M\tsrc/a.ts\nA\tsrc/part.ts\nM\t${BASELINE}\nM\tscripts/ci/test-invariants.test.ts\n`,
    });

    expect(result.output.slice(-2)).toEqual([
      "Result: PROVED",
      "Result: LOOSENED BY A PROVED SPLIT",
    ]);
    expect(result.proofCalls).toHaveLength(1);
    expect(result.code).toBe(0);
  });

  it("fails a split whose files together fall below the original minimums", async () => {
    const result = await guard({
      head: baseline(SPLIT_FILES),
      summary: JSON.stringify({
        "src/a.ts": file(3, 6),
        "src/part.ts": file(1, 4),
      }),
    });

    expect(result.output.slice(-6)).toEqual([
      "Only a proved pure-move split of a listed file (ADR-017) may add entries or lower minimums:",
      "  - lines: the files of the split cover 40% together, below the minimum 50% of src/a.ts at the base",
      "  - branches: the files of the split cover 40% together, below the minimum 50% of src/a.ts at the base",
      "  - functions: the files of the split cover 40% together, below the minimum 50% of src/a.ts at the base",
      "  - statements: the files of the split cover 40% together, below the minimum 50% of src/a.ts at the base",
      "Result: LOOSENED",
    ]);
    expect(result.proofCalls).toEqual([]);
    expect(result.code).toBe(1);
  });

  it("fails a split the proof does not prove", async () => {
    const result = await guard({ head: baseline(SPLIT_FILES), proof: 1 });

    expect(result.output.slice(-2)).toEqual([
      "  - the split proof did not pass (exit 1)",
      "Result: LOOSENED",
    ]);
    expect(result.code).toBe(1);
  });

  it("stops with usage when the baseline, the base or the summary is missing", async () => {
    const noFiles = await guard({ head: JSON.stringify({ files: [] }) });
    expect(noFiles.errors).toEqual([
      `${BASELINE} at HEAD has no "files" object`,
      expect.stringMatching(
        /^Usage: bun scripts\/coverage-baseline-guard\.ts /u
      ),
    ]);
    expect(noFiles.code).toBe(2);

    expect((await guard({ head: "null" })).code).toBe(2);
    expect((await guard({ base: undefined })).errors[0]).toBe(
      `${BASELINE} at main is unexpectedly missing`
    );
    expect((await guard({ mergeBase: "\n" })).errors[0]).toBe(
      `the merge base of HEAD and ${TARGET} is unexpectedly missing`
    );
    expect((await guard({ mergeBase: undefined })).code).toBe(2);
    expect(
      (
        await guard({
          head: baseline(SPLIT_FILES),
          nameStatus: undefined,
        })
      ).errors[0]
    ).toBe("the files changed between main and HEAD is unexpectedly missing");
    expect(
      (
        await guard({
          head: baseline(SPLIT_FILES),
          arguments_: ["--coverage-summary", "missing.json"],
        })
      ).errors[0]
    ).toBe("ENOENT: missing.json");
    expect((await guard({ arguments_: ["--unknown"] })).code).toBe(2);
  });
});
