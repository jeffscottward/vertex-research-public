import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { PAID_SOURCE_PLACEHOLDER } from "../../packages/api/src/contracts/master-rules.ts";
import {
  loadMasterRulesFromKbDir,
  loadMasterRulesFromResearchDir,
  MASTER_RULES_IMPORT_USAGE,
  type MasterRulesImportPayload,
  openMasterRulesStore,
  parseMasterRulesImportArgs,
  runMasterRulesImport,
  validateMasterRulesPayload,
} from "./import-master-rules.ts";

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "master-rules-import-test-"));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { force: true, recursive: true });
  }
});

const createBuffers = () => {
  let out = "";
  let err = "";
  return {
    io: (env: NodeJS.ProcessEnv = {}) => ({
      env,
      stderr: {
        write: (chunk: string | Uint8Array) => {
          err += String(chunk);
          return true;
        },
      },
      stdout: {
        write: (chunk: string | Uint8Array) => {
          out += String(chunk);
          return true;
        },
      },
    }),
    stderr: () => err,
    stdout: () => out,
  };
};

const VALID_PAYLOAD: MasterRulesImportPayload = {
  clusters: 1,
  debates: 0,
  kbTiers: { "jay-medrow": "top", "kobeissi-letter": null },
  rows: [
    {
      cls: "A",
      consensus: 3,
      id: "C001",
      kbs: ["jay-medrow", "kobeissi-letter"],
      kind: "regime",
      reason: "Fits our style.",
      rule: "Watch the 2s10s yield curve.",
      sources: [
        {
          kb: "jay-medrow",
          recordId: "jay-medrow:regime:1",
          statement: "2s10s leads small caps.",
          url: "https://www.instagram.com/p/AbCdEfGhIjK/",
        },
        {
          kb: "kobeissi-letter",
          recordId: "kobeissi-letter:regime:2",
          statement: PAID_SOURCE_PLACEHOLDER,
          url: null,
        },
      ],
      title: "2s10s yield curve",
    },
  ],
};

describe("parseMasterRulesImportArgs", () => {
  it("parses flags and rejects invalid combinations or missing values", () => {
    expect(parseMasterRulesImportArgs([])).toEqual({
      dir: null,
      dryRun: false,
      fromResearch: false,
      help: false,
      prune: true,
    });
    expect(
      parseMasterRulesImportArgs([
        "--dir",
        "/tmp/kb",
        "--no-prune",
        "--dry-run",
      ])
    ).toEqual({
      dir: "/tmp/kb",
      dryRun: true,
      fromResearch: false,
      help: false,
      prune: false,
    });
    expect(parseMasterRulesImportArgs(["--from-research", "-h"])).toEqual({
      dir: null,
      dryRun: false,
      fromResearch: true,
      help: true,
      prune: true,
    });
    expect(parseMasterRulesImportArgs(["--help"]).help).toBe(true);
    expect(() => parseMasterRulesImportArgs(["--dir"])).toThrow(
      /--dir requires/u
    );
    expect(() => parseMasterRulesImportArgs(["--dir", "--dry-run"])).toThrow(
      /--dir requires/u
    );
    expect(() => parseMasterRulesImportArgs(["--unknown"])).toThrow(
      /unknown option/u
    );
    expect(() =>
      parseMasterRulesImportArgs(["--dir", "/tmp/kb", "--from-research"])
    ).toThrow(/not both/u);
  });
});

describe("loaders and validation", () => {
  it("loads from a synthetic KB _master-rules directory and rejects missing dirs", async () => {
    const dir = makeTempDir();
    writeFileSync(
      join(dir, "clusters.json"),
      JSON.stringify([
        {
          canonical_rule: "Cut losers early.",
          cluster_id: "C001",
          consensus_count: 1,
          kbs: ["jay-medrow"],
          kind: "risk",
          member_ids: ["jay-medrow:risk:1"],
          methodologies: ["macro"],
          timeframes: ["swing"],
          title: "Cut losers",
        },
      ])
    );
    writeFileSync(join(dir, "conflicts.json"), "[]");
    writeFileSync(
      join(dir, "rules.jsonl"),
      `${JSON.stringify({
        confidence: "high",
        id: "jay-medrow:risk:1",
        kb: "jay-medrow",
        source_file: "trading/jay-medrow/posts/AbCdEfGhIjK.md",
        statement: "Cut losers early.",
      })}\n`
    );
    writeFileSync(
      join(dir, "inventory.json"),
      JSON.stringify([{ kb: "jay-medrow", source_tier: "top" }])
    );

    const payload = await loadMasterRulesFromKbDir(dir);
    expect(payload.clusters).toBe(1);
    expect(payload.kbTiers["jay-medrow"]).toBe("top");
    expect(payload.rows.find((row) => row.id === "C001")?.sources).toHaveLength(
      1
    );
    await expect(
      loadMasterRulesFromKbDir(join(dir, "missing"))
    ).rejects.toThrow(/does not exist/u);
  });

  it("loads from committed research/master-rules and rejects missing research dirs", () => {
    const payload = loadMasterRulesFromResearchDir();
    expect(payload.rows.length).toBeGreaterThan(100);
    expect(payload.kbTiers["jay-medrow"]).toBe("top");
    const empty = makeTempDir();
    expect(() => loadMasterRulesFromResearchDir(empty)).toThrow(
      /research master-rules files missing/u
    );
  });

  it("rejects schema errors and leaked paid-source statements", () => {
    expect(validateMasterRulesPayload(VALID_PAYLOAD).rows).toHaveLength(1);
    expect(() => validateMasterRulesPayload({ bad: true })).toThrow(
      /invalid master-rules dataset/u
    );
    expect(() => validateMasterRulesPayload("nope")).toThrow(/at root:/u);
    expect(() =>
      validateMasterRulesPayload({
        ...VALID_PAYLOAD,
        rows: [
          {
            ...VALID_PAYLOAD.rows[0],
            sources: [
              {
                kb: "kobeissi-letter",
                recordId: "kobeissi-letter:regime:9",
                statement: "Leaked newsletter line.",
                url: null,
              },
            ],
          },
        ],
      })
    ).toThrow(/paid-source statement leaked/u);
  });
});

