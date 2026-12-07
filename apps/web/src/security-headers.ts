// Security headers for every page response (audit P1-7, sec-20 item 7) and for
// API responses (applyApiSecurityHeaders, used by lib/api-security-headers.ts).
// BASE_CSP is also the static fallback in infra/quant-vps/web/Caddyfile; keep them
// equal. Page responses add a per-request script nonce (see scriptCsp).
//
// Each fetch directive lists what the browser loads (owner of each source):
// - connect-src 'self': oRPC and auth calls on the app origin
//   (features/experience/browser-provider.tsx, components/account/sign-out-client.ts).
// - img-src 'self' data:: /vertex-logo.svg and /favicon.svg (components/brand-mark.tsx,
//   app/layout.tsx), Academy thumbnails (components/portal/academy/academy-gallery.tsx) and the
//   inline SVG check mark in the chat stylesheet (@copilotkit/react-core/v2/styles.css,
//   features/experience/research-chat-view.tsx).
// - style-src 'self' 'unsafe-inline': built stylesheets, plus server-rendered style attributes
//   (chart and layout components under components/portal) and the toast styles that sonner adds
//   as a style element (packages/ui).
// - font-src 'self': Geist font files, always emitted as files (vite.config.ts#keepFontFilesExternal).
// - worker-src 'self': the chart script worker (features/charts/script-runner.ts).
// - media-src 'self': Academy lesson video and captions (components/portal/academy/lesson-video.tsx).
// - frame-src 'none': the app frames nothing of its own.
// Two sources are server-side configuration and are never named in a header: the knowledge chat
// frame (app/(portal)/knowledge/page.tsx, VERTEX_KB_CHAT_URL) and the Academy media host
// (lib/academy-media.ts, VERTEX_ACADEMY_MEDIA_BASE_URL). When one is configured, its directives
// admit the https scheme instead of that host (see CspSourceOptions).
export type CspSourceOptions = Readonly<{
  // The knowledge chat frame is configured: frame-src admits https.
  externalFrames?: boolean;
  // The Academy media host is configured: media-src and img-src admit https.
  externalMedia?: boolean;
}>;

const baseCsp = (options: CspSourceOptions = {}): string =>
  [
    "default-src 'self'",
    "connect-src 'self'",
    options.externalMedia === true
      ? "img-src 'self' data: https:"
      : "img-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "worker-src 'self'",
    options.externalFrames === true ? "frame-src https:" : "frame-src 'none'",
    options.externalMedia === true
      ? "media-src 'self' https:"
      : "media-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");

export const BASE_CSP = baseCsp();

// API responses are data, never documents: nothing may load from them or frame them.
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";

// An API route can also answer with an HTML document: the auth library's own error page under
// /api/auth. That page is styled by one style element and style attributes and loads nothing
// else (no script, image, font or other resource), so its policy admits inline styles only. It
// has no base element and no form, so both are refused too.
export const API_HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

const HSTS_VALUE = "max-age=31536000; includeSubDomains";

// 16 random bytes, base64: no HTML escape characters, so vinext accepts it.
export function createScriptNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

// Same-origin script files load as before; inline scripts (the RSC payload
// vinext streams) run only with this request's nonce. vinext reads the nonce
// back from the request's Content-Security-Policy header and stamps it on its
// own scripts; the root layout stamps it on the theme bootstrap.
export function scriptCsp(
  nonce: string,
  options: CspSourceOptions = {}
): string {
  return `${baseCsp(options)}; script-src 'self' 'nonce-${nonce}'`;
}

// Reads the nonce back from a header that scriptCsp built (the root layout uses
// the request header the proxy set).
export function scriptNonceFromCsp(csp: string | null): string | undefined {
  return csp?.match(
    /(?:^|;)\s*script-src [^;]*'nonce-([A-Za-z0-9+/=]+)'/u
  )?.[1];
}

const isHttps = (protocol: string, forwardedProto: string | null): boolean =>
  protocol === "https:" || forwardedProto === "https";

export function applySecurityHeaders(
  headers: Headers,
  protocol: string,
  forwardedProto: string | null,
  nonce?: string,
  options: CspSourceOptions = {}
) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }
  headers.set(
    "Content-Security-Policy",
    nonce === undefined ? BASE_CSP : scriptCsp(nonce, options)
  );
  if (isHttps(protocol, forwardedProto)) {
    headers.set("Strict-Transport-Security", HSTS_VALUE);
  }
}

const API_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

const isHtmlDocument = (headers: Headers): boolean =>
  /^\s*text\/html\s*(?:;|$)/iu.test(headers.get("Content-Type") ?? "");

// Fills in the headers of an API response. A value that the handler set stays as it is. The
// policy follows the content type: the document policy for text/html, the data policy otherwise.
export function applyApiSecurityHeaders(
  headers: Headers,
  protocol: string,
  forwardedProto: string | null
) {
  for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  if (!headers.has("Content-Security-Policy")) {
    headers.set(
      "Content-Security-Policy",
      isHtmlDocument(headers) ? API_HTML_CSP : API_CSP
    );
  }
  if (
    isHttps(protocol, forwardedProto) &&
    !headers.has("Strict-Transport-Security")
  ) {
    headers.set("Strict-Transport-Security", HSTS_VALUE);
  }
}
