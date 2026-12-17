// What: OpenTelemetry setup: resolves OTLP signal URLs and exports redacted spans/logs.
// Used by: apps/web/src/app/api/orpc/[...rest]/route.ts#initializeTelemetry.
// See: docs/debugging.md#logs; packages/observability/src/redaction.ts#redactSemanticEvent.
import {
  type Attributes,
  type Counter,
  type Histogram,
  isValidSpanId,
  isValidTraceId,
  ROOT_CONTEXT,
  SpanStatusCode,
  TraceFlags,
  trace,
} from "@opentelemetry/api";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import {
  defaultResource,
  resourceFromAttributes,
} from "@opentelemetry/resources";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";

import type {
  CorrelationContext,
  MetricObservation,
  SemanticEvent,
  SpanHandle,
  SpanInput,
  TelemetryRuntime,
  TelemetryRuntimeState,
} from "../port.ts";
import { scrubLogText } from "../logger.ts";
import { redact, redactSemanticEvent, scrubSecretText } from "../redaction.ts";

const INSTRUMENTATION_NAME = "@darkfactory/observability";
const ALLOWED_COUNTER_METRIC_NAMES = new Set([
  "darkfactory.semantic_event",
  "agent.tokens",
  "agent.tool_calls",
  "agent.retries",
]);
const ALLOWED_HISTOGRAM_METRIC_NAMES = new Set([
  "agent.turn_duration_ms",
  "agent.step_count",
  "agent.outcome_score",
]);
const ALLOWED_SEMANTIC_EVENT_NAMES = new Set([
  "feature-item.archived",
  "feature-item.created",
  "feature-item.updated",
]);
const ALLOWED_AGENT_MODES = new Set(["plan", "act"]);
const ALLOWED_AGENT_STOP_REASONS = new Set([
  "completed",
  "step_limit",
  "budget",
  "stopped",
  "error",
]);
const ALLOWED_AGENT_OUTCOME_STATUSES = new Set([
  "pending",
  "scored",
  "expired",
]);
const AGENT_ATTRIBUTE_MAX_LENGTH = 64;
const ALLOWED_OTLP_HEADER_NAMES = new Set([
  "authorization",
  "x-api-key",
  "x-honeycomb-dataset",
  "x-honeycomb-team",
  "x-otlp-api-key",
]);

export type OtlpSignalUrls = Readonly<{
  traces: string;
  metrics: string;
}>;

export type OtlpEndpointPolicy = Readonly<{
  allowedHosts: readonly string[];
  allowInsecureLocalhost?: boolean;
}>;

export type InitializeTelemetryOptions = Readonly<{
  enabled: boolean;
  serviceName?: string;
  otlpEndpoint?: string;
  otlpAllowedHosts?: readonly string[];
  allowInsecureOtlpLocalhost?: boolean;
  otlpHeaders?: Readonly<Record<string, string>>;
  testExport?: boolean;
  now?: () => number;
}>;

export type TelemetryTestExports = Readonly<{
  traces: InMemorySpanExporter;
  metrics: InMemoryMetricExporter;
}>;

export interface OpenTelemetryRuntime extends TelemetryRuntime {
  readonly testExports?: TelemetryTestExports;
}

const normalizedHostname = (hostname: string): string => {
  return hostname.toLowerCase().replace(/^\[|\]$/g, "");
};

const ipv4Parts = (hostname: string): number[] | undefined => {
  const parts = hostname.split(".");
  if (parts.length !== 4) return undefined;
  const numbers = parts.map((part) => Number(part));
  for (const value of numbers) {
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      return undefined;
    }
  }
  return numbers;
};

const isLoopbackHost = (hostname: string): boolean => {
  const normalized = normalizedHostname(hostname);
  const parts = ipv4Parts(normalized);
  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "::1" ||
    (parts !== undefined && parts[0] === 127)
  );
};

const isPrivateHost = (hostname: string): boolean => {
  const normalized = normalizedHostname(hostname);
  const parts = ipv4Parts(normalized);
  if (parts !== undefined) {
    const [first = 0, second = 0] = parts;
    return (
      first === 0 ||
      first === 10 ||
      first === 127 ||
      (first === 100 && second >= 64 && second <= 127) ||
      (first === 169 && second === 254) ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 198 && (second === 18 || second === 19)) ||
      first >= 224
    );
  }
  return (
    normalized === "::" ||
    normalized === "::1" ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    /^fe[89ab]/.test(normalized) ||
    normalized.startsWith("::ffff:") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    !normalized.includes(".")
  );
};

