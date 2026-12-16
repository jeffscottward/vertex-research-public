import { describe, expect, it } from "vitest";

import { AssistantResumeTokenSchema } from "./contracts/assistant.ts";
import {
  ASSISTANT_CHECKPOINT_COMPACT_MAX_BYTES,
  canonicalAssistantRequestHash,
  generateAssistantResumeToken,
  isRestorableCheckpointMessages,
  prepareStorableCheckpointState,
  restoreCheckpointMessages,
} from "./server/turn-checkpoints.ts";

describe("turn-checkpoints helpers", () => {
  it("computes deterministic request hashes ignoring volatile chart telemetry", () => {
    const hashA = canonicalAssistantRequestHash({
      message: "Check SPY gamma",
      mode: "plan",
      page: {
        chart: {
          bars: 200,
          firstTimestamp: 1000,
          lastClose: 550.25,
          lastTimestamp: 2000,
          symbol: "SPY",
        },
        path: "/charts",
        title: "Charts",
      },
      teach: false,
    });
    const hashB = canonicalAssistantRequestHash({
      message: "Check SPY gamma",
      mode: "plan",
      page: {
        chart: {
          bars: 205,
          firstTimestamp: 1000,
          lastClose: 551.1,
          lastTimestamp: 2500,
          symbol: "SPY",
        },
        path: "/charts",
        title: "Charts",
      },
    });
    const hashDifferentSymbol = canonicalAssistantRequestHash({
      message: "Check SPY gamma",
      mode: "plan",
      page: {
        chart: {
          bars: 205,
          firstTimestamp: 1000,
          lastClose: 551.1,
          lastTimestamp: 2500,
          symbol: "QQQ",
        },
        path: "/charts",
        title: "Charts",
      },
    });
    expect(hashA).toMatch(/^[0-9a-f]{64}$/u);
    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashDifferentSymbol);
  });

  it("generates cryptographically random resume tokens accepted by the contract", () => {
    const first = generateAssistantResumeToken();
    const second = generateAssistantResumeToken();
    expect(first).not.toBe(second);
    expect(AssistantResumeTokenSchema.safeParse(first).success).toBe(true);
    expect(AssistantResumeTokenSchema.safeParse(second).success).toBe(true);
  });

  it("scrubs secrets from leaf strings without corrupting structured keys or artifact keys", () => {
    const prepared = prepareStorableCheckpointState({
      artifactBytesUsed: 128,
      drawingNumber: 2,
      messages: [
        { content: "system prompt", role: "system" },
        {
          content: "Use Bearer sk-live-secret-token-1234567890",
          role: "user",
        },
        {
          content: null,
          role: "assistant",
          tool_calls: [
            {
              function: {
                arguments: '{"query":"Bearer sk-live-secret-token-1234567890"}',
                name: "papers_list",
              },
              id: "call-1",
              type: "function",
            },
          ],
        },
        {
          content: "Tool result with Bearer sk-live-secret-token-1234567890",
          role: "tool",
          tool_call_id: "call-1",
        },
      ],
      proposals: [
        {
          args: { symbol: "SPY" },
          summary: "Propose with Bearer sk-live-secret-token-1234567890",
          tool: "backtest_runs_submit",
        },
      ],
      trace: [
        {
          args: "Bearer sk-live-secret-token-1234567890",
          artifact: {
            kind: "teach",
            steps: [{ body: "Explain gamma", title: "Step 1" }],
            topic: "Gamma",
          },
          durationMs: 12,
          error: "Err Bearer sk-live-secret-token-1234567890",
          ok: false,
          tool: "teach_steps",
        },
        {
          args: "{}",
          durationMs: 4,
          error: null,
          ok: true,
          tool: "papers_list",
        },
      ],
    });

    expect(prepared.messages[1]?.content).not.toContain("sk-live-secret-token");
    expect(
      prepared.messages[2]?.tool_calls?.[0]?.function.arguments
    ).not.toContain("sk-live-secret-token");
    expect(prepared.messages[3]?.content).not.toContain("sk-live-secret-token");
    expect(prepared.proposals[0]?.summary).not.toContain(
      "sk-live-secret-token"
    );
    expect(prepared.trace[0]?.args).not.toContain("sk-live-secret-token");
    expect(prepared.trace[0]?.error).not.toContain("sk-live-secret-token");
    // Structured artifact keys such as `body` remain intact.
    expect(prepared.trace[0]?.artifact).toEqual({
      kind: "teach",
      steps: [{ body: "Explain gamma", title: "Step 1" }],
      topic: "Gamma",
    });
    expect(ASSISTANT_CHECKPOINT_COMPACT_MAX_BYTES).toBe(480_000);
  });

  it("compacts oldest tool outputs, history messages, and trace artifacts to stay under maxBytes", () => {
    const bigTool = "x".repeat(4000);
    const bigHistory = "y".repeat(4000);
    const bigArtifact = {
      kind: "chart_clear",
      payload: "z".repeat(4000),
      symbol: "SPY",
    };

    // Pass 1: compact tool output only
    const toolCompacted = prepareStorableCheckpointState(
      {
        artifactBytesUsed: 0,
        drawingNumber: 0,
        messages: [
          { content: "sys", role: "system" },
          { content: "q", role: "user" },
          { content: bigTool, role: "tool", tool_call_id: "c1" },
          { content: "latest", role: "assistant" },
        ],
        proposals: [],
        trace: [],
      },
      1000
    );
    expect(toolCompacted.messages[2]?.content).toBe(
      "[tool output compacted in checkpoint]"
    );

    // Pass 2: compact non-system history after tool outputs
    const historyCompacted = prepareStorableCheckpointState(
      {
        artifactBytesUsed: 0,
        drawingNumber: 0,
        messages: [
          { content: "sys", role: "system" },
          { content: null, role: "assistant" },
          { content: bigHistory, role: "user" },
          { content: bigHistory, role: "assistant" },
          { content: bigTool, role: "tool", tool_call_id: "c1" },
          { content: "latest", role: "user" },
        ],
        proposals: [],
        trace: [],
      },
      700
    );
    expect(historyCompacted.messages[2]?.content).toBe(
      "[earlier message compacted in checkpoint]"
    );
    expect(historyCompacted.messages[3]?.content).toBe(
      "[earlier message compacted in checkpoint]"
    );
    expect(historyCompacted.messages[5]?.content).toBe("latest");

    // Pass 3: drop trace artifacts when still over budget
    const artifactCompacted = prepareStorableCheckpointState(
      {
        artifactBytesUsed: 4000,
        drawingNumber: 1,
        messages: [
          { content: "sys", role: "system" },
          { content: "q", role: "user" },
        ],
        proposals: [],
        trace: [
          {
            args: "{}",
            durationMs: 1,
            error: null,
            ok: true,
            tool: "papers_list",
          },
          {
            args: "{}",
            artifact: bigArtifact,
            durationMs: 1,
            error: null,
            ok: true,
            tool: "chart_clear_drawings",
          },
        ],
      },
      800
    );
    expect(artifactCompacted.trace[1]?.artifact).toBeUndefined();

    // Even if maxBytes is impossibly tiny, returns cleanly without throwing
    const tiny = prepareStorableCheckpointState(
      {
        artifactBytesUsed: 0,
        drawingNumber: 0,
        messages: [
          { content: "sys", role: "system" },
          { content: "q", role: "user" },
        ],
        proposals: [],
        trace: [
          {
            args: "{}",
            artifact: bigArtifact,
            durationMs: 1,
            error: null,
            ok: true,
            tool: "chart_clear_drawings",
          },
        ],
      },
      10
    );
    expect(tiny.trace[0]?.artifact).toBeUndefined();

    // Scrubs secret string leaves inside structured artifacts without mutating keys or primitives.
    const scrubbedArtifactState = prepareStorableCheckpointState({
      artifactBytesUsed: 64,
      drawingNumber: 0,
      messages: [
        { content: "sys", role: "system" },
        { content: "teach me", role: "user" },
      ],
      proposals: [],
      trace: [
        {
          args: "{}",
          artifact: {
            kind: "teach",
            steps: [
              {
                body: "Never paste Bearer sk-live-secret-token-1234567890 here",
                price: 500,
                title: "Step 1",
              },
            ],
            topic: "Gamma",
          },
          durationMs: 4,
          error: null,
          ok: true,
          tool: "teach_steps",
        },
      ],
    });
    expect(
      JSON.stringify(scrubbedArtifactState.trace[0]?.artifact)
    ).not.toContain("sk-live-secret-token-1234567890");
    expect(scrubbedArtifactState.trace[0]?.artifact).toMatchObject({
      kind: "teach",
      steps: [{ price: 500, title: "Step 1" }],
      topic: "Gamma",
    });
  });

  it("validates restorable checkpoint messages require a leading system prompt", () => {
    expect(isRestorableCheckpointMessages([])).toBe(false);
    expect(
      isRestorableCheckpointMessages([{ content: "hi", role: "user" }])
    ).toBe(false);
    expect(
      isRestorableCheckpointMessages([
        { content: "sys", role: "system" },
        { content: "hi", role: "user" },
      ])
    ).toBe(true);
    expect(
      restoreCheckpointMessages([
        { content: null, role: "system" },
        { content: "hi", role: "user" },
        { content: "thinking", role: "assistant" },
        {
          content: null,
          role: "assistant",
          tool_calls: [
            {
              function: { arguments: "{}", name: "papers_list" },
              id: "c1",
              type: "function",
            },
          ],
        },
        { content: "ok", role: "tool", tool_call_id: "c1" },
        { content: null, role: "tool" },
      ])
    ).toEqual([
      { content: "", role: "system" },
      { content: "hi", role: "user" },
      { content: "thinking", role: "assistant" },
      {
        content: null,
        role: "assistant",
        tool_calls: [
          {
            function: { arguments: "{}", name: "papers_list" },
            id: "c1",
            type: "function",
          },
        ],
      },
      { content: "ok", role: "tool", tool_call_id: "c1" },
      { content: "", role: "tool", tool_call_id: "" },
    ]);
  });
});
