"use client";

import { type SubmitEvent, useState } from "react";
import {
  redeemPasskeyEnrollmentCode,
  registerPasskey,
  runPasskeyFactorCheck,
} from "../../../../lib/passkey-factor-client.ts";

export default function SignInPasskeyPage() {
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");

  const handleVerify = async () => {
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const result = await runPasskeyFactorCheck();
      if (!result.ok) {
        setErrorMessage(result.message);
        return;
      }
      setStatusMessage("Passkey verified. Redirecting to portal...");
      window.location.assign("/dashboard");
    } finally {
      setBusy(false);
    }
  };

  const handleRedeem = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const redeemed = await redeemPasskeyEnrollmentCode(code);
      if (!redeemed.ok) {
        setErrorMessage(redeemed.message);
        return;
      }
      setCode("");
      const registered = await registerPasskey("Vertex passkey");
      if (!registered.ok) {
        setErrorMessage(registered.message);
        return;
      }
      const verified = await runPasskeyFactorCheck();
      if (!verified.ok) {
        setStatusMessage(
          "Passkey registered. Click Verify with passkey to continue."
        );
        return;
      }
      setStatusMessage("Passkey registered and verified. Redirecting...");
      window.location.assign("/dashboard");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-6 py-12">
      <div className="space-y-2">
        <h1 className="font-semibold text-2xl tracking-tight">
          Passkey verification
        </h1>
        <p className="text-muted-foreground text-sm">
          Complete a passkey check to continue to the portal.
        </p>
      </div>

      <button
        className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground text-sm disabled:opacity-50"
        disabled={busy}
        onClick={() => {
          void handleVerify();
        }}
        type="button"
      >
        {busy ? "Checking passkey..." : "Verify with passkey"}
      </button>

      <form
        className="space-y-3 border-t pt-6"
        onSubmit={(e) => void handleRedeem(e)}
      >
        <label className="block font-medium text-sm" htmlFor="enrollment-code">
          First-time enrollment code
        </label>
        <input
          autoComplete="one-time-code"
          className="min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm"
          id="enrollment-code"
          name="code"
          onChange={(e) => setCode(e.target.value)}
          placeholder="20-character code from host CLI"
          type="text"
          value={code}
        />
        <button
          className="inline-flex min-h-11 w-full items-center justify-center rounded-md border px-4 py-2 font-medium text-sm disabled:opacity-50"
          disabled={busy || code.trim().length === 0}
          type="submit"
        >
          Redeem enrollment code
        </button>
      </form>

      {statusMessage ? (
        <p className="text-emerald-500 text-sm" role="status">
          {statusMessage}
        </p>
      ) : null}
      {errorMessage ? (
        <p className="text-destructive text-sm" role="alert">
          {errorMessage}
        </p>
      ) : null}
    </main>
  );
}
