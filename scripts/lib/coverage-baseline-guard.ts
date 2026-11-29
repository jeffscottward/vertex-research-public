import { posix } from "node:path";
import { parseArgs } from "node:util";
import {
  BASELINE,
  type CoverageSplitProofDependencies,
  INVARIANTS,
  type CoverageSummary,
  type FileCoverage,
  METRICS,
  type Metric,
  measured,
  percent,
  TARGET_BRANCH,
} from "./coverage-split-proof.ts";
import { required } from "./required.ts";

// CI guard for the coverage ratchet (AGENTS.md rule 4, ADR-016, ADR-017).
// scripts/ci/coverage-baseline.json may only tighten against the base: no new
// entry and no lower minimum. The one exception is a pure-move split of a
// listed file (ADR-017). The guard compares the baseline at the base with the
// baseline at HEAD:
//
// 1. Nothing loosened (entries removed, minimums raised or unchanged): pass.
// 2. Something loosened: the commits since the base must have the shape of a
//    split. Besides the baseline (and the COVERAGE_RATCHET_LIMIT line of
//    scripts/ci/test-invariants.test.ts, which the split proof checks) they
//    change exactly one file that exists at the base and is listed in its
//    baseline (the original file) and only add new files (the files after the
//    split). Any other shape fails.
// 3. For that shape the guard needs the coverage summary of HEAD (the merged
//    json-summary of the coverage lane). Together, the files of the split
//    must still meet each minimum the original file had at the base. Then it
//    runs the split proof (scripts/lib/coverage-split-proof.ts) with that
//    summary as the coverage after the split. CI has no coverage run of the
//    base, so the coverage before the split is the sums over the files after
//    the split: the proof's check that the totals are equal therefore holds by
//    construction here, and the bound in this step replaces it. The reviewer
//    still reruns the proof with both real summaries (docs/testing.md).
//
// The base is the merge base of HEAD and the target branch unless --base
// names another commit (CI passes the first parent of a pull request's test
// merge commit, or the commit before a push).

export type CoverageBaselineGuardDependencies = CoverageSplitProofDependencies &
  Readonly<{
    /** The split proof: `runCoverageSplitProof` outside tests. */
    proveSplit: (
      arguments_: readonly string[],
      dependencies: CoverageSplitProofDependencies
    ) => Promise<number>;
  }>;

const USAGE =
  "Usage: bun scripts/coverage-baseline-guard.ts [--base <git ref>] [--coverage-summary <coverage-summary.json>]";

/** The path under which the proof reads the synthesized coverage before. */
export const COVERAGE_BEFORE = "<sums over the files after the split>";

type Entries = Readonly<Record<string, unknown>>;

const entriesOf = (text: string, where: string): Entries => {
  const parsed: unknown = JSON.parse(text);
  const files =
    typeof parsed === "object" && parsed !== null && "files" in parsed
      ? parsed.files
      : undefined;
  if (typeof files !== "object" || files === null || Array.isArray(files)) {
    throw new Error(`${BASELINE} at ${where} has no "files" object`);
  }
  return files as Entries;
};

const minimumOf = (entry: unknown, metric: Metric): number | undefined => {
  const value =
    typeof entry === "object" && entry !== null && metric in entry
      ? (entry as Readonly<Record<string, unknown>>)[metric]
      : undefined;
  return typeof value === "number" && value >= 0 && value <= 100
    ? value
    : undefined;
};

/** Every way HEAD loosens the baseline against the base, one line each. */
export const loosenings = (base: Entries, head: Entries): string[] => {
  const found: string[] = [];
  for (const [path, entry] of Object.entries(head)) {
    const before = Object.hasOwn(base, path) ? base[path] : undefined;
    if (before === undefined) {
      found.push(`${path}: new entry`);
    }
    for (const metric of METRICS) {
      const now = minimumOf(entry, metric);
      const was = minimumOf(before, metric);
      if (now === undefined) {
        found.push(`${path}: ${metric} is not a number from 0 to 100`);
      } else if (was !== undefined && now < was) {
        found.push(`${path}: ${metric} fell from ${was} to ${now}`);
      }
    }
  }
  return found;
};

type Split = Readonly<{ from: string; to: readonly string[] }>;

/** The original file and the new files, or the reasons the diff is no split. */
const splitOf = (
  nameStatus: string,
  base: Entries
): Split | readonly string[] => {
  const modified: string[] = [];
  const added: string[] = [];
  const problems: string[] = [];
  for (const line of nameStatus.split("\n")) {
    const [status = "", path = ""] = line.split("\t");
    // The split proof checks the one line of INVARIANTS a split may change
    // (COVERAGE_RATCHET_LIMIT), so it does not count as a changed file here.
    if (path === "" || path === BASELINE || path === INVARIANTS) continue;
    if (status === "M") modified.push(path);
    else if (status === "A") added.push(path);
    else
      problems.push(
        `${path}: status ${status}; a split only changes the original file and adds new files`
      );
  }
  if (modified.length !== 1) {
    problems.push(
      `a split changes exactly one existing file besides the baseline; this change modifies ${modified.length}${modified.length > 0 ? ` (${modified.join(", ")})` : ""}`
    );
  }
  if (added.length === 0) {
    problems.push("a split adds at least one new file; this change adds none");
  }
  const [from] = modified;
  if (
    modified.length === 1 &&
    from !== undefined &&
    !Object.hasOwn(base, from)
  ) {
    problems.push(`${from} is not listed in ${BASELINE} at the base`);
  }
  return problems.length > 0 || from === undefined
    ? problems
    : { from, to: added };
};

