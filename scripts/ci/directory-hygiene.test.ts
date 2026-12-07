import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  findNearDuplicateSiblingDirectories,
  formatCollision,
  normalizeDirectoryName,
} from "./directory-hygiene.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

describe("normalizeDirectoryName", () => {
  it("normalizes case, separators, and plural trailing s", () => {
    expect(normalizeDirectoryName("quant-vps")).toBe("quantvp");
    expect(normalizeDirectoryName("quantvps")).toBe("quantvp");
    expect(normalizeDirectoryName("Quant_VPS")).toBe("quantvp");
    expect(normalizeDirectoryName("test")).toBe("test");
    expect(normalizeDirectoryName("tests")).toBe("test");
    expect(normalizeDirectoryName("my.dir")).toBe("mydir");
  });

  it("preserves short names and -ss endings", () => {
    expect(normalizeDirectoryName("js")).toBe("js");
    expect(normalizeDirectoryName("ts")).toBe("ts");
    expect(normalizeDirectoryName("class")).toBe("class");
    expect(normalizeDirectoryName("freshness")).toBe("freshness");
  });
});

describe("findNearDuplicateSiblingDirectories", () => {
  it("flags hyphen, case, and plural sibling collisions", () => {
    const collisions = findNearDuplicateSiblingDirectories([
      "README.md",
      "infra/quant-vps/index.ts",
      "infra/quantvps/README.md",
      "pkg/test/a.test.ts",
      "pkg/tests/b.test.ts",
      "pkg/Tests/c.test.ts",
      "root-dir/a.ts",
      "root_dir/b.ts",
    ]);

    expect(collisions.map(formatCollision)).toEqual([
      'root: near-duplicate sibling directories [root_dir, root-dir] (key "rootdir")',
      'infra/: near-duplicate sibling directories [quant-vps, quantvps] (key "quantvp")',
      'pkg/: near-duplicate sibling directories [test, tests, Tests] (key "test")',
    ]);
  });

  it("allows distinct siblings and matching names under different parents", () => {
    const collisions = findNearDuplicateSiblingDirectories([
      "packages/api/src/options/a.ts",
      "packages/api/src/options-engine/b.ts",
      "packages/api/src/flow/a.ts",
      "packages/db/src/server/flow/b.ts",
      "infra/openbb/rig/install.sh",
      "infra/openbb/freshness/install.sh",
      "infra/openbb/overdue/install.sh",
      "js/a.js",
      "j/b.js",
      "class/a.ts",
      "clas/b.ts",
    ]);

    expect(collisions).toEqual([]);
  });
});

describe("repository directory hygiene", () => {
  it("has zero near-duplicate sibling directories across all tracked files", () => {
    const tracked = execFileSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
      .split("\0")
      .filter((entry) => entry.length > 0);

    expect(tracked.length).toBeGreaterThan(0);
    expect(
      findNearDuplicateSiblingDirectories(tracked).map(formatCollision)
    ).toEqual([]);
  });
});
