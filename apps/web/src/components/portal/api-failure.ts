"use client";

import { isOperatorAccessDenied } from "./agent-ops-client.tsx";

// Classifies a failed oRPC request of any portal page: the Portfolio page, the Status page and the
// other workspaces read the server's code and message through this one function.

// forbidden: not an operator. not-configured: the server lacks the setting of the procedure.
// unavailable: the upstream service did not answer. unauthorized: session ended.
export type ApiFailureKind =
  | "forbidden"
  | "not-configured"
  | "unavailable"
  | "unauthorized"
  | "error";

export type ApiFailure = Readonly<{
  kind: ApiFailureKind;
  code: string;
  message: string;
}>;

const field = (value: unknown, key: string): unknown => {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
};

const text = (value: unknown): string | null => {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
};

const kindFor = (error: unknown, code: string): ApiFailureKind => {
  if (isOperatorAccessDenied(error)) return "forbidden";
  if (code === "NOT_CONFIGURED") return "not-configured";
  if (code === "UNAVAILABLE" || code === "UPSTREAM_ERROR") return "unavailable";
  if (code === "UNAUTHORIZED") return "unauthorized";
  return "error";
};

// Keeps the server's oRPC code and message so the operator can see the real cause.
export const describeApiFailure = (error: unknown): ApiFailure => {
  const code = text(field(error, "code")) ?? "ERROR";
  const kind = kindFor(error, code);
  const message =
    kind === "forbidden"
      ? "Operator access required"
      : (text(field(error, "message")) ?? "Request failed");
  return { code, kind, message };
};
