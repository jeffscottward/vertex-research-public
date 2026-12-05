// What: Client passkey verification and first-time enrollment panel with email-code self-service and enrolled-state guard.
// Used by: apps/web/src/app/(auth)/sign-in/passkey/page.tsx.
"use client";

import { Button, Input, Label, StatusBadge } from "@darkfactory/ui";
import {
  CheckCircle2,
  CircleAlert,
  KeyRound,
  Mail,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { type SubmitEvent, useEffect, useRef, useState } from "react";
import {
  getPasskeyFactorStatus,
  redeemPasskeyEnrollmentCode,
  registerPasskey,
  runPasskeyFactorCheck,
  sendPasskeyEnrollmentCode,
} from "../../lib/passkey-factor-client.ts";

export const ENROLLMENT_CODE_EXPIRED_MESSAGE =
  "This enrollment code was already used or expired. Request a new code by email above or from the host CLI.";

type LoadState =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "redirecting" }>
  | Readonly<{ kind: "ready"; hasPasskey: boolean }>
  | Readonly<{ kind: "error"; message: string }>;

type BusyAction = "verify" | "redeem" | "send-code" | null;

type ErrorState = Readonly<{
  message: string;
  source: "verify" | "redeem" | "send-code";
}> | null;

type EnrollmentStepResult =
  | Readonly<{ kind: "unauthorized" }>
  | Readonly<{ kind: "error"; message: string; clearCode: boolean }>
  | Readonly<{ kind: "registered-unverified" }>
  | Readonly<{ kind: "verified" }>;

export type PasskeySignInPanelProps = Readonly<{
  assignLocation?: (destination: string) => void;
  replaceLocation?: (destination: string) => void;
}>;

const assignBrowserLocation = (destination: string): void => {
  window.location.assign(destination);
};

const replaceBrowserLocation = (destination: string): void => {
  window.location.replace(destination);
};

const runFirstTimeEnrollment = async (
  trimmedCode: string
): Promise<EnrollmentStepResult> => {
  const redeemed = await redeemPasskeyEnrollmentCode(trimmedCode);
  if (!redeemed.ok) {
    if (redeemed.code === "AUTH_REQUIRED") return { kind: "unauthorized" };
    return {
      clearCode: false,
      kind: "error",
      message:
        redeemed.code === "ENROLLMENT_CODE_INVALID"
          ? ENROLLMENT_CODE_EXPIRED_MESSAGE
          : redeemed.message,
    };
  }
  const registered = await registerPasskey("Vertex passkey");
  if (!registered.ok) {
    if (registered.code === "AUTH_REQUIRED") return { kind: "unauthorized" };
    return { clearCode: true, kind: "error", message: registered.message };
  }
  const verified = await runPasskeyFactorCheck();
  if (!verified.ok) {
    if (verified.code === "AUTH_REQUIRED") return { kind: "unauthorized" };
    return { kind: "registered-unverified" };
  }
  return { kind: "verified" };
};