export const resolveOtlpSignalUrls = (
  endpoint: string,
  policy?: OtlpEndpointPolicy
): OtlpSignalUrls | undefined => {
  try {
    if (
      policy === undefined ||
      policy.allowedHosts.length === 0 ||
      policy.allowedHosts.length > 16
    ) {
      return undefined;
    }
    const base = new URL(endpoint);
    if (
      base.username.length > 0 ||
      base.password.length > 0 ||
      base.search.length > 0 ||
      base.hash.length > 0 ||
      base.pathname.length > 1024
    ) {
      return undefined;
    }

    const hostname = normalizedHostname(base.hostname);
    const allowedHosts = new Set(policy.allowedHosts.map(normalizedHostname));
    if (!allowedHosts.has(hostname)) return undefined;

    const loopback = isLoopbackHost(hostname);
    if (isPrivateHost(hostname) && !(loopback && policy.allowInsecureLocalhost))
      return undefined;
    if (
      base.protocol !== "https:" &&
      !(base.protocol === "http:" && loopback && policy.allowInsecureLocalhost)
    ) {
      return undefined;
    }

    const pathname = base.pathname.replace(/\/+$/, "");
    base.pathname = `${pathname}/v1/traces`;
    const traces = base.toString();
    base.pathname = `${pathname}/v1/metrics`;
    const metrics = base.toString();
    return Object.freeze({ traces, metrics });
  } catch {
    return undefined;
  }
};

type OtlpHeaderSnapshot =
  | Readonly<{
      valid: true;
      headers?: Readonly<Record<string, string>>;
    }>
  | Readonly<{ valid: false }>;

const snapshotOtlpHeaders = (
  input: Readonly<Record<string, string>> | undefined
): OtlpHeaderSnapshot => {
  if (input === undefined) return Object.freeze({ valid: true });
  try {
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) {
      return Object.freeze({ valid: false });
    }

    const headers: Record<string, string> = Object.create(null);
    // biome-ignore lint/suspicious/noForIn: tests pin for-in enumeration semantics for proxy and malformed header records.
    for (const rawName in input) {
      if (!Object.hasOwn(input, rawName)) continue;

      const name = rawName.toLowerCase();
      if (
        !ALLOWED_OTLP_HEADER_NAMES.has(name) ||
        Object.hasOwn(headers, name)
      ) {
        return Object.freeze({ valid: false });
      }
      const descriptor = Object.getOwnPropertyDescriptor(input, rawName);
      if (descriptor === undefined || !("value" in descriptor)) {
        return Object.freeze({ valid: false });
      }
      const value = descriptor.value;
      if (
        typeof value !== "string" ||
        value.length === 0 ||
        value.length > 4096 ||
        /[\r\n]/.test(value)
      ) {
        return Object.freeze({ valid: false });
      }
      headers[name] = value;
    }
    return Object.freeze({
      valid: true,
      headers: Object.freeze(headers),
    });
  } catch {
    return Object.freeze({ valid: false });
  }
};

const createInactiveRuntime = (
  state: TelemetryRuntimeState
): OpenTelemetryRuntime => {
  const withSpan = async <T>(
    input: SpanInput,
    run: (span: SpanHandle) => T | Promise<T>
  ): Promise<T> => {
    return await run(
      Object.freeze({
        correlation: Object.freeze({ ...input.correlation }),
        addEvent: (_event: SemanticEvent) => undefined,
        recordMetric: (_metric: MetricObservation) => undefined,
      })
    );
  };

  const settled = Promise.resolve();
  return Object.freeze({
    state: Object.freeze(state),
    withSpan,
    recordMetric: (_metric: MetricObservation) => undefined,
    forceFlush: () => settled,
    dispose: () => settled,
  });
};

const toAttributes = (input: unknown): Attributes => {
  const sanitized = redact(input);
  if (
    sanitized === null ||
    typeof sanitized !== "object" ||
    Array.isArray(sanitized)
  ) {
    return {};
  }

  const attributes: Attributes = {};
  for (const [key, value] of Object.entries(sanitized)) {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      attributes[key] = value;
    }
  }
  return attributes;
};

const readOwnString = (
  input: Readonly<Record<string, string | number | boolean>>,
  key: string
): string | undefined => {
  const descriptor = Object.getOwnPropertyDescriptor(input, key);
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    typeof descriptor.value !== "string"
  ) {
    return undefined;
  }
  return descriptor.value;
};

const sanitizeAgentLabel = (value: string): string | undefined => {
  const scrubbed = scrubLogText(scrubSecretText(value))
    .replace(/[\r\n\t]+/gu, " ")
    .trim()
    .slice(0, AGENT_ATTRIBUTE_MAX_LENGTH);
  return scrubbed.length > 0 ? scrubbed : undefined;
};

