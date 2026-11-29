// What: Redacts secrets/PII and truncates values before any log, trace or analytics event leaves the process.
// Used by: packages/observability/src/server/evlog.ts, server/fanout.ts, server/otel.ts via redactSemanticEvent.
// See: docs/debugging.md#logs; docs/security.md#controls-to-keep.
import type { CorrelationContext, SemanticEvent } from "./port.ts";

export const REDACTED = "[REDACTED]" as const;
export const TRUNCATED = "[Truncated]" as const;

const CIRCULAR = "[Circular]" as const;
const UNSERIALIZABLE = "[Unserializable]" as const;
const NON_FINITE = "[NonFiniteNumber]" as const;
const REDACTED_KEY = "[REDACTED_KEY]" as const;
const INVALID_EVENT_MESSAGE = "Invalid semantic event";

export type RedactedValue =
  | null
  | boolean
  | number
  | string
  | RedactedValue[]
  | { [key: string]: RedactedValue };

export type RedactionOptions = Readonly<{
  maxDepth?: number;
  maxEntries?: number;
  maxKeyLength?: number;
  maxObjectKeys?: number;
  maxStringLength?: number;
  maxTotalNodes?: number;
}>;

const DEFAULT_MAX_DEPTH = 8;
const DEFAULT_MAX_ENTRIES = 64;
const DEFAULT_MAX_KEY_LENGTH = 128;
const DEFAULT_MAX_OBJECT_KEYS = 64;
const DEFAULT_MAX_STRING_LENGTH = 2048;
const DEFAULT_MAX_TOTAL_NODES = 1024;
const MAX_FREEZE_DEPTH = 16;
const MAX_FREEZE_KEYS = 128;
const MAX_FREEZE_NODES = 2048;

const SENSITIVE_KEYS = new Set([
  "authorization",
  "body",
  "cfconnectingip",
  "clientip",
  "cookie",
  "dob",
  "email",
  "emailbody",
  "emailhtml",
  "emailtext",
  "forwarded",
  "headers",
  "hmackey",
  "ip",
  "password",
  "passwd",
  "passcode",
  "passphrase",
  "phone",
  "privatekey",
  "prompt",
  "completion",
  "remoteip",
  "requestbody",
  "responsebody",
  "reseturl",
  "setcookie",
  "xforwardedfor",
  "xrealip",
]);

const SAFE_SENSITIVE_FIELD_NAMES = new Set([
  ...SENSITIVE_KEYS,
  "accesstoken",
  "accesskey",
  "address",
  "apikey",
  "birthdate",
  "clientsecret",
  "currentpassword",
  "dbpassword",
  "dateofbirth",
  "newpassword",
  "passwordconfirmation",
  "postalcode",
  "providerpayload",
  "providerrequest",
  "providerresponse",
  "refreshtoken",
  "zipcode",
]);

const REDACTED_SEMANTIC_EVENTS = new WeakSet<object>();

const normalizeLimit = (
  value: number | undefined,
  fallback: number
): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
};

const normalizeKey = (key: string): string => {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
};

const isSensitiveKey = (key: string): boolean => {
  const normalized = normalizeKey(key);
  return (
    SENSITIVE_KEYS.has(normalized) ||
    normalized.includes("token") ||
    normalized.includes("secret") ||
    normalized.includes("apikey") ||
    normalized.includes("accesskey") ||
    normalized.includes("hmackey") ||
    normalized.includes("password") ||
    normalized.includes("passwd") ||
    normalized.includes("passcode") ||
    normalized.includes("passphrase") ||
    normalized.includes("privatekey") ||
    normalized.includes("address") ||
    normalized.includes("birthdate") ||
    normalized.includes("dateofbirth") ||
    normalized.includes("postalcode") ||
    normalized.includes("zipcode") ||
    normalized.includes("providerpayload") ||
    normalized.includes("providerrequest") ||
    normalized.includes("providerresponse")
  );
};

const BASIC_CREDENTIAL_MAX_LENGTH = DEFAULT_MAX_STRING_LENGTH;

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/-_";

const base64Digit = (character: string): number => {
  const digit = BASE64_ALPHABET.indexOf(character);
  return digit > 63 ? digit - 2 : digit;
};

