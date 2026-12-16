// Production-agent assurance primitives: non-binary [0, 1] outcome scoring with exponential
// time decay, bounded deferred event-driven outcome watchers with lazy expiry, deterministic
// Park-Miller modular basis-point A/B variant routing, variant outcome summaries, and redacted
// 4-bucket trajectory classification. Web-standard APIs only (browser and Worker safe).
import type { ChatTrace, ChatTraceOutcomeInput } from "./chat-trace.ts";

export const DEFAULT_WATCHER_CAPACITY = 500;
export const DEFAULT_GOLDEN_MIN_SCORE = 0.85;
export const DEFAULT_FAILURE_MAX_SCORE = 0.4;
const BASIS_POINTS_TOTAL = 10_000;
const SCORE_SCALE = 10_000;

export const clampUnitScore = (score: number): number => {
  if (!Number.isFinite(score)) {
    throw new RangeError("Score must be a finite number");
  }
  const clamped = Math.min(1, Math.max(0, score));
  const rounded = Math.round(clamped * SCORE_SCALE) / SCORE_SCALE;
  return rounded === 0 ? 0 : rounded;
};

export const computeDecayedScore = (
  rawScore: number,
  elapsedMs: number,
  decayHalfLifeMs?: number
): number => {
  const base = clampUnitScore(rawScore);
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
    throw new RangeError(
      "Elapsed milliseconds must be a finite non-negative number"
    );
  }
  if (decayHalfLifeMs === undefined) return base;
  if (!Number.isFinite(decayHalfLifeMs) || decayHalfLifeMs <= 0) {
    throw new RangeError("Decay half-life must be a finite positive number");
  }
  if (elapsedMs === 0) return base;
  return clampUnitScore(base * 0.5 ** (elapsedMs / decayHalfLifeMs));
};

// ---------------------------------------------------------------------------
// Deferred event-driven outcome watcher

export type OutcomeWatcherStatus = "open" | "resolved" | "expired";

export type DeferredOutcomeRegistration = Readonly<{
  traceId: string;
  eventType: string;
  matchKey: string;
  timeoutMs: number;
  decayHalfLifeMs?: number;
  absentScore?: number;
  reason?: string;
}>;

export type DeferredOutcomeEvent = Readonly<{
  eventType: string;
  matchKey: string;
  rawScore: number;
  occurredAtMs?: number;
  reason?: string;
}>;

export type OutcomeWatcherRecord = Readonly<{
  watcherId: string;
  traceId: string;
  eventType: string;
  matchKey: string;
  registeredAtMs: number;
  expiresAtMs: number;
  decayHalfLifeMs: number | null;
  absentScore: number;
  status: OutcomeWatcherStatus;
  resolvedAtMs: number | null;
  finalScore: number | null;
}>;

export type OutcomeWatcherOptions = Readonly<{
  onOutcome: (traceId: string, outcome: ChatTraceOutcomeInput) => void;
  capacity?: number;
  now?: () => number;
  createId?: () => string;
}>;

export interface DeferredOutcomeWatcher {
  register: (input: DeferredOutcomeRegistration) => OutcomeWatcherRecord;
  receiveEvent: (
    event: DeferredOutcomeEvent
  ) => readonly OutcomeWatcherRecord[];
  expireDue: (nowMs?: number) => readonly OutcomeWatcherRecord[];
  get: (watcherId: string) => OutcomeWatcherRecord | null;
  listOpen: () => readonly OutcomeWatcherRecord[];
  reset: () => void;
}

type MutableWatcher = {
  -readonly [Key in keyof OutcomeWatcherRecord]: OutcomeWatcherRecord[Key];
};

const freezeWatcher = (record: MutableWatcher): OutcomeWatcherRecord =>
  Object.freeze({ ...record });

const nonEmptyTrimmed = (value: string, label: string): string => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new RangeError(`${label} must be a non-empty string`);
  }
  return trimmed;
};

