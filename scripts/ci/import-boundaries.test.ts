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
  isWorkspaceSourceFile,
  parseModule,
  readAppFiles,
  readWorkspaceFiles,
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

describe("isWorkspaceSourceFile", () => {
  it("accepts non-test app and package sources and rejects tests, vendor and generated files", () => {
    expect(isWorkspaceSourceFile("apps/web/src/components/foo.tsx")).toBe(true);
    expect(isWorkspaceSourceFile("packages/api/src/server/foo.ts")).toBe(true);
    expect(isWorkspaceSourceFile("packages/api/src/server/foo.test.ts")).toBe(
      false
    );
    expect(isWorkspaceSourceFile("packages/effect-ui/vendor/index.js")).toBe(
      false
    );
    expect(isWorkspaceSourceFile("packages/auth/generated/schema.ts")).toBe(
      false
    );
    expect(isWorkspaceSourceFile("scripts/ci/import-boundaries.ts")).toBe(
      false
    );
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

  it("flags vendor SDK imports outside their adapter directory while allowing adapters", () => {
    const tree = new Map<string, string>([
      [
        "packages/api/src/server/mailer.ts",
        'import { Resend } from "resend";\nexport const m = Resend;\n',
      ],
      [
        "packages/api/src/server/db.ts",
        'import pg from "pg";\nexport const p = pg;\n',
      ],
      [
        "packages/api/src/server/trace.ts",
        'import { trace } from "@opentelemetry/api";\nexport const t = trace;\n',
      ],
      [
        "apps/web/src/lib/analytics.ts",
        'import posthog from "posthog-js";\nexport const a = posthog;\n',
      ],
      [
        "packages/api/src/server/llm.ts",
        'import Groq from "groq-sdk";\nexport const g = Groq;\n',
      ],
      [
        "packages/email/src/server/provider.ts",
        'import { Resend } from "resend";\nexport const ok = Resend;\n',
      ],
      [
        "packages/db/src/server/client.ts",
        'import pg from "pg";\nexport const ok = pg;\n',
      ],
      [
        "packages/testkit/src/postgres.ts",
        'import pg from "pg";\nexport const ok = pg;\n',
      ],
      [
        "packages/observability/src/server/otel.ts",
        'import { trace } from "@opentelemetry/api";\nexport const ok = trace;\n',
      ],
    ]);
    const violations = findBoundaryViolations(tree);
    expect(violations.map((v) => `${v.file}|${v.rule}|${v.specifier}`)).toEqual(
      [
        "apps/web/src/lib/analytics.ts|vendor-sdk-outside-adapter|posthog-js",
        "packages/api/src/server/db.ts|vendor-sdk-outside-adapter|pg",
        "packages/api/src/server/llm.ts|vendor-sdk-outside-adapter|groq-sdk",
        "packages/api/src/server/mailer.ts|vendor-sdk-outside-adapter|resend",
        "packages/api/src/server/trace.ts|vendor-sdk-outside-adapter|@opentelemetry/api",
      ]
    );
  });

  it("flags cross-package src imports while allowing intra-package relative imports", () => {
    const tree = new Map<string, string>([
      [
        "packages/api/src/server/a.ts",
        'import { x } from "@darkfactory/db/src/server/client";\nimport { y } from "../../../db/src/server/index.ts";\nimport { z } from "./local.ts";\nexport const out = x + y + z;\n',
      ],
      ["packages/api/src/server/local.ts", "export const z = 1;\n"],
    ]);
    const violations = findBoundaryViolations(tree);
    expect(violations.map((v) => `${v.rule}|${v.specifier}`)).toEqual([
      "cross-package-src-import|../../../db/src/server/index.ts",
      "cross-package-src-import|@darkfactory/db/src/server/client",
    ]);
  });

  it("flags server, node, and db imports inside API contracts", () => {
    const tree = new Map<string, string>([
      [
        "packages/api/src/contracts/bad.ts",
        'import { a } from "../server/impl.ts";\nimport { b } from "@darkfactory/db";\nimport { c } from "@darkfactory/db/schema";\nimport { d } from "node:crypto";\nimport { e } from "@darkfactory/auth/server";\nimport { f } from "server-only";\nexport const out = a + b + c + d + e + f;\n',
      ],
      [
        "packages/api/src/contracts/good.ts",
        'import { z } from "zod";\nexport const schema = z.string();\n',
      ],
    ]);
    const violations = findBoundaryViolations(tree);
    expect(violations.map((v) => `${v.rule}|${v.specifier}`)).toEqual([
      "contracts-no-server-import|../server/impl.ts",
      "contracts-no-server-import|@darkfactory/auth/server",
      "contracts-no-server-import|@darkfactory/db",
      "contracts-no-server-import|@darkfactory/db/schema",
      "contracts-no-server-import|node:crypto",
      "contracts-no-server-import|server-only",
    ]);
  });

  it("validates server-export browser poisoning across package manifests", () => {
    const goodStub = 'throw new Error("unavailable in browser");\n';
    const badStub = 'import "node:fs";\nthrow new Error("bad");\n';
    const tree = new Map<string, string>([
      [
        "packages/good/package.json",
        JSON.stringify({
          exports: {
            ".": "./src/index.ts",
            "./server": {
              workerd: "./src/server/index.ts",
              worker: "./src/server/index.ts",
              browser: "./src/server/unsupported.ts",
              import: "./src/server/index.ts",
              default: "./src/server/index.ts",
            },
          },
          sideEffects: ["./src/server/unsupported.ts"],
        }),
      ],
      ["packages/good/src/server/unsupported.ts", goodStub],
      ["packages/no-exports/package.json", JSON.stringify({ name: "x" })],
      [
        "packages/bad-missing/package.json",
        JSON.stringify({
          exports: {
            "./server": "./src/server/index.ts",
            "./server/sub": { import: "./src/server/sub.ts" },
          },
        }),
      ],
      [
        "packages/bad-order/package.json",
        JSON.stringify({
          exports: {
            "./server": {
              browser: "./src/server/unsupported.ts",
              workerd: "./src/server/index.ts",
            },
          },
          sideEffects: ["./src/server/unsupported.ts"],
        }),
      ],
      ["packages/bad-order/src/server/unsupported.ts", goodStub],
      [
        "packages/bad-stub/package.json",
        JSON.stringify({
          exports: {
            "./server/a": { browser: "./src/server/bad.ts" },
            "./server/b": { browser: "./src/server/missing.ts" },
          },
          sideEffects: ["./src/server/bad.ts", "./src/server/missing.ts"],
        }),
      ],
      ["packages/bad-stub/src/server/bad.ts", badStub],
      [
        "packages/bad-side-effects/package.json",
        JSON.stringify({
          exports: {
            "./server": { browser: "./src/server/unsupported.ts" },
          },
        }),
      ],
      ["packages/bad-side-effects/src/server/unsupported.ts", goodStub],
    ]);
    const violations = findBoundaryViolations(tree);
    expect(violations.map((v) => `${v.file}|${v.rule}|${v.specifier}`)).toEqual(
      [
        "packages/bad-missing/package.json|server-export-browser-poison|./server (missing browser condition)",
        "packages/bad-missing/package.json|server-export-browser-poison|./server/sub (missing browser condition)",
        "packages/bad-order/package.json|server-export-browser-poison|./server -> ./src/server/unsupported.ts",
        "packages/bad-side-effects/package.json|server-export-browser-poison|./server -> ./src/server/unsupported.ts",
        "packages/bad-stub/package.json|server-export-browser-poison|./server/a -> ./src/server/bad.ts",
        "packages/bad-stub/package.json|server-export-browser-poison|./server/b -> ./src/server/missing.ts",
      ]
    );
  });

  it("is clean on the live workspace tree", async () => {
    const apps = await readAppFiles(root);
    expect(apps.size).toBeGreaterThan(0);
    const live = await readWorkspaceFiles(root);
    expect(live.size).toBeGreaterThan(apps.size);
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
    expect(out.join("")).toMatch(
      /import-boundaries: clean \(\d+ app files, \d+ package files, \d+ manifests\)/u
    );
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