const FirstTimeEnrollmentSection = ({
  busy,
  busyAction,
  code,
  isRedeemError,
  onCodeChange,
  onRedeem,
  onSendEmailCode,
}: Readonly<{
  busy: boolean;
  busyAction: BusyAction;
  code: string;
  isRedeemError: boolean;
  onCodeChange: (next: string) => void;
  onRedeem: (event: SubmitEvent<HTMLFormElement>) => void;
  onSendEmailCode: () => void;
}>) => (
  <>
    <div className="flex items-start gap-2.5 rounded-md border border-border bg-muted/40 p-3">
      <KeyRound
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-primary"
      />
      <p className="text-muted-foreground text-sm leading-6">
        No passkey enrolled yet. Send a one-time enrollment code to your
        verified email below, or enter a code from the host CLI. Enrollment only
        runs once for your account.
      </p>
    </div>

    <Button
      className="min-h-11"
      disabled={busy}
      fullWidth
      onClick={onSendEmailCode}
      type="button"
      variant="outline"
    >
      <Mail aria-hidden="true" className="size-4 shrink-0" />
      {busyAction === "send-code"
        ? "Sending code..."
        : "Send enrollment code to my email"}
    </Button>

    <form className="space-y-3" onSubmit={onRedeem}>
      <div className="grid gap-2">
        <Label htmlFor="enrollment-code">First-time enrollment code</Label>
        <Input
          aria-describedby={isRedeemError ? "passkey-error-message" : undefined}
          aria-invalid={isRedeemError ? true : undefined}
          autoComplete="one-time-code"
          className="min-h-11"
          disabled={busy}
          id="enrollment-code"
          name="code"
          onChange={(event) => onCodeChange(event.target.value)}
          placeholder="20-character enrollment code"
          type="text"
          value={code}
        />
      </div>
      <Button
        className="min-h-11"
        disabled={busy || code.trim().length === 0}
        fullWidth
        type="submit"
      >
        {busyAction === "redeem"
          ? "Redeeming code..."
          : "Redeem enrollment code"}
      </Button>
    </form>
  </>
);

