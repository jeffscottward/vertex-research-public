import { canonicalJson, sha256Hex } from "../canonical-json.ts";
import {
  type DecisionEntryKind,
  type DecisionLedgerEntry,
  RESEARCH_RIGOR_VERSION,
  type VerifyDecisionLedgerOutput,
} from "../contracts/research-rigor.ts";

// Tamper-evident SHA-256 hash-chained decision ledger (pure).
// Inspired by tradememory-protocol & llm-quant tamper-evident ledgers, built cleanly for
// Vertex Research Postgres/oRPC records without JSON data files or third-party MCP servers.

export const DECISION_LEDGER_GENESIS_HASH = "0".repeat(64);

export type NewDecisionLedgerInput = Readonly<{
  kind: DecisionEntryKind;
  payload: Readonly<Record<string, unknown>>;
  strategyId: string;
  timestamp: string;
}>;

const computeEntryHash = async (
  entry: Omit<DecisionLedgerEntry, "entryHash">
): Promise<string> =>
  sha256Hex(
    canonicalJson({
      kind: entry.kind,
      payload: entry.payload,
      prevHash: entry.prevHash,
      seq: entry.seq,
      strategyId: entry.strategyId,
      timestamp: entry.timestamp,
    })
  );

export const appendDecisionLedgerEntry = async (
  chain: readonly DecisionLedgerEntry[],
  input: NewDecisionLedgerInput
): Promise<DecisionLedgerEntry> => {
  const last = chain.at(-1);
  const seq = last === undefined ? 0 : last.seq + 1;
  const prevHash =
    last === undefined ? DECISION_LEDGER_GENESIS_HASH : last.entryHash;

  const unsigned: Omit<DecisionLedgerEntry, "entryHash"> = {
    kind: input.kind,
    payload: { ...input.payload },
    prevHash,
    seq,
    strategyId: input.strategyId,
    timestamp: input.timestamp,
  };
  const entryHash = await computeEntryHash(unsigned);
  return { ...unsigned, entryHash };
};

export const verifyDecisionLedger = async (
  entries: readonly DecisionLedgerEntry[]
): Promise<VerifyDecisionLedgerOutput> => {
  let expectedPrevHash = DECISION_LEDGER_GENESIS_HASH;

  for (const [index, entry] of entries.entries()) {
    if (entry.seq !== index) {
      return {
        checkedCount: index,
        firstFailureIndex: index,
        firstFailureReason: `Sequence mismatch at index ${index}: expected seq ${index}, got ${entry.seq}.`,
        genesisHash: DECISION_LEDGER_GENESIS_HASH,
        headHash: expectedPrevHash,
        valid: false,
        version: RESEARCH_RIGOR_VERSION,
      };
    }

    if (entry.prevHash !== expectedPrevHash) {
      return {
        checkedCount: index,
        firstFailureIndex: index,
        firstFailureReason: `Broken hash link at index ${index}: prevHash does not match prior entryHash.`,
        genesisHash: DECISION_LEDGER_GENESIS_HASH,
        headHash: expectedPrevHash,
        valid: false,
        version: RESEARCH_RIGOR_VERSION,
      };
    }

    const expectedHash = await computeEntryHash({
      kind: entry.kind,
      payload: entry.payload,
      prevHash: entry.prevHash,
      seq: entry.seq,
      strategyId: entry.strategyId,
      timestamp: entry.timestamp,
    });

    if (entry.entryHash !== expectedHash) {
      return {
        checkedCount: index,
        firstFailureIndex: index,
        firstFailureReason: `Tampered entry at index ${index}: computed SHA-256 hash does not match recorded entryHash.`,
        genesisHash: DECISION_LEDGER_GENESIS_HASH,
        headHash: expectedPrevHash,
        valid: false,
        version: RESEARCH_RIGOR_VERSION,
      };
    }

    expectedPrevHash = entry.entryHash;
  }

  return {
    checkedCount: entries.length,
    firstFailureIndex: null,
    firstFailureReason: null,
    genesisHash: DECISION_LEDGER_GENESIS_HASH,
    headHash: expectedPrevHash,
    valid: true,
    version: RESEARCH_RIGOR_VERSION,
  };
};
