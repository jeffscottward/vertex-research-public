import { existsSync, readFileSync } from "node:fs";
import { StrategyCreateInputSchema } from "@darkfactory/api";
import type * as DbServer from "@darkfactory/db/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  normalizeStrategyDescription,
  normalizeStrategyName,
  normalizeStrategyParams,
  normalizeStrategySection,
  normalizeStrategySlug,
  normalizeStrategySourceRef,
  normalizeStrategyTags,
  slugifyStrategyName,
} from "../../packages/db/src/server/strategy-library.ts";
import {
  QUANT_16_MARKET_NOTE_ID,
  QUANT_16_MARKET_NOTE_THEME,
  QUANT_16_MODELS,
  QUANT_16_SECTION,
  QUANT_16_SOURCE_REF,
  QUANT_16_SOURCE_URL,
  runQuant16ModelsSeed,
  type SeedRepository,
  seedQuant16Models,
  toStrategyCreateInput,
} from "./quant-16-models.ts";

const fakes = vi.hoisted(() => {
  const close = vi.fn(async () => undefined);
  const list = vi.fn(async () => [] as { slug: string }[]);
  const create = vi.fn(async (input: { slug?: string }) => ({
    id: `id-${input.slug ?? "x"}`,
    slug: input.slug ?? "x",
  }));
  return {
    close,
    create,
    createNodeDatabase: vi.fn(() => ({ close, db: { fake: true } })),
    createStrategyLibraryRepository: vi.fn(() => ({ create, list })),
    list,
  };
});

vi.mock("@darkfactory/db/server", async (importOriginal) => {
  const actual = await importOriginal<typeof DbServer>();
  return {
    ...actual,
    createNodeDatabase: fakes.createNodeDatabase,
    createStrategyLibraryRepository: fakes.createStrategyLibraryRepository,
  };
});

import { DatabaseConflictError } from "@darkfactory/db/server";

const migrationSql = readFileSync(
  new URL(
    "../../packages/db/migrations/0109_strategy_catalog_quant_16_models.sql",
    import.meta.url
  ),
  "utf8"
);

const ROW =
  /\('(strategy-seed-[a-z0-9-]+)', '([a-z0-9-]+)', '((?:[^']|'')+)', '((?:[^']|'')+)', '(python)', '(idea)', '([^']+)', '(\[[^\]]*\])'::jsonb, '([^']+)', '(\[(?:[^']|'')*\])'::jsonb\)/g;

let stdout: string[] = [];
let stderr: string[] = [];

const makeIo = (env: NodeJS.ProcessEnv = {}) => ({
  env,
  stderr: {
    write: (chunk: string) => {
      stderr.push(chunk);
      return true;
    },
  },
  stdout: {
    write: (chunk: string) => {
      stdout.push(chunk);
      return true;
    },
  },
});

