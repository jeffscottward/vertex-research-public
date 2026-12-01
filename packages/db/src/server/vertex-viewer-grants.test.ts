import {
  hashArtifact,
  timestampToEpochNanoseconds,
} from "@darkfactory/shared/vertex";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "./client.ts";
import type {
  VertexGrantBinding,
  VertexGrantVersion,
} from "./vertex-authorization-ports.ts";
import {
  deterministicViewerGrantId,
  getVerifiedManagedGrant,
  listKnownViewerCandidateScopes,
  listManagedViewerGrants,
  MANAGED_VIEWER_GRANT_PREFIX,
  nextViewerGrantVersion,
} from "./vertex-viewer-grants.ts";

const makeVerifiedRow = async (
  overrides: Readonly<{
    accountAlias?: string;
    environment?: "paper" | "live";
    resourceId?: "account-scope" | "portfolio";
    granteeActorId?: string;
    status?: "granted" | "revoked";
    version?: string;
    revision?: string;
    validFrom?: string;
    expiresAt?: string;
    recordedAt?: string;
    recordedByActorId?: string;
    rowPatch?: Record<string, unknown>;
  }> = {}
) => {
  const accountAlias = overrides.accountAlias ?? "ibkr-paper";
  const environment = overrides.environment ?? "paper";
  const resourceId = overrides.resourceId ?? "account-scope";
  const granteeActorId = overrides.granteeActorId ?? "viewer-1";
  const status = overrides.status ?? "granted";
  const version = overrides.version ?? "1.0.0";
  const revision = overrides.revision ?? "1";
  const validFrom = overrides.validFrom ?? "2026-12-01T14:00:00.000Z";
  const expiresAt = overrides.expiresAt ?? "2026-12-02T14:00:00.000Z";
  const recordedAt = overrides.recordedAt ?? "2026-12-01T14:00:00.000Z";
  const recordedByActorId = overrides.recordedByActorId ?? "owner-1";

  const grantId = await deterministicViewerGrantId({
    granteeActorId,
    accountAlias,
    environment,
    resourceId,
  });
  const binding: VertexGrantBinding = {
    grantId,
    granteeActorId,
    scope: { accountAlias, environment },
    collectionId: null,
    resourceId,
    actions: ["read"],
  };
  const versionPayload: VertexGrantVersion = {
    ...binding,
    version,
    revision,
    status,
    validFrom,
    expiresAt,
    recordedAt,
    recordedByActorId,
  };
  return {
    account_alias: accountAlias,
    environment,
    grant_id: grantId,
    grantee_actor_id: granteeActorId,
    collection_key: "",
    resource_id: resourceId,
    binding_hash: await hashArtifact(binding),
    binding_payload: binding,
    version_payload: versionPayload,
    record_hash: await hashArtifact(versionPayload),
    version_status: status,
    valid_from_ns: timestampToEpochNanoseconds(validFrom).toString(),
    expires_at_ns: timestampToEpochNanoseconds(expiresAt).toString(),
    recorded_at_ns: timestampToEpochNanoseconds(recordedAt).toString(),
    version_name: version,
    version_revision: revision,
    current_version: version,
    current_revision: revision,
    action_list: ["read"],
    ...overrides.rowPatch,
  };
};

const fakeDb = (rows: readonly Record<string, unknown>[]) =>
  ({
    execute: vi.fn(async () => ({ rows })),
  }) as unknown as Pick<Database, "execute">;

