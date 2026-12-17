import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type { OpenbbRepository, Repositories } from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import {
  MACRO_SENTIMENT_BUFFETT_FROM,
  MACRO_SENTIMENT_BUFFETT_IDS,
  MACRO_SENTIMENT_RECENT_IDS,
} from "./macro-sentiment-readouts.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import { setMacroSentimentOptionsForTesting } from "./server/macro-sentiment.ts";

const NOW = new Date("2026-12-17T15:00:00.000Z");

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
          requestId: "req-macro-sentiment-1",
          requireRole: async () => {
            throw new AuthAuthorizationError(
              AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
              401
            );
          },
          requireSession: async () => {
            if (email === null) {
              throw new AuthAuthorizationError(
                AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
                401
              );
            }
            return session(email);
          },
        })
      ),
  });

afterEach(() => setMacroSentimentOptionsForTesting(null));

describe("macroSentiment.get", () => {
  it("runs two split-horizon OpenBB macro reads and computes readouts", async () => {
    setMacroSentimentOptionsForTesting({ now: () => NOW });
    const macroSeries = vi.fn(async (ids: readonly string[] | null) =>
      (ids ?? [])
        .filter((id) =>
          ["NCBEILQ027S", "GDP", "UMCSENT", "NAAIM_EXPOSURE"].includes(id)
        )
        .map((id) => ({
          firstDate: "2026-07-01",
          frequency: "quarterly",
          id,
          lastDate: "2026-10-01",
          name: id,
          pointCount: 1,
          source: id.startsWith("NAAIM_") ? "naaim" : "fred",
          unit: "index",
          updatedAt: NOW,
        }))
    );
    const macroPoints = vi.fn(
      async (ids: readonly string[], _from: string | null) =>
        ids.flatMap((seriesId) => {
          if (seriesId === "NCBEILQ027S")
            return [{ date: "2026-07-01", seriesId, value: 84_181_482 }];
          if (seriesId === "GDP")
            return [{ date: "2026-07-01", seriesId, value: 33_056.203 }];
          if (seriesId === "UMCSENT")
            return [{ date: "2026-10-01", seriesId, value: 48.0 }];
          if (seriesId === "NAAIM_EXPOSURE")
            return [{ date: "2026-09-16", seriesId, value: 71.92 }];
          return [];
        })
    );
    const openbb = {
      macroPoints,
      macroSeries,
    } as unknown as OpenbbRepository;

    const out = await client({ openbb }).macroSentiment.get({});
    expect(macroSeries).toHaveBeenCalledWith(MACRO_SENTIMENT_BUFFETT_IDS);
    expect(macroSeries).toHaveBeenCalledWith(MACRO_SENTIMENT_RECENT_IDS);
    expect(macroPoints).toHaveBeenCalledWith(
      ["NCBEILQ027S", "GDP"],
      MACRO_SENTIMENT_BUFFETT_FROM
    );
    expect(macroPoints).toHaveBeenCalledWith(
      ["UMCSENT", "NAAIM_EXPOSURE"],
      "2021-12-18"
    );
    expect(out.asOf).toBe("2026-12-17");
    expect(out.buffett).toMatchObject({
      band: "extreme_above_200",
      ratioPct: 254.66,
      status: "ok",
    });
    expect(out.consumerStress.umichSentiment).toMatchObject({
      depressed: true,
      status: "ok",
      value: 48,
    });
    expect(out.naaim).toMatchObject({
      band: "neutral",
      status: "ok",
      value: 71.92,
    });
  });

  it("returns operator-safe unavailable readouts without storage or on read failure", async () => {
    setMacroSentimentOptionsForTesting({ now: () => NOW });
    const unconfigured = await client({}).macroSentiment.get({});
    expect(unconfigured.buffett.reason).toBe(
      "Missing: OpenBB macro series storage is not configured."
    );

    const failing = {
      macroSeries: vi.fn(async () => {
        throw new Error("pg_hba secret host failed");
      }),
    } as unknown as OpenbbRepository;
    const failed = await client({ openbb: failing }).macroSentiment.get({});
    expect(failed.naaim.reason).toBe(
      "Missing: OpenBB macro series read failed."
    );
    expect(JSON.stringify(failed)).not.toContain("secret host");
  });

  it("uses the wall clock by default and refuses non-operators", async () => {
    const out = await client({}).macroSentiment.get({});
    expect(out.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await expect(
      client({}, "member@domain.test").macroSentiment.get({})
    ).rejects.toBeInstanceOf(ORPCError);
  });
});
