import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { API_CSP, API_HTML_CSP } from "../security-headers.ts";
import { withApiSecurityHeaders } from "./api-security-headers.ts";

const API_ROOT = fileURLToPath(new URL("../app/api", import.meta.url));

const routeFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return routeFiles(path);
      return /^route\.[cm]?[jt]sx?$/u.test(entry.name) ? [path] : [];
    })
    .sort();

const HTTP_METHODS = "GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS";
// A constant export ends with `;` at the end of its line (`export const GET = handle;`), so
// `export const GET = handle || run;` or a statement that continues on the next line is not
// read as the constant `handle`.
const METHOD_EXPORT = new RegExp(
  `^export const (${HTTP_METHODS}) = ([A-Za-z_$][\\w$]*)(\\(|;[ \\t]*$)`,
  "gmu"
);
// Every form that can export a method, so a form METHOD_EXPORT does not accept is counted
// as unsupported: declarations, `export { GET }`, destructuring (`export const { GET } = ...`)
// and `export *` (which can re-export a method from another module).
const ANY_METHOD_EXPORT = new RegExp(
  [
    `^export\\s+(?:default\\s+)?(?:const|let|var|async\\s+function|function)\\s+(?:${HTTP_METHODS})\\b`,
    `^export\\s*\\{[^}]*\\b(?:${HTTP_METHODS})\\b`,
    `^export\\s+(?:const|let|var)\\s*[{[][^=]*\\b(?:${HTTP_METHODS})\\b`,
    "^export\\s*\\*",
  ].join("|"),
  "gmu"
);
const HELPER_IMPORT =
  /^import \{ withApiSecurityHeaders \} from "(?:\.\.\/)+lib\/api-security-headers\.ts";$/mu;

// Every HTTP method export of a route file must be the helper's result: either
// `export const POST = withApiSecurityHeaders(...)` or `export const POST = handle` where
// `const handle = withApiSecurityHeaders(...)` is declared in the same file.
const unwrappedExports = (source: string): string[] => {
  const problems: string[] = [];
  if (!HELPER_IMPORT.test(source)) problems.push("helper import missing");
  const wrapped = new Set<string>();
  let found = 0;
  for (const [, method = "", value = "", call = ""] of source.matchAll(
    METHOD_EXPORT
  )) {
    found += 1;
    const direct = value === "withApiSecurityHeaders" && call === "(";
    const viaConstant =
      call !== "(" &&
      // The constant name is compared as text, not as a pattern.
      source
        .split("\n")
        .some((line) =>
          line.startsWith(`const ${value} = withApiSecurityHeaders(`)
        );
    if (direct || viaConstant) wrapped.add(method);
    else problems.push(`${method} is not wrapped`);
  }
  const declared = source.match(ANY_METHOD_EXPORT)?.length ?? 0;
  if (declared !== found) problems.push("unsupported method export form");
  if (found === 0) problems.push("no method export");
  return problems;
};

