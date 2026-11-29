import { redactLogFields } from "./logger.ts";

// Agent chat tracing: one trace per chat turn, with spans for the prompt build, each model call,
// each tool step and each tool call. Spans carry timing, token counts, status and small metadata
// attributes; they never carry prompt text, tool arguments, tool results or reply text. Attribute
// values are limited to numbers, booleans and short strings, and pass the logger's redaction
// (secrets by key name and value, broker account ids, provider keys). The tracer keeps the most
// recent traces in memory for the inspection endpoint; it is not a durable store.

export const DEFAULT_TRACE_CAPACITY = 50;
export const DEFAULT_MAX_SPANS_PER_TRACE = 200;
const ATTRIBUTE_KEYS_MAX = 16;
const ATTRIBUTE_TEXT_MAX = 120;
const NAME_MAX = 96;

export type ChatSpanKind = "prompt" | "model" | "step" | "tool";
export type ChatSpanStatus = "ok" | "error" | "open";
export type ChatTraceStatus = "ok" | "error" | "open";

export type ChatAttributeValue = string | number | boolean;
export type ChatAttributes = Readonly<Record<string, ChatAttributeValue>>;

export type ChatTokenUsage = Readonly<{
  inputTokens: number;
  outputTokens: number;
}>;

export type ChatSpan = Readonly<{
  spanId: string;
  parentSpanId: string | null;
  kind: ChatSpanKind;
  name: string;
  startOffsetMs: number;
  durationMs: number | null;
  status: ChatSpanStatus;
  inputTokens: number;
  outputTokens: number;
  errorCode: string | null;
  attributes: ChatAttributes;
}>;

export type ChatTrace = Readonly<{
  traceId: string;
  name: string;
  requestId: string | null;
  model: string | null;
  startedAt: string;
  durationMs: number | null;
  status: ChatTraceStatus;
  inputTokens: number;
  outputTokens: number;
  errorCode: string | null;
  droppedSpans: number;
  attributes: ChatAttributes;
  spans: readonly ChatSpan[];
}>;

export type ChatSpanEnd = Readonly<{
  status?: "ok" | "error";
  errorCode?: string;
  usage?: ChatTokenUsage;
  attributes?: Readonly<Record<string, unknown>>;
}>;

export interface ChatSpanHandle {
  readonly spanId: string;
  end: (result?: ChatSpanEnd) => void;
}

export type ChatSpanStart = Readonly<{
  kind: ChatSpanKind;
  name: string;
  parentSpanId?: string;
  attributes?: Readonly<Record<string, unknown>>;
}>;

export interface ChatTraceHandle {
  readonly traceId: string;
  span: (start: ChatSpanStart) => ChatSpanHandle;
  end: (result?: ChatSpanEnd) => void;
}

export type ChatTraceStart = Readonly<{
  name: string;
  requestId?: string;
  model?: string;
  attributes?: Readonly<Record<string, unknown>>;
}>;

export type ChatTracerOptions = Readonly<{
  capacity?: number;
  maxSpansPerTrace?: number;
  now?: () => Date;
  clock?: () => number;
  createId?: () => string;
}>;

export interface ChatTracer {
  start: (start: ChatTraceStart) => ChatTraceHandle;
  /** Newest first. */
  list: (limit?: number) => readonly ChatTrace[];
  get: (traceId: string) => ChatTrace | null;
  reset: () => void;
}

type MutableSpan = {
  -readonly [Key in keyof ChatSpan]: ChatSpan[Key];
};
type MutableTrace = {
  -readonly [Key in keyof ChatTrace]: ChatTrace[Key];
} & { spans: MutableSpan[]; startedClock: number };

const shortText = (value: string, max: number): string =>
  value.replace(/[\r\n\t]+/gu, " ").slice(0, max);

const tokenCount = (value: number): number =>
  Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

const elapsed = (from: number, to: number): number =>
  Math.max(0, Math.round((to - from) * 1000) / 1000);

/**
 * Keeps only primitive, redacted attribute values: at most 16 keys, strings cut to 120 chars.
 * Nested objects and arrays are dropped rather than stringified, so no payload can ride along.
 */
export const chatAttributes = (
  input: Readonly<Record<string, unknown>> | undefined
): ChatAttributes => {
  if (input === undefined) return {};
  const out: Record<string, ChatAttributeValue> = {};
  for (const [key, value] of Object.entries(redactLogFields(input))) {
    if (Object.keys(out).length >= ATTRIBUTE_KEYS_MAX) break;
    if (typeof value === "string")
      out[shortText(key, NAME_MAX)] = shortText(value, ATTRIBUTE_TEXT_MAX);
    else if (typeof value === "number" || typeof value === "boolean")
      out[shortText(key, NAME_MAX)] = value;
  }
  return out;
};

