import { describe, expect, it } from "vitest";

import { canonicalRequestPath } from "./request-path.ts";

describe("canonicalRequestPath", () => {
  it.each([
    ["/api/auth/sign-in/email", "/api/auth/sign-in/email"],
    // Lower case.
    ["/API/Auth/Sign-In/Email", "/api/auth/sign-in/email"],
    // Repeated slashes collapse; trailing slashes go.
    ["//api///auth//sign-out", "/api/auth/sign-out"],
    ["/api/auth/sign-out/", "/api/auth/sign-out"],
    ["/api/auth/sign-out///", "/api/auth/sign-out"],
    // One percent-decoding pass.
    ["/api/auth/sign%2Dout", "/api/auth/sign-out"],
    ["/api/auth/%53ign-out", "/api/auth/sign-out"],
    ["/api/auth/caf%C3%A9", "/api/auth/café"],
    ["/api/auth/sign%252Dout", "/api/auth/sign%2dout"],
    ["/api/auth/a%252Fb", "/api/auth/a%2fb"],
    // The root and the empty path.
    ["/", "/"],
    ["///", "/"],
    ["", "/"],
  ])("maps %j to %j", (pathname, canonical) => {
    expect(canonicalRequestPath(pathname)).toBe(canonical);
  });

  it.each([
    // An encoded slash, backslash or NUL, in either letter case.
    "/api/auth/api-key%2Fcreate",
    "/api/auth/api-key%2fcreate",
    "/api/auth/sign-in%5Cemail",
    "/api/auth/sign-in%5cemail",
    "/api/auth/get-session%00",
    // A backslash or NUL that is not encoded.
    "/api/auth\\api-key",
    "/api/auth/get-session\u0000",
    // A malformed encoding.
    "/api/auth/get-session%",
    "/api/auth/get-session%2",
    "/api/auth/get-session%zz",
    "/api/auth/%E0%A4%A",
    "/api/auth/%C3",
  ])("has no canonical form for %j", (pathname) => {
    expect(canonicalRequestPath(pathname)).toBeNull();
  });

  it("gives every spelling of one path the same canonical form", () => {
    const spellings = [
      "/api/auth/api-key/list",
      "/API/AUTH/API-KEY/LIST",
      "//api//auth//api-key//list//",
      "/api/auth/api%2Dkey/list/",
      "/%61pi/%41uth/api-key/list",
    ];
    expect(new Set(spellings.map(canonicalRequestPath))).toEqual(
      new Set(["/api/auth/api-key/list"])
    );
  });

  it("is stable when applied to its own result", () => {
    for (const pathname of ["/A//b/", "/api/auth/x%2Dy", "/"]) {
      const once = canonicalRequestPath(pathname);
      expect(once).not.toBeNull();
      expect(canonicalRequestPath(String(once))).toBe(once);
    }
  });

  it("handles a long run of slashes without delay", () => {
    const started = performance.now();
    expect(canonicalRequestPath(`${"/".repeat(500_000)}a`)).toBe("/a");
    expect(canonicalRequestPath(`/a${"/".repeat(500_000)}b`)).toBe("/a/b");
    expect(canonicalRequestPath(`/a${"/".repeat(500_000)}`)).toBe("/a");
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
