// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPasskeyFactorStatus: vi.fn(),
  redeemPasskeyEnrollmentCode: vi.fn(),
  registerPasskey: vi.fn(),
  runPasskeyFactorCheck: vi.fn(),
}));

vi.mock("next/link", () => ({ default: "a" }));
vi.mock("../../../../lib/passkey-factor-client.ts", () => ({
  getPasskeyFactorStatus: (...args: unknown[]) =>
    mocks.getPasskeyFactorStatus(...args),
  redeemPasskeyEnrollmentCode: (...args: unknown[]) =>
    mocks.redeemPasskeyEnrollmentCode(...args),
  registerPasskey: (...args: unknown[]) => mocks.registerPasskey(...args),
  runPasskeyFactorCheck: (...args: unknown[]) =>
    mocks.runPasskeyFactorCheck(...args),
}));

import {
  ENROLLMENT_CODE_EXPIRED_MESSAGE,
  PasskeySignInPanel,
} from "../../../../components/auth/passkey-sign-in-panel.tsx";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

const setInputValue = (input: HTMLInputElement, value: string): void => {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

const findButton = (label: string): HTMLButtonElement => {
  const button = Array.from(container.querySelectorAll("button")).find((el) =>
    el.textContent?.includes(label)
  );
  if (!button) throw new Error(`Missing button: ${label}`);
  return button;
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

describe("PasskeySignInPanel", () => {
  it("redirects to /sign-in when status check returns 401 unauthorized", async () => {
    const replaceLocation = vi.fn();
    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      code: "AUTH_REQUIRED",
      message: "Authentication required",
      ok: false,
      unauthorized: true,
    });

    await act(async () => {
      root.render(<PasskeySignInPanel replaceLocation={replaceLocation} />);
    });

    expect(replaceLocation).toHaveBeenCalledWith("/sign-in");
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Redirecting to sign in"
    );
    expect(
      container.querySelector<HTMLAnchorElement>("a[href='/sign-in']")
        ?.textContent
    ).toBe("Sign in");
  });

  it("shows already-enrolled badge, collapses enrollment form behind details, guards double-submit, and formats code errors", async () => {
    const assignLocation = vi.fn();
    const replaceLocation = vi.fn();
    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      enrolledCount: 1,
      hasPasskey: true,
      ok: true,
    });

    await act(async () => {
      root.render(
        <PasskeySignInPanel
          assignLocation={assignLocation}
          replaceLocation={replaceLocation}
        />
      );
    });

    expect(container.textContent).toContain(
      "Passkey already enrolled — no code needed"
    );
    const details = container.querySelector<HTMLDetailsElement>("details");
    if (!details) throw new Error("expected collapsed details element");
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toContain(
      "Add another passkey"
    );

    // Verify busy state + synchronous re-entry guard + failure message
    const verifyDeferred = deferred<unknown>();
    mocks.runPasskeyFactorCheck.mockReturnValueOnce(verifyDeferred.promise);
    const verifyBtn = findButton("Verify with passkey");
    await act(async () => {
      verifyBtn.click();
      verifyBtn.click();
    });
    expect(mocks.runPasskeyFactorCheck).toHaveBeenCalledTimes(1);
    expect(findButton("Checking passkey...").disabled).toBe(true);
    await act(async () => {
      verifyDeferred.resolve({
        code: "PASSKEY_CHECK_FAILED",
        message: "Passkey check failed. Try again.",
        ok: false,
      });
    });
    expect(container.querySelector("[role='alert']")?.textContent).toContain(
      "Passkey check failed"
    );

    // Blank code submit is ignored (even when Enter submits the form directly)
    const input = container.querySelector<HTMLInputElement>("#enrollment-code");
    const form = container.querySelector<HTMLFormElement>("form");
    if (!(input && form)) throw new Error("missing enrollment form");
    await act(async () => {
      setInputValue(input, "   ");
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(mocks.redeemPasskeyEnrollmentCode).not.toHaveBeenCalled();

    // Redeem busy label + synchronous double-submit guard + expired code actionable guidance + aria-invalid
    const redeemDeferred = deferred<unknown>();
    mocks.redeemPasskeyEnrollmentCode.mockReturnValueOnce(
      redeemDeferred.promise
    );
    await act(async () => {
      setInputValue(input, ` ${"A".repeat(20)} `);
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(mocks.redeemPasskeyEnrollmentCode).toHaveBeenCalledTimes(1);
    expect(mocks.redeemPasskeyEnrollmentCode).toHaveBeenCalledWith(
      "A".repeat(20)
    );
    expect(findButton("Redeeming code...").disabled).toBe(true);
    expect(findButton("Verify with passkey").disabled).toBe(true);

    await act(async () => {
      redeemDeferred.resolve({
        code: "ENROLLMENT_CODE_INVALID",
        message: "Enrollment code is invalid or expired",
        ok: false,
      });
    });
    expect(container.querySelector("[role='alert']")?.textContent).toBe(
      ENROLLMENT_CODE_EXPIRED_MESSAGE
    );
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe(
      "passkey-error-message"
    );

    // Rate-limit / non-invalid redeem error preserves server message instead of expired-code message
    mocks.redeemPasskeyEnrollmentCode.mockResolvedValueOnce({
      code: "RATE_LIMITED",
      message: "Too many attempts. Try again later.",
      ok: false,
    });
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(container.querySelector("[role='alert']")?.textContent).toBe(
      "Too many attempts. Try again later."
    );

    // Verify success redirects to /dashboard
    mocks.runPasskeyFactorCheck.mockResolvedValueOnce({
      ok: true,
      verifiedAt: "2026-12-05T12:00:00.000Z",
    });
    await act(async () => {
      findButton("Verify with passkey").click();
    });
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Passkey verified"
    );
    expect(assignLocation).toHaveBeenCalledWith("/dashboard");
  });

  it("shows expanded enrollment form when 0 passkeys exist and transitions to enrolled after registration", async () => {
    const assignLocation = vi.fn();
    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      enrolledCount: 0,
      hasPasskey: false,
      ok: true,
    });

    await act(async () => {
      root.render(<PasskeySignInPanel assignLocation={assignLocation} />);
    });

    expect(container.textContent).toContain("only runs once per new device");
    expect(container.querySelector("details")).toBeNull();
    const input = container.querySelector<HTMLInputElement>("#enrollment-code");
    const form = container.querySelector<HTMLFormElement>("form");
    if (!(input && form)) throw new Error("missing enrollment form");

    // Registration failure reports error
    mocks.redeemPasskeyEnrollmentCode.mockResolvedValueOnce({
      ok: true,
      registrationAllowedUntil: "2026-12-05T12:10:00.000Z",
    });
    mocks.registerPasskey.mockResolvedValueOnce({
      code: "PASSKEY_CANCELLED",
      message: "Registration cancelled",
      ok: false,
    });
    await act(async () => {
      setInputValue(input, "A".repeat(20));
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(container.querySelector("[role='alert']")?.textContent).toBe(
      "Registration cancelled"
    );

    // Registration succeeds + verify cancelled -> flips UI to enrolled state
    mocks.redeemPasskeyEnrollmentCode.mockResolvedValueOnce({
      ok: true,
      registrationAllowedUntil: "2026-12-05T12:10:00.000Z",
    });
    mocks.registerPasskey.mockResolvedValueOnce({ ok: true });
    mocks.runPasskeyFactorCheck.mockResolvedValueOnce({
      code: "PASSKEY_CANCELLED",
      message: "Cancelled",
      ok: false,
    });
    await act(async () => {
      setInputValue(input, "B".repeat(20));
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Passkey registered. Tap Verify with passkey to continue."
    );
    expect(container.querySelector("details")).not.toBeNull();

    // Full redeem -> register -> verify success redirects to /dashboard
    const collapsedInput =
      container.querySelector<HTMLInputElement>("#enrollment-code");
    const collapsedForm = container.querySelector<HTMLFormElement>("form");
    if (!(collapsedInput && collapsedForm)) throw new Error("missing form");
    mocks.redeemPasskeyEnrollmentCode.mockResolvedValueOnce({
      ok: true,
      registrationAllowedUntil: "2026-12-05T12:10:00.000Z",
    });
    mocks.registerPasskey.mockResolvedValueOnce({ ok: true });
    mocks.runPasskeyFactorCheck.mockResolvedValueOnce({
      ok: true,
      verifiedAt: "2026-12-05T12:00:00.000Z",
    });
    await act(async () => {
      setInputValue(collapsedInput, "C".repeat(20));
      collapsedForm.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Passkey registered and verified"
    );
    expect(assignLocation).toHaveBeenCalledWith("/dashboard");
  });

  it("redirects to /sign-in if session expires during verify, redeem, register, or post-register verify", async () => {
    const replaceLocation = vi.fn();

    // Verify 401
    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      enrolledCount: 1,
      hasPasskey: true,
      ok: true,
    });
    await act(async () => {
      root.render(<PasskeySignInPanel replaceLocation={replaceLocation} />);
    });
    mocks.runPasskeyFactorCheck.mockResolvedValueOnce({
      code: "AUTH_REQUIRED",
      message: "Authentication required",
      ok: false,
    });
    await act(async () => {
      findButton("Verify with passkey").click();
    });
    expect(replaceLocation).toHaveBeenCalledWith("/sign-in");

    // Redeem 401
    replaceLocation.mockClear();
    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      enrolledCount: 0,
      hasPasskey: false,
      ok: true,
    });
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(<PasskeySignInPanel replaceLocation={replaceLocation} />);
    });
    const input1 =
      container.querySelector<HTMLInputElement>("#enrollment-code");
    const form1 = container.querySelector<HTMLFormElement>("form");
    if (!(input1 && form1)) throw new Error("missing form");
    mocks.redeemPasskeyEnrollmentCode.mockResolvedValueOnce({
      code: "AUTH_REQUIRED",
      message: "Authentication required",
      ok: false,
    });
    await act(async () => {
      setInputValue(input1, "D".repeat(20));
      form1.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(replaceLocation).toHaveBeenCalledWith("/sign-in");

    // Register 401
    replaceLocation.mockClear();
    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      enrolledCount: 0,
      hasPasskey: false,
      ok: true,
    });
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(<PasskeySignInPanel replaceLocation={replaceLocation} />);
    });
    const input2 =
      container.querySelector<HTMLInputElement>("#enrollment-code");
    const form2 = container.querySelector<HTMLFormElement>("form");
    if (!(input2 && form2)) throw new Error("missing form");
    mocks.redeemPasskeyEnrollmentCode.mockResolvedValueOnce({
      ok: true,
      registrationAllowedUntil: "2026-12-05T12:10:00.000Z",
    });
    mocks.registerPasskey.mockResolvedValueOnce({
      code: "AUTH_REQUIRED",
      message: "Authentication required",
      ok: false,
    });
    await act(async () => {
      setInputValue(input2, "E".repeat(20));
      form2.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(replaceLocation).toHaveBeenCalledWith("/sign-in");

    // Post-register verify 401
    replaceLocation.mockClear();
    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      enrolledCount: 0,
      hasPasskey: false,
      ok: true,
    });
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(<PasskeySignInPanel replaceLocation={replaceLocation} />);
    });
    const input3 =
      container.querySelector<HTMLInputElement>("#enrollment-code");
    const form3 = container.querySelector<HTMLFormElement>("form");
    if (!(input3 && form3)) throw new Error("missing form");
    mocks.redeemPasskeyEnrollmentCode.mockResolvedValueOnce({
      ok: true,
      registrationAllowedUntil: "2026-12-05T12:10:00.000Z",
    });
    mocks.registerPasskey.mockResolvedValueOnce({ ok: true });
    mocks.runPasskeyFactorCheck.mockResolvedValueOnce({
      code: "AUTH_REQUIRED",
      message: "Authentication required",
      ok: false,
    });
    await act(async () => {
      setInputValue(input3, "F".repeat(20));
      form3.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(replaceLocation).toHaveBeenCalledWith("/sign-in");
  });

  it("handles transient status errors with neutral disclosure copy, clears stale alerts on retry, ignores stale status after unmount, and exercises default location helpers", async () => {
    mocks.getPasskeyFactorStatus
      .mockResolvedValueOnce({
        code: "STATUS_FAILED",
        message: "Temporary status outage",
        ok: false,
      })
      .mockResolvedValueOnce({
        enrolledCount: 1,
        hasPasskey: true,
        ok: true,
      });

    await act(async () => {
      root.render(<PasskeySignInPanel />);
    });
    expect(container.querySelector("[role='alert']")?.textContent).toContain(
      "Temporary status outage"
    );
    expect(container.querySelector("details summary")?.textContent).toContain(
      "Use an enrollment code"
    );

    // Trigger an action error before retrying so we verify retry clears it
    mocks.runPasskeyFactorCheck.mockResolvedValueOnce({
      code: "PASSKEY_CHECK_FAILED",
      message: "Old action error",
      ok: false,
    });
    await act(async () => {
      findButton("Verify with passkey").click();
    });
    expect(container.textContent).toContain("Old action error");

    await act(async () => {
      findButton("Retry status check").click();
    });
    expect(container.textContent).toContain(
      "Passkey already enrolled — no code needed"
    );
    expect(container.textContent).not.toContain("Old action error");

    // Exercise default assignBrowserLocation + replaceBrowserLocation safely
    mocks.runPasskeyFactorCheck.mockResolvedValueOnce({
      ok: true,
      verifiedAt: "2026-12-05T12:00:00.000Z",
    });
    await act(async () => {
      findButton("Verify with passkey").click();
    });
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Passkey verified"
    );
    mocks.runPasskeyFactorCheck.mockResolvedValueOnce({
      code: "AUTH_REQUIRED",
      message: "Authentication required",
      ok: false,
    });
    await act(async () => {
      findButton("Verify with passkey").click();
    });
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Redirecting to sign in"
    );

    // Unmount before status resolves does not update state
    const lateStatus = deferred<unknown>();
    mocks.getPasskeyFactorStatus.mockReturnValueOnce(lateStatus.promise);
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(<PasskeySignInPanel />);
    });
    expect(container.textContent).toContain("Checking passkey status");
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      lateStatus.resolve({ enrolledCount: 1, hasPasskey: true, ok: true });
    });
  });
});
