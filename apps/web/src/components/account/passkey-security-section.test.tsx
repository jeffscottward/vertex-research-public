// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPasskeyFactorStatus: vi.fn(),
  registerPasskey: vi.fn(),
  runPasskeyFactorCheck: vi.fn(),
}));

vi.mock("../../lib/passkey-factor-client.ts", () => ({
  getPasskeyFactorStatus: (...args: unknown[]) =>
    mocks.getPasskeyFactorStatus(...args),
  registerPasskey: (...args: unknown[]) => mocks.registerPasskey(...args),
  runPasskeyFactorCheck: (...args: unknown[]) =>
    mocks.runPasskeyFactorCheck(...args),
}));

import { PasskeySecuritySection } from "./passkey-security-section.tsx";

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

describe("PasskeySecuritySection", () => {
  it("displays status counts, adds another passkey with step-up when needed, and handles errors", async () => {
    mocks.getPasskeyFactorStatus
      .mockResolvedValueOnce({ enrolledCount: 1, hasPasskey: true, ok: true })
      .mockResolvedValueOnce({ enrolledCount: 2, hasPasskey: true, ok: true })
      .mockResolvedValueOnce({
        code: "ERR",
        message: "Refresh failed",
        ok: false,
      });

    await act(async () => {
      root.render(<PasskeySecuritySection />);
    });
    expect(container.textContent).toContain("1 passkey enrolled");

    // Requires fresh factor check before registration -> runs step-up then registers
    mocks.registerPasskey
      .mockResolvedValueOnce({
        code: "PASSKEY_REGISTRATION_NOT_ALLOWED",
        message: "Complete a fresh passkey check first",
        ok: false,
      })
      .mockResolvedValueOnce({ ok: true });
    mocks.runPasskeyFactorCheck.mockResolvedValueOnce({
      ok: true,
      verifiedAt: "2026-12-05T12:00:00.000Z",
    });

    const addBtn = findButton("Add another passkey");
    await act(async () => {
      addBtn.click();
    });
    expect(mocks.runPasskeyFactorCheck).toHaveBeenCalledTimes(1);
    expect(mocks.registerPasskey).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("2 passkeys enrolled");
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Passkey added to your account."
    );

    // Step-up failure reports error
    mocks.registerPasskey.mockResolvedValueOnce({
      code: "PASSKEY_REGISTRATION_NOT_ALLOWED",
      message: "Need fresh check",
      ok: false,
    });
    mocks.runPasskeyFactorCheck.mockResolvedValueOnce({
      code: "PASSKEY_CANCELLED",
      message: "Passkey check cancelled.",
      ok: false,
    });
    await act(async () => {
      findButton("Add another passkey").click();
    });
    expect(container.querySelector("[role='alert']")?.textContent).toBe(
      "Passkey check cancelled."
    );

    // Registration failure reports error
    mocks.registerPasskey.mockResolvedValueOnce({
      code: "PASSKEY_CANCELLED",
      message: "Passkey registration cancelled.",
      ok: false,
    });
    await act(async () => {
      findButton("Add another passkey").click();
    });
    expect(container.querySelector("[role='alert']")?.textContent).toBe(
      "Passkey registration cancelled."
    );

    // Direct registration success with double-click guard and status refresh failure
    const regGate = deferred<unknown>();
    mocks.registerPasskey.mockReturnValueOnce(regGate.promise);
    await act(async () => {
      const btn = findButton("Add another passkey");
      btn.click();
      btn.click();
    });
    expect(findButton("Adding passkey...").disabled).toBe(true);
    await act(async () => {
      regGate.resolve({ ok: true });
    });
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Passkey added to your account."
    );
  });

  it("renders 0-passkey disabled state, load error state, and ignores late unmount resolution", async () => {
    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      enrolledCount: 0,
      hasPasskey: false,
      ok: true,
    });
    await act(async () => {
      root.render(<PasskeySecuritySection />);
    });
    expect(container.textContent).toContain("No passkey enrolled");
    expect(findButton("Add another passkey").disabled).toBe(true);

    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      code: "STATUS_FAILED",
      message: "Could not check passkey status.",
      ok: false,
    });
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(<PasskeySecuritySection />);
    });
    expect(container.querySelector("[role='alert']")?.textContent).toBe(
      "Could not check passkey status."
    );

    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      code: "FORBIDDEN",
      forbidden: true,
      message:
        "Passkey management is restricted for read-only viewer sessions.",
      ok: false,
    });
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(<PasskeySecuritySection />);
    });
    expect(container.querySelector("[role='alert']")).toBeNull();
    expect(
      container.querySelector("[data-viewer-restricted='passkeys']")
        ?.textContent
    ).toContain("Viewer restricted");

    const lateGate = deferred<unknown>();
    mocks.getPasskeyFactorStatus.mockReturnValueOnce(lateGate.promise);
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(<PasskeySecuritySection />);
    });
    expect(container.textContent).toContain("Checking passkey status");
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      lateGate.resolve({ enrolledCount: 1, hasPasskey: true, ok: true });
    });
  });

  it("stops add-passkey workflow cleanly if unmounted during registration, step-up, retry, or status refresh", async () => {
    // 1. Unmount during initial registerPasskey
    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      enrolledCount: 1,
      hasPasskey: true,
      ok: true,
    });
    await act(async () => {
      root.render(<PasskeySecuritySection />);
    });
    const gate1 = deferred<unknown>();
    mocks.registerPasskey.mockReturnValueOnce(gate1.promise);
    await act(async () => {
      findButton("Add another passkey").click();
    });
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      gate1.resolve({
        code: "PASSKEY_REGISTRATION_NOT_ALLOWED",
        message: "Need check",
        ok: false,
      });
    });
    expect(mocks.runPasskeyFactorCheck).not.toHaveBeenCalled();

    // 2. Unmount during runPasskeyFactorCheck step-up
    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      enrolledCount: 1,
      hasPasskey: true,
      ok: true,
    });
    await act(async () => {
      root = createRoot(container);
      root.render(<PasskeySecuritySection />);
    });
    const gate2 = deferred<unknown>();
    mocks.registerPasskey.mockResolvedValueOnce({
      code: "PASSKEY_REGISTRATION_NOT_ALLOWED",
      message: "Need check",
      ok: false,
    });
    mocks.runPasskeyFactorCheck.mockReturnValueOnce(gate2.promise);
    await act(async () => {
      findButton("Add another passkey").click();
    });
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      gate2.resolve({ ok: true, verifiedAt: "2026-12-05T12:00:00.000Z" });
    });
    expect(mocks.registerPasskey).toHaveBeenCalledTimes(2);

    // 3. Unmount during second registerPasskey after step-up
    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      enrolledCount: 1,
      hasPasskey: true,
      ok: true,
    });
    await act(async () => {
      root = createRoot(container);
      root.render(<PasskeySecuritySection />);
    });
    const gate3 = deferred<unknown>();
    mocks.registerPasskey
      .mockResolvedValueOnce({
        code: "PASSKEY_REGISTRATION_NOT_ALLOWED",
        message: "Need check",
        ok: false,
      })
      .mockReturnValueOnce(gate3.promise);
    mocks.runPasskeyFactorCheck.mockResolvedValueOnce({
      ok: true,
      verifiedAt: "2026-12-05T12:00:00.000Z",
    });
    await act(async () => {
      findButton("Add another passkey").click();
    });
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      gate3.resolve({ ok: true });
    });

    // 4. Unmount during post-registration status refresh
    mocks.getPasskeyFactorStatus.mockResolvedValueOnce({
      enrolledCount: 1,
      hasPasskey: true,
      ok: true,
    });
    await act(async () => {
      root = createRoot(container);
      root.render(<PasskeySecuritySection />);
    });
    const gate4 = deferred<unknown>();
    mocks.registerPasskey.mockResolvedValueOnce({ ok: true });
    mocks.getPasskeyFactorStatus.mockReturnValueOnce(gate4.promise);
    await act(async () => {
      findButton("Add another passkey").click();
    });
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      gate4.resolve({ enrolledCount: 2, hasPasskey: true, ok: true });
    });
  });
});
