import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import {
  DatabasePersistenceError,
  type FinvizAcquireInput,
  type FinvizAcquireResult,
  type FinvizPageSnapshotRow,
  type FinvizRepository,
  type FinvizStockSnapshotRow,
  type Repositories,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import {
  FinvizIndustriesOutputSchema,
  FinvizListOutputSchema,
  FinvizStockOutputSchema,
} from "./contracts/finviz.ts";
import {
  finvizTestIndustriesPage,
  finvizTestListPage,
} from "./finviz/finviz-lists.fixture.ts";
import {
  FINVIZ_TEST_CHALLENGE,
  finvizTestPage,
} from "./finviz/finviz-page.fixture.ts";
import { parseFinvizStockPage } from "./finviz/finviz-page.ts";
import { createApiContext } from "./server/context.ts";
import { FINVIZ_DAY_LIMIT, FINVIZ_VIEWER_DAY_LIMIT } from "./server/finviz.ts";
import { handleApiRequest } from "./server/handler.ts";

const NOW = new Date("2026-12-28T15:00:00.000Z");
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const later = (ms: number) => new Date(NOW.getTime() + ms);

const page = parseFinvizStockPage(finvizTestPage(), "ACME");
if (page.type !== "detail") throw new Error("The test page must be readable");
const DETAIL = page.detail;

const denied = () =>
  new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);

const session = (userId: string): SafeAuthSession => {
  const role = userId === "guest" ? "guest" : "member";
  return {
    principal: { role, status: "active", userId },
    session: {
      createdAt: NOW,
      expiresAt: later(HOUR),
      id: `session-${userId}`,
      ipAddress: null,
      updatedAt: NOW,
      userAgent: null,
      userId,
    },
    user: {
      createdAt: NOW,
      email: `${userId}@domain.test`,
      emailVerified: true,
      id: userId,
      image: null,
      name: userId,
      role,
      status: "active",
      updatedAt: NOW,
    },
  };
};

/** One stored row and one gate answer; records what the procedure writes. */
const store = (
  row: Partial<FinvizStockSnapshotRow> | null = null,
  gate: FinvizAcquireResult = { lease: later(13_000), status: "acquired" }
) => ({
  acquire: vi.fn(async (_input: FinvizAcquireInput) => gate),
  find: vi.fn(async () =>
    row === null
      ? null
      : {
          checkedAt: NOW,
          fetchedAt: null,
          payload: null,
          problem: null,
          source: null,
          ticker: "ACME",
          ...row,
        }
  ),
  findPage: vi.fn<FinvizRepository["findPage"]>(async () => null),
  release: vi.fn<FinvizRepository["release"]>(async () => undefined),
  saveDetail: vi.fn<FinvizRepository["saveDetail"]>(async () => undefined),
  savePage: vi.fn<FinvizRepository["savePage"]>(async () => undefined),
  savePageProblem: vi.fn<FinvizRepository["savePageProblem"]>(
    async () => undefined
  ),
  saveProblem: vi.fn<FinvizRepository["saveProblem"]>(async () => undefined),
});

const copy = (age: number): Partial<FinvizStockSnapshotRow> => ({
  checkedAt: ago(age),
  fetchedAt: ago(age),
  payload: DETAIL,
  source: "finviz_page",
});

const fetchPage = vi.fn(
  async (_url: string, _init?: RequestInit) => new Response(finvizTestPage())
);

/** Signed-in user; null = signed out. "owner" is an operator, "viewer" the agent viewer. */
const api = (
  finviz: FinvizRepository | undefined,
  user: string | null = "owner",
  apiKey?: string
) =>
  createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request) => {
      if (apiKey !== undefined) request.headers.set("x-api-key", apiKey);
      const context = createApiContext(request, {
        agentViewerEmails: ["viewer@domain.test"],
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        operatorEmails: ["owner@domain.test"],
        repositories: (finviz === undefined
          ? {}
          : { finviz }) as unknown as Repositories,
        requestId: "request-1",
        requireRole: async () => {
          throw denied();
        },
        requireSession: async () => {
          if (user === null) throw denied();
          return session(user);
        },
      });
      return handleApiRequest(request, context);
    },
  }).finviz;

const read = (
  finviz: FinvizRepository | undefined,
  user: string | null = "owner",
  symbol = "ACME",
  apiKey?: string
) => api(finviz, user, apiKey).stock({ symbol });

const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => new Error("Expected the call to fail"),
    (reason: unknown) => reason
  );
  if (!(error instanceof ORPCError)) throw error;
  return { code: error.code, message: error.message, status: error.status };
};

