import { createHash, randomBytes } from "node:crypto";
import type {
  AssistantCheckpointMessage,
  AssistantCheckpointProposal,
  AssistantCheckpointTraceEntry,
  AssistantTurnCheckpointState,
} from "@darkfactory/db/schema";
import { scrubSecretText } from "@darkfactory/observability";

import type {
  AssistantModeValue,
  AssistantPageContext,
} from "../contracts/assistant.ts";
import { jsonbTextBytes, storableTrace } from "./assistant-chart-tools.ts";
import type { AssistantChatMessage } from "./assistant-runtime.ts";
import { present } from "./present.ts";

// Pure helpers for durable assistant turn checkpoints: canonical request hashing, cryptographic
// resume token issuance, leaf-only secret scrubbing (never mutating JSON keys, roles, tool names
// or structured artifact keys), and deterministic 480 KB compaction so Postgres's 512 KB check
// constraint never aborts a live turn.

export const ASSISTANT_CHECKPOINT_COMPACT_MAX_BYTES = 480_000;
const COMPACTED_TOOL_NOTICE = "[tool output compacted in checkpoint]";
const COMPACTED_HISTORY_NOTICE = "[earlier message compacted in checkpoint]";

export type AssistantRequestHashInput = Readonly<{
  mode: AssistantModeValue;
  message: string;
  teach?: boolean;
  page?: AssistantPageContext;
}>;

/**
 * Deterministic SHA-256 digest of a turn's logical request identity.
 * Intentionally excludes volatile live chart telemetry (bars, timestamps, lastClose) so retrying
 * a failed send on `/charts` seconds later does not false-conflict on `idempotencyKey`.
 */
export const canonicalAssistantRequestHash = (
  input: AssistantRequestHashInput
): string => {
  const canonical = JSON.stringify([
    input.mode,
    input.message,
    input.teach === true,
    input.page?.path ?? null,
    input.page?.title ?? null,
    input.page?.chart?.symbol ?? null,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
};

export const generateAssistantResumeToken = (): string =>
  `ckp_${randomBytes(24).toString("hex")}`;

const scrubMessage = (
  message: AssistantChatMessage | AssistantCheckpointMessage
): AssistantCheckpointMessage => ({
  content: message.content === null ? null : scrubSecretText(message.content),
  role: message.role,
  ...("tool_call_id" in message && message.tool_call_id !== undefined
    ? { tool_call_id: message.tool_call_id }
    : {}),
  ...("tool_calls" in message && message.tool_calls !== undefined
    ? {
        tool_calls: message.tool_calls.map((call) => ({
          function: {
            arguments: scrubSecretText(call.function.arguments),
            name: call.function.name,
          },
          id: call.id,
          type: call.type,
        })),
      }
    : {}),
});

const scrubLeafStrings = <T>(value: T): T => {
  if (typeof value === "string") return scrubSecretText(value) as T;
  if (Array.isArray(value))
    return value.map((item) => scrubLeafStrings(item)) as T;
  if (value !== null && typeof value === "object") {
    const next: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value))
      next[key] = scrubLeafStrings(entry);
    return next as T;
  }
  return value;
};

const scrubTrace = (
  trace: readonly AssistantCheckpointTraceEntry[]
): AssistantCheckpointTraceEntry[] =>
  storableTrace(
    trace.map((entry) => ({
      args: scrubSecretText(entry.args),
      durationMs: entry.durationMs,
      error: entry.error === null ? null : scrubSecretText(entry.error),
      ok: entry.ok,
      tool: entry.tool,
      ...(entry.artifact === undefined
        ? {}
        : { artifact: scrubLeafStrings(entry.artifact) }),
    }))
  );

const scrubProposals = (
  proposals: readonly AssistantCheckpointProposal[]
): AssistantCheckpointProposal[] =>
  proposals.map((proposal) => ({
    args: proposal.args,
    summary: scrubSecretText(proposal.summary),
    tool: proposal.tool,
  }));

export type CheckpointStateInput = Readonly<{
  messages: readonly (AssistantChatMessage | AssistantCheckpointMessage)[];
  trace: readonly AssistantCheckpointTraceEntry[];
  proposals: readonly AssistantCheckpointProposal[];
  drawingNumber: number;
  artifactBytesUsed: number;
}>;

/**
 * Scrubs free-text leaf fields and deterministically compacts oldest tool outputs (then oldest
 * non-system history messages) so serialized state stays strictly under `maxBytes` (default
 * 480 KB, safely below the 512 KB Postgres check constraint).
 */
export const prepareStorableCheckpointState = (
  input: CheckpointStateInput,
  maxBytes = ASSISTANT_CHECKPOINT_COMPACT_MAX_BYTES
): AssistantTurnCheckpointState => {
  const messages = input.messages.map(scrubMessage);
  const trace = scrubTrace(input.trace);
  const proposals = scrubProposals(input.proposals);
  const state: AssistantTurnCheckpointState = {
    artifactBytesUsed: input.artifactBytesUsed,
    drawingNumber: input.drawingNumber,
    messages,
    proposals,
    schemaVersion: 1,
    trace,
  };
  if (jsonbTextBytes(state) <= maxBytes) return state;

  // First pass: compact oldest tool-result bodies while keeping message structure valid for OpenRouter.
  for (let index = 1; index < messages.length; index += 1) {
    const entry = present(messages[index]);
    if (entry.role !== "tool") continue;
    messages[index] = { ...entry, content: COMPACTED_TOOL_NOTICE };
    if (jsonbTextBytes(state) <= maxBytes) return state;
  }

  // Second pass: compact oldest non-system history messages (keeping the system prompt and last message).
  for (let index = 1; index < messages.length - 1; index += 1) {
    const entry = present(messages[index]);
    if (entry.role === "tool" || entry.content === null) continue;
    messages[index] = { ...entry, content: COMPACTED_HISTORY_NOTICE };
    if (jsonbTextBytes(state) <= maxBytes) return state;
  }

  // Final guard: drop stored trace artifacts if still over budget.
  for (let index = 0; index < trace.length; index += 1) {
    const entry = present(trace[index]);
    if (entry.artifact === undefined) continue;
    const { artifact: _dropped, ...plain } = entry;
    trace[index] = plain;
    if (jsonbTextBytes(state) <= maxBytes) return state;
  }
  return state;
};

export const isRestorableCheckpointMessages = (
  messages: readonly AssistantCheckpointMessage[]
): boolean => messages.length > 0 && messages[0]?.role === "system";

/** Converts stored DB checkpoint messages back into the strict AssistantChatMessage union. */
export const restoreCheckpointMessages = (
  messages: readonly AssistantCheckpointMessage[]
): AssistantChatMessage[] =>
  messages.map((message) => {
    if (message.role === "tool") {
      return {
        content: message.content ?? "",
        role: "tool",
        tool_call_id: message.tool_call_id ?? "",
      };
    }
    if (message.role === "assistant") {
      return {
        content: message.content,
        role: "assistant",
        ...(message.tool_calls === undefined
          ? {}
          : { tool_calls: message.tool_calls }),
      };
    }
    return {
      content: message.content ?? "",
      role: message.role,
    };
  });
