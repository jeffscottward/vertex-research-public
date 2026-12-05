import { AuthPanel } from "../../../components/auth/auth-panel.tsx";
import { SessionRedirect } from "../../../components/auth/session-redirect.tsx";
import { SignInForm } from "../../../components/auth/sign-in-form.tsx";
import {
  type AuthSearchParams,
  firstSearchParam,
} from "../auth-search-params.ts";

export const metadata = {
  description:
    "Sign in to the Vertex Research workspace with a verified account.",
  title: "Sign in",
};

export default async function SignInPage({
  searchParams,
}: Readonly<{ searchParams: AuthSearchParams }>) {
  const params = await searchParams;
  const callbackURL = firstSearchParam(params["callbackURL"]);
  const wasReset = firstSearchParam(params["reset"]) === "1";

  return (
    <AuthPanel
      description="Sign in with a passkey, or use your email and password."
      title="Sign in"
    >
      <SessionRedirect callbackURL={callbackURL}>
        {wasReset ? (
          <p className="mb-6 text-foreground text-sm leading-6" role="status">
            Your password was updated. Sign in with the new password.
          </p>
        ) : null}
        <SignInForm callbackURL={callbackURL} />
      </SessionRedirect>
    </AuthPanel>
  );
}
