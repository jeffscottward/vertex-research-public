import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Vendored snapshots (Effect-TS/ui, pending npm): every file under a package's `vendor/` folder is
// listed in the `vendor.sha512` manifest next to that folder, one `<sha512 hex>  <path>` line per
// file, sorted by path. This test recomputes each hash, so a missing, extra or changed file fails,
// and it requires the full 40-character upstream commit id in each NOTICE.md.
//
// After replacing a snapshot, write its manifest again from the package folder:
//   find vendor -type f | LC_ALL=C sort | xargs sha512sum > vendor.sha512
// and check it the same way: `sha512sum --check --quiet vendor.sha512`.
const root = fileURLToPath(new URL("../../", import.meta.url));

const SNAPSHOTS = [
  { directory: "packages/effect-ui", name: "@effect/ui" },
  { directory: "packages/effect-ui-kit", name: "@effect/ui-kit" },
] as const;
const VENDOR_FOLDER = "vendor";
const MANIFEST_FILE = "vendor.sha512";
const MANIFEST_LINE = /^([0-9a-f]{128}) {2}(vendor\/[^\s\\]+)$/u;
const NOTICE_COMMIT = /^- \*\*Commit:\*\* `([^`]*)`/mu;
const FULL_COMMIT_ID = /^[0-9a-f]{40}$/u;

type Hashes = ReadonlyMap<string, string>;

type SnapshotDifference = Readonly<{
  changed: readonly string[];
  extra: readonly string[];
  missing: readonly string[];
}>;

const byCodeUnit = (left: string, right: string): number => {
  if (left < right) return -1;
  return left > right ? 1 : 0;
};

/** Manifest text to path → hash. Throws on a malformed, repeated or unsorted line. */
const parseManifest = (text: string): Hashes => {
  if (!text.endsWith("\n")) throw new Error("manifest must end with a newline");
  const hashes = new Map<string, string>();
  let previous = "";
  for (const [index, line] of text.slice(0, -1).split("\n").entries()) {
    const match = MANIFEST_LINE.exec(line);
    if (match === null)
      throw new Error(`manifest line ${index + 1} is malformed`);
    const [, hash = "", path = ""] = match;
    if (path.split("/").includes("..")) {
      throw new Error(`manifest line ${index + 1} leaves the vendor folder`);
    }
    if (byCodeUnit(previous, path) >= 0) {
      throw new Error(`manifest line ${index + 1} is repeated or not sorted`);
    }
    hashes.set(path, hash);
    previous = path;
  }
  return hashes;
};

/** Every regular file below `folder`, as sorted posix paths that start with the folder name. */
const vendoredFiles = async (
  packageDirectory: string,
  folder: string
): Promise<readonly string[]> => {
  const files: string[] = [];
  const entries = await readdir(join(packageDirectory, folder), {
    withFileTypes: true,
  });
  for (const entry of entries) {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...(await vendoredFiles(packageDirectory, path)));
    } else if (entry.isFile()) {
      files.push(path);
    } else {
      throw new Error(`${path} is neither a regular file nor a folder`);
    }
  }
  return files.sort(byCodeUnit);
};

const hashFiles = async (
  packageDirectory: string,
  paths: readonly string[]
): Promise<Hashes> => {
  const hashes = new Map<string, string>();
  for (const path of paths) {
    const bytes = await readFile(join(packageDirectory, path));
    hashes.set(path, createHash("sha512").update(bytes).digest("hex"));
  }
  return hashes;
};

const compareSnapshot = (
  manifest: Hashes,
  actual: Hashes
): SnapshotDifference => ({
  changed: [...manifest.keys()].filter(
    (path) => actual.has(path) && actual.get(path) !== manifest.get(path)
  ),
  extra: [...actual.keys()].filter((path) => !manifest.has(path)),
  missing: [...manifest.keys()].filter((path) => !actual.has(path)),
});

const NO_DIFFERENCE: SnapshotDifference = {
  changed: [],
  extra: [],
  missing: [],
};

const noticeCommit = async (directory: string): Promise<string> => {
  const notice = await readFile(join(root, directory, "NOTICE.md"), "utf8");
  return NOTICE_COMMIT.exec(notice)?.[1] ?? "";
};

describe("vendored snapshot check", () => {
  const HASH_A = "a".repeat(128);
  const HASH_B = "b".repeat(128);

  it("reads a sorted manifest", () => {
    expect([
      ...parseManifest(`${HASH_A}  vendor/a.js\n${HASH_B}  vendor/b/c.d.ts\n`),
    ]).toEqual([
      ["vendor/a.js", HASH_A],
      ["vendor/b/c.d.ts", HASH_B],
    ]);
  });

  it.each([
    ["no final newline", `${HASH_A}  vendor/a.js`],
    ["one space", `${HASH_A} vendor/a.js\n`],
    ["a short hash", `${"a".repeat(127)}  vendor/a.js\n`],
    ["an upper-case hash", `${"A".repeat(128)}  vendor/a.js\n`],
    ["a path outside the vendor folder", `${HASH_A}  src/a.js\n`],
    ["a path that leaves the vendor folder", `${HASH_A}  vendor/../a.js\n`],
    ["a blank line", `${HASH_A}  vendor/a.js\n\n`],
    ["a repeated path", `${HASH_A}  vendor/a.js\n${HASH_B}  vendor/a.js\n`],
    ["unsorted paths", `${HASH_A}  vendor/b.js\n${HASH_B}  vendor/a.js\n`],
  ])("refuses a manifest with %s", (_name, text) => {
    expect(() => parseManifest(text)).toThrow(/manifest/u);
  });

  it("names each missing, extra and changed file", () => {
    const manifest = new Map([
      ["vendor/kept.js", HASH_A],
      ["vendor/changed.js", HASH_A],
      ["vendor/missing.js", HASH_A],
    ]);
    const actual = new Map([
      ["vendor/kept.js", HASH_A],
      ["vendor/changed.js", HASH_B],
      ["vendor/extra.js", HASH_B],
    ]);
    expect(compareSnapshot(manifest, actual)).toEqual({
      changed: ["vendor/changed.js"],
      extra: ["vendor/extra.js"],
      missing: ["vendor/missing.js"],
    });
    expect(compareSnapshot(manifest, manifest)).toEqual(NO_DIFFERENCE);
  });
});

describe.each(SNAPSHOTS)("vendored snapshot $name", ({ directory }) => {
  const packageDirectory = join(root, directory);

  it("matches its manifest: no missing, extra or changed file", async () => {
    const manifest = parseManifest(
      await readFile(join(packageDirectory, MANIFEST_FILE), "utf8")
    );
    const files = await vendoredFiles(packageDirectory, VENDOR_FOLDER);
    expect(files.length).toBeGreaterThan(0);
    expect(
      compareSnapshot(manifest, await hashFiles(packageDirectory, files))
    ).toEqual(NO_DIFFERENCE);
    expect(manifest.size).toBe(files.length);
  });

  it("names the full upstream commit id in NOTICE.md", async () => {
    expect(await noticeCommit(directory)).toMatch(FULL_COMMIT_ID);
  });

  it("names the same commit as its package description", async () => {
    const manifest: unknown = JSON.parse(
      await readFile(join(packageDirectory, "package.json"), "utf8")
    );
    const description =
      typeof manifest === "object" &&
      manifest !== null &&
      "description" in manifest &&
      typeof manifest.description === "string"
        ? manifest.description
        : "";
    const shortId = /Effect-TS\/ui ([0-9a-f]{7,40})\b/u.exec(description)?.[1];
    expect(shortId).toBeDefined();
    expect((await noticeCommit(directory)).startsWith(shortId ?? "?")).toBe(
      true
    );
  });
});

describe("vendored snapshots", () => {
  it("come from one upstream commit", async () => {
    const commits = await Promise.all(
      SNAPSHOTS.map(({ directory }) => noticeCommit(directory))
    );
    expect(new Set(commits).size).toBe(1);
  });
});
