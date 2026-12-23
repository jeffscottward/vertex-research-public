import { describe, expect, it } from "vitest";

import { RESEARCH_RIGOR_VERSION } from "../contracts/research-rigor.ts";
import {
  appendDecisionLedgerEntry,
  DECISION_LEDGER_GENESIS_HASH,
  verifyDecisionLedger,
} from "./quant-decision-ledger.ts";

describe("quant-decision-ledger", () => {
  it("verifies an empty chain cleanly at the genesis hash", async () => {
    const res = await verifyDecisionLedger([]);
    expect(res).toEqual({
      checkedCount: 0,
      firstFailureIndex: null,
      firstFailureReason: null,
      genesisHash: DECISION_LEDGER_GENESIS_HASH,
      headHash: DECISION_LEDGER_GENESIS_HASH,
      valid: true,
      version: RESEARCH_RIGOR_VERSION,
    });
  });

  it("appends hash-chained entries and verifies the intact chain", async () => {
    const e0 = await appendDecisionLedgerEntry([], {
      kind: "research-verdict",
      payload: { a: 1, b: 2 },
      strategyId: "strat-opt-01",
      timestamp: "2026-12-22T14:00:00Z",
    });
    const e1 = await appendDecisionLedgerEntry([e0], {
      kind: "paper-signal",
      payload: { structure: "call-debit-spread", symbol: "SPY" },
      strategyId: "strat-opt-01",
      timestamp: "2026-12-22T14:35:00Z",
    });

    expect(e0.seq).toBe(0);
    expect(e0.prevHash).toBe(DECISION_LEDGER_GENESIS_HASH);
    expect(e1.seq).toBe(1);
    expect(e1.prevHash).toBe(e0.entryHash);

    const verified = await verifyDecisionLedger([e0, e1]);
    expect(verified.valid).toBe(true);
    expect(verified.checkedCount).toBe(2);
    expect(verified.headHash).toBe(e1.entryHash);
  });

  it("detects tampered payload, broken prevHash, and sequence mismatch", async () => {
    const e0 = await appendDecisionLedgerEntry([], {
      kind: "research-verdict",
      payload: { verdict: "reject" },
      strategyId: "strat-opt-01",
      timestamp: "2026-12-22T14:00:00Z",
    });
    const e1 = await appendDecisionLedgerEntry([e0], {
      kind: "kill-switch-drill",
      payload: { ok: true },
      strategyId: "strat-opt-01",
      timestamp: "2026-12-22T15:00:00Z",
    });

    const tamperedPayload = await verifyDecisionLedger([
      { ...e0, payload: { verdict: "pass" } },
      e1,
    ]);
    expect(tamperedPayload.valid).toBe(false);
    expect(tamperedPayload.firstFailureIndex).toBe(0);
    expect(tamperedPayload.firstFailureReason).toContain("Tampered entry");

    const brokenPrev = await verifyDecisionLedger([
      e0,
      { ...e1, prevHash: "f".repeat(64) },
    ]);
    expect(brokenPrev.valid).toBe(false);
    expect(brokenPrev.firstFailureIndex).toBe(1);
    expect(brokenPrev.firstFailureReason).toContain("Broken hash link");

    const badSeq = await verifyDecisionLedger([e0, { ...e1, seq: 9 }]);
    expect(badSeq.valid).toBe(false);
    expect(badSeq.firstFailureIndex).toBe(1);
    expect(badSeq.firstFailureReason).toContain("Sequence mismatch");
  });
});
