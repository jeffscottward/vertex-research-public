import { describe, expect, it } from "vitest";
import {
  API_CSP,
  API_HTML_CSP,
  applyApiSecurityHeaders,
  applySecurityHeaders,
  BASE_CSP,
  createScriptNonce,
  scriptCsp,
  scriptNonceFromCsp,
} from "./security-headers";

const directives = (csp: string | null): Record<string, string> =>
  Object.fromEntries(
    (csp ?? "").split("; ").map((directive) => {
      const [name = "", ...sources] = directive.split(" ");
      return [name, sources.join(" ")];
    })
  );

describe("security headers (audit P1-7)", () => {
  it("forbids framing and sets the baseline headers", () => {
    const headers = new Headers();
    applySecurityHeaders(headers, "http:", null);
    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(headers.get("Content-Security-Policy")).toBe(BASE_CSP);
    expect(BASE_CSP).toBe(
      "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; worker-src 'self'; frame-src 'none'; media-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'"
    );
    expect(headers.get("Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin"
    );
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Strict-Transport-Security")).toBeNull();
  });

  it("adds HSTS only behind https", () => {
    const headers = new Headers();
    applySecurityHeaders(headers, "http:", "https");
    expect(headers.get("Strict-Transport-Security")).toContain(
      "max-age=31536000"
    );
    const direct = new Headers();
    applySecurityHeaders(direct, "https:", null);
    expect(direct.get("Strict-Transport-Security")).not.toBeNull();
  });

  it("adds a nonce-only script-src for page responses", () => {
    const nonce = createScriptNonce();
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/u);
    expect(createScriptNonce()).not.toBe(nonce);
    const headers = new Headers();
    applySecurityHeaders(headers, "http:", null, nonce);
    const csp = headers.get("Content-Security-Policy");
    expect(csp).toBe(`${BASE_CSP}; script-src 'self' 'nonce-${nonce}'`);
    expect(directives(csp)["script-src"]).toBe(`'self' 'nonce-${nonce}'`);
    expect(scriptNonceFromCsp(csp)).toBe(nonce);
  });

  it("names each fetch directive once and keeps script-src last", () => {
    const csp = scriptCsp("abc");
    const names = csp.split("; ").map((directive) => directive.split(" ")[0]);
    expect(new Set(names).size).toBe(names.length);
    expect(names.at(-1)).toBe("script-src");
    expect(directives(csp)).toMatchObject({
      "connect-src": "'self'",
      "default-src": "'self'",
      "font-src": "'self'",
      "frame-src": "'none'",
      "img-src": "'self' data:",
      "media-src": "'self'",
      "style-src": "'self' 'unsafe-inline'",
      "worker-src": "'self'",
    });
  });

  it("admits https frames only when the knowledge chat frame is configured", () => {
    const configured = directives(scriptCsp("abc", { externalFrames: true }));
    expect(configured["frame-src"]).toBe("https:");
    expect(configured["media-src"]).toBe("'self'");
    expect(configured["img-src"]).toBe("'self' data:");
    expect(
      directives(scriptCsp("abc", { externalFrames: false }))["frame-src"]
    ).toBe("'none'");
  });

  it("admits https media and images only when the external media host is configured", () => {
    const configured = directives(scriptCsp("abc", { externalMedia: true }));
    expect(configured["media-src"]).toBe("'self' https:");
    expect(configured["img-src"]).toBe("'self' data: https:");
    expect(configured["frame-src"]).toBe("'none'");
    const unset = directives(scriptCsp("abc", { externalMedia: false }));
    expect(unset["media-src"]).toBe("'self'");
    expect(unset["img-src"]).toBe("'self' data:");
  });

  it("never names a host in the page policy", () => {
    const headers = new Headers();
    applySecurityHeaders(headers, "https:", null, "abc", {
      externalFrames: true,
      externalMedia: true,
    });
    const csp = headers.get("Content-Security-Policy") ?? "";
    expect(csp).toBe(
      scriptCsp("abc", { externalFrames: true, externalMedia: true })
    );
    expect(csp).not.toMatch(/https?:\/\//u);
  });

  it("reads no nonce from a policy without one", () => {
    expect(scriptNonceFromCsp(null)).toBeUndefined();
    expect(scriptNonceFromCsp(BASE_CSP)).toBeUndefined();
    expect(scriptNonceFromCsp(scriptCsp("abc"))).toBe("abc");
  });
});

describe("API response headers", () => {
  it("sets the baseline headers and a deny-all policy", () => {
    const headers = new Headers();
    applyApiSecurityHeaders(headers, "http:", null);
    expect(API_CSP).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(Object.fromEntries(headers)).toEqual({
      "content-security-policy": API_CSP,
      "referrer-policy": "strict-origin-when-cross-origin",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
    });
  });

  it("adds HSTS under https by the same rule as page responses", () => {
    const page = new Headers();
    applySecurityHeaders(page, "https:", null);
    const direct = new Headers();
    applyApiSecurityHeaders(direct, "https:", null);
    const forwarded = new Headers();
    applyApiSecurityHeaders(forwarded, "http:", "https");
    const plain = new Headers();
    applyApiSecurityHeaders(plain, "http:", "http");
    expect(direct.get("Strict-Transport-Security")).toBe(
      page.get("Strict-Transport-Security")
    );
    expect(forwarded.get("Strict-Transport-Security")).toBe(
      page.get("Strict-Transport-Security")
    );
    expect(plain.get("Strict-Transport-Security")).toBeNull();
  });

  it.each([
    "application/json",
    "application/json; charset=utf-8",
    "text/plain",
    "text/htmlx",
    "application/xhtml+xml",
  ])("sets the data policy for the content type %s", (contentType) => {
    const headers = new Headers({ "content-type": contentType });
    applyApiSecurityHeaders(headers, "http:", null);
    expect(headers.get("Content-Security-Policy")).toBe(API_CSP);
  });

  it.each([
    "text/html",
    "text/html; charset=utf-8",
    "Text/HTML;charset=UTF-8",
    " text/html ",
  ])("sets the document policy for the content type %j", (contentType) => {
    const headers = new Headers({ "content-type": contentType });
    applyApiSecurityHeaders(headers, "http:", null);
    expect(API_HTML_CSP).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    );
    expect(headers.get("Content-Security-Policy")).toBe(API_HTML_CSP);
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("X-Frame-Options")).toBe("DENY");
  });

  it("keeps a policy that the handler set on an HTML document", () => {
    const headers = new Headers({
      "content-security-policy": "default-src 'none'; sandbox",
      "content-type": "text/html",
    });
    applyApiSecurityHeaders(headers, "http:", null);
    expect(headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'; sandbox"
    );
  });

  it("keeps every header value that is already set", () => {
    const set = {
      "content-security-policy": "default-src 'none'; sandbox",
      "referrer-policy": "no-referrer",
      "strict-transport-security": "max-age=60",
      "x-content-type-options": "custom",
      "x-frame-options": "SAMEORIGIN",
    };
    const headers = new Headers(set);
    applyApiSecurityHeaders(headers, "https:", null);
    expect(Object.fromEntries(headers)).toEqual(set);
  });
});
