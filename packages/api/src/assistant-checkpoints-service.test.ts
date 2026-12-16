import type {
  AssistantActionRecord,
  AssistantActionsRepository,
  AssistantCheckpointsRepository,
  AssistantRepository,
} from "@darkfactory/db/server";
import type {
  AssistantMessage,
  AssistantThread,
  AssistantTurnCheckpoint,
  AssistantTurnCheckpointState,
} from "@darkfactory/db/schema";
import { createRouterClient } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";

import { AssistantSendInputSchema } from "./contracts/assistant.ts";
import {
  AssistantModelError,
  createAssistantRuntime,
  runAssistantTurn,
  type AssistantCompletion,
  type AssistantModelClient,
  type AssistantTurnCheckpointSnapshot,
  type AssistantTurnEvent,
  type ConcurrencyLimiter,
  createConcurrencyLimiter,
} from "./server/assistant-runtime.ts";
import { assistantRouter } from "./server/assistant.ts";
import type { ApiContext } from "./server/context.ts";
import {
  AssistantCheckpointLeaseLostError,
  DatabasePersistenceError,
  InvalidRepositoryInputError,
} from "@darkfactory/db/server";
import { canonicalAssistantRequestHash } from "./server/turn-checkpoints.ts";

const NOW = new Date("2026-12-15T18:00:00.000Z");

const session = {
  principal: {
    role: "admin" as const,
    status: "active" as const,
    userId: "user-1",
  },
  session: {
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
    id: "sess-1",
    token: "tok-1",
    updatedAt: NOW,
    userId: "user-1",
  },
  user: {
    createdAt: NOW,
    email: "operator@vertex.test",
    emailVerified: true,
    id: "user-1",
    image: null,
    name: "Operator",
    role: "admin" as const,
    status: "active" as const,
    updatedAt: NOW,
  },
};

const collectEvents = async <T>(iter: AsyncIterable<T>): Promise<T[]> => {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
};

