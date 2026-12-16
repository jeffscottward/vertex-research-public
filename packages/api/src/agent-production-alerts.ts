import { containsCredential } from "@darkfactory/observability/redaction";
import { percentile } from "@darkfactory/observability/telemetry-hooks";

// Pure browser-safe evaluator and redaction validator for agent production alerting.
// Zero node:* imports; zero model calls in the alert evaluation loop.

export type AgentAlertMetricKind =
  | "error_rate"
  | "p95_latency_ms"
  | "outcome_score";

export type AgentAlertComparatorKind = "gte" | "lte";

export type AgentAlertEvalSample = Readonly<{
  status: string;
  rating: string | null;
  durationMs: number | null;
}>;

export type AgentAlertRuleLike = Readonly<{
  id: string;
  name: string;
  enabled: boolean;
  targetFramework: string | null;
  metric: AgentAlertMetricKind;
  comparator: AgentAlertComparatorKind;
  threshold: number;
  windowMinutes: number;
  minSamples: number;
  cooldownMinutes: number;
  lastTriggeredAt: Date | null;
}>;

export type AgentMetricWindowStats = Readonly<{
  terminalRuns: number;
  failedRuns: number;
  errorRate: number | null;
  latencySamples: number;
  p95LatencyMs: number | null;
  outcomeScoreMean: number | null;
}>;

export type AgentAlertRuleEvaluation =
  | Readonly<{
      triggered: false;
      reason:
        | "disabled"
        | "insufficient-samples"
        | "cooldown"
        | "below-threshold";
      observedValue: number | null;
      sampleCount: number;
      summary: string;
    }>
  | Readonly<{
      triggered: true;
      reason: "triggered";
      observedValue: number;
      sampleCount: number;
      summary: string;
    }>;

const PROVIDER_KEY_PATTERN =
  /(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})/i;
const IBKR_ACCOUNT_PATTERN = /\b(?:DU|DF|U|F)\d{5,9}\b/i;
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const JWT_PATTERN =
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/;
const URL_USERINFO_PATTERN = /:\/\/[^/\s@]+:[^/\s@]+@/;
const TAILNET_HOST_PATTERN = /\.ts\.net\b/i;
// C0/C1 control characters (excluding \t, \n, \r) plus Unicode bidi overrides.
const CONTROL_OR_BIDI_PATTERN =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;

/**
 * Rejects secrets, credentials, IBKR account IDs, emails, JWTs, URL userinfo,
 * tailnet hostnames, and control/bidi-override characters while allowing benign
 * research prose (such as "prompt:" or "body:").
 */
export const containsDisallowedAgentText = (value: string): boolean =>
  containsCredential(value) ||
  PROVIDER_KEY_PATTERN.test(value) ||
  IBKR_ACCOUNT_PATTERN.test(value) ||
  EMAIL_PATTERN.test(value) ||
  JWT_PATTERN.test(value) ||
  URL_USERINFO_PATTERN.test(value) ||
  TAILNET_HOST_PATTERN.test(value) ||
  CONTROL_OR_BIDI_PATTERN.test(value);

export const expectedComparatorForMetric = (
  metric: AgentAlertMetricKind
): AgentAlertComparatorKind => (metric === "outcome_score" ? "lte" : "gte");

export const isValidThresholdForMetric = (
  metric: AgentAlertMetricKind,
  threshold: number
): boolean => {
  if (!Number.isFinite(threshold)) return false;
  if (metric === "error_rate") return threshold > 0 && threshold <= 1;
  if (metric === "p95_latency_ms")
    return threshold > 0 && threshold <= 3_600_000;
  return threshold >= 0 && threshold < 1;
};

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

/**
 * Deterministic structured outcome yield per terminal run:
 * - succeeded with a stated/mapped rating -> 1.0
 * - succeeded without a rating -> 0.5
 * - failed -> 0.0
 */
export const outcomeScoreForRun = (sample: AgentAlertEvalSample): number => {
  if (sample.status === "failed") return 0;
  return sample.rating === null ? 0.5 : 1;
};

