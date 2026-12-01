import { describe, expect, it } from "vitest";

import { describeApiFailure } from "./api-failure.ts";

describe("API failures", () => {
  it("keeps the oRPC code and message and classifies the failure", () => {
    expect(
      describeApiFailure({
        code: "NOT_CONFIGURED",
        message: "Portfolio monitor endpoint not configured",
      })
    ).toEqual({
      code: "NOT_CONFIGURED",
      kind: "not-configured",
      message: "Portfolio monitor endpoint not configured",
    });
    expect(
      describeApiFailure({
        code: "UNAVAILABLE",
        message: "IBKR portfolio service unavailable",
      }).kind
    ).toBe("unavailable");
    expect(
      describeApiFailure({
        code: "UPSTREAM_ERROR",
        message: "Portfolio snapshot request failed",
      }).kind
    ).toBe("unavailable");
    expect(
      describeApiFailure({
        code: "UNAUTHORIZED",
        message: "Authentication required",
      }).kind
    ).toBe("unauthorized");
    return expect(
      describeApiFailure({
        code: "FORBIDDEN",
        message: "Forbidden",
      })
    ).toEqual({
      code: "FORBIDDEN",
      kind: "forbidden",
      message: "Operator access required",
    });
  });

  return it("falls back for unknown errors", () => {
    expect(describeApiFailure(new Error("network down"))).toEqual({
      code: "ERROR",
      kind: "error",
      message: "network down",
    });
    expect(describeApiFailure("text")).toEqual({
      code: "ERROR",
      kind: "error",
      message: "Request failed",
    });
    return expect(describeApiFailure({ code: "  ", message: "" })).toEqual({
      code: "ERROR",
      kind: "error",
      message: "Request failed",
    });
  });
});
