"use client";

import type { ViewerGrantGroupOutput } from "@darkfactory/api";
import { useCallback, useEffect, useState } from "react";
import {
  adminFailureKind,
  createAdminRequestGuard,
} from "./admin-users-client.ts";
import {
  createBrowserViewerGrantsGateway,
  safeViewerGrantsFeedback,
  type ViewerGrantsGateway,
} from "./viewer-grants-client.ts";
import {
  type ViewerGrantsFormDraft,
  ViewerGrantsPanel,
  type ViewerGrantsPanelState,
} from "./viewer-grants-panel.tsx";

/** `gateway` replaces the browser API client in tests; omitted in the portal. */
export const AgentViewerGrantsPageClient = ({
  gateway: injected,
}: {
  readonly gateway?: ViewerGrantsGateway;
} = {}) => {
  const [gateway] = useState(
    () => injected ?? createBrowserViewerGrantsGateway()
  );
  const [requests] = useState(createAdminRequestGuard);
  const [state, setState] = useState<ViewerGrantsPanelState>({
    type: "loading",
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<Readonly<{
    kind: "success" | "error";
    message: string;
  }> | null>(null);

  const load = useCallback(async () => {
    const request = requests.next();
    setState({ type: "loading" });
    try {
      const data = await gateway.list();
      if (requests.isLatest(request)) {
        setState({ type: "ready", data });
      }
    } catch (error) {
      if (requests.isLatest(request)) {
        setState({
          type: "error",
          kind: adminFailureKind(error),
          message: safeViewerGrantsFeedback(error),
        });
      }
    }
  }, [gateway, requests]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleGrant = useCallback(
    async (draft: ViewerGrantsFormDraft): Promise<boolean> => {
      setIsSubmitting(true);
      setFeedback(null);
      try {
        const result = await gateway.grant(draft);
        setFeedback({
          kind: "success",
          message: `Granted read-only ${result.environment} scope for ${result.accountAlias} until ${result.expiresAt}.`,
        });
        await load();
        return true;
      } catch (error) {
        setFeedback({
          kind: "error",
          message: safeViewerGrantsFeedback(error),
        });
        return false;
      } finally {
        setIsSubmitting(false);
      }
    },
    [gateway, load]
  );

  const handleRevoke = useCallback(
    async (grant: ViewerGrantGroupOutput, reason: string): Promise<boolean> => {
      setIsSubmitting(true);
      setFeedback(null);
      try {
        const result = await gateway.revoke({
          granteeActorId: grant.granteeActorId,
          accountAlias: grant.accountAlias,
          environment: grant.environment,
          reason,
        });
        setFeedback({
          kind: "success",
          message: `Revoked ${result.environment} scope for ${result.accountAlias}.`,
        });
        await load();
        return true;
      } catch (error) {
        setFeedback({
          kind: "error",
          message: safeViewerGrantsFeedback(error),
        });
        return false;
      } finally {
        setIsSubmitting(false);
      }
    },
    [gateway, load]
  );

  return (
    <ViewerGrantsPanel
      feedback={feedback}
      isSubmitting={isSubmitting}
      onGrant={handleGrant}
      onRetry={() => void load()}
      onRevoke={handleRevoke}
      state={state}
    />
  );
};
