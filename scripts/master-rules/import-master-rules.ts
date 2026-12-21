// Stores the trader master rules and KB tiers in Postgres (master_rule_kbs, master_rules with
// weighted tsvector GIN search), read by masterRules.search.
// Usage: DATABASE_URL=postgres://... bun run vertex:master-rules:import [-- options]
//   --dir <path>      path to _master-rules checkout (default: $MASTER_RULES_DIR or
//                     ~/Github/knowledge-bases/trading/_master-rules)
//   --from-research   load committed research/master-rules/{classification,rule-pack}.json instead
//                     of reading the local knowledge-bases checkout (A/B rules keep cited sources)
//   --no-prune        keep stored rows absent from the import (default: prune stale rows)
//   --dry-run         validate and print counts without writing to Postgres
// Exit codes: 0 stored (or valid on --dry-run), 1 database failure, 2 usage or invalid input.
// Advisory research input only: nothing here places, sizes or approves an order.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  MasterRulesIndexSchema,
  PAID_SOURCE_PLACEHOLDER,
} from "../../packages/api/src/contracts/master-rules.ts";
import {
  createMasterRulesRepository,
  createNodeDatabase,
  type MasterRuleImportRow,
  type MasterRulesImportInput,
  type MasterRulesImportResult,
  type MasterRulesRepository,
} from "@darkfactory/db/server";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PACK_BUILDER_URL = new URL(
  "../../research/master-rules/build-master-rule-pack.mjs",
  import.meta.url
).href;

// Paid or subscriber-only KBs whose non-public statements must stay withheld (mirrors build-master-rule-pack.mjs).
const PAID_SOURCE_KBS: Readonly<Record<string, true>> = {
  "argus-media": true,
  "kobeissi-letter": true,
  "sp-global-platts": true,
};

type PackBuilderModule = Readonly<{
  buildMasterRulesDataset: (srcDir: string) => Readonly<{
    meta: Readonly<{
      clusters: number;
      debates: number;
      kbTiers: Readonly<Record<string, string | null>>;
    }>;
    rows: readonly MasterRuleImportRow[];
  }>;
}>;

export const MASTER_RULES_IMPORT_USAGE = [
  "Usage: DATABASE_URL=postgres://... bun run vertex:master-rules:import [-- --dir <path>] [--from-research] [--no-prune] [--dry-run]",
  "Default source: $MASTER_RULES_DIR or ~/Github/knowledge-bases/trading/_master-rules.",
  "Use --from-research when the knowledge-bases checkout is not present on this host.",
].join("\n");

export type MasterRulesImportIo = Readonly<{
  env: NodeJS.ProcessEnv;
  stdout: Pick<NodeJS.WriteStream, "write">;
  stderr: Pick<NodeJS.WriteStream, "write">;
}>;

export type MasterRulesStore = Readonly<{
  close: () => Promise<void>;
  importPack: MasterRulesRepository["importPack"];
}>;

export type OpenMasterRulesStore = (databaseUrl: string) => MasterRulesStore;

export const openMasterRulesStore: OpenMasterRulesStore = (databaseUrl) => {
  const resource = createNodeDatabase({ connectionString: databaseUrl });
  return {
    close: () => resource.close(),
    importPack: createMasterRulesRepository(resource.db).importPack,
  };
};

export type MasterRulesImportDependencies = Readonly<{
  home: string;
  researchDir?: string;
  openStore?: OpenMasterRulesStore;
  loadFromKbDir?: (
    dir: string
  ) => MasterRulesImportPayload | Promise<MasterRulesImportPayload>;
}>;

export type MasterRulesImportPayload = Readonly<{
  clusters: number;
  debates: number;
  kbTiers: Readonly<Record<string, string | null>>;
  rows: readonly MasterRuleImportRow[];
}>;

class UsageError extends Error {}

type ParsedArgs = Readonly<{
  dir: string | null;
  dryRun: boolean;
  fromResearch: boolean;
  help: boolean;
  prune: boolean;
}>;

export const parseMasterRulesImportArgs = (
  args: readonly string[]
): ParsedArgs => {
  let dir: string | null = null;
  let dryRun = false;
  let fromResearch = false;
  let help = false;
  let prune = true;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--from-research") {
      fromResearch = true;
    } else if (arg === "--no-prune") {
      prune = false;
    } else if (arg === "--dir") {
      const next = args[index + 1];
      if (next === undefined || next.startsWith("-"))
        throw new UsageError("--dir requires a directory path");
      dir = next;
      index += 1;
    } else {
      throw new UsageError(`unknown option: ${String(arg)}`);
    }
  }

  if (dir !== null && fromResearch)
    throw new UsageError("use either --dir or --from-research, not both");

  return { dir, dryRun, fromResearch, help, prune };
};

export const loadMasterRulesFromKbDir = async (
  dir: string
): Promise<MasterRulesImportPayload> => {
  if (!existsSync(dir))
    throw new UsageError(
      `master-rules directory does not exist: ${dir} (pass --dir <path> or --from-research)`
    );
  // Untyped Node ESM script outside TS workspaces; payload is Zod-validated immediately after.
  const builder = (await import(PACK_BUILDER_URL)) as PackBuilderModule;
  const { meta, rows } = builder.buildMasterRulesDataset(dir);
  return {
    clusters: meta.clusters,
    debates: meta.debates,
    kbTiers: meta.kbTiers,
    rows: rows.map((row) => ({
      cls: row.cls,
      consensus: row.consensus,
      id: row.id,
      kbs: row.kbs,
      kind: row.kind,
      reason: row.reason,
      rule: row.rule,
      sources: row.sources,
      title: row.title,
    })),
  };
};

