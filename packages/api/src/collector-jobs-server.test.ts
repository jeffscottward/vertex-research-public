import type {
  CollectorJobRecord,
  CollectorJobsRepository,
  Repositories,
} from "@darkfactory/db/server";
import { describe, expect, it, vi } from "vitest";

import { createRouterClient } from "@orpc/server";
import { collectorJobsRouter } from "./server/collector-jobs.ts";
import { createApiContext, handleApiRequest } from "./server/index.ts";

const NOW = new Date("2026-12-21T05:00:00.000Z");

const sampleRecord = (
  overrides: Partial<CollectorJobRecord> = {}
): CollectorJobRecord => ({
  collector: "sector_rotation",
  createdAt: NOW,
  error: null,
  finishedAt: null,
  id: "job-1",
  leaseExpiresAt: null,
  leaseOwner: null,
  payload: {},
  prunedAt: null,
  requestedBy: "op@vertex.test",
  result: null,
  startedAt: null,
  status: "queued",
  trigger: "operator",
  updatedAt: NOW,
  ...overrides,
});

const makeRepo = (
  overrides: Partial<CollectorJobsRepository> = {}
): CollectorJobsRepository => ({
  acquireDirectLease: vi.fn(),
  claimNext: vi.fn(),
  complete: vi.fn(),
  enqueue: vi.fn(async (input) => ({
    deduplicated: false,
    job: sampleRecord({
      collector: input.collector,
      payload: input.payload ?? {},
      requestedBy: input.requestedBy ?? null,
      trigger: input.trigger,
    }),
  })),
  fail: vi.fn(),
  lastPruneAt: vi.fn(async () => null),
  latestByCollector: vi.fn(async () => ({
    flow: sampleRecord({
      collector: "flow",
      finishedAt: NOW,
      id: "job-flow",
      result: { runs: 4 },
      startedAt: NOW,
      status: "succeeded",
      trigger: "scheduled",
    }),
    sector_breadth: sampleRecord({
      collector: "sector_breadth",
      id: "job-sb",
      startedAt: NOW,
      status: "running",
    }),
    sector_rotation: sampleRecord({
      collector: "sector_rotation",
      id: "job-sr",
    }),
  })),
  pruneTerminalJobs: vi.fn(async () => 0),
  renewLease: vi.fn(async () => true),
  ...overrides,
});

const callOrpc = async (
  path: string,
  input: unknown,
  options: {
    collectorJobs?: CollectorJobsRepository;
    role?: "admin" | "member" | "guest";
    email?: string;
    operatorEmails?: string[];
    agentViewerEmails?: string[];
    apiKeyAccess?: "read" | "write";
  } = {}
) => {
  const email = options.email ?? "op@vertex.test";
  const headers = new Headers({ "content-type": "application/json" });
  if (options.apiKeyAccess !== undefined) {
    headers.set("x-api-key", "vk_test_key");
  }
  const request = new Request(`https://vertex.test/api/orpc/${path}`, {
    body: JSON.stringify({ json: input }),
    headers,
    method: "POST",
  });
  const context = createApiContext(request, {
    ...(options.apiKeyAccess === undefined
      ? {}
      : {
          agentApiKeys: {
            authenticate: async () => ({
              access: options.apiKeyAccess as "read" | "write",
              apiKeyId: "key-1",
              email,
              emailVerified: true,
              role: "admin",
              status: "active",
              userId: "user-op",
            }),
            create: vi.fn(),
            list: vi.fn(),
            revoke: vi.fn(),
          },
        }),
    agentViewerEmails: options.agentViewerEmails ?? ["viewer@vertex.test"],
    capabilities: {} as never,
    ...(options.collectorJobs === undefined
      ? {}
      : { collectorJobs: options.collectorJobs }),
    operatorEmails: options.operatorEmails ?? ["op@vertex.test"],
    repositories: {} as Repositories,
    requireRole: vi.fn(),
    requireSession: async () => ({
      factor: null,
      factorRequired: false,
      principal: {
        role: options.role ?? "admin",
        status: "active",
        userId: "user-1",
      },
      session: {
        createdAt: NOW,
        expiresAt: new Date(NOW.getTime() + 60_000),
        id: "sess-1",
        ipAddress: null,
        updatedAt: NOW,
        userAgent: null,
        userId: "user-1",
      },
      user: {
        createdAt: NOW,
        email,
        emailVerified: true,
        id: "user-1",
        image: null,
        name: "Operator",
        role: options.role ?? "admin",
        status: "active",
        updatedAt: NOW,
      },
    }),
  });
  const response = await handleApiRequest(request, context);
  const body = (await response.json()) as { json?: unknown };
  return { body: body.json, status: response.status };
};

