import { describe, expect, it } from "vitest";

import {
  type AgentAlertRuleLike,
  alertWindowBucket,
  computeAgentMetricWindow,
  containsDisallowedAgentText,
  evaluateAgentAlertRule,
  expectedComparatorForMetric,
  formatOperationalAlertNotification,
  isValidThresholdForMetric,
  outcomeScoreForRun,
} from "./agent-production-alerts.ts";

const NOW = new Date("2026-12-15T18:00:00.000Z");

const baseRule = (
  overrides: Partial<AgentAlertRuleLike> = {}
): AgentAlertRuleLike => ({
  comparator: "gte",
  cooldownMinutes: 60,
  enabled: true,
  id: "rule-1",
  lastTriggeredAt: null,
  metric: "error_rate",
  minSamples: 4,
  name: "TradingAgents error spike",
  targetFramework: "tradingagents",
  threshold: 0.25,
  windowMinutes: 60,
  ...overrides,
});

describe("agent-production-alerts", () => {
  it("rejects credentials, IBKR IDs, emails, JWTs, URL userinfo, tailnet hosts, and control/bidi chars while allowing benign prose", () => {
    expect(
      containsDisallowedAgentText(
        "prompt: focus on NVDA Q3 margins; body: clean"
      )
    ).toBe(false);
    expect(
      containsDisallowedAgentText("sk-proj-1234567890abcdef1234567890")
    ).toBe(true);
    expect(containsDisallowedAgentText("account DU1234567 balance")).toBe(true);
    expect(containsDisallowedAgentText("account DF987654")).toBe(true);
    expect(containsDisallowedAgentText("account U12345678")).toBe(true);
    expect(containsDisallowedAgentText("account F543210")).toBe(true);
    expect(containsDisallowedAgentText("owner@example.com")).toBe(true);
    expect(
      containsDisallowedAgentText(
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123456"
      )
    ).toBe(true);
    expect(
      containsDisallowedAgentText("https://user:pass@internal.local/path")
    ).toBe(true);
    expect(
      containsDisallowedAgentText(
        "https://docs.example.org:8443/path?x=1#frag and http://host/path?a=b@c"
      )
    ).toBe(false);
    expect(
      containsDisallowedAgentText(
        "https://user@host/path and ://!:!:!:!:!:!:!:!:"
      )
    ).toBe(false);
    expect(
      containsDisallowedAgentText("see omarchy-rig.example.ts.net/reports")
    ).toBe(true);
    expect(containsDisallowedAgentText("bidi\u202eoverride")).toBe(true);
    expect(containsDisallowedAgentText("null\u0000byte")).toBe(true);
  });

  it("maps comparators and validates metric thresholds", () => {
    expect(expectedComparatorForMetric("error_rate")).toBe("gte");
    expect(expectedComparatorForMetric("p95_latency_ms")).toBe("gte");
    expect(expectedComparatorForMetric("outcome_score")).toBe("lte");

    expect(isValidThresholdForMetric("error_rate", 0.2)).toBe(true);
    expect(isValidThresholdForMetric("error_rate", 0)).toBe(false);
    expect(isValidThresholdForMetric("error_rate", 1.1)).toBe(false);
    expect(isValidThresholdForMetric("error_rate", Number.NaN)).toBe(false);

    expect(isValidThresholdForMetric("p95_latency_ms", 15_000)).toBe(true);
    expect(isValidThresholdForMetric("p95_latency_ms", 0)).toBe(false);
    expect(isValidThresholdForMetric("p95_latency_ms", 4_000_000)).toBe(false);

    expect(isValidThresholdForMetric("outcome_score", 0.6)).toBe(true);
    expect(isValidThresholdForMetric("outcome_score", 0)).toBe(true);
    expect(isValidThresholdForMetric("outcome_score", 1)).toBe(false);
    expect(isValidThresholdForMetric("outcome_score", -0.1)).toBe(false);
  });

  it("computes window stats ignoring non-terminal runs and scoring rated/unrated/failed deterministically", () => {
    expect(
      outcomeScoreForRun({ durationMs: 100, rating: "buy", status: "failed" })
    ).toBe(0);
    expect(
      outcomeScoreForRun({
        durationMs: 100,
        rating: "buy",
        status: "succeeded",
      })
    ).toBe(1);
    expect(
      outcomeScoreForRun({ durationMs: 100, rating: null, status: "succeeded" })
    ).toBe(0.5);

    expect(
      computeAgentMetricWindow([
        { durationMs: null, rating: null, status: "queued" },
        { durationMs: null, rating: null, status: "running" },
        { durationMs: 500, rating: null, status: "cancelled" },
      ])
    ).toEqual({
      errorRate: null,
      failedRuns: 0,
      latencySamples: 0,
      outcomeScoreMean: null,
      p95LatencyMs: null,
      terminalRuns: 0,
    });

    const stats = computeAgentMetricWindow([
      { durationMs: 1000, rating: "buy", status: "succeeded" },
      { durationMs: 2000, rating: null, status: "succeeded" },
      { durationMs: null, rating: null, status: "failed" },
      { durationMs: -5, rating: null, status: "failed" },
    ]);
    expect(stats.terminalRuns).toBe(4);
    expect(stats.failedRuns).toBe(2);
    expect(stats.errorRate).toBe(0.5);
    expect(stats.latencySamples).toBe(2);
    expect(stats.p95LatencyMs).toBe(2000);
    expect(stats.outcomeScoreMean).toBe(0.375);

    const noDurations = computeAgentMetricWindow([
      { durationMs: null, rating: null, status: "failed" },
    ]);
    expect(noDurations.p95LatencyMs).toBeNull();
  });

  it("evaluates disabled, insufficient-samples, below-threshold, cooldown, and triggered states across all 3 metrics", () => {
    const samples = [
      { durationMs: 500, rating: "buy", status: "succeeded" },
      { durationMs: 800, rating: "hold", status: "succeeded" },
      { durationMs: 2500, rating: null, status: "failed" },
      { durationMs: 5000, rating: null, status: "failed" },
    ];

    expect(
      evaluateAgentAlertRule(baseRule({ enabled: false }), samples, NOW).reason
    ).toBe("disabled");

    // p95_latency_ms uses metric-specific latencySamples, not totalRuns!
    const mostlyNullDurations = [
      { durationMs: null, rating: null, status: "failed" },
      { durationMs: null, rating: null, status: "failed" },
      { durationMs: null, rating: null, status: "failed" },
      { durationMs: 9000, rating: null, status: "failed" },
    ];
    expect(
      evaluateAgentAlertRule(
        baseRule({
          metric: "p95_latency_ms",
          minSamples: 2,
          targetFramework: null,
          threshold: 5000,
        }),
        mostlyNullDurations,
        NOW
      ).reason
    ).toBe("insufficient-samples");

    expect(
      evaluateAgentAlertRule(baseRule({ threshold: 0.75 }), samples, NOW).reason
    ).toBe("below-threshold");

    expect(
      evaluateAgentAlertRule(
        baseRule({
          cooldownMinutes: 60,
          lastTriggeredAt: new Date(NOW.getTime() - 10 * 60_000),
        }),
        samples,
        NOW
      ).reason
    ).toBe("cooldown");

    const errorTriggered = evaluateAgentAlertRule(baseRule(), samples, NOW);
    expect(errorTriggered.triggered).toBe(true);
    expect(errorTriggered.observedValue).toBe(0.5);
    expect(errorTriggered.sampleCount).toBe(4);

    const latencyTriggered = evaluateAgentAlertRule(
      baseRule({
        comparator: "gte",
        metric: "p95_latency_ms",
        threshold: 4000,
      }),
      samples,
      NOW
    );
    expect(latencyTriggered.triggered).toBe(true);
    expect(latencyTriggered.observedValue).toBe(5000);

    const outcomeTriggered = evaluateAgentAlertRule(
      baseRule({ comparator: "lte", metric: "outcome_score", threshold: 0.6 }),
      samples,
      NOW
    );
    expect(outcomeTriggered.triggered).toBe(true);
    expect(outcomeTriggered.observedValue).toBe(0.5);

    const outcomeHealthy = evaluateAgentAlertRule(
      baseRule({ comparator: "lte", metric: "outcome_score", threshold: 0.4 }),
      samples,
      NOW
    );
    expect(outcomeHealthy.triggered).toBe(false);
    expect(outcomeHealthy.reason).toBe("below-threshold");
  });

  it("computes deterministic window buckets and fixed numeric operational ntfy payloads", () => {
    expect(alertWindowBucket(NOW, 60)).toBe(
      Math.floor(NOW.getTime() / (60 * 60_000))
    );
    const msg = formatOperationalAlertNotification(
      {
        metric: "error_rate",
        targetFramework: null,
        threshold: 0.25,
        windowMinutes: 60,
      },
      0.5,
      10
    );
    expect(msg.title).toBe("Vertex agent alert: error_rate");
    expect(msg.body).toBe(
      "framework=all observed=0.5 threshold=0.25 samples=10 window=60m"
    );
    const scopedMsg = formatOperationalAlertNotification(
      {
        metric: "p95_latency_ms",
        targetFramework: "tradingagents",
        threshold: 5000,
        windowMinutes: 30,
      },
      6200,
      8
    );
    expect(scopedMsg.body).toContain("framework=tradingagents");
  });
});
