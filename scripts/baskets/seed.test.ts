import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as DbServer from "@darkfactory/db/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseBasketSeeds, runBasketSeed } from "./seed.ts";

const fakes = vi.hoisted(() => {
  const close = vi.fn(async () => undefined);
  return {
    close,
    createBasketRepository: vi.fn(() => ({ fake: "repository" })),
    createNodeDatabase: vi.fn(() => ({ close, db: { fake: true } })),
    findUserIdByEmail: vi.fn(async (): Promise<string | null> => "user-a"),
    seedUserBaskets: vi.fn(async () => ({
      created: ["TITY"],
      skipped: ["UW1Y"],
    })),
  };
});

vi.mock("@darkfactory/db/server", async (importOriginal) => {
  const actual = await importOriginal<typeof DbServer>();
  return {
    createBasketRepository: fakes.createBasketRepository,
    createNodeDatabase: fakes.createNodeDatabase,
    equalBasketWeights: actual.equalBasketWeights,
    findUserIdByEmail: fakes.findUserIdByEmail,
    normalizeBasketSymbol: actual.normalizeBasketSymbol,
    seedUserBaskets: fakes.seedUserBaskets,
    validateBasketMembers: actual.validateBasketMembers,
  };
});

const SEED = JSON.stringify({
  baskets: [
    {
      members: ["vsco", "ESTA", "AVTR"],
      name: " TITY ",
      symbol: "tity",
      weighting: "equal",
    },
  ],
});

const CUSTOM_SEED = JSON.stringify({
  baskets: [
    {
      members: [
        { symbol: "ant", weight: "0.09" },
        { symbol: "NVDA", weight: "0.08" },
        { symbol: "TSLA", weight: "0.08" },
        { symbol: "GOOG", weight: "0.07" },
        { symbol: "SYM", weight: "0.08" },
        { symbol: "AMZN", weight: "0.07" },
        { symbol: "ISRG", weight: "0.07" },
        { symbol: "AGLT", weight: "0.06" },
        { symbol: "TER", weight: "0.06" },
        { symbol: "ROK", weight: "0.05" },
        { symbol: "CGNX", weight: "0.05" },
        { symbol: "ADSK", weight: "0.04" },
        { symbol: "RRX", weight: "0.05" },
        { symbol: "TDY", weight: "0.05" },
        { symbol: "ADI", weight: "0.05" },
        { symbol: "NXPI", weight: "0.05" },
      ],
      name: " Aschenbrenner Robotics & Physical AI ",
      symbol: "arobo",
      weighting: "custom",
    },
  ],
});

let directory = "";
let out: string[] = [];
let err: string[] = [];

const write = (text: string) => {
  const path = join(directory, "seed.json");
  writeFileSync(path, text);
  return path;
};

const runScript = (
  args: string[],
  env: Record<string, string> = {
    DATABASE_URL: "postgresql://test",
    VERTEX_BASKET_OWNER_EMAIL: "owner@example.test",
  }
) =>
  runBasketSeed(args, {
    env,
    stderr: { write: (text: string) => err.push(text) > 0 },
    stdout: { write: (text: string) => out.push(text) > 0 },
  });

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "basket-seed-"));
  out = [];
  err = [];
  vi.clearAllMocks();
});

afterEach(() => {
  rmSync(directory, { force: true, recursive: true });
});

