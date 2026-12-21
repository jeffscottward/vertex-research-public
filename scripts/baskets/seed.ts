// Seeds named custom baskets ("fake ETFs") for one user through the basket repository.
// Usage: DATABASE_URL=... VERTEX_BASKET_OWNER_EMAIL=... bun run vertex:baskets:seed -- <seed.json>|--preset <name> [--dry-run]
// seed.json: { baskets: [{ symbol, name, weighting: "equal", members: ["VSXY", ...] } | { symbol, name, weighting: "custom", members: [{ symbol: "ANT", weight: "0.09" }, ...] }] }.
// Existing baskets with the same symbol are kept unchanged, so a rerun is safe.
// It writes tracking rows only; nothing here creates orders or connects to a broker.
import { readFile } from "node:fs/promises";

import {
  type BasketMemberInput,
  type BasketSeed,
  createBasketRepository,
  createNodeDatabase,
  equalBasketWeights,
  findUserIdByEmail,
  normalizeBasketSymbol,
  seedUserBaskets,
  validateBasketMembers,
} from "@darkfactory/db/server";

import {
  buildGaetanoBasketSeed,
  GAETANO_RESEARCH_SNAPSHOT,
} from "./gaetano-research.ts";

const USAGE =
  "usage: bun run vertex:baskets:seed -- <seed.json>|--preset <name> [--dry-run] (env DATABASE_URL, VERTEX_BASKET_OWNER_EMAIL)";

type PresetEntry = Readonly<{
  asOf: string;
  cashPct: number;
  investedPct: number;
  build: () => BasketSeed;
}>;

const BASKET_PRESETS: ReadonlyMap<string, PresetEntry> = new Map([
  [
    GAETANO_RESEARCH_SNAPSHOT.presetId,
    {
      asOf: GAETANO_RESEARCH_SNAPSHOT.asOf,
      build: buildGaetanoBasketSeed,
      cashPct: GAETANO_RESEARCH_SNAPSHOT.cashPct,
      investedPct: GAETANO_RESEARCH_SNAPSHOT.investedPct,
    },
  ],
]);

const isCustomMemberRecord = (
  entry: unknown
): entry is Readonly<{ symbol: string; weight: string }> => {
  if (typeof entry !== "object" || entry === null) return false;
  const record = entry as Record<string, unknown>;
  return (
    typeof record["symbol"] === "string" && typeof record["weight"] === "string"
  );
};

const parseMembers = (
  symbol: string,
  weighting: unknown,
  members: unknown
): BasketMemberInput[] => {
  if (weighting === "equal") {
    if (
      !Array.isArray(members) ||
      members.some((member) => typeof member !== "string")
    ) {
      throw new Error(`basket ${symbol}: members must be a list of symbols`);
    }
    const weights = equalBasketWeights(Math.max(members.length, 1));
    return validateBasketMembers(
      (members as string[]).map((member, position) => ({
        symbol: member,
        // equalBasketWeights returns exactly one weight per member.
        weight: weights[position] as string,
      }))
    );
  }
  if (weighting === "custom") {
    if (
      !Array.isArray(members) ||
      members.some((member) => !isCustomMemberRecord(member))
    ) {
      throw new Error(
        `basket ${symbol}: custom members must be a list of { symbol, weight } objects`
      );
    }
    return validateBasketMembers(
      (members as readonly Readonly<{ symbol: string; weight: string }>[]).map(
        (member) => ({
          symbol: member.symbol,
          weight: member.weight,
        })
      )
    );
  }
  throw new Error(`basket ${symbol}: weighting must be "equal" or "custom"`);
};

/** Parses and validates the seed file; equal weights are computed here and custom weights are checked to sum to 1. */
export const parseBasketSeeds = (text: string): BasketSeed[] => {
  const raw = JSON.parse(text) as { baskets?: unknown };
  if (!Array.isArray(raw.baskets) || raw.baskets.length === 0) {
    throw new Error("seed file needs a non-empty baskets array");
  }
  const seen = new Set<string>();
  return raw.baskets.map((entry: unknown, index: number) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const symbol =
      typeof item["symbol"] === "string"
        ? normalizeBasketSymbol(item["symbol"])
        : null;
    if (symbol === null) {
      throw new Error(`basket ${index + 1}: invalid symbol`);
    }
    if (seen.has(symbol)) throw new Error(`duplicate basket symbol: ${symbol}`);
    seen.add(symbol);
    const name = typeof item["name"] === "string" ? item["name"].trim() : "";
    if (name === "") throw new Error(`basket ${symbol}: name is required`);
    return {
      members: parseMembers(symbol, item["weighting"], item["members"]),
      name,
      symbol,
    };
  });
};

