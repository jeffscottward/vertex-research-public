// Pick-list importer (research only, no orders). Loads dated pick-list snapshots through a source
// adapter, stores each with pickLists.import, and optionally refreshes owned buckets via
// pickLists.syncBucket using an operator agent WRITE key.
// Usage: VERTEX_ORIGIN=https://vertex.example VERTEX_AGENT_API_KEY=... \
//   bun run vertex:pick-lists -- import --adapter json|wishlist --file <path> \
//     [--as-of YYYY-MM-DD] [--method manual|adapter] [--sync-bucket <slug>=<SYMBOL> ...] [--dry-run]
// json: { source, sourceLabel, lists: [{ slug, name, asOf?, members }] } or one pickLists.import
// body. wishlist: the owner's wish-list TOML ([[symbol]] tables; enabled symbols only; manual only).
// --as-of is the snapshot date for the wish list (default: today in New York) and the fallback for
// JSON lists without one. --dry-run prints the validated snapshots and sends nothing. The key is
// never printed. Exit codes: 0 success, 2 usage error, 1 any other failure.
import { parseArgs } from "node:util";

import {
  BASKET_SYMBOL_PATTERN,
  createPickListSourceRegistry,
  jsonFileSource,
  PICK_LIST_IMPORT_METHODS,
  PICK_LIST_SLUG_PATTERN,
  type PickListImportInput,
  type PickListImportMethod,
  wishlistTomlSource,
} from "@darkfactory/api";
import { z } from "zod";

export type PickListImportIo = Readonly<{
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  post: (url: string, init: RequestInit) => Promise<Response>;
  readText: (path: string) => Promise<string>;
  parseToml: (text: string) => unknown;
  /** Today's market date (YYYY-MM-DD). */
  today: () => string;
  stdout: Readonly<{ write: (text: string) => unknown }>;
  stderr: Readonly<{ write: (text: string) => unknown }>;
}>;

/** Bun's built-in TOML parser, reached without Bun type declarations. */
export const parseTomlWithBun = (
  text: string,
  runtime: unknown = Reflect.get(globalThis, "Bun")
): unknown => {
  const toml: unknown =
    typeof runtime === "object" && runtime !== null
      ? Reflect.get(runtime, "TOML")
      : undefined;
  const parse: unknown =
    typeof toml === "object" && toml !== null
      ? Reflect.get(toml, "parse")
      : undefined;
  if (typeof parse !== "function")
    throw new Error("Reading TOML needs the Bun runtime");
  return Reflect.apply(parse, toml, [text]) as unknown;
};

/** The New York calendar date (YYYY-MM-DD) of `now`. */
export const newYorkDate = (now: Date): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(
    now
  );

class UsageError extends Error {}

const USAGE =
  "usage: vertex:pick-lists -- import --adapter json|wishlist --file <path> [--as-of YYYY-MM-DD] [--method manual|adapter] [--sync-bucket <slug>=<SYMBOL> ...] [--dry-run]";

const EnvelopeSchema = z.object({ json: z.unknown().optional() });
const ImportedSchema = z.object({
  id: z.string().min(1),
  latest: z.object({ asOf: z.string(), members: z.array(z.unknown()) }),
  slug: z.string(),
  snapshotCount: z.number(),
  source: z.string(),
});
const SyncBucketSchema = z.object({
  memberCount: z.number().int().positive(),
  omitted: z.array(z.string()),
});

type BucketSyncTarget = Readonly<{
  slug: string;
  bucketSymbol: string;
}>;

type ImportArgs = Readonly<{
  adapter: string;
  file: string;
  asOf: string | undefined;
  method: PickListImportMethod;
  syncBuckets: readonly BucketSyncTarget[];
  dryRun: boolean;
}>;

const parseMethod = (value: string | undefined): PickListImportMethod => {
  if (value === undefined) return "manual";
  if ((PICK_LIST_IMPORT_METHODS as readonly string[]).includes(value))
    return value as PickListImportMethod;
  throw new UsageError(
    `--method must be one of: ${PICK_LIST_IMPORT_METHODS.join(", ")}`
  );
};

