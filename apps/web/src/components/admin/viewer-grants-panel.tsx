import {
  type ConfiguredAgentViewerOutput,
  VIEWER_GRANT_DEFAULT_TTL_HOURS,
  VIEWER_GRANT_MAX_TTL_HOURS,
  VIEWER_GRANT_MIN_TTL_HOURS,
  VIEWER_GRANT_REASON_MAX_LENGTH,
  VIEWER_GRANT_REASON_MIN_LENGTH,
  type VertexViewerGrantsListOutput,
  type ViewerCandidateScopeOutput,
  type ViewerGrantEnvironment,
  type ViewerGrantGroupOutput,
  type ViewerGrantGroupState,
} from "@darkfactory/api";
import { Button, Input, Label, Skeleton, StatusBadge } from "@darkfactory/ui";
import { RotateCcw } from "lucide-react";
import { type SyntheticEvent, useState } from "react";
import { InlineNotice } from "../inline-notice.tsx";
import type { AdminFailureKind } from "./admin-users-client.ts";

export type ViewerGrantsPanelState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "error"; kind: AdminFailureKind; message: string }>
  | Readonly<{ type: "ready"; data: VertexViewerGrantsListOutput }>;

export interface ViewerGrantsFormDraft {
  readonly granteeEmail: string;
  readonly accountAlias: string;
  readonly environment: ViewerGrantEnvironment;
  readonly ttlHours: number;
  readonly reason: string;
  readonly password: string;
}

export interface ViewerGrantsPanelProps {
  readonly state: ViewerGrantsPanelState;
  readonly isSubmitting: boolean;
  readonly feedback: Readonly<{
    kind: "success" | "error";
    message: string;
  }> | null;
  readonly onRetry: () => void;
  readonly onGrant: (draft: ViewerGrantsFormDraft) => Promise<boolean>;
  readonly onRevoke: (
    grant: ViewerGrantGroupOutput,
    reason: string
  ) => Promise<boolean>;
}

const TTL_PRESETS: readonly Readonly<{ label: string; hours: number }>[] = [
  { label: "1h", hours: 1 },
  { label: "24h", hours: 24 },
  { label: "7d", hours: 168 },
  { label: "30d", hours: 720 },
];

const REASON_LABELS: Readonly<
  Record<ConfiguredAgentViewerOutput["reason"], string>
> = {
  ok: "Eligible",
  "not-found": "No user account",
  inactive: "Account inactive",
  unverified: "Email unverified",
  "admin-role": "Admin role excluded",
  "operator-overlap": "Operator overlap",
  "ambiguous-email": "Duplicate email rows",
  "invalid-actor-id": "Invalid user ID",
};

const STATE_TONE: Readonly<
  Record<ViewerGrantGroupState, "success" | "warning" | "neutral">
> = {
  active: "success",
  partial: "warning",
  expired: "neutral",
  revoked: "neutral",
};

const STATE_LABEL: Readonly<Record<ViewerGrantGroupState, string>> = {
  active: "Active",
  partial: "Partial",
  expired: "Expired",
  revoked: "Revoked",
};

const grantKey = (grant: ViewerGrantGroupOutput): string =>
  `${grant.environment}:${grant.accountAlias}:${grant.granteeActorId}`;

