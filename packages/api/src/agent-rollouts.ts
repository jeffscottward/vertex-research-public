import { percentile } from "@darkfactory/observability/telemetry-hooks";

// Deterministic UTF-8 FNV-1a basis-point A/B rollout router and per-variant outcome summary.
// Browser-safe: zero node:* imports.

export const ROLLOUT_TOTAL_WEIGHT_BPS = 10_000;
export const ROLLOUT_MAX_VARIANTS = 10;
export const ROLLOUT_MAX_OVERRIDES = 64;

const VARIANT_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SUBJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const isForbiddenSubjectKey = (key: string): boolean =>
  key === "__proto__" || key === "constructor" || key === "prototype";

export type RolloutVariantSpec = Readonly<{
  name: string;
  weightBps: number;
  model?: string | null | undefined;
  promptVersion?: string | null | undefined;
  toolsetVersion?: string | null | undefined;
}>;

export type RolloutExperimentConfig = Readonly<{
  experimentKey: string;
  status: "draft" | "active" | "paused" | "archived";
  variants: readonly RolloutVariantSpec[];
  optInOverrides: Readonly<Record<string, string>>;
}>;

export type RolloutAssignmentResult = Readonly<{
  experimentKey: string;
  experimentStatus: RolloutExperimentConfig["status"];
  subjectId: string;
  bucket: number;
  variant: RolloutVariantSpec;
  matchedOverride: boolean;
}>;

export type RolloutRunSample = Readonly<{
  variant: string | null;
  status: string;
  durationMs: number | null;
  costUsd: number;
}>;

export type RolloutArmSummary = Readonly<{
  variant: string;
  weightBps: number;
  totalRuns: number;
  succeededRuns: number;
  failedRuns: number;
  successRate: number | null;
  p95LatencyMs: number | null;
  meanCostUsd: number | null;
  deltaSuccessRateVsBaseline: number | null;
}>;

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

export const validateRolloutConfig = (
  variants: readonly RolloutVariantSpec[],
  optInOverrides: Readonly<Record<string, string>>
): string | null => {
  if (variants.length === 0 || variants.length > ROLLOUT_MAX_VARIANTS) {
    return `Rollout must define between 1 and ${ROLLOUT_MAX_VARIANTS} variants`;
  }
  const names = new Set<string>();
  let totalBps = 0;
  for (const arm of variants) {
    if (!VARIANT_NAME_PATTERN.test(arm.name)) {
      return `Invalid variant name: ${arm.name}`;
    }
    if (names.has(arm.name)) {
      return `Duplicate variant name: ${arm.name}`;
    }
    names.add(arm.name);
    if (
      !Number.isInteger(arm.weightBps) ||
      arm.weightBps < 0 ||
      arm.weightBps > ROLLOUT_TOTAL_WEIGHT_BPS
    ) {
      return `Variant weight must be an integer between 0 and ${ROLLOUT_TOTAL_WEIGHT_BPS}`;
    }
    totalBps += arm.weightBps;
  }
  if (totalBps !== ROLLOUT_TOTAL_WEIGHT_BPS) {
    return `Variant weights must sum to ${ROLLOUT_TOTAL_WEIGHT_BPS} bps (got ${totalBps})`;
  }
  return validateRolloutOverrides(optInOverrides, names);
};

const validateRolloutOverrides = (
  optInOverrides: Readonly<Record<string, string>>,
  validNames: ReadonlySet<string>
): string | null => {
  const overrideEntries = Object.entries(optInOverrides);
  if (overrideEntries.length > ROLLOUT_MAX_OVERRIDES) {
    return `At most ${ROLLOUT_MAX_OVERRIDES} opt-in overrides are allowed`;
  }
  for (const [subjectId, targetVariant] of overrideEntries) {
    if (
      isForbiddenSubjectKey(subjectId) ||
      !SUBJECT_ID_PATTERN.test(subjectId)
    ) {
      return `Invalid opt-in subject id: ${subjectId}`;
    }
    if (!validNames.has(targetVariant)) {
      return `Opt-in override for ${subjectId} references undeclared variant ${targetVariant}`;
    }
  }
  return null;
};

