import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { AuthPanel } from "../../../../components/auth/auth-panel.tsx";
import { PasskeySignInPanel } from "../../../../components/auth/passkey-sign-in-panel.tsx";
import { getRequestPortalSession } from "../../../../lib/request-portal-session.ts";

export const metadata = {
  title: "Passkey verification",
  description:
    "Complete a passkey check to continue to the Vertex Research portal.",
};

export default async function SignInPasskeyPage() {
  const requestHeaders = await headers();
  const session = await getRequestPortalSession(
    requestHeaders.get("cookie"),
    requestHeaders.get("cf-connecting-ip")
  );
  if (session === null) redirect("/sign-in");

  return (
    <AuthPanel
      description="Complete a passkey check to continue to the portal."
      title="Passkey verification"
    >
      <PasskeySignInPanel />
    </AuthPanel>
  );
}
