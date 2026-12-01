// Lightweight in-process telemetry: call counts, error counts and latency per operation name
// (for example the oRPC procedure path). It complements the OpenTelemetry port: OTel exports
// spans when an endpoint is configured; this recorder always answers "what is slow or failing
// in this process right now" for the inspection endpoint. Memory is bounded: a fixed number of
// names (the rest count under OTHER_OPERATION) and a fixed latency window per name. Nothing is
// durable; a restart starts from zero.

export const OTHER_OPERATION = "other" as const;
export const DEFAULT_MAX_OPERATIONS = 512;
export const DEFAULT_LATENCY_WINDOW = 200;
const NAME_MAX = 128;
const ERROR_CODE_MAX = 64;

export type OperationOutcome = "success" | "failure";

export type OperationObservation = Readonly<{
  name: string;
  durationMs: number;
  outcome: OperationOutcome;
  errorCode?: string;
}>;

export type OperationStats = Readonly<{
  name: string;
  count: number;
  errors: number;
  totalMs: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  lastErrorCode: string | null;
  lastSeenAt: string;
}>;

export type TelemetryRecorderOptions = Readonly<{
  maxOperations?: number;
  latencyWindow?: number;
  now?: () => Date;
  clock?: () => number;
}>;

export interface TelemetryRecorder {
  record: (observation: OperationObservation) => void;
  /** Runs `run`, records its latency and outcome under `name`, and returns or rethrows its result. */
  time: <T>(
    name: string,
    run: () => T | Promise<T>,
    errorCode?: (error: unknown) => string | undefined
  ) => Promise<T>;
  /** Slowest average first. */
  snapshot: () => readonly OperationStats[];
  reset: () => void;
}

interface MutableStats {
  count: number;
  errors: number;
  totalMs: number;
  maxMs: number;
  window: number[];
  lastErrorCode: string | null;
  lastSeenAt: string;
}

const positiveInteger = (
  value: number | undefined,
  fallback: number
): number =>
  value !== undefined && Number.isInteger(value) && value > 0
    ? value
    : fallback;

const cleanName = (value: string): string => {
  const cleaned = value.replace(/[^a-zA-Z0-9._:/-]+/gu, "-").slice(0, NAME_MAX);
  return cleaned.length === 0 ? OTHER_OPERATION : cleaned;
};

/** Nearest-rank percentile of an unsorted sample; 0 for an empty sample. */
export const percentile = (values: readonly number[], rank: number): number => {
  const sorted = [...values].sort((left, right) => left - right);
  const position = Math.max(1, Math.ceil((rank / 100) * sorted.length));
  let seen = 0;
  for (const value of sorted) {
    seen += 1;
    if (seen >= position) return value;
  }
  return 0;
};

export const createTelemetryRecorder = (
  options: TelemetryRecorderOptions = {}
): TelemetryRecorder => {
  const maxOperations = positiveInteger(
    options.maxOperations,
    DEFAULT_MAX_OPERATIONS
  );
  const latencyWindow = positiveInteger(
    options.latencyWindow,
    DEFAULT_LATENCY_WINDOW
  );
  const now = options.now ?? (() => new Date());
  const clock = options.clock ?? (() => performance.now());
  const operations = new Map<string, MutableStats>();

  const statsFor = (name: string): MutableStats => {
    const known = operations.get(name);
    if (known !== undefined) return known;
    const key = operations.size >= maxOperations ? OTHER_OPERATION : name;
    const existing = operations.get(key);
    if (existing !== undefined) return existing;
    const created: MutableStats = {
      count: 0,
      errors: 0,
      totalMs: 0,
      maxMs: 0,
      window: [],
      lastErrorCode: null,
      lastSeenAt: now().toISOString(),
    };
    operations.set(key, created);
    return created;
  };

  const record = (observation: OperationObservation): void => {
    const stats = statsFor(cleanName(observation.name));
    const raw = observation.durationMs;
    const duration =
      Number.isFinite(raw) && raw > 0 ? Math.round(raw * 1000) / 1000 : 0;
    stats.count += 1;
    stats.totalMs += duration;
    stats.maxMs = Math.max(stats.maxMs, duration);
    stats.window.push(duration);
    if (stats.window.length > latencyWindow) stats.window.shift();
    stats.lastSeenAt = now().toISOString();
    if (observation.outcome === "failure") {
      stats.errors += 1;
      stats.lastErrorCode = cleanName(observation.errorCode ?? "error").slice(
        0,
        ERROR_CODE_MAX
      );
    }
  };

  const time = async <T>(
    name: string,
    run: () => T | Promise<T>,
    errorCode?: (error: unknown) => string | undefined
  ): Promise<T> => {
    const started = clock();
    try {
      const result = await run();
      record({ name, durationMs: clock() - started, outcome: "success" });
      return result;
    } catch (error) {
      const code = errorCode?.(error);
      record({
        name,
        durationMs: clock() - started,
        outcome: "failure",
        ...(code === undefined ? {} : { errorCode: code }),
      });
      throw error;
    }
  };

  const snapshot = (): readonly OperationStats[] =>
    [...operations.entries()]
      .map(([name, stats]) => ({
        name,
        count: stats.count,
        errors: stats.errors,
        totalMs: Math.round(stats.totalMs * 1000) / 1000,
        avgMs: Math.round((stats.totalMs / stats.count) * 1000) / 1000,
        p50Ms: percentile(stats.window, 50),
        p95Ms: percentile(stats.window, 95),
        maxMs: stats.maxMs,
        lastErrorCode: stats.lastErrorCode,
        lastSeenAt: stats.lastSeenAt,
      }))
      .sort(
        (left, right) =>
          right.avgMs - left.avgMs || left.name.localeCompare(right.name)
      );

  return Object.freeze({
    record,
    time,
    snapshot,
    reset: () => operations.clear(),
  });
};
