// The canonical form of a request pathname, for comparing a path with a list of auth paths.
// One percent-decoding pass, repeated slashes collapsed, trailing slashes dropped, lower case.
// Null means the pathname has no canonical form and must be refused: its encoding is malformed,
// or it holds a slash, backslash or NUL in encoded form (or a backslash or NUL as such).
const ENCODED_SEPARATOR_OR_NUL = /%(?:2f|5c|00)/iu;
const SEPARATOR_OR_NUL = /[\\\0]/u;

const collapseSlashes = (path: string): string =>
  path
    .split("/")
    .filter((segment, index) => index === 0 || segment !== "")
    .join("/");

export const canonicalRequestPath = (pathname: string): string | null => {
  if (ENCODED_SEPARATOR_OR_NUL.test(pathname)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (SEPARATOR_OR_NUL.test(decoded)) return null;
  const collapsed = collapseSlashes(
    decoded.startsWith("/") ? decoded : `/${decoded}`
  );
  return collapsed === "" ? "/" : collapsed.toLowerCase();
};
