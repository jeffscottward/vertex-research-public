export interface FetchGuardTarget {
  fetch?: typeof globalThis.fetch;
  window?: unknown;
}

const describeFetchInput = (
  input: Parameters<typeof globalThis.fetch>[0]
): string => {
  if (typeof input === "string") return input;
  return "url" in input ? input.url : input.href;
};

/**
 * Replaces `target.fetch` with an immediate rejection in jsdom test files
 * (`target.window !== undefined`) so unstubbed component gateways never open
 * real network sockets. Returns `true` when the guard was installed.
 */
export const installJsdomFetchGuard = (
  target: FetchGuardTarget = globalThis
): boolean => {
  if (target.window === undefined) return false;
  target.fetch = ((input: Parameters<typeof globalThis.fetch>[0]) =>
    Promise.reject(
      new Error(
        `Unstubbed fetch in jsdom test: ${describeFetchInput(input)}. Stub globalThis.fetch or inject a fake gateway.`
      )
    )) as typeof globalThis.fetch;
  return true;
};
