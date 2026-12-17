// What: domain constants and DB-local types for durable per-step assistant turn checkpoints
// (`assistant_turn_checkpoints`). Zero imports from `./index.ts` to keep the schema graph acyclic.
// Used by: packages/db/src/schema/index.ts, packages/db/src/server/assistant-checkpoints.ts.

export const ASSISTANT_TURN_CHECKPOINT_STATUSES = [
  "running",
  "completed",
  "failed",
  "stopped",
] as const;

export type AssistantTurnCheckpointStatus =
  (typeof ASSISTANT_TURN_CHECKPOINT_STATUSES)[number];

export const ASSISTANT_CHECKPOINT_STOP_REASONS = [
  "completed",
  "step_limit",
  "budget",
  "stopped",
] as const;

export type AssistantCheckpointStopReason =
  (typeof ASSISTANT_CHECKPOINT_STOP_REASONS)[number];

export interface AssistantCheckpointToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface AssistantCheckpointMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: AssistantCheckpointToolCall[];
  tool_call_id?: string;
}

export interface AssistantCheckpointTraceEntry {
  tool: string;
  args: string;
  ok: boolean;
  error: string | null;
  durationMs: number;
  artifact?: Record<string, unknown>;
}

export interface AssistantCheckpointProposal {
  tool: string;
  args: Record<string, unknown>;
  summary: string;
}

export interface AssistantTurnCheckpointState {
  schemaVersion: 1;
  messages: AssistantCheckpointMessage[];
  trace: AssistantCheckpointTraceEntry[];
  proposals: AssistantCheckpointProposal[];
  drawingNumber: number;
  artifactBytesUsed: number;
}

export const ASSISTANT_TURN_CHECKPOINT_STATE_MAX_BYTES = 524_288;
export const ASSISTANT_TURN_CHECKPOINT_STEP_MAX = 64;