const isBasicCredential = (token: string): boolean => {
  if (token.length < 3) return false;
  if (token.length > BASIC_CREDENTIAL_MAX_LENGTH) return true;

  const paddingStart = token.indexOf("=");
  const payloadLength = paddingStart === -1 ? token.length : paddingStart;
  const paddingLength = token.length - payloadLength;
  const remainder = payloadLength % 4;
  if (remainder === 1 || paddingLength > 2) return false;
  if (
    paddingLength > 0 &&
    (token.length % 4 !== 0 || paddingLength !== 4 - remainder)
  ) {
    return false;
  }

  let bits = 0;
  let buffer = 0;
  let hasColon = false;
  const standardAlphabet = /[+/]/.test(token);
  const urlAlphabet = /[-_]/.test(token);
  if (standardAlphabet && urlAlphabet) return false;
  for (let index = 0; index < payloadLength; index += 1) {
    const digit = base64Digit(token.charAt(index));
    buffer = (buffer << 6) | digit;
    bits += 6;
    if (bits < 8) continue;
    bits -= 8;
    const byte = (buffer >> bits) & 0xff;
    if (byte === 58) hasColon = true;
    buffer &= (1 << bits) - 1;
  }

  return buffer === 0 && hasColon;
};

// Every detector below runs in time linear in the input length. A log line or a stored model text
// may be attacker-shaped, so no pattern may start the same scan again from each position of one
// long run (that is quadratic: a denial of service on the log path). The rules that keep this:
// - a repeated class is never followed by an overlapping repeated class;
// - a pattern that starts with a repeated class is anchored by a lookbehind to the start of the
//   run of that class, so each run is scanned once;
// - a detector that needs "X somewhere earlier" (URL tokens, PEM blocks) is a single left-to-right
//   pass with state instead of a pattern that scans ahead from each candidate.