export const createOutcomeWatcher = (
  options: OutcomeWatcherOptions
): DeferredOutcomeWatcher => {
  const capacity =
    options.capacity !== undefined &&
    Number.isInteger(options.capacity) &&
    options.capacity > 0
      ? options.capacity
      : DEFAULT_WATCHER_CAPACITY;
  const now = options.now ?? (() => Date.now());
  const createId = options.createId ?? (() => crypto.randomUUID());
  const watchers = new Map<string, MutableWatcher>();

  const expireDue = (
    nowMs: number = now()
  ): readonly OutcomeWatcherRecord[] => {
    if (!Number.isFinite(nowMs)) {
      throw new RangeError("Timestamp must be a finite number");
    }
    const expired: OutcomeWatcherRecord[] = [];
    for (const watcher of watchers.values()) {
      if (watcher.status !== "open" || nowMs < watcher.expiresAtMs) continue;
      watcher.status = "expired";
      watcher.resolvedAtMs = nowMs;
      watcher.finalScore = watcher.absentScore;
      options.onOutcome(watcher.traceId, {
        status: "expired",
        score: watcher.absentScore,
        reason: "outcome_timeout",
      });
      expired.push(freezeWatcher(watcher));
    }
    return Object.freeze(expired);
  };

  const register = (
    input: DeferredOutcomeRegistration
  ): OutcomeWatcherRecord => {
    const traceId = nonEmptyTrimmed(input.traceId, "traceId");
    const eventType = nonEmptyTrimmed(input.eventType, "eventType");
    const matchKey = nonEmptyTrimmed(input.matchKey, "matchKey");
    if (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) {
      throw new RangeError("timeoutMs must be a finite positive number");
    }
    if (
      input.decayHalfLifeMs !== undefined &&
      (!Number.isFinite(input.decayHalfLifeMs) || input.decayHalfLifeMs <= 0)
    ) {
      throw new RangeError("decayHalfLifeMs must be a finite positive number");
    }
    const absentScore = clampUnitScore(input.absentScore ?? 0);
    const registeredAtMs = now();
    const record: MutableWatcher = {
      watcherId: createId(),
      traceId,
      eventType,
      matchKey,
      registeredAtMs,
      expiresAtMs: registeredAtMs + input.timeoutMs,
      decayHalfLifeMs: input.decayHalfLifeMs ?? null,
      absentScore,
      status: "open",
      resolvedAtMs: null,
      finalScore: null,
    };
    watchers.set(record.watcherId, record);
    for (const oldest of watchers.keys()) {
      if (watchers.size <= capacity) break;
      watchers.delete(oldest);
    }
    options.onOutcome(traceId, {
      status: "pending",
      score: null,
      reason: input.reason ?? null,
    });
    return freezeWatcher(record);
  };

  const receiveEvent = (
    event: DeferredOutcomeEvent
  ): readonly OutcomeWatcherRecord[] => {
    const eventType = nonEmptyTrimmed(event.eventType, "eventType");
    const matchKey = nonEmptyTrimmed(event.matchKey, "matchKey");
    const occurredAtMs = event.occurredAtMs ?? now();
    if (!Number.isFinite(occurredAtMs)) {
      throw new RangeError("occurredAtMs must be a finite number");
    }
    // Validate score eagerly even when no watcher matches.
    clampUnitScore(event.rawScore);
    expireDue(occurredAtMs);
    const resolved: OutcomeWatcherRecord[] = [];
    for (const watcher of watchers.values()) {
      if (
        watcher.status !== "open" ||
        watcher.eventType !== eventType ||
        watcher.matchKey !== matchKey
      ) {
        continue;
      }
      const elapsedMs = Math.max(0, occurredAtMs - watcher.registeredAtMs);
      const score = computeDecayedScore(
        event.rawScore,
        elapsedMs,
        watcher.decayHalfLifeMs ?? undefined
      );
      watcher.status = "resolved";
      watcher.resolvedAtMs = occurredAtMs;
      watcher.finalScore = score;
      options.onOutcome(watcher.traceId, {
        status: "scored",
        score,
        reason: event.reason ?? null,
      });
      resolved.push(freezeWatcher(watcher));
    }
    return Object.freeze(resolved);
  };

  const get = (watcherId: string): OutcomeWatcherRecord | null => {
    expireDue();
    const record = watchers.get(watcherId);
    return record === undefined ? null : freezeWatcher(record);
  };

  const listOpen = (): readonly OutcomeWatcherRecord[] => {
    expireDue();
    return Object.freeze(
      [...watchers.values()]
        .filter((watcher) => watcher.status === "open")
        .map(freezeWatcher)
    );
  };

  return Object.freeze({
    register,
    receiveEvent,
    expireDue,
    get,
    listOpen,
    reset: () => watchers.clear(),
  });
};

// ---------------------------------------------------------------------------
// Deterministic A/B variant routing and outcome aggregation

export type VariantArm = Readonly<{
  name: string;
  weightBps: number;
  promptVersion?: string;
  toolsetVersion?: string;
  model?: string;
}>;

export type VariantExperimentConfig = Readonly<{
  experimentId: string;
  variants: readonly VariantArm[];
  optInOverrides?: Readonly<Record<string, string>>;
}>;

export type VariantAssignment = Readonly<{
  experimentId: string;
  variant: string;
  bucket: number;
  matchedOverride: boolean;
  promptVersion: string | null;
  toolsetVersion: string | null;
  model: string | null;
}>;

const HASH_MODULUS = 2_147_483_647;
const HASH_MULTIPLIER = 48_271;