/** UTF-8 FNV-1a 32-bit hash returning an unsigned 32-bit integer. */
export const fnv1a32Utf8 = (input: string): number => {
  const bytes = new TextEncoder().encode(input);
  let hash = 0x81_1c_9d_c5;
  for (const byte of bytes) {
    // biome-ignore lint/suspicious/noBitwiseOperators: FNV-1a 32-bit hash uses unsigned XOR and shift
    hash ^= byte;
    // biome-ignore lint/suspicious/noBitwiseOperators: FNV-1a 32-bit hash uses unsigned XOR and shift
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  // biome-ignore lint/suspicious/noBitwiseOperators: FNV-1a 32-bit hash returns uint32
  return hash >>> 0;
};

export const assignRolloutVariant = (
  experiment: RolloutExperimentConfig,
  subjectId: string
): RolloutAssignmentResult => {
  if (isForbiddenSubjectKey(subjectId) || !SUBJECT_ID_PATTERN.test(subjectId)) {
    throw new RangeError("Invalid subjectId");
  }
  const configError = validateRolloutConfig(
    experiment.variants,
    experiment.optInOverrides
  );
  if (configError !== null) {
    throw new RangeError(configError);
  }
  const bucket =
    fnv1a32Utf8(`${experiment.experimentKey}:${subjectId}`) %
    ROLLOUT_TOTAL_WEIGHT_BPS;
  if (Object.hasOwn(experiment.optInOverrides, subjectId)) {
    const targetName = experiment.optInOverrides[subjectId];
    const overrideVariant = experiment.variants.find(
      (item) => item.name === targetName
    ) as RolloutVariantSpec;
    return {
      bucket,
      experimentKey: experiment.experimentKey,
      experimentStatus: experiment.status,
      matchedOverride: true,
      subjectId,
      variant: overrideVariant,
    };
  }
  let cumulative = 0;
  let chosen = experiment.variants[0] as RolloutVariantSpec;
  for (const arm of experiment.variants) {
    cumulative += arm.weightBps;
    if (bucket < cumulative) {
      chosen = arm;
      break;
    }
  }
  return {
    bucket,
    experimentKey: experiment.experimentKey,
    experimentStatus: experiment.status,
    matchedOverride: false,
    subjectId,
    variant: chosen,
  };
};

export const compareRolloutVariants = (
  experiment: Pick<RolloutExperimentConfig, "variants">,
  runs: readonly RolloutRunSample[]
): readonly RolloutArmSummary[] => {
  const buckets = new Map<
    string,
    {
      succeeded: number;
      failed: number;
      durations: number[];
      costSum: number;
    }
  >();
  for (const arm of experiment.variants) {
    buckets.set(arm.name, {
      costSum: 0,
      durations: [],
      failed: 0,
      succeeded: 0,
    });
  }
  for (const run of runs) {
    if (run.variant === null) continue;
    if (run.status !== "succeeded" && run.status !== "failed") continue;
    const entry = buckets.get(run.variant);
    if (!entry) continue;
    if (run.status === "succeeded") entry.succeeded += 1;
    else entry.failed += 1;
    if (
      typeof run.durationMs === "number" &&
      Number.isFinite(run.durationMs) &&
      run.durationMs >= 0
    ) {
      entry.durations.push(run.durationMs);
    }
    entry.costSum +=
      Number.isFinite(run.costUsd) && run.costUsd >= 0 ? run.costUsd : 0;
  }

  let baselineSuccessRate: number | null = null;
  return experiment.variants.map((arm, index) => {
    const entry = buckets.get(arm.name) as {
      succeeded: number;
      failed: number;
      durations: number[];
      costSum: number;
    };
    const totalRuns = entry.succeeded + entry.failed;
    const successRate =
      totalRuns > 0 ? round4(entry.succeeded / totalRuns) : null;
    if (index === 0) baselineSuccessRate = successRate;
    return {
      deltaSuccessRateVsBaseline:
        index === 0
          ? totalRuns > 0
            ? 0
            : null
          : successRate !== null && baselineSuccessRate !== null
            ? round4(successRate - baselineSuccessRate)
            : null,
      failedRuns: entry.failed,
      meanCostUsd: totalRuns > 0 ? round4(entry.costSum / totalRuns) : null,
      p95LatencyMs:
        entry.durations.length > 0
          ? round4(percentile(entry.durations, 95))
          : null,
      succeededRuns: entry.succeeded,
      successRate,
      totalRuns,
      variant: arm.name,
      weightBps: arm.weightBps,
    };
  });
};