const semanticMetricAttributes = (
  input: MetricObservation["attributes"]
): Attributes => {
  if (input === undefined) return {};
  try {
    const rawEventName = readOwnString(input, "eventName");
    const rawOutcome = readOwnString(input, "outcome");
    const eventName =
      rawEventName !== undefined &&
      ALLOWED_SEMANTIC_EVENT_NAMES.has(rawEventName)
        ? rawEventName
        : undefined;
    const outcome =
      rawOutcome === "success" || rawOutcome === "failure"
        ? rawOutcome
        : undefined;
    return {
      ...(eventName === undefined ? {} : { eventName }),
      ...(outcome === undefined ? {} : { outcome }),
    };
  } catch {
    return {};
  }
};

const agentMetricAttributes = (
  input: MetricObservation["attributes"]
): Attributes => {
  if (input === undefined) return {};
  try {
    const attributes: Attributes = {};
    const rawMode = readOwnString(input, "mode");
    if (rawMode !== undefined && ALLOWED_AGENT_MODES.has(rawMode)) {
      attributes["mode"] = rawMode;
    }
    const rawStopReason = readOwnString(input, "stopReason");
    if (
      rawStopReason !== undefined &&
      ALLOWED_AGENT_STOP_REASONS.has(rawStopReason)
    ) {
      attributes["stopReason"] = rawStopReason;
    }
    const rawOutcomeStatus = readOwnString(input, "outcomeStatus");
    if (
      rawOutcomeStatus !== undefined &&
      ALLOWED_AGENT_OUTCOME_STATUSES.has(rawOutcomeStatus)
    ) {
      attributes["outcomeStatus"] = rawOutcomeStatus;
    }
    const rawAgent = readOwnString(input, "agent");
    if (rawAgent !== undefined) {
      const sanitized = sanitizeAgentLabel(rawAgent);
      if (sanitized !== undefined) attributes["agent"] = sanitized;
    }
    const rawVariant = readOwnString(input, "variant");
    if (rawVariant !== undefined) {
      const sanitized = sanitizeAgentLabel(rawVariant);
      if (sanitized !== undefined) attributes["variant"] = sanitized;
    }
    return attributes;
  } catch {
    return {};
  }
};

const eventAttributes = (event: SemanticEvent): Attributes => ({
  "event.id": event.eventId,
  ...(event.action === undefined ? {} : { "event.action": event.action }),
  ...(event.entityId === undefined ? {} : { "entity.id": event.entityId }),
  ...(event.entityType === undefined
    ? {}
    : { "entity.type": event.entityType }),
  ...(event.outcome === undefined ? {} : { "event.outcome": event.outcome }),
  ...(event.source === undefined ? {} : { "event.source": event.source }),
});

const createParentContext = (correlation: CorrelationContext) => {
  if (
    correlation.traceId === undefined ||
    correlation.spanId === undefined ||
    !isValidTraceId(correlation.traceId) ||
    !isValidSpanId(correlation.spanId)
  ) {
    return ROOT_CONTEXT;
  }

  return trace.setSpanContext(ROOT_CONTEXT, {
    traceId: correlation.traceId,
    spanId: correlation.spanId,
    traceFlags: TraceFlags.SAMPLED,
    isRemote: true,
  });
};

