import {
  REDACTED,
  type RedactedValue,
  redact,
  scrubSecretText,
} from "./redaction.ts";

// Structured logger with the turbo console syntax: every line starts with `[module:op]`, carries
// the request and trace ids when they are known, and prints as one JSON object (servers, log
// drains) or one readable line (local development). Fields go through `redact` first, then the
// logger's own pass for broker account numbers and provider keys that `redact` keeps in free text.
// Writing never throws into the caller: a failing sink drops the line.

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogMode = "json" | "pretty";

export const LOG_LEVELS: readonly LogLevel[] = Object.freeze([
  "debug",
  "info",
  "warn",
  "error",
]);

export type LogCorrelation = Readonly<{
  requestId?: string;
  traceId?: string;
  spanId?: string;
}>;

export type LogRecord = Readonly<{
  time: string;
  level: LogLevel;
  module: string;
  op: string;
  message: string;
  correlation?: LogCorrelation;
  fields?: Readonly<Record<string, RedactedValue>>;
}>;

export type LogWriter = (level: LogLevel, line: string) => void;

export type LoggerOptions = Readonly<{
  module: string;
  op?: string;
  mode?: LogMode;
  minLevel?: LogLevel;
  correlation?: LogCorrelation;
  now?: () => Date;
  write?: LogWriter;
}>;

export interface Logger {
  readonly module: string;
  readonly op: string;
  debug: (message: string, fields?: Readonly<Record<string, unknown>>) => void;
  info: (message: string, fields?: Readonly<Record<string, unknown>>) => void;
  warn: (message: string, fields?: Readonly<Record<string, unknown>>) => void;
  error: (message: string, fields?: Readonly<Record<string, unknown>>) => void;
  /** Same module and sinks, another operation: `[module:op]`. */
  withOp: (op: string) => Logger;
  /** Same module and operation, with request or trace ids added to every line. */
  withCorrelation: (correlation: LogCorrelation) => Logger;
}

const NAME_PATTERN = /[^a-zA-Z0-9._-]+/gu;
const NAME_MAX = 64;
const MESSAGE_MAX = 512;
const ID_MAX = 128;

// IBKR account ids (U1234567, DU1234567, F1234567) and provider keys such as sk-or-v1-...
const ACCOUNT_PATTERN = /\b(?:DU|DF|U|F)\d{5,9}\b/gu;
const PROVIDER_KEY_PATTERN = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/gu;
// Field names whose string values are account identifiers, whatever they look like.
const ACCOUNT_KEY_PATTERN = /account/iu;
// Token COUNTS (inputTokens, outputTokens, tokens) are metrics, not credentials: `redact` treats
// every key containing "token" as secret, so finite numbers under these names skip it.
const TOKEN_COUNT_KEY_PATTERN = /^(?:[a-z]+Tokens|tokens)$/u;

export const REDACTED_ACCOUNT = "[REDACTED_ACCOUNT]" as const;

/** Removes broker account ids and provider keys from free text. */
export const scrubLogText = (text: string): string =>
  text
    .replace(PROVIDER_KEY_PATTERN, REDACTED)
    .replace(ACCOUNT_PATTERN, REDACTED_ACCOUNT);

const scrubValue = (value: RedactedValue, key?: string): RedactedValue => {
  if (typeof value === "string")
    return key !== undefined && ACCOUNT_KEY_PATTERN.test(key)
      ? REDACTED
      : scrubLogText(value);
  if (Array.isArray(value)) return value.map((item) => scrubValue(item));
  if (value !== null && typeof value === "object") {
    const out: Record<string, RedactedValue> = {};
    for (const [name, item] of Object.entries(value))
      out[name] = scrubValue(item, name);
    return out;
  }
  return value;
};

/**
 * `redact` plus the logger's account and provider-key pass; always a plain object. Top-level
 * token counts (finite numbers under names such as `inputTokens`) are kept as they are.
 */
export const redactLogFields = (
  fields: Readonly<Record<string, unknown>>
): Readonly<Record<string, RedactedValue>> => {
  const counts: Record<string, number> = {};
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (
      TOKEN_COUNT_KEY_PATTERN.test(key) &&
      typeof value === "number" &&
      Number.isFinite(value)
    )
      counts[key] = value;
    else rest[key] = value;
  }
  // `redact` maps a plain object to a plain object (cycles and limits become marker values).
  const redacted = redact(rest) as Readonly<Record<string, RedactedValue>>;
  const out: Record<string, RedactedValue> = {};
  for (const [key, value] of Object.entries(redacted))
    out[key] = scrubValue(value, key);
  return { ...out, ...counts };
};

