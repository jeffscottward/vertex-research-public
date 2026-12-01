"use client";

import {
  type ApiClient,
  createApiClient,
  type VertexViewerGrantIssueInput,
  type VertexViewerGrantIssueOutput,
  type VertexViewerGrantRevokeInput,
  type VertexViewerGrantRevokeOutput,
  type VertexViewerGrantsListOutput,
} from "@darkfactory/api";
export interface ViewerGrantsGateway {
  readonly list: () => Promise<VertexViewerGrantsListOutput>;
  readonly grant: (
    input: VertexViewerGrantIssueInput
  ) => Promise<VertexViewerGrantIssueOutput>;
  readonly revoke: (
    input: VertexViewerGrantRevokeInput
  ) => Promise<VertexViewerGrantRevokeOutput>;
}

export const createViewerGrantsGateway = (
  client: ApiClient
): ViewerGrantsGateway => ({
  list: () => client.vertex.viewerGrants.list({}),
  grant: (input) => client.vertex.viewerGrants.grant(input),
  revoke: (input) => client.vertex.viewerGrants.revoke(input),
});

export const createBrowserViewerGrantsGateway = (): ViewerGrantsGateway => {
  let gateway: ViewerGrantsGateway | undefined;
  const resolve = (): ViewerGrantsGateway => {
    gateway ??= createViewerGrantsGateway(
      createApiClient({ baseUrl: window.location.origin })
    );
    return gateway;
  };
  return {
    list: () => resolve().list(),
    grant: (input) => resolve().grant(input),
    revoke: (input) => resolve().revoke(input),
  };
};

const readErrorDetails = (
  error: unknown
): Readonly<{ code: string | null; safeMessage: string | null }> => {
  if (typeof error !== "object" || error === null) {
    return { code: null, safeMessage: null };
  }
  const rawMessage = Reflect.get(error, "message");
  const trimmed = typeof rawMessage === "string" ? rawMessage.trim() : "";
  const safeMessage =
    trimmed.length > 0 && trimmed.length <= 200 ? trimmed : null;
  const code = Reflect.get(error, "code");
  if (typeof code === "string") return { code, safeMessage };
  const data = Reflect.get(error, "data");
  if (typeof data !== "object" || data === null) {
    return { code: null, safeMessage };
  }
  const nested = Reflect.get(data, "code");
  return { code: typeof nested === "string" ? nested : null, safeMessage };
};

export const safeViewerGrantsFeedback = (error: unknown): string => {
  const { code, safeMessage } = readErrorDetails(error);
  switch (code) {
    case "UNAUTHORIZED":
      return "Your session ended. Sign in again to continue.";
    case "FORBIDDEN":
      return (
        safeMessage ??
        "Owner (admin operator) access is required to manage agent viewer scopes."
      );
    case "BAD_REQUEST":
    case "VALIDATION_ERROR":
      return "Check the viewer email, account alias, duration, reason, and password, then try again.";
    case "NOT_FOUND":
      return "No managed agent viewer grant exists for this scope.";
    case "CONFLICT":
      return "This grant changed or was already revoked. Refresh the list and try again.";
    case "SERVICE_UNAVAILABLE":
      return "Agent viewer scope grant storage did not respond. No grant was changed. Wait and retry.";
    default:
      return "The viewer scope grant request could not be completed. Try again.";
  }
};
