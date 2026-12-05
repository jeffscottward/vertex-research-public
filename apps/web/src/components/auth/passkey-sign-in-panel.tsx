// What: Client passkey verification and enrollment panel with unauthenticated redirect guard and enrolled-state UX.
// Used by: apps/web/src/app/(auth)/sign-in/passkey/page.tsx.
"use client";

import { Button, Input, Label, StatusBadge } from "@darkfactory/ui";
import {
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  KeyRound,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { type SubmitEvent, useEffect, useRef, useState } from "react";
import {
  getPasskeyFactorStatus,
  redeemPasskeyEnrollmentCode,
  registerPasskey,
  runPasskeyFactorCheck,
} from "../../lib/passkey-factor-client.ts";

export const ENROLLMENT_CODE_EXPIRED_MESSAGE =
  "This enrollment code was already used or expired. If you already enrolled a passkey, tap Verify with passkey above; otherwise request a new code.";

type LoadState =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "redirecting" }>
  | Readonly<{ kind: "ready"; hasPasskey: boolean }>
  | Readonly<{ kind: "error"; message: string }>;

type BusyAction = "verify" | "redeem" | null;

type ErrorState = Readonly<{
  message: string;
  source: "verify" | "redeem";
}> | null;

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

  const handleRedeem = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedCode = code.trim();
    if (inFlightRef.current || trimmedCode.length === 0) return;
    inFlightRef.current = true;
    setBusyAction("redeem");
    setErrorState(null);
    setStatusMessage(null);
    try {
      const redeemed = await redeemPasskeyEnrollmentCode(trimmedCode);
      if (!redeemed.ok) {
        if (redeemed.code === "AUTH_REQUIRED") {
          redirectToSignIn();
          return;
        }
        setErrorState({
          message:
            redeemed.code === "ENROLLMENT_CODE_INVALID"
              ? ENROLLMENT_CODE_EXPIRED_MESSAGE
              : redeemed.message,
          source: "redeem",
        });
        return;
      }
      setCode("");
      const registered = await registerPasskey("Vertex passkey");
      if (!registered.ok) {
        if (registered.code === "AUTH_REQUIRED") {
          redirectToSignIn();
          return;
        }
        setErrorState({ message: registered.message, source: "redeem" });
        return;
      }
      setLoadState({ hasPasskey: true, kind: "ready" });
      const verified = await runPasskeyFactorCheck();
      if (!verified.ok) {
        if (verified.code === "AUTH_REQUIRED") {
          redirectToSignIn();
          return;
        }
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
  const isRedeemError = errorState?.source === "redeem";
  const disclosureSummary = hasPasskey
    ? "Add another passkey"
    : "Use an enrollment code";
  const disclosureHint = hasPasskey
    ? "Only needed when enrolling a new device."
    : "Only needed if you have not enrolled a passkey on this device yet.";

  const verifyButton = (
    <Button
      disabled={busy}
      fullWidth
      onClick={() => {
        void handleVerify();
      }}
      type="button"
      variant={needsFirstEnrollment ? "outline" : "default"}
    >
      {busyAction === "verify" ? "Checking passkey..." : "Verify with passkey"}
    </Button>
  );

  const enrollmentForm = (
    <form className="space-y-3" onSubmit={(event) => void handleRedeem(event)}>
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
          onChange={(event) => setCode(event.target.value)}
          placeholder="20-character code from host CLI"
          type="text"
          value={code}
        />
      </div>
      <Button
        disabled={busy || code.trim().length === 0}
        fullWidth
        type="submit"
        variant={needsFirstEnrollment ? "default" : "outline"}
      >
        {busyAction === "redeem"
          ? "Redeeming code..."
          : "Redeem enrollment code"}
      </Button>
    </form>
  );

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
        <>
          <div className="flex items-start gap-2.5 rounded-md border border-border bg-muted/40 p-3">
            <KeyRound
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-primary"
            />
            <p className="text-muted-foreground text-sm leading-6">
              No passkey enrolled yet. Enter a one-time enrollment code from the
              host CLI below — enrollment only runs once per new device.
            </p>
          </div>

          {enrollmentForm}

          <div className="border-border border-t pt-4">{verifyButton}</div>
        </>
      ) : (
        <>
          {verifyButton}

          <details className="group rounded-md border border-border px-3 py-1">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 font-medium text-foreground text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
              <span>{disclosureSummary}</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
              />
            </summary>
            <div className="border-border border-t pt-4 pb-3">
              <p className="mb-3 text-muted-foreground text-xs leading-5">
                {disclosureHint}
              </p>
              {enrollmentForm}
            </div>
          </details>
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
