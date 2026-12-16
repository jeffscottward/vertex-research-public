import {
  createPersistenceContext,
  createResearchChatExecutionOperations,
} from "@darkfactory/db/server/vertex-research-chat-runtime";
import { hashArtifact } from "@darkfactory/shared/vertex";
import { describe, expect, it } from "vitest";
import { scaledTimeout } from "../../../../scripts/lib/test-timeout-scale.ts";
import { vertexPersistenceBoundary } from "./vertex-experience-adapter.ts";
import { getResearchChatRoster } from "./vertex-research-chat.ts";
import {
  BEFORE,
  LATER,
  owner,
  reviewer,
  scope,
} from "./vertex-research-chat-execution-runtime.test-support.ts";
import { createVertexResearchChatExecutionRuntime } from "./vertex-research-chat-execution-runtime.ts";
import { chatWorkerFixture } from "./vertex-research-chat-worker-runtime.test-support.ts";

const TIMEOUT = scaledTimeout(120_000);

describe("Research Chat roster enablement", () => {
  it(
    "marks an expert ready with deterministic reviewed corpus pins when governed config and reviewPins verify, and fails closed on duplicates or invalid config",
    async () => {
      const f = await chatWorkerFixture({
        admissionPath: "conversation",
        participantId: "jan-smolen",
      });
      const roster = await getResearchChatRoster(
        {
          authorization: f.authorization,
          clock: f.runtimeOptions.clock,
          store: f.store,
        },
        { role: "member", status: "active", userId: owner.actorId },
        scope,
        f.runtime.conversation
      );
      const jan = roster.participants.find(
        (entry) => entry.participantId === "jan-smolen"
      );
      expect(jan).toMatchObject({
        availability: "ready",
        corpus: {
          collectionId: f.config.value["collectionId"],
          status: "reviewed",
        },
        kind: "expert",
        participantId: "jan-smolen",
        reasonCodes: [],
      });
      expect(jan?.corpus.snapshotSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(jan?.corpus.reviewId).toBeTruthy();

      // Unconfigured experts remain unavailable (fail-closed)
      const imre = roster.participants.find(
        (entry) => entry.participantId === "imre-gams"
      );
      expect(imre).toMatchObject({
        availability: "unavailable",
        corpus: {
          collectionId: null,
          reviewId: null,
          snapshotSha256: null,
          status: "incomplete",
        },
        reasonCodes: ["corpus-not-qualified"],
      });

      // Duplicate participantId in options.experts fails closed
      const duplicatedRuntime = createVertexResearchChatExecutionRuntime({
        ...f.runtimeOptions,
        db: f.db,
        experts: [
          { artifact: f.config.pin, participantId: "jan-smolen" },
          { artifact: f.config.pin, participantId: "jan-smolen" },
        ],
      });
      const dupRoster = await getResearchChatRoster(
        {
          authorization: f.authorization,
          clock: f.runtimeOptions.clock,
          store: f.store,
        },
        { role: "member", status: "active", userId: owner.actorId },
        scope,
        duplicatedRuntime.conversation
      );
      expect(
        dupRoster.participants.find(
          (entry) => entry.participantId === "jan-smolen"
        )
      ).toMatchObject({
        availability: "unavailable",
        reasonCodes: ["corpus-not-qualified"],
      });

      // Empty experts list keeps all experts unavailable
      const emptyExpertsRuntime = createVertexResearchChatExecutionRuntime({
        ...f.runtimeOptions,
        db: f.db,
        experts: [],
      });
      const emptyRoster = await getResearchChatRoster(
        {
          authorization: f.authorization,
          clock: f.runtimeOptions.clock,
          store: f.store,
        },
        { role: "member", status: "active", userId: owner.actorId },
        scope,
        emptyExpertsRuntime.conversation
      );
      expect(
        emptyRoster.participants
          .filter((entry) => entry.kind === "expert")
          .every((entry) => entry.availability === "unavailable")
      ).toBe(true);

      // Mismatched participantId in expert config fails closed via per-expert catch
      const mismatchedRuntime = createVertexResearchChatExecutionRuntime({
        ...f.runtimeOptions,
        db: f.db,
        experts: [{ artifact: f.config.pin, participantId: "imre-gams" }],
      });
      const mismatchedRoster = await getResearchChatRoster(
        {
          authorization: f.authorization,
          clock: f.runtimeOptions.clock,
          store: f.store,
        },
        { role: "member", status: "active", userId: owner.actorId },
        scope,
        mismatchedRuntime.conversation
      );
      expect(
        mismatchedRoster.participants.find(
          (entry) => entry.participantId === "imre-gams"
        )
      ).toMatchObject({
        availability: "unavailable",
        reasonCodes: ["corpus-not-qualified"],
      });

      // Expired policy selection fails closed for all experts
      let runtimeNow = f.runtimeOptions.clock.now();
      const badSelectionRuntime = createVertexResearchChatExecutionRuntime({
        ...f.runtimeOptions,
        clock: { now: () => runtimeNow },
        db: f.db,
      });
      runtimeNow = "2099-01-01T00:00:00.000Z";
      const badSelectionRoster = await getResearchChatRoster(
        {
          authorization: f.authorization,
          clock: f.runtimeOptions.clock,
          store: f.store,
        },
        { role: "member", status: "active", userId: owner.actorId },
        scope,
        badSelectionRuntime.conversation
      );
      expect(
        badSelectionRoster.participants.find(
          (entry) => entry.participantId === "jan-smolen"
        )
      ).toMatchObject({
        availability: "unavailable",
        reasonCodes: ["corpus-not-qualified"],
      });

      // Missing conversation runtime keeps all experts unavailable
      const noRuntimeRoster = await getResearchChatRoster(
        {
          authorization: f.authorization,
          clock: f.runtimeOptions.clock,
          store: f.store,
        },
        { role: "member", status: "active", userId: owner.actorId },
        scope
      );
      expect(
        noRuntimeRoster.participants
          .filter((entry) => entry.kind === "expert")
          .every((entry) => entry.availability === "unavailable")
      ).toBe(true);

      // Non-research scope fails closed immediately
      const paperAvail =
        await f.runtime.conversation.readExpertRosterAvailability(owner, {
          accountAlias: scope.accountAlias,
          environment: "paper",
        });
      expect(paperAvail["jan-smolen"]).toMatchObject({
        availability: "unavailable",
        reasonCodes: ["corpus-not-qualified"],
      });

      // first-mate listed as an expert fails closed
      const firstMateAsExpert = createVertexResearchChatExecutionRuntime({
        ...f.runtimeOptions,
        db: f.db,
        experts: [{ artifact: f.config.pin, participantId: "first-mate" }],
      });
      const firstMateAvail =
        await firstMateAsExpert.conversation.readExpertRosterAvailability(
          owner,
          scope
        );
      expect(firstMateAvail["first-mate"]).toMatchObject({
        availability: "unavailable",
        reasonCodes: ["corpus-not-qualified"],
      });

      // Duplicate evidenceId and mismatched pin artifactId both fail closed
      const basePins = f.config.value["reviewPins"] as readonly Record<
        string,
        unknown
      >[];
      const pin0 = basePins[0]!;
      const dupPinConfig = await f.artifact(
        "expert-config-dup-pin",
        {
          ...f.config.value,
          reviewPins: [pin0, pin0],
        },
        "ResearchChatExpertConfiguration"
      );
      const badPinConfig = await f.artifact(
        "expert-config-bad-pin",
        {
          ...f.config.value,
          participantId: "imre-gams",
          reviewPins: [{ ...pin0, artifactId: "wrong-evidence-artifact" }],
        },
        "ResearchChatExpertConfiguration"
      );
      const invalidPinsRuntime = createVertexResearchChatExecutionRuntime({
        ...f.runtimeOptions,
        db: f.db,
        experts: [
          { artifact: dupPinConfig.pin, participantId: "jan-smolen" },
          { artifact: badPinConfig.pin, participantId: "imre-gams" },
        ],
      });
      const invalidPinsAvail =
        await invalidPinsRuntime.conversation.readExpertRosterAvailability(
          owner,
          scope
        );
      expect(invalidPinsAvail["jan-smolen"]?.availability).toBe("unavailable");
      expect(invalidPinsAvail["imre-gams"]?.availability).toBe("unavailable");

      // Multi-pin sorting (both orders) + configExpiresAt < selectionExpiresAt and > selectionExpiresAt
      const secondEvidencePayload = {
        ...f.corpus.value,
        evidenceId: "evidence-0",
      };
      const secondEvidence = await f.artifact(
        "corpus-evidence-0",
        secondEvidencePayload,
        "ResearchEvidence",
        "corpus"
      );
      const baseRecordRow = f
        .table("vertex_records")
        .find(
          (row) =>
            row["contract_name"] === "ResearchEvidence" &&
            row["record_id"] === "evidence"
        )!;
      f.table("vertex_records").push({
        ...baseRecordRow,
        artifact_id: secondEvidence.pin.artifactId,
        artifact_sha256: secondEvidence.pin.artifactSha256,
        payload: secondEvidencePayload,
        record_hash: await hashArtifact(secondEvidencePayload),
        record_id: "evidence-0",
      });
      const baseClaimRow = f.table("vertex_claim_evidence")[0]!;
      f.table("vertex_claim_evidence").push({
        ...baseClaimRow,
        artifact_id: secondEvidence.pin.artifactId,
        evidence_id: "evidence-0",
      });
      await f.grant(
        reviewer.actorId,
        secondEvidence.pin.artifactId,
        ["review"],
        "corpus"
      );
      await f.grant(
        reviewer.actorId,
        secondEvidence.pin.artifactId,
        ["review"],
        null
      );
      const secondReviewCommand = {
        ...scope,
        artifactId: secondEvidence.pin.artifactId,
        artifactSha256: secondEvidence.pin.artifactSha256,
        decision: "accepted",
        expectedReviewId: null,
        idempotencyKey: "corpus-review-0",
        purpose: "research",
        strategyVersion: f.corpusReview.strategyVersion,
      };
      const secondRequestHash = await hashArtifact({
        actorId: reviewer.actorId,
        input: secondReviewCommand,
        kind: "review",
      });
      const secondReview = {
        ...f.corpusReview,
        artifactId: secondEvidence.pin.artifactId,
        artifactSha256: secondEvidence.pin.artifactSha256,
        reviewId: `review-${secondRequestHash}`,
        reviewVersion: "12.34.5",
      };
      const baseReviewRow = f.table("vertex_reviews")[0]!;
      f.table("vertex_reviews").push({
        ...baseReviewRow,
        artifact_id: secondEvidence.pin.artifactId,
        artifact_sha256: secondEvidence.pin.artifactSha256,
        payload: secondReview,
        record_hash: await hashArtifact(secondReview),
        review_id: secondReview.reviewId,
        review_version: secondReview.reviewVersion,
      });
      const baseLinkRow = f.table("vertex_reviewed_artifact_links")[0]!;
      f.table("vertex_reviewed_artifact_links").push({
        ...baseLinkRow,
        artifact_id: secondEvidence.pin.artifactId,
        artifact_sha256: secondEvidence.pin.artifactSha256,
        review_id: secondReview.reviewId,
      });
      await f.grant(owner.actorId, "evidence-0", ["read"], "corpus");
      await f.grant(owner.actorId, secondReview.reviewId, ["read"], "corpus");
      const pinEarlier = {
        artifactId: secondEvidence.pin.artifactId,
        artifactSha256: secondEvidence.pin.artifactSha256,
        collectionId: "corpus",
        evidenceId: "evidence-0",
        reviewId: secondReview.reviewId,
        reviewVersion: secondReview.reviewVersion,
        rightsPolicyId: pin0["rightsPolicyId"],
        rightsVersion: pin0["rightsVersion"],
      };
      const multiPinEarlyConfig = await f.artifact(
        "expert-config-multi-early",
        {
          ...f.config.value,
          expiresAt: LATER,
          participantId: "jan-smolen",
          reviewPins: [pin0, pinEarlier],
        },
        "ResearchChatExpertConfiguration"
      );
      const multiPinLateConfig = await f.artifact(
        "expert-config-multi-late",
        {
          ...f.config.value,
          expiresAt: "2026-09-24T14:00:00.000000001Z",
          participantId: "imre-gams",
          reviewPins: [pinEarlier, pin0],
        },
        "ResearchChatExpertConfiguration"
      );
      const multiPinRuntime = createVertexResearchChatExecutionRuntime({
        ...f.runtimeOptions,
        db: f.db,
        experts: [
          { artifact: multiPinEarlyConfig.pin, participantId: "jan-smolen" },
          { artifact: multiPinLateConfig.pin, participantId: "imre-gams" },
        ],
      });
      const multiPinAvail =
        await multiPinRuntime.conversation.readExpertRosterAvailability(
          owner,
          scope
        );
      expect(multiPinAvail["jan-smolen"]?.availability).toBe("ready");
      expect(multiPinAvail["imre-gams"]?.availability).toBe("ready");
      // Deterministic snapshot hash regardless of pin ordering
      expect(multiPinAvail["jan-smolen"]?.corpus.snapshotSha256).toBe(
        multiPinAvail["imre-gams"]?.corpus.snapshotSha256
      );
      const expectedFirstReviewId = [
        f.corpusReview.reviewId,
        secondReview.reviewId,
      ].sort()[0];
      expect(multiPinAvail["jan-smolen"]?.corpus.reviewId).toBe(
        expectedFirstReviewId
      );

      // Tampered evidence payload fails closed on integrity hash check
      const targetRow = f
        .table("vertex_records")
        .find(
          (row) =>
            row["contract_name"] === "ResearchEvidence" &&
            row["record_id"] === "evidence-0"
        );
      if (targetRow) {
        const tamperedPayload = {
          ...(targetRow["payload"] as Record<string, unknown>),
          tampered: true,
        };
        targetRow["payload"] = tamperedPayload;
        targetRow["record_hash"] = await hashArtifact(tamperedPayload);
      }
      const tamperedAvail =
        await multiPinRuntime.conversation.readExpertRosterAvailability(
          owner,
          scope
        );
      expect(tamperedAvail["jan-smolen"]?.availability).toBe("unavailable");

      // Direct execution store selection mismatch hits fail("denied")
      const baseCtx = createPersistenceContext(f.db, {
        authorization: f.authorization,
        boundary: vertexPersistenceBoundary,
        clock: f.runtimeOptions.clock,
        maxProjectionAgeMs: f.runtimeOptions.maxProjectionAgeMs,
      });
      const mismatchedSelectionStore = createResearchChatExecutionOperations(
        baseCtx,
        {
          experts: [{ artifact: f.config.pin, participantId: "jan-smolen" }],
          readSelection: async () => ({
            accountAlias: "other-alias",
            environment: "research",
            expiresAt: LATER,
            issuedAt: BEFORE,
            research: {},
          }),
          validate: async (_kind: string, value: unknown) =>
            value as Record<string, unknown>,
        } as unknown as Parameters<
          typeof createResearchChatExecutionOperations
        >[1]
      );
      const mismatchSelectionAvail =
        await mismatchedSelectionStore.readExpertRosterAvailability(
          owner,
          scope
        );
      expect(mismatchSelectionAvail["jan-smolen"]?.availability).toBe(
        "unavailable"
      );

      // Direct execution store wrong-collection pin & bad-artifact pin hit fail("denied") inside verifyExpertForRoster
      const directPinStore = createResearchChatExecutionOperations(baseCtx, {
        experts: [
          { artifact: f.config.pin, participantId: "jan-smolen" },
          { artifact: badPinConfig.pin, participantId: "imre-gams" },
        ],
        readSelection: async () =>
          f.selection as unknown as Record<string, unknown>,
        validate: async (_kind: string, value: unknown) => {
          const record = value as Record<string, unknown>;
          if (record["participantId"] === "jan-smolen") {
            return {
              ...record,
              reviewPins: [{ ...pin0, collectionId: "other-collection" }],
            };
          }
          return record;
        },
      } as unknown as Parameters<
        typeof createResearchChatExecutionOperations
      >[1]);
      const directPinAvail = await directPinStore.readExpertRosterAvailability(
        owner,
        scope
      );
      expect(directPinAvail["jan-smolen"]?.availability).toBe("unavailable");
      expect(directPinAvail["imre-gams"]?.availability).toBe("unavailable");
    },
    TIMEOUT
  );
});
