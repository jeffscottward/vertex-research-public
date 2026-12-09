import { describe, expect, it } from "vitest";
import {
  containsCredential,
  containsSecretText,
  REDACTED,
  redact,
  scrubSecretText,
} from "./redaction.ts";

interface SeededRng {
  readonly nextInt: (bound: number) => number;
  readonly pick: <T>(items: readonly T[]) => T;
}

// Deterministic Park-Miller LCG (zero external dependencies, no bitwise operators).
const createRng = (seed: number): SeededRng => {
  let state = seed % 2_147_483_647;
  if (state <= 0) state += 2_147_483_646;
  const nextInt = (bound: number): number => {
    state = (state * 48_271) % 2_147_483_647;
    return state % bound;
  };
  const pick = <T>(items: readonly T[]): T => items[nextInt(items.length)]!;
  return { nextInt, pick };
};

const ALPHABET =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

const randomToken = (rng: SeededRng, length: number): string => {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += ALPHABET[rng.nextInt(ALPHABET.length)]!;
  }
  return out;
};

const randomCase = (rng: SeededRng, text: string): string =>
  [...text]
    .map((ch) => (rng.nextInt(2) === 0 ? ch.toLowerCase() : ch.toUpperCase()))
    .join("");
const SENSITIVE_KEY_SEEDS = [
  "password",
  "api_key",
  "access_token",
  "refresh_token",
  "authorization",
  "client_secret",
  "private_key",
  "cookie",
  "set-cookie",
  "email",
  "passphrase",
  "hmac_key",
] as const;

const SAFE_KEYS = [
  "requestId",
  "status",
  "durationMs",
  "symbol",
  "count",
  "step",
] as const;

describe("redaction security & idempotence properties", () => {
  it("never leaks sensitive-key values across 300 seeded arbitrarily nested mixed-case payloads", () => {
    const rng = createRng(20_260_101);

    for (let trial = 0; trial < 300; trial += 1) {
      const canary = `CANARY_${trial}_${randomToken(rng, 14)}`;
      const keyName = randomCase(rng, rng.pick(SENSITIVE_KEY_SEEDS));
      const depth = 1 + rng.nextInt(5);

      let payload: unknown = {
        [keyName]: canary,
        [rng.pick(SAFE_KEYS)]: trial,
      };
      for (let level = 0; level < depth; level += 1) {
        if (rng.nextInt(2) === 0) {
          payload = [trial, payload, "safe-label"];
        } else {
          payload = {
            nested: payload,
            [rng.pick(SAFE_KEYS)]: `ok-${level}`,
          };
        }
      }

      const snapshotBefore = JSON.stringify(payload);
      const redacted = redact(payload);
      const serialized = JSON.stringify(redacted);

      expect(serialized).not.toContain(canary);
      expect(serialized).toContain(REDACTED);
      // Non-mutation invariant: original payload is untouched.
      expect(JSON.stringify(payload)).toBe(snapshotBefore);
      // Idempotence invariant: redacting an already-redacted structure is a no-op.
      expect(redact(redacted)).toEqual(redacted);
    }
  });

  it("scrubs injected Bearer, URL-userinfo, and provider API credentials idempotently across 300 seeded strings", () => {
    const rng = createRng(91_827);
    const prefixes = [
      "upstream failed: ",
      "[worker] ",
      "header=",
      "line1\nline2 ",
      "",
    ] as const;
    const suffixes = [
      " (retrying)",
      "\nnext=ok",
      "; done",
      " end",
      "",
    ] as const;

    const hex = "0123456789abcdef";
    const randomHex = (length: number): string => {
      let out = "";
      for (let i = 0; i < length; i += 1) {
        out += hex[rng.nextInt(hex.length)]!;
      }
      return out;
    };

    for (let trial = 0; trial < 300; trial += 1) {
      const body = `A9${randomToken(rng, 28)}7Z`;
      const kind = trial % 6;
      let secretPhrase: string;
      let needle = body;
      if (kind === 0) {
        secretPhrase = `Bearer ${body}`;
      } else if (kind === 1) {
        secretPhrase = `https://svcuser:${body}@api.example.test/v1/data`;
      } else if (kind === 2) {
        secretPhrase = `sk-proj-${body}`;
      } else if (kind === 3) {
        secretPhrase = `gsk_${body}`;
      } else if (kind === 4) {
        const resendTail = randomToken(rng, 24);
        needle = resendTail;
        secretPhrase = `re_A1${randomToken(rng, 6)}_${resendTail}`;
      } else {
        const openRouterHex = randomHex(64);
        needle = openRouterHex;
        secretPhrase = `sk-or-v1-${openRouterHex}`;
      }
      const raw = `${rng.pick(prefixes)}${secretPhrase}${rng.pick(suffixes)}`;

      expect(containsCredential(raw)).toBe(true);
      expect(containsSecretText(raw)).toBe(true);

      const scrubbed = scrubSecretText(raw);
      expect(scrubbed).not.toContain(needle);
      expect(scrubbed).toContain(REDACTED);
      expect(containsCredential(scrubbed)).toBe(false);
      // Idempotence invariant.
      expect(scrubSecretText(scrubbed)).toBe(scrubbed);
    }
  });

  it("bounds depth, circular references, and non-finite numbers safely across 200 seeded graphs", () => {
    const rng = createRng(31_415);

    for (let trial = 0; trial < 200; trial += 1) {
      const root: Record<string, unknown> = {
        badNum: rng.nextInt(2) === 0 ? Number.NaN : Number.POSITIVE_INFINITY,
        ok: trial,
      };
      if (rng.nextInt(2) === 0) {
        root["self"] = root;
      }
      let cursor: Record<string, unknown> = root;
      const chainDepth = 2 + rng.nextInt(12);
      for (let d = 0; d < chainDepth; d += 1) {
        const next: Record<string, unknown> = {
          password: `pw-${trial}-${d}`,
          step: d,
        };
        cursor["child"] = next;
        cursor = next;
      }

      const out = redact(root, { maxDepth: 6 });
      const text = JSON.stringify(out);
      expect(text).not.toContain(`pw-${trial}-`);
      expect(redact(out, { maxDepth: 6 })).toEqual(out);
    }
  });
});