describe("QUANT_16_MODELS catalog", () => {
  beforeEach(() => {
    stdout = [];
    stderr = [];
    vi.clearAllMocks();
    fakes.list.mockResolvedValue([]);
    fakes.create.mockImplementation(async (input: { slug?: string }) => ({
      id: `id-${input.slug ?? "x"}`,
      slug: input.slug ?? "x",
    }));
  });

  it("defines 16 valid, research-only instagram-carousel ideas with verified Academy links and real knobs", () => {
    expect(QUANT_16_MODELS).toHaveLength(16);
    const slugs = new Set<string>();
    let withParams = 0;
    let withAcademy = 0;

    for (const entry of QUANT_16_MODELS) {
      const input = toStrategyCreateInput(entry);
      const { slug: _slug, ...apiPayload } = input;
      expect(StrategyCreateInputSchema.safeParse(apiPayload).success).toBe(
        true
      );
      expect(normalizeStrategySlug(entry.slug)).toBe(entry.slug);
      expect(slugifyStrategyName(entry.name)).toBe(entry.slug);
      expect(slugs.has(entry.slug)).toBe(false);
      slugs.add(entry.slug);

      expect(normalizeStrategyName(input.name)).toBe(entry.name);
      expect(input.kind).toBe("python");
      expect(input.status).toBe("idea");
      expect(input.section).toBe(QUANT_16_SECTION);
      expect(normalizeStrategySection(input.section)).toBe(QUANT_16_SECTION);
      expect(normalizeStrategySourceRef(input.sourceRef)).toBe(
        QUANT_16_SOURCE_REF
      );
      expect(
        existsSync(new URL(`../../${QUANT_16_SOURCE_REF}`, import.meta.url))
      ).toBe(true);
      expect(input.externalValidation).toBeNull();

      const tags = normalizeStrategyTags(input.tags);
      expect(tags).toEqual(entry.tags);
      expect(tags).toContain("instagram-carousel");
      expect(tags).toContain("research-only");
      expect(tags).toContain("quant-model");
      for (const forbidden of [
        "validated",
        "backtest-study",
        "quantconnect-idea",
        "failed",
      ]) {
        expect(tags).not.toContain(forbidden);
      }

      const description = normalizeStrategyDescription(input.description);
      expect(description).toBe(input.description);
      expect(description).toContain(`Where it breaks: ${entry.whereItBreaks}`);
      expect(description).toContain(`How to validate: ${entry.howToValidate}`);
      expect(description).toContain(QUANT_16_SOURCE_URL);
      expect(description).toContain(QUANT_16_MARKET_NOTE_ID);
      expect(description).toContain(QUANT_16_MARKET_NOTE_THEME);
      expect(description).toContain("Research only.");

      const normalizedParams = normalizeStrategyParams(input.params);
      expect(normalizedParams).toEqual(entry.params);
      for (const param of normalizedParams) {
        if (
          (param.type === "integer" || param.type === "decimal") &&
          param.step !== undefined &&
          param.min !== undefined
        ) {
          const defSteps = (Number(param.default) - param.min) / param.step;
          expect(
            Math.abs(defSteps - Math.round(defSteps)),
            `${entry.slug}.${param.name} default step alignment`
          ).toBeLessThan(1e-9);
          if (param.max !== undefined) {
            const maxSteps = (param.max - param.min) / param.step;
            expect(
              Math.abs(maxSteps - Math.round(maxSteps)),
              `${entry.slug}.${param.name} max step alignment`
            ).toBeLessThan(1e-9);
          }
        }
      }
      if (normalizedParams.length > 0) withParams += 1;

      if (entry.academyLessons.length > 0) {
        withAcademy += 1;
        for (const lesson of entry.academyLessons) {
          expect(
            existsSync(
              new URL(
                `../../scripts/academy/lessons/quantfinancetogo/specs/${lesson}.ts`,
                import.meta.url
              )
            ),
            `Academy lesson ${lesson} must exist`
          ).toBe(true);
          expect(description).toContain(`/academy/${lesson}`);
        }
      } else {
        expect(description).not.toContain("Academy:");
      }
    }

    // Black-Scholes is a closed-form contract pricing formula (0 tuning knobs); 15 models have knobs.
    expect(withParams).toBe(15);
    // 9 of 16 models match existing published Vertex Academy lessons; 7 link none.
    expect(withAcademy).toBe(9);
  });

  it("matches migration 0109 field-for-field", () => {
    const rows = [...migrationSql.matchAll(ROW)];
    expect(rows).toHaveLength(QUANT_16_MODELS.length);
    for (const [index, entry] of QUANT_16_MODELS.entries()) {
      const row = rows[index];
      expect(row).toBeDefined();
      const input = toStrategyCreateInput(entry);
      expect(row?.[1]).toBe(`strategy-seed-${entry.slug}`);
      expect(row?.[2]).toBe(entry.slug);
      expect(row?.[3]?.replaceAll("''", "'")).toBe(input.name);
      expect(row?.[4]?.replaceAll("''", "'")).toBe(input.description);
      expect(row?.[5]).toBe(input.kind);
      expect(row?.[6]).toBe(input.status);
      expect(row?.[7]).toBe(input.sourceRef);
      expect(JSON.parse(row?.[8] ?? "[]")).toEqual(input.tags);
      expect(row?.[9]).toBe(input.section);
      expect(JSON.parse(row?.[10] ?? "[]")).toEqual(
        normalizeStrategyParams(input.params)
      );
    }
  });

  it("seeds all missing entries through repository.create and skips existing slugs and conflicts", async () => {
    const createdSlugs: string[] = [];
    const repository: SeedRepository = {
      create: vi.fn(async (input) => {
        if (input.slug === "elastic-net") {
          throw new DatabaseConflictError("duplicate slug");
        }
        createdSlugs.push(input.slug ?? "");
        return {
          createdAt: new Date(),
          description: input.description ?? null,
          externalValidation: null,
          favorite: false,
          id: `id-${input.slug ?? ""}`,
          kind: input.kind,
          name: input.name,
          params: [],
          priority: "normal" as const,
          section: input.section ?? null,
          slug: input.slug ?? "",
          sourceRef: input.sourceRef ?? null,
          status: input.status ?? "idea",
          tags: [...(input.tags ?? [])],
          updatedAt: new Date(),
        };
      }),
      list: vi.fn(async () => [
        {
          backtestCount: 0,
          createdAt: new Date(),
          description: null,
          externalValidation: null,
          favorite: false,
          id: "existing-1",
          kind: "python" as const,
          name: "OLS / Factor Regression",
          params: [],
          presetCount: 0,
          priority: "normal" as const,
          section: QUANT_16_SECTION,
          slug: "ols-factor-regression",
          sourceRef: null,
          status: "idea" as const,
          tags: ["instagram-carousel"],
          updatedAt: new Date(),
        },
      ]),
    };

    const result = await seedQuant16Models(repository);
    expect(result.skipped).toEqual(["ols-factor-regression", "elastic-net"]);
    expect(result.created).toHaveLength(14);
    expect(createdSlugs).toEqual(result.created);
  });

  it("rethrows unexpected errors from repository.create", async () => {
    const repository: SeedRepository = {
      create: vi.fn(async () => {
        throw new Error("boom");
      }),
      list: vi.fn(async () => []),
    };
    await expect(
      seedQuant16Models(repository, QUANT_16_MODELS.slice(0, 1))
    ).rejects.toThrow("boom");
  });

  it("handles --help, --dry-run, unknown args, missing DATABASE_URL, live run, and non-Error throws", async () => {
    expect(await runQuant16ModelsSeed(["--help"], makeIo())).toBe(0);
    expect(stdout.join("")).toContain("vertex:strategy-library:seed-quant-16");

    stdout = [];
    expect(await runQuant16ModelsSeed(["-h"], makeIo())).toBe(0);
    expect(stdout.join("")).toContain("--dry-run");

    stdout = [];
    expect(await runQuant16ModelsSeed(["--dry-run"], makeIo())).toBe(0);
    const dryPayload = JSON.parse(stdout.join("")) as {
      count: number;
      dryRun: boolean;
      slugs: string[];
    };
    expect(dryPayload.dryRun).toBe(true);
    expect(dryPayload.count).toBe(16);
    expect(dryPayload.slugs).toHaveLength(16);
    expect(fakes.createNodeDatabase).not.toHaveBeenCalled();

    stderr = [];
    expect(await runQuant16ModelsSeed(["--bogus"], makeIo())).toBe(1);
    expect(stderr.join("")).toContain("usage:");

    stderr = [];
    expect(await runQuant16ModelsSeed([], makeIo({}))).toBe(1);
    expect(stderr.join("")).toContain("DATABASE_URL is required");

    stdout = [];
    stderr = [];
    expect(
      await runQuant16ModelsSeed(
        [],
        makeIo({ DATABASE_URL: "postgres://example/test" })
      )
    ).toBe(0);
    expect(fakes.createNodeDatabase).toHaveBeenCalledWith({
      connectionString: "postgres://example/test",
    });
    expect(fakes.close).toHaveBeenCalledTimes(1);
    const livePayload = JSON.parse(stdout.join("")) as {
      created: string[];
      skipped: string[];
    };
    expect(livePayload.created).toHaveLength(16);
    expect(livePayload.skipped).toEqual([]);

    stderr = [];
    fakes.list.mockRejectedValueOnce("string-failure");
    expect(
      await runQuant16ModelsSeed(
        [],
        makeIo({ DATABASE_URL: "postgres://example/test" })
      )
    ).toBe(1);
    expect(stderr.join("")).toContain("string-failure");
    expect(fakes.close).toHaveBeenCalledTimes(2);
  });
});
