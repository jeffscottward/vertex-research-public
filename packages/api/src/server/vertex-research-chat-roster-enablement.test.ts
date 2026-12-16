import { describe, expect, it } from "vitest";
import { scaledTimeout } from "../../../../scripts/lib/test-timeout-scale.ts";
import { getResearchChatRoster } from "./vertex-research-chat.ts";
import {
  owner,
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
    },
    TIMEOUT
  );
});
