import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type {
  MarketDailyColumns,
  MarketDailySeriesRepository,
  Repositories,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import {
  CROSS_ASSET_INPUT_IDS,
  CROSS_ASSET_READ_FROM,
} from "./cross-asset-readouts.ts";
import { createApiContext } from "./server/context.ts";
import { setCrossAssetOptionsForTesting } from "./server/cross-asset.ts";
import { handleApiRequest } from "./server/handler.ts";

// 2026-12-14 15:00 UTC is 10:00 on Monday 2026-12-14 in New York.
const NOW = new Date("2026-12-14T15:00:00.000Z");

const session = (email: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId: email },
  session: {
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
    id: `sess-${email}`,
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId: email,
  },
  user: {
    createdAt: NOW,
    email,
    emailVerified: true,
    id: email,
    image: null,
    name: email,
    role: "member",
    status: "active",
    updatedAt: NOW,
  },
});

const client = (
  repositories: Partial<Repositories>,
  email: string | null = "operator@domain.test"
) =>
  createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request: Request) =>
      handleApiRequest(
        request,
        createApiContext(request, {
          agentViewerEmails: [],
          capabilities: {
            ai: false,
            analytics: false,
            emailDelivery: false,
            telemetryExport: false,
          },
          operatorEmails: ["operator@domain.test"],
          repositories: repositories as unknown as Repositories,
          requestId: "req-cross-asset-1",
          requireRole: async () => {
            throw new AuthAuthorizationError(
              AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
              401
            );
          },
          requireSession: async () => {
            if (email === null)
              throw new AuthAuthorizationError(
                AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
                401
              );
            return session(email);
          },
        })
      ),
  });

const usoColumns = (): MarketDailyColumns => {
  const dates: string[] = [];
  for (let day = 1; day <= 30; day += 1)
    dates.push(`2026-11-${String(day).padStart(2, "0")}`);
  return {
    adjClose: dates.map(() => null),
    close: dates.map((_, index) => 50 + index),
    dates,
    high: dates.map(() => null),
    low: dates.map(() => null),
    open: dates.map(() => null),
  };
};

afterEach(() => setCrossAssetOptionsForTesting(null));

describe("crossAsset.get", () => {
  it("loads the inputs once from the read start and computes the readouts", async () => {
    setCrossAssetOptionsForTesting({ now: () => NOW });
    const loadSeries = vi.fn(async () => new Map([["USO", usoColumns()]]));
    const marketDailySeries = {
      loadSeries,
    } as unknown as MarketDailySeriesRepository;
    const out = await client({ marketDailySeries }).crossAsset.get({});
    expect(loadSeries).toHaveBeenCalledWith(CROSS_ASSET_INPUT_IDS, {
      from: CROSS_ASSET_READ_FROM,
    });
    expect(out.asOf).toBe("2026-12-14");
    expect(out.usoScan).toMatchObject({ date: "2026-11-30", status: "ok" });
    expect(out.btcGold).toMatchObject({
      reason: "BTC-USD, GC=F not stored",
      status: "insufficient_data",
    });
    expect(out.researchOnlyNote).toBe(
      "Research context only. Not a trade signal."
    );
  });

  it("makes every readout unavailable without storage or when the read fails", async () => {
    setCrossAssetOptionsForTesting({ now: () => NOW });
    const none = await client({}).crossAsset.get({});
    expect(none.spxHgx.reason).toBe(
      "Missing: daily price series storage is not configured."
    );
    const failing = {
      loadSeries: vi.fn(async () => {
        throw new Error("connection refused: secret host");
      }),
    } as unknown as MarketDailySeriesRepository;
    const failed = await client({ marketDailySeries: failing }).crossAsset.get(
      {}
    );
    expect(failed.kwebDxy.reason).toBe(
      "Missing: daily price series read failed."
    );
    expect(JSON.stringify(failed)).not.toContain("secret host");
  });

  it("uses the wall clock without a test clock and refuses non-operators", async () => {
    const out = await client({}).crossAsset.get({});
    expect(out.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await expect(
      client({}, "member@domain.test").crossAsset.get({})
    ).rejects.toBeInstanceOf(ORPCError);
  });
});