describe("finviz.stock", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubGlobal("fetch", fetchPage);
    fetchPage.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reads the page once, stores it, then ends the lease", async () => {
    const repository = store();
    const output = await read(repository, "owner", "acme");
    expect(output).toEqual({
      detail: DETAIL,
      fetchedAt: NOW.toISOString(),
      sourceLabel: "Finviz public page",
      staleReason: null,
      symbol: "ACME",
      url: "https://finviz.com/stock?t=ACME",
    });
    expect(FinvizStockOutputSchema.parse(output)).toEqual(output);
    expect(repository.acquire).toHaveBeenCalledWith({
      dayLimit: FINVIZ_DAY_LIMIT,
      leaseMs: 30_000,
      now: NOW,
      source: "finviz_page",
    });
    expect(repository.saveDetail).toHaveBeenCalledWith({
      at: NOW,
      payload: DETAIL,
      source: "finviz_page",
      ticker: "ACME",
    });
    expect(repository.release).toHaveBeenCalledWith({
      lease: later(13_000),
      nextAt: later(3000),
      pause: null,
      source: "finviz_page",
    });
    expect(repository.saveDetail.mock.invocationCallOrder[0]).toBeLessThan(
      repository.release.mock.invocationCallOrder[0] ?? 0
    );
  });

  it("shows a copy under 6 hours without a request", async () => {
    const repository = store(copy(6 * HOUR - 1));
    expect(await read(repository)).toMatchObject({
      detail: DETAIL,
      staleReason: null,
    });
    expect(repository.acquire).not.toHaveBeenCalled();
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it.each([
    ["a copy of 6 hours", copy(6 * HOUR)],
    ["a payload of an older shape", { ...copy(0), payload: { old: true } }],
    ["a copy of another source", { ...copy(0), source: "other" }],
    [
      "a problem that is over",
      { checkedAt: ago(HOUR), problem: "unreadable" as const },
    ],
  ])("reads again after %s", async (_case, row) => {
    expect(await read(store(row))).toMatchObject({
      fetchedAt: NOW.toISOString(),
      staleReason: null,
    });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("writes a share class as Finviz does and keeps the asked symbol", async () => {
    fetchPage.mockResolvedValueOnce(
      new Response(finvizTestPage({ ticker: "TST-B" }))
    );
    expect(await read(store(), "owner", "TST.B")).toMatchObject({
      symbol: "TST.B",
      url: "https://finviz.com/stock?t=TST-B",
    });
  });

  it("sends nothing for a symbol that Finviz cannot have", async () => {
    const repository = store();
    expect(
      await failure(read(repository, "owner", "ABCDEFGHIJ.ABC"))
    ).toMatchObject({ code: "NOT_FOUND", status: 404 });
    expect(repository.find).not.toHaveBeenCalled();
  });

  it("answers BUSY at once while another read runs, also with an old copy", async () => {
    const repository = store(copy(7 * HOUR), { status: "busy" });
    expect(await failure(read(repository))).toEqual({
      code: "BUSY",
      message: "Another Finviz read is running",
      status: 409,
    });
    expect(fetchPage).not.toHaveBeenCalled();
    expect(repository.release).not.toHaveBeenCalled();
  });

  it("sends nothing while paused: an old copy with the reason, else the reason", async () => {
    const paused = {
      reason: "Finviz refused the request (HTTP 403)",
      status: "paused",
      until: later(HOUR),
    } as const;
    const reason =
      "Finviz refused the request (HTTP 403). Next try after 2026-12-28 16:00 UTC";
    expect(await read(store(copy(7 * HOUR), paused))).toMatchObject({
      detail: DETAIL,
      fetchedAt: ago(7 * HOUR).toISOString(),
      staleReason: reason,
    });
    expect(await failure(read(store(null, paused)))).toEqual({
      code: "UNAVAILABLE",
      message: reason,
      status: 503,
    });
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("stops at the day limit", async () => {
    expect(
      await failure(read(store(null, { status: "day_limit" })))
    ).toMatchObject({
      code: "UNAVAILABLE",
      message:
        "The daily limit of Finviz reads is reached. Next try after midnight in New York",
    });
  });

  it("pauses all reads after a refusal", async () => {
    fetchPage.mockResolvedValueOnce(new Response(FINVIZ_TEST_CHALLENGE));
    const repository = store();
    expect(await failure(read(repository))).toMatchObject({
      code: "UNAVAILABLE",
      message:
        "Finviz did not send a stock page. Next try after 2026-12-29 15:00 UTC",
    });
    expect(repository.release).toHaveBeenCalledWith(
      expect.objectContaining({
        pause: {
          reason: "Finviz did not send a stock page",
          until: later(24 * HOUR),
        },
      })
    );
    expect(repository.saveProblem).not.toHaveBeenCalled();
  });

  it("keeps a problem with the symbol and does not pause the others", async () => {
    fetchPage.mockResolvedValueOnce(new Response(null, { status: 404 }));
    const unknown = store();
    expect(await failure(read(unknown))).toMatchObject({ code: "NOT_FOUND" });
    expect(unknown.saveProblem).toHaveBeenCalledWith({
      at: NOW,
      problem: "not_covered",
      ticker: "ACME",
    });
    expect(unknown.release).toHaveBeenCalledWith(
      expect.objectContaining({ pause: null })
    );
    fetchPage.mockResolvedValueOnce(
      new Response(finvizTestPage({ price: "" }))
    );
    expect(await failure(read(store()))).toMatchObject({
      code: "UNAVAILABLE",
      message:
        "The Finviz page of this symbol is not in the known form. Next try after 2026-12-28 16:00 UTC",
    });
  });

  it("does not ask again soon after a problem, and still shows the last good copy", async () => {
    const row = {
      checkedAt: ago(HOUR),
      problem: "not_covered" as const,
    };
    expect(await failure(read(store(row)))).toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await read(store({ ...copy(9 * HOUR), ...row }))).toMatchObject({
      detail: DETAIL,
      staleReason: "Finviz has no page for this symbol now",
    });
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("ends the lease when the copy cannot be stored", async () => {
    const repository = store();
    repository.saveDetail.mockRejectedValueOnce(
      new DatabasePersistenceError("finviz")
    );
    expect(await failure(read(repository))).toMatchObject({
      code: "STORAGE_ERROR",
      status: 503,
    });
    expect(repository.release).toHaveBeenCalledTimes(1);
  });

  it("keeps the result and the pause when the gate cannot be updated", async () => {
    const down = () => {
      const repository = store();
      repository.release.mockRejectedValue(
        new DatabasePersistenceError("finviz")
      );
      return repository;
    };
    // A good read stays a good read.
    expect(await read(down())).toMatchObject({ detail: DETAIL });

    fetchPage.mockClear();
    fetchPage.mockResolvedValueOnce(new Response("no", { status: 403 }));
    const refusal = {
      code: "UNAVAILABLE",
      message:
        "Finviz refused the request (HTTP 403). Next try after 2026-12-29 15:00 UTC",
    };
    expect(await failure(read(down()))).toMatchObject(refusal);
    // Postgres does not know the pause: the process still sends nothing.
    const next = store();
    expect(await failure(read(next))).toMatchObject(refusal);
    expect(next.acquire).not.toHaveBeenCalled();
    expect(fetchPage).toHaveBeenCalledTimes(1);

    vi.setSystemTime(later(24 * HOUR));
    expect(await read(store())).toMatchObject({ detail: DETAIL });
  });

  it("reports missing storage and unexpected errors", async () => {
    for (const symbol of ["ACME", "ABCDEFGHIJ.ABC"])
      expect(await failure(read(undefined, "owner", symbol))).toMatchObject({
        code: "STORAGE_ERROR",
      });
    const repository = store();
    repository.find.mockRejectedValueOnce(new Error("bug"));
    expect(await failure(read(repository))).toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });

  it("gives the agent viewer a lower day limit", async () => {
    const repository = store();
    await read(repository, "viewer");
    expect(repository.acquire).toHaveBeenCalledWith(
      expect.objectContaining({ dayLimit: FINVIZ_VIEWER_DAY_LIMIT })
    );
  });

  it.each([
    ["a signed-out caller", null, undefined, "UNAUTHORIZED"],
    ["another member", "member", undefined, "FORBIDDEN"],
    ["a guest", "guest", undefined, "FORBIDDEN"],
    ["any API key", "owner", "dfk_test_key", "FORBIDDEN"],
  ])("refuses %s", async (_case, user, apiKey, code) => {
    const repository = store(copy(0));
    expect(await failure(read(repository, user, "ACME", apiKey))).toMatchObject(
      { code }
    );
    expect(repository.find).not.toHaveBeenCalled();
  });
});

describe("finviz.list and finviz.industries", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubGlobal("fetch", fetchPage);
    fetchPage.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const stored = (
    payload: unknown,
    age: number,
    problem: FinvizPageSnapshotRow["problem"] = null
  ) => {
    const repository = store();
    repository.findPage.mockResolvedValue({
      checkedAt: ago(age),
      fetchedAt: ago(age),
      page: "list/upgrades",
      payload,
      problem,
      source: "finviz_page",
    });
    return repository;
  };
  const answer = (html: string) =>
    fetchPage.mockResolvedValueOnce(new Response(html));

  it("reads a list through the gate of the stock page and stores it", async () => {
    answer(finvizTestListPage({ total: 100 }));
    const repository = store();
    const output = await api(repository).list({ list: "upgrades" });
    expect(FinvizListOutputSchema.parse(output)).toEqual(output);
    expect(output).toMatchObject({
      detail: { total: 100 },
      fetchedAt: NOW.toISOString(),
      list: "upgrades",
      sourceLabel: "Finviz public page",
      staleReason: null,
      url: "https://finviz.com/screener/stocks?v=340&s=n_upgrades",
    });
    expect(fetchPage.mock.calls.map(([url]) => url)).toEqual([output.url]);
    expect(repository.findPage).toHaveBeenCalledWith("list/upgrades");
    expect(repository.acquire).toHaveBeenCalledWith({
      dayLimit: FINVIZ_DAY_LIMIT,
      leaseMs: 30_000,
      now: NOW,
      source: "finviz_page",
    });
    expect(repository.savePage).toHaveBeenCalledWith({
      at: NOW,
      page: "list/upgrades",
      payload: output.detail,
      source: "finviz_page",
    });
    expect(repository.release).toHaveBeenCalledTimes(1);
  });

  it("keeps a list for 1 hour and the industry table for 6 hours", async () => {
    const list = { rows: [], total: 0 };
    expect(
      await api(stored(list, HOUR - 1)).list({ list: "upgrades" })
    ).toMatchObject({ detail: list, staleReason: null });
    expect(
      await api(stored({ rows: [] }, 6 * HOUR - 1)).industries()
    ).toMatchObject({ detail: { rows: [] }, staleReason: null });
    expect(fetchPage).not.toHaveBeenCalled();

    answer(finvizTestListPage({ total: 7 }));
    expect(
      await api(stored(list, HOUR)).list({ list: "upgrades" })
    ).toMatchObject({ detail: { total: 7 } });
    answer(finvizTestIndustriesPage());
    const repository = stored({ rows: [] }, 6 * HOUR);
    const output = await api(repository).industries();
    expect(FinvizIndustriesOutputSchema.parse(output)).toEqual(output);
    expect(output.url).toBe(
      "https://finviz.com/groups?g=industry&v=120&o=name"
    );
    expect(repository.savePage).toHaveBeenCalledWith(
      expect.objectContaining({ page: "groups/industry" })
    );
  });

  it("stops one changed page for 1 hour and keeps its last good copy", async () => {
    answer(finvizTestListPage({ signal: "ta_newhigh" }));
    const repository = store();
    expect(await failure(api(repository).list({ list: "upgrades" }))).toEqual({
      code: "UNAVAILABLE",
      message:
        "This Finviz page is not in the known form. Next try after 2026-12-28 16:00 UTC",
      status: 503,
    });
    expect(repository.savePageProblem).toHaveBeenCalledWith({
      at: NOW,
      page: "list/upgrades",
      problem: "unreadable",
    });
    // The other Finviz pages stay readable.
    expect(repository.release).toHaveBeenCalledWith(
      expect.objectContaining({ pause: null })
    );
    const list = { rows: [], total: 0 };
    fetchPage.mockClear();
    expect(
      await api(stored(list, HOUR - 1, "unreadable")).list({ list: "upgrades" })
    ).toMatchObject({
      detail: list,
      staleReason: expect.stringContaining("not in the known form"),
    });
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("says that a page is gone after HTTP 404", async () => {
    fetchPage.mockImplementation(
      async () => new Response(null, { status: 404 })
    );
    const message =
      "Finviz does not have this page now. Next try after 2026-12-28 21:00 UTC";
    expect(await failure(api(store()).list({ list: "wedge" }))).toMatchObject({
      code: "UNAVAILABLE",
      message,
    });
    expect(await failure(api(store()).industries())).toMatchObject({
      code: "UNAVAILABLE",
      message,
    });
    fetchPage.mockImplementation(async () => new Response(finvizTestPage()));
  });

  it("answers BUSY while another Finviz read runs", async () => {
    const repository = store(null, { status: "busy" });
    expect(await failure(api(repository).industries())).toMatchObject({
      code: "BUSY",
      status: 409,
    });
  });

  it.each([
    ["a signed-out caller", null, undefined, "UNAUTHORIZED"],
    ["another member", "member", undefined, "FORBIDDEN"],
    ["a guest", "guest", undefined, "FORBIDDEN"],
    ["any API key", "owner", "dfk_test_key", "FORBIDDEN"],
  ])("refuses %s", async (_case, user, apiKey, code) => {
    const repository = store();
    const finviz = api(repository, user, apiKey);
    expect(await failure(finviz.list({ list: "upgrades" }))).toMatchObject({
      code,
    });
    expect(await failure(finviz.industries())).toMatchObject({ code });
    expect(repository.findPage).not.toHaveBeenCalled();
  });
});
