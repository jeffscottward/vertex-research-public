// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SignInPasskeyPage from "./page.tsx";

const verifyMock = vi.fn();
const redeemMock = vi.fn();
const registerMock = vi.fn();

vi.mock("../../../../lib/passkey-factor-client.ts", () => ({
  redeemPasskeyEnrollmentCode: (...args: unknown[]) => redeemMock(...args),
  registerPasskey: (...args: unknown[]) => registerMock(...args),
  runPasskeyFactorCheck: (...args: unknown[]) => verifyMock(...args),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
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

describe("SignInPasskeyPage", () => {
  it("runs passkey verification and reports failure or redirects on success", async () => {
    await act(async () => {
      root.render(<SignInPasskeyPage />);
    });
    const verifyBtn = container.querySelector<HTMLButtonElement>(
      "button[type='button']"
    );
    if (!verifyBtn) throw new Error("missing verify button");

    verifyMock.mockResolvedValueOnce({
      code: "PASSKEY_CHECK_FAILED",
      message: "Passkey check failed. Try again.",
      ok: false,
    });
    await act(async () => {
      verifyBtn.click();
    });
    expect(container.querySelector("[role='alert']")?.textContent).toContain(
      "Passkey check failed"
    );

    verifyMock.mockResolvedValueOnce({
      ok: true,
      verifiedAt: "2026-12-03T12:00:00.000Z",
    });
    await act(async () => {
      verifyBtn.click();
    });
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Passkey verified"
    );
  });

  it("redeems enrollment code, registers passkey, and verifies", async () => {
    await act(async () => {
      root.render(<SignInPasskeyPage />);
    });
    const input = container.querySelector<HTMLInputElement>("#enrollment-code");
    const form = container.querySelector<HTMLFormElement>("form");
    if (!(input && form)) throw new Error("missing form");
    redeemMock.mockResolvedValueOnce({
      code: "ENROLLMENT_CODE_INVALID",
      message: "Bad code",
      ok: false,
    });
    await act(async () => {
      setInputValue(input, "A".repeat(20));
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(container.querySelector("[role='alert']")?.textContent).toBe(
      "Bad code"
    );

    redeemMock.mockResolvedValueOnce({
      ok: true,
      registrationAllowedUntil: "2026-12-03T12:10:00.000Z",
    });
    registerMock.mockResolvedValueOnce({
      code: "PASSKEY_CANCELLED",
      message: "Registration cancelled",
      ok: false,
    });
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(container.querySelector("[role='alert']")?.textContent).toBe(
      "Registration cancelled"
    );

    redeemMock.mockResolvedValueOnce({
      ok: true,
      registrationAllowedUntil: "2026-12-03T12:10:00.000Z",
    });
    registerMock.mockResolvedValueOnce({ ok: true });
    verifyMock.mockResolvedValueOnce({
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
      "Passkey registered. Click Verify"
    );

    redeemMock.mockResolvedValueOnce({
      ok: true,
      registrationAllowedUntil: "2026-12-03T12:10:00.000Z",
    });
    registerMock.mockResolvedValueOnce({ ok: true });
    verifyMock.mockResolvedValueOnce({
      ok: true,
      verifiedAt: "2026-12-03T12:00:00.000Z",
    });
    await act(async () => {
      setInputValue(input, "C".repeat(20));
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Passkey registered and verified"
    );
  });
});
