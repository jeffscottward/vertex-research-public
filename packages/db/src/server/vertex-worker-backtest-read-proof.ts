// What: Backtest recipe parsing and read-proof verification for Vertex worker store.
// Used by: packages/db/src/server/vertex-worker-store.ts.
import { vertexQualifiedObjectKey } from "@darkfactory/storage";
import { sql } from "drizzle-orm";
import type { Transaction } from "./client.ts";
import { required } from "./required.ts";
import {
  array,
  collectionKey,
  digestString,
  fail,
  identifier,
  object,
  one,
  type PersistenceContext,
  type Row,
  rows,
  scopeWhere,
  string,
  time,
  type VertexStoreOptions,
} from "./vertex-persistence-core.ts";
import type {
  VertexPrincipal,
  VertexRecord,
  VertexRightsRecord,
  VertexScope,
} from "./vertex-ports.ts";
import { createQueryOperations } from "./vertex-query-store.ts";
import { invalidateTransactionRows } from "./vertex-transaction-read-cache.ts";
import {
  type HistoricalBarModeledOutcome,
  verifyHistoricalBarResult,
} from "./vertex-historical-bar-proof.ts";
import { decode, canonicalBase64 } from "./vertex-worker-base64.ts";
import type { VertexWorkerOptions } from "./vertex-worker-store-types.ts";

// Fixed inert HostBacktestRecipe v2 projection. This neither imports native code
// nor accepts a caller-selected decoder/type. Unsupported/lossy values deny.
const backtestRecipeFields: Readonly<Record<string, readonly string[]>> = {
  Pin: ["identity", "version", "digest"],
  DataPin: [
    "dataset_id",
    "manifest_digest",
    "content_digest",
    "source_digests",
    "calendar_pin",
    "vintage_id",
    "entitlement_evidence_id",
    "data_kinds",
  ],
  PointInTimeEvidence: [
    "evidence_id",
    "dataset_id",
    "source_id",
    "source_digest",
    "observed_at",
    "published_at",
    "available_at",
    "revision_at",
    "decision_at",
    "vintage_id",
  ],
  ModelAssumption: [
    "kind",
    "disposition",
    "model_pin",
    "parameters_bytes",
    "evidence_ids",
  ],
  TimeWindow: ["start_at", "end_at"],
  WalkForwardFold: [
    "fold_id",
    "training",
    "test",
    "fitted_at",
    "training_labels_end_at",
    "purge_ms",
    "embargo_ms",
    "parameter_digest",
    "evidence_ids",
  ],
  TrialRegistry: [
    "trial_ids",
    "selected_trial_id",
    "selection_policy_digest",
    "registered_at",
    "evidence_id",
  ],
  ForwardCriteria: [
    "registered_at",
    "not_before",
    "minimum_samples",
    "minimum_duration_ms",
    "minimum_regimes",
    "maximum_open_blocking_incidents",
    "policy_digest",
    "evidence_ids",
  ],
  Incident: ["incident_id", "code", "severity", "evidence_ids", "resolved"],
  AcceptanceCriterion: [
    "metric_id",
    "operator",
    "threshold",
    "registered_at",
    "evidence_ids",
  ],
  LineageInputs: [
    "strategy_version_id",
    "strategy_frozen_at",
    "code_pin",
    "engine_pin",
    "data_pins",
    "point_in_time",
    "assumptions",
    "folds",
    "trials",
    "forward_criteria",
    "incidents",
    "citations",
    "acceptance_criteria",
    "environment_digest",
  ],
  HistoricalBarLineage: [
    "strategy_version_id",
    "code_pin",
    "engine_pin",
    "model_digest",
    "interpretation_digest",
    "review_pins_bytes",
  ],
  ResourceBudget: [
    "maximum_input_bytes",
    "maximum_events",
    "maximum_candidates",
    "maximum_folds",
    "maximum_trials",
    "maximum_memory_bytes",
    "maximum_cpu_ms",
    "maximum_wall_ms",
    "network_allowed",
    "execution_allowed",
  ],
  EngineDescriptor: [
    "pin",
    "modeled_assumptions",
    "supported_formats",
    "sandbox_policy_digest",
    "simulation_only",
  ],
};

const backtestRecipeNames: Readonly<Record<string, readonly string[]>> = {
  ModelAssumption: [
    "kind",
    "disposition",
    "modelPin",
    "parameters",
    "evidenceIds",
  ],
  TimeWindow: ["startAtInclusive", "endAtExclusive"],
  WalkForwardFold: [
    "foldId",
    "trainingWindow",
    "testWindow",
    "fittedAt",
    "trainingLabelsEndAt",
    "purgeMs",
    "embargoMs",
    "parameterDigest",
    "evidenceIds",
  ],
  TrialRegistry: [
    "trialIds",
    "selectedTrialId",
    "selectionPolicyDigest",
    "registeredAt",
    "evidenceId",
  ],
  AcceptanceCriterion: [
    "metricId",
    "operator",
    "threshold",
    "registeredAt",
    "evidenceIds",
  ],
  LineageInputs: [
    "strategyVersionId",
    "strategyFrozenAt",
    "codePin",
    "enginePin",
    "dataPins",
    "pointInTime",
    "assumptions",
    "folds",
    "trials",
    "forwardCriteria",
    "incidents",
    "citations",
    "acceptanceCriteria",
    "environmentDigest",
  ],
  HistoricalBarLineage: [
    "strategyVersionId",
    "codePin",
    "enginePin",
    "modelDigest",
    "interpretationDigest",
    "reviewPins",
  ],
};

const backtestTimestamp = (raw: unknown): string => {
  const text = string(raw).replace(/\+00:00$/, "Z");
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z$/.exec(
    text
  );
  if (!match) return fail("integrity");
  time(text);
  const fraction = (match[2] ?? "").padEnd(6, "0");
  return `${match[1]}${fraction === "000000" ? "" : `.${fraction}`}Z`;
};

const backtestRecipeValue = (
  raw: unknown,
  depth = 0,
  budget = { nodes: 0 }
): unknown => {
  budget.nodes += 1;
  if (depth > 32 || budget.nodes > 20_000) fail("invalid");
  if (raw === null || typeof raw === "string" || typeof raw === "boolean")
    return raw;
  const value = object(raw);
  const keys = Object.keys(value).sort().join(",");
  const child = (item: unknown): unknown =>
    backtestRecipeValue(item, depth + 1, budget);
  if (keys === "tuple") return array(value["tuple"], 1024).map(child);
  if (keys === "datetime") return backtestTimestamp(value["datetime"]);
  if (keys === "integer") {
    const text = string(value["integer"]);
    if (
      !(
        /^(0|-?[1-9][0-9]{0,15})$/.test(text) &&
        Number.isSafeInteger(Number(text))
      )
    )
      fail("integrity");
    return Number(text);
  }
  if (keys !== "fields,record") return fail("integrity");
  const name = string(value["record"]);
  if (!Object.hasOwn(backtestRecipeFields, name)) return fail("integrity");
  const expected = backtestRecipeFields[name];
  const fields = object(value["fields"]);
  if (
    !expected ||
    Object.keys(fields).sort().join(",") !== [...expected].sort().join(",")
  )
    return fail("integrity");
  const names = backtestRecipeNames[name] ?? expected;
  const result: Record<string, unknown> = {};
  for (const [index, field] of expected.entries()) {
    if (
      (name === "ModelAssumption" && field === "parameters_bytes") ||
      (name === "HistoricalBarLineage" && field === "review_pins_bytes")
    ) {
      const envelope = object(fields[field]);
      if (Object.keys(envelope).join(",") !== "bytes") fail("integrity");
      try {
        const parsed = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            decode(envelope["bytes"])
          )
        );
        result[required(names[index], "names[index]")] =
          name === "HistoricalBarLineage" ? array(parsed, 32) : object(parsed);
      } catch {
        return fail("integrity");
      }
    } else {
      result[required(names[index], "names[index]")] = child(fields[field]);
    }
  }
  if (name === "HistoricalBarLineage") {
    Object.assign(result, {
      format: "vertex-historical-bar-lineage-inputs-v1",
      researchClass:
        "limited-retrospective-adjusted-bar-simulation-nonpromotion",
      promotionEligible: false,
    });
  }
  return result;
};

type VertexBacktestResultOptions = VertexStoreOptions &
  Pick<VertexWorkerOptions, "validateWorker" | "objectCapabilities">;

type BacktestSourceCheck = (now: string) => Promise<unknown>;

