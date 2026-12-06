import { describe, expect, it } from "vitest";
import {
  VERTEX_RESEARCH_CHAT_EXECUTION_SCHEMAS,
  VertexResearchChatApproveInputSchema,
  VertexResearchChatInputPolicyV1Schema,
  VertexResearchChatNativeEvidenceConfigurationV1Schema,
  VertexResearchChatPlanInputSchema,
  VertexResearchChatPlanV1Schema,
  VertexResearchChatStorageEvidenceV1Schema,
  VertexResearchChatStorageReviewInputSchema,
} from "./vertex-research-chat-execution.ts";

const sha = "a".repeat(64);
const request = {
  accountAlias: "fixture",
  contextStartSequence: "1",
  environment: "research",
  idempotencyKey: "fixture-response",
  parentMessageId: "message-fixture",
  participantId: "jan-smolen",
  retrievalQuery: "SYNTHETIC literal query",
  snapshotRevision: "2",
  threadId: "chat-fixture",
};
const evidence = {
  artifactId: "storage-report",
  artifactSha256: sha,
  contractName: "ResearchChatStorageEvidence",
  schemaVersion: "1.0.0",
};
const inputPolicy = {
  endpointPolicySha256: { "model-completion": sha, "model-tokenize": sha },
  modelDescriptor: { ...evidence, artifactId: "synthetic-descriptor" },
  modelDescriptorSha256: sha,
  modelPolicy: { ...evidence, artifactId: "synthetic-model-policy" },
  modelPolicySha256: sha,
};
const descriptivePlan = () => {
  const { retrievalQuery: omittedQuery, ...origin } = request;
  return {
    ...origin,
    advisoryMaximumBytes: 1000,
    backendDeploymentId: "synthetic-backend",
    capabilityReferenceId: "synthetic-capability",
    collectionId: "synthetic-collection",
    completionInput: { byteLength: 1, sha256: sha },
    context: { byteLength: 1, sha256: sha },
    executionAuthorized: false,
    expiresAt: "2026-09-26T00:00:00Z",
    format: "vertex-research-chat-plan-v1",
    inputPolicy,
    ownerActorId: "synthetic-owner",
    participantConfiguration: evidence,
    planId: "synthetic-plan",
    plannedAt: "2026-09-25T00:00:00Z",
    planSha256: sha,
    provider: {
      completionEndpoint: evidence,
      maximumCostUsd: "1",
      maximumInputTokens: 1000,
      maximumOutputTokens: 100,
      modelVersion: "synthetic-model",
      providerId: "synthetic-provider",
      servedModel: "synthetic-model",
      tokenizeEndpoint: evidence,
      tokenizerArtifact: evidence,
    },
    requestSha256: sha,
    responseRequestId: "synthetic-response",
    retentionArtifact: evidence,
    retentionSha256: sha,
    reviewPins: [
      {
        artifactId: "synthetic-evidence-artifact",
        artifactSha256: sha,
        collectionId: "synthetic-collection",
        evidenceId: "synthetic-evidence",
        reviewId: "synthetic-review",
        reviewVersion: "1.0.0",
        rightsPolicyId: "synthetic-rights",
        rightsVersion: "1.0.0",
      },
    ],
    runId: "synthetic-run",
    schemaVersion: "1.0.0",
    selectionId: "synthetic-selection",
    selectionSha256: sha,
    snapshotId: "synthetic-snapshot",
    storageEvidence: evidence,
    storageProfileSha256: sha,
    taskContract: "synthetic-task",
    tokenizeInput: { byteLength: 1, sha256: sha },
    traceId: "synthetic-trace",
  };
};
describe("private one-expert governance contracts", () => {
  it("requires full immutable policy binding on a descriptive plan, not caller-supplied authority", () => {
    const plan = descriptivePlan();
    expect(VertexResearchChatPlanV1Schema.parse(plan)).toEqual(plan);
    const { inputPolicy: ignored, ...missing } = plan;
    expect(VertexResearchChatPlanV1Schema.safeParse(missing).success).toBe(
      false
    );
    for (const key of Object.keys(inputPolicy)) {
      const changed: Record<string, unknown> = { ...inputPolicy };
      delete changed[key];
      expect(
        VertexResearchChatPlanV1Schema.safeParse({
          ...plan,
          inputPolicy: changed,
        }).success
      ).toBe(false);
    }
    for (const operation of ["model-tokenize", "model-completion"]) {
      const changed: Record<string, unknown> = {
        ...inputPolicy.endpointPolicySha256,
      };
      delete changed[operation];
      expect(
        VertexResearchChatInputPolicyV1Schema.safeParse({
          ...inputPolicy,
          endpointPolicySha256: changed,
        }).success
      ).toBe(false);
    }
    expect(
      VertexResearchChatInputPolicyV1Schema.safeParse({
        ...inputPolicy,
        authorized: true,
      }).success
    ).toBe(false);
    expect(
      VertexResearchChatInputPolicyV1Schema.safeParse({
        ...inputPolicy,
        modelPolicySha256: "partial-or-boolean",
      }).success
    ).toBe(false);
    expect(
      VertexResearchChatInputPolicyV1Schema.safeParse({
        ...inputPolicy,
        modelDescriptor: {
          ...inputPolicy.modelDescriptor,
          content: "copied text",
        },
      }).success
    ).toBe(false);
    expect(
      VertexResearchChatInputPolicyV1Schema.safeParse({
        ...inputPolicy,
        endpointPolicySha256: {
          ...inputPolicy.endpointPolicySha256,
          "other-operation": sha,
        },
      }).success
    ).toBe(false);
    const parsed = VertexResearchChatPlanV1Schema.parse(plan);
    expect(Object.isFrozen(parsed.inputPolicy)).toBe(true);
    expect(Object.isFrozen(parsed.inputPolicy.modelDescriptor)).toBe(true);
    expect(Object.isFrozen(parsed.inputPolicy.endpointPolicySha256)).toBe(true);
    expect(
      VertexResearchChatPlanInputSchema.safeParse({ ...request, inputPolicy })
        .success
    ).toBe(false);
    expect(
      VertexResearchChatApproveInputSchema.safeParse({
        inputPolicy,
        planId: plan.planId,
        planSha256: sha,
        request,
      }).success
    ).toBe(false);
    return expect(
      VertexResearchChatApproveInputSchema.safeParse({
        planId: plan.planId,
        planSha256: sha,
        request: { ...request, inputPolicy },
      }).success
    ).toBe(false);
  });
  it("preserves the exact inert approval echo, without normalizing query bytes", () => {
    const value = {
      planId: "plan-fixture",
      planSha256: sha,
      request: { ...request, retrievalQuery: "  SYNTHETIC literal query  " },
    };
    expect(VertexResearchChatApproveInputSchema.parse(value)).toEqual(value);
    expect(
      VertexResearchChatApproveInputSchema.safeParse({
        ...value,
        authorized: true,
      }).success
    ).toBe(false);
    return expect(
      VertexResearchChatApproveInputSchema.safeParse({
        ...value,
        request: { ...request, modelVersion: "injected" },
      }).success
    ).toBe(false);
  });
  it("requires request-specific plan and all fixed copy operations for storage review", () => {
    const value = {
      accountAlias: "fixture",
      allowedCopyOperations: ["create", "inspect", "read", "fence"],
      decision: "accepted",
      environment: "research",
      evidence,
      expectedReviewId: null,
      expiresAt: "2026-09-26T00:00:00Z",
      idempotencyKey: "review-fixture",
      planId: "plan-fixture",
      planSha256: sha,
      responseRequestId: "response-fixture",
    };
    expect(VertexResearchChatStorageReviewInputSchema.parse(value)).toEqual(
      value
    );
    const { planSha256: ignored, ...transferable } = value;
    expect(
      VertexResearchChatStorageReviewInputSchema.safeParse(transferable).success
    ).toBe(false);
    expect(
      VertexResearchChatStorageReviewInputSchema.safeParse({
        ...value,
        allowedCopyOperations: ["create", "read"],
      }).success
    ).toBe(false);
    return expect(
      VertexResearchChatStorageReviewInputSchema.safeParse({
        ...value,
        actorId: "claimed-reviewer",
      }).success
    ).toBe(false);
  });
  it("does not accept canary success or an owner boolean as technical evidence", () => {
    return expect(
      VertexResearchChatStorageEvidenceV1Schema.safeParse({
        canaryPassed: true,
        qualified: true,
        schemaVersion: "1.0.0",
      }).success
    ).toBe(false);
  });
  it("rejects accessors before executing them", () => {
    let invoked = false;
    const value = Object.defineProperty({}, "request", {
      enumerable: true,
      get: () => {
        invoked = true;
        return request;
      },
    });
    expect(VertexResearchChatApproveInputSchema.safeParse(value).success).toBe(
      false
    );
    return expect(invoked).toBe(false);
  });
});

