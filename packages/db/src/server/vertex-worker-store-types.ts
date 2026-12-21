// What: Public dispatch and option types for the Vertex worker store.
// Used by: packages/db/src/server/vertex-worker-store.ts, packages/db/src/server/vertex-worker-backtest-read-proof.ts.
import type { VertexObjectCapabilities } from "@darkfactory/storage";
import type { Transaction } from "./client.ts";
import type { VertexStoreOptions } from "./vertex-persistence-core.ts";
import type {
  VertexPrincipal,
  VertexRecord,
  VertexScope,
} from "./vertex-ports.ts";
import type { ResearchChatOutputPort } from "./vertex-research-chat-output-ports.ts";
import type { ResearchChatWorkerOperations } from "./vertex-research-chat-worker-store.ts";
import type { WorkerServiceIdentity } from "./vertex-worker-credentials.ts";

export type WorkerDispatchBinding = Readonly<{
  kind:
    | "research-run"
    | "dataset-ingest"
    | "knowledge-import"
    | "backtest"
    | "paper-simulation"
    | "native-bootstrap";
  researchPrincipalId: string;
  payloadArtifactId: string;
  payloadSha256: string;
  policySelectionId: string;
  policySelectionSha256: string;
  deadlineAt: string;
  workerInstanceId: string;
}>;

export type WorkerPayloadPreparation = Readonly<{
  researchPrincipalId: string;
  artifactId: string;
  sha256: string;
  bytes: Uint8Array;
  rightsPolicyId: string;
  rightsVersion: string;
}>;

export type VertexWorkerOptions = VertexStoreOptions &
  Readonly<{
    // The API injects the actual VERTEX_WORKER_CONTRACT_SCHEMAS parser. No DTO clone.
    validateWorker: (
      name: string,
      value: unknown
    ) => VertexRecord | Promise<VertexRecord>;
    objectCapabilities: (scope: VertexScope) => VertexObjectCapabilities;
    authorizeGrantAdministration: (
      context: unknown,
      action: "issue" | "revoke",
      scope: VertexScope,
      grantId: string,
      details: Readonly<{
        grant: VertexRecord;
        credentialDigest: string;
        recordSha256: string;
        previousRecordSha256: string | null;
        authorizationSha256: string;
        tx: Transaction;
      }>
    ) => Promise<boolean>;
    // Transaction-bound exact selection materialization, never an alias/read-only history lookup.
    policySelection: (
      tx: Transaction,
      principal: VertexPrincipal,
      lookup: Readonly<{
        accountAlias: string;
        environment: string;
        selectionId: string;
        selectionSha256: string;
      }>,
      consumerServiceId: string,
      holderId: string
    ) => Promise<VertexRecord>;
    pinPolicySelection: (
      tx: Transaction,
      principal: VertexPrincipal,
      lookup: Readonly<{
        accountAlias: string;
        environment: string;
        selectionId: string;
        selectionSha256: string;
      }>,
      consumerServiceId: string,
      holderId: string
    ) => Promise<void>;
    authorizeBootstrapEnqueue: (
      context: unknown,
      tx: Transaction,
      scope: VertexScope,
      command: VertexRecord
    ) => Promise<boolean>;
    authorizeNativeBootstrap: (
      tx: Transaction,
      principal: VertexPrincipal,
      scope: VertexScope,
      command: VertexRecord
    ) => Promise<boolean>;
    modelUse: (
      tx: Transaction,
      principal: VertexPrincipal,
      request: VertexRecord,
      at: string,
      governedInput?: Uint8Array
    ) => Promise<VertexRecord>;
    chatWorker?: ResearchChatWorkerOperations;
    chatOutput?: ResearchChatOutputPort;
    chatModelPrivacyReview?: (
      tx: Transaction,
      operation: "prepareModelPrivacyReview" | "readModelPrivacyReview",
      request: VertexRecord,
      at: string,
      governedInput: Uint8Array
    ) => Promise<VertexRecord>;
    epochTransition: (
      tx: Transaction,
      principal: VertexPrincipal,
      scope: VertexScope,
      transition: VertexRecord,
      at: string
    ) => Promise<VertexRecord>;
    nativeProjectionPrincipal: (
      tx: Transaction,
      identity: WorkerServiceIdentity,
      lease: VertexRecord,
      operation: string,
      projection: VertexRecord
    ) => Promise<VertexPrincipal>;
    nativeOutboxReplay: (
      tx: Transaction,
      principal: VertexPrincipal,
      scope: VertexScope,
      replay: VertexRecord,
      at: string
    ) => Promise<VertexRecord>;
  }>;
