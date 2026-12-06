import { describe, expect, it, vi } from "vitest";
import {
  toVertexVerifiedNativeApproval,
  type VertexEpochAuthority,
  type VertexNativeApprovalBinding,
  verifyVertexHistoricalEpochApproval,
  verifyVertexNativeApproval,
} from "./vertex-runtime-epoch-approval.ts";
import {
  canonical,
  decodeBase64,
  hashArtifact,
  rawSha,
} from "./vertex-runtime-epoch-bytes.ts";

// Unexecuted regression definitions. The deterministic seed below is PUBLIC
// TEST MATERIAL, never enrollment/default config. No keys are created at import.
const base64 = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
const testKey = async (byte: number) => {
  const prefix = Uint8Array.from([
    0x30, 0x2e, 0x02, 0x01, 0, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04,
    0x22, 0x04, 0x20,
  ]);
  const der = new Uint8Array(48);
  der.set(prefix);
  der.fill(byte, 16);
  const key = await crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "Ed25519" },
    true,
    ["sign"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", key);
  const publicText = jwk.x!.replace(/-/g, "+").replace(/_/g, "/");
  return {
    key,
    publicKeyBase64: publicText.padEnd(
      Math.ceil(publicText.length / 4) * 4,
      "="
    ),
  };
};
const sign = async (
  keyId: string,
  payload: Record<string, unknown>,
  key: CryptoKey
) => {
  const prefix = new TextEncoder().encode(
    "vertex-native-approval-signature-v1\0"
  );
  const body = canonical({ keyId, payload });
  const message = new Uint8Array(prefix.length + body.length);
  message.set(prefix);
  message.set(body, prefix.length);
  const signature = new Uint8Array(
    await crypto.subtle.sign("Ed25519", key, message)
  );
  const signatureHex = Array.from(signature, (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  return { keyId, payload, signatureHex };
};
const fixture = async () => {
  const signer = await testKey(1);
  const statusSigner = await testKey(2);
  const common = {
    accountAlias: "fixture-account",
    currency: "USD",
    environment: "paper" as const,
    policyId: "fixture-policy",
    policySha256: "a".repeat(64),
    policyVersion: "1.0.0",
    simulatorId: "fixture-simulator",
  };
  const statusPayload = {
    ...common,
    checkedNs: "100",
    expiresNs: "200",
    format: "vertex-native-approval-status-v1",
    revision: "1",
    revokedApprovalIds: [] as string[],
    revokedKeyIds: [] as string[],
    revokedNonces: [] as string[],
  };
  const approvalPayload = {
    ...common,
    action: "owner-epoch-transition",
    actorId: "fixture-approver",
    approvalId: "fixture-approval",
    expiresNs: "200",
    format: "vertex-native-approval-v1",
    issuedNs: "100",
    nonce: "b".repeat(64),
    ownerEpoch: "2",
    subject: { transitionSha256: "c".repeat(64) },
  };
  const status = await sign("fixture-status", statusPayload, statusSigner.key);
  const approval = await sign("fixture-approver", approvalPayload, signer.key);
  const authority: VertexEpochAuthority = {
    configuredAtNs: "100",
    currentStatusBase64: base64(canonical(status)),
    currentStatusSha256: await hashArtifact(status),
    grants: [
      {
        accountAlias: "fixture-account",
        action: "owner-epoch-transition",
        actorId: "fixture-approver",
        environment: "paper",
        expiresNs: "200",
        grantId: "fixture-grant",
        journalIdentity: "fixture-journal",
        keyId: "fixture-approver",
        notBeforeNs: "100",
        requestingActorId: "fixture-emitter",
        revoked: false,
        simulatorId: "fixture-simulator",
        streamId: "fixture-stream",
      },
    ],
    keys: [
      {
        actorId: "fixture-approver",
        expiresNs: "1000",
        keyId: "fixture-approver",
        notBeforeNs: "0",
        publicKeyBase64: signer.publicKeyBase64,
        roles: ["approval"],
      },
      {
        actorId: "fixture-status-owner",
        expiresNs: "1000",
        keyId: "fixture-status",
        notBeforeNs: "0",
        publicKeyBase64: statusSigner.publicKeyBase64,
        roles: ["status"],
      },
    ],
    minimumStatusRevision: "1",
    policy: {
      ...common,
      maximumApprovalTtlNs: "100",
      maximumStatusAgeNs: "100",
    },
    statusKeyId: "fixture-status",
    validUntilNs: "200",
  };
  const binding: VertexNativeApprovalBinding = {
    accountAlias: "fixture-account",
    action: "owner-epoch-transition",
    environment: "paper",
    journalIdentity: "fixture-journal",
    ownerEpoch: "2",
    simulatorId: "fixture-simulator",
    streamId: "fixture-stream",
    subject: { transitionSha256: "c".repeat(64) },
  };
  return {
    approval,
    approvalBase64: base64(canonical(approval)),
    approvalPayload,
    authority,
    binding,
    signer,
    statusPayload,
    statusSigner,
  };
};

describe("independently enrolled native Ed25519 authority (deferred)", () => {
  it("verifies exact domain/canonical bytes with independent current status and scoped grant", async () => {
    const f = await fixture();
    const proof = await verifyVertexNativeApproval(
      f.authority,
      f.approvalBase64,
      f.binding,
      "fixture-emitter",
      150n
    );
    expect(proof).toMatchObject({
      approvalId: "fixture-approval",
      grantId: "fixture-grant",
      keyId: "fixture-approver",
      nativeTransitionSha256: "c".repeat(64),
      statusRevision: "1",
    });
    return expect(typeof proof).toBe("object");
  });
  it("returns exact trusted shared-ledger metadata, including real enrolled key fingerprint", async () => {
    const f = await fixture();
    const proof = await verifyVertexNativeApproval(
      f.authority,
      f.approvalBase64,
      f.binding,
      "fixture-emitter",
      150n
    );
    const receipt = toVertexVerifiedNativeApproval(proof);
    expect(Object.keys(receipt).sort()).toEqual(
      [
        "signerKeyId",
        "signerKeySha256",
        "approvalId",
        "nonce",
        "actorId",
        "action",
        "subjectSha256",
        "approvalSha256",
        "statusRevision",
        "statusSha256",
        "expiresAt",
      ].sort()
    );
    expect(receipt.signerKeySha256).toBe(
      await rawSha(decodeBase64(f.signer.publicKeyBase64, 32))
    );
    expect(receipt.approvalSha256).toBe(
      await rawSha(decodeBase64(f.approvalBase64))
    );
    expect(receipt.expiresAt).toBe("1970-01-01T00:00:00.000000200Z");
    return expect(receipt.subjectSha256).toBe("c".repeat(64));
  });
  it.each(["revokedKeyIds", "revokedApprovalIds", "revokedNonces"] as const)(
    "rejects current signed revocation %s",
    async (field) => {
      const f = await fixture();
      f.statusPayload[field] = [
        field === "revokedKeyIds"
          ? "fixture-approver"
          : field === "revokedApprovalIds"
            ? "fixture-approval"
            : "b".repeat(64),
      ];
      const status = await sign(
        "fixture-status",
        f.statusPayload,
        f.statusSigner.key
      );
      const authority = {
        ...f.authority,
        currentStatusBase64: base64(canonical(status)),
        currentStatusSha256: await hashArtifact(status),
      };
      return await expect(
        verifyVertexNativeApproval(
          authority,
          f.approvalBase64,
          f.binding,
          "fixture-emitter",
          150n
        )
      ).rejects.toMatchObject({ code: "denied" });
    }
  );
  it("rejects subject changes even when envelope is otherwise canonical", async () => {
    const f = await fixture();
    return await expect(
      verifyVertexNativeApproval(
        f.authority,
        f.approvalBase64,
        { ...f.binding, subject: { transitionSha256: "d".repeat(64) } },
        "fixture-emitter",
        150n
      )
    ).rejects.toThrow();
  });
  it("rejects unsigned payload changes and forged worker bearer trust", async () => {
    const f = await fixture();
    f.approval.payload["ownerEpoch"] = "3";
    await expect(
      verifyVertexNativeApproval(
        f.authority,
        base64(canonical(f.approval)),
        { ...f.binding, ownerEpoch: "3" },
        "fixture-emitter",
        150n
      )
    ).rejects.toMatchObject({ code: "denied" });
    return await expect(
      verifyVertexNativeApproval(
        { ...f.authority, keys: [] },
        f.approvalBase64,
        f.binding,
        "fixture-emitter",
        150n
      )
    ).rejects.toMatchObject({ code: "unavailable" });
  });
  it("rejects stale status, downgraded status revision and wrong grant actor", async () => {
    const f = await fixture();
    await expect(
      verifyVertexNativeApproval(
        f.authority,
        f.approvalBase64,
        f.binding,
        "different-worker",
        150n
      )
    ).rejects.toMatchObject({ code: "denied" });
    await expect(
      verifyVertexNativeApproval(
        { ...f.authority, minimumStatusRevision: "2" },
        f.approvalBase64,
        f.binding,
        "fixture-emitter",
        150n
      )
    ).rejects.toMatchObject({ code: "denied" });
    return await expect(
      verifyVertexNativeApproval(
        { ...f.authority, validUntilNs: "300" },
        f.approvalBase64,
        f.binding,
        "fixture-emitter",
        200n
      )
    ).rejects.toMatchObject({ code: "stale" });
  });
  return it("rejects a cross-purpose replay grant under epoch action", async () => {
    const f = await fixture();
    const grants = f.authority.grants.map((grant) => ({
      ...grant,
      action: "native-outbox-replay" as const,
    }));
    return await expect(
      verifyVertexNativeApproval(
        { ...f.authority, grants },
        f.approvalBase64,
        f.binding,
        "fixture-emitter",
        150n
      )
    ).rejects.toMatchObject({ code: "denied" });
  });
});

const historicalFixture = async () => {
  const old = await fixture();
  const currentSigner = await testKey(3);
  const nativeSubject = {
    account_alias: "fixture-account",
    current_owner_epoch: "2",
    environment: "paper",
    journal_head_sha256: "b".repeat(64),
    journal_identity: "fixture-journal",
    journal_sequence: "4",
    native_outbox_evidence_sha256: "d".repeat(64),
    native_owner_fence_sha256: "e".repeat(64),
    new_snapshot_sha256: "c".repeat(64),
    prior_owner_epoch: "1",
    prior_projection_hash: "a".repeat(64),
    prior_projection_sequence: "1",
    simulator_id: "fixture-simulator",
    stream_id: "fixture-stream",
  };
  const originalPayload = {
    ...old.approvalPayload,
    subject: { transitionSha256: await hashArtifact(nativeSubject) },
  };
  const original = await sign(
    "fixture-approver",
    originalPayload,
    old.signer.key
  );
  const statusPayload = {
    ...old.statusPayload,
    checkedNs: "300",
    expiresNs: "400",
    revision: "2",
  };
  const status = await sign(
    "fixture-status",
    statusPayload,
    old.statusSigner.key
  );
  const currentPayload = {
    ...old.approvalPayload,
    action: "native-outbox-replay",
    actorId: "fixture-ratifier",
    approvalId: "fixture-current-replay",
    expiresNs: "400",
    issuedNs: "300",
    nonce: "f".repeat(64),
    ownerEpoch: "3",
    subject: { replaySha256: "9".repeat(64) },
  };
  const current = await sign(
    "fixture-ratifier",
    currentPayload,
    currentSigner.key
  );
  const authority: VertexEpochAuthority = {
    ...old.authority,
    configuredAtNs: "300",
    currentStatusBase64: base64(canonical(status)),
    currentStatusSha256: await hashArtifact(status),
    grants: [
      {
        ...old.authority.grants[0]!,
        action: "native-outbox-replay",
        actorId: "fixture-ratifier",
        expiresNs: "400",
        grantId: "fixture-current-grant",
        keyId: "fixture-ratifier",
        notBeforeNs: "300",
      },
    ],
    keys: [
      ...old.authority.keys.map((key) =>
        key.keyId === "fixture-approver" ? { ...key, expiresNs: "200" } : key
      ),
      {
        actorId: "fixture-ratifier",
        expiresNs: "1000",
        keyId: "fixture-ratifier",
        notBeforeNs: "300",
        publicKeyBase64: currentSigner.publicKeyBase64,
        roles: ["approval"],
      },
    ],
    minimumStatusRevision: "2",
    validUntilNs: "400",
  };
  const fresh = {
    approvalBase64: base64(canonical(current)),
    binding: {
      ...old.binding,
      action: "native-outbox-replay" as const,
      ownerEpoch: "3",
      subject: { replaySha256: "9".repeat(64) },
    },
  };
  return {
    authority,
    fresh,
    nativeSubject,
    oldBinding: { ...old.binding, subject: originalPayload.subject },
    originalBase64: base64(canonical(original)),
    statusPayload,
    statusSigner: old.statusSigner,
  };
};

describe("historical epoch signatures under independent fresh replay ratification", () => {
  it("accepts expired original approval/key only as historical provenance under a different fresh signer", async () => {
    const f = await historicalFixture();
    const result = await verifyVertexHistoricalEpochApproval(
      f.authority,
      f.originalBase64,
      f.nativeSubject,
      "fixture-emitter",
      350n,
      f.fresh
    );
    expect(result.historicalApproval).toMatchObject({
      approvalId: "fixture-approval",
      expiresNs: "200",
      historicalOnly: true,
      issuedNs: "100",
      statusRevision: "2",
    });
    expect(result.ratification).toMatchObject({
      action: "native-outbox-replay",
      approvalId: "fixture-current-replay",
      keyId: "fixture-ratifier",
    });
    expect(result.historicalApproval.ratifyingApprovalSha256).toBe(
      result.ratification.approvalSha256
    );
    // Normal transition approval remains strict. Historical verification did
    // not restore this expired key/approval's current owner2 permission.
    return await expect(
      verifyVertexNativeApproval(
        f.authority,
        f.originalBase64,
        f.oldBinding,
        "fixture-emitter",
        350n
      )
    ).rejects.toThrow();
  });
  it.each(["revokedKeyIds", "revokedApprovalIds", "revokedNonces"] as const)(
    "rejects current historical revocation %s despite fresh ratification",
    async (field) => {
      const f = await historicalFixture();
      f.statusPayload[field] = [
        field === "revokedKeyIds"
          ? "fixture-approver"
          : field === "revokedApprovalIds"
            ? "fixture-approval"
            : "b".repeat(64),
      ];
      const status = await sign(
        "fixture-status",
        f.statusPayload,
        f.statusSigner.key
      );
      const authority = {
        ...f.authority,
        currentStatusBase64: base64(canonical(status)),
        currentStatusSha256: await hashArtifact(status),
      };
      return await expect(
        verifyVertexHistoricalEpochApproval(
          authority,
          f.originalBase64,
          f.nativeSubject,
          "fixture-emitter",
          350n,
          f.fresh
        )
      ).rejects.toMatchObject({ code: "denied" });
    }
  );
  it("requires actual fresh replay authority, not the expired original or a caller proof", async () => {
    const f = await historicalFixture();
    await expect(
      verifyVertexHistoricalEpochApproval(
        f.authority,
        f.originalBase64,
        f.nativeSubject,
        "fixture-emitter",
        400n,
        f.fresh
      )
    ).rejects.toThrow();
    await expect(
      verifyVertexHistoricalEpochApproval(
        f.authority,
        f.originalBase64,
        f.nativeSubject,
        "fixture-emitter",
        350n,
        { approvalBase64: f.originalBase64, binding: f.oldBinding }
      )
    ).rejects.toThrow();
    return await expect(
      verifyVertexHistoricalEpochApproval(
        { ...f.authority, grants: [] },
        f.originalBase64,
        f.nativeSubject,
        "fixture-emitter",
        350n,
        f.fresh
      )
    ).rejects.toThrow();
  });
  it("rejects altered original subject and missing explicit historical enrollment", async () => {
    const f = await historicalFixture();
    await expect(
      verifyVertexHistoricalEpochApproval(
        f.authority,
        f.originalBase64,
        { ...f.nativeSubject, new_snapshot_sha256: "0".repeat(64) },
        "fixture-emitter",
        350n,
        f.fresh
      )
    ).rejects.toThrow();
    const authority = {
      ...f.authority,
      keys: f.authority.keys.filter((key) => key.keyId !== "fixture-approver"),
    };
    return await expect(
      verifyVertexHistoricalEpochApproval(
        authority,
        f.originalBase64,
        f.nativeSubject,
        "fixture-emitter",
        350n,
        f.fresh
      )
    ).rejects.toThrow();
  });

  it("checks multi-entry revocation ordering and maps subtle crypto failures to unavailable", async () => {
    const f = await fixture();
    // Two sorted revoked key IDs (not matching active key) exercises index > 0 ordering branch
    f.statusPayload.revokedKeyIds = ["other-key-a", "other-key-b"];
    const status = await sign(
      "fixture-status",
      f.statusPayload,
      f.statusSigner.key
    );
    const authority = {
      ...f.authority,
      currentStatusBase64: base64(canonical(status)),
      currentStatusSha256: await hashArtifact(status),
    };
    const receipt = await verifyVertexNativeApproval(
      authority,
      f.approvalBase64,
      f.binding,
      "fixture-emitter",
      150n
    );
    expect(receipt.approvalId).toBe("fixture-approval");

    // Subtle crypto failure maps to unavailable
    const verifySpy = vi
      .spyOn(globalThis.crypto.subtle, "verify")
      .mockRejectedValueOnce(new Error("crypto hardware unavailable"));
    try {
      await expect(
        verifyVertexNativeApproval(
          f.authority,
          f.approvalBase64,
          f.binding,
          "fixture-emitter",
          150n
        )
      ).rejects.toMatchObject({ code: "unavailable" });
    } finally {
      verifySpy.mockRestore();
    }
  });
});