const AUTH_URL_HINT = /reset-password|verify-email/i;
const URL_RUN = /[^\s"'<>]+/g;
const URL_SCHEME = /https?:\/\//i;
const AUTH_API_PREFIX = "/api/auth";
const AUTH_PATH_MARKER =
  /\/(?:reset-password|verify-email)(?=\/[^/?#\s<>"'])/gi;
const AUTH_PATH_TOKEN = /[^/?#\s<>"']+/y;
// A query or fragment token may also follow a path segment ("/verify-email/T1?token=...").
const AUTH_QUERY_MARKER = /\/(?:reset-password|verify-email)(?=[/?&#])/gi;
const AUTH_QUERY_TOKEN = /\btoken(?:=|%3D)(?=[^&#\s"'<>])/gi;
const AUTH_QUERY_VALUE = /[^&#\s"'<>]+/y;

type Span = Readonly<{ end: number; start: number }>;

const spansOf = (pattern: RegExp, text: string): Span[] =>
  Array.from(text.matchAll(pattern), (match) => ({
    end: match.index + match[0].length,
    start: match.index,
  }));

const followsApiAuth = (run: string, at: number): boolean =>
  at >= AUTH_API_PREFIX.length &&
  run.slice(at - AUTH_API_PREFIX.length, at).toLowerCase() === AUTH_API_PREFIX;

// Whether a marker in `run` belongs to an auth link: it follows "/api/auth", or an http(s) URL
// starts before it (with at least one character between "://" and the marker). A run has no
// white space, so a URL reaches from its scheme to every later marker of the run.
const isAuthMarkerIn = (run: string): ((marker: Span) => boolean) => {
  const scheme = URL_SCHEME.exec(run);
  const schemeEnd =
    scheme === null
      ? Number.POSITIVE_INFINITY
      : scheme.index + scheme[0].length;
  return (marker) =>
    schemeEnd < marker.start || followsApiAuth(run, marker.start);
};

// Replaces the secret at each of `starts` (ascending) in one run (text without white space,
// quotes or angle brackets), left to right. `secret` matches a secret at its first character. A
// start inside a secret already replaced is skipped, so each character is scanned once.
const cutSecrets = (
  run: string,
  starts: readonly number[],
  secret: RegExp
): string => {
  let out = "";
  let copied = 0;
  for (const from of starts) {
    if (from < copied) continue;
    secret.lastIndex = from;
    secret.exec(run);
    out += `${run.slice(copied, from)}${REDACTED}`;
    // A secret has at least one character (the marker and token patterns look ahead for it). If
    // `secret` ever missed, one character is still cut: the scan moves on and nothing is kept.
    copied = Math.max(secret.lastIndex, from + 1);
  }
  return copied === 0 ? run : out + run.slice(copied);
};

// ".../reset-password/<token>" and ".../verify-email/<token>": the path segment after each auth
// marker of the run.
const scrubAuthPathTokens = (run: string): string =>
  cutSecrets(
    run,
    spansOf(AUTH_PATH_MARKER, run)
      .filter(isAuthMarkerIn(run))
      .map((marker) => marker.end + 1),
    AUTH_PATH_TOKEN
  );

// ".../verify-email?...token=<value>" and ".../reset-password?...token=<value>": every token
// value after the first auth query marker of the run, also in a fragment ("#...") or in a later
// URL of the same run.
const scrubAuthQueryTokens = (run: string): string => {
  const marker = spansOf(AUTH_QUERY_MARKER, run).find(isAuthMarkerIn(run));
  if (marker === undefined) return run;
  return cutSecrets(
    run,
    spansOf(AUTH_QUERY_TOKEN, run)
      .filter((token) => token.start >= marker.end)
      .map((token) => token.end),
    AUTH_QUERY_VALUE
  );
};

const scrubAuthUrls = (input: string): string =>
  AUTH_URL_HINT.test(input)
    ? input.replace(URL_RUN, (run: string) =>
        AUTH_URL_HINT.test(run)
          ? scrubAuthQueryTokens(scrubAuthPathTokens(run))
          : run
      )
    : input;

// "scheme://user:password@". The first group is the whole run of scheme characters before "://";
// the lookbehind lets a run be tried once. isUrlScheme then decides whether a scheme (a letter at
// a word boundary, then scheme characters) ends that run. Two sets of the same patterns: the text
// scrubber matches ASCII letters, the credential gate also the two letters that Unicode case
// folding maps to "s" and "k" (flag "u"), as each did before.
type UrlUserinfoPatterns = Readonly<{
  afterPunctuation: RegExp;
  firstLetter: RegExp;
  userinfo: RegExp;
}>;
const SCRUB_URL_USERINFO: UrlUserinfoPatterns = {
  afterPunctuation: /[+.-][a-z]/i,
  firstLetter: /^[a-z]/i,
  userinfo: /(?<![a-z0-9+.-])([a-z0-9+.-]+):\/\/[^\s/@:]+:[^\s/@]+@/gi,
};
const GATE_URL_USERINFO: UrlUserinfoPatterns = {
  afterPunctuation: /[+.-][a-z]/iu,
  firstLetter: /^[a-z]/iu,
  userinfo: /(?<![a-z0-9+.-])([a-z0-9+.-]+):\/\/[^\s/@:]+:[^\s/@]+@/giu,
};

const isUrlScheme = (
  patterns: UrlUserinfoPatterns,
  run: string,
  before: string
): boolean =>
  (before !== "_" && patterns.firstLetter.test(run)) ||
  patterns.afterPunctuation.test(run);

const scrubUrlUserinfo = (input: string): string =>
  input.replace(
    SCRUB_URL_USERINFO.userinfo,
    (match: string, run: string, at: number) =>
      isUrlScheme(SCRUB_URL_USERINFO, run, input.charAt(at - 1))
        ? `${run}://${REDACTED}@`
        : match
  );

const hasUrlUserinfo = (input: string): boolean => {
  for (const match of input.matchAll(GATE_URL_USERINFO.userinfo)) {
    if (
      isUrlScheme(
        GATE_URL_USERINFO,
        String(match[1]),
        input.charAt(match.index - 1)
      )
    )
      return true;
  }
  return false;
};

const PRIVATE_KEY_BEGIN = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/g;
const PRIVATE_KEY_END = /-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----/g;

// A PEM private key block becomes [REDACTED]; a block with no END line is cut to the end of the
// text. One pass: each search continues where the last one stopped.
const scrubPrivateKeys = (input: string): string => {
  let out = "";
  let copied = 0;
  PRIVATE_KEY_BEGIN.lastIndex = 0;
  for (
    let begin = PRIVATE_KEY_BEGIN.exec(input);
    begin !== null;
    begin = PRIVATE_KEY_BEGIN.exec(input)
  ) {
    out += `${input.slice(copied, begin.index)}${REDACTED}`;
    PRIVATE_KEY_END.lastIndex = PRIVATE_KEY_BEGIN.lastIndex;
    if (PRIVATE_KEY_END.exec(input) === null) return out;
    copied = PRIVATE_KEY_END.lastIndex;
    PRIVATE_KEY_BEGIN.lastIndex = copied;
  }
  return copied === 0 ? input : out + input.slice(copied);
};

// Email addresses. The local part starts at the first letter, digit or "_" of its run; leading
// punctuation stays in the text (first group). An address can follow another one directly
// ("a@x.io%2Cb@y.io": the next local part starts at the ".", "%", "+" or "-" where the last one
// ended), so after each address EMAIL_NEXT is tried at that exact place. A loop, not one pattern
// with a repeated group: a repeated group uses regular-expression stack for every address.
const EMAIL_FIRST =
  /(?<![A-Z0-9._%+-])([.%+-]*)[A-Z0-9_][A-Z0-9._%+-]*@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const EMAIL_NEXT = /[.%+-][A-Z0-9._%+-]*@[A-Z0-9.-]+\.[A-Z]{2,}\b/iy;

const scrubEmails = (input: string): string => {
  let out = "";
  let copied = 0;
  EMAIL_FIRST.lastIndex = 0;
  for (
    let first = EMAIL_FIRST.exec(input);
    first !== null;
    first = EMAIL_FIRST.exec(input)
  ) {
    out += `${input.slice(copied, first.index)}${first[1]}${REDACTED}`;
    copied = EMAIL_FIRST.lastIndex;
    EMAIL_NEXT.lastIndex = copied;
    while (EMAIL_NEXT.exec(input) !== null) {
      out += REDACTED;
      copied = EMAIL_NEXT.lastIndex;
    }
    EMAIL_FIRST.lastIndex = copied;
  }
  return copied === 0 ? input : out + input.slice(copied);
};

// A JWT ("eyJ" + three dot-separated segments). It starts at the first "eyJ" of its run that is at
// the run start or after a "-"; the lookahead finds that place once and keeps the text before it
// (first group).
const JWT =
  /(?<![A-Za-z0-9_-])(?=((?:[A-Za-z0-9_-]*?-)??)eyJ[A-Za-z0-9_-])\1eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;

// A Set-Cookie header in any spelling of its label (set-cookie, Set_Cookie, setcookie). The whole
// value is replaced: a quoted value up to its closing quote, any other value up to the line end.
const SET_COOKIE_HEADER =
  /(?<![A-Za-z0-9])(set[_.-]?cookie)(["']?[ \t]*[:=][ \t]*)("[^"\r\n]*"|'[^'\r\n]*'|[^\r\n]+)/gi;

// A client address header in free text: x-forwarded-for, x-real-ip, cf-connecting-ip or forwarded
// ("_", "." or no separator inside the name too), then a colon. An address header holds a list,
// so the value is replaced up to the line end, as for Set-Cookie. "forwarded" is also an ordinary
// word, so it counts only with a value of that header (RFC 7239): one that starts with for=, by=,
// host= or proto=. The key=value and JSON-style forms of these names, and of ip, client-ip and
// remote-ip, are fields with one value (the field alternation in scrubString), so the fields
// after them on a log line stay.
const CLIENT_ADDRESS_HEADER =
  /(?<![A-Za-z0-9_.-])(x[_.-]?forwarded[_.-]?for|x[_.-]?real[_.-]?ip|cf[_.-]?connecting[_.-]?ip|forwarded(?=[ \t]*:[ \t]*(?:for|by|host|proto)=))([ \t]*:[ \t]*)([^\r\n]+)/gi;

// Provider API keys. Each pattern starts at the start of its run of key characters and names one
// key shape, so an ordinary identifier or slug that only begins like a prefix stays as it is.
// - OpenRouter: "sk-or-v1-" and exactly 64 hex characters.
// - Resend: "re_", exactly 8 letters or digits, "_", exactly 24 letters or digits, with at least
//   one digit in those two parts.
// - Groq and PostHog: "gsk_" or "phc_" and 32 or more letters or digits with at least two digits
//   and one upper-case letter.
const PROVIDER_API_KEY_SHAPES: readonly RegExp[] = [
  /(?<![A-Za-z0-9_-])sk-or-v1-[0-9A-Fa-f]{64}(?![A-Za-z0-9_-])/g,
  /(?<![A-Za-z0-9_-])re_(?=[A-Za-z_]{0,32}\d)[A-Za-z0-9]{8}_[A-Za-z0-9]{24}(?![A-Za-z0-9_-])/g,
  /(?<![A-Za-z0-9_-])(?:gsk|phc)_(?=(?:[A-Za-z]*\d){2})(?=[a-z0-9]*[A-Z])[A-Za-z0-9]{32,}/g,
];

// "sk-" keys, also behind "sk-proj-" or "sk-ant-apiNN-". The body holds at least two digits and
// one upper-case letter within its first run of 32 or more characters.
// - UNBROKEN: that run is letters, digits and "_" only. This is the shape that counts as a
//   credential (containsCredential).
// - ANY: the run may hold "-" too, as the keys of some providers do. Scrubbing uses this shape,
//   so every text of the first shape is of this one too, and the whole key is replaced.
const SK_API_KEY_UNBROKEN =
  /(?<![A-Za-z0-9_-])sk-(?:proj-|ant-api\d\d-)?(?=(?:[A-Za-z_]*\d){2})(?=[a-z0-9_]*[A-Z])[A-Za-z0-9_]{32,}/g;
const SK_API_KEY_ANY =
  /(?<![A-Za-z0-9_-])sk-(?:proj-|ant-api\d\d-)?(?=(?:[A-Za-z_-]*\d){2})(?=[a-z0-9_-]*[A-Z])[A-Za-z0-9_-]{32,}/g;

const scrubProviderApiKeys = (input: string): string =>
  [...PROVIDER_API_KEY_SHAPES, SK_API_KEY_ANY].reduce(
    (text, pattern) => text.replace(pattern, REDACTED),
    input
  );

const hasProviderApiKey = (input: string): boolean =>
  [...PROVIDER_API_KEY_SHAPES, SK_API_KEY_UNBROKEN].some(
    (pattern) => input.search(pattern) !== -1
  );

// An IBKR account identifier as a whole word: U, DU, F or DF and 6 to 9 digits. Its marker is the
// one that the logger's account pass writes (logger.ts#REDACTED_ACCOUNT; redaction.test.ts
// compares the two), so a log line shows the same marker whichever pass replaced the id.
// Accepted trade-off: a word of this shape in free text is replaced even when it is not an account id.
const IBKR_ACCOUNT_ID = /\b(?:DU|DF|U|F)\d{6,9}\b/g;
const REDACTED_ACCOUNT_ID = "[REDACTED_ACCOUNT]" as const;

// A tailnet host name: the run of host labels that ends in ".ts.net". The match starts at the
// start of its run of host characters, so each run is scanned once.
const TAILNET_HOST =
  /(?<![A-Za-z0-9.-])[A-Za-z0-9.-]*[A-Za-z0-9-]\.ts\.net(?![A-Za-z0-9-])/gi;

// Replaces the whole value of a header-like field and keeps its label, separator and quotes.
const redactFieldValue = (
  _match: string,
  label: string,
  separator: string,
  value: string
): string => {
  const quote = value.startsWith('"') || value.startsWith("'") ? value[0] : "";
  return `${label}${separator}${quote}${REDACTED}${quote}`;
};

const scrubString = (input: string): string => {
  const credentials = input
    .replace(SET_COOKIE_HEADER, redactFieldValue)
    .replace(CLIENT_ADDRESS_HEADER, redactFieldValue)
    .replace(
      /(?<![A-Za-z0-9])(authorization)(["']?\s*[:=]\s*)("(?:Basic|Bearer)\s[^"]*"|'(?:Basic|Bearer)\s[^']*'|(?:Basic|Bearer)\s+[^\s,;]+)/gi,
      (_match, label: string, separator: string, value: string) => {
        const quote =
          value.startsWith('"') || value.startsWith("'") ? value[0] : "";
        return `${label}${separator}${quote}${REDACTED}${quote}`;
      }
    )
    .replace(/\bBearer\s+[^\s,;"']+/gi, `Bearer ${REDACTED}`)
    .replace(
      /\bBasic\s+([A-Za-z0-9+/_-]+={0,2})(?![A-Za-z0-9+/_=-])/gi,
      (match: string, token: string) =>
        isBasicCredential(token) ? `Basic ${REDACTED}` : match
    );
  const fields = scrubAuthUrls(credentials)
    .replace(
      /(?<![A-Za-z0-9_.-])(?=(?:[A-Za-z0-9_.-]{0,127}(?:token|secret|api[_.-]?key|access[_.-]?key|hmac[_.-]?key|password|passwd|passcode|passphrase|private[_.-]?key|address|birthdate|dateofbirth|postalcode|zipcode|providerpayload|providerrequest|providerresponse)[A-Za-z0-9_.-]*|authorization|body|cookie|dob|email(?:body|html|text)?|headers|phone|prompt|completion|requestbody|responsebody|reseturl|setcookie|ip|client[_.-]?ip|remote[_.-]?ip|x[_.-]?forwarded[_.-]?for|x[_.-]?real[_.-]?ip|cf[_.-]?connecting[_.-]?ip|forwarded(?=["']?\s*=|["']\s*:))["']?\s*[:=])([A-Za-z0-9_.-]{1,128})(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&]+)/gi,
      (_match: string, label: string, separator: string, value: string) => {
        const quote =
          value.startsWith('"') || value.startsWith("'") ? value[0] : "";
        return `${label}${separator}${quote}${REDACTED}${quote}`;
      }
    )
    .replace(
      /(?<![A-Za-z0-9])((?:api|private)\s+key)(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&]+)/gi,
      (_match, label: string, separator: string, value: string) => {
        const quote =
          value.startsWith('"') || value.startsWith("'") ? value[0] : "";
        return `${label}${separator}${quote}${REDACTED}${quote}`;
      }
    );
  return scrubProviderApiKeys(
    scrubEmails(scrubPrivateKeys(scrubUrlUserinfo(fields))).replace(
      JWT,
      `$1${REDACTED}`
    )
  )
    .replace(IBKR_ACCOUNT_ID, REDACTED_ACCOUNT_ID)
    .replace(TAILNET_HOST, REDACTED);
};

// Free text (for example model output stored by a feature) with every detected secret or personal
// value replaced by [REDACTED]. Same detectors as log redaction; no length limit is applied here.
export const scrubSecretText = (input: string): string => scrubString(input);

// High-precision credentials only: a PEM private key block, a Bearer or Basic credential, a URL
// with user:password, or a provider API key in one of the exact shapes above. Text with one of
// these is refused rather than stored scrubbed.
export const containsCredential = (input: string): boolean =>
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/u.test(input) ||
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/iu.test(input) ||
  hasUrlUserinfo(input) ||
  hasProviderApiKey(input) ||
  [
    ...input.matchAll(
      /\bBasic\s+([A-Za-z0-9+/_-]+={0,2})(?![A-Za-z0-9+/_=-])/giu
    ),
  ].some((match) => isBasicCredential(String(match[1])));

// True when the text holds anything the log redaction detectors would replace.
export const containsSecretText = (input: string): boolean =>
  scrubString(input) !== input;

const boundedString = (input: string, maxLength: number): string => {
  if (input.length > maxLength) return TRUNCATED;
  return scrubString(input);
};

const sanitizeKey = (key: string, maxLength: number): string => {
  const normalized = normalizeKey(key);
  if (isSensitiveKey(key) && !SAFE_SENSITIVE_FIELD_NAMES.has(normalized)) {
    return REDACTED_KEY;
  }
  const sanitized = boundedString(key, maxLength);
  return sanitized.length === 0 ? "[EmptyKey]" : sanitized;
};

const hasPlainPrototype = (value: object, array: boolean): boolean => {
  try {
    const prototype = Object.getPrototypeOf(value);
    return array
      ? prototype === Array.prototype
      : prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
};

export const redact = (
  input: unknown,
  options: RedactionOptions = {}
): RedactedValue => {
  const maxDepth = normalizeLimit(options.maxDepth, DEFAULT_MAX_DEPTH);
  const maxEntries = normalizeLimit(options.maxEntries, DEFAULT_MAX_ENTRIES);
  const maxKeyLength = normalizeLimit(
    options.maxKeyLength,
    DEFAULT_MAX_KEY_LENGTH
  );
  const maxObjectKeys = normalizeLimit(
    options.maxObjectKeys,
    DEFAULT_MAX_OBJECT_KEYS
  );
  const maxStringLength = normalizeLimit(
    options.maxStringLength,
    DEFAULT_MAX_STRING_LENGTH
  );
  const maxTotalNodes = normalizeLimit(
    options.maxTotalNodes,
    DEFAULT_MAX_TOTAL_NODES
  );
  const active = new WeakSet<object>();
  let visitedNodes = 0;

  function visitObject(value: object, depth: number): RedactedValue {
    if (depth >= maxDepth) return TRUNCATED;
    if (active.has(value)) return CIRCULAR;

    let array: boolean;
    try {
      array = Array.isArray(value);
    } catch {
      return UNSERIALIZABLE;
    }
    if (!hasPlainPrototype(value, array)) return UNSERIALIZABLE;

    active.add(value);
    try {
      if (array) {
        let length: number;
        try {
          const candidate = Reflect.get(value, "length");
          if (
            typeof candidate !== "number" ||
            !Number.isSafeInteger(candidate) ||
            candidate < 0
          ) {
            return UNSERIALIZABLE;
          }
          length = candidate;
        } catch {
          return UNSERIALIZABLE;
        }

        const result: RedactedValue[] = [];
        const count = Math.min(length, maxEntries);
        for (let index = 0; index < count; index += 1) {
          let child: unknown;
          try {
            const descriptor = Object.getOwnPropertyDescriptor(
              value,
              index.toString()
            );
            child =
              descriptor === undefined
                ? undefined
                : "value" in descriptor
                  ? descriptor.value
                  : UNSERIALIZABLE;
          } catch (error) {
            void error;
            child = UNSERIALIZABLE;
          }
          result.push(visit(child, depth + 1));
        }
        if (length > count) result.push(TRUNCATED);
        return result;
      }

      const output: Record<string, RedactedValue> = Object.create(null);
      let processed = 0;
      try {
        // biome-ignore lint/suspicious/noForIn: lazy enumeration keeps maxObjectKeys bounded without allocating every key of a huge object.
        for (const rawKey in value) {
          if (!Object.hasOwn(value, rawKey)) continue;
          if (processed >= maxObjectKeys) {
            output[TRUNCATED] = TRUNCATED;
            break;
          }
          processed += 1;
          if (rawKey.length > maxKeyLength) {
            output[REDACTED_KEY] = REDACTED;
            continue;
          }
          const key = sanitizeKey(rawKey, maxKeyLength);
          if (isSensitiveKey(rawKey)) {
            output[key] = REDACTED;
            continue;
          }

          const descriptor = Object.getOwnPropertyDescriptor(value, rawKey);
          if (descriptor === undefined || !("value" in descriptor)) {
            output[key] = UNSERIALIZABLE;
            continue;
          }
          output[key] = visit(descriptor.value, depth + 1);
        }
      } catch {
        return UNSERIALIZABLE;
      }
      return output;
    } finally {
      active.delete(value);
    }
  }

  function visit(value: unknown, depth: number): RedactedValue {
    visitedNodes += 1;
    if (visitedNodes > maxTotalNodes) return TRUNCATED;

    if (value === null) return null;
    switch (typeof value) {
      case "string": {
        return boundedString(value, maxStringLength);
      }
      case "boolean": {
        return value;
      }
      case "number": {
        return Number.isFinite(value) ? value : NON_FINITE;
      }
      case "undefined": {
        return "[Undefined]";
      }
      case "bigint": {
        return "[BigInt]";
      }
      case "symbol": {
        return "[Symbol]";
      }
      case "function": {
        return "[Function]";
      }
      default: {
        return visitObject(value as object, depth);
      }
    }
  }

  return visit(input, 0);
};

const unsafeSnapshot = (): TypeError => {
  return new TypeError("Unsafe snapshot value");
};

const freezeValue = (
  value: unknown,
  seen: WeakSet<object>,
  state: { nodes: number },
  depth: number
): void => {
  if (value === null || typeof value !== "object") return;
  if (seen.has(value)) {
    return;
  }
  state.nodes += 1;
  if (state.nodes > MAX_FREEZE_NODES || depth > MAX_FREEZE_DEPTH) {
    throw unsafeSnapshot();
  }
  let array: boolean;
  let keys: (string | symbol)[];
  try {
    array = Array.isArray(value);
    if (!hasPlainPrototype(value, array)) throw unsafeSnapshot();
    keys = Reflect.ownKeys(value);
  } catch {
    throw unsafeSnapshot();
  }
  const dataKeys = array ? keys.filter((key) => key !== "length") : keys;
  if (dataKeys.length > MAX_FREEZE_KEYS) throw unsafeSnapshot();

  seen.add(value);
  for (const key of dataKeys) {
    if (typeof key !== "string") {
      throw unsafeSnapshot();
    }
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      throw unsafeSnapshot();
    }
    if (descriptor === undefined || !("value" in descriptor)) {
      throw unsafeSnapshot();
    }
    freezeValue(descriptor.value, seen, state, depth + 1);
  }
  try {
    Object.freeze(value);
  } catch {
    throw unsafeSnapshot();
  }
};

export const freezeSnapshot = <T>(value: T): T => {
  try {
    freezeValue(value, new WeakSet<object>(), { nodes: 0 }, 0);
    return value;
  } catch {
    throw unsafeSnapshot();
  }
};

const invalidSemanticEvent = (): TypeError => {
  return new TypeError(INVALID_EVENT_MESSAGE);
};

const requirePlainRecord = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== "object") {
    throw invalidSemanticEvent();
  }
  let array: boolean;
  try {
    array = Array.isArray(value);
  } catch {
    throw invalidSemanticEvent();
  }
  if (array || !hasPlainPrototype(value, false)) {
    throw invalidSemanticEvent();
  }
  return value as Record<string, unknown>;
};

const readDataProperty = (
  record: Record<string, unknown>,
  key: string
): unknown => {
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(record, key);
  } catch {
    throw invalidSemanticEvent();
  }
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) throw invalidSemanticEvent();
  return descriptor.value;
};

const requireEventString = (value: unknown, maxLength: number): string => {
  if (typeof value !== "string" || value.length === 0) {
    throw invalidSemanticEvent();
  }
  return boundedString(value, maxLength);
};

const optionalEventString = (
  value: unknown,
  maxLength: number
): string | undefined => {
  return typeof value === "string" && value.length > 0
    ? boundedString(value, maxLength)
    : undefined;
};

const canonicalCorrelation = (value: unknown): CorrelationContext => {
  const input = requirePlainRecord(value);
  const requestId = requireEventString(
    readDataProperty(input, "requestId"),
    256
  );
  const traceId = optionalEventString(readDataProperty(input, "traceId"), 32);
  const spanId = optionalEventString(readDataProperty(input, "spanId"), 16);
  const actorId = optionalEventString(readDataProperty(input, "actorId"), 256);
  const route = optionalEventString(readDataProperty(input, "route"), 512);
  const procedure = optionalEventString(
    readDataProperty(input, "procedure"),
    256
  );

  return {
    requestId,
    ...(traceId === undefined ? {} : { traceId }),
    ...(spanId === undefined ? {} : { spanId }),
    ...(actorId === undefined ? {} : { actorId }),
    ...(route === undefined ? {} : { route }),
    ...(procedure === undefined ? {} : { procedure }),
  };
};

export const redactSemanticEvent = (event: SemanticEvent): SemanticEvent => {
  if (
    event !== null &&
    typeof event === "object" &&
    REDACTED_SEMANTIC_EVENTS.has(event)
  ) {
    return event;
  }

  const input = requirePlainRecord(event);
  const eventId = requireEventString(readDataProperty(input, "eventId"), 256);
  const name = requireEventString(readDataProperty(input, "name"), 256);
  const occurredAt = requireEventString(
    readDataProperty(input, "occurredAt"),
    64
  );
  const correlation = canonicalCorrelation(
    readDataProperty(input, "correlation")
  );
  const action = optionalEventString(readDataProperty(input, "action"), 128);
  const entityId = optionalEventString(
    readDataProperty(input, "entityId"),
    256
  );
  const entityType = optionalEventString(
    readDataProperty(input, "entityType"),
    128
  );
  const errorCategory = optionalEventString(
    readDataProperty(input, "errorCategory"),
    128
  );
  const outcomeValue = readDataProperty(input, "outcome");
  const outcome =
    outcomeValue === "success" || outcomeValue === "failure"
      ? outcomeValue
      : undefined;
  const sourceValue = readDataProperty(input, "source");
  const source =
    sourceValue === "api" ||
    sourceValue === "system" ||
    sourceValue === "web" ||
    sourceValue === "worker"
      ? sourceValue
      : undefined;
  const durationValue = readDataProperty(input, "durationMs");
  const durationMs =
    typeof durationValue === "number" &&
    Number.isFinite(durationValue) &&
    durationValue >= 0
      ? durationValue
      : undefined;
  const attributesValue = readDataProperty(input, "attributes");
  const redactedAttributes =
    attributesValue === undefined
      ? undefined
      : redact(attributesValue, {
          maxDepth: 6,
          maxEntries: 64,
          maxKeyLength: 128,
          maxObjectKeys: 64,
          maxStringLength: 2048,
          maxTotalNodes: 1024,
        });
  const attributes =
    redactedAttributes !== null &&
    typeof redactedAttributes === "object" &&
    !Array.isArray(redactedAttributes)
      ? (redactedAttributes as Readonly<Record<string, unknown>>)
      : undefined;

  const snapshot: SemanticEvent = {
    eventId,
    name,
    occurredAt,
    correlation,
    ...(action === undefined ? {} : { action }),
    ...(entityId === undefined ? {} : { entityId }),
    ...(entityType === undefined ? {} : { entityType }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(source === undefined ? {} : { source }),
    ...(errorCategory === undefined ? {} : { errorCategory }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(attributes === undefined ? {} : { attributes }),
  };

  freezeSnapshot(snapshot);
  REDACTED_SEMANTIC_EVENTS.add(snapshot);
  return snapshot;
};
