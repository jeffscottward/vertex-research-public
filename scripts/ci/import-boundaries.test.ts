import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  findBoundaryViolations,
  formatViolation,
  isCheckedFile,
  parseModule,
  readAppFiles,
  runImportBoundariesCli,
} from "./import-boundaries.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

describe("isCheckedFile", () => {
  it("accepts app source and rejects tests and declarations", () => {
    expect(isCheckedFile("apps/web/src/components/foo.tsx")).toBe(true);
    expect(isCheckedFile("apps/web/src/components/foo.test.tsx")).toBe(false);
    expect(isCheckedFile("apps/web/src/server/foo.d.ts")).toBe(false);
    expect(isCheckedFile("apps/web/src/lib/test/helper.ts")).toBe(false);
    expect(isCheckedFile("packages/api/src/server/foo.ts")).toBe(false);
  });
});

describe("parseModule", () => {
  it("marks a 'use client' file and lists runtime specifiers, ignoring type-only", () => {
    const text = `"use client";
import { a } from "./a.ts";
import type { B } from "./b.ts";
import c from "@darkfactory/api/server";
export const y = a + c;`;
    const parsed = parseModule("apps/web/src/components/x.tsx", text);
    expect(parsed.client).toBe(true);
    expect(parsed.specifiers).toContain("./a.ts");
    expect(parsed.specifiers).toContain("@darkfactory/api/server");
    expect(parsed.specifiers).not.toContain("./b.ts");
  });

  it("counts a runtime re-export but not a type-only re-export", () => {
    const text = `export { a } from "./runtime.ts";
export type { B } from "./types.ts";
export * from "./star.ts";`;
    const parsed = parseModule("apps/x/src/barrel.ts", text);
    expect(parsed.client).toBe(false);
    expect(parsed.specifiers).toContain("./runtime.ts");
    expect(parsed.specifiers).toContain("./star.ts");
    expect(parsed.specifiers).not.toContain("./types.ts");
  });

  it("ignores non-relative specifiers when building the service-import rule", () => {
    const text = `import x from "left-pad";\nexport const y = x;`;
    expect(parseModule("apps/x/src/a.ts", text).specifiers).toContain(
      "left-pad"
    );
  });

  it("does not set client when the first statement is not a string-literal directive", () => {
    // First statement is an import, so the leading-directive scan breaks immediately.
    const text = `import { z } from "./z.ts";\nexport const y = z;`;
    const parsed = parseModule("apps/x/src/no-directive.ts", text);
    expect(parsed.client).toBe(false);
    expect(parsed.specifiers).toContain("./z.ts");
  });

  it("treats a non-directive leading string as not a client marker", () => {
    // Leading expression statement that IS a string literal but not "use client".
    const parsed = parseModule(
      "apps/x/src/other.ts",
      `"use strict";\nexport const y = 1;`
    );
    expect(parsed.client).toBe(false);
  });
});