// Inert read capabilities only. Never constructs credentials or captures a
// worker invocation, expiry, admission, mutation or lifecycle owner.
export const createBacktestReadProof = (
  ctx: PersistenceContext,
  options: Pick<
    VertexBacktestResultOptions,
    "validateWorker" | "objectCapabilities"
  >
) => {
  const parse = async (name: string, value: unknown): Promise<VertexRecord> => {
    try {
      return object(await options.validateWorker(name, ctx.capture(value)));
    } catch {
      return fail("invalid");
    }
  };
  // Reuses all existing guards but pins their callbacks to the SAME scope lock,
  // transaction and current clock as worker lease/grant validation. No nested tx.
  const boundContext = (
    tx: Transaction,
    at: string,
    scope: VertexScope
  ): PersistenceContext => ({
    ...ctx,
    run: async (
      principal,
      requestedScope,
      collection,
      resource,
      action,
      operation
    ) => {
      if (
        requestedScope.accountAlias !== scope.accountAlias ||
        requestedScope.environment !== scope.environment
      )
        fail("denied");
      await ctx.authorize(principal, scope, collection, resource, action, at);
      return operation(tx, at);
    },
  });
  const currentRights = async (
    tx: Transaction,
    principal: VertexPrincipal,
    scope: VertexScope,
    collection: string | null,
    policyId: string,
    use: "store" | "read" | "derive" | "export",
    at: string,
    version?: string
  ): Promise<VertexRightsRecord> => {
    await ctx.authorize(
      principal,
      scope,
      collection,
      identifier(policyId),
      use === "read" ? "read" : "publish",
      at
    );
    // Worker rights checks follow object I/O: always read the current head.
    invalidateTransactionRows(tx, "vertex_rights_versions");
    const current = await ctx.latestRights(tx, scope, collection, policyId);
    if (!current) return fail("denied");
    const rights = object(current["payload"]) as unknown as VertexRightsRecord;
    if (
      (await ctx.hash(rights)) !== current["record_hash"] ||
      (version !== undefined && rights.version !== version)
    )
      fail("stale");
    await ctx.rights(tx, scope, collection, rights, use, at);
    return rights;
  };
  const objectRead = async (
    scope: VertexScope,
    objectKey: string,
    expectedHash: string
  ): Promise<Uint8Array> => {
    const capabilities = options.objectCapabilities(scope);
    if (!capabilities.getBounded) return fail("unavailable");
    const response = await capabilities.getBounded(objectKey, 1_048_576);
    if (response.status !== "ok") return fail("unavailable");
    const bytes = response.value.body;
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength > 1_048_576 ||
      response.value.metadata.key !== objectKey ||
      response.value.metadata.size !== bytes.byteLength ||
      (await ctx.digest(bytes)) !== expectedHash
    )
      fail("integrity");
    return bytes;
  };
  const experimentPublication = async (
    tx: Transaction,
    principal: VertexPrincipal,
    scope: VertexScope,
    row: Row,
    at: string,
    uses: readonly ("read" | "store" | "derive" | "export")[] = ["read"]
  ): Promise<VertexRecord> => {
    const descriptor = object(row["payload"]);
    const collection = identifier(row["collection_id"]);
    const experimentId = identifier(row["experiment_id"]);
    const artifactId = `experiment-${await ctx.hash({ collectionId: collection, experimentId })}`;
    const digest = digestString(row["content_sha256"]);
    const objectKey = vertexQualifiedObjectKey(
      scope,
      collection,
      "manifest",
      digest
    );
    if (
      (await ctx.hash(descriptor)) !== row["record_hash"] ||
      descriptor["profile"] !== "vertex-private-experiment-publication-v1" ||
      descriptor["accountAlias"] !== scope.accountAlias ||
      descriptor["environment"] !== scope.environment ||
      descriptor["collectionId"] !== collection ||
      descriptor["experimentId"] !== experimentId ||
      row["artifact_id"] !== artifactId ||
      descriptor["artifactId"] !== artifactId ||
      descriptor["contentSha256"] !== digest ||
      row["object_key"] !== objectKey ||
      descriptor["objectKey"] !== objectKey ||
      descriptor["byteLength"] !== row["byte_length"]
    )
      fail("integrity");
    await ctx.authorize(principal, scope, collection, artifactId, "read", at);
    for (const use of uses) {
      await currentRights(
        tx,
        principal,
        scope,
        collection,
        identifier(descriptor["rightsPolicyId"]),
        use,
        at,
        identifier(descriptor["rightsVersion"])
      );
    }
    // A stored provenance receipt never substitutes for current dependency rights.
    for (const pin of array(descriptor["dependencyPins"], 64).map(object)) {
      await ctx.authorize(
        principal,
        scope,
        collection,
        identifier(pin["artifactId"]),
        "read",
        at
      );
      for (const use of uses) {
        await currentRights(
          tx,
          principal,
          scope,
          collection,
          identifier(pin["rightsPolicyId"]),
          use,
          at,
          identifier(pin["rightsVersion"])
        );
      }
    }
    // Inspect the original handoff even for an omitted descriptor field: a
    // declared mapping is a required dependency, not optional review metadata.
    const bytes = await objectRead(scope, objectKey, digest);
    let original: unknown;
    try {
      original = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      );
    } catch {
      return fail("integrity");
    }
    const handoff = await parse("WorkerExperimentHandoff", original);
    const canonical = ctx.encode(handoff);
    if (
      handoff["experimentId"] !== experimentId ||
      (await ctx.hash(handoff)) !== digest ||
      bytes.byteLength !== canonical.byteLength ||
      !bytes.every((byte, index) => byte === canonical[index])
    )
      fail("integrity");
    if (
      descriptor["sourceReviewPins"] === undefined &&
      array(object(handoff["hypothesis"])["citations"], 64)
        .map(object)
        .some((citation) =>
          string(citation["locator"]).includes(":mapping-sha256:")
        )
    )
      fail("integrity");
    if (descriptor["sourceReviewPins"] !== undefined) {
      await experimentSources(
        tx,
        principal,
        scope,
        collection,
        identifier(descriptor["producerPrincipalId"]),
        handoff,
        array(descriptor["dependencyPins"], 64).map(object),
        experimentSourcePins(descriptor["sourceReviewPins"]),
        at
      );
    }
    return descriptor;
  };
  const experimentDependency = async (
    tx: Transaction,
    principal: VertexPrincipal,
    scope: VertexScope,
    collection: string,
    strategyId: string,
    pin: VertexRecord,
    at: string
  ): Promise<VertexRecord> => {
    const artifactId = identifier(pin["artifactId"]);
    const metadata = await ctx.artifact(
      tx,
      principal,
      scope,
      collection,
      artifactId,
      "read",
      at
    );
    const pinContract =
      metadata?.contractName === "StrategySpec" ||
      metadata?.contractName === "DatasetManifest" ||
      metadata?.contractName === "ResearchEvidence"
        ? metadata.contractName
        : null;
    if (
      !metadata ||
      metadata.artifactSha256 !== pin["artifactSha256"] ||
      metadata.rights.policyId !== pin["rightsPolicyId"] ||
      pinContract === null
    )
      return fail("denied");
    const source = await one(
      tx,
      "vertex_records",
      scope,
      sql`artifact_id = ${artifactId} and collection_key = ${collection} and contract_name = ${metadata.contractName}`
    );
    if (
      !source ||
      source["record_hash"] !== pin["artifactSha256"] ||
      source["artifact_sha256"] !== pin["artifactSha256"] ||
      (await ctx.hash(source["payload"])) !== pin["artifactSha256"]
    )
      return fail("integrity");
    const record = await ctx.validate(pinContract, source["payload"]);
    if ((await ctx.hash(record)) !== pin["artifactSha256"]) fail("integrity");
    if (metadata.contractName === "ResearchEvidence") {
      if (record["collectionId"] !== collection) fail("integrity");
      const membership = await one(
        tx,
        "vertex_claim_evidence",
        scope,
        sql`artifact_id = ${artifactId} and collection_id = ${collection} and snapshot_id = ${record["snapshotId"]} and evidence_id = ${record["evidenceId"]}`
      );
      const generation = await one(
        tx,
        "vertex_collection_generations",
        scope,
        sql`collection_id = ${collection} and snapshot_id = ${record["snapshotId"]}`
      );
      if (!(membership && generation)) fail("denied");
    }
    // Generic current review semantics: latest first (including rejection), exact
    // hash/scope/strategy and the atomic reviewed-artifact link, not evidence-only.
    const latest = await one(
      tx,
      "vertex_reviews",
      scope,
      sql`collection_key = ${collection} and artifact_id = ${artifactId} and purpose = 'research'`,
      sql`order by reviewed_at_ns desc, review_id desc`
    );
    if (
      !latest ||
      (await ctx.hash(latest["payload"])) !== latest["record_hash"]
    )
      return fail("stale");
    const review = await ctx.validate("AcceptedReview", latest["payload"]);
    if (
      review["accountAlias"] !== scope.accountAlias ||
      review["environment"] !== scope.environment ||
      review["collectionId"] !== collection ||
      review["artifactId"] !== artifactId ||
      review["artifactSha256"] !== pin["artifactSha256"] ||
      review["reviewId"] !== pin["reviewId"] ||
      review["reviewVersion"] !== pin["reviewVersion"] ||
      review["strategyVersion"] !== strategyId ||
      review["purpose"] !== "research" ||
      review["decision"] !== "accepted" ||
      time(review["reviewedAt"]) > time(at) ||
      time(review["expiresAt"]) <= time(at)
    )
      fail("stale");
    const linked = await one(
      tx,
      "vertex_reviewed_artifact_links",
      scope,
      sql`review_id = ${review["reviewId"]} and collection_key = ${collection} and artifact_id = ${artifactId} and artifact_sha256 = ${pin["artifactSha256"]}`
    );
    if (!linked) fail("denied");
    await ctx.authorize(
      principal,
      scope,
      collection,
      identifier(review["reviewId"]),
      "read",
      at
    );
    await ctx.authorize(
      { actorId: identifier(review["actorId"]) },
      scope,
      collection,
      artifactId,
      "review",
      at
    );
    for (const use of ["read", "store", "derive", "export"] as const) {
      await currentRights(
        tx,
        principal,
        scope,
        collection,
        identifier(pin["rightsPolicyId"]),
        use,
        at,
        identifier(pin["rightsVersion"])
      );
    }
    return {
      contractName: metadata.contractName,
      record,
      objectKey: metadata.objectKey,
    };
  };
  // Sidecars never expand the exact strategy/dataset/citation dependency cover.
  // Only an original handoff citation's claim-map digest can require one.
  const experimentSourcePins = (raw: unknown): VertexRecord[] => {
    const pins = array(raw, 64).map(object);
    const keys = [
      "collectionId",
      "evidenceId",
      "artifactId",
      "artifactSha256",
      "reviewId",
      "reviewVersion",
      "rightsPolicyId",
      "rightsVersion",
    ]
      .sort()
      .join(",");
    if (
      pins.length === 0 ||
      new Set(pins.map((pin) => pin["evidenceId"])).size !== pins.length ||
      new Set(pins.map((pin) => pin["artifactId"])).size !== pins.length
    )
      fail("integrity");
    for (const pin of pins) {
      if (Object.keys(pin).sort().join(",") !== keys) fail("integrity");
      for (const key of [
        "collectionId",
        "evidenceId",
        "artifactId",
        "reviewId",
        "reviewVersion",
        "rightsPolicyId",
        "rightsVersion",
      ]) {
        identifier(pin[key]);
      }
      digestString(pin["artifactSha256"]);
    }
    return pins.sort((left, right) =>
      string(left["artifactId"]) < string(right["artifactId"]) ? -1 : 1
    );
  };
  const experimentSources = async (
    tx: Transaction,
    principal: VertexPrincipal,
    scope: VertexScope,
    collection: string,
    producerId: string,
    handoff: VertexRecord,
    dependencyPins: readonly VertexRecord[],
    pins: readonly VertexRecord[],
    at: string
  ): Promise<void> => {
    const hypothesis = object(handoff["hypothesis"]);
    const citations = array(hypothesis["citations"], 64).map(object);
    const requiredCitations = new Map<string, VertexRecord[]>();
    const rechecks: ((now: string) => Promise<unknown>)[] = [];
    for (const citation of citations) {
      const locator = string(citation["locator"]);
      if (!locator.includes(":mapping-sha256:")) continue;
      const match =
        /^page:([1-9]\d*):normalized-char:(0|[1-9]\d*):length:([1-9]\d*):claim:(.+):mapping-sha256:([0-9a-f]{64})$/.exec(
          locator
        );
      if (!match) fail("integrity");
      const digest = required(required(match, "match")[5], "match![5]");
      requiredCitations.set(digest, [
        ...(requiredCitations.get(digest) ?? []),
        citation,
      ]);
    }
    if (requiredCitations.size !== pins.length) fail("integrity");
    const checked = new Set<string>();
    for (const pin of pins) {
      if (
        pin["collectionId"] !== collection ||
        dependencyPins.some(
          (dependency) => dependency["artifactId"] === pin["artifactId"]
        )
      )
        fail("denied");
      const checkSource = async (now: string) => {
        if (time(now) < time(at)) fail("stale");
        // Transaction-bound latest review, including superseding rejection.
        const latest = await createQueryOperations(
          boundContext(tx, now, scope)
        ).getAcceptedEvidence(
          principal,
          scope,
          collection,
          identifier(pin["evidenceId"])
        );
        if (
          !latest ||
          latest.artifact.artifactId !== pin["artifactId"] ||
          latest.artifact.artifactSha256 !== pin["artifactSha256"] ||
          latest.review["reviewId"] !== pin["reviewId"] ||
          latest.review["reviewVersion"] !== pin["reviewVersion"] ||
          latest.review["accountAlias"] !== scope.accountAlias ||
          latest.review["environment"] !== scope.environment ||
          latest.review["collectionId"] !== collection ||
          latest.review["purpose"] !== "research" ||
          latest.review["decision"] !== "accepted" ||
          time(latest.review["reviewedAt"]) > time(now) ||
          time(latest.review["expiresAt"]) <= time(now)
        )
          return fail("stale");
        if (
          latest.artifact.rights.policyId !== pin["rightsPolicyId"] ||
          latest.evidence["rightsPolicyId"] !== pin["rightsPolicyId"]
        )
          fail("denied");
        await ctx.authorize(
          principal,
          scope,
          collection,
          identifier(pin["artifactId"]),
          "read",
          now
        );
        await ctx.authorize(
          { actorId: identifier(latest.review["actorId"]) },
          scope,
          collection,
          identifier(pin["artifactId"]),
          "review",
          now
        );
        for (const use of ["read", "derive", "export"] as const) {
          await currentRights(
            tx,
            principal,
            scope,
            collection,
            identifier(pin["rightsPolicyId"]),
            use,
            now,
            identifier(pin["rightsVersion"])
          );
        }
        return latest;
      };
      const current = await checkSource(at);
      rechecks.push(async (now) => {
        await checkSource(now);
      });
      const evidence = current.evidence;
      const sourceIdentity = object(evidence["sourceIdentity"]);
      const digest = digestString(evidence["contentHash"]);
      if (
        !requiredCitations.has(digest) ||
        checked.has(digest) ||
        evidence["evidenceId"] !== pin["evidenceId"] ||
        evidence["collectionId"] !== collection ||
        evidence["sourceType"] !== "derived-analysis" ||
        evidence["untrustedContent"] !== true ||
        sourceIdentity["contentHash"] !== digest ||
        sourceIdentity["snapshotId"] !== evidence["snapshotId"] ||
        current.artifact.sourceContentSha256 !== digest ||
        current.artifact.rights.policyId !== pin["rightsPolicyId"] ||
        evidence["rightsPolicyId"] !== pin["rightsPolicyId"]
      )
        fail("integrity");
      checked.add(digest);
      const evidenceBytes = await objectRead(
        scope,
        current.artifact.objectKey,
        digestString(pin["artifactSha256"])
      );
      const evidenceCanonical = ctx.encode(evidence);
      if (
        (await ctx.hash(evidence)) !== pin["artifactSha256"] ||
        evidenceBytes.byteLength !== evidenceCanonical.byteLength ||
        !evidenceBytes.every((byte, index) => byte === evidenceCanonical[index])
      )
        fail("integrity");
      const bytes = await objectRead(
        scope,
        vertexQualifiedObjectKey(scope, collection, "content", digest),
        digest
      );
      let mapping: VertexRecord;
      try {
        mapping = object(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
        );
      } catch {
        return fail("integrity");
      }
      const canonical = ctx.encode(mapping);
      if (
        (await ctx.hash(mapping)) !== digest ||
        bytes.byteLength !== canonical.byteLength ||
        !bytes.every((byte, index) => byte === canonical[index]) ||
        Object.keys(mapping).sort().join(",") !==
          [
            "format",
            "mappingId",
            "revision",
            "scope",
            "hypothesis",
            "claims",
            "executionAuthority",
          ]
            .sort()
            .join(",") ||
        mapping["format"] !== "vertex-reviewed-paper-claim-map-v1" ||
        mapping["executionAuthority"] !== "none" ||
        typeof mapping["revision"] !== "number" ||
        !Number.isSafeInteger(mapping["revision"]) ||
        mapping["revision"] < 1
      )
        fail("integrity");
      identifier(mapping["mappingId"]);
      const expectedScope = {
        actorId: producerId,
        ...scope,
        collectionId: collection,
        snapshotId: identifier(evidence["snapshotId"]),
      };
      if (
        (await ctx.hash(mapping["scope"])) !== (await ctx.hash(expectedScope))
      )
        fail("integrity");
      const { citations: omittedCitations, ...expectedHypothesis } = hypothesis;
      if (
        (await ctx.hash(mapping["hypothesis"])) !==
        (await ctx.hash(expectedHypothesis))
      )
        fail("integrity");
      const claims = array(mapping["claims"], 64).map(object);
      if (
        claims.length === 0 ||
        new Set(claims.map((claim) => claim["claimId"])).size !== claims.length
      )
        fail("integrity");
      const projected: VertexRecord[] = [];
      for (const claim of claims) {
        if (
          Object.keys(claim).sort().join(",") !==
          [
            "claimId",
            "sourceId",
            "ssrnId",
            "versionId",
            "rawPaperHash",
            "mediaType",
            "metadataHash",
            "pageNumber",
            "pageTextHash",
            "sourceLocator",
            "normalizedStart",
            "quote",
            "statement",
            "claimKind",
            "evidenceId",
            "evidenceHash",
            "reviewId",
            "reviewRevision",
            "sourceSnapshotId",
            "urlOrDoi",
            "author",
            "rightsReceiptId",
          ]
            .sort()
            .join(",")
        )
          fail("integrity");
        for (const key of [
          "claimId",
          "sourceId",
          "versionId",
          "evidenceId",
          "reviewId",
          "sourceSnapshotId",
          "rightsReceiptId",
        ]) {
          identifier(claim[key]);
        }
        for (const key of [
          "rawPaperHash",
          "metadataHash",
          "pageTextHash",
          "evidenceHash",
        ]) {
          digestString(claim[key]);
        }
        if (
          !/^[1-9]\d{0,11}$/.test(string(claim["ssrnId"])) ||
          claim["sourceId"] !==
            `ssrn:${claim["ssrnId"]}:${claim["versionId"]}` ||
          !["text/plain", "application/pdf"].includes(
            string(claim["mediaType"])
          ) ||
          claim["claimKind"] !== "source-asserted" ||
          typeof claim["pageNumber"] !== "number" ||
          !Number.isSafeInteger(claim["pageNumber"]) ||
          claim["pageNumber"] < 1 ||
          claim["pageNumber"] > 64 ||
          typeof claim["normalizedStart"] !== "number" ||
          !Number.isSafeInteger(claim["normalizedStart"]) ||
          claim["normalizedStart"] < 0 ||
          claim["normalizedStart"] > 1800 ||
          typeof claim["reviewRevision"] !== "number" ||
          !Number.isSafeInteger(claim["reviewRevision"]) ||
          claim["reviewRevision"] < 1
        )
          fail("integrity");
        for (const key of ["quote", "statement", "urlOrDoi", "author"]) {
          if (
            string(claim[key]).trim().length === 0 ||
            string(claim[key]).length > 65_536
          )
            fail("integrity");
        }
        const quote = [...string(claim["quote"])];
        if (
          quote.length > 1800 ||
          claim["sourceLocator"] !==
            `page:${claim["pageNumber"]}:normalized-char:0`
        )
          fail("integrity");
        const matches = dependencyPins.filter(
          (candidate) => candidate["artifactSha256"] === claim["evidenceHash"]
        );
        if (matches.length !== 1) fail("integrity");
        const dependencyPin = required(matches[0], "matches[0]");
        const dependency = await experimentDependency(
          tx,
          principal,
          scope,
          collection,
          identifier(object(handoff["strategy"])["id"]),
          dependencyPin,
          at
        );
        rechecks.push(async (now) => {
          await experimentDependency(
            tx,
            principal,
            scope,
            collection,
            identifier(object(handoff["strategy"])["id"]),
            dependencyPin,
            now
          );
        });
        const record = object(dependency["record"]);
        const identity = object(record["sourceIdentity"]);
        const version = string(dependencyPin["reviewVersion"]).split(".");
        if (version.length !== 3 || version.some((part) => !/^\d+$/.test(part)))
          fail("integrity");
        const revision = BigInt(
          `1${version.map((part) => `${String(part.length).padStart(2, "0")}${part}`).join("")}`
        );
        const page = [...string(record["claim"])];
        if (
          dependency["contractName"] !== "ResearchEvidence" ||
          record["evidenceId"] !== claim["evidenceId"] ||
          record["collectionId"] !== collection ||
          record["snapshotId"] !== evidence["snapshotId"] ||
          record["sourceType"] !== "paper" ||
          identity["provider"] !== "ssrn" ||
          identity["sourceId"] !== claim["sourceId"] ||
          identity["snapshotId"] !== claim["sourceSnapshotId"] ||
          claim["sourceSnapshotId"] !== evidence["snapshotId"] ||
          record["contentHash"] !== claim["rawPaperHash"] ||
          identity["contentHash"] !== claim["rawPaperHash"] ||
          record["sourceLocator"] !== claim["sourceLocator"] ||
          record["sourceUri"] !==
            `https://ssrn.com/abstract=${claim["ssrnId"]}` ||
          record["attribution"] !== claim["author"] ||
          page.length > 1800 ||
          page
            .slice(
              claim["normalizedStart"],
              claim["normalizedStart"] + quote.length
            )
            .join("") !== claim["quote"] ||
          dependencyPin["reviewId"] !== claim["reviewId"] ||
          revision !== BigInt(claim["reviewRevision"])
        )
          fail("integrity");
        const recordBytes = await objectRead(
          scope,
          string(dependency["objectKey"]),
          digestString(claim["evidenceHash"])
        );
        const recordCanonical = ctx.encode(record);
        if (
          recordBytes.byteLength !== recordCanonical.byteLength ||
          !recordBytes.every((byte, index) => byte === recordCanonical[index])
        )
          fail("integrity");
        projected.push({
          sourceId: claim["sourceId"],
          artifactHash: claim["evidenceHash"],
          locator: `page:${claim["pageNumber"]}:normalized-char:${claim["normalizedStart"]}:length:${quote.length}:claim:${claim["claimId"]}:mapping-sha256:${digest}`,
          urlOrDoi: claim["urlOrDoi"],
          author: claim["author"],
          sourceVersion: claim["versionId"],
          rightsReceiptId: claim["rightsReceiptId"],
          claimKind: claim["claimKind"],
        });
      }
      if (
        (await ctx.hash(projected)) !==
        (await ctx.hash(
          required(requiredCitations.get(digest), "required.get(digest)")
        ))
      )
        fail("integrity");
    }
    // Object reads above can outlive a review/right. Recheck authority after IO,
    // as well as when this helper is run by the outer transaction-final checks.
    for (const check of rechecks) {
      const now = ctx.now();
      if (time(now) < time(at)) fail("stale");
      await check(now);
    }
  };
  const staged = async (
    tx: Transaction,
    principal: VertexPrincipal,
    scope: VertexScope,
    artifactId: string,
    collection: string | null,
    at: string,
    jobId?: string
  ): Promise<Row> => {
    const row = await one(
      tx,
      "vertex_worker_stages",
      scope,
      sql`artifact_id = ${artifactId} and collection_key = ${collectionKey(collection)}`
    );
    if (!row || (jobId !== undefined && row["job_id"] !== jobId))
      return fail("denied");
    const value = object(row["payload"]);
    if ((await ctx.hash(value)) !== row["request_hash"]) fail("integrity");
    await currentRights(
      tx,
      principal,
      scope,
      collection,
      string(value["rightsPolicyId"]),
      "read",
      at,
      string(value["rightsVersion"])
    );
    return row;
  };
  // Restricted historical graph reconstruction shared by commit and read. This
  // never resolves a caller-provided raw hash outside its immutable manifest.
  const historicalDataset = async (
    tx: Transaction,
    principal: VertexPrincipal,
    scope: VertexScope,
    collection: string | null,
    producerId: string,
    record: VertexRecord,
    at: string
  ) => {
    const semantics = object(record["historicalSemantics"]);
    if (
      record["provider"] !== "ibkr" ||
      record["calendar"] !== null ||
      semantics["profile"] !== "vertex-ibkr-historical-bars-v1" ||
      semantics["researchAdmission"] !== "unqualified" ||
      semantics["pointInTime"] !== false
    )
      return fail("denied");
    const sources = array(record["sources"], 1).map(object);
    if (sources.length !== 1) return fail("integrity");
    const source = required(sources[0], "sources[0]");
    const load = async (
      artifactId: string,
      digest: string,
      isCanonical: boolean,
      mediaType: string
    ) => {
      const stage = await staged(
        tx,
        principal,
        scope,
        artifactId,
        collection,
        at,
        producerId
      );
      const descriptor = object(stage["payload"]);
      const key = vertexQualifiedObjectKey(
        scope,
        collection,
        isCanonical ? "manifest" : "content",
        digest
      );
      if (
        stage["content_sha256"] !== digest ||
        stage["canonical_sha256"] !== (isCanonical ? digest : null) ||
        stage["object_key"] !== key ||
        descriptor["accountAlias"] !== scope.accountAlias ||
        descriptor["environment"] !== scope.environment ||
        descriptor["collectionId"] !== collection ||
        descriptor["jobId"] !== producerId ||
        descriptor["artifactId"] !== artifactId ||
        descriptor["contentSha256"] !== digest ||
        descriptor["canonicalSha256"] !== stage["canonical_sha256"] ||
        descriptor["contentType"] !== mediaType ||
        descriptor["rightsPolicyId"] !== record["entitlementPolicyId"] ||
        array(descriptor["lineageArtifactIds"], 64).length !== 0
      )
        return fail("integrity");
      await ctx.authorize(principal, scope, collection, artifactId, "read", at);
      await currentRights(
        tx,
        principal,
        scope,
        collection,
        identifier(descriptor["rightsPolicyId"]),
        "derive",
        at,
        identifier(descriptor["rightsVersion"])
      );
      const bytes = await objectRead(scope, key, digest);
      if (bytes.byteLength !== stage["byte_length"]) return fail("integrity");
      let value: VertexRecord;
      try {
        value = object(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
        );
      } catch {
        return fail("integrity");
      }
      return {
        stage,
        descriptor,
        bytes,
        value,
        ref: { artifactId, artifactSha256: digest },
      };
    };
    const content = await load(
      identifier(record["storageRef"]),
      digestString(record["contentHash"]),
      false,
      "application/json"
    );
    if (
      Object.keys(content.value).sort().join(",") !==
      "acquisition,availabilitySemantics,capture,effectiveRequestPointer,instrumentId,limitations,numericSemantics,orderingSemantics,profile,providerWindowPointer,qualifiedContractPointer,records,request,rowBindings,semantics,snapshotIdentitySemantics,source"
    )
      fail("integrity");
    const canonical = ctx.encode(content.value);
    if (
      (await ctx.hash(content.value)) !== record["contentHash"] ||
      canonical.byteLength !== content.bytes.byteLength ||
      !content.bytes.every((byte, index) => byte === canonical[index])
    )
      fail("integrity");
    const capture = await load(
      `blob-${digestString(source["contentHash"])}`,
      digestString(source["contentHash"]),
      false,
      "application/vnd.vertex.ibkr-history-capture.v1+json"
    );
    const requestRef = object(content.value["request"]);
    if (
      Object.keys(requestRef).sort().join(",") !==
      "artifactId,bytesBase64,sha256"
    )
      fail("integrity");
    const request = await load(
      `ibkr-history-intent-${await ctx.hash({ jobId: producerId, requestSha256: digestString(requestRef["sha256"]) })}`,
      digestString(requestRef["sha256"]),
      true,
      "application/json"
    );
    const requestBytes = ctx.encode(request.value);
    if (
      requestRef["artifactId"] !== request.ref.artifactId ||
      requestRef["bytesBase64"] !== canonicalBase64(request.bytes) ||
      (await ctx.hash(request.value)) !== request.ref.artifactSha256 ||
      requestBytes.byteLength !== request.bytes.byteLength ||
      !request.bytes.every((byte, index) => byte === requestBytes[index])
    )
      fail("integrity");
    const raw = capture.value;
    if (
      Object.keys(raw).sort().join(",") !==
      "acquisition,admissible,attempts,cancel_status,capture_complete,data_valid,effective_request,events,limitations,market_coverage,owner,owner_slot_quarantined,point_in_time_adjustments,provider_window,qualified_contract,records,request,request_sha256,schema_version,sdk,source_response_complete,status"
    )
      fail("integrity");
    const kind = object(request.value["kind"]);
    const limits = object(request.value["limits"]);
    if (
      request.value["schema_version"] !== "1.0.0" ||
      kind["type"] !== "bars" ||
      !["TRADES", "ADJUSTED_LAST"].includes(string(kind["what_to_show"])) ||
      !["1 min", "1 day"].includes(string(kind["bar_size"])) ||
      raw["schema_version"] !== "1.0.0" ||
      raw["request_sha256"] !== request.ref.artifactSha256 ||
      (await ctx.hash(raw["request"])) !== request.ref.artifactSha256 ||
      raw["source_response_complete"] !== true ||
      raw["capture_complete"] !== true ||
      raw["data_valid"] !== true ||
      raw["admissible"] !== false ||
      raw["market_coverage"] !== "unqualified" ||
      raw["point_in_time_adjustments"] !== false ||
      raw["owner_slot_quarantined"] !== false ||
      raw["status"] !== "source-response-complete"
    )
      fail("integrity");
    if (
      typeof limits["max_bytes"] !== "number" ||
      capture.bytes.byteLength > limits["max_bytes"] ||
      limits["max_bytes"] > 1_048_576 ||
      typeof limits["max_rows"] !== "number" ||
      limits["max_rows"] < 1 ||
      limits["max_rows"] > 5000
    )
      fail("integrity");
    const sdk = object(raw["sdk"]);
    if (
      sdk["version"] !== "ibapi=3.3.0" ||
      sdk["extension"] !== "vertex-history-strict-v1" ||
      sdk["upstream_archive_sha256"] !==
        "fc5651f11bacdf138a1a910dc075c21e425912ff767e7f3e237b9fe14d9f3f76"
    )
      fail("integrity");
    const qualified = object(raw["qualified_contract"]);
    if (
      Object.keys(qualified).sort().join(",") !==
      "decoded_contract,qualification_capture,semantics"
    )
      fail("integrity");
    const contractSemantics = object(qualified["semantics"]);
    if (
      Object.keys(contractSemantics).sort().join(",") !==
      "calendar_ref,details_sha256,price_magnifier,price_precision,size_unit,timezone,volume_unit"
    )
      fail("integrity");
    const qualification = object(qualified["qualification_capture"]);
    if (
      Object.keys(qualification).sort().join(",") !==
        "encoding,observed_unix_ns,original_bytes_base64,raw_wire,sha256" ||
      qualification["encoding"] !== "ibapi-serde-json" ||
      qualification["raw_wire"] !== false ||
      typeof qualification["original_bytes_base64"] !== "string" ||
      qualification["original_bytes_base64"].length === 0 ||
      qualification["original_bytes_base64"].length > 87_384
    )
      fail("integrity");
    const qualificationDigest = digestString(qualification["sha256"]);
    const qualificationBytes = decode(qualification["original_bytes_base64"]);
    // Original SDK-serde bytes may contain floats; never canonicalize them.
    // Their actual contract equality is enforced by the qualified native owner.
    if (
      qualificationBytes.byteLength === 0 ||
      qualificationBytes.byteLength > 65_536 ||
      (await ctx.digest(qualificationBytes)) !== qualificationDigest ||
      contractSemantics["details_sha256"] !== qualificationDigest
    )
      fail("integrity");
    const contract = object(qualified["decoded_contract"]);
    if (
      typeof contract["contract_id"] !== "number" ||
      !Number.isSafeInteger(contract["contract_id"]) ||
      contract["contract_id"] <= 0 ||
      contract["contract_id"] > 2_147_483_647
    )
      fail("integrity");
    const instrument = `ibkr-conid-${contract["contract_id"]}`;
    if (
      source["provider"] !== "ibkr" ||
      source["sourceId"] !== instrument ||
      source["snapshotId"] !== `ibkr-capture-${capture.ref.artifactSha256}` ||
      (await ctx.hash(record["instrumentUniverse"])) !==
        (await ctx.hash([instrument]))
    )
      fail("integrity");
    if (
      content.value["profile"] !== semantics["profile"] ||
      content.value["instrumentId"] !== instrument ||
      (await ctx.hash(content.value["source"])) !== (await ctx.hash(source)) ||
      (await ctx.hash(content.value["semantics"])) !==
        (await ctx.hash(semantics)) ||
      content.value["snapshotIdentitySemantics"] !==
        "vertex-capture-sha256-not-provider-snapshot" ||
      content.value["availabilitySemantics"] !==
        "actual-later-acquisition-not-historical-arrival" ||
      content.value["numericSemantics"] !==
        "unchanged-sdk-ieee754-bits-no-volume-or-price-unit-conversion" ||
      content.value["orderingSemantics"] !==
        "sdk-decoded-receive-order-not-exchange-tie-order"
    )
      fail("integrity");
    if (
      content.value["qualifiedContractPointer"] !== "/qualified_contract" ||
      content.value["effectiveRequestPointer"] !== "/effective_request" ||
      content.value["providerWindowPointer"] !== "/provider_window" ||
      (await ctx.hash(content.value["capture"])) !==
        (await ctx.hash({
          artifactId: capture.ref.artifactId,
          sha256: capture.ref.artifactSha256,
          mediaType: capture.descriptor["contentType"],
        }))
    )
      fail("integrity");
    const adjustment =
      kind["what_to_show"] === "TRADES"
        ? "split-adjusted-not-dividend-adjusted"
        : "split-and-dividend-adjusted";
    if (
      semantics["adjustment"] !== adjustment ||
      object(raw["effective_request"])["adjustment"] !== adjustment ||
      (await ctx.hash(content.value["limitations"])) !==
        (await ctx.hash(raw["limitations"]))
    )
      fail("integrity");
    const expectedEffective = {
      type: "bars",
      what_to_show: kind["what_to_show"],
      bar_size: kind["bar_size"],
      duration: `${kind["duration_days"]} D`,
      end_unix_seconds: kind["end_unix_seconds"],
      use_rth: kind["use_rth"],
      format_date: 2,
      keep_up_to_date: false,
      adjustment,
      end_semantics:
        kind["end_unix_seconds"] === null
          ? "provider-now-single-request"
          : "explicit-UTC-second",
    };
    if (
      (await ctx.hash(raw["effective_request"])) !==
        (await ctx.hash(expectedEffective)) ||
      semantics["intervalSemantics"] !==
        "provider-terminal-window-not-certified-market-coverage"
    )
      fail("integrity");
    const acquisition = object(raw["acquisition"]);
    if (
      Object.keys(acquisition).sort().join(",") !==
      "elapsed_monotonic_ns,finished_unix_ns,started_unix_ns"
    )
      fail("integrity");
    const clock = (rawNs: unknown): bigint => {
      const ns = string(rawNs);
      if (!/^[0-9]{1,30}$/.test(ns)) return fail("integrity");
      return BigInt(ns);
    };
    const started = clock(acquisition["started_unix_ns"]);
    const finished = clock(acquisition["finished_unix_ns"]);
    if (
      started <= 0n ||
      finished < started ||
      time(record["asOfAt"]) !== finished ||
      time(record["captureTime"]) < finished ||
      time(record["endAtExclusive"]) > finished ||
      time(record["captureTime"]) > time(at) ||
      (await ctx.hash(content.value["acquisition"])) !==
        (await ctx.hash(acquisition)) ||
      time(request.descriptor["createdAt"]) > started ||
      time(capture.descriptor["createdAt"]) < finished
    )
      fail("integrity");
    if (
      clock(qualification["observed_unix_ns"]) <= 0n ||
      clock(qualification["observed_unix_ns"]) > started
    )
      fail("integrity");
    clock(acquisition["elapsed_monotonic_ns"]);
    const window = object(raw["provider_window"]);
    if (Object.keys(window).sort().join(",") !== "end,start") fail("integrity");
    const terminalInstant = (value: unknown): bigint => {
      const stamp = object(value);
      if (
        Object.keys(stamp).sort().join(",") !== "offset_seconds,unix_ns" ||
        typeof stamp["offset_seconds"] !== "number" ||
        !Number.isInteger(stamp["offset_seconds"]) ||
        Math.abs(stamp["offset_seconds"]) > 86_399
      )
        return fail("integrity");
      const ns = clock(stamp["unix_ns"]);
      if (ns < 946684800000000000n || ns > 4102444800000000000n)
        return fail("integrity");
      return ns;
    };
    const windowStart = terminalInstant(window["start"]);
    const windowEnd = terminalInstant(window["end"]);
    if (
      windowStart >= windowEnd ||
      windowEnd > finished ||
      time(record["startAtInclusive"]) !== windowStart ||
      time(record["endAtExclusive"]) !== windowEnd
    )
      fail("integrity");
    if (kind["what_to_show"] === "TRADES") {
      if (
        typeof kind["end_unix_seconds"] !== "number" ||
        !Number.isSafeInteger(kind["end_unix_seconds"]) ||
        windowEnd > BigInt(kind["end_unix_seconds"]) * 1_000_000_000n
      )
        fail("integrity");
    } else if (kind["end_unix_seconds"] !== null) fail("integrity");
    // Do not turn the SDK's '<N> D' duration into invented UTC/DST/calendar
    // arithmetic. Root bounds are proven provider terminal instants only.
    const records = array(raw["records"], 5000).map(object);
    const bindings = array(content.value["rowBindings"], 5000).map(object);
    if (
      records.length > limits["max_rows"] ||
      bindings.length !== records.length ||
      (await ctx.hash(content.value["records"])) !== (await ctx.hash(records))
    )
      fail("integrity");
    for (const [ordinal, row] of records.entries()) {
      if (
        Object.keys(row).sort().join(",") !==
          "acquired_unix_ns,close_f64_bits,decoded_receive_ordinal,high_f64_bits,low_f64_bits,open_f64_bits,provider_timestamp,trade_count,type,volume_f64_bits,wap_f64_bits" ||
        row["type"] !== "bar" ||
        row["decoded_receive_ordinal"] !== ordinal ||
        typeof row["trade_count"] !== "number" ||
        !Number.isInteger(row["trade_count"]) ||
        row["trade_count"] < -2_147_483_648 ||
        row["trade_count"] > 2_147_483_647 ||
        clock(row["acquired_unix_ns"]) < started ||
        clock(row["acquired_unix_ns"]) > finished
      )
        fail("integrity");
      for (const field of ["open", "high", "low", "close", "volume", "wap"]) {
        if (!/^[0-9a-f]{16}$/.test(string(row[`${field}_f64_bits`])))
          fail("integrity");
      }
      const stamp = object(row["provider_timestamp"]);
      if (kind["bar_size"] === "1 day") {
        if (
          Object.keys(stamp).sort().join(",") !== "kind,sdk_decoded_label" ||
          stamp["kind"] !== "date" ||
          !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(
            string(stamp["sdk_decoded_label"])
          )
        )
          fail("integrity");
      } else {
        const instant = object(stamp["value"]);
        if (
          Object.keys(stamp).sort().join(",") !== "kind,value" ||
          stamp["kind"] !== "datetime" ||
          Object.keys(instant).sort().join(",") !== "offset_seconds,unix_ns" ||
          typeof instant["offset_seconds"] !== "number" ||
          !Number.isInteger(instant["offset_seconds"]) ||
          Math.abs(instant["offset_seconds"]) > 86_399
        )
          fail("integrity");
        if (
          clock(instant["unix_ns"]) < windowStart ||
          clock(instant["unix_ns"]) > windowEnd
        )
          fail("integrity");
      }
      if (
        (await ctx.hash(bindings[ordinal])) !==
        (await ctx.hash({
          ordinal,
          captureJsonPointer: `/records/${ordinal}`,
          rowSha256: await ctx.hash(row),
        }))
      )
        fail("integrity");
    }
    if (
      content.descriptor["rightsVersion"] !==
        capture.descriptor["rightsVersion"] ||
      request.descriptor["rightsVersion"] !==
        capture.descriptor["rightsVersion"]
    )
      fail("integrity");
    return { content, capture, request, source };
  };
  const readBacktestRunProof = async (
    tx: Transaction,
    principal: VertexPrincipal,
    scope: VertexScope,
    at: string,
    value: VertexRecord,
    finalChecks: BacktestSourceCheck[]
  ) => {
    const collection = identifier(value["collectionId"]);
    const reference = (
      rawRef: unknown
    ): { artifactId: string; artifactSha256: string } => {
      const ref = object(rawRef);
      return {
        artifactId: identifier(ref["artifactId"]),
        artifactSha256: digestString(ref["artifactSha256"]),
      };
    };
    const artifact = reference(value["artifact"]);
    const plannedRun = reference(value["plannedRun"]);
    const results = reference(value["results"]);
    const recipe = reference(value["recipe"]);
    if (
      new Set([
        artifact.artifactId,
        plannedRun.artifactId,
        results.artifactId,
        recipe.artifactId,
      ]).size !== 4 ||
      artifact.artifactId !== `backtest-run-${artifact.artifactSha256}` ||
      results.artifactId !== `backtest-results-${results.artifactSha256}`
    )
      fail("integrity");
    const original = async (
      key: string,
      digest: string,
      canonical = true
    ): Promise<{ bytes: Uint8Array; record: VertexRecord }> => {
      const bytes = await objectRead(scope, key, digest);
      let record: VertexRecord;
      try {
        record = object(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
        );
      } catch {
        return fail("integrity");
      }
      if (canonical) {
        const encoded = ctx.encode(record);
        if (
          (await ctx.hash(record)) !== digest ||
          encoded.byteLength !== bytes.byteLength ||
          !bytes.every((byte, index) => byte === encoded[index])
        )
          fail("integrity");
      }
      return { bytes, record };
    };
    const originalDatasetScopes = new Map<
      string,
      { collection: string | null; digest: string }
    >();
    const committed = async (
      ref: { artifactId: string; artifactSha256: string },
      name:
        | "BacktestRun"
        | "ResearchEvidence"
        | "StrategySpec"
        | "DatasetManifest",
      sourceCollection: string | null = collection
    ) => {
      if (
        sourceCollection !== collection &&
        (sourceCollection !== null || name !== "DatasetManifest")
      )
        fail("denied");
      const metadata = await ctx.artifact(
        tx,
        principal,
        scope,
        sourceCollection,
        ref.artifactId,
        "read",
        at
      );
      const row = await one(
        tx,
        "vertex_records",
        scope,
        sql`artifact_id = ${ref.artifactId} and collection_key = ${collectionKey(sourceCollection)} and contract_name = ${name}`
      );
      if (
        !(metadata && row) ||
        metadata.contractName !== name ||
        metadata.artifactSha256 !== ref.artifactSha256 ||
        row["artifact_sha256"] !== ref.artifactSha256 ||
        row["record_hash"] !== ref.artifactSha256 ||
        (await ctx.hash(row["payload"])) !== ref.artifactSha256 ||
        metadata.objectKey !==
          vertexQualifiedObjectKey(
            scope,
            sourceCollection,
            "manifest",
            ref.artifactSha256
          ) ||
        metadata.contentType !== "application/json"
      )
        return fail("denied");
      const content = await original(metadata.objectKey, ref.artifactSha256);
      const record = await ctx.validate(name, content.record);
      if (
        (await ctx.hash(record)) !== row["record_hash"] ||
        content.bytes.byteLength !== metadata.byteLength
      )
        fail("integrity");
      const parents = array(metadata.lineageArtifactIds, 64).map(identifier);
      if (
        new Set(parents).size !== parents.length ||
        parents.includes(ref.artifactId)
      )
        fail("integrity");
      const links = await rows(
        tx,
        sql`select parent_artifact_id from vertex_artifact_lineage where ${scopeWhere(scope)} and artifact_id = ${ref.artifactId}`
      );
      if (
        (await ctx.hash(
          links.map((link) => identifier(link["parent_artifact_id"])).sort()
        )) !== (await ctx.hash([...parents].sort()))
      )
        fail("integrity");
      const check = async (now: string): Promise<void> => {
        if (time(now) < time(at)) fail("stale");
        const current = await ctx.artifact(
          tx,
          principal,
          scope,
          sourceCollection,
          ref.artifactId,
          "read",
          now
        );
        if (
          !current ||
          (await ctx.hash(current)) !== (await ctx.hash(metadata))
        )
          fail("stale");
        for (const parent of parents) {
          const pin = originalDatasetScopes.get(parent);
          const parentCollection = pin ? pin.collection : sourceCollection;
          const dependencyMetadata = await ctx.artifact(
            tx,
            principal,
            scope,
            parentCollection,
            parent,
            "read",
            now
          );
          if (
            !dependencyMetadata ||
            (pin && dependencyMetadata.artifactSha256 !== pin.digest)
          )
            fail("denied");
        }
      };
      // Parent scopes come from the exact producer recipe later in this
      // same transaction, never a scoped-first/global fallback.
      finalChecks.push(check);
      return { ...content, record, metadata, row, parents, ref };
    };
    // Neither root can be obtained from stages, even for matching bytes.
    const root = await committed(artifact, "BacktestRun");
    const planned = await committed(plannedRun, "BacktestRun");
    if (
      root.record["resultsRef"] !== results.artifactId ||
      root.record["runId"] !== planned.record["runId"] ||
      plannedRun.artifactId !== planned.record["runId"] ||
      planned.record["resultsRef"] !== null ||
      planned.record["reviewStatus"] !== "unreviewed" ||
      planned.record["forwardSampleCount"] !== 0 ||
      root.record["reviewStatus"] === "accepted"
    )
      fail("integrity");
    if (
      (await ctx.hash({
        ...root.record,
        resultsRef: null,
        reviewStatus: "unreviewed",
        forwardSampleCount: 0,
      })) !== plannedRun.artifactSha256
    )
      fail("integrity");
    for (const item of [root, planned]) {
      const version = await one(
        tx,
        "vertex_backtest_versions",
        scope,
        sql`artifact_id = ${item.ref.artifactId}`
      );
      if (
        !version ||
        version["run_id"] !== item.record["runId"] ||
        version["results_ref"] !== item.record["resultsRef"] ||
        version["strategy_artifact_id"] !== item.record["strategyVersion"] ||
        item.row["record_id"] !== item.record["runId"] ||
        item.row["version"] !== item.ref.artifactSha256
      )
        fail("integrity");
    }
    // The canonical root stage is provenance ONLY after both immutable
    // metadata and public record exist. It identifies the real producer.
    const rootStage = await one(
      tx,
      "vertex_worker_stages",
      scope,
      sql`artifact_id = ${artifact.artifactId} and collection_key = ${collection}`
    );
    if (!rootStage) return fail("denied");
    const producerId = identifier(rootStage["job_id"]);
    const producer = await one(
      tx,
      "vertex_worker_jobs",
      scope,
      sql`job_id = ${producerId}`
    );
    if (
      producer?.["state"] !== "succeeded" ||
      producer["outcome_hash"] === null ||
      !array(producer["output_artifact_ids"], 64).includes(artifact.artifactId)
    )
      return fail("denied");
    const producerLease = await parse("WorkerLease", producer["payload"]);
    const stableBinding = {
      kind: producerLease["kind"],
      researchPrincipalId: producerLease["researchPrincipalId"],
      payloadArtifactId: producerLease["payloadArtifactId"],
      payloadSha256: producerLease["payloadSha256"],
      policySelectionId: producerLease["policySelectionId"],
      policySelectionSha256: producerLease["policySelectionSha256"],
      deadlineAt: producerLease["deadlineAt"],
    };
    if (
      producerLease["kind"] !== "backtest" ||
      producerLease["jobId"] !== producerId ||
      producerLease["accountAlias"] !== scope.accountAlias ||
      producerLease["environment"] !== scope.environment ||
      producerLease["eventId"] !== producer["event_id"] ||
      producerLease["leaseId"] !== producer["lease_id"] ||
      producerLease["leaseEpoch"] !== producer["lease_epoch"] ||
      time(producerLease["leaseExpiresAt"]).toString() !==
        producer["lease_expires_at_ns"] ||
      time(producerLease["deadlineAt"]).toString() !==
        producer["deadline_at_ns"] ||
      (await ctx.hash({
        scope,
        eventId: producer["event_id"],
        ...stableBinding,
      })) !== producer["binding_hash"] ||
      producerId !==
        `job-${await ctx.hash({ scope, eventId: producer["event_id"] })}`
    )
      fail("integrity");
    const admitted = await one(
      tx,
      "vertex_worker_run_admissions",
      scope,
      sql`job_id = ${producerId}`
    );
    if (
      !admitted ||
      admitted["run_id"] !== producerId ||
      admitted["request_hash"] !== producerLease["payloadSha256"] ||
      admitted["lease_epoch"] !== producerLease["leaseEpoch"] ||
      time(admitted["admitted_at"]) > time(root.row["recorded_at"]) ||
      time(root.row["recorded_at"]) > time(at) ||
      time(root.row["recorded_at"]) >= time(producerLease["deadlineAt"]) ||
      time(root.row["recorded_at"]) >= time(producerLease["leaseExpiresAt"])
    )
      return fail("denied");
    const sourceGrant = await one(
      tx,
      "vertex_worker_service_grants",
      scope,
      sql`grant_id = ${producer["grant_id"]}`
    );
    if (!sourceGrant) return fail("denied");
    const producerGrant = await parse(
      "WorkerServiceGrant",
      sourceGrant["payload"]
    );
    if (
      time(producerGrant["issuedAt"]).toString() !==
        sourceGrant["issued_at_ns"] ||
      time(producerGrant["expiresAt"]).toString() !==
        sourceGrant["expires_at_ns"] ||
      producerGrant["revokedAt"] !== sourceGrant["revoked_at"]
    )
      fail("integrity");
    if (
      (await ctx.hash(producerGrant)) !== sourceGrant["record_hash"] ||
      producerGrant["grantId"] !== producer["grant_id"] ||
      producerGrant["servicePrincipalId"] !==
        sourceGrant["service_principal_id"] ||
      producerGrant["accountAlias"] !== scope.accountAlias ||
      producerGrant["environment"] !== scope.environment ||
      time(producerGrant["issuedAt"]) > time(admitted["admitted_at"]) ||
      time(producerGrant["expiresAt"]) <= time(root.row["recorded_at"]) ||
      (sourceGrant["revoked_at"] !== null &&
        time(sourceGrant["revoked_at"]) <= time(root.row["recorded_at"])) ||
      !["admitRun", "stageArtifact", "publishArtifact", "complete"].every(
        (op) => array(producerGrant["operations"], 32).includes(op)
      )
    )
      fail("denied");
    // Historical immutable selection, not materialize(old completed job).
    // The CURRENT caller selection/fence and every source's read rights are
    // checked separately, including immediately before returning bytes.
    const selectionRow = await one(
      tx,
      "vertex_policy_selections",
      scope,
      sql`selection_id = ${producerLease["policySelectionId"]}`
    );
    const ownershipRow = await one(
      tx,
      "vertex_policy_ownership_pins",
      scope,
      sql`holder_id = ${producerId}`
    );
    if (!(selectionRow && ownershipRow)) return fail("denied");
    const selected = object(selectionRow["payload"]);
    const { selectionSha256: selectionHash, ...selectionBody } = selected;
    const ownership = object(ownershipRow["payload"]);
    if (
      (await ctx.hash(selectionBody)) !== selectionHash ||
      selectionHash !== producerLease["policySelectionSha256"] ||
      selectionHash !== selectionRow["selection_sha256"] ||
      selected["selectionId"] !== producerLease["policySelectionId"] ||
      selected["accountAlias"] !== scope.accountAlias ||
      selected["environment"] !== scope.environment ||
      time(selected["issuedAt"]) > time(admitted["admitted_at"]) ||
      time(selected["expiresAt"]) <= time(root.row["recorded_at"]) ||
      (await ctx.hash(ownership)) !== ownershipRow["record_hash"] ||
      ownership["holderId"] !== producerId ||
      ownership["selectionId"] !== selected["selectionId"] ||
      ownership["selectionSha256"] !== selectionHash ||
      ownership["accountAlias"] !== scope.accountAlias ||
      ownership["environment"] !== scope.environment ||
      ownership["ownerServiceId"] !== producerGrant["servicePrincipalId"] ||
      time(ownership["pinnedAt"]) > time(admitted["admitted_at"]) ||
      (ownership["releasedAt"] !== null &&
        time(ownership["releasedAt"]) < time(root.row["recorded_at"]))
    )
      fail("integrity");
    if (
      selected["revision"] !== selectionRow["revision"] ||
      time(selected["issuedAt"]).toString() !== selectionRow["issued_at_ns"] ||
      time(selected["expiresAt"]).toString() !==
        selectionRow["expires_at_ns"] ||
      selected["readOnly"] !== true ||
      selected["nativeRearmAllowed"] !== false ||
      selected["cloudCapitalAuthority"] !== false ||
      ownership["holderKind"] !== "job" ||
      ownership["ownerEpoch"] !== producerLease["leaseEpoch"] ||
      ownership["holderId"] !== ownershipRow["holder_id"] ||
      ownership["ownerServiceId"] !== ownershipRow["owner_service_id"] ||
      ownership["ownerEpoch"] !== ownershipRow["owner_epoch"]
    )
      fail("integrity");
    if (
      ownership["selectionId"] !== ownershipRow["selection_id"] ||
      ownership["selectionSha256"] !== ownershipRow["selection_sha256"] ||
      ownership["holderKind"] !== ownershipRow["holder_kind"] ||
      time(ownership["pinnedAt"]).toString() !== ownershipRow["pinned_at_ns"] ||
      (ownership["releasedAt"] === null
        ? null
        : time(ownership["releasedAt"]).toString()) !==
        ownershipRow["released_at_ns"]
    )
      fail("integrity");
    const ownedModule = object(ownership["module"]);
    const selectedModules = array(selected["modules"], 128)
      .map(object)
      .filter((entry) => entry["moduleId"] === ownedModule["moduleId"]);
    if (
      ownedModule["moduleId"] !== ownershipRow["module_id"] ||
      ownedModule["version"] !== ownershipRow["module_version"] ||
      ownedModule["codeSha256"] !== ownershipRow["code_sha256"]
    )
      fail("integrity");
    if (
      selectedModules.length !== 1 ||
      required(selectedModules[0], "selectedModules[0]")["enabled"] !== true ||
      (await ctx.hash(selectedModules[0])) !== (await ctx.hash(ownedModule))
    )
      fail("integrity");
    const revoked = await one(
      tx,
      "vertex_policy_revocations",
      scope,
      sql`selection_id = ${selected["selectionId"]}`
    );
    if (
      revoked &&
      BigInt(string(revoked["recorded_at_ns"])) <= time(root.row["recorded_at"])
    )
      fail("denied");
    if (
      revoked &&
      ((await ctx.hash(revoked["payload"])) !== revoked["record_hash"] ||
        object(revoked["payload"])["selectionId"] !== selected["selectionId"] ||
        object(revoked["payload"])["selectionSha256"] !== selectionHash ||
        time(object(revoked["payload"])["recordedAt"]).toString() !==
          revoked["recorded_at_ns"])
    )
      fail("integrity");
    const selectedRecipes = array(selected["artifacts"], 512)
      .map(object)
      .filter(
        (entry) =>
          entry["role"] === "simulation-engine" &&
          object(entry["artifact"])["contractName"] === "HostBacktestRecipe"
      );
    if (
      selectedRecipes.length !== 1 ||
      object(required(selectedRecipes[0], "selectedRecipes[0]")["artifact"])[
        "schemaVersion"
      ] !== "1.0.0" ||
      object(required(selectedRecipes[0], "selectedRecipes[0]")["artifact"])[
        "artifactId"
      ] !== recipe.artifactId ||
      object(required(selectedRecipes[0], "selectedRecipes[0]")["artifact"])[
        "artifactSha256"
      ] !== recipe.artifactSha256
    )
      fail("denied");
    // This private reader is only used with graph-derived refs or the exact
    // historically selected recipe. It never becomes generic stage access.
    const sourceStage = async (
      ref: { artifactId: string; artifactSha256: string },
      sourceCollection: string | null,
      expectedJob: string | null,
      canonicalStage: boolean,
      canonicalBytes = true
    ) => {
      const stage = await staged(
        tx,
        principal,
        scope,
        ref.artifactId,
        sourceCollection,
        at,
        expectedJob ?? undefined
      );
      const descriptor = object(stage["payload"]);
      const objectKey = vertexQualifiedObjectKey(
        scope,
        sourceCollection,
        canonicalStage ? "manifest" : "content",
        ref.artifactSha256
      );
      if (
        stage["content_sha256"] !== ref.artifactSha256 ||
        stage["canonical_sha256"] !==
          (canonicalStage ? ref.artifactSha256 : null) ||
        stage["object_key"] !== objectKey ||
        descriptor["accountAlias"] !== scope.accountAlias ||
        descriptor["environment"] !== scope.environment ||
        descriptor["collectionId"] !== sourceCollection ||
        descriptor["jobId"] !== stage["job_id"] ||
        descriptor["artifactId"] !== ref.artifactId ||
        descriptor["contentSha256"] !== ref.artifactSha256 ||
        descriptor["canonicalSha256"] !== stage["canonical_sha256"] ||
        descriptor["contentType"] !== "application/json" ||
        time(descriptor["createdAt"]) > time(root.row["recorded_at"])
      )
        fail("integrity");
      await ctx.authorize(
        principal,
        scope,
        sourceCollection,
        ref.artifactId,
        "read",
        at
      );
      const content = await original(
        objectKey,
        ref.artifactSha256,
        canonicalBytes
      );
      if (content.bytes.byteLength !== stage["byte_length"]) fail("integrity");
      if (
        expectedJob === producerId &&
        ref.artifactId !== producerLease["payloadArtifactId"] &&
        time(descriptor["createdAt"]) < time(admitted["admitted_at"])
      )
        fail("integrity");
      finalChecks.push(async (now) => {
        await ctx.authorize(
          principal,
          scope,
          sourceCollection,
          ref.artifactId,
          "read",
          now
        );
        return await currentRights(
          tx,
          principal,
          scope,
          sourceCollection,
          identifier(descriptor["rightsPolicyId"]),
          "read",
          now,
          identifier(descriptor["rightsVersion"])
        );
      });
      return { ...content, descriptor, stage };
    };
    const rootOriginal = await sourceStage(
      artifact,
      collection,
      producerId,
      true
    );
    if (
      (await ctx.hash(rootOriginal.descriptor["lineageArtifactIds"])) !==
      (await ctx.hash(root.parents))
    )
      fail("integrity");
    const payload = await sourceStage(
      {
        artifactId: identifier(producerLease["payloadArtifactId"]),
        artifactSha256: digestString(producerLease["payloadSha256"]),
      },
      collection,
      producerId,
      true
    );
    if (
      Object.keys(payload.record).sort().join(",") !==
        "format,recipeArtifactId,recipeSha256" ||
      payload.record["format"] !== "vertex-backtest-job-v1" ||
      payload.record["recipeArtifactId"] !== recipe.artifactId ||
      payload.record["recipeSha256"] !== recipe.artifactSha256
    )
      fail("integrity");
    const recipeOriginal = await sourceStage(recipe, null, null, true);
    const recipeRecord = recipeOriginal.record;
    const historicalBar =
      recipeRecord["format"] === "vertex-host-backtest-recipe-v3";
    const recipeKeys = historicalBar
      ? "budget,datasets,descriptor,evidence,format,lineage,model,plannedAt,publication,reviewPins,run,strategy"
      : "budget,datasets,descriptor,evidence,format,lineage,model,plannedAt,publication,run,strategy";
    if (
      Object.keys(recipeRecord).sort().join(",") !== recipeKeys ||
      ![
        "vertex-host-backtest-recipe-v2",
        "vertex-host-backtest-recipe-v3",
      ].includes(string(recipeRecord["format"]))
    )
      fail("integrity");
    if (
      historicalBar &&
      (value["experiment"] !== undefined ||
        root.record["reviewStatus"] !== "incomplete" ||
        root.record["forwardSampleCount"] !== 0)
    )
      fail("denied");
    const recipeRef = (
      rawRef: unknown
    ): { artifactId: string; artifactSha256: string } => {
      const ref = object(rawRef);
      if (Object.keys(ref).sort().join(",") !== "artifactId,sha256")
        fail("integrity");
      return {
        artifactId: identifier(ref["artifactId"]),
        artifactSha256: digestString(ref["sha256"]),
      };
    };
    if (
      (await ctx.hash(recipeRef(recipeRecord["run"]))) !==
      (await ctx.hash(plannedRun))
    )
      fail("integrity");
    const publication = object(recipeRecord["publication"]);
    if (
      publication["collectionId"] !== collection ||
      publication["actorId"] !== producerLease["researchPrincipalId"] ||
      publication["rightsPolicyId"] !== root.metadata.rights.policyId ||
      publication["rightsVersion"] !== root.metadata.rights.version
    )
      fail("denied");
    const strategyRef = recipeRef(recipeRecord["strategy"]);
    const strategy = await committed(strategyRef, "StrategySpec");
    if (strategyRef.artifactId !== planned.record["strategyVersion"])
      fail("integrity");
    const datasetRefs = array(recipeRecord["datasets"], 64).map(object);
    const evidenceRefs = array(recipeRecord["evidence"], 64).map(recipeRef);
    const inputs = [plannedRun.artifactId, strategyRef.artifactId];
    const datasetIds: string[] = [];
    const historicalSources: {
      manifest: VertexRecord;
      manifestSha256: string;
      content: VertexRecord;
      capture: VertexRecord;
      captureSha256: string;
      requestSha256: string;
    }[] = [];
    for (const entry of datasetRefs) {
      const manifestRef = recipeRef(entry["manifest"]);
      const datasetCollection = historicalBar
        ? entry["collectionId"] === null
          ? null
          : identifier(entry["collectionId"])
        : collection;
      if (historicalBar)
        originalDatasetScopes.set(manifestRef.artifactId, {
          collection: datasetCollection,
          digest: manifestRef.artifactSha256,
        });
      const manifest = await committed(
        manifestRef,
        "DatasetManifest",
        datasetCollection
      );
      const contentRef = recipeRef(entry["content"]);
      if (manifest.record["contentHash"] !== contentRef.artifactSha256)
        fail("integrity");
      const relation = await one(
        tx,
        "vertex_datasets",
        scope,
        sql`dataset_id = ${identifier(manifest.record["datasetId"])}`
      );
      if (
        !relation ||
        relation["collection_key"] !== collectionKey(datasetCollection) ||
        relation["artifact_id"] !== manifestRef.artifactId
      )
        fail("integrity");
      if (historicalBar) {
        if (
          Object.keys(entry).sort().join(",") !==
            "collectionId,content,contentFormat,declaredEvents,manifest,reviewPins" ||
          entry["contentFormat"] !== "vertex-ibkr-historical-bars-v1" ||
          contentRef.artifactId !== manifest.record["storageRef"]
        )
          fail("integrity");
        const manifestStage = await one(
          tx,
          "vertex_worker_stages",
          scope,
          sql`artifact_id = ${manifestRef.artifactId} and collection_key = ${collectionKey(datasetCollection)}`
        );
        if (!manifestStage) fail("integrity");
        const datasetProducerId = identifier(manifestStage["job_id"]);
        const datasetProducer = await one(
          tx,
          "vertex_worker_jobs",
          scope,
          sql`job_id = ${datasetProducerId}`
        );
        if (
          datasetProducer?.["state"] !== "succeeded" ||
          !array(datasetProducer["output_artifact_ids"], 64).includes(
            manifestRef.artifactId
          )
        )
          fail("denied");
        const graph = await historicalDataset(
          tx,
          principal,
          scope,
          datasetCollection,
          datasetProducerId,
          manifest.record,
          at
        );
        historicalSources.push({
          manifest: manifest.record,
          manifestSha256: manifestRef.artifactSha256,
          content: graph.content.value,
          capture: graph.capture.value,
          captureSha256: graph.capture.ref.artifactSha256,
          requestSha256: graph.request.ref.artifactSha256,
        });
        finalChecks.push(async (now) => {
          await historicalDataset(
            tx,
            principal,
            scope,
            datasetCollection,
            datasetProducerId,
            manifest.record,
            now
          );
        });
      }
      inputs.push(manifestRef.artifactId);
      datasetIds.push(identifier(manifest.record["datasetId"]));
    }
    if (
      datasetRefs.length === 0 ||
      new Set(datasetIds).size !== datasetIds.length ||
      (await ctx.hash([...datasetIds].sort())) !==
        (await ctx.hash(
          array(planned.record["datasetManifestIds"], 64).map(identifier).sort()
        ))
    )
      fail("integrity");
    const historicalReviews: {
      artifactSha256: string;
      evidence: VertexRecord;
    }[] = [];
    for (const ref of evidenceRefs) {
      const evidence = await committed(ref, "ResearchEvidence");
      if (
        evidence.record["collectionId"] !== collection ||
        evidence.record["snapshotId"] !== publication["snapshotId"]
      )
        fail("integrity");
      const checkReview = async (now: string): Promise<string> => {
        const accepted = await createQueryOperations(
          boundContext(tx, now, scope)
        ).getAcceptedEvidence(
          principal,
          scope,
          collection,
          identifier(evidence.record["evidenceId"])
        );
        if (
          !accepted ||
          accepted.artifact.artifactId !== ref.artifactId ||
          accepted.artifact.artifactSha256 !== ref.artifactSha256
        )
          return fail("denied");
        await ctx.authorize(
          { actorId: identifier(accepted.review["actorId"]) },
          scope,
          collection,
          ref.artifactId,
          "review",
          now
        );
        if (historicalBar) {
          const pins = array(recipeRecord["reviewPins"], 32)
            .map(object)
            .filter(
              (pin) => pin["evidenceId"] === evidence.record["evidenceId"]
            );
          const expected = {
            collectionId: collection,
            evidenceId: evidence.record["evidenceId"],
            artifactId: ref.artifactId,
            artifactSha256: ref.artifactSha256,
            reviewId: accepted.review["reviewId"],
            reviewVersion: accepted.review["reviewVersion"],
            rightsPolicyId: accepted.artifact.rights.policyId,
            rightsVersion: accepted.artifact.rights.version,
          };
          if (
            pins.length !== 1 ||
            (await ctx.hash(pins[0])) !== (await ctx.hash(expected))
          )
            return fail("denied");
        }
        return ctx.hash(accepted.review);
      };
      const reviewHash = await checkReview(at);
      finalChecks.push(async (now) => {
        if ((await checkReview(now)) !== reviewHash) return fail("stale");
        return;
      });
      inputs.push(ref.artifactId);
      if (historicalBar)
        historicalReviews.push({
          artifactSha256: ref.artifactSha256,
          evidence: evidence.record,
        });
    }
    if (
      new Set(inputs).size !== inputs.length ||
      inputs.some((id) => !root.parents.includes(id))
    )
      fail("integrity");
    const parentEvidence: Awaited<ReturnType<typeof committed>>[] = [];
    for (const id of root.parents.filter(
      (parent) => !inputs.includes(parent)
    )) {
      const metadata = await ctx.artifact(
        tx,
        principal,
        scope,
        collection,
        id,
        "read",
        at
      );
      if (metadata?.contractName !== "ResearchEvidence") return fail("denied");
      const evidence = await committed(
        { artifactId: id, artifactSha256: metadata.artifactSha256 },
        "ResearchEvidence"
      );
      if (
        evidence.record["collectionId"] !== collection ||
        evidence.record["snapshotId"] !== publication["snapshotId"] ||
        evidence.record["acceptanceStatus"] === "accepted" ||
        evidence.record["contentHash"] !== metadata.sourceContentSha256 ||
        object(evidence.record["sourceIdentity"])["contentHash"] !==
          metadata.sourceContentSha256
      )
        fail("integrity");
      if (
        evidence.record["sourceType"] !== "derived-analysis" ||
        evidence.record["acceptanceStatus"] !== "unreviewed" ||
        object(evidence.record["sourceIdentity"])["snapshotId"] !==
          publication["snapshotId"] ||
        evidence.record["rightsPolicyId"] !== publication["rightsPolicyId"] ||
        evidence.record["evidenceId"] !== evidence.ref.artifactId
      )
        fail("integrity");
      const stagedEvidence = await sourceStage(
        evidence.ref,
        collection,
        producerId,
        true
      );
      if (
        (await ctx.hash(stagedEvidence.descriptor["lineageArtifactIds"])) !==
        (await ctx.hash(evidence.parents))
      )
        fail("integrity");
      parentEvidence.push(evidence);
    }
    const resultCaptures = parentEvidence.filter(
      (item) =>
        item.ref.artifactId.startsWith("backtest-results-evidence-") &&
        item.record["contentHash"] === results.artifactSha256 &&
        item.record["sourceLocator"] === results.artifactId &&
        object(item.record["sourceIdentity"])["sourceId"] === results.artifactId
    );
    if (resultCaptures.length !== 1) return fail("denied");
    const resultEvidence = required(resultCaptures[0], "resultCaptures[0]");
    const resultEvidenceId = resultEvidence.ref.artifactId;
    if (
      (await ctx.hash([...resultEvidence.parents].sort())) !==
      (await ctx.hash([...inputs].sort()))
    )
      fail("integrity");
    const resultsOriginal = await sourceStage(
      results,
      collection,
      producerId,
      false
    );
    if (
      (await ctx.hash(
        array(resultsOriginal.descriptor["lineageArtifactIds"], 64)
          .map(identifier)
          .sort()
      )) !== (await ctx.hash([...inputs].sort()))
    )
      fail("integrity");
    if (
      object(recipeRecord["lineage"])["record"] !==
        (historicalBar ? "HistoricalBarLineage" : "LineageInputs") ||
      object(recipeRecord["budget"])["record"] !== "ResourceBudget" ||
      object(recipeRecord["descriptor"])["record"] !== "EngineDescriptor"
    )
      fail("integrity");
    const lineage = object(backtestRecipeValue(recipeRecord["lineage"]));
    const budget = object(backtestRecipeValue(recipeRecord["budget"]));
    const descriptor = object(backtestRecipeValue(recipeRecord["descriptor"]));
    const resultRecord = resultsOriginal.record;
    const model = object(recipeRecord["model"]);
    const engine = object(descriptor["pin"]);
    const economics = object(resultRecord["economics"]);
    let modeledOutcome:
      | HistoricalBarModeledOutcome
      | Readonly<{
          availability: "unavailable";
          reason: "format-not-qualified";
        }> = { availability: "unavailable", reason: "format-not-qualified" };
    if (historicalBar) {
      if (historicalSources.length !== 1) fail("integrity");
      modeledOutcome = await verifyHistoricalBarResult(ctx, {
        recipe: recipeRecord,
        lineage,
        budget,
        descriptor,
        result: resultRecord,
        planned: planned.record,
        plannedSha256: plannedRun.artifactSha256,
        strategy: strategy.record,
        strategySha256: strategyRef.artifactSha256,
        dataset: required(historicalSources[0], "historicalSources[0]"),
        evidence: historicalReviews,
        admittedAt: string(admitted["admitted_at"]),
      });
    } else {
      const expectedLineage = {
        strategyDigest: strategyRef.artifactSha256,
        runDigest: plannedRun.artifactSha256,
        datasetManifestDigests: datasetRefs.map(
          (entry) => recipeRef(entry["manifest"]).artifactSha256
        ),
        evidenceDigests: evidenceRefs.map((ref) => ref.artifactSha256),
        lineage,
        budget,
        engineDescriptor: descriptor,
        gammaReplayEvidence: null,
        gammaSourceCaptures: [],
        plannedAt: backtestTimestamp(recipeRecord["plannedAt"]),
        proposalOnly: true,
        executionAuthorized: false,
      };
      if (
        Object.keys(resultRecord).sort().join(",") !==
          "assumptionDigest,datasetContentDigests,economics,economicsOrigin,economicsSimulated,enginePin,evidenceDigests,executionAuthorized,forwardAssessment,incidentCodes,lineageDigest,sandbox,strategyDigest" ||
        resultRecord["economicsOrigin"] !== "injected-simulation-engine" ||
        resultRecord["economicsSimulated"] !== true
      )
        fail("integrity");
      if (
        resultRecord["lineageDigest"] !== (await ctx.hash(expectedLineage)) ||
        resultRecord["strategyDigest"] !== strategyRef.artifactSha256 ||
        (await ctx.hash(resultRecord["enginePin"])) !==
          (await ctx.hash(descriptor["pin"])) ||
        (await ctx.hash(resultRecord["datasetContentDigests"])) !==
          (await ctx.hash(
            datasetRefs.map(
              (entry) => recipeRef(entry["content"]).artifactSha256
            )
          )) ||
        resultRecord["assumptionDigest"] !==
          (await ctx.hash(lineage["assumptions"])) ||
        resultRecord["assumptionDigest"] !== model["assumptions_digest"] ||
        model["strategy_digest"] !== strategyRef.artifactSha256 ||
        model["strategy_code_digest"] !== strategy.record["codeDigest"] ||
        model["engine_digest"] !== object(descriptor["pin"])["digest"] ||
        descriptor["simulation_only"] !== true ||
        budget["network_allowed"] !== false ||
        budget["execution_allowed"] !== false ||
        resultRecord["executionAuthorized"] !== false ||
        time(recipeRecord["plannedAt"]) > time(admitted["admitted_at"])
      )
        fail("integrity");
      if (
        engine["identity"] !== "vertex-nautilus-quote-research" ||
        engine["version"] !== "1.0.0" ||
        engine["version"] !== planned.record["engineVersion"] ||
        economics["model"] !== engine["identity"] ||
        economics["modelVersion"] !== engine["version"] ||
        economics["reviewDigest"] !== model["review_digest"] ||
        (await ctx.hash(lineage["enginePin"])) !== (await ctx.hash(engine)) ||
        object(lineage["codePin"])["digest"] !==
          model["strategy_code_digest"] ||
        lineage["strategyVersionId"] !== planned.record["strategyVersion"] ||
        (await ctx.hash(descriptor["supported_formats"])) !==
          (await ctx.hash(["vertex-jsonl-events-v1"])) ||
        (await ctx.hash(descriptor["modeled_assumptions"])) !==
          (await ctx.hash(["commission", "slippage", "spread"]))
      )
        fail("integrity");
    }
    // Wrapper Version is x.y.z; the actual original native distribution pin
    // remains the prerelease, never a relabelled/fabricated upstream 2.0.0.
    let nativeConfiguration: VertexRecord;
    try {
      nativeConfiguration = object(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            decode(model["native_configuration_bytes"])
          )
        )
      );
    } catch {
      return fail("integrity");
    }
    const nativeDistribution = object(nativeConfiguration["distribution"]);
    if (
      nativeDistribution["name"] !== "nautilus-trader" ||
      nativeDistribution["version"] !== "2.0.0rc5"
    )
      fail("integrity");
    const experimentProof: Record<string, unknown> = {};
    if (value["experiment"] !== undefined) {
      // A current review or caller-supplied requestedAt cannot establish
      // precommitment. Resolve the ORIGINAL private publication and its
      // reviewed planned-run parent, before the real producer admission.
      const expectedExperiment = object(value["experiment"]);
      const experimentId = identifier(expectedExperiment["experimentId"]);
      const experimentRef = reference(expectedExperiment["artifact"]);
      const experimentRow = await one(
        tx,
        "vertex_worker_experiment_publications",
        scope,
        sql`collection_id = ${collection} and experiment_id = ${experimentId}`
      );
      if (
        !experimentRow ||
        experimentRow["artifact_id"] !== experimentRef.artifactId ||
        experimentRow["content_sha256"] !== experimentRef.artifactSha256
      )
        return fail("denied");
      const publicationDescriptor = await experimentPublication(
        tx,
        principal,
        scope,
        experimentRow,
        at
      );
      const frozen = (
        await original(
          string(publicationDescriptor["objectKey"]),
          experimentRef.artifactSha256
        )
      ).record;
      const publishedAt = time(publicationDescriptor["publishedAt"]);
      if (
        publishedAt > time(planned.row["recorded_at"]) ||
        time(planned.row["recorded_at"]) >= time(admitted["admitted_at"]) ||
        publishedAt > time(recipeOriginal.descriptor["createdAt"]) ||
        time(recipeOriginal.descriptor["createdAt"]) >=
          time(admitted["admitted_at"])
      )
        fail("integrity");
      const frozenStrategy = object(frozen["strategy"]);
      const windows = object(frozen["windows"]);
      const training = object(windows["training"]);
      const test = object(windows["outOfSample"]);
      const frozenDatasets = array(frozen["datasets"], 64).map(object);
      const frozenManifests = frozenDatasets.map((entry) => ({
        artifactId: identifier(entry["datasetId"]),
        artifactSha256: digestString(entry["manifestHash"]),
      }));
      if (
        frozen["experimentId"] !== experimentId ||
        frozenStrategy["id"] !== strategyRef.artifactId ||
        frozenStrategy["hash"] !== strategyRef.artifactSha256 ||
        frozen["implementationDigest"] !== strategy.record["codeDigest"] ||
        frozen["implementationDigest"] !== model["strategy_code_digest"] ||
        frozen["environmentDigest"] !== lineage["environmentDigest"] ||
        frozen["engineVersion"] !== engine["version"] ||
        frozen["seed"] !== planned.record["seed"] ||
        planned.record["validationMode"] !== "historical"
      )
        fail("integrity");
      if (
        (await ctx.hash(planned.record["trainingWindow"])) !==
          (await ctx.hash({
            startAtInclusive: training["start"],
            endAtExclusive: training["end"],
          })) ||
        (await ctx.hash(planned.record["testWindow"])) !==
          (await ctx.hash({
            startAtInclusive: test["start"],
            endAtExclusive: test["end"],
          })) ||
        (await ctx.hash(frozenManifests)) !==
          (await ctx.hash(
            datasetRefs.map((entry) => recipeRef(entry["manifest"]))
          ))
      )
        fail("integrity");
      // Existing publication pins identify every dependency; the one other
      // planned parent must be the original reviewed experiment mapping.
      const dependencyPins = array(
        publicationDescriptor["dependencyPins"],
        64
      ).map(object);
      const dependencyIds = dependencyPins.map((pin) =>
        identifier(pin["artifactId"])
      );
      if (
        new Set(dependencyIds).size !== dependencyIds.length ||
        dependencyIds.some((id) => !planned.parents.includes(id))
      )
        fail("integrity");
      for (const pin of dependencyPins) {
        const checkDependency = async (now: string): Promise<void> => {
          if (time(now) < time(at)) fail("stale");
          await experimentDependency(
            tx,
            principal,
            scope,
            collection,
            identifier(frozenStrategy["id"]),
            pin,
            now
          );
        };
        await checkDependency(at);
        finalChecks.push(checkDependency);
      }
      const bindingIds = planned.parents.filter(
        (id) => !dependencyIds.includes(id)
      );
      if (bindingIds.length !== 1) return fail("denied");
      const bindingId = required(bindingIds[0], "bindingIds[0]");
      const bindingMetadata = await ctx.artifact(
        tx,
        principal,
        scope,
        collection,
        bindingId,
        "read",
        at
      );
      if (bindingMetadata?.contractName !== "ResearchEvidence")
        return fail("denied");
      const bindingEvidence = await committed(
        {
          artifactId: bindingId,
          artifactSha256: bindingMetadata.artifactSha256,
        },
        "ResearchEvidence"
      );
      const bindingHash = digestString(bindingEvidence.record["contentHash"]);
      if (
        bindingEvidence.record["collectionId"] !== collection ||
        bindingEvidence.record["snapshotId"] !== publication["snapshotId"] ||
        bindingEvidence.metadata.sourceContentSha256 !== bindingHash ||
        object(bindingEvidence.record["sourceIdentity"])["contentHash"] !==
          bindingHash ||
        object(bindingEvidence.record["sourceIdentity"])["snapshotId"] !==
          bindingEvidence.record["snapshotId"] ||
        time(bindingEvidence.row["recorded_at"]) >
          time(planned.row["recorded_at"])
      )
        fail("integrity");
      const checkBindingReview = async (now: string): Promise<string> => {
        const accepted = await createQueryOperations(
          boundContext(tx, now, scope)
        ).getAcceptedEvidence(
          principal,
          scope,
          collection,
          identifier(bindingEvidence.record["evidenceId"])
        );
        if (
          !accepted ||
          accepted.artifact.artifactId !== bindingId ||
          accepted.artifact.artifactSha256 !==
            bindingEvidence.ref.artifactSha256
        )
          return fail("denied");
        await ctx.authorize(
          { actorId: identifier(accepted.review["actorId"]) },
          scope,
          collection,
          bindingId,
          "review",
          now
        );
        return ctx.hash(accepted.review);
      };
      const bindingReviewHash = await checkBindingReview(at);
      finalChecks.push(async (now) => {
        if ((await checkBindingReview(now)) !== bindingReviewHash)
          return fail("stale");
        return;
      });
      const binding = (
        await original(
          vertexQualifiedObjectKey(scope, collection, "content", bindingHash),
          bindingHash
        )
      ).record;
      if (
        binding["format"] !==
          "vertex-reviewed-experiment-backtest-binding-v1" ||
        binding["experimentId"] !== experimentId ||
        binding["experimentHash"] !== experimentRef.artifactSha256 ||
        binding["runId"] !== plannedRun.artifactId ||
        binding["runHash"] !== plannedRun.artifactSha256 ||
        binding["executionAuthority"] !== "none" ||
        binding["simulatedCapitalEntersNav"] !== false ||
        binding["modelHash"] !== (await ctx.hash(model)) ||
        binding["publicationHash"] !== (await ctx.hash(publication)) ||
        binding["costModelHash"] !==
          (await ctx.hash(planned.record["transactionCosts"])) ||
        binding["plannedAt"] !== recipeRecord["plannedAt"]
      )
        fail("integrity");
      if (
        (await ctx.hash(binding["lineage"])) !== (await ctx.hash(lineage)) ||
        (await ctx.hash(binding["budget"])) !== (await ctx.hash(budget)) ||
        (await ctx.hash(binding["descriptor"])) !==
          (await ctx.hash(descriptor)) ||
        (await ctx.hash(binding["model"])) !== (await ctx.hash(model)) ||
        (await ctx.hash(binding["publication"])) !==
          (await ctx.hash(publication))
      )
        fail("integrity");
      const originalPublicationHash = experimentRow["record_hash"];
      finalChecks.push(async (now) => {
        if (time(now) < time(at)) fail("stale");
        const current = await one(
          tx,
          "vertex_worker_experiment_publications",
          scope,
          sql`collection_id = ${collection} and experiment_id = ${experimentId}`
        );
        if (
          !current ||
          current["record_hash"] !== originalPublicationHash ||
          current["artifact_id"] !== experimentRef.artifactId ||
          current["content_sha256"] !== experimentRef.artifactSha256
        )
          return fail("stale");
        return await experimentPublication(tx, principal, scope, current, now);
      });
      // Reconstructed from checked server records, never a request echo.
      experimentProof["experiment"] = {
        experimentId: identifier(experimentRow["experiment_id"]),
        artifact: {
          artifactId: identifier(experimentRow["artifact_id"]),
          artifactSha256: digestString(experimentRow["content_sha256"]),
        },
      };
    }
    const receipts = parentEvidence.filter(
      (item) =>
        item.ref.artifactId.startsWith("sandbox-receipt-evidence-") &&
        item.record["sourceLocator"] ===
          `sandbox-receipt-${item.record["contentHash"]}` &&
        object(item.record["sourceIdentity"])["sourceId"] ===
          item.record["sourceLocator"]
    );
    if (receipts.length !== 1) return fail("denied");
    const receiptEvidence = required(receipts[0], "receipts[0]");
    const receipt = {
      artifactId: identifier(receiptEvidence.record["sourceLocator"]),
      artifactSha256: digestString(receiptEvidence.record["contentHash"]),
    };
    const receiptOriginal = await sourceStage(
      receipt,
      collection,
      producerId,
      false
    );
    const receiptRecord = receiptOriginal.record;
    const isolationId = identifier(receiptRecord["isolationArtifactId"]);
    const isolationEvidence = parentEvidence.filter(
      (item) =>
        item.ref.artifactId ===
          object(resultRecord["sandbox"])["isolation_evidence_id"] &&
        isolationId === `sandbox-isolation-${item.record["contentHash"]}`
    );
    if (isolationEvidence.length !== 1 || parentEvidence.length !== 3)
      return fail("denied");
    const isolationWrapper = required(
      isolationEvidence[0],
      "isolationEvidence[0]"
    );
    const isolation = {
      artifactId: isolationId,
      artifactSha256: digestString(isolationWrapper.record["contentHash"]),
    };
    if (
      (await ctx.hash(resultRecord["evidenceDigests"])) !==
        (await ctx.hash([isolationWrapper.ref.artifactSha256])) ||
      object(resultRecord["sandbox"])["limits_enforced"] !== true ||
      object(resultRecord["sandbox"])["network_used"] !== false ||
      object(resultRecord["sandbox"])["execution_authority_used"] !== false
    )
      fail("integrity");
    // Wrapper identity binds the retained original isolation capture, not
    // merely result bytes that could recur with different provenance.
    const captureId = async (
      prefix: string,
      source: { artifactId: string; artifactSha256: string }
    ): Promise<string> => {
      return `${prefix}${await ctx.hash({ sourceArtifactId: source.artifactId, sourceContentSha256: source.artifactSha256, isolationEvidenceId: isolationWrapper.ref.artifactId, isolationEvidenceSha256: isolationWrapper.ref.artifactSha256 })}`;
    };
    if (
      resultEvidenceId !==
        (await captureId("backtest-results-evidence-", results)) ||
      receiptEvidence.ref.artifactId !==
        (await captureId("sandbox-receipt-evidence-", receipt))
    )
      fail("integrity");
    // Isolation originals are native protocol bytes, not canonical JSON.
    // Their exact hash is preserved; no reserialization or crypto claim.
    const isolationOriginal = await sourceStage(
      isolation,
      collection,
      producerId,
      false,
      false
    );
    if (
      receiptRecord["format"] !== "vertex-worker-observation-v1" ||
      receiptRecord["processExited"] !== true ||
      receiptRecord["cgroupEmpty"] !== true ||
      object(receiptRecord["observation"])["policy_digest"] !==
        descriptor["sandbox_policy_digest"] ||
      object(resultRecord["sandbox"])["policy_digest"] !==
        descriptor["sandbox_policy_digest"] ||
      (await ctx.hash(object(resultRecord["sandbox"])["budget"])) !==
        (await ctx.hash(budget)) ||
      (await ctx.hash(isolationWrapper.parents)) !==
        (await ctx.hash([resultEvidenceId])) ||
      (await ctx.hash([...receiptEvidence.parents].sort())) !==
        (await ctx.hash(
          [resultEvidenceId, isolationWrapper.ref.artifactId].sort()
        ))
    )
      fail("integrity");
    const observation = object(receiptRecord["observation"]);
    if (
      Object.keys(receiptRecord).sort().join(",") !==
        "cgroupEmpty,cpuMs,finishAttestationBase64,format,isolationArtifactId,memoryEvents,observation,outputSha256,peakMemoryBytes,processExited,startAttestationBase64,wallMs" ||
      Object.keys(isolationOriginal.record).sort().join(",") !==
        "bindingDigest,enforcement" ||
      (await ctx.hash(
        object(isolationOriginal.record["enforcement"])["parentObservation"]
      )) !== (await ctx.hash(observation))
    )
      fail("integrity");
    digestString(receiptRecord["outputSha256"]);
    digestString(isolationOriginal.record["bindingDigest"]);
    // Only byte/payload joins: historical HMAC keys are intentionally absent.
    for (const [phase, field] of [
      ["start", "startAttestationBase64"],
      ["finish", "finishAttestationBase64"],
    ] as const) {
      let proof: VertexRecord;
      let decodedPayload: VertexRecord;
      try {
        const proofBytes = decode(receiptRecord[field]);
        if (proofBytes.byteLength > 65_536) fail("invalid");
        proof = object(
          JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(proofBytes)
          )
        );
        if (Object.keys(proof).sort().join(",") !== "mac,payload")
          fail("integrity");
        digestString(proof["mac"]);
        const payloadBytes = decode(proof["payload"]);
        if (payloadBytes.byteLength > 60_000) fail("invalid");
        decodedPayload = object(
          JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(payloadBytes)
          )
        );
      } catch {
        return fail("integrity");
      }
      const expected = {
        phase,
        bindingDigest: isolationOriginal.record["bindingDigest"],
        enforcementDigest: isolation.artifactSha256,
        ...(phase === "finish"
          ? { outputDigest: receiptRecord["outputSha256"] }
          : {}),
      };
      if ((await ctx.hash(decodedPayload)) !== (await ctx.hash(expected)))
        fail("integrity");
    }
    if (
      isolationWrapper.ref.artifactId !==
        `isolation-${identifier(observation["session_id"])}` ||
      object(isolationWrapper.record["sourceIdentity"])["sourceId"] !==
        isolationWrapper.ref.artifactId ||
      observation["thread_profile"] !==
        "nautilus-rc5-glibc244-x86_64-2task-v1" ||
      (await ctx.hash(isolationOriginal.descriptor["lineageArtifactIds"])) !==
        (await ctx.hash(isolationWrapper.parents)) ||
      (await ctx.hash(receiptOriginal.descriptor["lineageArtifactIds"])) !==
        (await ctx.hash(receiptEvidence.parents))
    )
      fail("integrity");
    if (
      new Set([
        artifact.artifactId,
        plannedRun.artifactId,
        results.artifactId,
        recipe.artifactId,
        receipt.artifactId,
        isolation.artifactId,
        ...parentEvidence.map((item) => item.ref.artifactId),
      ]).size !== 9
    )
      fail("integrity");
    return {
      output: {
        jobId: producerId,
        collectionId: collection,
        artifact: root.ref,
        plannedRun: planned.ref,
        results: {
          artifactId: identifier(root.record["resultsRef"]),
          artifactSha256: digestString(resultEvidence.record["contentHash"]),
        },
        recipe: recipeRef({
          artifactId: payload.record["recipeArtifactId"],
          sha256: payload.record["recipeSha256"],
        }),
        receipt,
        isolation,
        ...experimentProof,
        contentBase64: canonicalBase64(root.bytes),
        contentSha256: root.ref.artifactSha256,
        canonicalSha256: root.ref.artifactSha256,
        contentType: "application/json",
      },
      strategy: strategyRef,
      producerPrincipalId: string(producerLease["researchPrincipalId"]),
      selection: selected,
      modeledOutcome,
    };
  };
  return {
    parse,
    boundContext,
    currentRights,
    objectRead,
    experimentPublication,
    experimentDependency,
    experimentSourcePins,
    experimentSources,
    staged,
    historicalDataset,
    readBacktestRunProof,
  };
};