const parseSyncBuckets = (
  entries: readonly string[] | undefined
): BucketSyncTarget[] => {
  const targets: BucketSyncTarget[] = [];
  const seenSlugs = new Set<string>();
  const seenSymbols = new Set<string>();
  for (const raw of entries ?? []) {
    const parts = raw.split("=");
    if (parts.length !== 2)
      throw new UsageError(
        `--sync-bucket must have the form <slug>=<SYMBOL>: ${raw}`
      );
    const slug = (parts[0] as string).trim();
    const bucketSymbol = (parts[1] as string).trim().toUpperCase();
    if (!PICK_LIST_SLUG_PATTERN.test(slug))
      throw new UsageError(`--sync-bucket has an invalid list slug: ${slug}`);
    if (!BASKET_SYMBOL_PATTERN.test(bucketSymbol))
      throw new UsageError(
        `--sync-bucket has an invalid bucket symbol: ${bucketSymbol}`
      );
    if (seenSlugs.has(slug))
      throw new UsageError(`duplicate --sync-bucket slug: ${slug}`);
    if (seenSymbols.has(bucketSymbol))
      throw new UsageError(`duplicate --sync-bucket symbol: ${bucketSymbol}`);
    seenSlugs.add(slug);
    seenSymbols.add(bucketSymbol);
    targets.push({ bucketSymbol, slug });
  }
  return targets;
};

const parseImportArgs = (argv: readonly string[]): ImportArgs => {
  const parse = () => {
    try {
      return parseArgs({
        allowPositionals: true,
        // A literal "--" from the package script runner is not an argument.
        args: argv[0] === "--" ? argv.slice(1) : [...argv],
        options: {
          adapter: { type: "string" },
          "as-of": { type: "string" },
          "dry-run": { type: "boolean" },
          file: { type: "string" },
          method: { type: "string" },
          "sync-bucket": { multiple: true, type: "string" },
        },
        strict: true,
      });
    } catch (error) {
      throw new UsageError((error as Error).message);
    }
  };
  const { positionals, values } = parse();
  if (positionals.length !== 1 || positionals[0] !== "import")
    throw new UsageError("the only command is import");
  if (values.adapter === undefined)
    throw new UsageError("--adapter is required");
  if (values.file === undefined) throw new UsageError("--file is required");
  const method = parseMethod(values.method);
  if (values.adapter === "wishlist" && method !== "manual")
    throw new UsageError("--adapter wishlist only supports --method manual");
  return {
    adapter: values.adapter,
    asOf: values["as-of"],
    dryRun: values["dry-run"] === true,
    file: values.file,
    method,
    syncBuckets: parseSyncBuckets(values["sync-bucket"]),
  };
};

const required = (
  env: PickListImportIo["env"],
  name: "VERTEX_ORIGIN" | "VERTEX_AGENT_API_KEY"
): string => {
  const value = env[name]?.trim();
  if (value === undefined || value === "")
    throw new Error(`${name} is required`);
  return value;
};

const loadSnapshots = async (
  io: PickListImportIo,
  args: ImportArgs
): Promise<PickListImportInput[]> => {
  const registry = createPickListSourceRegistry([
    jsonFileSource({
      id: "json",
      label: "JSON file",
      method: args.method,
      read: () => io.readText(args.file),
      ...(args.asOf === undefined ? {} : { asOf: args.asOf }),
    }),
    wishlistTomlSource({
      asOf: args.asOf ?? io.today(),
      read: async () => io.parseToml(await io.readText(args.file)),
    }),
  ]);
  const source = registry.get(args.adapter);
  if (source === null)
    throw new UsageError(
      `--adapter must be one of: ${registry.ids().join(", ")}`
    );
  const snapshots = await source.load();
  if (snapshots.length === 0) throw new Error("the file holds no pick lists");
  if (args.syncBuckets.length > 0) {
    const slugs = new Set<string>();
    for (const snapshot of snapshots) {
      if (slugs.has(snapshot.list.slug))
        throw new Error(
          `duplicate list slug ${snapshot.list.slug} cannot be used with --sync-bucket`
        );
      slugs.add(snapshot.list.slug);
    }
    for (const target of args.syncBuckets) {
      if (!slugs.has(target.slug))
        throw new Error(
          `--sync-bucket slug ${target.slug} was not found in the loaded pick lists`
        );
    }
  }
  return snapshots;
};