const stableHashBucket = (input: string): number => {
  let hash = 1_047_291;
  for (let index = 0; index < input.length; index += 1) {
    hash =
      (hash * HASH_MULTIPLIER + input.charCodeAt(index) + 1) % HASH_MODULUS;
  }
  hash = (hash * HASH_MULTIPLIER) % HASH_MODULUS;
  hash = (hash * HASH_MULTIPLIER) % HASH_MODULUS;
  return hash % BASIS_POINTS_TOTAL;
};

const indexExperimentVariants = (
  variants: readonly VariantArm[]
): ReadonlyMap<string, VariantArm> => {
  if (variants.length === 0) {
    throw new RangeError("Experiment must declare at least one variant");
  }
  const byName = new Map<string, VariantArm>();
  let totalBps = 0;
  for (const arm of variants) {
    const name = nonEmptyTrimmed(arm.name, "variant.name");
    if (byName.has(name)) {
      throw new RangeError(`Duplicate variant name: ${name}`);
    }
    if (!Number.isInteger(arm.weightBps) || arm.weightBps < 0) {
      throw new RangeError("Variant weightBps must be a non-negative integer");
    }
    byName.set(name, arm);
    totalBps += arm.weightBps;
  }
  if (totalBps !== BASIS_POINTS_TOTAL) {
    throw new RangeError(
      `Variant weights must sum to ${BASIS_POINTS_TOTAL} basis points`
    );
  }
  return byName;
};

const buildAssignment = (
  experimentId: string,
  arm: VariantArm,
  bucket: number,
  matchedOverride: boolean
): VariantAssignment =>
  Object.freeze({
    experimentId,
    variant: arm.name.trim(),
    bucket,
    matchedOverride,
    promptVersion: arm.promptVersion ?? null,
    toolsetVersion: arm.toolsetVersion ?? null,
    model: arm.model ?? null,
  });

export const assignVariant = (
  config: VariantExperimentConfig,
  subjectId: string
): VariantAssignment => {
  const experimentId = nonEmptyTrimmed(config.experimentId, "experimentId");
  const normalizedSubject = nonEmptyTrimmed(subjectId, "subjectId");
  const byName = indexExperimentVariants(config.variants);
  const bucket = stableHashBucket(`${experimentId}:${normalizedSubject}`);
  const overrideName =
    config.optInOverrides !== undefined &&
    Object.hasOwn(config.optInOverrides, normalizedSubject)
      ? config.optInOverrides[normalizedSubject]
      : undefined;
  if (overrideName !== undefined) {
    const normalizedOverride = overrideName.trim();
    const overrideArm = byName.get(normalizedOverride);
    if (overrideArm === undefined) {
      throw new RangeError(`Unknown override variant: ${overrideName}`);
    }
    return buildAssignment(experimentId, overrideArm, bucket, true);
  }
  let cumulative = 0;
  let chosen = config.variants.at(-1) as VariantArm;
  for (const arm of config.variants) {
    cumulative += arm.weightBps;
    if (bucket < cumulative) {
      chosen = arm;
      break;
    }
  }
  return buildAssignment(experimentId, chosen, bucket, false);
};

export type VariantSummary = Readonly<{
  variant: string;
  total: number;
  scored: number;
  expired: number;
  pending: number;
  errors: number;
  meanScore: number | null;
  minScore: number | null;
  maxScore: number | null;
  deltaVsControl: number | null;
}>;

const roundScore = (value: number): number => {
  const rounded = Math.round(value * SCORE_SCALE) / SCORE_SCALE;
  return rounded === 0 ? 0 : rounded;
};

export const summarizeVariants = (
  traces: readonly ChatTrace[],
  controlVariant?: string
): readonly VariantSummary[] => {
  const grouped = new Map<
    string,
    {
      total: number;
      scored: number;
      expired: number;
      pending: number;
      errors: number;
      scores: number[];
    }
  >();
  for (const trace of traces) {
    const key = trace.variant ?? "unassigned";
    let stats = grouped.get(key);
    if (stats === undefined) {
      stats = {
        total: 0,
        scored: 0,
        expired: 0,
        pending: 0,
        errors: 0,
        scores: [],
      };
      grouped.set(key, stats);
    }
    stats.total += 1;
    if (trace.status === "error") stats.errors += 1;
    if (trace.outcome.status === "scored") stats.scored += 1;
    else if (trace.outcome.status === "expired") stats.expired += 1;
    else stats.pending += 1;
    if (trace.outcome.score !== null) {
      stats.scores.push(trace.outcome.score);
    }
  }
  const controlScores =
    controlVariant === undefined
      ? undefined
      : grouped.get(controlVariant)?.scores;
  const controlMean =
    controlScores !== undefined && controlScores.length > 0
      ? controlScores.reduce((sum, score) => sum + score, 0) /
        controlScores.length
      : null;

  return Object.freeze(
    [...grouped.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([variant, stats]) => {
        const hasScores = stats.scores.length > 0;
        const mean = hasScores
          ? stats.scores.reduce((sum, score) => sum + score, 0) /
            stats.scores.length
          : null;
        return Object.freeze({
          variant,
          total: stats.total,
          scored: stats.scored,
          expired: stats.expired,
          pending: stats.pending,
          errors: stats.errors,
          meanScore: mean === null ? null : roundScore(mean),
          minScore: hasScores ? roundScore(Math.min(...stats.scores)) : null,
          maxScore: hasScores ? roundScore(Math.max(...stats.scores)) : null,
          deltaVsControl:
            mean === null || controlMean === null
              ? null
              : roundScore(mean - controlMean),
        });
      })
  );
};

