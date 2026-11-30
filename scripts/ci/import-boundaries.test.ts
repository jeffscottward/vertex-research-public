import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  findBoundaryViolations,
  formatViolation,
  isCheckedFile,
  parseModule,
  readAppFiles,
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

  it("is clean on the live app tree", async () => {
    const live = await readAppFiles(root);
    expect(live.size).toBeGreaterThan(0);
    expect(findBoundaryViolations(live)).toHaveLength(0);
  });
});
