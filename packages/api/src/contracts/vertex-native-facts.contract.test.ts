import {
  canonicalArtifactJson,
  hashArtifact,
} from "@darkfactory/shared/vertex";
import { describe, expect, it } from "vitest";
import {
  computeNativeFactProjectionHash,
  NativeFactProjectionSchema,
  NativeFactSchema,
  NativeJournalProofSchema,
  parseNativeFactProjection,
  parseNativeJournalProof,
  VERTEX_NATIVE_FACT_CONTRACT_SCHEMAS,
} from "./vertex-native-facts.ts";

const at = "2026-09-22T12:00:00.000000001Z";
const later = "2026-09-22T12:00:00.000000002Z";
const expires = "2026-09-22T12:01:00Z";
const sha = "a".repeat(64);
const scope = {
  accountAlias: "synthetic-paper",
  environment: "paper",
  ownerEpoch: "1",
  streamId: "native-stream",
} as const;
const option = {
  cashDelta: "-100",
  currency: "USD",
  dueAt: expires,
  fillEventIds: ["fill-1"],
  instrumentId: "option-1",
  quantity: "1",
  settlementId: "settlement-1",
  settlementKind: "physical",
  settlementState: "pending",
  shareDelta: "1",
  underlyingId: "equity-1",
} as const;
const facts = [
  {
    journalHeadHash: sha,
    journalSequence: "9007199254740993",
    kind: "checkpoint",
    snapshotId: "snapshot-1",
    snapshotSha256: sha,
  },
  {
    cashDelta: "10",
    currency: "USD",
    fillEventIds: ["fill-1"],
    kind: "cash-settlement",
    settlementId: "cash-1",
  },
  { kind: "assignment", ...option },
  { kind: "exercise", ...option },
  { kind: "option-expiry", ...option, cashDelta: "0", shareDelta: "0" },
  {
    actionId: "split-1",
    cashDelta: "0",
    currency: "USD",
    kind: "corporate-action",
    newInstrumentId: "new-1",
    newQuantity: "2",
    oldInstrumentId: "old-1",
    previousQualificationSha256: sha,
    previousQuantity: "1",
    quantityDenominator: "1",
    quantityNumerator: "2",
    replacementQualificationSha256: "b".repeat(64),
  },
  {
    kind: "reconciliation",
    observedSnapshotId: "snapshot-1",
    reconciled: true,
    reconciliationId: "reconcile-1",
    unknownCount: 0,
  },
  {
    action: "pause-new-risk",
    grantId: null,
    kind: "kill-state",
    reasonCodes: ["operator-pause"],
  },
] as const;
const fixture = async (factInput: unknown = facts[2]) => {
  const fact = NativeFactSchema.parse(factInput);
  const proof = NativeJournalProofSchema.parse({
    proofKind: "native-journal-event",
    schemaVersion: "1.0.0",
    ...scope,
    eventType: fact.kind,
    factOrdinal: 0,
    journalHeadHash: fact.kind === "checkpoint" ? fact.journalHeadHash : sha,
    journalSequence:
      fact.kind === "checkpoint" ? fact.journalSequence : "9007199254740993",
    occurredAt: at,
    payload: fact,
    sourceEventId: "journal-event-1",
  });
  const proofBytes = new TextEncoder().encode(canonicalArtifactJson(proof));
  const projection = NativeFactProjectionSchema.parse({
    projectionId: "fact-2",
    schemaVersion: "1.0.0",
    ...scope,
    actorId: "native-emitter",
    authoritative: false,
    eventHash: sha,
    executionAuthorized: false,
    expiresAt: expires,
    fact,
    factOrdinal: proof.factOrdinal,
    idempotencyKey: "fact-key-2",
    occurredAt: at,
    policyVersion: "1.0.0",
    previousEventHash: sha,
    proof: {
      artifactId: "journal-proof-1",
      sha256: await hashArtifact(proofBytes),
      sourceEventId: proof.sourceEventId,
    },
    proofJournalHeadHash: proof.journalHeadHash,
    proofJournalSequence: proof.journalSequence,
    receivedAt: later,
    reservationAuthority: "native-owner-only",
    sequence: "2",
    sourceKind: "paper-simulation",
  });
  return {
    projection: NativeFactProjectionSchema.parse({
      ...projection,
      eventHash: await computeNativeFactProjectionHash(projection),
    }),
    proof,
    proofBytes,
  };
};