type ParsedCli = Readonly<{
  dryRun: boolean;
  presetName: string | null;
  seedPath: string | null;
}>;

const PRESET_PREFIX = "--preset=";

const parsePresetValue = (
  value: string | undefined,
  existing: string | null
): string => {
  if (existing !== null) throw new Error(USAGE);
  const trimmed = value?.trim() ?? "";
  if (trimmed === "" || trimmed.startsWith("--")) {
    throw new Error(USAGE);
  }
  return trimmed;
};

const parseCliArgs = (argv: readonly string[]): ParsedCli => {
  let dryRun = false;
  let presetName: string | null = null;
  const paths: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--preset") {
      presetName = parsePresetValue(argv[index + 1], presetName);
      index += 1;
    } else if (arg.startsWith(PRESET_PREFIX)) {
      presetName = parsePresetValue(
        arg.slice(PRESET_PREFIX.length),
        presetName
      );
    } else {
      paths.push(arg);
    }
  }
  if (presetName !== null) {
    if (paths.length > 0) throw new Error(USAGE);
    return { dryRun, presetName, seedPath: null };
  }
  if (paths.length !== 1) throw new Error(USAGE);
  return { dryRun, presetName: null, seedPath: paths[0] as string };
};

const run = async (
  argv: readonly string[],
  env: NodeJS.ProcessEnv
): Promise<string> => {
  const { dryRun, presetName, seedPath } = parseCliArgs(argv);
  let seeds: BasketSeed[];
  let presetMeta: Readonly<{
    asOf: string;
    cashPct: number;
    investedPct: number;
    preset: string;
  }> | null = null;
  if (presetName === null) {
    seeds = parseBasketSeeds(await readFile(seedPath as string, "utf8"));
  } else {
    const preset = BASKET_PRESETS.get(presetName);
    if (preset === undefined) {
      throw new Error(
        `unknown basket preset: ${presetName} (available: ${[...BASKET_PRESETS.keys()].join(", ")})`
      );
    }
    seeds = [preset.build()];
    presetMeta = {
      asOf: preset.asOf,
      cashPct: preset.cashPct,
      investedPct: preset.investedPct,
      preset: presetName,
    };
  }
  if (dryRun) {
    return JSON.stringify({
      ...(presetMeta ?? {}),
      baskets: seeds.map((seed) => ({
        members: seed.members.length,
        symbol: seed.symbol,
      })),
      dryRun: true,
    });
  }
  const databaseUrl = env["DATABASE_URL"];
  if (databaseUrl === undefined || databaseUrl === "") {
    throw new Error("DATABASE_URL is required");
  }
  const email = env["VERTEX_BASKET_OWNER_EMAIL"];
  if (email === undefined || email.trim() === "") {
    throw new Error("VERTEX_BASKET_OWNER_EMAIL is required");
  }
  const resource = createNodeDatabase({ connectionString: databaseUrl });
  try {
    const userId = await findUserIdByEmail(resource.db, email);
    if (userId === null) throw new Error("no user has that email");
    const result = await seedUserBaskets(
      createBasketRepository(resource.db),
      userId,
      seeds
    );
    return JSON.stringify(result);
  } finally {
    await resource.close();
  }
};

export type CliIo = Readonly<{
  env: NodeJS.ProcessEnv;
  stdout: Pick<NodeJS.WriteStream, "write">;
  stderr: Pick<NodeJS.WriteStream, "write">;
}>;

/** Runs the seed and returns the process exit code (0 on success). */
export const runBasketSeed = async (
  argv: readonly string[],
  io: CliIo
): Promise<number> => {
  try {
    io.stdout.write(`${await run(argv, io.env)}\n`);
    return 0;
  } catch (error) {
    io.stderr.write(
      `basket seed failed: ${error instanceof Error ? error.message : String(error)}\n`
    );
    return 1;
  }
};
