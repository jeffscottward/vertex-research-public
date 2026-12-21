import { AuthPanel } from "../../../components/auth/auth-panel.tsx";
import { SessionRedirect } from "../../../components/auth/session-redirect.tsx";
import { SignUpForm } from "../../../components/auth/sign-up-form.tsx";

export const metadata = {
  title: "Create account",
  description: "Create and verify a Vertex Research account.",
};

export default function SignUpPage() {
  const guestMode = process.env["AUTH_SIGN_UP"]?.trim() === "guest";
  return (
    <AuthPanel
      description={
        guestMode
          ? "Create a guest research account with general market data and an isolated $100,000 paper account."
          : "Create an account, then confirm the email address before signing in."
      }
      title="Create an account"
    >
      <SessionRedirect callbackURL="/dashboard">
        <SignUpForm guestMode={guestMode} />
      </SessionRedirect>
    </AuthPanel>
  );
}