describe("withApiSecurityHeaders", () => {
  it("adds the API headers to a handler's response and keeps its status and body", async () => {
    const handler = vi.fn(async () =>
      Response.json({ ok: true }, { status: 201, statusText: "Created" })
    );
    const request = new Request("http://app.test/api/example", {
      method: "POST",
    });
    const response = await withApiSecurityHeaders(handler)(request);
    expect(handler).toHaveBeenCalledWith(request);
    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Created");
    expect(await response.json()).toEqual({ ok: true });
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-security-policy": API_CSP,
      "content-type": "application/json",
      "referrer-policy": "strict-origin-when-cross-origin",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
    });
  });

  it("adds HSTS for an https URL or an https forwarded protocol", async () => {
    const wrapped = withApiSecurityHeaders(() => new Response(null));
    const direct = await wrapped(new Request("https://app.test/api/example"));
    const forwarded = await wrapped(
      new Request("http://app.test/api/example", {
        headers: { "x-forwarded-proto": "https" },
      })
    );
    const plain = await wrapped(new Request("http://app.test/api/example"));
    expect([
      direct.headers.get("Strict-Transport-Security"),
      forwarded.headers.get("Strict-Transport-Security"),
      plain.headers.get("Strict-Transport-Security"),
    ]).toEqual([
      "max-age=31536000; includeSubDomains",
      "max-age=31536000; includeSubDomains",
      null,
    ]);
  });

  it("keeps a header value that the handler set", async () => {
    const response = await withApiSecurityHeaders(
      () =>
        new Response("private", {
          headers: {
            "Cache-Control": "private, no-store, max-age=0",
            "Referrer-Policy": "no-referrer",
          },
        })
    )(new Request("https://app.test/api/example"));
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(response.headers.get("Cache-Control")).toBe(
      "private, no-store, max-age=0"
    );
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("keeps every cookie of a response and works on a response with fixed headers", async () => {
    const cookies = new Headers();
    cookies.append("set-cookie", "a=1; Path=/");
    cookies.append("set-cookie", "b=2; Path=/");
    const withCookies = await withApiSecurityHeaders(
      () => new Response(null, { headers: cookies, status: 204 })
    )(new Request("http://app.test/api/example"));
    expect(withCookies.status).toBe(204);
    expect(withCookies.headers.getSetCookie()).toEqual([
      "a=1; Path=/",
      "b=2; Path=/",
    ]);
    const redirect = await withApiSecurityHeaders(() =>
      Response.redirect("http://app.test/sign-in", 302)
    )(new Request("http://app.test/api/example"));
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("location")).toBe("http://app.test/sign-in");
    expect(redirect.headers.get("X-Frame-Options")).toBe("DENY");
  });

  it.each([
    [204, "No Content", {}],
    [304, "Not Modified", { etag: '"v1"' }],
    [302, "Found", { location: "/sign-in" }],
    // The MCP endpoint's answer to a request of notifications only.
    [202, "Accepted", {}],
  ] as const)(
    "keeps a %i response without a body as it is and adds the headers",
    async (status, statusText, handlerHeaders) => {
      const response = await withApiSecurityHeaders(
        () =>
          new Response(null, { headers: handlerHeaders, status, statusText })
      )(new Request("https://app.test/api/example", { method: "POST" }));
      expect(response.status).toBe(status);
      expect(response.statusText).toBe(statusText);
      expect(response.body).toBeNull();
      expect(await response.text()).toBe("");
      expect(Object.fromEntries(response.headers)).toEqual({
        ...handlerHeaders,
        "content-security-policy": API_CSP,
        "referrer-policy": "strict-origin-when-cross-origin",
        "strict-transport-security": "max-age=31536000; includeSubDomains",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
      });
    }
  );

  it("sets the document policy on an HTML answer and the data policy on a JSON answer", async () => {
    const request = new Request("http://app.test/api/auth/error");
    const page = await withApiSecurityHeaders(
      () =>
        new Response("<!DOCTYPE html><style>p{margin:0}</style><p>Error</p>", {
          headers: { "Content-Type": "text/html" },
        })
    )(request);
    const data = await withApiSecurityHeaders(() =>
      Response.json({ error: "x" })
    )(request);
    expect(page.headers.get("Content-Security-Policy")).toBe(API_HTML_CSP);
    expect(page.headers.get("Content-Type")).toBe("text/html");
    expect(await page.text()).toContain("<p>Error</p>");
    expect(data.headers.get("Content-Security-Policy")).toBe(API_CSP);
  });

  it("passes a streamed body through", async () => {
    const response = await withApiSecurityHeaders(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start: (controller) => {
              controller.enqueue(new TextEncoder().encode("chunk-1,"));
              controller.enqueue(new TextEncoder().encode("chunk-2"));
              controller.close();
            },
          })
        )
    )(new Request("http://app.test/api/example"));
    expect(await response.text()).toBe("chunk-1,chunk-2");
  });
});

describe("API route files", () => {
  const files = routeFiles(API_ROOT);

  it("finds the route files", () => {
    expect(files.map((file) => relative(API_ROOT, file))).toEqual(
      expect.arrayContaining([
        "auth/[...all]/route.ts",
        "auth/strict-sign-out/route.ts",
        "mcp/route.ts",
        "orpc/[...rest]/route.ts",
      ])
    );
  });

  it.each(files.map((file) => [relative(API_ROOT, file), file] as const))(
    "%s exports only handlers wrapped by withApiSecurityHeaders",
    (_name, file) => {
      expect(unwrappedExports(readFileSync(file, "utf8"))).toEqual([]);
    }
  );

  it("names a route file whose method export is not wrapped", () => {
    const helperImport =
      'import { withApiSecurityHeaders } from "../../../lib/api-security-headers.ts";\n';
    expect(
      unwrappedExports(
        `${helperImport}const handle = withApiSecurityHeaders(run);\nexport const GET = handle;\nexport const POST = withApiSecurityHeaders(run);\n`
      )
    ).toEqual([]);
    expect(
      unwrappedExports(
        `${helperImport}const handle = run;\nexport const GET = handle;\n`
      )
    ).toEqual(["GET is not wrapped"]);
    expect(
      unwrappedExports(`${helperImport}export const POST = run(handle);\n`)
    ).toEqual(["POST is not wrapped"]);
    expect(
      unwrappedExports(
        `${helperImport}export async function GET() {\n  return run();\n}\n`
      )
    ).toEqual(["unsupported method export form", "no method export"]);
    expect(
      unwrappedExports(
        `${helperImport}const GET = withApiSecurityHeaders(run);\nexport { GET };\n`
      )
    ).toEqual(["unsupported method export form", "no method export"]);
    expect(
      unwrappedExports("export const GET = withApiSecurityHeaders(run);\n")
    ).toEqual(["helper import missing"]);
    expect(
      unwrappedExports(
        `${helperImport}const handle = withApiSecurityHeaders(run);\nexport const GET = handle || run;\n`
      )
    ).toEqual(["unsupported method export form", "no method export"]);
    expect(
      unwrappedExports(
        `${helperImport}const handle = withApiSecurityHeaders(run);\nexport const GET = handle\n  .bind(null);\n`
      )
    ).toEqual(["unsupported method export form", "no method export"]);
    expect(
      unwrappedExports(
        `${helperImport}export const { GET } = { GET: withApiSecurityHeaders(run) };\n`
      )
    ).toEqual(["unsupported method export form", "no method export"]);
    expect(
      unwrappedExports(
        `${helperImport}export const POST = withApiSecurityHeaders(run);\nexport * from "./handlers.ts";\n`
      )
    ).toEqual(["unsupported method export form"]);
    expect(unwrappedExports(helperImport)).toEqual(["no method export"]);
  });
});