/** Module and operation names: short, no spaces or brackets, never empty. */
export const logName = (value: string): string => {
  const cleaned = value.replace(NAME_PATTERN, "-").slice(0, NAME_MAX);
  return cleaned.length === 0 ? "unknown" : cleaned;
};

const cleanId = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  const cleaned = scrubLogText(value.replace(/\s+/gu, "")).slice(0, ID_MAX);
  return cleaned.length === 0 ? undefined : cleaned;
};

const cleanCorrelation = (
  correlation: LogCorrelation | undefined
): LogCorrelation | undefined => {
  if (correlation === undefined) return undefined;
  const requestId = cleanId(correlation.requestId);
  const traceId = cleanId(correlation.traceId);
  const spanId = cleanId(correlation.spanId);
  const out = {
    ...(requestId === undefined ? {} : { requestId }),
    ...(traceId === undefined ? {} : { traceId }),
    ...(spanId === undefined ? {} : { spanId }),
  };
  return Object.keys(out).length === 0 ? undefined : out;
};

/** The `[module:op]` tag that starts every line. */
export const logTag = (module: string, op: string): string =>
  `[${logName(module)}:${logName(op)}]`;

const correlationText = (correlation: LogCorrelation | undefined): string => {
  if (correlation === undefined) return "";
  const parts = [
    correlation.requestId === undefined ? "" : `req=${correlation.requestId}`,
    correlation.traceId === undefined ? "" : `trace=${correlation.traceId}`,
    correlation.spanId === undefined ? "" : `span=${correlation.spanId}`,
  ].filter((part) => part.length > 0);
  return parts.length === 0 ? "" : ` ${parts.join(" ")}`;
};

/** One output line for a record, in JSON or pretty mode. */
export const formatLogLine = (record: LogRecord, mode: LogMode): string => {
  const tag = logTag(record.module, record.op);
  if (mode === "json") {
    return JSON.stringify({
      time: record.time,
      level: record.level,
      tag,
      module: record.module,
      op: record.op,
      message: record.message,
      ...(record.correlation === undefined
        ? {}
        : { correlation: record.correlation }),
      ...(record.fields === undefined ? {} : { fields: record.fields }),
    });
  }
  const fields =
    record.fields === undefined || Object.keys(record.fields).length === 0
      ? ""
      : ` ${JSON.stringify(record.fields)}`;
  return `${record.time} ${record.level.toUpperCase().padEnd(5)} ${tag} ${record.message}${correlationText(record.correlation)}${fields}`;
};

/** Configuration text "pretty" selects readable lines; anything else (and none) is JSON. */
export const logModeFrom = (value: string | undefined): LogMode =>
  value?.trim().toLowerCase() === "pretty" ? "pretty" : "json";

/** Configuration text debug, info, warn or error; anything else is info. */
export const logLevelFrom = (value: string | undefined): LogLevel => {
  const level = value?.trim().toLowerCase();
  return LOG_LEVELS.find((candidate) => candidate === level) ?? "info";
};

export const consoleLogWriter: LogWriter = (level, line) => {
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else if (level === "debug") console.debug(line);
  else console.info(line);
};

export const createLogger = (options: LoggerOptions): Logger => {
  const module = logName(options.module);
  const op = logName(options.op ?? "main");
  const mode = options.mode ?? "json";
  const minLevel = options.minLevel ?? "info";
  const now = options.now ?? (() => new Date());
  const write = options.write ?? consoleLogWriter;
  const correlation = cleanCorrelation(options.correlation);

  const emit = (
    level: LogLevel,
    message: string,
    fields: Readonly<Record<string, unknown>> | undefined
  ): void => {
    if (LOG_LEVELS.indexOf(level) < LOG_LEVELS.indexOf(minLevel)) return;
    try {
      const record: LogRecord = {
        time: now().toISOString(),
        level,
        module,
        op,
        message: scrubLogText(
          scrubSecretText(message.slice(0, MESSAGE_MAX))
        ).replace(/\s+/gu, " "),
        ...(correlation === undefined ? {} : { correlation }),
        ...(fields === undefined ? {} : { fields: redactLogFields(fields) }),
      };
      write(level, formatLogLine(record, mode));
    } catch {
      // A log line never changes the work it describes.
    }
  };

  const base = {
    mode,
    minLevel,
    now,
    write,
    ...(correlation === undefined ? {} : { correlation }),
  };
  const logger: Logger = {
    module,
    op,
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
    withOp: (next) => createLogger({ ...base, module, op: next }),
    withCorrelation: (added) =>
      createLogger({
        ...base,
        module,
        op,
        correlation: { ...correlation, ...added },
      }),
  };
  return Object.freeze(logger);
};
