import { afterEach, describe, expect, it, vi } from "vitest";

import {
  consoleLogWriter,
  createLogger,
  formatLogLine,
  type LogLevel,
  logLevelFrom,
  logModeFrom,
  logName,
  logTag,
  REDACTED_ACCOUNT,
  redactLogFields,
  scrubLogText,
} from "./logger.ts";

const fixedNow = (): Date => new Date("2026-11-29T12:00:00.000Z");

const capture = (): Readonly<{
  lines: Array<{ level: LogLevel; line: string }>;
  write: (level: LogLevel, line: string) => void;
}> => {
  const lines: Array<{ level: LogLevel; line: string }> = [];
  return { lines, write: (level, line) => lines.push({ level, line }) };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("logger names and tags", () => {
  it("builds the [module:op] tag from cleaned names", () => {
    expect(logTag("assistant", "turn")).toBe("[assistant:turn]");
    expect(logTag("my module", "op[x]")).toBe("[my-module:op-x-]");
    expect(logName("")).toBe("unknown");
    expect(logName("a".repeat(100))).toHaveLength(64);
  });

  it("parses the log mode and level from configuration text", () => {
    expect(logModeFrom(" Pretty ")).toBe("pretty");
    expect(logModeFrom("json")).toBe("json");
    expect(logModeFrom(undefined)).toBe("json");
    expect(logLevelFrom("DEBUG")).toBe("debug");
    expect(logLevelFrom("warn")).toBe("warn");
    expect(logLevelFrom("loud")).toBe("info");
    expect(logLevelFrom(undefined)).toBe("info");
  });
});

describe("secret and account scrubbing", () => {
  it("removes broker account ids and provider keys from text", () => {
    const text = scrubLogText(
      "acct U1234567 and DU7654321 key sk-or-v1-0123456789abcdef0123 end"
    );
    expect(text).not.toContain("U1234567");
    expect(text).not.toContain("DU7654321");
    expect(text).not.toContain("sk-or-v1");
    expect(text).toContain(REDACTED_ACCOUNT);
  });

  it("redacts secret keys, account fields and nested values", () => {
    const fields = redactLogFields({
      accountId: "anything",
      apiKey: "abc",
      count: 3,
      empty: null,
      list: ["F123456", 2],
      nested: { password: "p", note: "U1234567" },
    });
    expect(fields).toEqual({
      accountId: "[REDACTED]",
      apiKey: "[REDACTED]",
      count: 3,
      empty: null,
      list: [REDACTED_ACCOUNT, 2],
      nested: { note: REDACTED_ACCOUNT, password: "[REDACTED]" },
    });
  });

  it("keeps finite token counts but still redacts token secrets", () => {
    expect(
      redactLogFields({
        inputTokens: 100,
        maxTokens: Number.NaN,
        outputTokens: 20,
        token: "secret-token-value",
        tokens: 7,
        totalTokens: "12",
      })
    ).toEqual({
      "[REDACTED_KEY]": "[REDACTED]",
      inputTokens: 100,
      outputTokens: 20,
      tokens: 7,
    });
  });

  it("redacts account fields only when they hold text", () => {
    expect(
      redactLogFields({ accountCount: 2, hasAccount: true, accountId: "x" })
    ).toEqual({ accountCount: 2, accountId: "[REDACTED]", hasAccount: true });
  });

  it("returns a plain object for cyclic fields", () => {
    const cyclic: Record<string, unknown> = { n: 1 };
    cyclic["self"] = cyclic;
    const redacted = redactLogFields(cyclic);
    expect(redacted["n"]).toBe(1);
    expect(Array.isArray(redacted)).toBe(false);
  });
});

describe("formatLogLine", () => {
  const record = {
    time: "2026-11-29T12:00:00.000Z",
    level: "warn" as const,
    module: "orpc",
    op: "todos.list",
    message: "slow call",
    correlation: { requestId: "req-1", traceId: "tr-1", spanId: "sp-1" },
    fields: { durationMs: 900 },
  };

  it("prints one JSON object in json mode", () => {
    expect(JSON.parse(formatLogLine(record, "json"))).toEqual({
      correlation: { requestId: "req-1", spanId: "sp-1", traceId: "tr-1" },
      fields: { durationMs: 900 },
      level: "warn",
      message: "slow call",
      module: "orpc",
      op: "todos.list",
      tag: "[orpc:todos.list]",
      time: "2026-11-29T12:00:00.000Z",
    });
    const { correlation: _correlation, fields: _fields, ...plain } = record;
    const bare = JSON.parse(formatLogLine(plain, "json")) as Record<
      string,
      unknown
    >;
    expect(bare).not.toHaveProperty("correlation");
    expect(bare).not.toHaveProperty("fields");
  });

  it("prints a readable line in pretty mode", () => {
    const {
      correlation: _correlation,
      fields: _fields,
      ...plainRecord
    } = record;
    expect(formatLogLine(record, "pretty")).toBe(
      '2026-11-29T12:00:00.000Z WARN  [orpc:todos.list] slow call req=req-1 trace=tr-1 span=sp-1 {"durationMs":900}'
    );
    expect(
      formatLogLine(
        {
          ...record,
          correlation: { traceId: "tr-2" },
          fields: {},
        },
        "pretty"
      )
    ).toBe(
      "2026-11-29T12:00:00.000Z WARN  [orpc:todos.list] slow call trace=tr-2"
    );
    expect(
      formatLogLine(
        { ...plainRecord, correlation: {}, level: "info" },
        "pretty"
      )
    ).toBe("2026-11-29T12:00:00.000Z INFO  [orpc:todos.list] slow call");
    expect(
      formatLogLine({ ...plainRecord, fields: record.fields }, "pretty")
    ).toContain("slow call {");
  });
});

describe("createLogger", () => {
  it("writes json lines with the tag, correlation and redacted fields", () => {
    const sink = capture();
    const logger = createLogger({
      module: "assistant",
      now: fixedNow,
      write: sink.write,
    }).withCorrelation({ requestId: "req-9" });
    logger.info("turn done Bearer abc.def", { token: "t", tokens: 12 });
    expect(logger.module).toBe("assistant");
    expect(logger.op).toBe("main");
    expect(sink.lines).toHaveLength(1);
    const line = JSON.parse(sink.lines[0]?.line ?? "{}") as Record<
      string,
      unknown
    >;
    expect(line["tag"]).toBe("[assistant:main]");
    expect(line["correlation"]).toEqual({ requestId: "req-9" });
    expect(line["message"]).not.toContain("abc.def");
    expect(JSON.stringify(line["fields"])).not.toContain('"t"');
    expect(sink.lines[0]?.level).toBe("info");
  });

  it("keeps the op and correlation across withOp and withCorrelation", () => {
    const sink = capture();
    const logger = createLogger({
      module: "orpc",
      mode: "pretty",
      now: fixedNow,
      correlation: { requestId: "req-1", traceId: "   " },
      write: sink.write,
    });
    const child = logger
      .withOp("todos.list")
      .withCorrelation({ traceId: "tr 1", spanId: "U1234567" });
    child.warn("slow");
    expect(sink.lines[0]?.line).toBe(
      `2026-11-29T12:00:00.000Z WARN  [orpc:todos.list] slow req=req-1 trace=tr1 span=${REDACTED_ACCOUNT}`
    );
    createLogger({
      module: "orpc",
      mode: "pretty",
      now: fixedNow,
      correlation: {},
      write: sink.write,
    }).error("plain");
    expect(sink.lines[1]?.line).toBe(
      "2026-11-29T12:00:00.000Z ERROR [orpc:main] plain"
    );
  });

  it("drops lines below the minimum level", () => {
    const sink = capture();
    const logger = createLogger({
      module: "m",
      minLevel: "warn",
      now: fixedNow,
      write: sink.write,
    });
    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");
    expect(sink.lines.map((entry) => entry.level)).toEqual(["warn", "error"]);
  });

  it("never throws when the writer or clock fails", () => {
    const logger = createLogger({
      module: "m",
      write: () => {
        throw new Error("sink down");
      },
    });
    expect(() => logger.info("x")).not.toThrow();
    const broken = createLogger({
      module: "m",
      now: () => {
        throw new Error("clock down");
      },
    });
    expect(() => broken.error("x")).not.toThrow();
  });

  it("writes each level to the matching console method by default", () => {
    const debug = vi
      .spyOn(console, "debug")
      .mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const logger = createLogger({ minLevel: "debug", module: "m" });
    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");
    consoleLogWriter("info", "direct");
    expect(debug).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