export const PasskeySignInPanel = ({
  assignLocation = assignBrowserLocation,
  replaceLocation = replaceBrowserLocation,
}: PasskeySignInPanelProps) => {
  const [loadState, setLoadState] = useState<LoadState>({ kind: "loading" });
  const [reloadAttempt, setReloadAttempt] = useState(0);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<ErrorState>(null);
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [code, setCode] = useState("");
  const inFlightRef = useRef(false);

  const busy = busyAction !== null;

  useEffect(() => {
    let active = true;
    setLoadState({ kind: "loading" });
    void getPasskeyFactorStatus().then((result) => {
      if (!active) return;
      if (result.ok) {
        setLoadState({ hasPasskey: result.hasPasskey, kind: "ready" });
        return;
      }
      if (result.unauthorized) {
        setLoadState({ kind: "redirecting" });
        replaceLocation("/sign-in");
        return;
      }
      setLoadState({ kind: "error", message: result.message });
    });
    return () => {
      active = false;
    };
  }, [reloadAttempt, replaceLocation]);

  const redirectToSignIn = (): void => {
    setLoadState({ kind: "redirecting" });
    replaceLocation("/sign-in");
  };

  const handleVerify = async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusyAction("verify");
    setErrorState(null);
    setStatusMessage(null);
    try {
      const result = await runPasskeyFactorCheck();
      if (!result.ok) {
        if (result.code === "AUTH_REQUIRED") {
          redirectToSignIn();
          return;
        }
        setErrorState({ message: result.message, source: "verify" });
        return;
      }
      setStatusMessage("Passkey verified. Redirecting to portal...");
      assignLocation("/dashboard");
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  };

  const handleSendEnrollmentCode = async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusyAction("send-code");
    setErrorState(null);
    setStatusMessage(null);
    try {
      const result = await sendPasskeyEnrollmentCode();
      if (!result.ok) {
        if (result.code === "AUTH_REQUIRED") {
          redirectToSignIn();
          return;
        }
        if (result.code === "PASSKEY_ALREADY_ENROLLED") {
          setLoadState({ hasPasskey: true, kind: "ready" });
          setStatusMessage(
            "Passkey already enrolled — tap Verify with passkey to sign in."
          );
          return;
        }
        setErrorState({ message: result.message, source: "send-code" });
        return;
      }
      setStatusMessage(
        `Enrollment code sent to your email. It expires in ${result.expiresInMinutes} minutes.`
      );
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  };

  const handleRedeem = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedCode = code.trim();
    if (inFlightRef.current || trimmedCode.length === 0) return;
    inFlightRef.current = true;
    setBusyAction("redeem");
    setErrorState(null);
    setStatusMessage(null);
    try {
      const outcome = await runFirstTimeEnrollment(trimmedCode);
      if (outcome.kind === "unauthorized") {
        redirectToSignIn();
        return;
      }
      if (outcome.kind === "error") {
        if (outcome.clearCode) setCode("");
        setErrorState({ message: outcome.message, source: "redeem" });
        return;
      }
      setCode("");
      setLoadState({ hasPasskey: true, kind: "ready" });
      if (outcome.kind === "registered-unverified") {
        setStatusMessage(
          "Passkey registered. Tap Verify with passkey to continue."
        );
        return;
      }
      setStatusMessage("Passkey registered and verified. Redirecting...");
      assignLocation("/dashboard");
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  };

  if (loadState.kind === "loading") {
    return (
      <div
        aria-live="polite"
        className="flex min-h-11 items-center text-muted-foreground text-sm"
        role="status"
      >
        Checking passkey status…
      </div>
    );
  }

  if (loadState.kind === "redirecting") {
    return (
      <div className="space-y-4" role="status">
        <p className="text-muted-foreground text-sm leading-6">
          Sign in with your email and password first. Redirecting to sign in…
        </p>
        <Link
          className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          href="/sign-in"
        >
          Sign in
        </Link>
      </div>
    );
  }

  const hasPasskey = loadState.kind === "ready" && loadState.hasPasskey;
  const needsFirstEnrollment =
    loadState.kind === "ready" && !loadState.hasPasskey;

  return (
    <div className="space-y-5">
      {loadState.kind === "error" ? (
        <div
          className="space-y-3 rounded-md border border-border p-3"
          role="alert"
        >
          <p className="text-destructive text-sm leading-6">
            {loadState.message}
          </p>
          <Button
            className="min-h-11"
            disabled={busy}
            fullWidth
            onClick={() => {
              setErrorState(null);
              setStatusMessage(null);
              setReloadAttempt((attempt) => attempt + 1);
            }}
            type="button"
            variant="outline"
          >
            Retry status check
          </Button>
        </div>
      ) : null}

      {hasPasskey ? (
        <div className="space-y-2 rounded-md border border-border bg-muted/40 p-3">
          <div className="flex items-center gap-2">
            <ShieldCheck
              aria-hidden="true"
              className="size-4 shrink-0 text-primary"
            />
            <StatusBadge status="success">Passkey already enrolled</StatusBadge>
          </div>
          <p className="text-muted-foreground text-sm leading-6">
            Passkey already enrolled — no code needed. Tap{" "}
            <strong className="font-medium text-foreground">
              Verify with passkey
            </strong>{" "}
            to sign in.
          </p>
        </div>
      ) : null}

      {needsFirstEnrollment ? (
        <FirstTimeEnrollmentSection
          busy={busy}
          busyAction={busyAction}
          code={code}
          isRedeemError={errorState?.source === "redeem"}
          onCodeChange={setCode}
          onRedeem={(event) => void handleRedeem(event)}
          onSendEmailCode={() => void handleSendEnrollmentCode()}
        />
      ) : (
        <>
          <Button
            className="min-h-11"
            disabled={busy}
            fullWidth
            onClick={() => void handleVerify()}
            type="button"
          >
            {busyAction === "verify"
              ? "Checking passkey..."
              : "Verify with passkey"}
          </Button>

          {hasPasskey ? (
            <p className="text-muted-foreground text-xs leading-5">
              To add a passkey on another device, open Account security settings
              after signing in.
            </p>
          ) : null}
        </>
      )}

      <div aria-atomic="true" aria-live="polite" className="min-h-6">
        {statusMessage ? (
          <div
            className="grid grid-cols-[auto_1fr] gap-2 text-foreground text-sm leading-6"
            role="status"
          >
            <CheckCircle2
              aria-hidden="true"
              className="mt-1 size-4 text-primary"
            />
            <p>{statusMessage}</p>
          </div>
        ) : null}
        {errorState ? (
          <div
            className="grid grid-cols-[auto_1fr] gap-2 text-destructive text-sm leading-6"
            id="passkey-error-message"
            role="alert"
          >
            <CircleAlert aria-hidden="true" className="mt-1 size-4" />
            <p>{errorState.message}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
};