const freezeTrace = (trace: MutableTrace): ChatTrace => {
  const { startedClock: _startedClock, spans, ...rest } = trace;
  return Object.freeze({
    ...rest,
    attributes: Object.freeze({ ...rest.attributes }),
    spans: Object.freeze(
      spans.map((span) =>
        Object.freeze({
          ...span,
          attributes: Object.freeze({ ...span.attributes }),
        })
      )
    ),
  });
};

export const createChatTracer = (
  options: ChatTracerOptions = {}
): ChatTracer => {
  const capacity =
    options.capacity !== undefined && options.capacity > 0
      ? Math.floor(options.capacity)
      : DEFAULT_TRACE_CAPACITY;
  const maxSpans =
    options.maxSpansPerTrace !== undefined && options.maxSpansPerTrace > 0
      ? Math.floor(options.maxSpansPerTrace)
      : DEFAULT_MAX_SPANS_PER_TRACE;
  const now = options.now ?? (() => new Date());
  const clock = options.clock ?? (() => performance.now());
  const createId = options.createId ?? (() => crypto.randomUUID());
  // Insertion order is age order: the oldest trace is the first key.
  const traces = new Map<string, MutableTrace>();

  const start = (input: ChatTraceStart): ChatTraceHandle => {
    const trace: MutableTrace = {
      traceId: createId(),
      name: shortText(input.name, NAME_MAX),
      requestId:
        input.requestId === undefined
          ? null
          : shortText(input.requestId, NAME_MAX),
      model:
        input.model === undefined ? null : shortText(input.model, NAME_MAX),
      startedAt: now().toISOString(),
      durationMs: null,
      status: "open",
      inputTokens: 0,
      outputTokens: 0,
      errorCode: null,
      droppedSpans: 0,
      attributes: chatAttributes(input.attributes),
      spans: [],
      startedClock: clock(),
    };
    traces.set(trace.traceId, trace);
    for (const oldest of traces.keys()) {
      if (traces.size <= capacity) break;
      traces.delete(oldest);
    }

    const span = (spanStart: ChatSpanStart): ChatSpanHandle => {
      const spanId = createId();
      if (trace.spans.length >= maxSpans) {
        trace.droppedSpans += 1;
        return Object.freeze({ spanId, end: () => undefined });
      }
      const startedClock = clock();
      const record: MutableSpan = {
        spanId,
        parentSpanId: spanStart.parentSpanId ?? null,
        kind: spanStart.kind,
        name: shortText(spanStart.name, NAME_MAX),
        startOffsetMs: elapsed(trace.startedClock, startedClock),
        durationMs: null,
        status: "open",
        inputTokens: 0,
        outputTokens: 0,
        errorCode: null,
        attributes: chatAttributes(spanStart.attributes),
      };
      trace.spans.push(record);
      return Object.freeze({
        spanId,
        end: (result: ChatSpanEnd = {}) => {
          if (record.status !== "open") return;
          record.durationMs = elapsed(startedClock, clock());
          record.status = result.status ?? "ok";
          if (result.errorCode !== undefined)
            record.errorCode = shortText(result.errorCode, NAME_MAX);
          if (result.usage !== undefined) {
            record.inputTokens = tokenCount(result.usage.inputTokens);
            record.outputTokens = tokenCount(result.usage.outputTokens);
            trace.inputTokens += record.inputTokens;
            trace.outputTokens += record.outputTokens;
          }
          record.attributes = {
            ...record.attributes,
            ...chatAttributes(result.attributes),
          };
        },
      });
    };

    const end = (result: ChatSpanEnd = {}): void => {
      if (trace.status !== "open") return;
      trace.durationMs = elapsed(trace.startedClock, clock());
      trace.status = result.status ?? "ok";
      if (result.errorCode !== undefined)
        trace.errorCode = shortText(result.errorCode, NAME_MAX);
      // A turn total replaces the span sum (it includes estimated tokens of a stopped call).
      if (result.usage !== undefined) {
        trace.inputTokens = tokenCount(result.usage.inputTokens);
        trace.outputTokens = tokenCount(result.usage.outputTokens);
      }
      trace.attributes = {
        ...trace.attributes,
        ...chatAttributes(result.attributes),
      };
    };

    return Object.freeze({ traceId: trace.traceId, span, end });
  };

  const list = (limit?: number): readonly ChatTrace[] => {
    const all = [...traces.values()].reverse();
    const count =
      limit === undefined || limit <= 0 ? all.length : Math.floor(limit);
    return all.slice(0, count).map(freezeTrace);
  };

  const get = (traceId: string): ChatTrace | null => {
    const trace = traces.get(traceId);
    return trace === undefined ? null : freezeTrace(trace);
  };

  return Object.freeze({ start, list, get, reset: () => traces.clear() });
};