const createMemoryAssistantStore = () => {
  const thread: AssistantThread = {
    createdAt: NOW,
    id: "thread-1",
    title: "Test Thread",
    updatedAt: NOW,
    userId: "user-1",
  };
  const messages: AssistantMessage[] = [];
  const actions: AssistantActionRecord[] = [];
  const checkpoints = new Map<string, AssistantTurnCheckpoint>();
  let seq = 0;
  let requests = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let forceLeaseLossOn: "none" | "heartbeat" | "saveStep" | "commit" = "none";

  const assistant: AssistantRepository = {
    appendMessage: async (input) => {
      const row: AssistantMessage = {
        content: input.content,
        createdAt: NOW,
        id: `msg-${++seq}`,
        inputTokens: input.inputTokens ?? 0,
        mode: input.mode,
        model: input.model ?? null,
        outputTokens: input.outputTokens ?? 0,
        role: input.role,
        threadId: input.threadId,
        toolCalls: Array.isArray(input.toolCalls) ? [...input.toolCalls] : [],
      };
      messages.push(row);
      return row;
    },
    createThread: async () => thread,
    getThread: async ({ id, userId }) =>
      id === thread.id && userId === thread.userId ? thread : null,
    listMessages: async () => [...messages],
    listThreads: async () => [thread],
    recordTokens: async (usage) => {
      inputTokens += usage.inputTokens;
      outputTokens += usage.outputTokens;
    },
    reserveRequest: async ({ maxRequests, maxTokens }) => {
      if (requests >= maxRequests || inputTokens + outputTokens >= maxTokens)
        return null;
      requests += 1;
      return { day: "2026-12-15", inputTokens, outputTokens, requests };
    },
    usage: async (_userId, day) => ({
      day,
      inputTokens,
      outputTokens,
      requests,
    }),
  };

  const assistantActions: AssistantActionsRepository = {
    createMany: async (inputs) => {
      const created = inputs.map((item) => ({
        args: item.args,
        createdAt: NOW,
        decidedAt: null,
        error: null,
        finishedAt: null,
        id: `act-${++seq}`,
        messageId: item.messageId,
        result: null,
        status: "pending" as const,
        summary: item.summary,
        threadId: item.threadId,
        tool: item.tool,
        userId: item.userId,
      }));
      actions.push(...created);
      return created;
    },
    decide: async () => null,
    finish: async () => null,
    listForMessages: async (_threadId, messageIds) =>
      actions.filter((a) => messageIds.includes(a.messageId)),
  };

  const assistantCheckpoints: AssistantCheckpointsRepository = {
    claimForResume: async ({ id, userId, threadId }) => {
      const current = checkpoints.get(id);
      if (
        current === undefined ||
        current.userId !== userId ||
        current.threadId !== threadId ||
        current.replyMessageId !== null ||
        (current.status !== "failed" &&
          !(
            current.status === "running" &&
            NOW.getTime() - current.heartbeatAt.getTime() > 180_000
          ))
      )
        return null;
      const updated: AssistantTurnCheckpoint = {
        ...current,
        finishedAt: null,
        heartbeatAt: NOW,
        leaseEpoch: current.leaseEpoch + 1,
        status: "running",
        stopReason: null,
        updatedAt: NOW,
      };
      checkpoints.set(id, updated);
      return updated;
    },
    commitTurnCompletion: async (input) => {
      const current = checkpoints.get(input.id);
      if (
        forceLeaseLossOn === "commit" ||
        current === undefined ||
        current.status !== "running" ||
        current.leaseEpoch !== input.leaseEpoch
      )
        throw new AssistantCheckpointLeaseLostError(input.id, input.leaseEpoch);
      const reply: AssistantMessage = {
        content: input.replyContent,
        createdAt: NOW,
        id: `msg-${++seq}`,
        inputTokens: input.inputTokens,
        mode: input.mode,
        model: input.model,
        outputTokens: input.outputTokens,
        role: "assistant",
        threadId: input.threadId,
        toolCalls: [...input.toolCalls],
      };
      messages.push(reply);
      const createdActions = await assistantActions.createMany(
        input.proposals.map((p) => ({
          args: p.args,
          messageId: reply.id,
          summary: p.summary,
          threadId: input.threadId,
          tool: p.tool,
          userId: input.userId,
        }))
      );
      const finished: AssistantTurnCheckpoint = {
        ...current,
        finishedAt: NOW,
        inputTokens: input.inputTokens,
        modelCalls: input.modelCalls,
        outputTokens: input.outputTokens,
        replyMessageId: reply.id,
        state: input.state,
        status: input.stopReason === "stopped" ? "stopped" : "completed",
        step: input.step,
        stopReason: input.stopReason,
        updatedAt: NOW,
      };
      checkpoints.set(input.id, finished);
      return { actions: createdActions, checkpoint: finished, reply };
    },
    createOrFind: async (input) => {
      if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
        const existing = [...checkpoints.values()].find(
          (row) =>
            row.userId === input.userId &&
            row.threadId === input.threadId &&
            row.idempotencyKey === input.idempotencyKey
        );
        if (existing !== undefined) {
          const userMessage = messages.find(
            (m) => m.id === existing.userMessageId
          )!;
          return { checkpoint: existing, created: false, userMessage };
        }
      }
      const userMessage = await assistant.appendMessage({
        content: input.messageContent,
        mode: input.mode,
        role: "user",
        threadId: input.threadId,
      });
      const checkpoint: AssistantTurnCheckpoint = {
        createdAt: NOW,
        finishedAt: null,
        heartbeatAt: NOW,
        id: `ckpt-${++seq}`,
        idempotencyKey: input.idempotencyKey ?? null,
        inputTokens: 0,
        leaseEpoch: 1,
        mode: input.mode,
        modelCalls: 0,
        outputTokens: 0,
        replyMessageId: null,
        requestHash: input.requestHash,
        resumeToken: input.resumeToken,
        state: input.initialState,
        status: "running",
        step: 0,
        stopReason: null,
        threadId: input.threadId,
        updatedAt: NOW,
        userId: input.userId,
        userMessageId: userMessage.id,
      };
      checkpoints.set(checkpoint.id, checkpoint);
      return { checkpoint, created: true, userMessage };
    },
    getByIdempotencyKey: async ({ idempotencyKey, userId, threadId }) =>
      [...checkpoints.values()].find(
        (row) =>
          row.userId === userId &&
          row.threadId === threadId &&
          row.idempotencyKey === idempotencyKey
      ) ?? null,
    getByResumeToken: async ({ resumeToken, userId, threadId }) =>
      [...checkpoints.values()].find(
        (row) =>
          row.resumeToken === resumeToken &&
          row.userId === userId &&
          row.threadId === threadId
      ) ?? null,
    getMessagesByIds: async ({ threadId, ids }) =>
      messages.filter((m) => m.threadId === threadId && ids.includes(m.id)),
    heartbeat: async ({ id, leaseEpoch }) => {
      if (forceLeaseLossOn === "heartbeat") return false;
      const current = checkpoints.get(id);
      if (
        current === undefined ||
        current.status !== "running" ||
        current.leaseEpoch !== leaseEpoch
      )
        return false;
      checkpoints.set(id, { ...current, heartbeatAt: NOW, updatedAt: NOW });
      return true;
    },
    markFailed: async (input) => {
      const current = checkpoints.get(input.id);
      if (
        current === undefined ||
        current.status !== "running" ||
        current.leaseEpoch !== input.leaseEpoch
      )
        return null;
      const updated: AssistantTurnCheckpoint = {
        ...current,
        finishedAt: NOW,
        inputTokens: input.inputTokens,
        modelCalls: input.modelCalls,
        outputTokens: input.outputTokens,
        state: input.state,
        status: "failed",
        step: input.step,
        stopReason: null,
        updatedAt: NOW,
      };
      checkpoints.set(input.id, updated);
      return updated;
    },
    saveStep: async (input) => {
      if (forceLeaseLossOn === "saveStep") return null;
      const current = checkpoints.get(input.id);
      if (
        current === undefined ||
        current.status !== "running" ||
        current.leaseEpoch !== input.leaseEpoch ||
        current.step >= input.step
      )
        return null;
      const updated: AssistantTurnCheckpoint = {
        ...current,
        heartbeatAt: NOW,
        inputTokens: input.inputTokens,
        modelCalls: input.modelCalls,
        outputTokens: input.outputTokens,
        state: input.state,
        step: input.step,
        updatedAt: NOW,
      };
      checkpoints.set(input.id, updated);
      return updated;
    },
  };

  return {
    actions,
    assistant,
    assistantActions,
    assistantCheckpoints,
    checkpoints,
    messages,
    setBudgetExhausted: () => {
      requests = 999;
    },
    setForceLeaseLossOn: (
      mode: "none" | "heartbeat" | "saveStep" | "commit"
    ) => {
      forceLeaseLossOn = mode;
    },
  };
};

type ScriptCompletion = Omit<AssistantCompletion, "finishReason"> & {
  finishReason?: string | null;
};

const scriptClient = (
  responses: Array<ScriptCompletion | Error>
): AssistantModelClient & { calls: number } => {
  let index = 0;
  return {
    get calls() {
      return index;
    },
    complete: async () => {
      const next = responses[index++];
      if (next instanceof Error) throw next;
      if (next === undefined)
        return {
          content: "Final answer.",
          finishReason: "stop",
          inputTokens: 10,
          outputTokens: 5,
          toolCalls: [],
        };
      return {
        ...next,
        finishReason: next.finishReason ?? "stop",
      };
    },
    model: "test/model",
  };
};