describe("collectorJobs server procedures", () => {
  it("enqueues sector_rotation, sector_breadth, and flow jobs for operators and write keys", async () => {
    const repo = makeRepo();

    const sr = await callOrpc(
      "collectorJobs/enqueue",
      { chainBreadth: true, collector: "sector_rotation" },
      { collectorJobs: repo }
    );
    expect(sr.status).toBe(200);
    expect(repo.enqueue).toHaveBeenCalledWith({
      collector: "sector_rotation",
      payload: { chainBreadth: true },
      requestedBy: "op@vertex.test",
      trigger: "operator",
    });

    const srPlain = await callOrpc(
      "collectorJobs/enqueue",
      { collector: "sector_rotation" },
      { collectorJobs: repo }
    );
    expect(srPlain.status).toBe(200);

    const sb = await callOrpc(
      "collectorJobs/enqueue",
      { budgetMs: 60_000, collector: "sector_breadth" },
      { collectorJobs: repo }
    );
    expect(sb.status).toBe(200);
    expect(repo.enqueue).toHaveBeenCalledWith({
      collector: "sector_breadth",
      payload: { budgetMs: 60_000 },
      requestedBy: "op@vertex.test",
      trigger: "operator",
    });

    const sbPlain = await callOrpc(
      "collectorJobs/enqueue",
      { collector: "sector_breadth" },
      { collectorJobs: repo }
    );
    expect(sbPlain.status).toBe(200);

    const flow = await callOrpc(
      "collectorJobs/enqueue",
      { collector: "flow" },
      { apiKeyAccess: "write", collectorJobs: repo }
    );
    expect(flow.status).toBe(200);
    expect(repo.enqueue).toHaveBeenCalledWith({
      collector: "flow",
      payload: {},
      requestedBy: "user-op",
      trigger: "api",
    });
  });

  it("reads latest jobs for operators, agent viewers, and read-only API keys", async () => {
    const repo = makeRepo();

    const op = await callOrpc(
      "collectorJobs/latest",
      {},
      { collectorJobs: repo }
    );
    expect(op.status).toBe(200);
    expect(op.body).toEqual({
      jobs: {
        flow: expect.objectContaining({ id: "job-flow", status: "succeeded" }),
        sector_breadth: expect.objectContaining({
          id: "job-sb",
          status: "running",
        }),
        sector_rotation: expect.objectContaining({
          id: "job-sr",
          status: "queued",
        }),
      },
    });

    const viewer = await callOrpc(
      "collectorJobs/latest",
      { collectors: ["flow"] },
      { collectorJobs: repo, email: "viewer@vertex.test", role: "member" }
    );
    expect(viewer.status).toBe(200);

    const readKey = await callOrpc(
      "collectorJobs/latest",
      { collectors: ["sector_rotation"] },
      { apiKeyAccess: "read", collectorJobs: repo }
    );
    expect(readKey.status).toBe(200);

    // Null entries map cleanly
    const emptyRepo = makeRepo({
      latestByCollector: vi.fn(async () => ({
        flow: null,
        sector_breadth: null,
        sector_rotation: null,
      })),
    });
    const empty = await callOrpc(
      "collectorJobs/latest",
      {},
      { collectorJobs: emptyRepo }
    );
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({
      jobs: { flow: null, sector_breadth: null, sector_rotation: null },
    });
  });

  it("denies guests on latest/enqueue, denies viewers and read-only keys on enqueue, and maps storage failures to 503", async () => {
    const repo = makeRepo();

    const guestLatest = await callOrpc(
      "collectorJobs/latest",
      {},
      { collectorJobs: repo, email: "guest@vertex.test", role: "guest" }
    );
    expect(guestLatest.status).toBe(403);

    const viewerEnqueue = await callOrpc(
      "collectorJobs/enqueue",
      { collector: "flow" },
      { collectorJobs: repo, email: "viewer@vertex.test", role: "member" }
    );
    expect(viewerEnqueue.status).toBe(403);

    const readKeyEnqueue = await callOrpc(
      "collectorJobs/enqueue",
      { collector: "flow" },
      { apiKeyAccess: "read", collectorJobs: repo }
    );
    expect(readKeyEnqueue.status).toBe(403);

    // Unwired collectorJobs -> 503
    const unwired = await callOrpc("collectorJobs/latest", {});
    expect(unwired.status).toBe(503);

    // DB throw -> 503 on both enqueue and latest
    const brokenRepo = makeRepo({
      enqueue: vi.fn(async () => {
        throw new Error("db down");
      }),
      latestByCollector: vi.fn(async () => {
        throw new Error("db down");
      }),
    });
    expect(
      (
        await callOrpc(
          "collectorJobs/enqueue",
          { collector: "flow" },
          { collectorJobs: brokenRepo }
        )
      ).status
    ).toBe(503);
    expect(
      (
        await callOrpc(
          "collectorJobs/latest",
          {},
          { collectorJobs: brokenRepo }
        )
      ).status
    ).toBe(503);

    // Direct router call with a read-only viewer session hits the handler's callerCanWrite guard
    const directClient = createRouterClient(collectorJobsRouter, {
      context: {
        agentViewerEmails: ["viewer@vertex.test"],
        capabilities: {} as never,
        collectorJobs: repo,
        operatorEmails: ["op@vertex.test"],
        repositories: {} as Repositories,
        requestId: "req-direct",
        requireRole: vi.fn(),
        requireSession: async () => ({
          factor: null,
          factorRequired: false,
          principal: {
            role: "member",
            status: "active",
            userId: "user-viewer",
          },
          session: {
            createdAt: NOW,
            expiresAt: new Date(NOW.getTime() + 60_000),
            id: "sess-v",
            ipAddress: null,
            updatedAt: NOW,
            userAgent: null,
            userId: "user-viewer",
          },
          user: {
            createdAt: NOW,
            email: "viewer@vertex.test",
            emailVerified: true,
            id: "user-viewer",
            image: null,
            name: "Viewer",
            role: "member",
            status: "active",
            updatedAt: NOW,
          },
        }),
      },
    });
    await expect(
      directClient.enqueue({ collector: "flow" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