describe("vertex viewer grants DB helpers", () => {
  it("computes deterministic av-grant IDs and monotonic major versions", async () => {
    const id1 = await deterministicViewerGrantId({
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
      resourceId: "account-scope",
    });
    const id2 = await deterministicViewerGrantId({
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
      resourceId: "account-scope",
    });
    const id3 = await deterministicViewerGrantId({
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
      resourceId: "portfolio",
    });
    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);
    expect(id1.startsWith(MANAGED_VIEWER_GRANT_PREFIX)).toBe(true);
    expect(id1).toHaveLength(MANAGED_VIEWER_GRANT_PREFIX.length + 48);

    expect(nextViewerGrantVersion(null)).toBe("1.0.0");
    expect(nextViewerGrantVersion("1.0.0")).toBe("2.0.0");
    expect(nextViewerGrantVersion("9.2.1")).toBe("10.0.0");
    expect(() => nextViewerGrantVersion("not-semver")).toThrow(/integrity/u);
  });

  it("lists known candidate paper/live scopes and rejects corrupted environments", async () => {
    const db = fakeDb([
      { account_alias: "ibkr-live", environment: "live" },
      { account_alias: "ibkr-paper", environment: "paper" },
    ]);
    await expect(listKnownViewerCandidateScopes(db)).resolves.toEqual([
      { accountAlias: "ibkr-live", environment: "live" },
      { accountAlias: "ibkr-paper", environment: "paper" },
    ]);

    const bad = fakeDb([
      { account_alias: "ibkr-research", environment: "research" },
    ]);
    await expect(listKnownViewerCandidateScopes(bad)).rejects.toThrow(
      /integrity/u
    );
  });

  it("lists and verifies managed viewer grants, including revoked records", async () => {
    const activeRow = await makeVerifiedRow({
      resourceId: "account-scope",
      status: "granted",
    });
    const revokedRow = await makeVerifiedRow({
      resourceId: "portfolio",
      status: "revoked",
      version: "2.0.0",
      revision: "2",
    });
    const db = fakeDb([activeRow, revokedRow]);
    const list = await listManagedViewerGrants(db);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      accountAlias: "ibkr-paper",
      environment: "paper",
      resourceId: "account-scope",
      status: "granted",
      version: "1.0.0",
      actions: ["read"],
    });
    expect(list[1]).toMatchObject({
      resourceId: "portfolio",
      status: "revoked",
      version: "2.0.0",
    });
  });

  it("gets a single verified managed grant or returns null when absent", async () => {
    const row = await makeVerifiedRow({
      environment: "live",
      accountAlias: "ibkr-live",
    });
    await expect(
      getVerifiedManagedGrant(
        fakeDb([row]),
        { accountAlias: "ibkr-live", environment: "live" },
        row.grant_id
      )
    ).resolves.toMatchObject({
      grantId: row.grant_id,
      environment: "live",
      accountAlias: "ibkr-live",
    });

    await expect(
      getVerifiedManagedGrant(
        fakeDb([]),
        { accountAlias: "ibkr-live", environment: "live" },
        row.grant_id
      )
    ).resolves.toBeNull();

    await expect(
      getVerifiedManagedGrant(
        fakeDb([]),
        { accountAlias: "ibkr-live", environment: "research" as never },
        row.grant_id
      )
    ).rejects.toThrow(/invalid/u);

    await expect(
      getVerifiedManagedGrant(
        fakeDb([]),
        { accountAlias: "ibkr-live", environment: "live" },
        "other-grant-1"
      )
    ).rejects.toThrow(/invalid/u);
  });

  it("rejects every integrity, hash, action, binding, version, and timestamp tamper", async () => {
    const valid = await makeVerifiedRow();

    const oversized = {
      ...valid,
      binding_payload: { pad: "x".repeat(70_000) },
    };
    const nonJson = { ...valid, binding_payload: { bad: BigInt(1) } };
    const wrongActionBinding = {
      ...valid,
      binding_payload: { ...valid.binding_payload, actions: ["publish"] },
    };
    const nonNullCollection = {
      ...valid,
      binding_payload: { ...valid.binding_payload, collectionId: "c1" },
    };
    const wrongEnvBinding = {
      ...valid,
      binding_payload: {
        ...valid.binding_payload,
        scope: { accountAlias: "ibkr-paper", environment: "research" },
      },
    };
    const wrongResourceBinding = {
      ...valid,
      binding_payload: { ...valid.binding_payload, resourceId: "reviews" },
    };
    const tamperedBindingHash = { ...valid, binding_hash: "0".repeat(64) };
    const tamperedCollectionKey = { ...valid, collection_key: "col" };
    const badActionListType = { ...valid, action_list: "read" };
    const extraActionRow = { ...valid, action_list: ["project", "read"] };
    const tamperedRecordHash = { ...valid, record_hash: "0".repeat(64) };
    const tamperedVersionMismatch = {
      ...valid,
      current_version: "2.0.0",
    };
    const tamperedRevisionZero = await makeVerifiedRow({ revision: "0" });
    const tamperedStatus = {
      ...valid,
      version_status: "revoked",
    };
    const tamperedStatusPayload = {
      ...valid,
      version_payload: { ...valid.version_payload, status: "bogus" },
    };
    const tamperedValidFromNs = { ...valid, valid_from_ns: "1" };

    // Build a row with valid hashes where validFrom >= expiresAt
    const badIntervalBinding = valid.binding_payload;
    const badIntervalPayload: VertexGrantVersion = {
      ...badIntervalBinding,
      version: "1.0.0",
      revision: "1",
      status: "granted",
      validFrom: "2026-12-02T14:00:00.000Z",
      expiresAt: "2026-12-01T14:00:00.000Z",
      recordedAt: "2026-12-01T14:00:00.000Z",
      recordedByActorId: "owner-1",
    };
    const badIntervalRow = {
      ...valid,
      version_payload: badIntervalPayload,
      record_hash: await hashArtifact(badIntervalPayload),
      valid_from_ns: timestampToEpochNanoseconds(
        badIntervalPayload.validFrom
      ).toString(),
      expires_at_ns: timestampToEpochNanoseconds(
        badIntervalPayload.expiresAt
      ).toString(),
    };

    const badBindingInVersionPayload: VertexGrantVersion = {
      ...valid.version_payload,
      granteeActorId: "other-viewer",
    };
    const mismatchedVersionBinding = {
      ...valid,
      version_payload: badBindingInVersionPayload,
      record_hash: await hashArtifact(badBindingInVersionPayload),
    };

    const badSemverPayload: VertexGrantVersion = {
      ...valid.version_payload,
      version: "bad",
    };
    const badSemverRow = {
      ...valid,
      version_payload: badSemverPayload,
      record_hash: await hashArtifact(badSemverPayload),
      current_version: "bad",
      version_name: "bad",
    };
    const longVersion = `${"9".repeat(60)}.0.0`;
    const longVersionPayload: VertexGrantVersion = {
      ...valid.version_payload,
      version: `${"1".repeat(61)}.0.0`,
    };
    const longVersionRow = {
      ...valid,
      version_payload: longVersionPayload,
      record_hash: await hashArtifact(longVersionPayload),
      current_version: longVersionPayload.version,
      version_name: longVersionPayload.version,
    };
    expect(() => nextViewerGrantVersion(`${"1".repeat(61)}.0.0`)).toThrow(
      /integrity/u
    );
    expect(() => nextViewerGrantVersion(longVersion)).toThrow(/integrity/u);

    const invalidStatusPayload = {
      ...valid.version_payload,
      status: "other" as never,
    };
    const invalidStatusRow = {
      ...valid,
      version_payload: invalidStatusPayload,
      record_hash: await hashArtifact(invalidStatusPayload),
      version_status: "other",
    };

    for (const badRow of [
      oversized,
      nonJson,
      wrongActionBinding,
      nonNullCollection,
      wrongEnvBinding,
      wrongResourceBinding,
      tamperedBindingHash,
      tamperedCollectionKey,
      badActionListType,
      extraActionRow,
      tamperedRecordHash,
      tamperedVersionMismatch,
      tamperedRevisionZero,
      tamperedStatus,
      tamperedStatusPayload,
      tamperedValidFromNs,
      badIntervalRow,
      mismatchedVersionBinding,
      badSemverRow,
      longVersionRow,
      invalidStatusRow,
    ]) {
      await expect(listManagedViewerGrants(fakeDb([badRow]))).rejects.toThrow(
        /integrity/u
      );
    }
    for (const badRow of [
      { ...valid, binding_payload: null },
      { ...valid, binding_payload: [] },
      {
        ...valid,
        binding_payload: {
          ...valid.binding_payload,
          scope: undefined,
        },
      },
    ]) {
      await expect(
        listManagedViewerGrants(fakeDb([badRow]))
      ).rejects.toMatchObject({ code: "integrity" });
    }
    await expect(
      listKnownViewerCandidateScopes(
        fakeDb([{ account_alias: "bad alias!", environment: "paper" }])
      )
    ).rejects.toMatchObject({ code: "integrity" });
  });
});
