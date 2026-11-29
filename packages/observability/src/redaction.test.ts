import { describe, expect, it } from "vitest";

import { REDACTED_ACCOUNT } from "./logger.ts";
import type { SemanticEvent } from "./port.ts";
import {
  containsCredential,
  containsSecretText,
  freezeSnapshot,
  REDACTED,
  redact,
  redactSemanticEvent,
  scrubSecretText,
  TRUNCATED,
} from "./redaction.ts";

const makeSemanticEvent = (
  overrides: Readonly<Record<string, unknown>> = {}
): SemanticEvent => {
  return {
    eventId: "event-1",
    name: "account.updated",
    occurredAt: "2026-01-02T03:04:05.000Z",
    correlation: { requestId: "request-1" },
    ...overrides,
  } as unknown as SemanticEvent;
};

const expectNoSecrets = (value: unknown, secrets: readonly string[]): void => {
  const serialized = JSON.stringify(value);
  for (const secret of secrets) {
    expect(serialized).not.toContain(secret);
  }
};

const expectInvalidSemanticEvent = (input: unknown, secret: string): void => {
  let thrown: unknown;
  try {
    redactSemanticEvent(input as SemanticEvent);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(TypeError);
  expect((thrown as TypeError).message).toBe("Invalid semantic event");
  expect(String(thrown)).not.toContain(secret);
};

describe("free-text secret detection", () => {
  it("finds and scrubs credentials in model text without a length limit", () => {
    const plain = `AAPL closed higher. ${"Momentum held. ".repeat(300)}`;
    expect(containsSecretText(plain)).toBe(false);
    expect(scrubSecretText(plain)).toBe(plain);
    const leaked =
      "Calling the API with api_key=sk-test-123 and Bearer abc.def";
    expect(containsSecretText(leaked)).toBe(true);
    expect(scrubSecretText(leaked)).toBe(
      `Calling the API with api_key=${REDACTED} and Bearer ${REDACTED}`
    );
  });
});

// CodeQL js/polynomial-redos (alert 23). Each `hostile` input makes one detector of the old
// patterns scan the same long run again from every position. The sizes are set so that the old
// code needs about 4 to 15 seconds per row under Node (measured 2026-11-12): well over the limit,
// and a regression still fails within minutes. A linear scan needs a few milliseconds.
describe("free-text scrubbing in linear time", () => {
  const LIMIT_MS = 1000;
  const repeated = (unit: string, size: number): string =>
    unit.repeat(Math.ceil(size / unit.length));
  const timed = (text: string): number => {
    const started = performance.now();
    scrubSecretText(text);
    containsSecretText(text);
    containsCredential(text);
    return performance.now() - started;
  };
  const hostile: ReadonlyArray<readonly [string, string]> = [
    [
      "quoted Basic value, tabs",
      `authorization:"Basic${repeated("\t", 60_000)}`,
    ],
    [
      "quoted Bearer value, tabs",
      `authorization='Bearer${repeated("\t", 60_000)}`,
    ],
    [
      "URL starts before a path marker",
      repeated("http://a/reset-password?", 20_000),
    ],
    [
      "URL starts before a query marker",
      repeated("http://a/verify-email?x", 20_000),
    ],
    [
      "query markers with no token",
      repeated("/api/auth/verify-email?", 400_000),
    ],
    ["scheme characters with no ://", repeated("a.", 40_000)],
    [
      "private key headers with no END",
      repeated("-----BEGIN PRIVATE KEY-----", 600_000),
    ],
    ["JWT starts", repeated("eyJ-", 50_000)],
    ["email local part with no @", repeated("a%", 50_000)],
    ["email domain with no top-level name", `a@${repeated("b.b9", 50_000)}`],
  ];

  it.each(hostile)("scrubs %s within the time limit", (_name, text) => {
    expect(timed(text)).toBeLessThan(LIMIT_MS);
  });

  // These were not slow before. They guard the single-pass helpers and the unchanged patterns
  // against a later change that makes them scan again per marker, token or address.
  it.each([
    ["query markers and tokens", repeated("/verify-email?token%3D", 400_000)],
    ["path markers", repeated("/reset-password/x", 400_000)],
    [
      "auth path markers after a scheme",
      `https://a${repeated("/reset-password/x", 400_000)}`,
    ],
    [
      "auth query tokens after a scheme",
      `https://a/verify-email?${repeated("token%3Dx&", 400_000)}`,
    ],
    ["a chain of email addresses", repeated("a@b.co%", 400_000)],
    ["one long field label", repeated("token", 400_000)],
    ["field label, spaces", `password${repeated(" ", 400_000)}`],
    ["host labels with no tailnet suffix", `${repeated("a.", 400_000)}ts.ne`],
    ["host labels before a tailnet suffix", `${repeated("a.", 400_000)}ts.net`],
    ["tailnet suffixes", repeated(".ts.net", 400_000)],
    ["a long provider key body", `sk-${repeated("a-", 400_000)}`],
    ["a long key body with digits only", `sk-${repeated("a1", 400_000)}`],
    ["a long key body with upper case only", `gsk_${repeated("aB", 400_000)}`],
    ["a long hex key body", `sk-or-v1-${repeated("0a", 400_000)}`],
    ["a long key body with one digit", `sk-${repeated("aB", 400_000)}7`],
    ["a long two-part key body", `re_${repeated("a", 400_000)}_`],
    ["two-part key separators", `re_${repeated("abcdefgh_", 400_000)}`],
    ["provider key prefixes", repeated("sk-re_gsk_phc_", 400_000)],
    [
      "short provider key starts",
      repeated("sk-a1 re_a_ gsk_a phc_B ", 400_000),
    ],
    ["account id starts", repeated("U1 DU F", 400_000)],
    ["cookie header label, spaces", `set-cookie${repeated(" ", 400_000)}x`],
    ["cookie header labels", repeated("set-cookie:", 400_000)],
    ["client address labels", repeated("x-forwarded-", 400_000)],
    ["client address label, spaces", `forwarded${repeated(" ", 400_000)}x`],
    [
      "client address label, colon and spaces",
      `forwarded:${repeated(" ", 400_000)}x`,
    ],
    ["client address labels with no separator", repeated("ip ", 400_000)],
    ["a long client address list", `ip=${repeated("1.1.1.1, ", 400_000)}`],
    ["client address headers", repeated("forwarded: a, b\n", 400_000)],
  ])("stays fast on %s", (_name, text) => {
    expect(timed(text)).toBeLessThan(LIMIT_MS);
  });

  it("scrubs a chain of a million email addresses without a stack overflow", () => {
    const scrubbed = scrubSecretText("a@b.co%".repeat(1_500_000));
    expect(scrubbed.startsWith(`${REDACTED}${REDACTED}`)).toBe(true);
    expect(scrubbed).not.toContain("@");
  });

  it("keeps the bounded log path fast for hostile string values", () => {
    // 60 values of 2,040 characters per event: 0.24 s per event with the old patterns.
    const value = repeated("http://a/reset-password?", 2040);
    const event = Object.fromEntries(
      Array.from({ length: 60 }, (_unused, index) => [`k${index}`, value])
    );
    const started = performance.now();
    for (let index = 0; index < 20; index += 1) redact(event);
    expect(performance.now() - started).toBeLessThan(LIMIT_MS);
  });
});

// What the linear detectors replace. `exact` rows have no secret left in the output, so the whole
// output is pinned. `hidden` rows are texts with several markers, "#" or an escaped "=": only the
// secrets that must be replaced are named. Some other token in such a text may still stay visible
// today (card vrp-redaction-url-gaps); that is not required behavior and is not asserted, so a
// later fix that replaces more does not fail here.
describe("free-text scrubbing rules", () => {
  const R = REDACTED;
  const exact: ReadonlyArray<readonly [string, string]> = [
    // scheme://user:password@ : the scheme starts at a letter on a word boundary.
    ["+http://u:p@h", `+http://${R}@h`],
    ["_x.http://u:p@h", `_x.http://${R}@h`],
    ["see postgres://user:pw@db.test/x", `see postgres://${R}@db.test/x`],
    // Email: leading punctuation of the run stays; an address directly after another one is
    // replaced too, with the separator that started its local part.
    ["..a@b.co x..a@b.co", `..${R} ${R}`],
    [
      "GET /invite?to=alice@example.com%2Cbob@example.com%2Ccarol@example.com 200",
      `GET /invite?to=${R}${R}${R} 200`,
    ],
    ["to=alice@example.com+bob@example.com", `to=${R}${R}`],
    ["range alice@example.com-bob@example.com", `range ${R}${R}`],
    ["x@a.io.y@b.io then a@b.co-@b.co", `${R}${R} then ${R}${R}`],
    // JWT: starts at "eyJ" at the run start or after "-".
    ["abc-eyJx.y.z abc.eyJx.y.z eyJa.b.c-", `abc-${R} abc.${R} ${R}-`],
    // PEM private keys: closed blocks one by one; an open block to the end of the text.
    [
      "k1 -----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY----- mid -----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY----- end",
      `k1 ${R} mid ${R} end`,
    ],
    [
      "a -----BEGIN PRIVATE KEY-----\nabc -----BEGIN EC PRIVATE KEY----- tail",
      `a ${R}`,
    ],
    // Quoted authorization values.
    [
      "authorization: \"Basic \t x\" authorization='Bearer  y'",
      `authorization: "${R}" authorization='${R}'`,
    ],
    // Path tokens.
    [
      "/api/auth/reset-password/T1 /api/auth/verify-email/T2",
      `/api/auth/reset-password/${R} /api/auth/verify-email/${R}`,
    ],
    [
      "/api/auth/verify-email/T1/api/auth/reset-password/T2",
      `/api/auth/verify-email/${R}/api/auth/reset-password/${R}`,
    ],
    [
      "https://app.test/reset-password/T1",
      `https://app.test/reset-password/${R}`,
    ],
    // Query tokens ("%3D" keeps the field-label rule out of these rows).
    [
      "https://h/verify-email?a=1&amp;token%3DT1&b=2",
      `https://h/verify-email?a=1&amp;token%3D${R}&b=2`,
    ],
    [
      "/api/auth/verify-email?token%3DT1#/verify-email?z",
      `/api/auth/verify-email?token%3D${R}#/verify-email?z`,
    ],
    [
      "/api/auth/verify-email?token%3DT1&x=https://h/reset-password?token%3DT2",
      `/api/auth/verify-email?token%3D${R}&x=https://h/reset-password?token%3D${R}`,
    ],
    ["https://h/verify-email?token=T1", `https://h/verify-email?token=${R}`],
    // Every marker and every token value of a run (card vrp-redaction-url-gaps).
    [
      "https://h/reset-password/T1/verify-email/T2",
      `https://h/reset-password/${R}/verify-email/${R}`,
    ],
    [
      "https://h/verify-email?token%3DT1&token%3DT2",
      `https://h/verify-email?token%3D${R}&token%3D${R}`,
    ],
    [
      "https://h/verify-email?token%3DT1#https://h/verify-email?token%3DT2",
      `https://h/verify-email?token%3D${R}#https://h/verify-email?token%3D${R}`,
    ],
    [
      "/api/auth/reset-password?token%3DT1",
      `/api/auth/reset-password?token%3D${R}`,
    ],
    [
      "https://h/verify-email?x#token%3DT1",
      `https://h/verify-email?x#token%3D${R}`,
    ],
    [
      "/api/auth/verify-email?token%3DT1&token%3DT2 /api/auth/reset-password?token%3DT3",
      `/api/auth/verify-email?token%3D${R}&token%3D${R} /api/auth/reset-password?token%3D${R}`,
    ],
    // A token name inside a value already replaced starts no second cut.
    [
      "https://h/verify-email?token%3Da/token%3DT1&b",
      `https://h/verify-email?token%3D${R}&b`,
    ],
    // A token in a fragment right after the marker, and a query token after a path token.
    [
      "https://h/reset-password#token%3DT1",
      `https://h/reset-password#token%3D${R}`,
    ],
    [
      "https://h/verify-email/T1?token%3DT2",
      `https://h/verify-email/${R}?token%3D${R}`,
    ],
    [
      "/api/auth/verify-email/T1?token%3DT2",
      `/api/auth/verify-email/${R}?token%3D${R}`,
    ],
  ];

  it.each(exact)("scrubs %j", (text, scrubbed) => {
    expect(scrubSecretText(text)).toBe(scrubbed);
    expect(containsSecretText(text)).toBe(true);
  });

  // No URL password, email, key or token is in these: nothing is replaced.
  it.each([
    "%@b.co a@b.c",
    "eyJ.y.z",
    "-----END PRIVATE KEY----- only",
    "https://h/reset-password/",
    "https://h/reset-password?a=1 http://reset-password/x",
    "https://h/reset-password?token%3D",
  ])("leaves %j as it is", (text) => {
    expect(scrubSecretText(text)).toBe(text);
    expect(containsSecretText(text)).toBe(false);
  });

  const hidden: ReadonlyArray<readonly [string, readonly string[]]> = [
    [
      "https://app.test/reset-password/SECRET1/verify-email/SECRET2",
      ["SECRET1", "SECRET2"],
    ],
    [
      "/api/auth/reset-password/SECRET1/api/auth/verify-email/SECRET2,https://h/verify-email/SECRET3",
      ["SECRET1", "SECRET2", "SECRET3"],
    ],
    ["/api/auth/verify-email/SECRET1,https://h/x", ["SECRET1"]],
    ["/api/auth/reset-password/SECRET1 /x/reset-password/SECRET2", ["SECRET1"]],
    [
      "/api/auth/verify-email?token%3DSECRET1&token%3DSECRET2 /api/auth/reset-password?token%3DSECRET3",
      ["SECRET1", "SECRET2", "SECRET3"],
    ],
    ["https://h/verify-email?x#y/reset-password?token%3DSECRET1", ["SECRET1"]],
    [
      "/api/auth/verify-email?token%3DSECRET1/api/auth/verify-email?token%3DSECRET2&x=https://h/reset-password?token%3DSECRET3",
      ["SECRET1", "SECRET2", "SECRET3"],
    ],
    [
      "https://h/verify-email?token%3DSECRET1#https://h/verify-email?token%3DSECRET2",
      ["SECRET1", "SECRET2"],
    ],
    ["https://h/verify-email?x#token%3DSECRET1", ["SECRET1"]],
    ["https://h/verify-email?a#b&/verify-email?c#token%3DSECRET1", ["SECRET1"]],
    // A marker outside an http(s) URL and an /api/auth path, and a token before the marker: no
    // secret is required to be hidden (a later hardening may hide these too).
    ["http://verify-email?token%3DSECRET1", []],
    ["/x/verify-email?token%3DSECRET1", []],
    ["/api/auth/verify-email?mytoken%3DSECRET1", []],
    ["token%3DSECRET1&https://h/reset-password?q", []],
    // A scheme that does not start at a letter on a word boundary, and "eyJ" inside a word.
    ["1http://u:SECRET1@h _http://u:SECRET2@h 9://a:SECRET3@c", []],
    ["abceyJx.y.z _eyJa.b.c", []],
  ];

  it.each(hidden)("hides the named secrets of %j", (text, secrets) => {
    const scrubbed = scrubSecretText(text);
    expect(typeof scrubbed).toBe("string");
    expectNoSecrets(scrubbed, secrets);
  });

  it("flags a URL password behind a scheme", () => {
    expect(containsCredential("+http://u:p@h")).toBe(true);
    expect(containsCredential("_x.http://u:p@h")).toBe(true);
    expect(containsCredential("9://a:b@c then ftp://u:p@h")).toBe(true);
    // Unicode case folding: U+017F counts as "s" and U+212A as "k", so both are scheme letters
    // for this gate.
    expect(containsCredential("http\u017f://user:pass@host")).toBe(true);
    expect(containsCredential("a\u212a://user:pass@host")).toBe(true);
    // Not a scheme at a word boundary. What the gate answers is not pinned (card
    // vrp-redaction-url-gaps); the texts only have to pass through it.
    for (const text of [
      "1http://u:p@h and _http://u:p@h",
      "_\u212ax://user:pass@host",
    ])
      expect(typeof containsCredential(text)).toBe("boolean");
  });
});

// Set-Cookie header lines, IBKR account identifiers, provider API keys, tailnet host names and
// client address fields. Key fixtures are assembled from parts, so no key-shaped literal is stored.
describe("free-text scrubbing of headers, account ids, provider keys and host names", () => {
  const R = REDACTED;
  // The account marker is the one the logger has always written for an account id.
  const A = REDACTED_ACCOUNT;
  // Synthetic keys in each provider's shape. MIXED holds lower-case letters, upper-case letters
  // and digits; HEX is 64 hex characters.
  const MIXED = "aB3dE6gH9jK2";
  const HEX = "0a1b2c3d".repeat(8);
  const providerKeys: ReadonlyArray<readonly [string, string]> = [
    ["an OpenRouter key", `sk-or-v1-${HEX}`],
    ["an OpenRouter key in upper-case hex", `sk-or-v1-${HEX.toUpperCase()}`],
    ["an sk- key", `sk-${MIXED.repeat(4)}`],
    ["an sk- key of 32 characters", `sk-${MIXED.repeat(3).slice(0, 32)}`],
    ["an sk- key with underscores", `sk-${MIXED}_${MIXED}_${MIXED}`],
    [
      "an sk-proj- key",
      `sk-proj-${MIXED.repeat(3)}_${MIXED.repeat(3)}-${MIXED}`,
    ],
    ["an sk-ant- key", `sk-ant-api03-${MIXED.repeat(4)}-${MIXED.repeat(3)}AA`],
    ["a Resend key", `re_${MIXED.slice(0, 8)}_${MIXED.repeat(2)}`],
    ["a Resend key with one digit", `re_abcdefgh_${"b".repeat(23)}7`],
    ["a Groq key", `gsk_${MIXED.repeat(4)}${MIXED.slice(0, 4)}`],
    ["a Groq key of 32 characters", `gsk_${MIXED.repeat(3).slice(0, 32)}`],
    ["a PostHog key", `phc_${MIXED.repeat(3)}${MIXED.slice(0, 7)}`],
  ];
  // "sk-" keys whose first 32 characters hold a hyphen: replaced in stored text, and not counted
  // as a credential that refuses the text.
  const scrubbedOnly: readonly string[] = [
    `sk-ant-api03-${MIXED}-${MIXED.repeat(4)}AA`,
    `sk-proj-${MIXED.slice(0, 6)}-${MIXED.repeat(3)}`,
    `sk-${MIXED.slice(0, 6)}-${MIXED}_${MIXED}-${MIXED}`,
  ];

  const exact: ReadonlyArray<readonly [string, string]> = [
    // Set-Cookie: the whole header value goes, in every spelling of the label.
    [
      "Set-Cookie: session=abc123; Path=/; HttpOnly; Secure",
      `Set-Cookie: ${R}`,
    ],
    ["set-cookie: a=1; Max-Age=60, b=2; Path=/", `set-cookie: ${R}`],
    ["Set_Cookie: sid=xyz; SameSite=Lax", `Set_Cookie: ${R}`],
    ["setcookie: sid=xyz; SameSite=Lax", `setcookie: ${R}`],
    ["SET-COOKIE=sid=xyz; Domain=app.test", `SET-COOKIE=${R}`],
    ["set.cookie = sid=xyz; Path=/", `set.cookie = ${R}`],
    [
      "HTTP/1.1 200 OK\r\nSet-Cookie: a=1; Path=/\r\nSet-Cookie: b=2; Path=/\r\nContent-Length: 2",
      `HTTP/1.1 200 OK\r\nSet-Cookie: ${R}\r\nSet-Cookie: ${R}\r\nContent-Length: 2`,
    ],
    [
      'response {"set-cookie":"sid=xyz; Path=/; HttpOnly","status":200}',
      `response {"set-cookie":"${R}","status":200}`,
    ],
    ["x 'Set-Cookie': 'sid=xyz; Path=/' y", `x 'Set-Cookie': '${R}' y`],
    ["upstream x-set-cookie: sid=xyz; Path=/", `upstream x-set-cookie: ${R}`],
    // IBKR account identifiers: U, DU, F or DF and 6 to 9 digits, as a whole word.
    ["account U123456 filled", `account ${A} filled`],
    ["account U123456789 filled", `account ${A} filled`],
    ["paper DU1234567, live U7654321.", `paper ${A}, live ${A}.`],
    ["advisor F1234567 and DF7654321", `advisor ${A} and ${A}`],
    ["(U1234567)/DU1234567:F1234567", `(${A})/${A}:${A}`],
    // Tailnet host names: every label up to ts.net.
    [
      "open https://rig.example-tailnet.ts.net:3451/x",
      `open https://${R}:3451/x`,
    ],
    ["ssh vps.tail000000.ts.net now", `ssh ${R} now`],
    ["host=a.b.example.ts.net.", `host=${R}.`],
    ["RIG.TAILNET.TS.NET", R],
    ["tailnet.ts.net", R],
    // Client address fields in free text. A key=value or JSON-style field loses its one value, and
    // the fields after it stay.
    ["ip=203.0.113.7", `ip=${R}`],
    ["ip=203.0.113.7 status=200 path=/x", `ip=${R} status=200 path=/x`],
    ['{"ip":"203.0.113.7","ok":true}', `{"ip":"${R}","ok":true}`],
    ["client_ip: 203.0.113.7 port=443", `client_ip: ${R} port=443`],
    ["clientIp=2001:db8::1 path=/x", `clientIp=${R} path=/x`],
    ["remote-ip: 203.0.113.7", `remote-ip: ${R}`],
    [
      "x_forwarded_for=203.0.113.7 status=200",
      `x_forwarded_for=${R} status=200`,
    ],
    ["cfConnectingIp=203.0.113.7 ray=abc", `cfConnectingIp=${R} ray=abc`],
    ["forwarded=for=203.0.113.7 status=200", `forwarded=${R} status=200`],
    // An address header (its name, then a colon) holds a list: the value goes up to the line end.
    ["X-Forwarded-For: 203.0.113.7", `X-Forwarded-For: ${R}`],
    [
      "X-Forwarded-For: 203.0.113.7, 198.51.100.2, 2001:db8::1",
      `X-Forwarded-For: ${R}`,
    ],
    ["x_forwarded_for: 203.0.113.7, 198.51.100.2", `x_forwarded_for: ${R}`],
    ["xforwardedfor : 203.0.113.7 , 198.51.100.2", `xforwardedfor : ${R}`],
    ["X-Real-IP: 203.0.113.7", `X-Real-IP: ${R}`],
    ["XRealIp: 203.0.113.7 via 198.51.100.2", `XRealIp: ${R}`],
    ["CF-Connecting-IP: 203.0.113.7", `CF-Connecting-IP: ${R}`],
    ["cf_connecting_ip: 203.0.113.7, 198.51.100.2", `cf_connecting_ip: ${R}`],
    ["Forwarded: for=203.0.113.7", `Forwarded: ${R}`],
    ["FORWARDED : By=203.0.113.43", `FORWARDED : ${R}`],
    ["forwarded:proto=https;host=app.test", `forwarded:${R}`],
    ["Forwarded: host=app.test, for=198.51.100.3", `Forwarded: ${R}`],
    [
      "Forwarded: for=203.0.113.7;by=198.51.100.2, for=198.51.100.3",
      `Forwarded: ${R}`,
    ],
    [
      'Forwarded: for="[2001:db8::1]:4711";proto=https, for=198.51.100.3',
      `Forwarded: ${R}`,
    ],
    [
      'request {"x-forwarded-for":"203.0.113.7, 198.51.100.2","status":200}',
      `request {"x-forwarded-for":"${R}","status":200}`,
    ],
    [
      "x 'forwarded': 'for=203.0.113.7, for=198.51.100.3' y",
      `x 'forwarded': '${R}' y`,
    ],
    [
      "GET /x HTTP/1.1\r\nX-Forwarded-For: 203.0.113.7, 198.51.100.2\r\nCF-Connecting-IP: 203.0.113.7\r\nAccept: text/plain",
      `GET /x HTTP/1.1\r\nX-Forwarded-For: ${R}\r\nCF-Connecting-IP: ${R}\r\nAccept: text/plain`,
    ],
    [
      "X-Real-IP: 203.0.113.7\nForwarded: for=203.0.113.7, for=198.51.100.3\nHost: app.test",
      `X-Real-IP: ${R}\nForwarded: ${R}\nHost: app.test`,
    ],
  ];

  it.each(exact)("scrubs %j", (text, scrubbed) => {
    expect(scrubSecretText(text)).toBe(scrubbed);
    expect(containsSecretText(text)).toBe(true);
    // A second pass changes nothing.
    expect(scrubSecretText(scrubbed)).toBe(scrubbed);
  });

  it.each(providerKeys)(
    "scrubs %s and counts it as a credential",
    (_shape, key) => {
      expect(scrubSecretText(key)).toBe(R);
      expect(scrubSecretText(`calling with ${key}, then retry`)).toBe(
        `calling with ${R}, then retry`
      );
      expect(scrubSecretText(`"${key}"`)).toBe(`"${R}"`);
      expect(scrubSecretText(`key:${key}\nnext`)).toBe(`key:${R}\nnext`);
      expect(containsSecretText(key)).toBe(true);
      expect(containsCredential(key)).toBe(true);
      expect(containsCredential(`model call failed for ${key}.`)).toBe(true);
      // Repeated checks of the same text give the same answer.
      expect(containsCredential(key)).toBe(true);
    }
  );

  it.each(scrubbedOnly)(
    "scrubs %j without counting it as a credential",
    (key) => {
      expect(scrubSecretText(`calling with ${key}, then retry`)).toBe(
        `calling with ${R}, then retry`
      );
      expect(containsSecretText(key)).toBe(true);
      expect(containsCredential(key)).toBe(false);
    }
  );

  // Near misses: nothing here is a header value, an account id, a provider key, a tailnet host
  // name or a client address field.
  const unchanged: readonly string[] = [
    // Too few or too many digits, a lower-case prefix, or part of a longer word.
    "U12345",
    "DU12345",
    "U1234567890",
    "u1234567",
    "UUID1234567",
    "XU1234567",
    "U1234567X",
    "U_1234567",
    "SKU1234567",
    "F12345 and DF1234",
    // Ordinary identifiers and slugs that start like a key prefix.
    "re_entry_signal_threshold_value_long_name",
    "re_balance_portfolioweightsvalues",
    "re_balance_portfolioweightsvalues_V2",
    "re_export_someVeryLongCamelCaseIdentifier",
    "re_render_componentWithLargeProps",
    "sk-hynix-memory-outlook-report-long-slug",
    "sk-learn-model-Version2-checkpoint",
    "sk-learn-model-Version2-checkpoint-final",
    "phc_projectnamewithoutanydigits",
    "gsk_lowercaseonlyidentifiername",
    // sk-or-v1-: 63 or 65 hex characters, or characters that are not hex.
    `sk-or-v1-${HEX.slice(0, 63)}`,
    `sk-or-v1-${HEX}0`,
    `sk-or-v1-${"g".repeat(64)}`,
    // sk-: fewer than 32 characters, fewer than two digits, or no upper-case letter.
    "sk-short",
    `sk-${MIXED.repeat(3).slice(0, 31)}`,
    `sk-${"aB".repeat(16)}7`,
    `sk-${"a1".repeat(16)}`,
    `sk-proj-${"a1".repeat(16)}`,
    `sk-ant-api03-${"ab".repeat(16)}`,
    // re_: a first part of 7 or 9, a second part of 23 or 25, one part only, no digit, or a
    // longer identifier that only starts in this shape.
    `re_${MIXED.slice(0, 7)}_${MIXED.repeat(2)}`,
    `re_${MIXED.slice(0, 9)}_${MIXED.repeat(2)}`,
    `re_${MIXED.slice(0, 8)}_${MIXED.repeat(2).slice(0, 23)}`,
    `re_${MIXED.slice(0, 8)}_${MIXED.repeat(2)}a`,
    `re_${MIXED.repeat(3)}`,
    `re_abcdefgh_${"b".repeat(24)}`,
    `re_ABCDEFGH_${"B".repeat(24)}`,
    `re_${MIXED.slice(0, 8)}_${MIXED.repeat(2)}_suffix`,
    // gsk_ and phc_: fewer than 32 characters, fewer than two digits, no upper-case letter, or
    // a separator in the body.
    `gsk_${MIXED.repeat(3).slice(0, 31)}`,
    `phc_${MIXED.repeat(3).slice(0, 31)}`,
    `gsk_${"aB".repeat(16)}7 phc_${"aB".repeat(16)}7`,
    `gsk_${"a1".repeat(16)} phc_${"a1".repeat(16)}`,
    `gsk_${MIXED}_${MIXED.repeat(2)}`,
    `phc_${MIXED}-${MIXED.repeat(2)}`,
    // Another prefix, or a prefix inside a word.
    `sk_${MIXED.repeat(3)}`,
    `pk-${MIXED.repeat(3)}`,
    `task-${MIXED.repeat(3)}`,
    `desk-${MIXED.repeat(3)}`,
    `pre_${MIXED.slice(0, 8)}_${MIXED.repeat(2)}`,
    `store_re_${MIXED.slice(0, 8)}_${MIXED.repeat(2)}`,
    `xgsk_${MIXED.repeat(3)}`,
    `my-phc_${MIXED.repeat(3)}`,
    `re-${MIXED.repeat(3)}`,
    // Other domains, and ts.net without a host label.
    "example.net",
    "ts.net",
    "see https://example.net/ts.net/page",
    "notes.ts.network",
    "example.ts.nets",
    "rig.ts-net",
    // Words that only contain a field name, and field names without a value separator.
    "zip: 12345",
    "ship=fast",
    "tip: buy low",
    "ip routing table",
    "forwarded to the desk",
    "forwarded-for-review: yes",
    "order forwarded: id=7 status=filled",
    "message forwarded: see ticket 12",
    "forwarded: format=pdf",
    "the x-forwarded-for header",
    "vip: gold",
    "the reset-cookie: step",
    "set cookie later",
  ];

  it.each(unchanged)("leaves %j as it is", (text) => {
    expect(scrubSecretText(text)).toBe(text);
    expect(containsSecretText(text)).toBe(false);
    expect(containsCredential(text)).toBe(false);
  });

  it("does not treat account ids, host names, cookies or addresses as refused credentials", () => {
    for (const text of [
      "account U1234567",
      "rig.example-tailnet.ts.net",
      "Set-Cookie: a=1; Path=/",
      "ip=203.0.113.7",
    ])
      expect(containsCredential(text)).toBe(false);
  });

  it("treats client address keys as sensitive in structured values", () => {
    const keys = [
      "cfConnectingIp",
      "CF-Connecting-IP",
      "client_ip",
      "clientIp",
      "forwarded",
      "ip",
      "IP",
      "remoteIp",
      "x-forwarded-for",
      "X-Real-IP",
    ];
    const nested = (ip: string) => [{ request: { ip, path: "/x" } }];
    const input = {
      ...Object.fromEntries(
        keys.map((key, index) => [key, `203.0.113.${index + 1}, 198.51.100.1`])
      ),
      nested: nested("203.0.113.11"),
    };
    expect(redact(input)).toEqual({
      ...Object.fromEntries(keys.map((key) => [key, R])),
      nested: nested(R),
    });
    expectNoSecrets(redact(input), ["203.0.113.", "198.51.100."]);
  });

  it("keeps structured keys that only resemble a client address key", () => {
    const input = { description: "d", ship: "s", tip: "t", zip: "z" };
    expect(redact(input)).toEqual(input);
  });

  it("scrubs the new patterns inside structured string values", () => {
    const [, key = ""] = providerKeys[0] ?? [];
    expect(
      redact([
        `key ${key} for U1234567 on rig.example-tailnet.ts.net`,
        ["Set-Cookie: a=1; Path=/"],
        { "Set-Cookie": "a=1; Path=/" },
        { Set_Cookie: "a=1; Path=/" },
      ])
    ).toEqual([
      `key ${R} for ${A} on ${R}`,
      [`Set-Cookie: ${R}`],
      { "Set-Cookie": R },
      { Set_Cookie: R },
    ]);
  });
});

describe("credential detection", () => {
  it("flags only high-precision credentials", () => {
    expect(
      containsCredential(
        "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----"
      )
    ).toBe(true);
    expect(containsCredential("Authorization: Bearer abcdef123456")).toBe(true);
    expect(containsCredential("Basic dXNlcjpwYXNz")).toBe(true);
    expect(containsCredential("Basic plan")).toBe(false);
    expect(containsCredential("postgres://user:pw@db.test/x")).toBe(true);
    for (const text of [
      "System prompt: you are a market analyst",
      "input_tokens: 10",
      "contact analyst@domain.test",
      "Bearer market",
    ])
      expect(containsCredential(text)).toBe(false);
  });
});

describe("redact", () => {
  it("recursively removes every prohibited observability field without mutating the input", () => {
    const input = {
      safe: "kept",
      password: "password-value",
      nested: {
        access_token: "access-token-value",
        refreshToken: "refresh-token-value",
        cookie: "session=raw-cookie",
        authorization: "Bearer raw-authorization",
        emailBody: "Reset with raw-email-body",
        email: "member@domain.test",
        address: { street: "1 Private Way", postalCode: "12345" },
        dateOfBirth: "1990-01-02",
        providerPayload: { response: "raw-provider-response" },
        clientSecret: "raw-client-secret",
        apiKey: "raw-api-key",
        prompt: "raw-provider-prompt",
        completion: "raw-provider-completion",
      },
      list: [{ setCookie: "raw-set-cookie" }, { safe: true }],
    };

    const output = redact(input);

    expect(output).toEqual({
      safe: "kept",
      password: REDACTED,
      nested: {
        access_token: REDACTED,
        refreshToken: REDACTED,
        cookie: REDACTED,
        authorization: REDACTED,
        emailBody: REDACTED,
        email: REDACTED,
        address: REDACTED,
        dateOfBirth: REDACTED,
        providerPayload: REDACTED,
        clientSecret: REDACTED,
        apiKey: REDACTED,
        prompt: REDACTED,
        completion: REDACTED,
      },
      list: [{ setCookie: REDACTED }, { safe: true }],
    });
    expect("password" in input.nested).toBe(false);
    expect(input.nested.providerPayload.response).toBe("raw-provider-response");
    return expect(JSON.stringify(output)).not.toMatch(
      /password-value|access-token-value|raw-cookie|member@domain|Private Way|1990|provider-response|client-secret|api-key|provider-prompt|provider-completion/
    );
  });

  it("scrubs secret patterns even when an attacker hides them under an innocent key", () => {
    const output = redact({
      note: "Authorization: Bearer abc.def.ghi token=hidden password: hunter2 contact member@domain.test",
      jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
    });

    const serialized = JSON.stringify(output);
    expect(serialized).not.toContain("abc.def.ghi");
    expect(serialized).not.toContain("hidden");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("member@domain.test");
    return expect(serialized).not.toContain("eyJhbGci");
  });

  it("redacts only valid bounded bare Basic credentials", () => {
    const standardCredential = "dXNlcjpwYXNz";
    const urlCredential = "-zpwYXNz";
    const emptyUsernameCredential = "OnBhc3M=";
    const plusCredential = "+zpwYXNz";
    const slashCredential = "/zpwYXNz";
    const underscoreCredential = "_zpwYXNz";
    const paddedCredential = "YTo=";
    const short = "YQ";
    const invalidRemainder = "AAAAA";
    const noncanonical = "YTp";
    const mixedAlphabet = "+zpw_XNz";
    const colonless = "Y29uY2VwdHM=";
    const malformed = "YTpi=";
    const longCredential = `dXNlcjp4${"YWFh".repeat(255)}`;
    const raisedBoundCredential = `dXNlcjp4${"YWFh".repeat(600)}`;
    const output = redact({
      standard: `before Basic ${standardCredential} after`,
      url: `before Basic ${urlCredential} after`,
      period: `before Basic ${standardCredential}. after`,
      exclamation: `before Basic ${urlCredential}! after`,
      question: `before Basic ${standardCredential}? after`,
      plus: `before Basic ${plusCredential} after`,
      slash: `before Basic ${slashCredential} after`,
      underscore: `before Basic ${underscoreCredential} after`,
      padded: `before Basic ${paddedCredential} after`,
      short: `before Basic ${short} after`,
      invalidRemainder: `before Basic ${invalidRemainder} after`,
      noncanonical: `before Basic ${noncanonical} after`,
      mixedAlphabet: `before Basic ${mixedAlphabet} after`,
      colonless: `before Basic ${colonless} after`,
      malformed: `before Basic ${malformed} after`,
      long: `before Basic ${longCredential} after`,
      nested: {
        note: `before Basic ${emptyUsernameCredential} after`,
      },
      prose: "Basic concepts remain readable.",
    });
    const raisedBoundOutput = redact(
      `before Basic ${raisedBoundCredential}! after`,
      { maxStringLength: 4096 }
    );

    expectNoSecrets(output, [
      standardCredential,
      urlCredential,
      emptyUsernameCredential,
      plusCredential,
      slashCredential,
      underscoreCredential,
      paddedCredential,
      longCredential,
    ]);
    expectNoSecrets(raisedBoundOutput, [raisedBoundCredential]);
    expect(output).toEqual({
      standard: `before Basic ${REDACTED} after`,
      url: `before Basic ${REDACTED} after`,
      period: `before Basic ${REDACTED}. after`,
      exclamation: `before Basic ${REDACTED}! after`,
      question: `before Basic ${REDACTED}? after`,
      plus: `before Basic ${REDACTED} after`,
      slash: `before Basic ${REDACTED} after`,
      underscore: `before Basic ${REDACTED} after`,
      padded: `before Basic ${REDACTED} after`,
      short: `before Basic ${short} after`,
      invalidRemainder: `before Basic ${invalidRemainder} after`,
      noncanonical: `before Basic ${noncanonical} after`,
      mixedAlphabet: `before Basic ${mixedAlphabet} after`,
      colonless: `before Basic ${colonless} after`,
      malformed: `before Basic ${malformed} after`,
      long: `before Basic ${REDACTED} after`,
      nested: {
        note: `before Basic ${REDACTED} after`,
      },
      prose: "Basic concepts remain readable.",
    });
    return expect(raisedBoundOutput).toBe(`before Basic ${REDACTED}! after`);
  });

  it("redacts embedded compound credentials while preserving adjacent prose", () => {
    const secrets = [
      "raw-access-snake",
      "raw-access-camel",
      "raw-access-kebab",
      "raw-client-snake",
      "raw-client-camel",
      "raw-client-kebab",
      "raw-basic-credential",
      "raw-bearer-credential",
      "raw-session-underscore",
      "raw-session-kebab",
      "raw-secure-session",
      "raw-hmac-direct",
      "raw-hmac-snake-direct",
      "raw-hmac-kebab-direct",
      "raw-hmac-snake",
      "raw-hmac-camel",
      "raw-hmac-kebab",
      "raw-current-direct",
      "raw-new-direct",
      "raw-confirmation-direct",
      "raw-db-direct",
      "raw-current-embedded",
      "raw-new-embedded",
      "raw-confirmation-embedded",
      "raw-db-embedded",
      "raw-postgres-user",
      "raw-postgres-password",
      "raw-postgresql-user",
      "raw-postgresql-password",
      "raw-private-key-material",
      "raw-private-key-prefix",
      "raw-access-key-snake",
      "raw-access-key-camel",
      "raw-access-key-kebab",
      "raw-access-key-direct-camel",
      "raw-access-key-direct-snake",
      "raw-access-key-direct-kebab",
      "raw-reset-route-token",
      "raw-verify-route-token",
      "raw-verify-path-token",
      "raw-encoded-verify-token",
      "raw-public-reset-token",
      "raw-public-verify-token",
      "raw-rsa-private-direct",
      "raw-private-key-snake",
      "raw-private-key-camel",
      "raw-private-key-kebab",
      "raw-better-auth-secret",
      "raw-webhook-secret",
      "raw-preview-hmac",
      "raw-rsa-private-embedded",
      "raw-nested-client-secret",
      "raw-query-access-token",
      "raw-api-space-key",
      "raw-private-space-key",
    ];
    const safeProse =
      "Access token guidance, client-secret naming, Basic concepts, and plants that bear fruit remain readable.";
    const safeAssignment = "before display_name=kept-value after";
    const output = redact({
      accessSnake: "before access_token=raw-access-snake after",
      accessCamel: "before accessToken: raw-access-camel after",
      accessKebab: "before access-token='raw-access-kebab' after",
      clientSnake: "before client_secret=raw-client-snake after",
      clientCamel: "before clientSecret: raw-client-camel after",
      clientKebab: 'before "client-secret":"raw-client-kebab" after',
      basicJson:
        'before {"authorization":"Basic raw-basic-credential","next":"kept-basic"} after',
      bearerJson:
        'before {"authorization":"Bearer raw-bearer-credential","next":"kept-bearer"} after',
      sessionUnderscore:
        "before better-auth.session_token=raw-session-underscore after",
      sessionKebab: "before better-auth.session-token=raw-session-kebab after",
      secureSession:
        "before __Secure-better-auth.session_token=raw-secure-session after",
      hmacKey: "raw-hmac-direct",
      hmac_key: "raw-hmac-snake-direct",
      "hmac-key": "raw-hmac-kebab-direct",
      hmacSnake: "before hmac_key=raw-hmac-snake after",
      hmacCamel: "before hmacKey: raw-hmac-camel after",
      hmacKebab: 'before "hmac-key":"raw-hmac-kebab" after',
      currentPassword: "raw-current-direct",
      newPassword: "raw-new-direct",
      passwordConfirmation: "raw-confirmation-direct",
      dbPassword: "raw-db-direct",
      embeddedCurrent: "before currentPassword=raw-current-embedded after",
      embeddedNew: "before new_password=raw-new-embedded after",
      embeddedConfirmation:
        "before confirmPassword=raw-confirmation-embedded after",
      embeddedDb: 'before "dbPassword":"raw-db-embedded" after',
      postgresUri:
        "before postgres://raw-postgres-user:raw-postgres-password@db.example/app after",
      postgresqlUri:
        "before postgresql://raw-postgresql-user:raw-postgresql-password@db.example/app after",
      pemBlock:
        "before -----BEGIN PRIVATE KEY-----\nraw-private-key-material\n-----END PRIVATE KEY----- after",
      pemPrefix: "before -----BEGIN PRIVATE KEY-----raw-private-key-prefix",
      accessKey: "raw-access-key-direct-camel",
      access_key: "raw-access-key-direct-snake",
      "access-key": "raw-access-key-direct-kebab",
      embeddedAccessSnake: "before access_key=raw-access-key-snake after",
      embeddedAccessCamel: "before accessKey: raw-access-key-camel after",
      embeddedAccessKebab: 'before "access-key":"raw-access-key-kebab" after',
      resetRoute:
        "before /api/auth/reset-password/raw-reset-route-token?next=/portal after",
      verifyRoute:
        "before /api/auth/verify-email?token=raw-verify-route-token&next=/portal after",
      apiVerifyPath:
        "before /api/auth/verify-email/raw-verify-path-token?next=/portal after",
      encodedVerifyQuery:
        "before /api/auth/verify-email?token%3Draw-encoded-verify-token&next=/portal after",
      publicResetUrl:
        "before https://auth.example/reset-password/raw-public-reset-token?next=/portal after",
      publicVerifyUrl:
        "before https://auth.example/verify-email?token=raw-public-verify-token&next=/portal after",
      rsaPrivateKey: "raw-rsa-private-direct",
      embeddedPrivateSnake: "before private_key=raw-private-key-snake after",
      embeddedPrivateCamel: "before privateKey: raw-private-key-camel after",
      embeddedPrivateKebab:
        'before "private-key":"raw-private-key-kebab" after',
      compoundAuth: "before betterAuthSecret=raw-better-auth-secret after",
      compoundWebhook: "before webhookSecret=raw-webhook-secret after",
      compoundHmac: "before previewHmacKey=raw-preview-hmac after",
      compoundRsa: "before rsaPrivateKey=raw-rsa-private-embedded after",
      nestedAssignment:
        "before wrapper=client_secret=raw-nested-client-secret after",
      credentialQuery:
        "before https://host.example/?access_token=raw-query-access-token&next=kept after",
      spacedAssignmentOne: "before api key=raw-api-space-key after",
      spacedAssignmentTwo: "before private key=raw-private-space-key after",
      ordinaryAssignment: safeAssignment,
      prose: safeProse,
    });

    expectNoSecrets(output, secrets);
    return expect(output).toEqual({
      accessSnake: `before access_token=${REDACTED} after`,
      accessCamel: `before accessToken: ${REDACTED} after`,
      accessKebab: `before access-token='${REDACTED}' after`,
      clientSnake: `before client_secret=${REDACTED} after`,
      clientCamel: `before clientSecret: ${REDACTED} after`,
      clientKebab: `before "client-secret":"${REDACTED}" after`,
      basicJson: `before {"authorization":"${REDACTED}","next":"kept-basic"} after`,
      bearerJson: `before {"authorization":"${REDACTED}","next":"kept-bearer"} after`,
      sessionUnderscore: `before better-auth.session_token=${REDACTED} after`,
      sessionKebab: `before better-auth.session-token=${REDACTED} after`,
      secureSession: `before __Secure-better-auth.session_token=${REDACTED} after`,
      hmacKey: REDACTED,
      hmac_key: REDACTED,
      "hmac-key": REDACTED,
      hmacSnake: `before hmac_key=${REDACTED} after`,
      hmacCamel: `before hmacKey: ${REDACTED} after`,
      hmacKebab: `before "hmac-key":"${REDACTED}" after`,
      currentPassword: REDACTED,
      newPassword: REDACTED,
      passwordConfirmation: REDACTED,
      dbPassword: REDACTED,
      embeddedCurrent: `before currentPassword=${REDACTED} after`,
      embeddedNew: `before new_password=${REDACTED} after`,
      embeddedConfirmation: `before confirmPassword=${REDACTED} after`,
      embeddedDb: `before "dbPassword":"${REDACTED}" after`,
      postgresUri: `before postgres://${REDACTED}@db.example/app after`,
      postgresqlUri: `before postgresql://${REDACTED}@db.example/app after`,
      pemBlock: `before ${REDACTED} after`,
      pemPrefix: `before ${REDACTED}`,
      accessKey: REDACTED,
      access_key: REDACTED,
      "access-key": REDACTED,
      embeddedAccessSnake: `before access_key=${REDACTED} after`,
      embeddedAccessCamel: `before accessKey: ${REDACTED} after`,
      embeddedAccessKebab: `before "access-key":"${REDACTED}" after`,
      resetRoute: `before /api/auth/reset-password/${REDACTED}?next=/portal after`,
      verifyRoute: `before /api/auth/verify-email?token=${REDACTED}&next=/portal after`,
      apiVerifyPath: `before /api/auth/verify-email/${REDACTED}?next=/portal after`,
      encodedVerifyQuery: `before /api/auth/verify-email?token%3D${REDACTED}&next=/portal after`,
      publicResetUrl: `before https://auth.example/reset-password/${REDACTED}?next=/portal after`,
      publicVerifyUrl: `before https://auth.example/verify-email?token=${REDACTED}&next=/portal after`,
      "[REDACTED_KEY]": REDACTED,
      embeddedPrivateSnake: `before private_key=${REDACTED} after`,
      embeddedPrivateCamel: `before privateKey: ${REDACTED} after`,
      embeddedPrivateKebab: `before "private-key":"${REDACTED}" after`,
      compoundAuth: `before betterAuthSecret=${REDACTED} after`,
      compoundWebhook: `before webhookSecret=${REDACTED} after`,
      compoundHmac: `before previewHmacKey=${REDACTED} after`,
      compoundRsa: `before rsaPrivateKey=${REDACTED} after`,
      nestedAssignment: `before wrapper=client_secret=${REDACTED} after`,
      credentialQuery: `before https://host.example/?access_token=${REDACTED}&next=kept after`,
      spacedAssignmentOne: `before api key=${REDACTED} after`,
      spacedAssignmentTwo: `before private key=${REDACTED} after`,
      ordinaryAssignment: safeAssignment,
      prose: safeProse,
    });
  });

  it("preserves assignment quotes and removes URI userinfo credentials", () => {
    const safeUri = "before custom+ssh://host.example/path after";
    const output = redact({
      singleQuoted: "before webhookSecret='raw-single-quoted-secret' after",
      doubleQuoted: 'before webhookSecret="raw-double-quoted-secret" after',
      unquoted: "before webhookSecret=raw-unquoted-secret after",
      uri: "before custom+ssh://raw-uri-user:raw-uri-password@host.example/path after",
      spacedQuoted: "before api key='raw-spaced-quoted-secret' after",
      safeUri,
    });

    expect(output).toEqual({
      singleQuoted: `before webhookSecret='${REDACTED}' after`,
      doubleQuoted: `before webhookSecret="${REDACTED}" after`,
      unquoted: `before webhookSecret=${REDACTED} after`,
      uri: `before custom+ssh://${REDACTED}@host.example/path after`,
      spacedQuoted: `before api key='${REDACTED}' after`,
      safeUri,
    });
    return expectNoSecrets(output, [
      "raw-single-quoted-secret",
      "raw-double-quoted-secret",
      "raw-unquoted-secret",
      "raw-uri-user",
      "raw-uri-password",
      "raw-spaced-quoted-secret",
    ]);
  });

  it("terminates cycles, throwing getters, excessive depth, entries, and strings with deterministic markers", () => {
    const cyclic: Record<string, unknown> = { safe: "ok" };
    cyclic["self"] = cyclic;
    Object.defineProperty(cyclic, "throwing", {
      enumerable: true,
      get() {
        throw new Error("raw-provider-body");
      },
    });
    cyclic["deep"] = { one: { two: { three: "too-deep" } } };
    cyclic["large"] = [1, 2, 3, 4];
    cyclic["long"] = "0123456789-secret-tail";

    const output = redact(cyclic, {
      maxDepth: 2,
      maxEntries: 3,
      maxStringLength: 10,
    }) as Record<string, unknown>;

    expect(output["self"]).toBe("[Circular]");
    expect(output["throwing"]).toBe("[Unserializable]");
    expect(output["deep"]).toEqual({ one: TRUNCATED });
    expect(output["large"]).toEqual([1, 2, 3, TRUNCATED]);
    expect(output["long"]).toBe(TRUNCATED);
    expect(JSON.stringify(output)).not.toContain("raw-provider-body");
    return expect(JSON.stringify(output)).not.toContain("secret-tail");
  });

  it("contains revoked proxies, hostile array lengths, oversized objects, and sensitive key names", () => {
    const revoked = Proxy.revocable([], {});
    revoked.revoke();
    const hostileArray = new Proxy([1, 2, 3], {
      get(target, key, receiver) {
        if (key === "length") {
          throw new Error("raw-array-secret");
        }
        return Reflect.get(target, key, receiver);
      },
    });
    let accessorReads = 0;
    const accessorArray = [1];
    Object.defineProperty(accessorArray, "0", {
      enumerable: true,
      get() {
        accessorReads += 1;
        throw new Error("raw-array-accessor-secret");
      },
    });
    const oversizedKey = "x".repeat(100_000);
    const keyed: Record<string, unknown> = {
      "member@domain.test": "safe-email-key-value",
      "apiKey-super-secret-value": "safe-secret-key-value",
      [oversizedKey]: "raw-oversized-key-value",
    };
    for (let index = 0; index < 100; index += 1) {
      keyed[`key_${index.toString().padStart(3, "0")}`] = String(index);
    }

    expect(redact(revoked.proxy)).toBe("[Unserializable]");
    expect(redact(hostileArray)).toBe("[Unserializable]");
    expect(redact(accessorArray)).toEqual(["[Unserializable]"]);
    expect(accessorReads).toBe(0);

    const output = redact(keyed, {
      maxKeyLength: 16,
      maxObjectKeys: 3,
    });
    const serialized = JSON.stringify(output);
    expect(serialized).not.toContain("member@domain.test");
    expect(serialized).not.toContain("super-secret-value");
    expect(serialized).not.toContain(oversizedKey);
    expect(serialized).not.toContain("raw-oversized-key-value");
    expect(serialized).not.toContain("key_099");
    return expect(serialized).toContain(TRUNCATED);
  });

  it("freezes only bounded data-property snapshots and rejects unsafe object graphs", () => {
    const safe = { nested: { value: "kept" }, list: [1, 2] };
    expect(freezeSnapshot(safe)).toBe(safe);
    expect(Object.isFrozen(safe)).toBe(true);
    expect(Object.isFrozen(safe.nested)).toBe(true);
    expect(Object.isFrozen(safe.list)).toBe(true);

    const getter = {};
    Object.defineProperty(getter, "value", {
      enumerable: true,
      get() {
        throw new Error("raw-getter-secret");
      },
    });
    const customPrototype = Object.create({
      inherited: "raw-prototype-secret",
    });
    customPrototype.safe = "value";
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();

    for (const unsafe of [getter, customPrototype, revoked.proxy]) {
      expect(() => freezeSnapshot(unsafe)).toThrow("Unsafe snapshot value");
    }

    const symbolKey = Symbol("raw-freeze-symbol-secret");
    const symbolRecord = {
      safe: "value",
      [symbolKey]: "raw-freeze-value-secret",
    };
    let symbolError: unknown;
    try {
      freezeSnapshot(symbolRecord);
    } catch (error) {
      symbolError = error;
    }
    expect(symbolError).toBeInstanceOf(TypeError);
    expect(String(symbolError)).toBe("TypeError: Unsafe snapshot value");
    expect(String(symbolError)).not.toMatch(/raw-freeze|symbol-secret/);

    let excessive: Record<string, unknown> = {};
    const root = excessive;
    for (let depth = 0; depth < 32; depth += 1) {
      const child: Record<string, unknown> = {};
      excessive["child"] = child;
      excessive = child;
    }
    return expect(() => freezeSnapshot(root)).toThrow("Unsafe snapshot value");
  });

  it("fails closed on revoked identity checks, oversized snapshots, and descriptor traps", () => {
    const revoked = Proxy.revocable(
      { value: "raw-revoked-array-check-secret" },
      {}
    );
    revoked.revoke();
    const revokedOutput = redact(revoked.proxy);
    expect(revokedOutput).toBe("[Unserializable]");
    expectNoSecrets(revokedOutput, ["raw-revoked-array-check-secret"]);

    let descriptorReads = 0;
    const safeTarget = { child: { value: "kept" } };
    const safeProxy = new Proxy(safeTarget, {
      getOwnPropertyDescriptor(target, key) {
        descriptorReads += 1;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    expect(freezeSnapshot(safeProxy)).toBe(safeProxy);
    expect(descriptorReads).toBeGreaterThan(0);
    expect(Object.isFrozen(safeTarget)).toBe(true);
    expect(Object.isFrozen(safeTarget.child)).toBe(true);

    const excessiveKeys: Record<string, unknown> = {};
    for (let i = 0; i < 129; ++i) {
      const index = i;
      excessiveKeys[`key_${index}`] =
        index === 128 ? "raw-freeze-key-limit-secret" : index;
    }
    let keyLimitError: unknown;
    try {
      freezeSnapshot(excessiveKeys);
    } catch (error) {
      keyLimitError = error;
    }
    expect(keyLimitError).toBeInstanceOf(TypeError);
    expect(String(keyLimitError)).toBe("TypeError: Unsafe snapshot value");
    expect(String(keyLimitError)).not.toContain("raw-freeze-key-limit-secret");

    const descriptorFailure = new Proxy(
      { child: { value: "raw-freeze-descriptor-secret" } },
      {
        getOwnPropertyDescriptor(target, key) {
          if (key === "child") {
            throw new Error("descriptor unavailable");
          }
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      }
    );
    let freezeError: unknown;
    try {
      freezeSnapshot(descriptorFailure);
    } catch (error) {
      freezeError = error;
    }
    expect(freezeError).toBeInstanceOf(TypeError);
    expect(String(freezeError)).toBe("TypeError: Unsafe snapshot value");
    return expect(String(freezeError)).not.toContain(
      "raw-freeze-descriptor-secret"
    );
  });

  it("handles primitives and unsupported values without leaking descriptions", () => {
    const secretSymbol = Symbol("raw-secret-description");
    const output = redact({
      nil: null,
      missing: undefined,
      count: 2n,
      nan: Number.NaN,
      positiveInfinity: Number.POSITIVE_INFINITY,
      negativeInfinity: Number.NEGATIVE_INFINITY,
      symbol: secretSymbol,
      fn() {
        return "raw-function-body";
      },
    });

    expect(output).toEqual({
      nil: null,
      missing: "[Undefined]",
      count: "[BigInt]",
      nan: "[NonFiniteNumber]",
      positiveInfinity: "[NonFiniteNumber]",
      negativeInfinity: "[NonFiniteNumber]",
      symbol: "[Symbol]",
      fn: "[Function]",
    });
    return expect(JSON.stringify(output)).not.toContain("raw-secret");
  });

  it("honors exact depth, entry, key, node, and string boundaries before truncating overflow", () => {
    const output = redact(
      {
        exactDepth: { value: "kept" },
        pastDepth: { nested: { payload: "raw-depth-secret" } },
        exactEntries: ["one", "two"],
        overflowEntries: ["one", "two", "raw-entry-secret"],
        exactString: "0123456789",
        overflowString: "0123456789raw-string-secret",
      },
      {
        maxDepth: 2,
        maxEntries: 2,
        maxStringLength: 10,
      }
    );

    expect(output).toEqual({
      exactDepth: { value: "kept" },
      pastDepth: { nested: TRUNCATED },
      exactEntries: ["one", "two"],
      overflowEntries: ["one", "two", TRUNCATED],
      exactString: "0123456789",
      overflowString: TRUNCATED,
    });
    return expectNoSecrets(output, [
      "raw-depth-secret",
      "raw-entry-secret",
      "raw-string-secret",
    ]);
  });

  it("fails closed when a string bound splits a credential pattern", () => {
    const uriSecret = "cross-boundary-password";
    const uriPrefix = "postgresql://user:";
    const uri = `${uriPrefix}${uriSecret}@host.example/database`;
    const jwtClaims = "eyJcrossBoundaryClaims";
    const jwt = `eyJheader.${jwtClaims}.signature`;

    const uriOutput = redact(uri, {
      maxStringLength: uriPrefix.length + uriSecret.length,
    });
    const jwtOutput = redact(jwt, {
      maxStringLength: jwt.lastIndexOf("."),
    });

    expect(uriOutput).toBe(TRUNCATED);
    expect(jwtOutput).toBe(TRUNCATED);
    expectNoSecrets([uriOutput, jwtOutput], [uriSecret, jwtClaims]);

    const exactObjectEntries = redact(
      { first: 1, second: 2 },
      { maxObjectKeys: 2 }
    );
    const overflowObjectEntries = redact(
      {
        first: 1,
        second: 2,
        third: "raw-object-entry-secret",
      },
      { maxObjectKeys: 2 }
    );
    expect(exactObjectEntries).toEqual({ first: 1, second: 2 });
    expect(overflowObjectEntries).toEqual({
      first: 1,
      second: 2,
      [TRUNCATED]: TRUNCATED,
    });
    expectNoSecrets(overflowObjectEntries, ["raw-object-entry-secret"]);

    const exactKey = "k".repeat(8);
    const overflowKey = `${exactKey}x`;
    const keyOutput = redact(
      {
        [exactKey]: "kept",
        [overflowKey]: "raw-key-secret",
      },
      { maxKeyLength: 8 }
    );
    expect(keyOutput).toEqual({
      [exactKey]: "kept",
      "[REDACTED_KEY]": REDACTED,
    });
    expectNoSecrets(keyOutput, [overflowKey, "raw-key-secret"]);

    const sanitizedKeyOutput = redact({
      "": "kept",
      "customer-secret-hint": "raw-sensitive-key-secret",
    });
    expect(sanitizedKeyOutput).toEqual({
      "[EmptyKey]": "kept",
      "[REDACTED_KEY]": REDACTED,
    });
    expectNoSecrets(sanitizedKeyOutput, [
      "customer-secret-hint",
      "raw-sensitive-key-secret",
    ]);

    expect(redact([1, 2], { maxTotalNodes: 3 })).toEqual([1, 2]);
    const nodeOverflow = redact([1, "raw-node-secret"], { maxTotalNodes: 2 });
    expect(nodeOverflow).toEqual([1, TRUNCATED]);
    expectNoSecrets(nodeOverflow, ["raw-node-secret"]);

    expect(redact("", { maxStringLength: 0 })).toBe("");
    const zeroString = redact("raw-zero-string-secret", { maxStringLength: 0 });
    const zeroEntries = redact(["raw-zero-entry-secret"], { maxEntries: 0 });
    const zeroDepth = redact(
      { payload: "raw-zero-depth-secret" },
      { maxDepth: 0 }
    );
    expect(zeroString).toBe(TRUNCATED);
    expect(zeroEntries).toEqual([TRUNCATED]);
    expect(zeroDepth).toBe(TRUNCATED);
    expectNoSecrets(zeroString, ["raw-zero-string-secret"]);
    expectNoSecrets(zeroEntries, ["raw-zero-entry-secret"]);
    return expectNoSecrets(zeroDepth, ["raw-zero-depth-secret"]);
  });

  it("uses stable safe markers for sparse arrays, symbols, and non-plain prototypes", () => {
    const sparse: unknown[] = new Array(3);
    sparse[1] = {
      safe: "kept",
      password: "raw-sparse-secret",
    };
    const hidden = Symbol("raw-symbol-description");
    Object.defineProperty(sparse, hidden, {
      enumerable: true,
      value: "raw-symbol-value",
    });

    const symbolRecord = { safe: "kept" };
    Object.defineProperty(symbolRecord, hidden, {
      enumerable: true,
      value: "raw-symbol-record-value",
    });

    const nullPrototype = Object.create(null) as Record<string, unknown>;
    nullPrototype["safe"] = "kept";
    nullPrototype["password"] = "raw-null-prototype-secret";

    const customPrototype = Object.create({
      inherited: "raw-inherited-prototype-secret",
    }) as Record<string, unknown>;
    customPrototype["own"] = "raw-own-prototype-secret";

    const alteredArray = [1];
    Object.setPrototypeOf(alteredArray, null);

    const sparseOutput = redact(sparse);
    const symbolOutput = redact(symbolRecord);
    const nullPrototypeOutput = redact(nullPrototype);
    const customPrototypeOutput = redact(customPrototype);
    const alteredArrayOutput = redact(alteredArray);

    expect(sparseOutput).toEqual([
      "[Undefined]",
      { safe: "kept", password: REDACTED },
      "[Undefined]",
    ]);
    expect(symbolOutput).toEqual({ safe: "kept" });
    expect(nullPrototypeOutput).toEqual({
      safe: "kept",
      password: REDACTED,
    });
    expect(customPrototypeOutput).toBe("[Unserializable]");
    expect(alteredArrayOutput).toBe("[Unserializable]");
    expectNoSecrets(sparseOutput, [
      "raw-sparse-secret",
      "raw-symbol-description",
      "raw-symbol-value",
    ]);
    expectNoSecrets(symbolOutput, [
      "raw-symbol-description",
      "raw-symbol-record-value",
    ]);
    expectNoSecrets(nullPrototypeOutput, ["raw-null-prototype-secret"]);
    return expectNoSecrets(customPrototypeOutput, [
      "raw-inherited-prototype-secret",
      "raw-own-prototype-secret",
    ]);
  });

  it("contains proxy traps with deterministic markers and never invokes array accessors", () => {
    const prototypeFailure = new Proxy(
      { value: "raw-prototype-proxy-value" },
      {
        getPrototypeOf() {
          throw new Error("raw-prototype-proxy-secret");
        },
      }
    );
    const enumerationFailure = new Proxy(
      { value: "raw-enumeration-proxy-value" },
      {
        ownKeys() {
          throw new Error("raw-enumeration-proxy-secret");
        },
      }
    );
    const descriptorFailure = new Proxy(["raw-descriptor-proxy-secret"], {
      getOwnPropertyDescriptor(target, key) {
        if (key === "0") {
          throw new Error("descriptor unavailable");
        }
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    let accessorReads = 0;
    const accessor = [1];
    Object.defineProperty(accessor, "0", {
      enumerable: true,
      get() {
        accessorReads += 1;
        return "raw-accessor-value";
      },
    });

    const prototypeOutput = redact(prototypeFailure);
    const enumerationOutput = redact(enumerationFailure);
    const descriptorOutput = redact(descriptorFailure);
    const accessorOutput = redact(accessor);

    expect(prototypeOutput).toBe("[Unserializable]");
    expect(enumerationOutput).toBe("[Unserializable]");
    expect(descriptorOutput).toEqual(["[Unserializable]"]);
    expect(accessorOutput).toEqual(["[Unserializable]"]);
    expect(accessorReads).toBe(0);
    expectNoSecrets(prototypeOutput, [
      "raw-prototype-proxy-value",
      "raw-prototype-proxy-secret",
    ]);
    expectNoSecrets(enumerationOutput, [
      "raw-enumeration-proxy-value",
      "raw-enumeration-proxy-secret",
    ]);
    expectNoSecrets(descriptorOutput, ["raw-descriptor-proxy-secret"]);
    return expectNoSecrets(accessorOutput, ["raw-accessor-value"]);
  });

  it("marks only active circular paths while safely revisiting shared objects", () => {
    const shared = {
      value: "kept",
      password: "raw-shared-secret",
    };
    const root: Record<string, unknown> = {
      first: shared,
      second: shared,
    };
    const branch: Record<string, unknown> = {};
    root["branch"] = branch;
    branch["back"] = root;
    const circularArray: unknown[] = [];
    circularArray.push(circularArray, { token: "raw-circular-array-secret" });
    root["array"] = circularArray;

    const output = redact(root);

    expect(output).toEqual({
      first: { value: "kept", password: REDACTED },
      second: { value: "kept", password: REDACTED },
      branch: { back: "[Circular]" },
      array: ["[Circular]", { "[REDACTED_KEY]": REDACTED }],
    });
    return expectNoSecrets(output, [
      "raw-shared-secret",
      "raw-circular-array-secret",
    ]);
  });

  return it("freezes circular plain snapshots and rejects symbol or proxy freeze failures", () => {
    const root: Record<string, unknown> = {};
    const child: Record<string, unknown> = { parent: root };
    root["child"] = child;

    expect(freezeSnapshot(root)).toBe(root);
    expect(Object.isFrozen(root)).toBe(true);
    expect(Object.isFrozen(child)).toBe(true);

    const symbolSnapshot = {};
    Object.defineProperty(symbolSnapshot, Symbol("raw-freeze-symbol-secret"), {
      enumerable: true,
      value: "raw-freeze-symbol-value",
    });
    const freezeFailure = new Proxy(
      {},
      {
        preventExtensions() {
          throw new Error("raw-freeze-proxy-secret");
        },
      }
    );
    expect(() => freezeSnapshot(symbolSnapshot)).toThrowError(
      new TypeError("Unsafe snapshot value")
    );
    return expect(() => freezeSnapshot(freezeFailure)).toThrowError(
      new TypeError("Unsafe snapshot value")
    );
  });
});

describe("redactSemanticEvent", () => {
  it("emits a frozen canonical correlation and redacts every retained text field", () => {
    const correlation = Object.create(null) as Record<string, unknown>;
    Object.assign(correlation, {
      requestId: "request member@domain.test",
      traceId: "t".repeat(32),
      spanId: `${"s".repeat(16)}raw-span-secret`,
      actorId: "actor token=raw-actor-secret",
      route: "/members/member@domain.test",
      procedure: "p".repeat(256),
      ignored: "raw-correlation-extra-secret",
    });
    Object.defineProperty(
      correlation,
      Symbol("raw-correlation-symbol-description"),
      {
        enumerable: true,
        value: "raw-correlation-symbol-value",
      }
    );

    const output = redactSemanticEvent(
      makeSemanticEvent({
        correlation,
        action: "password=raw-action-secret",
        entityId: "member@domain.test",
        entityType: "account",
        outcome: "failure",
        source: "worker",
        errorCategory: "token=raw-error-secret",
        durationMs: 0,
        attributes: {
          password: "raw-attribute-password",
          note: "Bearer raw-attribute-secret",
        },
        ignored: "raw-event-extra-secret",
      })
    );

    expect(output).toEqual({
      eventId: "event-1",
      name: "account.updated",
      occurredAt: "2026-01-02T03:04:05.000Z",
      correlation: {
        requestId: `request ${REDACTED}`,
        traceId: "t".repeat(32),
        spanId: TRUNCATED,
        actorId: `actor token=${REDACTED}`,
        route: `/members/${REDACTED}`,
        procedure: "p".repeat(256),
      },
      action: `password=${REDACTED}`,
      entityId: REDACTED,
      entityType: "account",
      outcome: "failure",
      source: "worker",
      errorCategory: `token=${REDACTED}`,
      durationMs: 0,
      attributes: {
        password: REDACTED,
        note: `Bearer ${REDACTED}`,
      },
    });
    expect(Object.keys(output.correlation)).toEqual([
      "requestId",
      "traceId",
      "spanId",
      "actorId",
      "route",
      "procedure",
    ]);
    expect(Object.getPrototypeOf(output.correlation)).toBe(Object.prototype);
    expect(Object.isFrozen(output)).toBe(true);
    expect(Object.isFrozen(output.correlation)).toBe(true);
    expect(Object.isFrozen(output.attributes)).toBe(true);
    expect(redactSemanticEvent(output)).toBe(output);
    return expectNoSecrets(output, [
      "member@domain.test",
      "raw-span-secret",
      "raw-actor-secret",
      "raw-correlation-extra-secret",
      "raw-correlation-symbol-description",
      "raw-correlation-symbol-value",
      "raw-action-secret",
      "raw-error-secret",
      "raw-attribute-password",
      "raw-attribute-secret",
      "raw-event-extra-secret",
    ]);
  });

  it("preserves exact correlation field limits and truncates only overflow", () => {
    const exactCorrelation = {
      requestId: "r".repeat(256),
      traceId: "t".repeat(32),
      spanId: "s".repeat(16),
      actorId: "a".repeat(256),
      route: "/".repeat(512),
      procedure: "p".repeat(256),
    };
    const exactOutput = redactSemanticEvent(
      makeSemanticEvent({ correlation: exactCorrelation })
    );
    expect(exactOutput.correlation).toEqual(exactCorrelation);

    const overflowCorrelation = {
      requestId: `${"r".repeat(256)}raw-request-secret`,
      traceId: `${"t".repeat(32)}raw-trace-secret`,
      spanId: `${"s".repeat(16)}raw-span-secret`,
      actorId: `${"a".repeat(256)}raw-actor-secret`,
      route: `${"/".repeat(512)}raw-route-secret`,
      procedure: `${"p".repeat(256)}raw-procedure-secret`,
    };
    const overflowOutput = redactSemanticEvent(
      makeSemanticEvent({ correlation: overflowCorrelation })
    );
    expect(overflowOutput.correlation).toEqual({
      requestId: TRUNCATED,
      traceId: TRUNCATED,
      spanId: TRUNCATED,
      actorId: TRUNCATED,
      route: TRUNCATED,
      procedure: TRUNCATED,
    });
    return expectNoSecrets(overflowOutput, [
      "raw-request-secret",
      "raw-trace-secret",
      "raw-span-secret",
      "raw-actor-secret",
      "raw-route-secret",
      "raw-procedure-secret",
    ]);
  });

  it("rejects missing, primitive, array, prototype, and revoked correlation containers", () => {
    const missingCorrelation = {
      ...makeSemanticEvent(),
      ignored: "raw-missing-correlation-secret",
    } as unknown as Record<string, unknown>;
    delete missingCorrelation["correlation"];
    expectInvalidSemanticEvent(
      missingCorrelation,
      "raw-missing-correlation-secret"
    );

    const arrayCorrelation = ["raw-array-correlation-secret"];
    Object.assign(arrayCorrelation, { requestId: "request-1" });

    const customCorrelation = Object.create({
      inherited: "raw-custom-correlation-secret",
    }) as Record<string, unknown>;
    customCorrelation["requestId"] = "request-1";

    const revoked = Proxy.revocable(
      {
        requestId: "request-1",
        ignored: "raw-revoked-correlation-secret",
      },
      {}
    );
    revoked.revoke();

    const prototypeFailure = new Proxy(
      { requestId: "request-1" },
      {
        getPrototypeOf() {
          throw new Error("raw-correlation-prototype-trap-secret");
        },
      }
    );

    const invalid: ReadonlyArray<readonly [unknown, string]> = [
      [undefined, "raw-undefined-correlation-secret"],
      [null, "raw-null-correlation-secret"],
      ["raw-primitive-correlation-secret", "raw-primitive-correlation-secret"],
      [arrayCorrelation, "raw-array-correlation-secret"],
      [customCorrelation, "raw-custom-correlation-secret"],
      [revoked.proxy, "raw-revoked-correlation-secret"],
      [prototypeFailure, "raw-correlation-prototype-trap-secret"],
    ];

    for (const [correlation, secret] of invalid) {
      expectInvalidSemanticEvent(
        makeSemanticEvent({ correlation, ignored: secret }),
        secret
      );
    }
  });

  it("rejects missing or invalid request IDs and omits invalid optional correlation fields", () => {
    const symbolRequestId = Symbol("raw-request-symbol-secret");
    const invalid: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
      [{ ignored: "raw-missing-request-secret" }, "raw-missing-request-secret"],
      [
        { requestId: undefined, ignored: "raw-undefined-request-secret" },
        "raw-undefined-request-secret",
      ],
      [
        { requestId: "", ignored: "raw-empty-request-secret" },
        "raw-empty-request-secret",
      ],
      [
        { requestId: 0, ignored: "raw-number-request-secret" },
        "raw-number-request-secret",
      ],
      [{ requestId: symbolRequestId }, "raw-request-symbol-secret"],
    ];
    for (const [correlation, secret] of invalid) {
      expectInvalidSemanticEvent(makeSemanticEvent({ correlation }), secret);
    }

    const optionalSymbol = Symbol("raw-optional-correlation-secret");
    const output = redactSemanticEvent(
      makeSemanticEvent({
        correlation: {
          requestId: "request-1",
          traceId: "",
          spanId: 42,
          actorId: null,
          route: false,
          procedure: optionalSymbol,
          ignored: "raw-optional-extra-secret",
        },
      })
    );
    expect(output.correlation).toEqual({ requestId: "request-1" });
    return expectNoSecrets(output, [
      "raw-optional-correlation-secret",
      "raw-optional-extra-secret",
    ]);
  });

  it("rejects correlation and event data accessors or descriptor proxy failures without invoking accessors", () => {
    let correlationReads = 0;
    const accessorCorrelation: Record<string, unknown> = {};
    Object.defineProperty(accessorCorrelation, "requestId", {
      enumerable: true,
      get() {
        correlationReads += 1;
        return "raw-correlation-accessor-secret";
      },
    });
    expectInvalidSemanticEvent(
      makeSemanticEvent({ correlation: accessorCorrelation }),
      "raw-correlation-accessor-secret"
    );
    expect(correlationReads).toBe(0);

    const descriptorCorrelation = new Proxy(
      { requestId: "request-1" },
      {
        getOwnPropertyDescriptor(target, key) {
          if (key === "requestId") {
            throw new Error("raw-correlation-descriptor-secret");
          }
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      }
    );
    expectInvalidSemanticEvent(
      makeSemanticEvent({ correlation: descriptorCorrelation }),
      "raw-correlation-descriptor-secret"
    );

    let eventReads = 0;
    const accessorEvent = {
      ...makeSemanticEvent(),
      ignored: "raw-event-accessor-secret",
    } as unknown as Record<string, unknown>;
    Object.defineProperty(accessorEvent, "name", {
      enumerable: true,
      get() {
        eventReads += 1;
        return "raw-event-accessor-secret";
      },
    });
    expectInvalidSemanticEvent(accessorEvent, "raw-event-accessor-secret");
    expect(eventReads).toBe(0);

    const attributeDescriptorFailure = new Proxy(
      makeSemanticEvent({
        ignored: "raw-attribute-descriptor-secret",
      }),
      {
        getOwnPropertyDescriptor(target, key) {
          if (key === "attributes") {
            throw new Error("raw-attribute-descriptor-secret");
          }
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      }
    );
    return expectInvalidSemanticEvent(
      attributeDescriptorFailure,
      "raw-attribute-descriptor-secret"
    );
  });

  it("sanitizes own data-property attributes and omits missing attributes", () => {
    const sparse: unknown[] = new Array(2);
    sparse[1] = "member@domain.test";
    const attributes: Record<string, unknown> = {
      password: "raw-attribute-password",
      sparse,
    };
    attributes["self"] = attributes;
    Object.defineProperty(
      attributes,
      Symbol("raw-attribute-symbol-description"),
      {
        enumerable: true,
        value: "raw-attribute-symbol-value",
      }
    );

    const output = redactSemanticEvent(makeSemanticEvent({ attributes }));
    const withoutAttributes = redactSemanticEvent(makeSemanticEvent());

    expect(output.attributes).toEqual({
      password: REDACTED,
      sparse: ["[Undefined]", REDACTED],
      self: "[Circular]",
    });
    expect(withoutAttributes.attributes).toBeUndefined();
    return expectNoSecrets(output, [
      "member@domain.test",
      "raw-attribute-password",
      "raw-attribute-symbol-description",
      "raw-attribute-symbol-value",
    ]);
  });

  it("rejects own attributes accessors without invoking throwing or pending getters", () => {
    let throwingReads = 0;
    const throwing = {
      ...makeSemanticEvent(),
      ignored: "raw-throwing-attributes-secret",
    } as unknown as Record<string, unknown>;
    Object.defineProperty(throwing, "attributes", {
      enumerable: true,
      get() {
        throwingReads += 1;
        throw new Error("raw-throwing-attributes-secret");
      },
    });
    expectInvalidSemanticEvent(throwing, "raw-throwing-attributes-secret");
    expect(throwingReads).toBe(0);

    let pendingReads = 0;
    const pending = {
      ...makeSemanticEvent(),
      ignored: "raw-pending-attributes-secret",
    } as unknown as Record<string, unknown>;
    Object.defineProperty(pending, "attributes", {
      enumerable: true,
      get() {
        pendingReads += 1;
        return new Promise<never>(() => undefined);
      },
    });
    expectInvalidSemanticEvent(pending, "raw-pending-attributes-secret");
    expect(pendingReads).toBe(0);

    const setterOnly = {
      ...makeSemanticEvent(),
      ignored: "raw-setter-only-attributes-secret",
    } as unknown as Record<string, unknown>;
    Object.defineProperty(setterOnly, "attributes", {
      enumerable: true,
      set(_value: unknown) {
        // Setter-only accessor: there is intentionally no readable value.
      },
    });
    return expectInvalidSemanticEvent(
      setterOnly,
      "raw-setter-only-attributes-secret"
    );
  });

  it("omits unsafe attribute containers and invalid optional event fields", () => {
    const revokedAttributes = Proxy.revocable(
      { password: "raw-revoked-attribute-secret" },
      {}
    );
    revokedAttributes.revoke();
    const unsafeAttributesOutput = redactSemanticEvent(
      makeSemanticEvent({
        attributes: revokedAttributes.proxy,
        ignored: "raw-revoked-attribute-secret",
      })
    );
    expect(unsafeAttributesOutput.attributes).toBeUndefined();
    expectNoSecrets(unsafeAttributesOutput, ["raw-revoked-attribute-secret"]);

    const optionalSymbol = Symbol("raw-event-optional-symbol-secret");
    const invalidOptionalOutput = redactSemanticEvent(
      makeSemanticEvent({
        action: "",
        entityId: 42,
        entityType: null,
        errorCategory: optionalSymbol,
        outcome: "raw-outcome-secret",
        source: "raw-source-secret",
        durationMs: -1,
        attributes: ["raw-array-attribute-secret"],
      })
    );
    expect(invalidOptionalOutput).toEqual({
      eventId: "event-1",
      name: "account.updated",
      occurredAt: "2026-01-02T03:04:05.000Z",
      correlation: { requestId: "request-1" },
    });
    return expectNoSecrets(invalidOptionalOutput, [
      "raw-event-optional-symbol-secret",
      "raw-outcome-secret",
      "raw-source-secret",
      "raw-array-attribute-secret",
    ]);
  });

  it("retains each canonical source and both outcomes", () => {
    for (const source of ["api", "system", "web", "worker"] as const) {
      const output = redactSemanticEvent(
        makeSemanticEvent({
          source,
          outcome: source === "api" ? "success" : "failure",
        })
      );
      expect(output.source).toBe(source);
      expect(output.outcome).toBe(source === "api" ? "success" : "failure");
    }
  });

  it("rejects non-numeric, fractional, and negative reflective array lengths", () => {
    const hostileLengths = ["1", 1.5, -1] as const;

    for (const length of hostileLengths) {
      const array = new Proxy([0], {
        get(target, key, receiver) {
          return key === "length" ? length : Reflect.get(target, key, receiver);
        },
      });

      expect(redact(array)).toBe("[Unserializable]");
    }
  });

  return it("skips inherited enumeration and contains a disappearing own descriptor", () => {
    const inheritedKey = "__observability_coverage_inherited__";
    Object.defineProperty(Object.prototype, inheritedKey, {
      configurable: true,
      enumerable: true,
      value: "raw-inherited-secret",
    });
    let inheritedOutput: unknown;
    try {
      inheritedOutput = redact({ safe: "kept" });
    } finally {
      Reflect.deleteProperty(Object.prototype, inheritedKey);
    }
    expect(inheritedOutput).toEqual({ safe: "kept" });

    let descriptorReads = 0;
    const disappearing = new Proxy(
      { value: "raw-disappearing-secret" },
      {
        getOwnPropertyDescriptor(target, key) {
          if (key === "value") {
            descriptorReads += 1;
            if (descriptorReads === 3) {
              return;
            }
          }
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      }
    );

    expect(redact(disappearing)).toEqual({
      value: "[Unserializable]",
    });
    return expect(descriptorReads).toBe(3);
  });
});