describe("runMasterRulesImport and openMasterRulesStore", () => {
  it("prints help and rejects bad args or missing DATABASE_URL", async () => {
    const helpBuf = createBuffers();
    expect(
      await runMasterRulesImport(["--help"], helpBuf.io(), { home: "/tmp" })
    ).toBe(0);
    expect(helpBuf.stdout()).toContain(MASTER_RULES_IMPORT_USAGE);

    const badArgBuf = createBuffers();
    expect(
      await runMasterRulesImport(["--nope"], badArgBuf.io(), { home: "/tmp" })
    ).toBe(2);
    expect(badArgBuf.stderr()).toContain("unknown option");

    const noUrlBuf = createBuffers();
    expect(
      await runMasterRulesImport([], noUrlBuf.io(), {
        home: "/tmp",
        loadFromKbDir: () => VALID_PAYLOAD,
      })
    ).toBe(2);
    expect(noUrlBuf.stderr()).toContain("DATABASE_URL is required");
  });

  it("supports --dry-run, --from-research, loader failures, DB writes and DB errors", async () => {
    const dryBuf = createBuffers();
    expect(
      await runMasterRulesImport(
        ["--from-research", "--dry-run"],
        dryBuf.io(),
        { home: "/tmp" }
      )
    ).toBe(0);
    expect(JSON.parse(dryBuf.stdout())).toMatchObject({
      dryRun: true,
      prune: true,
    });

    const explicitResearchBuf = createBuffers();
    expect(
      await runMasterRulesImport(
        ["--from-research", "--dry-run"],
        explicitResearchBuf.io(),
        {
          home: "/tmp",
          researchDir: join(process.cwd(), "research/master-rules"),
        }
      )
    ).toBe(0);
    expect(JSON.parse(explicitResearchBuf.stdout())).toMatchObject({
      dryRun: true,
      prune: true,
    });

    const loadFailBuf = createBuffers();
    expect(
      await runMasterRulesImport(
        [],
        loadFailBuf.io({ MASTER_RULES_DIR: "/x" }),
        {
          home: "/tmp",
          loadFromKbDir: () => {
            throw new Error("missing dir");
          },
        }
      )
    ).toBe(2);
    expect(loadFailBuf.stderr()).toContain("missing dir");

    const close = vi.fn(async () => undefined);
    const importPack = vi.fn(async () => ({
      kbsDeleted: 0,
      kbsUpserted: 2,
      rulesDeleted: 0,
      rulesUpserted: 1,
    }));
    const okBuf = createBuffers();
    expect(
      await runMasterRulesImport(
        ["--dir", "/custom", "--no-prune"],
        okBuf.io({ DATABASE_URL: "postgresql://localhost:5432/test" }),
        {
          home: "/tmp",
          loadFromKbDir: () => VALID_PAYLOAD,
          openStore: () => ({ close, importPack }),
        }
      )
    ).toBe(0);
    expect(importPack).toHaveBeenCalledWith({
      kbTiers: VALID_PAYLOAD.kbTiers,
      prune: false,
      rows: VALID_PAYLOAD.rows,
    });
    expect(close).toHaveBeenCalledTimes(1);
    expect(JSON.parse(okBuf.stdout())).toMatchObject({
      rulesUpserted: 1,
      source: "/custom",
    });

    const dbErrClose = vi.fn(async () => undefined);
    const errBuf = createBuffers();
    expect(
      await runMasterRulesImport(
        [],
        errBuf.io({ DATABASE_URL: "postgresql://localhost:5432/test" }),
        {
          home: "/tmp",
          loadFromKbDir: () => VALID_PAYLOAD,
          openStore: () => ({
            close: dbErrClose,
            importPack: async () => {
              throw "connection refused";
            },
          }),
        }
      )
    ).toBe(1);
    expect(dbErrClose).toHaveBeenCalledTimes(1);
    expect(errBuf.stderr()).toContain("connection refused");

    // Default loadFromKbDir fails cleanly when the default dir does not exist.
    const defaultMissingBuf = createBuffers();
    expect(
      await runMasterRulesImport(
        ["--dir", "/tmp/nonexistent-master-rules-dir-xyz"],
        defaultMissingBuf.io(),
        { home: "/tmp" }
      )
    ).toBe(2);
    expect(defaultMissingBuf.stderr()).toContain("does not exist");
  });

  it("constructs a real store handle via openMasterRulesStore and closes cleanly", async () => {
    const store = openMasterRulesStore("postgresql://localhost:5432/dummy");
    expect(typeof store.importPack).toBe("function");
    await store.close();
  });
});
