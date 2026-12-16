// What: Account security settings section for viewing passkey enrollment count and adding another device passkey.
// Used by: apps/web/src/app/(portal)/settings/account/security/page.tsx.
"use client";

import { Button, SectionHeader, StatusBadge } from "@darkfactory/ui";
import { CheckCircle2, CircleAlert, KeyRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  getPasskeyFactorStatus,
  registerPasskey,
  runPasskeyFactorCheck,
} from "../../lib/passkey-factor-client.ts";

type PasskeySectionLoadState =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "ready"; enrolledCount: number }>
  | Readonly<{ kind: "forbidden"; message: string }>
  | Readonly<{ kind: "error"; message: string }>;

export const PasskeySecuritySection = () => {
  const [loadState, setLoadState] = useState<PasskeySectionLoadState>({
    kind: "loading",
  });
  const [isAdding, setIsAdding] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    void getPasskeyFactorStatus().then((result) => {
      if (!mountedRef.current) return;
      if (result.ok) {
        setLoadState({ enrolledCount: result.enrolledCount, kind: "ready" });
        return;
      }
      if (result.forbidden) {
        setLoadState({ kind: "forbidden", message: result.message });
        return;
      }
      setLoadState({ kind: "error", message: result.message });
    });
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleAddPasskey = async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setIsAdding(true);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      let registered = await registerPasskey("Vertex passkey");
      if (!mountedRef.current) return;
      if (
        !registered.ok &&
        registered.code === "PASSKEY_REGISTRATION_NOT_ALLOWED"
      ) {
        const verified = await runPasskeyFactorCheck();
        if (!mountedRef.current) return;
        if (!verified.ok) {
          setErrorMessage(verified.message);
          return;
        }
        registered = await registerPasskey("Vertex passkey");
        if (!mountedRef.current) return;
      }
      if (!registered.ok) {
        setErrorMessage(registered.message);
        return;
      }
      const nextStatus = await getPasskeyFactorStatus();
      if (!mountedRef.current) return;
      if (nextStatus.ok) {
        setLoadState({
          enrolledCount: nextStatus.enrolledCount,
          kind: "ready",
        });
      }
      setStatusMessage("Passkey added to your account.");
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setIsAdding(false);
    }
  };

  return (
    <section aria-labelledby="account-passkeys" className="space-y-3">
      <SectionHeader headingLevel={3} id="account-passkeys" title="Passkeys" />
      <div className="max-w-2xl space-y-4 rounded-xl border border-border bg-card p-5">
        {loadState.kind === "loading" ? (
          <p className="text-muted-foreground text-sm" role="status">
            Checking passkey status…
          </p>
        ) : null}

        {loadState.kind === "forbidden" ? (
          <div
            className="flex flex-wrap items-center justify-between gap-3"
            data-viewer-restricted="passkeys"
            role="status"
          >
            <div className="min-w-0 space-y-1">
              <p className="font-medium text-foreground text-sm">
                Passkeys (WebAuthn)
              </p>
              <p className="text-muted-foreground text-sm">
                {loadState.message}
              </p>
            </div>
            <StatusBadge status="neutral">Viewer restricted</StatusBadge>
          </div>
        ) : null}

        {loadState.kind === "error" ? (
          <p className="text-destructive text-sm" role="alert">
            {loadState.message}
          </p>
        ) : null}

        {loadState.kind === "ready" ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <StatusBadge
                  status={loadState.enrolledCount > 0 ? "success" : "warning"}
                >
                  {loadState.enrolledCount === 0
                    ? "No passkey enrolled"
                    : loadState.enrolledCount === 1
                      ? "1 passkey enrolled"
                      : `${loadState.enrolledCount} passkeys enrolled`}
                </StatusBadge>
              </div>
              <p className="text-muted-foreground text-sm">
                Add a passkey on another device after completing a fresh passkey
                check.
              </p>
            </div>
            <Button
              className="min-h-11"
              disabled={isAdding || loadState.enrolledCount === 0}
              onClick={() => void handleAddPasskey()}
              type="button"
              variant="outline"
            >
              <KeyRound aria-hidden="true" className="size-4 shrink-0" />
              {isAdding ? "Adding passkey..." : "Add another passkey"}
            </Button>
          </div>
        ) : null}

        <div aria-atomic="true" aria-live="polite" className="min-h-5">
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
          {errorMessage ? (
            <div
              className="grid grid-cols-[auto_1fr] gap-2 text-destructive text-sm leading-6"
              role="alert"
            >
              <CircleAlert aria-hidden="true" className="mt-1 size-4" />
              <p>{errorMessage}</p>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
};