export const loadMasterRulesFromResearchDir = (
  researchDir: string = resolve(REPO_ROOT, "research/master-rules")
): MasterRulesImportPayload => {
  const classificationPath = resolve(researchDir, "classification.json");
  const packPath = resolve(researchDir, "rule-pack.json");
  if (!(existsSync(classificationPath) && existsSync(packPath)))
    throw new UsageError(
      `research master-rules files missing under ${researchDir}`
    );
  const classification = JSON.parse(
    readFileSync(classificationPath, "utf8")
  ) as {
    clusters: number;
    debates: number;
    kbTiers: Record<string, string | null>;
    rows: Omit<MasterRuleImportRow, "sources">[];
  };
  const pack = JSON.parse(readFileSync(packPath, "utf8")) as {
    rules: { id: string; sources: MasterRuleImportRow["sources"] }[];
  };
  const sourcesById = new Map(
    pack.rules.map((rule) => [rule.id, rule.sources])
  );
  return {
    clusters: classification.clusters,
    debates: classification.debates,
    kbTiers: classification.kbTiers,
    rows: classification.rows.map((row) => ({
      cls: row.cls,
      consensus: row.consensus,
      id: row.id,
      kbs: row.kbs,
      kind: row.kind,
      reason: row.reason,
      rule: row.rule,
      sources: sourcesById.get(row.id) ?? [],
      title: row.title,
    })),
  };
};

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const validateMasterRulesPayload = (
  payload: unknown
): MasterRulesImportInput => {
  const parsed = MasterRulesIndexSchema.safeParse(payload);
  if (!parsed.success) {
    const first = parsed.error
      .issues[0] as (typeof parsed.error.issues)[number];
    throw new UsageError(
      `invalid master-rules dataset at ${first.path.join(".") || "root"}: ${first.message}`
    );
  }
  for (const row of parsed.data.rows) {
    for (const source of row.sources) {
      if (
        Object.hasOwn(PAID_SOURCE_KBS, source.kb) &&
        source.url === null &&
        source.statement !== PAID_SOURCE_PLACEHOLDER
      ) {
        throw new UsageError(
          `paid-source statement leaked for ${row.id} (${source.recordId})`
        );
      }
    }
  }
  return {
    kbTiers: parsed.data.kbTiers,
    rows: parsed.data.rows,
  };
};

export const runMasterRulesImport = async (
  args: readonly string[],
  io: MasterRulesImportIo,
  {
    home,
    loadFromKbDir = loadMasterRulesFromKbDir,
    openStore = openMasterRulesStore,
    researchDir = resolve(REPO_ROOT, "research/master-rules"),
  }: MasterRulesImportDependencies
): Promise<number> => {
  let parsedArgs: ParsedArgs;
  try {
    parsedArgs = parseMasterRulesImportArgs(args);
  } catch (error) {
    io.stderr.write(`${errorMessage(error)}\n${MASTER_RULES_IMPORT_USAGE}\n`);
    return 2;
  }

  if (parsedArgs.help) {
    io.stdout.write(`${MASTER_RULES_IMPORT_USAGE}\n`);
    return 0;
  }

  let validated: MasterRulesImportInput;
  let sourceLabel: string;
  try {
    if (parsedArgs.fromResearch) {
      sourceLabel = researchDir;
      validated = validateMasterRulesPayload(
        loadMasterRulesFromResearchDir(sourceLabel)
      );
    } else {
      const targetDir =
        parsedArgs.dir ??
        io.env["MASTER_RULES_DIR"] ??
        resolve(home, "Github/knowledge-bases/trading/_master-rules");
      sourceLabel = targetDir;
      validated = validateMasterRulesPayload(await loadFromKbDir(targetDir));
    }
  } catch (error) {
    io.stderr.write(`${errorMessage(error)}\n`);
    return 2;
  }

  const totalSources = validated.rows.reduce(
    (sum, row) => sum + row.sources.length,
    0
  );
  if (parsedArgs.dryRun) {
    io.stdout.write(
      `${JSON.stringify({
        dryRun: true,
        kbs: Object.keys(validated.kbTiers).length,
        prune: parsedArgs.prune,
        rules: validated.rows.length,
        source: sourceLabel,
        sources: totalSources,
      })}\n`
    );
    return 0;
  }

  const databaseUrl = io.env["DATABASE_URL"];
  if (!databaseUrl) {
    io.stderr.write("DATABASE_URL is required (or pass --dry-run)\n");
    return 2;
  }

  const store = openStore(databaseUrl);
  try {
    const result: MasterRulesImportResult = await store.importPack({
      ...validated,
      prune: parsedArgs.prune,
    });
    io.stdout.write(
      `${JSON.stringify({
        ...result,
        source: sourceLabel,
        sources: totalSources,
      })}\n`
    );
    return 0;
  } catch (error) {
    io.stderr.write(`master-rules import failed: ${errorMessage(error)}\n`);
    return 1;
  } finally {
    await store.close();
  }
};