export const initializeTelemetry = (
  options: InitializeTelemetryOptions
): OpenTelemetryRuntime => {
  if (!options.enabled) return createInactiveRuntime({ status: "disabled" });
  if (
    options.serviceName === undefined ||
    options.serviceName.trim().length === 0
  ) {
    return createInactiveRuntime({
      status: "unconfigured",
      reason: "service-name-missing",
    });
  }
  const serviceName = options.serviceName.trim();

  const signalUrls =
    options.otlpEndpoint === undefined
      ? undefined
      : resolveOtlpSignalUrls(options.otlpEndpoint, {
          allowedHosts: options.otlpAllowedHosts ?? [],
          ...(options.allowInsecureOtlpLocalhost === undefined
            ? {}
            : {
                allowInsecureLocalhost: options.allowInsecureOtlpLocalhost,
              }),
        });
  if (options.otlpEndpoint !== undefined && signalUrls === undefined) {
    return createInactiveRuntime({
      status: "unconfigured",
      reason: "endpoint-invalid",
    });
  }
  const headerSnapshot = snapshotOtlpHeaders(options.otlpHeaders);
  if (!headerSnapshot.valid) {
    return createInactiveRuntime({
      status: "unconfigured",
      reason: "headers-invalid",
    });
  }
  if (!options.testExport && signalUrls === undefined) {
    return createInactiveRuntime({ status: "no-export" });
  }

  const headers = headerSnapshot.headers;
  const resource = defaultResource().merge(
    resourceFromAttributes({
      "service.name": serviceName,
    })
  );
  const traceExporter =
    options.testExport || signalUrls === undefined
      ? new InMemorySpanExporter()
      : new OTLPTraceExporter({
          url: signalUrls.traces,
          ...(headers === undefined ? {} : { headers: { ...headers } }),
        });
  const metricExporter =
    options.testExport || signalUrls === undefined
      ? new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE)
      : new OTLPMetricExporter({
          url: signalUrls.metrics,
          ...(headers === undefined ? {} : { headers: { ...headers } }),
        });
  const metricReader = new PeriodicExportingMetricReader({
    exporter: metricExporter,
  });
  const tracerProvider = new TracerProvider({
    resource,
    spanProcessors: [new SimpleSpanProcessor({ exporter: traceExporter })],
  });
  const meterProvider = new MeterProvider({
    resource,
    readers: [metricReader],
  });
  const tracer = tracerProvider.getTracer(INSTRUMENTATION_NAME);
  const meter = meterProvider.getMeter(INSTRUMENTATION_NAME);
  const counters = new Map<string, Counter>();
  const histograms = new Map<string, Histogram>();
  const now = options.now ?? Date.now;

  const recordMetric = (metric: MetricObservation): void => {
    if (!Number.isFinite(metric.value) || metric.value < 0) return;
    const kind = metric.kind ?? "counter";
    if (kind === "histogram") {
      if (!ALLOWED_HISTOGRAM_METRIC_NAMES.has(metric.name)) return;
      if (metric.name === "agent.outcome_score" && metric.value > 1) return;
      let histogram = histograms.get(metric.name);
      if (histogram === undefined) {
        histogram = meter.createHistogram(metric.name);
        histograms.set(metric.name, histogram);
      }
      histogram.record(metric.value, agentMetricAttributes(metric.attributes));
      return;
    }
    if (!ALLOWED_COUNTER_METRIC_NAMES.has(metric.name)) return;
    let counter = counters.get(metric.name);
    if (counter === undefined) {
      counter = meter.createCounter(metric.name);
      counters.set(metric.name, counter);
    }
    const attrs =
      metric.name === "darkfactory.semantic_event"
        ? semanticMetricAttributes(metric.attributes)
        : agentMetricAttributes(metric.attributes);
    counter.add(metric.value, attrs);
  };

  const withSpan = async <T>(
    input: SpanInput,
    run: (span: SpanHandle) => T | Promise<T>
  ): Promise<T> => {
    const startedAt = now();
    const parentContext = createParentContext(input.correlation);
    const procedure = input.procedure ?? input.correlation.procedure;
    const otelSpan = tracer.startSpan(
      input.name,
      {
        attributes: {
          ...toAttributes(input.attributes),
          "service.name": serviceName,
          "request.id": input.correlation.requestId,
          ...(procedure === undefined ? {} : { "rpc.procedure": procedure }),
          ...(input.correlation.route === undefined
            ? {}
            : { "http.route": input.correlation.route }),
        },
      },
      parentContext
    );
    const spanContext = otelSpan.spanContext();
    const correlation: CorrelationContext = Object.freeze({
      ...input.correlation,
      traceId: spanContext.traceId,
      spanId: spanContext.spanId,
    });
    const handle: SpanHandle = Object.freeze({
      correlation,
      addEvent: (event: SemanticEvent) => {
        const sanitized = redactSemanticEvent(event);
        return otelSpan.addEvent(sanitized.name, eventAttributes(sanitized));
      },
      recordMetric,
    });

    try {
      const result = await run(handle);
      const durationMs = Math.max(0, now() - startedAt);
      otelSpan.setAttributes({
        "darkfactory.outcome": "success",
        "darkfactory.duration_ms": durationMs,
      });
      otelSpan.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error) {
      const durationMs = Math.max(0, now() - startedAt);
      otelSpan.setAttributes({
        "darkfactory.outcome": "failure",
        "darkfactory.duration_ms": durationMs,
        "error.category": "application",
      });
      otelSpan.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      otelSpan.end();
    }
  };

  const testExports = options.testExport
    ? Object.freeze({
        traces: traceExporter as InMemorySpanExporter,
        metrics: metricExporter as InMemoryMetricExporter,
      })
    : undefined;

  let disposal: Promise<void> | undefined;
  const dispose = (): Promise<void> => {
    if (disposal !== undefined) return disposal;
    disposal = Promise.all([
      tracerProvider.shutdown(),
      meterProvider.shutdown(),
    ]).then(() => undefined);
    return disposal;
  };
  const forceFlush = (): Promise<void> => {
    if (disposal !== undefined) return disposal;
    return Promise.all([
      tracerProvider.forceFlush(),
      meterProvider.forceFlush(),
    ]).then(() => undefined);
  };

  return Object.freeze({
    state: Object.freeze({
      status: options.testExport
        ? ("in-memory" as const)
        : ("exporting" as const),
    }),
    ...(testExports === undefined ? {} : { testExports }),
    withSpan,
    recordMetric,
    forceFlush,
    dispose,
  });
};
