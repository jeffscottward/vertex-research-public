import { isAbsolute, relative } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";

// Tightens the coverage ratchet (AGENTS.md rule 4, ADR-016) from a measured
// coverage summary. Every file listed in scripts/ci/coverage-baseline.json
// keeps per-file minimums that may only rise. This command raises each
// minimum to the measured value when the measured value is higher, and
// removes the entry of a file that is at 100% on all four measures (the
// 100% rule then covers it). It never adds an entry and never lowers a
// minimum: a file the summary does not measure keeps its entry unchanged.
//
// The summary is the merged coverage-summary.json of a full coverage run
// (`bun run verify:coverage`, or the merge of the CI shard reports with
// COVERAGE_MERGE_DIR). A run of a few test files is safe too: its numbers are
// never higher than those of the full run, so it only removes or raises what
// it proves.

export const BASELINE = "scripts/ci/coverage-baseline.json";

// The key order of an entry in scripts/ci/coverage-baseline.json.
const METRICS = ["lines", "branches", "functions", "statements"] as const;
type Metric = (typeof METRICS)[number];
export type Minimums = Readonly<Record<Metric, number>>;

const percent = z.number().min(0).max(100);
const minimumsSchema = z.strictObject({
  branches: percent,
  functions: percent,
  lines: percent,
  statements: percent,
});
const baselineSchema = z.strictObject({
  _comment: z.string(),
  files: z.record(z.string(), minimumsSchema),
});
const measureSchema = z.object({
  pct: z.union([percent, z.literal("Unknown")]),
});
const summarySchema = z.record(
  z.string(),
  z.object({
    branches: measureSchema,
    functions: measureSchema,
    lines: measureSchema,
    statements: measureSchema,
  })
);

type Baseline = z.infer<typeof baselineSchema>;

export type CoverageRatchetDependencies = Readonly<{
  cwd: string;
  readText: (path: string) => Promise<string>;
  writeText: (path: string, text: string) => Promise<void>;
  output: (line: string) => void;
  error: (line: string) => void;
}>;

const USAGE =
  "Usage: bun scripts/coverage-ratchet.ts --summary <coverage-summary.json> [--write]";

/** What the ratchet does to one listed file. */
export type RatchetChange =
  | Readonly<{ kind: "remove"; file: string; before: Minimums }>
  | Readonly<{
      kind: "raise";
      file: string;
      before: Minimums;
      after: Minimums;
    }>;

export type RatchetPlan = Readonly<{
  files: Readonly<Record<string, Minimums>>;
  changes: readonly RatchetChange[];
  unmeasured: readonly string[];
}>;

/**
 * The baseline files after tightening. `measured` maps a repository-relative
 * path to its measured percentages; Istanbul reports "Unknown" for a measure
 * with nothing to count, which counts as 100%.
 */
export const planRatchet = (
  files: Readonly<Record<string, Minimums>>,
  measured: ReadonlyMap<string, Minimums>
): RatchetPlan => {
  const next: Record<string, Minimums> = {};
  const changes: RatchetChange[] = [];
  const unmeasured: string[] = [];
  for (const [file, before] of Object.entries(files)) {
    const coverage = measured.get(file);
    if (coverage === undefined) {
      unmeasured.push(file);
      next[file] = before;
      continue;
    }
    const after = Object.fromEntries(
      METRICS.map((metric) => [
        metric,
        Math.max(before[metric], coverage[metric]),
      ])
    ) as Minimums;
    // The full run meets every old minimum, so it is at least `after`. When
    // `after` is 100% on all four measures, the file is at 100%.
    if (METRICS.every((metric) => after[metric] === 100)) {
      changes.push({ before, file, kind: "remove" });
      continue;
    }
    next[file] = after;
    if (METRICS.some((metric) => after[metric] !== before[metric])) {
      changes.push({ after, before, file, kind: "raise" });
    }
  }
  return { changes, files: next, unmeasured };
};

// The baseline keeps the number style it was written with: a whole number
// has one decimal place ("100.0"), so a rewrite changes only the values that
// move.
const formatNumber = (value: number): string =>
  Number.isInteger(value) ? value.toFixed(1) : String(value);

