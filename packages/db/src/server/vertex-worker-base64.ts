// What: Canonical base64 decoding helpers shared by Vertex worker store and backtest read proofs.
// Used by: packages/db/src/server/vertex-worker-store.ts, packages/db/src/server/vertex-worker-backtest-read-proof.ts.
import { fail, string } from "./vertex-persistence-core.ts";

export const canonicalBase64 = (bytes: Uint8Array): string => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};

export const decode = (value: unknown): Uint8Array => {
  const text = string(value);
  if (
    text.length > 1_398_104 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      text
    )
  )
    fail("invalid");
  let raw: string;
  try {
    raw = atob(text);
  } catch {
    return fail("invalid");
  }
  const bytes = Uint8Array.from(raw, (char) => char.charCodeAt(0));
  if (bytes.byteLength > 1_048_576 || canonicalBase64(bytes) !== text)
    fail("invalid");
  return bytes;
};