type Options = Readonly<{
  base: string | undefined;
  coverageSummary: string | undefined;
}>;

const parseOptions = (arguments_: readonly string[]): Options => {
  const { values } = parseArgs({
    args: [...arguments_],
    options: {
      base: { type: "string" },
      "coverage-summary": { type: "string" },
    },
    strict: true,
  });
  return { base: values.base, coverageSummary: values["coverage-summary"] };
};

/** The coverage summary the proof reads as the coverage before the split. */
const sums = (
  split: Split,
  after: ReadonlyMap<string, FileCoverage>
): CoverageSummary => {
  const file = Object.fromEntries(
    METRICS.map((metric) => {
      let covered = 0;
      let total = 0;
      for (const coverage of after.values()) {
        covered += coverage[metric].covered;
        total += coverage[metric].total;
      }
      return [metric, { total, covered, pct: percent(covered, total) }];
    })
  ) as FileCoverage;
  return { [split.from]: file };
};

const guard = async (
  options: Options,
  dependencies: CoverageBaselineGuardDependencies
): Promise<number> => {
  const { git, output } = dependencies;
  const ref =
    options.base ??
    required(
      (await git(["merge-base", "HEAD", TARGET_BRANCH]))?.trim() || undefined,
      `the merge base of HEAD and ${TARGET_BRANCH}`
    );
  const base = required(
    await git(["rev-parse", "--verify", `${ref}^{commit}`]),
    `the commit ${ref}`
  ).trim();
  const show = async (commit: string): Promise<Entries> =>
    entriesOf(
      required(
        await git(["show", `${commit}:${BASELINE}`]),
        `${BASELINE} at ${commit}`
      ),
      commit
    );
  const before = await show(base);
  const after = await show("HEAD");
  output(`Coverage baseline guard: ${BASELINE} at ${base} and at HEAD`);
  output(
    `Entries: ${Object.keys(before).length} at the base, ${Object.keys(after).length} at HEAD.`
  );
  const found = loosenings(before, after);
  if (found.length === 0) {
    output("No entry added and no minimum lowered.");
    output("Result: NOT LOOSENED");
    return 0;
  }
  output("Loosened:");
  for (const line of found) output(`  - ${line}`);
  const fail = (problems: readonly string[]): number => {
    output(
      "Only a proved pure-move split of a listed file (ADR-017) may add entries or lower minimums:"
    );
    for (const problem of problems) output(`  - ${problem}`);
    output("Result: LOOSENED");
    return 1;
  };

  const split = splitOf(
    required(
      await git(["diff", "--name-status", "--no-renames", `${base}..HEAD`]),
      `the files changed between ${base} and HEAD`
    ),
    before
  );
  if (!("from" in split)) return fail(split);
  output(`Split shape: ${split.from} into ${split.to.join(", ")}`);
  if (options.coverageSummary === undefined) {
    return fail([
      "the split check needs --coverage-summary <coverage-summary.json> of HEAD (the coverage lane writes coverage/coverage-summary.json)",
    ]);
  }
  const summary = JSON.parse(
    await dependencies.readText(options.coverageSummary)
  ) as CoverageSummary;
  const files = new Map(
    [split.from, ...split.to].map((path) => [
      path,
      measured(summary, path, "after"),
    ])
  );
  const synthesized = sums(split, files);
  const together = required(synthesized[split.from], split.from);
  const bound: string[] = [];
  for (const metric of METRICS) {
    const minimum = required(minimumOf(before[split.from], metric), metric);
    const { covered, total, pct } = together[metric];
    output(
      `  ${metric}: ${covered}/${total} = ${pct}% together; ${split.from} had the minimum ${minimum}% at the base`
    );
    if (pct < minimum) {
      bound.push(
        `${metric}: the files of the split cover ${pct}% together, below the minimum ${minimum}% of ${split.from} at the base`
      );
    }
  }
  if (bound.length > 0) return fail(bound);

  const proofArguments = [
    "--base",
    base,
    "--from",
    posix.normalize(split.from),
    ...split.to.flatMap((path) => ["--to", path]),
    "--coverage-before",
    COVERAGE_BEFORE,
    "--coverage-after",
    options.coverageSummary,
  ];
  const proof = await dependencies.proveSplit(proofArguments, {
    ...dependencies,
    readText: (path) =>
      path === COVERAGE_BEFORE
        ? Promise.resolve(JSON.stringify(synthesized))
        : dependencies.readText(path),
  });
  if (proof !== 0) {
    return fail([`the split proof did not pass (exit ${proof})`]);
  }
  output("Result: LOOSENED BY A PROVED SPLIT");
  return 0;
};

/** `bun scripts/coverage-baseline-guard.ts [--base <ref>] [--coverage-summary <json>]` */
export const runCoverageBaselineGuard = async (
  arguments_: readonly string[],
  dependencies: CoverageBaselineGuardDependencies
): Promise<number> => {
  try {
    return await guard(parseOptions(arguments_), dependencies);
  } catch (error) {
    dependencies.error((error as Error).message);
    dependencies.error(USAGE);
    return 2;
  }
};