describe("native-evidence first-mate configuration", () => {
  const plan = descriptivePlan();
  const configuration = {
    accountAlias: "fixture",
    advisoryMaximumBytes: 1000,
    budgets: {
      attemptCostUsd: "1",
      attemptTokens: 1000,
      completionCostUsd: "0.9",
      requestCostUsd: "1",
      requestTokens: 1000,
      tokenizeCostUsd: "0.1",
    },
    collectionId: plan.collectionId,
    environment: "research",
    expiresAt: "2026-09-26T00:00:00Z",
    format: "vertex-research-chat-native-evidence-configuration-v1",
    modelPolicy: inputPolicy.modelPolicy,
    nativeEvidence: {
      aggregateCostUsd: "0.22",
      aggregateTokens: 768,
      derivationProfile: "reviewed-evidence-single-projection-v1",
      maximumCalls: 1,
      maximumIntermediateBytes: 262_144,
      nativeCapability: { ...evidence, artifactId: "synthetic-capability" },
      operationCeilings: ([1, 2] as const).flatMap((phaseOrdinal) => [
        {
          maximumCostUsd: "0.01",
          maximumInputTokens: 100,
          maximumOutputTokens: 0,
          operation: "model-tokenize",
          phaseOrdinal,
        },
        {
          maximumCostUsd: "0.1",
          maximumInputTokens: 100,
          maximumOutputTokens: 50,
          operation: "model-completion",
          phaseOrdinal,
        },
      ]),
      phaseCount: 2,
      profile: "first-mate-read-reviewed-evidence-v1",
      serializerProfile: "agno-1.7.12-openai-1.93.0-native-single-invoke-v1",
      toolName: "read_reviewed_evidence",
    },
    participantId: "first-mate",
    participantLabel: "First Mate",
    personaText: "Synthetic persona",
    provider: plan.provider,
    reviewPins: plan.reviewPins,
    schemaVersion: "1.0.0",
    snapshotId: plan.snapshotId,
    taskContract: plan.taskContract,
  };
  const [pin] = plan.reviewPins;

  it("accepts one collection of unique review pins under a bounded provider", () => {
    return expect(
      VertexResearchChatNativeEvidenceConfigurationV1Schema.parse(configuration)
    ).toEqual(configuration);
  });

  it("rejects duplicate review pins, foreign collections and unbounded output", () => {
    const parses = (value: unknown): boolean =>
      VertexResearchChatNativeEvidenceConfigurationV1Schema.safeParse(value)
        .success;
    expect(parses({ ...configuration, reviewPins: [pin, { ...pin }] })).toBe(
      false
    );
    expect(
      parses({
        ...configuration,
        reviewPins: [{ ...pin, collectionId: "foreign-collection" }],
      })
    ).toBe(false);
    return expect(
      parses({
        ...configuration,
        provider: { ...plan.provider, maximumOutputTokens: 1000 },
      })
    ).toBe(false);
  });

  it("validates participant configuration and delivery sequence invariants", () => {
    const { nativeEvidence: _omitted, ...participantConfig } = configuration;
    const baseConfig = {
      ...participantConfig,
      format: "vertex-research-chat-first-mate-configuration-v1" as const,
      mode: "single-turn-advisory" as const,
    };
    expect(
      VERTEX_RESEARCH_CHAT_EXECUTION_SCHEMAS.configuration.safeParse(baseConfig)
        .success
    ).toBe(true);
    expect(
      VERTEX_RESEARCH_CHAT_EXECUTION_SCHEMAS.configuration.safeParse({
        ...baseConfig,
        reviewPins: [pin, { ...pin }],
      }).success
    ).toBe(false);
    expect(
      VERTEX_RESEARCH_CHAT_EXECUTION_SCHEMAS.configuration.safeParse({
        ...baseConfig,
        reviewPins: [{ ...pin, collectionId: "foreign-collection" }],
      }).success
    ).toBe(false);
    const { mode: _firstMateMode, ...expertBase } = participantConfig;
    const expertConfig = {
      ...expertBase,
      format: "vertex-research-chat-expert-configuration-v1" as const,
      participantId: "analyst-1",
    };
    expect(
      VERTEX_RESEARCH_CHAT_EXECUTION_SCHEMAS.configuration.safeParse(
        expertConfig
      ).success
    ).toBe(true);
    expect(
      VERTEX_RESEARCH_CHAT_EXECUTION_SCHEMAS.configuration.safeParse({
        ...expertConfig,
        participantId: "first-mate",
      }).success
    ).toBe(false);
    expect(
      VERTEX_RESEARCH_CHAT_EXECUTION_SCHEMAS.configuration.safeParse({
        ...expertConfig,
        provider: { ...plan.provider, maximumOutputTokens: 1000 },
      }).success
    ).toBe(false);
    expect(
      VERTEX_RESEARCH_CHAT_EXECUTION_SCHEMAS.configuration.safeParse({
        ...expertConfig,
        reviewPins: [pin, { ...pin }],
      }).success
    ).toBe(false);
    expect(
      VERTEX_RESEARCH_CHAT_EXECUTION_SCHEMAS.configuration.safeParse({
        ...expertConfig,
        reviewPins: [{ ...pin, collectionId: "foreign-collection" }],
      }).success
    ).toBe(false);

    const delivery = {
      accountAlias: "fixture",
      environment: "research" as const,
      executionAuthorized: false as const,
      jobId: "job-1",
      messageId: "msg-1",
      planSha256: sha,
      projectionSha256: sha,
      recordedAt: "2026-09-25T00:00:00Z",
      responseRequestId: "req-1",
      runId: "run-1",
      schemaVersion: "1.0.0" as const,
      sequence: "1",
      threadId: "chat-fixture",
      threadRevision: "2",
    };
    expect(
      VERTEX_RESEARCH_CHAT_EXECUTION_SCHEMAS.delivery.safeParse(delivery)
        .success
    ).toBe(true);
    expect(
      VERTEX_RESEARCH_CHAT_EXECUTION_SCHEMAS.delivery.safeParse({
        ...delivery,
        threadRevision: "9",
      }).success
    ).toBe(false);
  });
});