export const computeAgentMetricWindow = (
  samples: readonly AgentAlertEvalSample[]
): AgentMetricWindowStats => {
  const terminal = samples.filter(
    (item) => item.status === "succeeded" || item.status === "failed"
  );
  const terminalRuns = terminal.length;
  if (terminalRuns === 0) {
    return {
      errorRate: null,
      failedRuns: 0,
      latencySamples: 0,
      outcomeScoreMean: null,
      p95LatencyMs: null,
      terminalRuns: 0,
    };
  }
  let failedRuns = 0;
  let outcomeSum = 0;
  const durations: number[] = [];
  for (const run of terminal) {
    if (run.status === "failed") failedRuns += 1;
    outcomeSum += outcomeScoreForRun(run);
    if (
      typeof run.durationMs === "number" &&
      Number.isFinite(run.durationMs) &&
      run.durationMs >= 0
    ) {
      durations.push(run.durationMs);
    }
  }
  return {
    errorRate: round4(failedRuns / terminalRuns),
    failedRuns,
    latencySamples: durations.length,
    outcomeScoreMean: round4(outcomeSum / terminalRuns),
    p95LatencyMs:
      durations.length > 0 ? round4(percentile(durations, 95)) : null,
    terminalRuns,
  };
};

export const alertWindowBucket = (now: Date, cooldownMinutes: number): number =>
  Math.floor(now.getTime() / (cooldownMinutes * 60_000));

const metricSampleAndValue = (
  metric: AgentAlertMetricKind,
  stats: AgentMetricWindowStats
): Readonly<{ sampleCount: number; observedValue: number | null }> => {
  if (metric === "error_rate") {
    return { observedValue: stats.errorRate, sampleCount: stats.terminalRuns };
  }
  if (metric === "p95_latency_ms") {
    return {
      observedValue: stats.p95LatencyMs,
      sampleCount: stats.latencySamples,
    };
  }
  return {
    observedValue: stats.outcomeScoreMean,
    sampleCount: stats.terminalRuns,
  };
};

export const evaluateAgentAlertRule = (
  rule: AgentAlertRuleLike,
  samples: readonly AgentAlertEvalSample[],
  now: Date
): AgentAlertRuleEvaluation => {
  const stats = computeAgentMetricWindow(samples);
  const { sampleCount, observedValue } = metricSampleAndValue(
    rule.metric,
    stats
  );
  const scope = rule.targetFramework ?? "all";
  if (!rule.enabled) {
    return {
      observedValue,
      reason: "disabled",
      sampleCount,
      summary: `Rule disabled (${rule.metric}, framework=${scope}).`,
      triggered: false,
    };
  }
  if (sampleCount < rule.minSamples || observedValue === null) {
    return {
      observedValue,
      reason: "insufficient-samples",
      sampleCount,
      summary: `Insufficient samples (${sampleCount}/${rule.minSamples}) for ${rule.metric} (framework=${scope}).`,
      triggered: false,
    };
  }
  const breached =
    rule.comparator === "gte"
      ? observedValue >= rule.threshold
      : observedValue <= rule.threshold;
  if (!breached) {
    return {
      observedValue,
      reason: "below-threshold",
      sampleCount,
      summary: `${rule.metric}=${observedValue} within threshold ${rule.comparator} ${rule.threshold} (${sampleCount} samples, framework=${scope}).`,
      triggered: false,
    };
  }
  if (
    rule.lastTriggeredAt !== null &&
    now.getTime() - rule.lastTriggeredAt.getTime() <
      rule.cooldownMinutes * 60_000
  ) {
    return {
      observedValue,
      reason: "cooldown",
      sampleCount,
      summary: `${rule.metric}=${observedValue} breached ${rule.comparator} ${rule.threshold} but rule is in ${rule.cooldownMinutes}m cooldown.`,
      triggered: false,
    };
  }
  return {
    observedValue,
    reason: "triggered",
    sampleCount,
    summary: `${rule.metric}=${observedValue} breached ${rule.comparator} ${rule.threshold} over ${sampleCount} runs in ${rule.windowMinutes}m (framework=${scope}).`,
    triggered: true,
  };
};

/** Fixed numeric ntfy payload: never emits free-text rule names, prompts, or account data. */
export const formatOperationalAlertNotification = (
  rule: Pick<
    AgentAlertRuleLike,
    "metric" | "targetFramework" | "threshold" | "windowMinutes"
  >,
  observedValue: number,
  sampleCount: number
): Readonly<{ title: string; body: string }> => ({
  body: `framework=${rule.targetFramework ?? "all"} observed=${observedValue} threshold=${rule.threshold} samples=${sampleCount} window=${rule.windowMinutes}m`,
  title: `Vertex agent alert: ${rule.metric}`,
});
