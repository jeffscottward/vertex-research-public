// Directory-hygiene CI guard (card tree-sweep-vertex-research-public, 2026-12-06).
// Fails when any parent directory contains two or more tracked sibling
// directories whose names collapse to the same normalized key (for example
// `quant-vps` vs `quantvps`, or `test` vs `tests`), so near-duplicate sibling
// folders cannot silently recur.

export interface SiblingCollision {
  readonly key: string;
  readonly names: readonly string[];
  readonly parent: string;
}

/**
 * Canonical comparison key for a single directory segment.
 * Lowercases, strips `-`, `_`, and `.`, and singularizes a trailing `s` only
 * when length > 2 and the word does not end in `ss` (so `js`/`ts` and
 * `class`/`freshness` stay distinct while `test`/`tests` and
 * `quant-vps`/`quantvps` collide).
 */
export const normalizeDirectoryName = (name: string): string => {
  const base = name.toLowerCase().replace(/[-_.]/gu, "");
  return base.length > 2 && base.endsWith("s") && !base.endsWith("ss")
    ? base.slice(0, -1)
    : base;
};

/**
 * Collects every near-duplicate sibling directory group across all directories
 * implied by `trackedPaths` (POSIX paths relative to repository root).
 */
export const findNearDuplicateSiblingDirectories = (
  trackedPaths: readonly string[]
): SiblingCollision[] => {
  const childrenByParent = new Map<string, Set<string>>();

  for (const rawPath of trackedPaths) {
    const segments = rawPath.split("/").filter((segment) => segment.length > 0);
    // Walk only directory segments (everything before the filename).
    let parent = ".";
    for (let index = 0; index < segments.length - 1; index++) {
      const child = segments[index] as string;
      let siblings = childrenByParent.get(parent);
      if (!siblings) {
        siblings = new Set<string>();
        childrenByParent.set(parent, siblings);
      }
      siblings.add(child);
      parent = parent === "." ? child : `${parent}/${child}`;
    }
  }

  const collisions: SiblingCollision[] = [];
  for (const [parent, siblings] of [...childrenByParent.entries()].sort(
    ([a], [b]) => a.localeCompare(b)
  )) {
    const byKey = new Map<string, string[]>();
    for (const child of [...siblings].sort((a, b) => a.localeCompare(b))) {
      const key = normalizeDirectoryName(child);
      const group = byKey.get(key);
      if (group) {
        group.push(child);
      } else {
        byKey.set(key, [child]);
      }
    }
    for (const [key, names] of byKey.entries()) {
      if (names.length > 1) {
        collisions.push({ key, names, parent });
      }
    }
  }

  return collisions;
};

/** Formats one collision as a concise actionable failure line. */
export const formatCollision = (collision: SiblingCollision): string => {
  const location = collision.parent === "." ? "root" : `${collision.parent}/`;
  return `${location}: near-duplicate sibling directories [${collision.names.join(", ")}] (key "${collision.key}")`;
};
