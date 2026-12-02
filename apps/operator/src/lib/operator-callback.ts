// Pure, isomorphic helper (no server imports) so both the client sign-in component and the
// server helpers can share it (card trust-layers-checks: the operator sign-in client must not
// import apps/operator/src/server). Mirrors the previous location; behavior unchanged.

export const OPERATOR_APP_ORIGIN =
  "https://operator.darkfactory.localhost" as const;

export const safeOperatorCallbackPath = (
  value: string | null | undefined
): string => {
  if (
    value === undefined ||
    value === null ||
    value === "/" ||
    value.length === 0 ||
    value.length > 2048 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    value.includes("#") ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    return "/operator";

  try {
    const parsed = new URL(value, OPERATOR_APP_ORIGIN);
    if (
      parsed.origin !== OPERATOR_APP_ORIGIN ||
      (parsed.pathname !== "/operator" &&
        !parsed.pathname.startsWith("/operator/"))
    ) {
      return "/operator";
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return "/operator";
  }
};
