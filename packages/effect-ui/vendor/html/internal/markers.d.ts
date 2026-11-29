/**
 * The comment markers around an instance's nodes in server HTML:
 * `<!--[path-->` and `<!--]path-->`.
 *
 * A path is escaped so it can't end the comment early, and so it reads back
 * exactly after HTML parsing: the parser turns CR and CRLF into LF and NUL
 * into U+FFFD, and a lone surrogate can't be encoded as UTF-8. Those
 * characters, the other C0 controls and DEL are written as `%XX` or `%uXXXX`.
 */
export {};
//# sourceMappingURL=markers.d.ts.map