describe("parseBasketSeeds", () => {
  it("normalizes symbols and gives equal weights that sum to 1", () => {
    expect(parseBasketSeeds(SEED)).toEqual([
      {
        members: [
          { symbol: "VSCO", weight: "0.33333334" },
          { symbol: "ESTA", weight: "0.33333333" },
          { symbol: "AVTR", weight: "0.33333333" },
        ],
        name: "TITY",
        symbol: "TITY",
      },
    ]);
  });

  it("normalizes symbols and gives equal weights for 4-member Non-AI basket", () => {
    const seed = JSON.stringify({
      baskets: [
        {
          members: ["VSXY", "CAKE", "MNST", "WM"],
          name: "Non-AI",
          symbol: "NONAI",
          weighting: "equal",
        },
      ],
    });
    expect(parseBasketSeeds(seed)).toEqual([
      {
        members: [
          { symbol: "VSXY", weight: "0.25000000" },
          { symbol: "CAKE", weight: "0.25000000" },
          { symbol: "MNST", weight: "0.25000000" },
          { symbol: "WM", weight: "0.25000000" },
        ],
        name: "Non-AI",
        symbol: "NONAI",
      },
    ]);
  });

  it("normalizes symbols and accepts custom weights that sum to 1", () => {
    const [basket] = parseBasketSeeds(CUSTOM_SEED);
    expect(basket?.symbol).toBe("AROBO");
    expect(basket?.name).toBe("Aschenbrenner Robotics & Physical AI");
    expect(basket?.members).toHaveLength(16);
    expect(basket?.members[0]).toEqual({ symbol: "ANT", weight: "0.09" });
    expect(basket?.members[15]).toEqual({ symbol: "NXPI", weight: "0.05" });
  });

  it.each([
    [{ baskets: [] }, "non-empty baskets"],
    [{ baskets: [{ symbol: "bad symbol" }] }, "invalid symbol"],
    [{ baskets: [null] }, "invalid symbol"],
    [{ baskets: [{ symbol: "A", weighting: "equal" }] }, "name is required"],
    [
      { baskets: [{ name: "", symbol: "A", weighting: "equal" }] },
      "name is required",
    ],
    [
      { baskets: [{ name: "A", symbol: "A", weighting: "cap" }] },
      'weighting must be "equal" or "custom"',
    ],
    [
      {
        baskets: [{ members: [1], name: "A", symbol: "A", weighting: "equal" }],
      },
      "members must be a list",
    ],
    [
      {
        baskets: [{ members: [], name: "A", symbol: "A", weighting: "equal" }],
      },
      "1 to 50 members",
    ],
    [
      {
        baskets: [
          {
            members: "ANT",
            name: "A",
            symbol: "A",
            weighting: "custom",
          },
        ],
      },
      "custom members must be a list",
    ],
    [
      {
        baskets: [
          {
            members: [null],
            name: "A",
            symbol: "A",
            weighting: "custom",
          },
        ],
      },
      "custom members must be a list",
    ],
    [
      {
        baskets: [
          {
            members: [{ symbol: "ANT", weight: 0.5 }],
            name: "A",
            symbol: "A",
            weighting: "custom",
          },
        ],
      },
      "custom members must be a list",
    ],
    [
      {
        baskets: [
          {
            members: [{ symbol: "ANT", weight: "0.5" }],
            name: "A",
            symbol: "A",
            weighting: "custom",
          },
        ],
      },
      "weights must sum to 1",
    ],
    [
      {
        baskets: [
          { members: ["X"], name: "A", symbol: "A", weighting: "equal" },
          { members: ["Y"], name: "B", symbol: "a", weighting: "equal" },
        ],
      },
      "duplicate basket symbol: A",
    ],
  ])("rejects %j", (seed, message) => {
    expect(() => parseBasketSeeds(JSON.stringify(seed))).toThrow(message);
  });
});

