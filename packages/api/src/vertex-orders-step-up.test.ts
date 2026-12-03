import { createInMemoryOrderConfirmNonceRepository } from "@darkfactory/db/server";
import { describe, expect, it } from "vitest";
import {
  consumeConfirmNonce,
  issueConfirmToken,
  verifyConfirmToken,
} from "./server/vertex-orders-confirm.ts";

const SECRET = "test-secret-for-vertex-orders-confirm-32-chars";

describe("vertex-orders confirm token sessionId and Postgres nonce repository", () => {
  it("binds sessionId in confirm tokens and verifies without consuming", async () => {
    const token = await issueConfirmToken(SECRET, {
      action: "submit:AAPL",
      expiresAt: 2000,
      nonce: "nonce-1",
      sessionId: "sess-1",
      userId: "user-1",
    });

    const first = await verifyConfirmToken(
      SECRET,
      token,
      { action: "submit:AAPL", userId: "user-1" },
      1000
    );
    expect(first?.sessionId).toBe("sess-1");

    // Pure verification does not consume the nonce.
    const second = await verifyConfirmToken(
      SECRET,
      token,
      { action: "submit:AAPL", userId: "user-1" },
      1000
    );
    expect(second?.nonce).toBe("nonce-1");

    // Consuming through the nonce repository allows exactly once.
    const repo = createInMemoryOrderConfirmNonceRepository();
    if (!first) throw new Error("expected claims");
    expect(await consumeConfirmNonce(repo, first)).toBe(true);
    expect(await consumeConfirmNonce(repo, first)).toBe(false);
  });
});