const GrantForm = ({
  viewers,
  knownScopes,
  isSubmitting,
  onGrant,
}: Readonly<{
  viewers: readonly ConfiguredAgentViewerOutput[];
  knownScopes: readonly ViewerCandidateScopeOutput[];
  isSubmitting: boolean;
  onGrant: (draft: ViewerGrantsFormDraft) => Promise<boolean>;
}>) => {
  const eligibleViewers = viewers.filter((viewer) => viewer.eligible);
  const [selectedEmail, setSelectedEmail] = useState(
    () => eligibleViewers[0]?.email ?? ""
  );
  const [accountAlias, setAccountAlias] = useState(
    () => knownScopes[0]?.accountAlias ?? ""
  );
  const [environment, setEnvironment] = useState<ViewerGrantEnvironment>(
    () => knownScopes[0]?.environment ?? "paper"
  );
  const [ttlHours, setTtlHours] = useState<number>(
    VIEWER_GRANT_DEFAULT_TTL_HOURS
  );
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");

  const effectiveEmail = eligibleViewers.some(
    (viewer) => viewer.email === selectedEmail
  )
    ? selectedEmail
    : (eligibleViewers[0]?.email ?? "");

  const handleSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const submittedPassword = password;
    setPassword("");
    const ok = await onGrant({
      granteeEmail: effectiveEmail,
      accountAlias: accountAlias.trim(),
      environment,
      ttlHours,
      reason: reason.trim(),
      password: submittedPassword,
    });
    if (ok) {
      setReason("");
    }
  };

  if (eligibleViewers.length === 0) {
    return (
      <InlineNotice
        message="Configure an active, verified non-admin user in VERTEX_AGENT_VIEWER_EMAILS before granting paper or live read-only scopes."
        title="No eligible agent viewer accounts"
      />
    );
  }

  return (
    <form
      aria-label="Grant read-only agent viewer scope"
      className="space-y-4 rounded-md border border-border p-4"
      onSubmit={(event) => void handleSubmit(event)}
    >
      <div className="space-y-1">
        <h3 className="font-medium text-sm">Grant read-only portfolio scope</h3>
        <p className="text-muted-foreground text-xs">
          Issues signed read-only access for both account-scope and portfolio
          projection in paper or live. Writes, orders, and arming remain
          blocked.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="viewer-grant-email">Agent viewer</Label>
          <select
            className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            disabled={isSubmitting}
            id="viewer-grant-email"
            onChange={(event) => setSelectedEmail(event.target.value)}
            value={effectiveEmail}
          >
            {eligibleViewers.map((viewer) => (
              <option key={viewer.email} value={viewer.email}>
                {viewer.email}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="viewer-grant-env">Environment</Label>
          <select
            className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            disabled={isSubmitting}
            id="viewer-grant-env"
            onChange={(event) =>
              setEnvironment(event.target.value as ViewerGrantEnvironment)
            }
            value={environment}
          >
            <option value="paper">paper</option>
            <option value="live">live</option>
          </select>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="viewer-grant-alias">Account alias</Label>
        <Input
          className="min-h-11"
          disabled={isSubmitting}
          id="viewer-grant-alias"
          onChange={(event) => setAccountAlias(event.target.value)}
          placeholder="e.g. ibkr-paper"
          required
          value={accountAlias}
        />
        {knownScopes.length > 0 ? (
          <div className="flex flex-wrap gap-2 pt-1">
            {knownScopes.map((scope) => (
              <Button
                className="min-h-11"
                disabled={isSubmitting}
                key={`${scope.environment}:${scope.accountAlias}`}
                onClick={() => {
                  setAccountAlias(scope.accountAlias);
                  setEnvironment(scope.environment);
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                {scope.accountAlias} ({scope.environment})
              </Button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="viewer-grant-ttl">Expiry duration (hours)</Label>
        <div className="flex flex-wrap items-center gap-2">
          {TTL_PRESETS.map((preset) => (
            <Button
              className="min-h-11"
              disabled={isSubmitting}
              key={preset.hours}
              onClick={() => setTtlHours(preset.hours)}
              size="sm"
              type="button"
              variant={ttlHours === preset.hours ? "default" : "outline"}
            >
              {preset.label}
            </Button>
          ))}
          <Input
            className="min-h-11 w-28"
            disabled={isSubmitting}
            id="viewer-grant-ttl"
            max={VIEWER_GRANT_MAX_TTL_HOURS}
            min={VIEWER_GRANT_MIN_TTL_HOURS}
            onChange={(event) => setTtlHours(Number(event.target.value))}
            required
            type="number"
            value={ttlHours}
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="viewer-grant-reason">Audit reason</Label>
          <Input
            className="min-h-11"
            disabled={isSubmitting}
            id="viewer-grant-reason"
            maxLength={VIEWER_GRANT_REASON_MAX_LENGTH}
            minLength={VIEWER_GRANT_REASON_MIN_LENGTH}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Why this viewer needs read-only access"
            required
            value={reason}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="viewer-grant-password">Owner password</Label>
          <Input
            autoComplete="current-password"
            className="min-h-11"
            disabled={isSubmitting}
            id="viewer-grant-password"
            onChange={(event) => setPassword(event.target.value)}
            required
            type="password"
            value={password}
          />
        </div>
      </div>

      <Button className="min-h-11" disabled={isSubmitting} type="submit">
        {isSubmitting ? "Granting scope..." : "Grant read-only scope"}
      </Button>
    </form>
  );
};

const GrantRow = ({
  grant,
  isSubmitting,
  onRevoke,
}: Readonly<{
  grant: ViewerGrantGroupOutput;
  isSubmitting: boolean;
  onRevoke: (grant: ViewerGrantGroupOutput, reason: string) => Promise<boolean>;
}>) => {
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const canRevoke = grant.resources.some((item) => item.status === "granted");
  const rowId = grantKey(grant);

  const submitRevoke = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const ok = await onRevoke(grant, reason.trim());
    if (ok) {
      setReason("");
      setConfirming(false);
    }
  };

  return (
    <li className="space-y-3 rounded-md border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-sm">
              {grant.accountAlias} ({grant.environment})
            </span>
            <StatusBadge status={STATE_TONE[grant.state]}>
              {STATE_LABEL[grant.state]}
            </StatusBadge>
            {grant.orphaned ? (
              <StatusBadge status="warning">Orphaned viewer</StatusBadge>
            ) : null}
          </div>
          <p className="text-muted-foreground text-xs">
            Grantee: {grant.granteeEmail ?? grant.granteeActorId}
          </p>
          <p className="text-muted-foreground text-xs">
            Valid: {grant.validFrom} to {grant.expiresAt}
          </p>
          <p className="text-muted-foreground text-xs">
            Resources:{" "}
            {grant.resources
              .map((r) => `${r.resourceId} v${r.version} (${r.status})`)
              .join(", ")}
          </p>
        </div>

        {canRevoke && !confirming ? (
          <Button
            className="min-h-11"
            disabled={isSubmitting}
            onClick={() => setConfirming(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            Revoke
          </Button>
        ) : null}
      </div>

      {confirming ? (
        <form
          aria-label={`Confirm revoke for ${grant.accountAlias} ${grant.environment}`}
          className="flex flex-wrap items-end gap-2 border-border border-t pt-3"
          onSubmit={(event) => void submitRevoke(event)}
        >
          <div className="min-w-56 flex-1 space-y-1">
            <Label htmlFor={`revoke-reason-${rowId}`}>Revoke reason</Label>
            <Input
              className="min-h-11"
              disabled={isSubmitting}
              id={`revoke-reason-${rowId}`}
              maxLength={VIEWER_GRANT_REASON_MAX_LENGTH}
              minLength={VIEWER_GRANT_REASON_MIN_LENGTH}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Reason for revoking access"
              required
              value={reason}
            />
          </div>
          <Button
            className="min-h-11"
            disabled={isSubmitting}
            size="sm"
            type="submit"
            variant="destructive"
          >
            Confirm revoke
          </Button>
          <Button
            className="min-h-11"
            disabled={isSubmitting}
            onClick={() => {
              setConfirming(false);
              setReason("");
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
        </form>
      ) : null}
    </li>
  );
};

export const ViewerGrantsPanel = ({
  state,
  isSubmitting,
  feedback,
  onRetry,
  onGrant,
  onRevoke,
}: ViewerGrantsPanelProps) => {
  if (state.type === "loading") {
    return (
      <div
        aria-busy="true"
        aria-live="polite"
        className="space-y-3"
        role="status"
      >
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (state.type === "error") {
    return (
      <InlineNotice
        action={
          state.kind === "retryable" ? (
            <Button
              className="min-h-11"
              onClick={onRetry}
              size="sm"
              type="button"
              variant="outline"
            >
              <RotateCcw aria-hidden="true" className="mr-2 size-4" />
              Try again
            </Button>
          ) : undefined
        }
        message={state.message}
        title="Could not load agent viewer scopes"
      />
    );
  }

  const { viewers, knownScopes, grants } = state.data;

  return (
    <div className="space-y-6">
      {feedback === null ? null : (
        <p
          aria-live="polite"
          className={
            feedback.kind === "error"
              ? "border-destructive border-l-2 py-2 pl-3 text-destructive text-sm"
              : "border-emerald-500 border-l-2 py-2 pl-3 text-sm"
          }
          role={feedback.kind === "error" ? "alert" : "status"}
        >
          {feedback.message}
        </p>
      )}

      <div className="space-y-2">
        <h3 className="font-medium text-sm">Configured agent viewers</h3>
        {viewers.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No emails are configured in VERTEX_AGENT_VIEWER_EMAILS.
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {viewers.map((viewer) => (
              <li
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
                key={viewer.email}
              >
                <span>{viewer.email}</span>
                <StatusBadge status={viewer.eligible ? "success" : "warning"}>
                  {REASON_LABELS[viewer.reason]}
                </StatusBadge>
              </li>
            ))}
          </ul>
        )}
      </div>

      <GrantForm
        isSubmitting={isSubmitting}
        knownScopes={knownScopes}
        onGrant={onGrant}
        viewers={viewers}
      />

      <div className="space-y-2">
        <h3 className="font-medium text-sm">Managed scope grants</h3>
        {grants.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No managed paper or live agent viewer scope grants have been issued
            yet.
          </p>
        ) : (
          <ul className="space-y-3">
            {grants.map((grant) => (
              <GrantRow
                grant={grant}
                isSubmitting={isSubmitting}
                key={grantKey(grant)}
                onRevoke={onRevoke}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