const clientFor = (
  store: ReturnType<typeof createMemoryAssistantStore>,
  modelClient: AssistantModelClient,
  options: Readonly<{
    concurrencyLimiter?: ConcurrencyLimiter;
    configured?: boolean;
    includeCheckpoints?: boolean;
  }> = {}
) => {
  const runtime = {
    ...createAssistantRuntime(new Request("https://vertex.test/api/orpc"), {
      apiKey: options.configured === false ? null : "sk-test",
      appOrigin: "https://vertex.test",
      dispatch: async () =>
        new Response(JSON.stringify({ json: { items: [] } }), { status: 200 }),
      model: modelClient.model,
      now: () => NOW,
    }),
    callProcedure: async () => ({
      ok: true as const,
      value: { items: [] },
    }),
    client: modelClient,
    ...(options.concurrencyLimiter === undefined
      ? {}
      : { concurrencyLimiter: options.concurrencyLimiter }),
  };
  const context = {
    assistant: runtime,
    operatorEmails: [session.user.email],
    repositories: {
      assistant: store.assistant,
      assistantActions: store.assistantActions,
      ...(options.includeCheckpoints === false
        ? {}
        : { assistantCheckpoints: store.assistantCheckpoints }),
    },
    requestId: "req-1",
    requireRole: async () => session,
    requireSession: async () => session,
  } as unknown as ApiContext;

  return createRouterClient({ assistant: assistantRouter }, { context });
};