describe("findBoundaryViolations + formatViolation", () => {
  const files = new Map<string, string>([
    [
      "apps/x/src/components/sign-in.tsx",
      `"use client";\nimport { v } from "../server/env.ts";\nexport const y = v;`,
    ],
    ["apps/x/src/server/env.ts", "export const v = 1;\n"],
    [
      "apps/x/src/app/page.tsx",
      `import { v } from "../server/env.ts";\nexport const y = v;`,
    ],
  ]);

  it("flags the client-to-server import but not the server component", () => {
    const v = findBoundaryViolations(files);
    expect(v).toHaveLength(1);
    expect(v[0]?.rule).toBe("server-code-in-client");
    expect(v[0]?.file).toBe("apps/x/src/components/sign-in.tsx");
    expect(formatViolation(v[0]!)).toContain("[server-code-in-client]");
  });

  it("flags apps importing services internals but not the contracts", () => {
    const tree = new Map<string, string>([
      [
        "apps/x/src/app/trade.ts",
        `import { run } from "../../../../services/nautilus/internal.ts";\nimport { contract } from "../../../../services/contracts/trade.ts";\nexport const y = run + contract;`,
      ],
    ]);
    const v = findBoundaryViolations(tree);
    expect(v.map((x) => x.rule)).toEqual(["apps-no-service-internals"]);
    expect(v[0]?.specifier).toContain("services/nautilus/internal.ts");
    expect(formatViolation(v[0]!)).toContain("[apps-no-service-internals]");
  });

  it("sorts by file, then rule, then specifier (exercises the whole comparator)", () => {
    // One file importing two different services internals (same file, same rule, different
    // specifiers) forces the `|| specifier` tie-break; a second file forces the `|| file` break.
    const tree = new Map<string, string>([
      [
        "apps/z/src/app/page.tsx",
        `import { a } from "../../../../services/bbb/internal.ts";\nimport { b } from "../../../../services/aaa/internal.ts";\nexport const y = a + b;`,
      ],
      [
        "apps/a/src/app/other.ts",
        `import { c } from "../../../../services/aaa/internal.ts";\nexport const y = c;`,
      ],
    ]);
    const v = findBoundaryViolations(tree);
    expect(v.length).toBe(3);
    expect(v.map((x) => `${x.file}|${x.specifier}`)).toEqual([
      "apps/a/src/app/other.ts|../../../../services/aaa/internal.ts",
      "apps/z/src/app/page.tsx|../../../../services/aaa/internal.ts",
      "apps/z/src/app/page.tsx|../../../../services/bbb/internal.ts",
    ]);
  });

  it("skips non-checked files (tests) and files with no outgoing edges", () => {
    const tree = new Map<string, string>([
      [
        "apps/x/src/components/has-violation.test.tsx",
        `"use client";\nimport { v } from "../server/env.ts";\nexport const y = v;`,
      ],
      ["apps/x/src/server/env.ts", "export const v = 1;\n"],
      ["apps/x/src/leaf.ts", "export const leaf = 1;\n"],
    ]);
    // The .test file is not checked, so it cannot introduce a violation.
    expect(findBoundaryViolations(tree)).toHaveLength(0);
  });

  it("handles a client file with no outgoing edges (empty edges list)", () => {
    // A "use client" module that imports nothing has an empty edges list; the walk visits it and
    // finds no server path, so there is no violation.
    const tree = new Map<string, string>([
      ["apps/x/src/components/empty.tsx", `"use client";\nexport const y = 1;`],
    ]);
    expect(findBoundaryViolations(tree)).toHaveLength(0);
  });

  it("is clean on the live app tree", async () => {
    const live = await readAppFiles(root);
    expect(live.size).toBeGreaterThan(0);
    expect(findBoundaryViolations(live)).toHaveLength(0);
  }, 30_000);
});

const captureIo = () => {
  const out: string[] = [];
  const err: string[] = [];
  return {
    err,
    io: {
      root,
      stderr: { write: (t: string) => err.push(t) },
      stdout: { write: (t: string) => out.push(t) },
    },
    out,
  };
};

describe("runImportBoundariesCli", () => {
  it("exits 0 and reports the clean file count on the live tree", async () => {
    const { io, out, err } = captureIo();
    expect(await runImportBoundariesCli(io)).toBe(0);
    expect(out.join("")).toMatch(/import-boundaries: clean \(\d+ app files\)/u);
    expect(err.join("")).toBe("");
  }, 30_000);
});

const makeViolatingRepo = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "ib-cli-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  mkdirSync(join(dir, "apps", "x", "src", "components"), { recursive: true });
  mkdirSync(join(dir, "apps", "x", "src", "server"), { recursive: true });
  writeFileSync(
    join(dir, "apps", "x", "src", "server", "env.ts"),
    "export const v = 1;\n"
  );
  writeFileSync(
    join(dir, "apps", "x", "src", "components", "sign-in.tsx"),
    '"use client";\nimport { v } from "../server/env.ts";\nexport const y = v;\n'
  );
  execFileSync("git", ["add", "-A"], { cwd: dir });
  return dir;
};

describe("runImportBoundariesCli (violation path)", () => {
  it("exits 1 and writes one line per violation to stderr", async () => {
    const dir = makeViolatingRepo();
    try {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runImportBoundariesCli({
        root: dir,
        stderr: { write: (t: string) => err.push(t) },
        stdout: { write: (t: string) => out.push(t) },
      });
      expect(code).toBe(1);
      expect(err.join("")).toMatch(/import-boundaries: 1 violation\(s\)/u);
      expect(err.join("")).toContain("[server-code-in-client]");
      expect(out.join("")).toBe("");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
