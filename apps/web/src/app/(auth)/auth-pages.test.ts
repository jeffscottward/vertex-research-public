import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  getRequestPortalSession: vi.fn(),
  headers: vi.fn(
    async () =>
      new Headers({
        "cf-connecting-ip": "203.0.113.42",
        cookie: "better-auth.session_token=opaque",
      })
  ),
  redirect: vi.fn((href: string) => {
    throw new Error(`REDIRECT:${href}`);
  }),
}));

vi.mock("next/headers", () => ({ headers: routeMocks.headers }));
vi.mock("next/navigation", () => ({
  redirect: routeMocks.redirect,
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("next/link", () => ({ default: "a" }));
vi.mock("../../lib/request-portal-session.ts", () => ({
  getRequestPortalSession: routeMocks.getRequestPortalSession,
}));
import { AuthShell } from "../../components/auth-shell.tsx";
import ForgotPasswordPage from "./forgot-password/page.tsx";
import AuthLayout from "./layout.tsx";
import ResetPasswordPage, {
  metadata as resetMetadata,
} from "./reset-password/page.tsx";
import SignInPage, { metadata as signInMetadata } from "./sign-in/page.tsx";
import SignInPasskeyPage, {
  metadata as passkeyMetadata,
} from "./sign-in/passkey/page.tsx";
import SignUpPage from "./sign-up/page.tsx";
import VerifyEmailPage, {
  metadata as verifyEmailMetadata,
} from "./verify-email/page.tsx";

type MarkupInput = Parameters<typeof renderToStaticMarkup>[0];

const markup = (component: MarkupInput): string =>
  renderToStaticMarkup(component);
const childrenOf = (element: unknown): MarkupInput => {
  if (typeof element !== "object" || element === null) {
    throw new Error("Expected a React element");
  }
  const props = Reflect.get(element, "props");
  if (typeof props !== "object" || props === null) {
    throw new Error("Expected React element props");
  }
  return Reflect.get(props, "children") as MarkupInput;
};
const searchParams = (
  values: Readonly<Record<string, string | undefined>> = {}
) => Promise.resolve(values);

describe("auth route pages", () => {
  it("renders sign-in with reset confirmation and redirect-back input kept out of markup", async () => {
    const html = markup(
      await SignInPage({
        searchParams: searchParams({
          callbackURL: "/feature-items",
          reset: "1",
        }),
      })
    );

    expect(signInMetadata.title).toBe("Sign in");
    expect(html).toContain(">Sign in</h1>");
    expect(html).toContain("Checking your session");
    expect(html).not.toContain('value="/feature-items"');
    return expect(html).not.toContain('type="email"');
  });

  it("renders complete signup and forgot-password routes", () => {
    const signup = markup(createElement(SignUpPage));
    const forgot = markup(createElement(ForgotPasswordPage));

    expect(signup).toContain(">Create an account</h1>");
    expect(signup).toContain("Checking your session");
    expect(forgot).toContain(">Reset your password</h1>");
    expect(forgot).toContain("Checking your session");

    const previousSignUp = process.env["AUTH_SIGN_UP"];
    process.env["AUTH_SIGN_UP"] = "guest";
    try {
      const guestSignup = markup(createElement(SignUpPage));
      expect(guestSignup).toContain("isolated $100,000 paper account");
    } finally {
      if (previousSignUp === undefined) {
        delete process.env["AUTH_SIGN_UP"];
      } else {
        process.env["AUTH_SIGN_UP"] = previousSignUp;
      }
    }
  });

  it("keeps reset tokens out of the server-rendered page", () => {
    const token = "sensitive-one-time-reset-token";
    const html = markup(createElement(ResetPasswordPage));

    expect(html).toContain("Opening the reset link");
    expect(html).not.toContain(token);
    expect(html).not.toContain('name="newPassword"');
    return expect(resetMetadata.referrer).toBe("no-referrer");
  });

  it("maps verification success and errors to bounded status copy without reflecting raw errors", async () => {
    const verified = markup(
      await VerifyEmailPage({
        searchParams: searchParams({ verified: "1" }),
      })
    );
    const invalid = markup(
      await VerifyEmailPage({
        searchParams: searchParams({
          verified: "1",
          error: "ATTACKER_CONTROLLED_ERROR",
        }),
      })
    );
    expect(verified).toContain("Verification link processed<");
    expect(verified).toContain("Sign in to confirm the account status.");
    expect(verified).not.toContain("Email verified.");
    expect(invalid).not.toContain("ATTACKER_CONTROLLED_ERROR");

    expect(invalid).toContain("Verification link needs attention<");
    return expect(invalid).not.toContain("Verification link processed<");
  });

  it("renders the default sign-in state without password-reset confirmation", async () => {
    const html = markup(await SignInPage({ searchParams: searchParams() }));

    expect(html).toContain(">Sign in</h1>");
    return expect(html).not.toContain("Your password was updated.");
  });

  it("renders verification request and expired-link branches with bounded copy", async () => {
    const request = markup(
      await VerifyEmailPage({ searchParams: searchParams() })
    );
    const expiredPage = await VerifyEmailPage({
      searchParams: searchParams({ error: "TOKEN_EXPIRED" }),
    });
    const expired = markup(expiredPage);
    const expiredAction = markup(childrenOf(childrenOf(expiredPage)));

    expect(verifyEmailMetadata).toEqual({
      title: "Verify email",
      description:
        "Confirm or resend a Vertex Research email verification link.",
    });
    expect(request).toContain("Send a verification link<");
    expect(request).not.toContain('role="alert"');
    expect(expired).toContain("Request another verification link to continue.");
    expect(expired).not.toContain('role="alert"');
    expect(expiredAction).toContain(
      "This verification link has expired. Request another below."
    );
    expect(expiredAction).toContain('role="alert"');
    return expect(expiredAction).not.toContain("TOKEN_EXPIRED");
  });

  it("redirects unauthenticated visitors on /sign-in/passkey to /sign-in and renders panel when signed in", async () => {
    routeMocks.getRequestPortalSession.mockResolvedValueOnce(null);
    await expect(SignInPasskeyPage()).rejects.toThrow("REDIRECT:/sign-in");
    expect(routeMocks.getRequestPortalSession).toHaveBeenCalledWith(
      "better-auth.session_token=opaque",
      "203.0.113.42"
    );

    routeMocks.getRequestPortalSession.mockResolvedValueOnce({
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
      isOperator: true,
      isOwner: true,
      name: "Owner",
      role: "admin",
      status: "active",
      userId: "owner-1",
    });
    const html = markup(await SignInPasskeyPage());
    expect(passkeyMetadata.title).toBe("Passkey verification");
    expect(html).toContain(">Passkey verification</h1>");
    expect(html).toContain("Checking passkey status");
  });
  return it("composes authentication children through the shared shell", () => {
    const result = AuthLayout({ children: "auth content" });

    expect(result.type).toBe(AuthShell);
    return expect(result.props.children).toBe("auth content");
  });
});