type StoredList = Readonly<{
  id: string;
  source: string;
  slug: string;
  line: string;
}>;

const importOne = async (
  io: PickListImportIo,
  origin: string,
  apiKey: string,
  snapshot: PickListImportInput
): Promise<StoredList> => {
  const response = await io.post(`${origin}/api/orpc/pickLists/import`, {
    body: JSON.stringify({ json: snapshot }),
    headers: {
      "content-type": "application/json",
      origin,
      "x-api-key": apiKey,
    },
    method: "POST",
    redirect: "error",
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(
      `pickLists.import returned HTTP ${response.status} for ${snapshot.source}/${snapshot.list.slug}: ${text.slice(0, 300)}`
    );
  const stored = ImportedSchema.parse(
    EnvelopeSchema.parse(JSON.parse(text)).json
  );
  return {
    id: stored.id,
    line: `imported ${stored.source}/${stored.slug} as of ${stored.latest.asOf}: ${stored.latest.members.length} members (${stored.snapshotCount} snapshots)`,
    slug: stored.slug,
    source: stored.source,
  };
};

const syncOneBucket = async (
  io: PickListImportIo,
  origin: string,
  apiKey: string,
  list: StoredList,
  bucketSymbol: string
): Promise<string> => {
  const response = await io.post(`${origin}/api/orpc/pickLists/syncBucket`, {
    body: JSON.stringify({ json: { bucketSymbol, id: list.id } }),
    headers: {
      "content-type": "application/json",
      origin,
      "x-api-key": apiKey,
    },
    method: "POST",
    redirect: "error",
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(
      `pickLists.syncBucket returned HTTP ${response.status} for ${list.source}/${list.slug} (${bucketSymbol}): ${text.slice(0, 300)}`
    );
  const synced = SyncBucketSchema.parse(
    EnvelopeSchema.parse(JSON.parse(text)).json
  );
  return `synced bucket ${bucketSymbol} from ${list.source}/${list.slug}: ${synced.memberCount} members (${synced.omitted.length} omitted)`;
};

/** Runs one import and optional bucket syncs, returning the process exit code. */
export const runPickListImport = async (
  io: PickListImportIo
): Promise<number> => {
  try {
    const args = parseImportArgs(io.argv);
    const snapshots = await loadSnapshots(io, args);
    if (args.dryRun) {
      io.stdout.write(`${JSON.stringify(snapshots, null, 2)}\n`);
      return 0;
    }
    const origin = new URL(required(io.env, "VERTEX_ORIGIN")).origin;
    const apiKey = required(io.env, "VERTEX_AGENT_API_KEY");
    const importedBySlug = new Map<string, StoredList>();
    for (const snapshot of snapshots) {
      const stored = await importOne(io, origin, apiKey, snapshot);
      importedBySlug.set(stored.slug, stored);
      io.stdout.write(`${stored.line}\n`);
    }
    for (const target of args.syncBuckets) {
      const stored = importedBySlug.get(target.slug) as StoredList;
      io.stdout.write(
        `${await syncOneBucket(io, origin, apiKey, stored, target.bucketSymbol)}\n`
      );
    }
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr.write(`${error.message}\n${USAGE}\n`);
      return 2;
    }
    io.stderr.write(
      `pick list import failed: ${error instanceof Error ? error.message : String(error)}\n`
    );
    return 1;
  }
};
