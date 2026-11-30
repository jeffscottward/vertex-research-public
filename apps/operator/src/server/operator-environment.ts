// `safeOperatorCallbackPath` and `OPERATOR_APP_ORIGIN` live in the pure lib module
// (../lib/operator-callback.ts) so the client sign-in component imports isomorphic code, not
// server code (card trust-layers-checks). Import them from ../lib/operator-callback.ts directly.
import { OPERATOR_APP_ORIGIN } from "../lib/operator-callback.ts";

export const assertLocalOperatorEnvironment = (
  env: Readonly<{ APP_ENV: string }>
): void => {
  if (env.APP_ENV !== "development" && env.APP_ENV !== "test") {
    throw new Error("Operator app is development-only");
  }
};

const MUTATION_METHODS = Object.freeze(["POST", "PATCH", "DELETE"] as const);

export const isOperatorMutationDenied = (request: Request): boolean => {
  if (
    !MUTATION_METHODS.includes(
      request.method.toUpperCase() as (typeof MUTATION_METHODS)[number]
    )
  ) {
    return false;
  }
  if (request.headers.get("origin") !== OPERATOR_APP_ORIGIN) return true;
  const fetchSite = request.headers.get("sec-fetch-site");
  return fetchSite !== null && fetchSite !== "same-origin";
};