describe("runAssistantTurn step checkpoints and resume invariants", () => {
  it("persists step checkpoint before emitting checkpoint event and resumes at maxSteps without extra tool call", async () => {
    const order: string[] = [];
    const saved: AssistantTurnCheckpointSnapshot[] = [];
    const heartbeats = vi.fn();
    const events: AssistantTurnEvent[] = [];
    const client = scriptClient([
      {
        content: "",
        inputTokens: 20,
        outputTokens: 10,
        toolCalls: [
          {
            function: { arguments: "{}", name: "papers_list" },
            id: "tc-1",
            type: "function",
          },
        ],
      },
      new AssistantModelError("UPSTREAM_ERROR", "Provider dropped"),
    ]);

    const budget = {
      record: vi.fn(async () => undefined),
      reserve: vi.fn(async () => true),
    };

    // maxSteps: 1 -> step 1 completes and checkpoints, then final summary call fails!
    await expect(
      runAssistantTurn({
        budget,
        callProcedure: async () => ({
          ok: true as const,
          value: { papers: [] },
        }),
        client,
        history: [],
        maxSteps: 1,
        message: "List papers",
        mode: "plan",
        onCheckpoint: async (snap) => {
          order.push("onCheckpoint");
          saved.push(snap);
        },
        onEvent: (event) => {
          if (event.type === "checkpoint") order.push("emit:checkpoint");
          events.push(event);
        },
        onHeartbeat: heartbeats,
        resumeToken: "ckp_0123456789abcdef0123456789abcdef",
      })
    ).rejects.toThrow("Provider dropped");

    expect(order).toEqual(["onCheckpoint", "emit:checkpoint"]);
    expect(heartbeats).toHaveBeenCalledTimes(2);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.step).toBe(1);

    // Resume from step 1 with maxSteps: 1 -> MUST jump straight to callModel("none")!
    const toolChoices: string[] = [];
    const resumeClient: AssistantModelClient = {
      complete: async ({ toolChoice }) => {
        toolChoices.push(toolChoice);
        return {
          content: "Summary after resume.",
          finishReason: "stop",
          inputTokens: 15,
          outputTokens: 8,
          toolCalls: [],
        };
      },
      model: "test/model",
    };

    const resumed = await runAssistantTurn({
      budget,
      callProcedure: async () => {
        throw new Error("tools must not run when resuming at maxSteps");
      },
      checkpoint: saved[0]!,
      client: resumeClient,
      history: [],
      maxSteps: 1,
      message: "List papers",
      mode: "plan",
      resumeToken: "ckp_0123456789abcdef0123456789abcdef",
    });

    expect(toolChoices).toEqual(["none"]);
    expect(resumed.stopReason).toBe("step_limit");
    expect(resumed.content).toBe("Summary after resume.");
    expect(resumed.resumedFromStep).toBe(1);
    expect(resumed.steps).toBe(1);

    // Resume at maxSteps when budget runs out -> stopReason: "budget"
    const budgetExhausted = await runAssistantTurn({
      budget: { record: async () => undefined, reserve: async () => false },
      callProcedure: async () => ({ ok: true as const, value: {} }),
      checkpoint: saved[0]!,
      client: resumeClient,
      history: [],
      maxSteps: 1,
      message: "List papers",
      mode: "plan",
    });
    expect(budgetExhausted.stopReason).toBe("budget");

    // Resume at maxSteps when provider returns blank summary -> fallback text
    const blankSummary = await runAssistantTurn({
      budget,
      callProcedure: async () => ({ ok: true as const, value: {} }),
      checkpoint: saved[0]!,
      client: scriptClient([
        { content: "   ", inputTokens: 5, outputTokens: 1, toolCalls: [] },
      ]),
      history: [],
      maxSteps: 1,
      message: "List papers",
      mode: "plan",
    });
    expect(blankSummary.content).toContain("without a final answer");

    // Resume at maxSteps when Stop arrives during final summary call -> stopReason: "stopped"
    const stopCtrl = new AbortController();
    const stoppedSummary = await runAssistantTurn({
      budget,
      callProcedure: async () => ({ ok: true as const, value: {} }),
      checkpoint: saved[0]!,
      client: {
        complete: async () => {
          stopCtrl.abort();
          return {
            content: "Partial",
            finishReason: "stop",
            inputTokens: 5,
            outputTokens: 2,
            toolCalls: [],
          };
        },
        model: "test/model",
      },
      history: [],
      maxSteps: 1,
      message: "List papers",
      mode: "plan",
      signal: stopCtrl.signal,
    });
    expect(stoppedSummary.stopReason).toBe("stopped");

    // Tool throwing inside callProcedure and plan-mode write tool refusal both record tool errors cleanly.
    const errTurn = await runAssistantTurn({
      budget,
      callProcedure: async () => {
        throw new Error("procedure crash");
      },
      client: scriptClient([
        {
          content: "",
          inputTokens: 10,
          outputTokens: 5,
          toolCalls: [
            {
              function: { arguments: "{}", name: "papers_list" },
              id: "tc-err-1",
              type: "function",
            },
            {
              function: { arguments: "{}", name: "tasks_create" },
              id: "tc-err-2",
              type: "function",
            },
            {
              function: { arguments: "{}", name: "unknown_forbidden_tool" },
              id: "tc-err-3",
              type: "function",
            },
          ],
        },
        {
          content: "Handled errors.",
          inputTokens: 10,
          outputTokens: 5,
          toolCalls: [],
        },
      ]),
      history: [],
      message: "Trigger tool errors",
      mode: "plan",
    });
    expect(errTurn.trace.map((entry) => entry.ok)).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("skips checkpointing when Stop aborts mid-tool-batch so OpenRouter history stays valid", async () => {
    const controller = new AbortController();
    const onCheckpoint = vi.fn();
    const client = scriptClient([
      {
        content: "",
        inputTokens: 10,
        outputTokens: 5,
        toolCalls: [
          {
            function: { arguments: "{}", name: "papers_list" },
            id: "tc-1",
            type: "function",
          },
          {
            function: { arguments: "{}", name: "papers_list" },
            id: "tc-2",
            type: "function",
          },
        ],
      },
    ]);

    const result = await runAssistantTurn({
      budget: {
        record: async () => undefined,
        reserve: async () => true,
      },
      callProcedure: async () => {
        controller.abort();
        return { ok: true as const, value: {} };
      },
      client,
      history: [],
      message: "Stop mid-step",
      mode: "plan",
      onCheckpoint,
      resumeToken: "ckp_0123456789abcdef0123456789abcdef",
      signal: controller.signal,
    });

    expect(result.stopReason).toBe("stopped");
    expect(onCheckpoint).not.toHaveBeenCalled();
  });
});

describe("assistant.send idempotencyKey, resumeToken, and lease fencing", () => {
  it("rejects providing both idempotencyKey and resumeToken at contract boundary", () => {
    const parsed = AssistantSendInputSchema.safeParse({
      idempotencyKey: "idem-1",
      message: "hello",
      mode: "plan",
      resumeToken: "ckp_0123456789abcdef0123456789abcdef",
      threadId: "thread-1",
    });
    expect(parsed.success).toBe(false);
  });

  it("deduplicates completed turns via idempotencyKey even after budget exhaustion and rejects payload conflicts", async () => {
    const store = createMemoryAssistantStore();
    const model = scriptClient([
      {
        content: "Hello once.",
        inputTokens: 10,
        outputTokens: 5,
        toolCalls: [],
      },
    ]);
    const api = clientFor(store, model);

    const firstEvents = await collectEvents(
      await api.assistant.send({
        idempotencyKey: "idem-key-1",
        message: "Say hi",
        mode: "plan",
        threadId: "thread-1",
      })
    );
    const done1 = firstEvents.find((e) => e.type === "done");
    expect(done1?.type).toBe("done");
    expect(model.calls).toBe(1);
    expect(store.messages).toHaveLength(2);

    // Exhaust budget and unconfigure model: completed replay MUST still succeed!
    store.setBudgetExhausted();
    const offlineApi = clientFor(store, model, { configured: false });
    const replayEvents = await collectEvents(
      await offlineApi.assistant.send({
        idempotencyKey: "idem-key-1",
        message: "Say hi",
        mode: "plan",
        threadId: "thread-1",
      })
    );
    const done2 = replayEvents.find((e) => e.type === "done");
    expect(done2?.type).toBe("done");
    if (done1?.type === "done" && done2?.type === "done") {
      expect(done2.result.reply.id).toBe(done1.result.reply.id);
      expect(done2.result.userMessage.id).toBe(done1.result.userMessage.id);
      expect(done2.result.resumeToken).toBe(done1.result.resumeToken);
    }
    expect(model.calls).toBe(1);
    expect(store.messages).toHaveLength(2);

    // Same idempotencyKey with different message -> CONFLICT
    await expect(
      offlineApi.assistant.send({
        idempotencyKey: "idem-key-1",
        message: "Different question",
        mode: "plan",
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("recovers a mid-turn crash via resumeToken without duplicating user message, tool step, or reply", async () => {
    const store = createMemoryAssistantStore();
    const firstModel = scriptClient([
      {
        content: "",
        inputTokens: 15,
        outputTokens: 8,
        toolCalls: [
          {
            function: { arguments: "{}", name: "papers_list" },
            id: "tc-1",
            type: "function",
          },
        ],
      },
      new AssistantModelError("UPSTREAM_ERROR", "Upstream crash after step 1"),
    ]);
    const api1 = clientFor(store, firstModel);

    let capturedToken: string | undefined;
    const stream1 = await api1.assistant.send({
      idempotencyKey: "idem-crash-1",
      message: "Find papers",
      mode: "plan",
      threadId: "thread-1",
    });
    await expect(
      (async () => {
        for await (const event of stream1) {
          if (event.type === "checkpoint") capturedToken = event.resumeToken;
        }
      })()
    ).rejects.toMatchObject({ code: "UPSTREAM_ERROR" });

    expect(capturedToken).toBeDefined();
    // Only the user message exists (no duplicate "No reply" assistant message!).
    expect(store.messages).toHaveLength(1);
    const ckpt = [...store.checkpoints.values()][0]!;
    expect(ckpt.status).toBe("failed");
    expect(ckpt.step).toBe(1);

    // Wrong mode -> CONFLICT
    const secondModel = scriptClient([
      {
        content: "Recovered answer.",
        inputTokens: 12,
        outputTokens: 6,
        toolCalls: [],
      },
    ]);
    const api2 = clientFor(store, secondModel);
    await expect(
      api2.assistant.send({
        message: "Find papers",
        mode: "act",
        resumeToken: capturedToken!,
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // Missing token -> NOT_FOUND
    await expect(
      api2.assistant.send({
        message: "Find papers",
        mode: "plan",
        resumeToken: "ckp_ffffffffffffffffffffffffffffffff",
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Resume with captured token -> skips step 1, finishes with 1 model call, writes 1 reply!
    const resumedEvents = await collectEvents(
      await api2.assistant.send({
        message: "Find papers",
        mode: "plan",
        resumeToken: capturedToken!,
        threadId: "thread-1",
      })
    );
    const resumedDone = resumedEvents.find((e) => e.type === "done");
    expect(resumedDone?.type).toBe("done");
    if (resumedDone?.type === "done") {
      expect(resumedDone.result.reply.content).toBe("Recovered answer.");
      expect(resumedDone.result.resumedFromStep).toBe(1);
      expect(resumedDone.result.steps).toBe(1);
    }
    expect(secondModel.calls).toBe(1);
    expect(store.messages).toHaveLength(2);
    expect([...store.checkpoints.values()][0]?.leaseEpoch).toBe(2);

    // Calling resumeToken again after completion replays idempotently!
    const replayAfterResume = await collectEvents(
      await api2.assistant.send({
        message: "Find papers",
        mode: "plan",
        resumeToken: capturedToken!,
        threadId: "thread-1",
      })
    );
    expect(replayAfterResume.find((e) => e.type === "done")).toBeDefined();
    expect(secondModel.calls).toBe(1);
  });

  it("aborts cleanly with CONFLICT when lease_epoch is lost during heartbeat, saveStep, or commitTurnCompletion", async () => {
    for (const stage of ["heartbeat", "saveStep", "commit"] as const) {
      const store = createMemoryAssistantStore();
      store.setForceLeaseLossOn(stage);
      const model = scriptClient([
        {
          content: "",
          inputTokens: 10,
          outputTokens: 5,
          toolCalls: [
            {
              function: { arguments: "{}", name: "papers_list" },
              id: "tc-1",
              type: "function",
            },
          ],
        },
        {
          content: "Late reply.",
          inputTokens: 10,
          outputTokens: 5,
          toolCalls: [],
        },
      ]);
      const api = clientFor(store, model);
      const stream = await api.assistant.send({
        message: "Check fencing",
        mode: "plan",
        threadId: "thread-1",
      });
      await expect(collectEvents(stream)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      // Never appended a duplicate assistant reply!
      expect(store.messages.filter((m) => m.role === "assistant")).toHaveLength(
        0
      );
    }
  });

  it("rejects resumeToken with STORAGE_ERROR when assistantCheckpoints repository is not configured", async () => {
    const store = createMemoryAssistantStore();
    const api = clientFor(store, scriptClient([]), {
      includeCheckpoints: false,
    });
    await expect(
      api.assistant.send({
        message: "Resume",
        mode: "plan",
        resumeToken: "ckp_0123456789abcdef0123456789abcdef",
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });
  });

  it("refuses concurrent idempotencyKey retry while active turn is still running with fresh heartbeat", async () => {
    const store = createMemoryAssistantStore();
    // Seed an active running checkpoint with fresh heartbeat.
    const initialState: AssistantTurnCheckpointState = {
      artifactBytesUsed: 0,
      drawingNumber: 0,
      messages: [{ content: "sys", role: "system" }],
      proposals: [],
      schemaVersion: 1,
      trace: [],
    };
    await store.assistantCheckpoints.createOrFind({
      idempotencyKey: "idem-inflight",
      initialState,
      messageContent: "In flight",
      mode: "plan",
      requestHash: canonicalAssistantRequestHash({
        message: "In flight",
        mode: "plan",
      }),
      resumeToken: "ckp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      threadId: "thread-1",
      userId: "user-1",
    });
    const api = clientFor(store, scriptClient([]));
    await expect(
      api.assistant.send({
        idempotencyKey: "idem-inflight",
        message: "In flight",
        mode: "plan",
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // Resuming the same active running checkpoint by resumeToken also rejects with CONFLICT.
    await expect(
      api.assistant.send({
        message: "In flight",
        mode: "plan",
        resumeToken: "ckp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("handles concurrent createOrFind races, failed idempotencyKey resume, budget failure, corrupted state, and stopped replay", async () => {
    const store = createMemoryAssistantStore();
    const requestHash = canonicalAssistantRequestHash({
      message: "Race check",
      mode: "plan",
    });

    // 1. Failed checkpoint resumed via same idempotencyKey (createOrFind returns created: false).
    const firstModel = scriptClient([
      new AssistantModelError("UPSTREAM_ERROR", "First try failed"),
    ]);
    const api1 = clientFor(store, firstModel);
    const s1 = await api1.assistant.send({
      idempotencyKey: "idem-retry-fail",
      message: "Race check",
      mode: "plan",
      threadId: "thread-1",
    });
    await expect(collectEvents(s1)).rejects.toMatchObject({
      code: "UPSTREAM_ERROR",
    });

    const secondModel = scriptClient([
      {
        content: "Succeeded on retry.",
        inputTokens: 8,
        outputTokens: 4,
        toolCalls: [],
      },
    ]);
    const api2 = clientFor(store, secondModel);
    const s2 = await collectEvents(
      await api2.assistant.send({
        idempotencyKey: "idem-retry-fail",
        message: "Race check",
        mode: "plan",
        threadId: "thread-1",
      })
    );
    expect(s2.find((e) => e.type === "done")).toBeDefined();
    expect(store.messages).toHaveLength(2);

    // 2. Concurrent winner during createOrFind: mismatch -> CONFLICT; completed -> replay.
    const winnerCkpt = [...store.checkpoints.values()][0]!;
    const winnerUser = store.messages[0]!;
    const raceStore = createMemoryAssistantStore();
    raceStore.messages.push(...store.messages);
    raceStore.checkpoints.set(winnerCkpt.id, winnerCkpt);
    raceStore.assistantCheckpoints = {
      ...raceStore.assistantCheckpoints,
      getByIdempotencyKey: async () => null,
      createOrFind: async () => ({
        checkpoint: winnerCkpt,
        created: false,
        userMessage: winnerUser,
      }),
    };
    const raceLimiter = createConcurrencyLimiter(1);
    const raceApi = clientFor(raceStore, scriptClient([]), {
      concurrencyLimiter: raceLimiter,
    });
    await expect(
      raceApi.assistant.send({
        idempotencyKey: "idem-retry-fail",
        message: "Different payload",
        mode: "plan",
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const replayed = await collectEvents(
      await raceApi.assistant.send({
        idempotencyKey: "idem-retry-fail",
        message: "Race check",
        mode: "plan",
        threadId: "thread-1",
      })
    );
    expect(replayed.find((e) => e.type === "done")).toBeDefined();
    // Second replay must not hit RATE_LIMITED: the first completed-replay released its slot.
    const replayedAgain = await collectEvents(
      await raceApi.assistant.send({
        idempotencyKey: "idem-retry-fail",
        message: "Race check",
        mode: "plan",
        threadId: "thread-1",
      })
    );
    expect(replayedAgain.find((e) => e.type === "done")).toBeDefined();

    // 3. Corrupted state (missing system prompt) on resumeToken -> STORAGE_ERROR
    const corruptStore = createMemoryAssistantStore();
    const { checkpoint: corruptCkpt } =
      await corruptStore.assistantCheckpoints.createOrFind({
        initialState: {
          artifactBytesUsed: 0,
          drawingNumber: 0,
          messages: [{ content: "no system prompt", role: "user" }],
          proposals: [],
          schemaVersion: 1,
          trace: [],
        },
        messageContent: "Corrupt",
        mode: "plan",
        requestHash,
        resumeToken: "ckp_cccccccccccccccccccccccccccccccc",
        threadId: "thread-1",
        userId: "user-1",
      });
    await corruptStore.assistantCheckpoints.markFailed({
      id: corruptCkpt.id,
      inputTokens: 0,
      leaseEpoch: 1,
      modelCalls: 0,
      outputTokens: 0,
      state: corruptCkpt.state,
      step: 0,
    });
    const corruptApi = clientFor(corruptStore, scriptClient([]));
    await expect(
      corruptApi.assistant.send({
        message: "Corrupt",
        mode: "plan",
        resumeToken: corruptCkpt.resumeToken,
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    // 4. Missing stored reply on completed checkpoint replay -> STORAGE_ERROR
    const brokenReplayStore = createMemoryAssistantStore();
    const { checkpoint: brokenCkpt } =
      await brokenReplayStore.assistantCheckpoints.createOrFind({
        initialState: {
          artifactBytesUsed: 0,
          drawingNumber: 0,
          messages: [{ content: "sys", role: "system" }],
          proposals: [],
          schemaVersion: 1,
          trace: [],
        },
        messageContent: "Missing reply",
        mode: "plan",
        requestHash,
        resumeToken: "ckp_dddddddddddddddddddddddddddddddd",
        threadId: "thread-1",
        userId: "user-1",
      });
    brokenReplayStore.checkpoints.set(brokenCkpt.id, {
      ...brokenCkpt,
      finishedAt: NOW,
      replyMessageId: null,
      status: "completed",
      stopReason: "completed",
    });
    await expect(
      clientFor(brokenReplayStore, scriptClient([])).assistant.send({
        message: "Missing reply",
        mode: "plan",
        resumeToken: brokenCkpt.resumeToken,
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    // 5. Mid-turn AssistantBudgetError marks checkpoint failed and returns BUDGET_EXCEEDED
    const budgetStore = createMemoryAssistantStore();
    budgetStore.assistant = {
      ...budgetStore.assistant,
      reserveRequest: async () => null,
    };
    const budgetStream = await clientFor(
      budgetStore,
      scriptClient([])
    ).assistant.send({
      message: "Budget hit",
      mode: "plan",
      threadId: "thread-1",
    });
    await expect(collectEvents(budgetStream)).rejects.toMatchObject({
      code: "BUDGET_EXCEEDED",
    });
    expect([...budgetStore.checkpoints.values()][0]?.status).toBe("failed");

    // 6. Stopped checkpoint commits status="stopped" and replays idempotently
    const stopStore = createMemoryAssistantStore();
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const stopApi = clientFor(stopStore, scriptClient([]));
    const stopStream = await stopApi.assistant.send(
      {
        idempotencyKey: "idem-stop-1",
        message: "Stop immediately",
        mode: "plan",
        threadId: "thread-1",
      },
      { signal: abortCtrl.signal }
    );
    const stopEvents = await collectEvents(stopStream);
    const stopDone = stopEvents.find((e) => e.type === "done");
    expect(stopDone?.type).toBe("done");
    const stoppedCkpt = [...stopStore.checkpoints.values()][0]!;
    expect(stoppedCkpt.status).toBe("stopped");
    const stopReplay = await collectEvents(
      await stopApi.assistant.send({
        message: "Stop immediately",
        mode: "plan",
        resumeToken: stoppedCkpt.resumeToken,
        threadId: "thread-1",
      })
    );
    expect(stopReplay.find((e) => e.type === "done")).toBeDefined();

    // 7. Missing stored messages during replay and during preloadedResume -> STORAGE_ERROR
    const missingMsgStore = createMemoryAssistantStore();
    missingMsgStore.checkpoints.set(stoppedCkpt.id, stoppedCkpt);
    await expect(
      clientFor(missingMsgStore, scriptClient([])).assistant.send({
        message: "Stop immediately",
        mode: "plan",
        resumeToken: stoppedCkpt.resumeToken,
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    const missingResumeUser = createMemoryAssistantStore();
    const failedNoUser: AssistantTurnCheckpoint = {
      ...stoppedCkpt,
      id: "ckpt-missing-user",
      replyMessageId: null,
      resumeToken: "ckp_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      status: "failed",
      stopReason: null,
    };
    missingResumeUser.checkpoints.set(failedNoUser.id, failedNoUser);
    await expect(
      clientFor(missingResumeUser, scriptClient([])).assistant.send({
        message: "Stop immediately",
        mode: "plan",
        resumeToken: failedNoUser.resumeToken,
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    // 8. Non-lease DB error in commitTurnCompletion maps to STORAGE_ERROR; markFailed rejections are swallowed
    const dbErrStore = createMemoryAssistantStore();
    dbErrStore.assistantCheckpoints = {
      ...dbErrStore.assistantCheckpoints,
      commitTurnCompletion: async () => {
        throw new DatabasePersistenceError("commit");
      },
      markFailed: async () => {
        throw new Error("markFailed boom");
      },
    };
    const dbErrStream = await clientFor(
      dbErrStore,
      scriptClient([
        { content: "Hi", inputTokens: 5, outputTokens: 2, toolCalls: [] },
      ])
    ).assistant.send({
      message: "Commit fail",
      mode: "plan",
      threadId: "thread-1",
    });
    await expect(collectEvents(dbErrStream)).rejects.toMatchObject({
      code: "STORAGE_ERROR",
    });

    const markFailErrStream = await clientFor(
      dbErrStore,
      scriptClient([new AssistantModelError("UPSTREAM_ERROR", "boom")])
    ).assistant.send({
      message: "MarkFailed boom",
      mode: "plan",
      threadId: "thread-1",
    });
    await expect(collectEvents(markFailErrStream)).rejects.toMatchObject({
      code: "UPSTREAM_ERROR",
    });

    dbErrStore.assistant = {
      ...dbErrStore.assistant,
      reserveRequest: async () => null,
    };
    const budgetMarkFailStream = await clientFor(
      dbErrStore,
      scriptClient([])
    ).assistant.send({
      message: "Budget markFailed boom",
      mode: "plan",
      threadId: "thread-1",
    });
    await expect(collectEvents(budgetMarkFailStream)).rejects.toMatchObject({
      code: "BUDGET_EXCEEDED",
    });

    // 9. Step-0 empty-message checkpoint resumes cleanly via resumeToken and idempotencyKey
    // without duplicating the user message or stranding leases on corrupt step>0 checkpoints.
    const stepZeroStore = createMemoryAssistantStore();
    stepZeroStore.assistant = {
      ...stepZeroStore.assistant,
      reserveRequest: async () => null,
    };
    const firstBudgetStream = await clientFor(
      stepZeroStore,
      scriptClient([])
    ).assistant.send({
      idempotencyKey: "step-zero-idem",
      message: "Original step-0 prompt",
      mode: "plan",
      threadId: "thread-1",
    });
    await expect(collectEvents(firstBudgetStream)).rejects.toMatchObject({
      code: "BUDGET_EXCEEDED",
    });
    const failedStepZero = [...stepZeroStore.checkpoints.values()][0];
    if (failedStepZero === undefined) throw new Error("expected checkpoint");
    expect(failedStepZero.status).toBe("failed");
    expect(failedStepZero.step).toBe(0);
    expect(failedStepZero.state.messages).toEqual([]);

    // Restore budget and retry via idempotencyKey: user message must appear only once to model.
    stepZeroStore.assistant = {
      ...stepZeroStore.assistant,
      reserveRequest: async () => ({
        day: "2026-12-15",
        inputTokens: 0,
        outputTokens: 0,
        requests: 1,
      }),
    };
    const seenMessages: unknown[][] = [];
    const capturingClient: AssistantModelClient = {
      complete: async ({ messages }) => {
        seenMessages.push([...messages]);
        return {
          content: "Step-0 idempotency recovered.",
          finishReason: "stop",
          inputTokens: 8,
          outputTokens: 4,
          toolCalls: [],
        };
      },
      model: "anthropic/claude-test",
    };
    const idemRetryStream = await clientFor(
      stepZeroStore,
      capturingClient
    ).assistant.send({
      idempotencyKey: "step-zero-idem",
      message: "Original step-0 prompt",
      mode: "plan",
      threadId: "thread-1",
    });
    const idemRetryEvents = await collectEvents(idemRetryStream);
    expect(idemRetryEvents.at(-1)).toMatchObject({
      result: { reply: { content: "Step-0 idempotency recovered." } },
      type: "done",
    });
    const userTurns = (seenMessages[0] ?? []).filter(
      (msg) =>
        typeof msg === "object" &&
        msg !== null &&
        "role" in msg &&
        msg.role === "user"
    );
    expect(userTurns).toHaveLength(1);

    // Step-0 failed checkpoint resumed via resumeToken rebuilds history cleanly without throwing.
    const stepZeroResumeStore = createMemoryAssistantStore();
    stepZeroResumeStore.assistant = {
      ...stepZeroResumeStore.assistant,
      reserveRequest: async () => null,
    };
    const failForTokenStream = await clientFor(
      stepZeroResumeStore,
      scriptClient([])
    ).assistant.send({
      message: "Resume me from step 0",
      mode: "plan",
      threadId: "thread-1",
    });
    await expect(collectEvents(failForTokenStream)).rejects.toMatchObject({
      code: "BUDGET_EXCEEDED",
    });
    const tokenCkpt = [...stepZeroResumeStore.checkpoints.values()][0];
    if (tokenCkpt === undefined) throw new Error("expected token checkpoint");
    stepZeroResumeStore.assistant = {
      ...stepZeroResumeStore.assistant,
      reserveRequest: async () => ({
        day: "2026-12-15",
        inputTokens: 0,
        outputTokens: 0,
        requests: 1,
      }),
    };
    const tokenSeen: unknown[][] = [];
    const tokenResumeStream = await clientFor(stepZeroResumeStore, {
      complete: async ({ messages }) => {
        tokenSeen.push([...messages]);
        return {
          content: "Resumed from step 0.",
          finishReason: "stop",
          inputTokens: 9,
          outputTokens: 3,
          toolCalls: [],
        };
      },
      model: "anthropic/claude-test",
    }).assistant.send({
      message: "continue",
      mode: "plan",
      resumeToken: tokenCkpt.resumeToken,
      threadId: "thread-1",
    });
    const tokenResumeEvents = await collectEvents(tokenResumeStream);
    expect(tokenResumeEvents.at(-1)).toMatchObject({
      result: { reply: { content: "Resumed from step 0." } },
      type: "done",
    });
    const resumedUsers = (tokenSeen[0] ?? []).filter(
      (msg) =>
        typeof msg === "object" &&
        msg !== null &&
        "role" in msg &&
        msg.role === "user"
    );
    expect(resumedUsers).toEqual([
      { content: "Resume me from step 0", role: "user" },
    ]);

    // Corrupt step>0 checkpoint fails BEFORE claimForResume so its lease is never bumped to running.
    const corruptPreClaimStore = createMemoryAssistantStore();
    const corruptRow: AssistantTurnCheckpoint = {
      ...tokenCkpt,
      id: "ckpt-corrupt-preclaim",
      resumeToken: "ckp_ffffffffffffffffffffffffffffffff",
      state: { ...tokenCkpt.state, messages: [] },
      status: "failed",
      step: 1,
    };
    corruptPreClaimStore.checkpoints.set(corruptRow.id, corruptRow);
    await expect(
      clientFor(corruptPreClaimStore, scriptClient([])).assistant.send({
        message: "continue",
        mode: "plan",
        resumeToken: corruptRow.resumeToken,
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });
    expect(corruptPreClaimStore.checkpoints.get(corruptRow.id)?.status).toBe(
      "failed"
    );

    // 10. Non-lease unexpected error inside runTurn marks checkpoint failed instead of leaving running.
    const unexpectedErrStore = createMemoryAssistantStore();
    unexpectedErrStore.assistant = {
      ...unexpectedErrStore.assistant,
      reserveRequest: async () => {
        throw new DatabasePersistenceError("reserve");
      },
    };
    const unexpectedStream = await clientFor(
      unexpectedErrStore,
      scriptClient([])
    ).assistant.send({
      message: "Unexpected reserve failure",
      mode: "plan",
      threadId: "thread-1",
    });
    await expect(collectEvents(unexpectedStream)).rejects.toMatchObject({
      code: "STORAGE_ERROR",
    });
    const unexpectedCkpt = [...unexpectedErrStore.checkpoints.values()][0];
    expect(unexpectedCkpt?.status).toBe("failed");

    // 11. InvalidRepositoryInputError on createOrFind maps to VALIDATION_ERROR (422),
    // and DatabasePersistenceError on heartbeat/saveStep maps to STORAGE_ERROR (503).
    const invalidInputStore = createMemoryAssistantStore();
    invalidInputStore.assistantCheckpoints = {
      ...invalidInputStore.assistantCheckpoints,
      createOrFind: async () => {
        throw new InvalidRepositoryInputError("message must not be blank");
      },
    };
    await expect(
      clientFor(invalidInputStore, scriptClient([])).assistant.send({
        message: "x",
        mode: "plan",
        threadId: "thread-1",
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const hbErrStore = createMemoryAssistantStore();
    hbErrStore.assistantCheckpoints = {
      ...hbErrStore.assistantCheckpoints,
      heartbeat: async () => {
        throw new DatabasePersistenceError("assistant checkpoint heartbeat");
      },
    };
    const hbErrStream = await clientFor(
      hbErrStore,
      scriptClient([])
    ).assistant.send({
      message: "Heartbeat DB error",
      mode: "plan",
      threadId: "thread-1",
    });
    await expect(collectEvents(hbErrStream)).rejects.toMatchObject({
      code: "STORAGE_ERROR",
    });
    expect([...hbErrStore.checkpoints.values()][0]?.status).toBe("failed");

    const saveErrStore = createMemoryAssistantStore();
    saveErrStore.assistantCheckpoints = {
      ...saveErrStore.assistantCheckpoints,
      saveStep: async () => {
        throw new DatabasePersistenceError("assistant checkpoint save step");
      },
    };
    const saveErrStream = await clientFor(
      saveErrStore,
      scriptClient([
        {
          content: "",
          inputTokens: 10,
          outputTokens: 5,
          toolCalls: [
            {
              function: { arguments: "{}", name: "papers_list" },
              id: "tc-save-err",
              type: "function",
            },
          ],
        },
      ])
    ).assistant.send({
      message: "SaveStep DB error",
      mode: "plan",
      threadId: "thread-1",
    });
    await expect(collectEvents(saveErrStream)).rejects.toMatchObject({
      code: "STORAGE_ERROR",
    });
    expect([...saveErrStore.checkpoints.values()][0]?.status).toBe("failed");
  });
});
