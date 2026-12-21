import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import {
  DatabasePersistenceError,
  type MasterRulesRepository,
  masterRuleSearchWords,
  type Repositories,
} from "@darkfactory/db/server";
import { call } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";

import {
  MASTER_RULES_NOTE,
  MASTER_RULES_SEARCH_MAX_LIMIT,
  MasterRulesSearchInputSchema,
  MasterRulesSearchOutputSchema,
} from "./contracts/master-rules.ts";
import { createApiContext } from "./server/context.ts";
import { masterRulesRouter } from "./server/master-rules.ts";

describe("masterRuleSearchWords", () => {
  it("lower-cases, splits on punctuation and drops a plain plural s", () => {
    expect(
      masterRuleSearchWords("Yields, 2s10s & the 10y-2y CURVES; stress")
    ).toEqual(["yield", "2s10s", "the", "10y", "2y", "curve", "stress"]);
  });
});

describe("MasterRulesSearchInputSchema", () => {
  it("bounds the input: a query, a KB id, classes A-D and a limit of 1-25 (default 10)", () => {
    expect(MasterRulesSearchInputSchema.parse({ query: "x" }).limit).toBe(10);
    for (const bad of [
      {},
      { query: " " },
      { limit: MASTER_RULES_SEARCH_MAX_LIMIT + 1, query: "x" },
      { cls: ["E"], query: "x" },
      { kb: "Jay Medrow", query: "x" },
      { extra: true, query: "x" },
    ])
      expect(
        MasterRulesSearchInputSchema.safeParse(bad).success,
        JSON.stringify(bad)
      ).toBe(false);
  });
});

// Router: the operator gate applies; a read-access agent key may search.
const OPERATOR = "operator@domain.test";
const at = new Date("2026-11-11T12:00:00.000Z");

const session = (email: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId: `user-${email}` },
  session: {
    createdAt: at,
    expiresAt: new Date("2026-11-12T12:00:00.000Z"),
    id: `session-${email}`,
    ipAddress: null,
    updatedAt: at,
    userAgent: null,
    userId: `user-${email}`,
  },
  user: {
    createdAt: at,
    email,
    emailVerified: true,
    id: `user-${email}`,
    image: null,
    name: email,
    role: "member",
    status: "active",
    updatedAt: at,
  },
});

const SAMPLE_MATCH = {
  cls: "A" as const,
  consensus: 4,
  id: "C042",
  kbTiers: { "jay-medrow": "top" },
  kbs: ["jay-medrow"],
  kind: "regime",
  reason: "Fits our style.",
  rule: "Watch the 2s10s yield curve before small caps.",
  score: 8.5,
  sources: [
    {
      kb: "jay-medrow",
      recordId: "jay-medrow:regime:1",
      statement: "2s10s steepening leads small caps.",
      url: "https://www.instagram.com/p/AbCdEfGhIjK/",
    },
  ],
  title: "2s10s yield curve lead",
};

const createFakeRepository = (
  searchImpl: MasterRulesRepository["search"] = async () => ({
    kbKnown: true,
    matches: [SAMPLE_MATCH],
    total: 1,
  })
): MasterRulesRepository => ({
  countRules: vi.fn(async () => 1),
  importPack: vi.fn(async () => ({
    kbsDeleted: 0,
    kbsUpserted: 1,
    rulesDeleted: 0,
    rulesUpserted: 1,
  })),
  search: vi.fn(searchImpl),
});

const contextFor = (
  caller: "operator" | "stranger" | "anonymous" | "key",
  masterRules: MasterRulesRepository | null = createFakeRepository()
) => {
  const headers = new Headers();
  if (caller === "key") headers.set("x-api-key", "fictional-agent-key");
  return createApiContext(
    new Request("https://darkfactory.localhost/api/orpc", { headers }),
    {
      agentApiKeys: {
        authenticate: vi.fn(async () => ({
          access: "read" as const,
          apiKeyId: "key-1",
          email: OPERATOR,
          emailVerified: true,
          role: "member" as const,
          status: "active" as const,
          userId: "user-key",
        })),
      } as unknown as NonNullable<
        Parameters<typeof createApiContext>[1]["agentApiKeys"]
      >,
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      ...(masterRules === null ? {} : { masterRules }),
      operatorEmails: [OPERATOR],
      repositories: {} as unknown as Repositories,
      requestId: "request-1",
      requireRole: async () => {
        throw new AuthAuthorizationError(
          AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
          401
        );
      },
      requireSession: async () => {
        if (caller === "anonymous" || caller === "key")
          throw new AuthAuthorizationError(
            AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
            401
          );
        return session(
          caller === "operator" ? OPERATOR : "someone@domain.test"
        );
      },
    }
  );
};

describe("masterRules.search procedure", () => {
  it("answers an operator session and a read-access agent key from Postgres repository", async () => {
    const repo = createFakeRepository();
    for (const caller of ["operator", "key"] as const) {
      const result = await call(
        masterRulesRouter.search,
        { kb: "jay-medrow", limit: 3, query: "2s10s yield curve" },
        { context: contextFor(caller, repo), path: ["masterRules", "search"] }
      );
      expect(MasterRulesSearchOutputSchema.parse(result)).toEqual(result);
      expect(result.matches).toHaveLength(1);
      expect(result.kb).toBe("jay-medrow");
      expect(result.kbKnown).toBe(true);
      expect(result.cls).toBeNull();
      expect(result.note).toBe(MASTER_RULES_NOTE);
    }
    expect(repo.search).toHaveBeenCalledWith({
      cls: null,
      kb: "jay-medrow",
      limit: 3,
      query: "2s10s yield curve",
    });
  });

  it("forwards cls filter and defaults kb/cls to null", async () => {
    const repo = createFakeRepository(async () => ({
      kbKnown: null,
      matches: [],
      total: 0,
    }));
    const result = await call(
      masterRulesRouter.search,
      { cls: ["A", "B"], query: "curve" },
      { context: contextFor("operator", repo), path: ["masterRules", "search"] }
    );
    expect(result.kb).toBeNull();
    expect(result.kbKnown).toBeNull();
    expect(result.cls).toEqual(["A", "B"]);
    expect(repo.search).toHaveBeenCalledWith({
      cls: ["A", "B"],
      kb: null,
      limit: 10,
      query: "curve",
    });
  });

  it("returns STORAGE_ERROR when masterRules repository is not configured or fails persistence", async () => {
    await expect(
      call(
        masterRulesRouter.search,
        { query: "curve" },
        {
          context: contextFor("operator", null),
          path: ["masterRules", "search"],
        }
      )
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    const failing = createFakeRepository(async () => {
      throw new DatabasePersistenceError("masterRules.search");
    });
    await expect(
      call(
        masterRulesRouter.search,
        { query: "curve" },
        {
          context: contextFor("operator", failing),
          path: ["masterRules", "search"],
        }
      )
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    const unexpected = createFakeRepository(async () => {
      throw new TypeError("unexpected");
    });
    await expect(
      call(
        masterRulesRouter.search,
        { query: "curve" },
        {
          context: contextFor("operator", unexpected),
          path: ["masterRules", "search"],
        }
      )
    ).rejects.toBeInstanceOf(TypeError);
  });

  it("refuses a signed-in non-operator and an anonymous caller", async () => {
    await expect(
      call(
        masterRulesRouter.search,
        { query: "curve" },
        { context: contextFor("stranger"), path: ["masterRules", "search"] }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    return expect(
      call(
        masterRulesRouter.search,
        { query: "curve" },
        { context: contextFor("anonymous"), path: ["masterRules", "search"] }
      )
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});