/** The baseline file text, in the layout of scripts/ci/coverage-baseline.json. */
export const formatBaseline = (
  comment: string,
  files: Readonly<Record<string, Minimums>>
): string => {
  const entries = Object.entries(files).map(([file, minimums]) => {
    const lines = METRICS.map(
      (metric) =>
        `      ${JSON.stringify(metric)}: ${formatNumber(minimums[metric])}`
    );
    return `    ${JSON.stringify(file)}: {\n${lines.join(",\n")}\n    }`;
  });
  const body = entries.length === 0 ? "{}" : `{\n${entries.join(",\n")}\n  }`;
  return `{\n  "_comment": ${JSON.stringify(comment)},\n  "files": ${body}\n}\n`;
};

const formatMinimums = (minimums: Minimums): string =>
  METRICS.map((metric) => `${metric} ${minimums[metric]}`).join(", ");

/** Repository-relative percentages of a coverage-summary.json. */
const measuredFiles = (
  summary: z.infer<typeof summarySchema>,
  cwd: string
): Map<string, Minimums> => {
  const measured = new Map<string, Minimums>();
  for (const [path, coverage] of Object.entries(summary)) {
    if (path === "total") continue;
    const file = isAbsolute(path) ? relative(cwd, path) : path;
    measured.set(
      file,
      Object.fromEntries(
        METRICS.map((metric) => {
          const pct = coverage[metric].pct;
          return [metric, pct === "Unknown" ? 100 : pct];
        })
      ) as Minimums
    );
  }
  return measured;
};

const parseJson = <Schema extends z.ZodType>(
  schema: Schema,
  text: string,
  name: string
): z.infer<Schema> | string => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return `${name} is not JSON`;
  }
  const parsed = schema.safeParse(value);
  return parsed.success
    ? parsed.data
    : `${name} does not match the expected shape: ${z.prettifyError(parsed.error)}`;
};

const readInput = async (
  path: string,
  dependencies: CoverageRatchetDependencies
): Promise<string | undefined> => {
  try {
    return await dependencies.readText(path);
  } catch {
    dependencies.error(`Cannot read ${path}.`);
    return undefined;
  }
};

/** `bun scripts/coverage-ratchet.ts --summary <file> [--write]` */
export const runCoverageRatchet = async (
  arguments_: readonly string[],
  dependencies: CoverageRatchetDependencies
): Promise<number> => {
  let values: { summary?: string | undefined; write?: boolean | undefined };
  try {
    ({ values } = parseArgs({
      allowPositionals: false,
      args: [...arguments_],
      options: {
        summary: { type: "string" },
        write: { type: "boolean" },
      },
      strict: true,
    }));
  } catch {
    dependencies.error(USAGE);
    return 2;
  }
  if (values.summary === undefined) {
    dependencies.error(USAGE);
    return 2;
  }
  const summaryText = await readInput(values.summary, dependencies);
  const baselineText = await readInput(BASELINE, dependencies);
  if (summaryText === undefined || baselineText === undefined) return 2;
  const summary = parseJson(summarySchema, summaryText, values.summary);
  if (typeof summary === "string") {
    dependencies.error(summary);
    return 2;
  }
  const baseline: Baseline | string = parseJson(
    baselineSchema,
    baselineText,
    BASELINE
  );
  if (typeof baseline === "string") {
    dependencies.error(baseline);
    return 2;
  }
  const plan = planRatchet(
    baseline.files,
    measuredFiles(summary, dependencies.cwd)
  );
  const removed = plan.changes.filter((change) => change.kind === "remove");
  for (const change of plan.changes) {
    dependencies.output(
      change.kind === "remove"
        ? `  remove ${change.file} (100% on all four measures; was ${formatMinimums(change.before)})`
        : `  raise  ${change.file}: ${formatMinimums(change.before)} -> ${formatMinimums(change.after)}`
    );
  }
  for (const file of plan.unmeasured) {
    dependencies.output(`  keep   ${file} (not in the summary)`);
  }
  const before = Object.keys(baseline.files).length;
  dependencies.output(
    `Entries: ${before} -> ${before - removed.length} (${removed.length} removed, ${plan.changes.length - removed.length} raised, ${plan.unmeasured.length} not measured).`
  );
  if (plan.changes.length === 0) {
    dependencies.output("The baseline is already tight.");
    return 0;
  }
  if (!values.write) {
    dependencies.output(`Run again with --write to update ${BASELINE}.`);
    return 0;
  }
  await dependencies.writeText(
    BASELINE,
    formatBaseline(baseline._comment, plan.files)
  );
  dependencies.output(`Updated ${BASELINE}.`);
  return 0;
};
