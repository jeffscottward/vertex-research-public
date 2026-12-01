import {
  canonicalArtifactJson,
  hashArtifact,
} from "@darkfactory/shared/vertex";
import { sql } from "drizzle-orm";
import type { Database } from "./client.ts";
import { required as requirePresent } from "./required.ts";
import type {
  VertexGrantBinding,
  VertexGrantVersion,
} from "./vertex-authorization-ports.ts";
import { fail, identifier, sequence, time } from "./vertex-persistence-core.ts";

// Verified read-side persistence for owner-managed read-only agent viewer scope grants
// (card vertex-agent-viewer-scope-grant-route). Every row returned from vertex_grant_*
// is hash-verified against binding_hash, record_hash, and vertex_grant_actions before
// leaving the database boundary.

export const MANAGED_VIEWER_GRANT_PREFIX = "av-grant:";
export const MANAGED_VIEWER_GRANT_ENVIRONMENTS = ["paper", "live"] as const;
export const MANAGED_VIEWER_GRANT_RESOURCES = [
  "account-scope",
  "portfolio",
] as const;

export type ManagedViewerGrantEnvironment =
  (typeof MANAGED_VIEWER_GRANT_ENVIRONMENTS)[number];
export type ManagedViewerGrantResource =
  (typeof MANAGED_VIEWER_GRANT_RESOURCES)[number];

export type ManagedViewerCandidateScope = Readonly<{
  accountAlias: string;
  environment: ManagedViewerGrantEnvironment;
}>;

export type ManagedViewerGrantRecord = Readonly<{
  grantId: string;
  granteeActorId: string;
  accountAlias: string;
  environment: ManagedViewerGrantEnvironment;
  resourceId: ManagedViewerGrantResource;
  status: "granted" | "revoked";
  version: string;
  revision: string;
  validFrom: string;
  expiresAt: string;
  recordedAt: string;
  recordedByActorId: string;
  actions: readonly ["read"];
}>;

type Executor = Pick<Database, "execute">;
type Row = Record<string, unknown>;

const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const MAX_VERSION_LENGTH = 64;

export const deterministicViewerGrantId = async (
  input: Readonly<{
    granteeActorId: string;
    accountAlias: string;
    environment: ManagedViewerGrantEnvironment;
    resourceId: ManagedViewerGrantResource;
  }>
): Promise<string> => {
  identifier(input.granteeActorId);
  identifier(input.accountAlias);
  const digest = await hashArtifact([
    "agent-viewer-grant",
    input.granteeActorId,
    input.accountAlias,
    input.environment,
    input.resourceId,
  ]);
  return `${MANAGED_VIEWER_GRANT_PREFIX}${digest.slice(0, 48)}`;
};

export const nextViewerGrantVersion = (
  currentVersion: string | null
): string => {
  if (currentVersion === null) return "1.0.0";
  if (currentVersion.length > MAX_VERSION_LENGTH) return fail("integrity");
  const match = SEMVER_PATTERN.exec(currentVersion);
  if (match === null) return fail("integrity");
  const major = BigInt(requirePresent(match[1], "major"));
  const next = `${(major + 1n).toString()}.0.0`;
  if (next.length > MAX_VERSION_LENGTH) return fail("integrity");
  return next;
};

const isManagedEnvironment = (
  value: unknown
): value is ManagedViewerGrantEnvironment =>
  value === "paper" || value === "live";

const isManagedResource = (
  value: unknown
): value is ManagedViewerGrantResource =>
  value === "account-scope" || value === "portfolio";

const capture = <T>(value: T): T => {
  try {
    if (
      new TextEncoder().encode(canonicalArtifactJson(value)).byteLength > 65_536
    )
      fail("invalid");
    return structuredClone(value);
  } catch {
    return fail("integrity");
  }
};
const asIntegrity = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch {
    return fail("integrity");
  }
};

const normalizeBinding = (input: unknown): VertexGrantBinding => {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    fail("integrity");
  const candidate = input as Partial<VertexGrantBinding>;
  if (
    !Array.isArray(candidate.actions) ||
    candidate.actions.length !== 1 ||
    candidate.actions[0] !== "read"
  )
    fail("integrity");
  if (candidate.collectionId !== null) fail("integrity");
  const scope = candidate.scope;
  if (!(scope && isManagedEnvironment(scope.environment))) fail("integrity");
  if (!isManagedResource(candidate.resourceId)) fail("integrity");
  return {
    grantId: asIntegrity(() => identifier(candidate.grantId)),
    granteeActorId: asIntegrity(() => identifier(candidate.granteeActorId)),
    scope: {
      accountAlias: asIntegrity(() => identifier(scope.accountAlias)),
      environment: scope.environment,
    },
    collectionId: null,
    resourceId: candidate.resourceId,
    actions: ["read"],
  };
};

const parseActionList = (raw: unknown): readonly string[] => {
  if (Array.isArray(raw) && raw.every((item) => typeof item === "string")) {
    return [...raw].sort();
  }
  return fail("integrity");
};