// ---------------------------------------------------------------------------
// Redacted 4-bucket trajectory classification

export type TrajectoryBucket = "golden" | "failure" | "middling" | "pending";

export type TrajectoryClassificationOptions = Readonly<{
  goldenMinScore?: number;
  failureMaxScore?: number;
}>;

export type TrajectoryClassification = Readonly<{
  bucket: TrajectoryBucket;
  traceId: string;
  sessionId: string | null;
  variant: string | null;
  promptVersion: string | null;
  status: ChatTrace["status"];
  outcomeStatus: ChatTrace["outcome"]["status"];
  score: number | null;
  errorCode: string | null;
  durationMs: number | null;
  inputTokens: number;
  outputTokens: number;
  spanCount: number;
  reasons: readonly string[];
}>;

export type TrajectorySummary = Readonly<{
  golden: number;
  failure: number;
  middling: number;
  pending: number;
  total: number;
}>;

const validateThresholds = (
  options?: TrajectoryClassificationOptions
): Readonly<{ goldenMinScore: number; failureMaxScore: number }> => {
  const goldenMinScore = options?.goldenMinScore ?? DEFAULT_GOLDEN_MIN_SCORE;
  const failureMaxScore = options?.failureMaxScore ?? DEFAULT_FAILURE_MAX_SCORE;
  const finite =
    Number.isFinite(goldenMinScore) && Number.isFinite(failureMaxScore);
  if (
    !finite ||
    failureMaxScore < 0 ||
    goldenMinScore > 1 ||
    failureMaxScore >= goldenMinScore
  ) {
    throw new RangeError(
      "Thresholds must satisfy 0 <= failureMaxScore < goldenMinScore <= 1"
    );
  }
  return { goldenMinScore, failureMaxScore };
};

export const classifyTrajectory = (
  trace: ChatTrace,
  options?: TrajectoryClassificationOptions
): TrajectoryClassification => {
  const { goldenMinScore, failureMaxScore } = validateThresholds(options);
  const reasons: string[] = [];
  let bucket: TrajectoryBucket;
  if (trace.status === "error") {
    bucket = "failure";
    reasons.push("trace_error");
  } else if (trace.outcome.status === "expired") {
    bucket = "failure";
    reasons.push("outcome_expired");
  } else if (
    trace.outcome.score !== null &&
    trace.outcome.score <= failureMaxScore
  ) {
    bucket = "failure";
    reasons.push("score_below_failure_threshold");
  } else if (trace.status === "open" || trace.outcome.status === "pending") {
    bucket = "pending";
    reasons.push(trace.status === "open" ? "trace_open" : "outcome_pending");
  } else if (
    trace.outcome.score !== null &&
    trace.outcome.score >= goldenMinScore
  ) {
    bucket = "golden";
    reasons.push("score_meets_golden_threshold");
  } else {
    bucket = "middling";
    reasons.push("score_between_thresholds");
  }

  return Object.freeze({
    bucket,
    traceId: trace.traceId,
    sessionId: trace.sessionId,
    variant: trace.variant,
    promptVersion: trace.promptVersion,
    status: trace.status,
    outcomeStatus: trace.outcome.status,
    score: trace.outcome.score,
    errorCode: trace.errorCode,
    durationMs: trace.durationMs,
    inputTokens: trace.inputTokens,
    outputTokens: trace.outputTokens,
    spanCount: trace.spans.length,
    reasons: Object.freeze(reasons),
  });
};

export const summarizeTrajectories = (
  traces: readonly ChatTrace[],
  options?: TrajectoryClassificationOptions
): TrajectorySummary => {
  validateThresholds(options);
  let golden = 0;
  let failure = 0;
  let middling = 0;
  let pending = 0;
  for (const trace of traces) {
    const { bucket } = classifyTrajectory(trace, options);
    if (bucket === "golden") golden += 1;
    else if (bucket === "failure") failure += 1;
    else if (bucket === "middling") middling += 1;
    else pending += 1;
  }
  return Object.freeze({
    golden,
    failure,
    middling,
    pending,
    total: traces.length,
  });
};