// Authored only; no native/runtime/schema generation or execution performed.
describe("strict native simulation fact projections", () => {
  it("releases exactly three additive schemas and eight fixed typed variants", () => {
    expect(Object.keys(VERTEX_NATIVE_FACT_CONTRACT_SCHEMAS)).toEqual([
      "NativeFact",
      "NativeFactProjection",
      "NativeJournalProof",
    ]);

    for (const fact of facts) {
      const parsed = NativeFactSchema.parse(fact);
      expect(parsed).toEqual(fact);
      expect(Object.isFrozen(parsed)).toBe(true);
      expect(
        NativeFactSchema.safeParse({ ...fact, rawMetadata: {} }).success
      ).toBe(false);
    }
  });

  it.each(facts)(
    "binds canonical $kind proof and preserves immutable journal provenance",
    async (fact) => {
      const value = await fixture(fact);
      expect(await parseNativeFactProjection(value.projection)).toEqual(
        value.projection
      );
      expect(
        await parseNativeJournalProof(value.projection, value.proofBytes)
      ).toEqual(value.proof);
      return expect(Object.isFrozen(value.projection.fact)).toBe(true);
    }
  );

  it("requires sequence2+ and a mandatory predecessor after portfolio genesis", async () => {
    const { projection } = await fixture();
    for (const sequence of ["0", "1", "01", 2, "2.0", "invalid"]) {
      expect(
        NativeFactProjectionSchema.safeParse({ ...projection, sequence })
          .success
      ).toBe(false);
    }
    expect(
      NativeFactProjectionSchema.safeParse({
        ...projection,
        sequence: "9007199254740993",
      }).success
    ).toBe(true);
    return expect(
      NativeFactProjectionSchema.safeParse({
        ...projection,
        previousEventHash: null,
      }).success
    ).toBe(false);
  });

  it("distinguishes pending future obligations from settled economic facts", async () => {
    const { projection } = await fixture();
    expect(NativeFactProjectionSchema.safeParse(projection).success).toBe(true);
    expect(
      NativeFactProjectionSchema.safeParse({
        ...projection,
        fact: { ...option, kind: "assignment", settlementState: "settled" },
      }).success
    ).toBe(false);
    expect(
      NativeFactProjectionSchema.safeParse({
        ...projection,
        fact: {
          ...option,
          dueAt: at,
          kind: "assignment",
          settlementState: "settled",
        },
      }).success
    ).toBe(true);
    expect(
      NativeFactSchema.safeParse({ ...option, kind: "option-expiry" }).success
    ).toBe(false);
    expect(
      NativeFactSchema.safeParse({
        ...option,
        kind: "assignment",
        settlementKind: "cash",
      }).success
    ).toBe(false);
    return expect(
      NativeFactSchema.safeParse({
        ...option,
        instrumentId: option.underlyingId,
        kind: "assignment",
      }).success
    ).toBe(false);
  });

  it("keeps observations paper only nonauthoritative and nanosecond ordered", async () => {
    const { projection } = await fixture();
    for (const change of [
      { environment: "live" },
      { environment: "research" },
      { sourceKind: "broker-observation" },
      { authoritative: true },
      { executionAuthorized: true },
      { reservationAuthority: "cloud" },
      { occurredAt: later, receivedAt: at },
      { expiresAt: at },
    ]) {
      expect(
        NativeFactProjectionSchema.safeParse({ ...projection, ...change })
          .success
      ).toBe(false);
    }
    return expect(
      NativeFactProjectionSchema.safeParse({
        ...projection,
        strategyVersion: "fictional-strategy",
      }).success
    ).toBe(false);
  });

  it("rejects duplicates invalid currencies noncanonical scalars and unjustified reset", () => {
    expect(
      NativeFactSchema.safeParse({
        ...facts[1],
        fillEventIds: ["fill-1", "fill-1"],
      }).success
    ).toBe(false);
    expect(
      NativeFactSchema.safeParse({ ...facts[1], cashDelta: 1 }).success
    ).toBe(false);
    expect(
      NativeFactSchema.safeParse({ ...facts[1], currency: "usd" }).success
    ).toBe(false);
    expect(
      NativeFactSchema.safeParse({ ...facts[5], quantityDenominator: "0" })
        .success
    ).toBe(false);
    expect(
      NativeFactSchema.safeParse({ ...facts[6], unknownCount: 1 }).success
    ).toBe(false);
    expect(
      NativeFactSchema.safeParse({ ...facts[6], unknownCount: -0 }).success
    ).toBe(false);
    expect(
      NativeFactSchema.safeParse({ ...facts[7], action: "reset-new-risk" })
        .success
    ).toBe(false);
    return expect(
      NativeFactSchema.safeParse({
        ...facts[7],
        action: "reset-new-risk",
        grantId: "reset-grant-1",
      }).success
    ).toBe(true);
  });

  it("hashes exactly the observation without eventHash but retains receivedAt and proof", async () => {
    const { projection } = await fixture();
    const { eventHash: _eventHash, ...body } = projection;
    expect(await computeNativeFactProjectionHash(projection)).toBe(
      await hashArtifact(body)
    );
    await expect(
      parseNativeFactProjection({ ...projection, actorId: "other" })
    ).rejects.toThrow("hash mismatch");
    await expect(
      parseNativeFactProjection({ ...projection, receivedAt: expires })
    ).rejects.toThrow("hash mismatch");
    return await expect(
      parseNativeFactProjection({
        ...projection,
        proof: { ...projection.proof, artifactId: "other" },
      })
    ).rejects.toThrow("hash mismatch");
  });

  it("rejects unknown or unbound journal proof identities even after resealing their bytes", async () => {
    const original = await fixture();

    for (const change of [
      { accountAlias: "other" },
      { streamId: "other" },
      { ownerEpoch: "2" },
      { sourceEventId: "other" },
      { journalSequence: "2" },
      { journalHeadHash: "b".repeat(64) },
      { factOrdinal: 1 },
      { occurredAt: later },
      {
        eventType: "cash-settlement",
        payload: NativeFactSchema.parse(facts[1]),
      },
    ]) {
      const proofBytes = new TextEncoder().encode(
        canonicalArtifactJson({ ...original.proof, ...change })
      );
      const proposal = {
        ...original.projection,
        proof: {
          ...original.projection.proof,
          sha256: await hashArtifact(proofBytes),
        },
      };
      const projection = {
        ...proposal,
        eventHash: await computeNativeFactProjectionHash(proposal),
      };
      await expect(
        parseNativeJournalProof(projection, proofBytes)
      ).rejects.toThrow("binding mismatch");
    }
  });

  it("requires canonical bounded bytes and does not mistake whitespace or a BOM for proof", async () => {
    const original = await fixture();
    await expect(
      parseNativeJournalProof(original.projection, new Uint8Array())
    ).rejects.toThrow("Invalid native proof bytes");
    await expect(
      parseNativeJournalProof(original.projection, new Uint8Array(1_048_577))
    ).rejects.toThrow("Invalid native proof bytes");

    for (const text of [
      ` ${canonicalArtifactJson(original.proof)}`,
      `\uFEFF${canonicalArtifactJson(original.proof)}`,
    ]) {
      const proofBytes = new TextEncoder().encode(text);
      const proposal = {
        ...original.projection,
        proof: {
          ...original.projection.proof,
          sha256: await hashArtifact(proofBytes),
        },
      };
      const projection = {
        ...proposal,
        eventHash: await computeNativeFactProjectionHash(proposal),
      };
      await expect(
        parseNativeJournalProof(projection, proofBytes)
      ).rejects.toThrow();
    }
  });

  it("requires checkpoint journal sequence/head to match its proof envelope", async () => {
    const original = await fixture(facts[0]);
    const proofBytes = new TextEncoder().encode(
      canonicalArtifactJson({ ...original.proof, journalSequence: "2" })
    );
    const proposal = {
      ...original.projection,
      proof: {
        ...original.projection.proof,
        sha256: await hashArtifact(proofBytes),
      },
      proofJournalSequence: "2",
    };
    const projection = {
      ...proposal,
      eventHash: await computeNativeFactProjectionHash(proposal),
    };
    return await expect(
      parseNativeJournalProof(projection, proofBytes)
    ).rejects.toThrow("Checkpoint proof head mismatch");
  });

  it("keeps journal sequence independent and bounds fact identity within one transition", async () => {
    const original = await fixture();
    expect(original.projection.sequence).toBe("2");
    expect(original.projection.proofJournalSequence).toBe("9007199254740993");
    for (const factOrdinal of [-1, 64, 0.5, -0, "0"]) {
      expect(
        NativeFactProjectionSchema.safeParse({
          ...original.projection,
          factOrdinal,
        }).success
      ).toBe(false);
      expect(
        NativeJournalProofSchema.safeParse({ ...original.proof, factOrdinal })
          .success
      ).toBe(false);
    }

    for (const factOrdinal of [0, 63]) {
      expect(
        NativeFactProjectionSchema.safeParse({
          ...original.projection,
          factOrdinal,
        }).success
      ).toBe(true);
      expect(
        NativeJournalProofSchema.safeParse({ ...original.proof, factOrdinal })
          .success
      ).toBe(true);
    }
  });

  it("snapshots proof bytes before yielding and never calls a caller iterator", async () => {
    const original = await fixture();
    Object.defineProperty(original.proofBytes, Symbol.iterator, {
      value: () => {
        throw new Error("untrusted iterator");
      },
    });
    const pending = parseNativeJournalProof(
      original.projection,
      original.proofBytes
    );
    original.proofBytes.fill(0);
    return expect(await pending).toEqual(original.proof);
  });

  it("rejects invalid Gregorian timestamps during ordering checks and mismatched proof digests", async () => {
    const original = await fixture();
    expect(
      NativeFactProjectionSchema.safeParse({
        ...original.projection,
        occurredAt: "2026-02-31T00:00:00Z",
      }).success
    ).toBe(false);
    const tamperedBytes = new TextEncoder().encode('{"tampered":true}');
    await expect(
      parseNativeJournalProof(original.projection, tamperedBytes)
    ).rejects.toThrow("Native proof hash mismatch");
  });
});