const verifyManagedGrantRow = async (
  row: Row
): Promise<ManagedViewerGrantRecord> => {
  const bound = normalizeBinding(capture(row["binding_payload"]));
  if (
    (await hashArtifact(bound)) !== row["binding_hash"] ||
    bound.scope.accountAlias !== row["account_alias"] ||
    bound.scope.environment !== row["environment"] ||
    row["collection_key"] !== "" ||
    bound.granteeActorId !== row["grantee_actor_id"] ||
    bound.resourceId !== row["resource_id"] ||
    bound.grantId !== row["grant_id"]
  )
    fail("integrity");

  const actionRows = parseActionList(row["action_list"]);
  if (actionRows.length !== 1 || actionRows[0] !== "read") fail("integrity");

  const value = capture(row["version_payload"]) as VertexGrantVersion;
  if (
    (await hashArtifact(value)) !== row["record_hash"] ||
    (await hashArtifact(normalizeBinding(value))) !== row["binding_hash"]
  )
    fail("integrity");
  const revisionSeq = asIntegrity(() => sequence(value.revision));
  if (
    typeof value.version !== "string" ||
    value.version.length > MAX_VERSION_LENGTH ||
    !SEMVER_PATTERN.test(value.version) ||
    value.version !== row["current_version"] ||
    value.version !== row["version_name"] ||
    revisionSeq === 0n ||
    value.revision !== row["current_revision"] ||
    value.revision !== row["version_revision"] ||
    value.status !== row["version_status"] ||
    (value.status !== "granted" && value.status !== "revoked")
  )
    fail("integrity");
  asIntegrity(() => identifier(value.recordedByActorId));
  const validFromNs = asIntegrity(() => time(value.validFrom));
  const expiresAtNs = asIntegrity(() => time(value.expiresAt));
  const recordedAtNs = asIntegrity(() => time(value.recordedAt));
  if (
    validFromNs.toString() !== row["valid_from_ns"] ||
    expiresAtNs.toString() !== row["expires_at_ns"] ||
    recordedAtNs.toString() !== row["recorded_at_ns"] ||
    validFromNs >= expiresAtNs
  )
    fail("integrity");
  return {
    grantId: bound.grantId,
    granteeActorId: bound.granteeActorId,
    accountAlias: bound.scope.accountAlias,
    environment: bound.scope.environment as ManagedViewerGrantEnvironment,
    resourceId: bound.resourceId as ManagedViewerGrantResource,
    status: value.status,
    version: value.version,
    revision: value.revision,
    validFrom: value.validFrom,
    expiresAt: value.expiresAt,
    recordedAt: value.recordedAt,
    recordedByActorId: value.recordedByActorId,
    actions: ["read"],
  };
};

const grantSelectColumns = sql`b.account_alias, b.environment, b.grant_id, b.grantee_actor_id, b.collection_key, b.resource_id, b.binding_hash, b.payload as binding_payload, v.payload as version_payload, v.record_hash, v.status as version_status, v.valid_from_ns, v.expires_at_ns, v.recorded_at_ns, v.version as version_name, v.revision as version_revision, p.current_version, p.revision as current_revision, coalesce((select array_agg(a.action order by a.action) from vertex_grant_actions a where a.account_alias = v.account_alias and a.environment = v.environment and a.grant_id = v.grant_id and a.version = v.version), array[]::text[]) as action_list`;

const grantSelectJoins = sql`vertex_grant_bindings b join vertex_grant_current p on p.account_alias = b.account_alias and p.environment = b.environment and p.grant_id = b.grant_id join vertex_grant_versions v on v.account_alias = p.account_alias and v.environment = p.environment and v.grant_id = p.grant_id and v.version = p.current_version`;

export const listKnownViewerCandidateScopes = async (
  executor: Executor
): Promise<readonly ManagedViewerCandidateScope[]> => {
  const result = await executor.execute(
    sql`select account_alias, environment from (select account_alias, environment from vertex_account_aliases where environment in ('paper', 'live') union select account_alias, environment from vertex_projection_heads where environment in ('paper', 'live')) scopes order by environment, account_alias limit 100`
  );
  const scopes: ManagedViewerCandidateScope[] = [];
  for (const row of result.rows as Row[]) {
    const accountAlias = asIntegrity(() => identifier(row["account_alias"]));
    const environment = row["environment"];
    if (!isManagedEnvironment(environment)) fail("integrity");
    scopes.push({ accountAlias, environment });
  }
  return scopes;
};

export const listManagedViewerGrants = async (
  executor: Executor
): Promise<readonly ManagedViewerGrantRecord[]> => {
  const prefix = `${MANAGED_VIEWER_GRANT_PREFIX}%`;
  const result = await executor.execute(
    sql`select ${grantSelectColumns} from ${grantSelectJoins} where b.grant_id like ${prefix} and b.environment in ('paper', 'live') and b.collection_key = '' and b.resource_id in ('account-scope', 'portfolio') order by b.environment, b.account_alias, b.grantee_actor_id, b.resource_id, b.grant_id limit 512`
  );
  const grants: ManagedViewerGrantRecord[] = [];
  for (const row of result.rows as Row[]) {
    grants.push(await verifyManagedGrantRow(row));
  }
  return grants;
};

export const getVerifiedManagedGrant = async (
  executor: Executor,
  scope: ManagedViewerCandidateScope,
  grantId: string
): Promise<ManagedViewerGrantRecord | null> => {
  const alias = identifier(scope.accountAlias);
  if (!isManagedEnvironment(scope.environment)) fail("invalid");
  const checkedGrantId = identifier(grantId);
  if (!checkedGrantId.startsWith(MANAGED_VIEWER_GRANT_PREFIX)) fail("invalid");
  const result = await executor.execute(
    sql`select ${grantSelectColumns} from ${grantSelectJoins} where b.account_alias = ${alias} and b.environment = ${scope.environment} and b.collection_key = '' and b.grant_id = ${checkedGrantId} limit 1`
  );
  const row = (result.rows as Row[])[0];
  if (row === undefined) return null;
  return await verifyManagedGrantRow(row);
};