describe("runBasketSeed", () => {
  it("seeds the owner's baskets and closes the database", async () => {
    await expect(runScript([write(SEED)])).resolves.toBe(0);
    expect(fakes.findUserIdByEmail).toHaveBeenCalledWith(
      { fake: true },
      "owner@example.test"
    );
    expect(fakes.seedUserBaskets).toHaveBeenCalledWith(
      { fake: "repository" },
      "user-a",
      parseBasketSeeds(SEED)
    );
    expect(JSON.parse(out.join(""))).toEqual({
      created: ["TITY"],
      skipped: ["UW1Y"],
    });
    expect(fakes.close).toHaveBeenCalledTimes(1);
  });

  it("dry run validates both equal and custom seeds without touching the database", async () => {
    await expect(runScript([write(SEED), "--dry-run"], {})).resolves.toBe(0);
    expect(fakes.createNodeDatabase).not.toHaveBeenCalled();
    expect(JSON.parse(out.join(""))).toEqual({
      baskets: [{ members: 3, symbol: "TITY" }],
      dryRun: true,
    });
    out = [];
    await expect(
      runScript([write(CUSTOM_SEED), "--dry-run"], {})
    ).resolves.toBe(0);
    expect(JSON.parse(out.join(""))).toEqual({
      baskets: [{ members: 16, symbol: "AROBO" }],
      dryRun: true,
    });
  });

  it("fails without a seed path, database URL, email or matching user", async () => {
    await expect(runScript([])).resolves.toBe(1);
    expect(err.join("")).toContain("usage:");
    await expect(
      runScript([write(SEED)], { VERTEX_BASKET_OWNER_EMAIL: "o@example.test" })
    ).resolves.toBe(1);
    expect(err.join("")).toContain("DATABASE_URL is required");
    await expect(
      runScript([write(SEED)], { DATABASE_URL: "postgresql://test" })
    ).resolves.toBe(1);
    expect(err.join("")).toContain("VERTEX_BASKET_OWNER_EMAIL is required");
    fakes.findUserIdByEmail.mockResolvedValueOnce(null);
    await expect(runScript([write(SEED)])).resolves.toBe(1);
    expect(err.join("")).toContain("no user has that email");
    expect(fakes.seedUserBaskets).not.toHaveBeenCalled();
    expect(fakes.close).toHaveBeenCalledTimes(1);
  });

  it("reports a non-Error failure as text and still closes the database", async () => {
    fakes.seedUserBaskets.mockRejectedValueOnce("storage offline");
    await expect(runScript([write(SEED)])).resolves.toBe(1);
    expect(err.join("")).toContain("basket seed failed: storage offline");
    expect(fakes.close).toHaveBeenCalledTimes(1);
  });

  it("supports built-in --preset gaetano-research in dry-run and live seed modes", async () => {
    await expect(
      runScript(["--preset", "gaetano-research", "--dry-run"], {})
    ).resolves.toBe(0);
    expect(fakes.createNodeDatabase).not.toHaveBeenCalled();
    expect(JSON.parse(out.join(""))).toEqual({
      asOf: "2026-12-18",
      baskets: [{ members: 29, symbol: "GAETANO" }],
      cashPct: 42.35,
      dryRun: true,
      investedPct: 57.65,
      preset: "gaetano-research",
    });

    out = [];
    await expect(
      runScript(["--preset=gaetano-research", "--dry-run"], {})
    ).resolves.toBe(0);
    expect(JSON.parse(out.join(""))).toEqual({
      asOf: "2026-12-18",
      baskets: [{ members: 29, symbol: "GAETANO" }],
      cashPct: 42.35,
      dryRun: true,
      investedPct: 57.65,
      preset: "gaetano-research",
    });

    out = [];
    fakes.seedUserBaskets.mockResolvedValueOnce({
      created: ["GAETANO"],
      skipped: [],
    });
    await expect(runScript(["--preset", "gaetano-research"])).resolves.toBe(0);
    expect(fakes.seedUserBaskets).toHaveBeenCalledWith(
      { fake: "repository" },
      "user-a",
      expect.arrayContaining([
        expect.objectContaining({
          name: "Gaetano Research",
          symbol: "GAETANO",
        }),
      ])
    );
    expect(JSON.parse(out.join(""))).toEqual({
      created: ["GAETANO"],
      skipped: [],
    });
  });

  it("rejects missing, blank, unknown, or combined --preset arguments", async () => {
    await expect(runScript(["--preset"])).resolves.toBe(1);
    expect(err.join("")).toContain("usage:");
    err = [];
    await expect(runScript(["--preset", "--dry-run"])).resolves.toBe(1);
    expect(err.join("")).toContain("usage:");
    err = [];
    await expect(runScript(["--preset", "   "])).resolves.toBe(1);
    expect(err.join("")).toContain("usage:");
    err = [];
    await expect(
      runScript(["--preset", "gaetano-research", write(SEED)])
    ).resolves.toBe(1);
    expect(err.join("")).toContain("usage:");
    err = [];
    await expect(runScript(["--preset="])).resolves.toBe(1);
    expect(err.join("")).toContain("usage:");
    err = [];
    await expect(
      runScript([
        "--preset",
        "gaetano-research",
        "--preset",
        "gaetano-research",
      ])
    ).resolves.toBe(1);
    expect(err.join("")).toContain("usage:");
    err = [];
    await expect(
      runScript(["--preset=gaetano-research", "--preset=other"])
    ).resolves.toBe(1);
    expect(err.join("")).toContain("usage:");
    err = [];
    await expect(runScript(["--preset", "unknown-bucket"])).resolves.toBe(1);
    expect(err.join("")).toContain("unknown basket preset: unknown-bucket");
    err = [];
    await expect(runScript(["--preset", "toString"])).resolves.toBe(1);
    expect(err.join("")).toContain("unknown basket preset: toString");
  });
});
