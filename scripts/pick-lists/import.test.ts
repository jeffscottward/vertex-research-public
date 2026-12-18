import { describe, expect, it, vi } from "vitest";

import {
  newYorkDate,
  type PickListImportIo,
  parseTomlWithBun,
  runPickListImport,
} from "./import.ts";

const LISTS_DOCUMENT = JSON.stringify({
  lists: [
    {
      asOf: "2026-11-01",
      members: [{ rank: 1, symbol: "aapl" }],
      name: "Core picks",
      slug: "core",
    },
    { members: [{ symbol: "MSFT" }], name: "Growth", slug: "growth" },
  ],
  source: "newsletter",
  sourceLabel: "Monthly newsletter",
});

const WISHLIST = {
  symbol: [
    { budget_usd: 5000, enabled: true, note: "dip", symbol: "META" },
    { enabled: false, symbol: "LRCX" },
  ],
};

const stored = (source: string, slug: string, asOf: string) => ({
  json: {
    bucketSymbol: null,
    id: `list-${slug}`,
    latest: {
      asOf,
      id: "snap",
      importedAt: "2026-11-05T00:00:00.000Z",
      members: [{ symbol: "AAA" }],
      method: "manual",
    },
    name: slug,
    slug,
    snapshotCount: 3,
    source,
    sourceLabel: "label",
  },
});

const synced = (memberCount = 1, omitted: string[] = []) => ({
  json: {
    basketId: "basket-1",
    memberCount,
    omitted,
  },
});

const env = {
  VERTEX_AGENT_API_KEY: "test-key",
  VERTEX_ORIGIN: "https://vertex.test/path",
};

const harnessFor = (
  argv: readonly string[],
  options: Readonly<{
    env?: Record<string, string | undefined>;
    file?: string;
    respond?: (
      body: {
        json: {
          source?: string;
          list?: { slug: string };
          asOf?: string;
          id?: string;
          bucketSymbol?: string;
        };
      },
      url: string
    ) => Response;
  }> = {}
) => {
  const out: string[] = [];
  const err: string[] = [];
  const post = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as {
      json: {
        source?: string;
        list?: { slug: string };
        asOf?: string;
        id?: string;
        bucketSymbol?: string;
      };
    };
    if (options.respond !== undefined) return options.respond(body, url);
    if (url.endsWith("/pickLists/syncBucket")) return Response.json(synced());
    return Response.json(
      stored(
        body.json.source ?? "",
        body.json.list?.slug ?? "",
        body.json.asOf ?? ""
      )
    );
  });
  const readText = vi.fn(async (path: string) => {
    if (path === "missing.json") throw new Error("ENOENT: missing.json");
    return options.file ?? LISTS_DOCUMENT;
  });
  const parseToml = vi.fn((_text: string): unknown => WISHLIST);
  const io: PickListImportIo = {
    argv,
    env: options.env ?? env,
    parseToml,
    post,
    readText,
    stderr: { write: (text: string) => err.push(text) },
    stdout: { write: (text: string) => out.push(text) },
    today: () => "2026-11-05",
  };
  return { err, io, out, parseToml, post, readText };
};

describe("runPickListImport", () => {
  it("posts each JSON list to pickLists.import with the write key", async () => {
    const harness = harnessFor([
      "--",
      "import",
      "--adapter",
      "json",
      "--file",
      "lists.json",
      "--as-of",
      "2026-11-04",
    ]);
    await expect(runPickListImport(harness.io)).resolves.toBe(0);
    expect(harness.readText).toHaveBeenCalledWith("lists.json");
    expect(harness.post).toHaveBeenCalledTimes(2);
    const [url, init] = harness.post.mock.calls[0] ?? [];
    expect(url).toBe("https://vertex.test/api/orpc/pickLists/import");
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    expect(init?.headers).toEqual({
      "content-type": "application/json",
      origin: "https://vertex.test",
      "x-api-key": "test-key",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      json: {
        asOf: "2026-11-01",
        list: { name: "Core picks", slug: "core" },
        members: [{ rank: 1, symbol: "AAPL" }],
        method: "manual",
        source: "newsletter",
        sourceLabel: "Monthly newsletter",
      },
    });
    expect(harness.out).toEqual([
      "imported newsletter/core as of 2026-11-01: 1 members (3 snapshots)\n",
      "imported newsletter/growth as of 2026-11-04: 1 members (3 snapshots)\n",
    ]);
    expect(harness.err.join("")).not.toContain("test-key");
  });

  it("supports --method adapter and syncs requested buckets after all imports succeed", async () => {
    const harness = harnessFor(
      [
        "import",
        "--adapter",
        "json",
        "--file",
        "lists.json",
        "--as-of",
        "2026-11-04",
        "--method",
        "adapter",
        "--sync-bucket",
        "core=tcore",
        "--sync-bucket",
        "growth=TGROW",
      ],
      {
        respond: (body, url) => {
          if (url.endsWith("/pickLists/syncBucket"))
            return Response.json(
              synced(
                body.json.bucketSymbol === "TCORE" ? 25 : 50,
                body.json.bucketSymbol === "TCORE" ? [] : ["ZZZ"]
              )
            );
          return Response.json(
            stored(
              body.json.source ?? "",
              body.json.list?.slug ?? "",
              body.json.asOf ?? ""
            )
          );
        },
      }
    );
    await expect(runPickListImport(harness.io)).resolves.toBe(0);
    expect(harness.post).toHaveBeenCalledTimes(4);
    expect(harness.post.mock.calls.map(([url]) => url)).toEqual([
      "https://vertex.test/api/orpc/pickLists/import",
      "https://vertex.test/api/orpc/pickLists/import",
      "https://vertex.test/api/orpc/pickLists/syncBucket",
      "https://vertex.test/api/orpc/pickLists/syncBucket",
    ]);
    expect(JSON.parse(String(harness.post.mock.calls[0]?.[1].body))).toEqual({
      json: {
        asOf: "2026-11-01",
        list: { name: "Core picks", slug: "core" },
        members: [{ rank: 1, symbol: "AAPL" }],
        method: "adapter",
        source: "newsletter",
        sourceLabel: "Monthly newsletter",
      },
    });
    expect(JSON.parse(String(harness.post.mock.calls[2]?.[1].body))).toEqual({
      json: { bucketSymbol: "TCORE", id: "list-core" },
    });
    expect(harness.post.mock.calls[2]?.[1].redirect).toBe("error");
    expect(harness.out).toEqual([
      "imported newsletter/core as of 2026-11-01: 1 members (3 snapshots)\n",
      "imported newsletter/growth as of 2026-11-04: 1 members (3 snapshots)\n",
      "synced bucket TCORE from newsletter/core: 25 members (0 omitted)\n",
      "synced bucket TGROW from newsletter/growth: 50 members (1 omitted)\n",
    ]);
  });

  it("imports the wish list dated today unless --as-of is given", async () => {
    const harness = harnessFor([
      "import",
      "--adapter",
      "wishlist",
      "--file",
      "wishlist.toml",
    ]);
    await expect(runPickListImport(harness.io)).resolves.toBe(0);
    expect(harness.parseToml).toHaveBeenCalledWith(LISTS_DOCUMENT);
    const body = JSON.parse(String(harness.post.mock.calls[0]?.[1].body)) as {
      json: unknown;
    };
    expect(body.json).toEqual({
      asOf: "2026-11-05",
      list: { name: "Wish list", slug: "wishlist" },
      members: [{ symbol: "META", thesis: "dip" }],
      method: "manual",
      source: "wishlist",
      sourceLabel: "Owner wish list",
    });
    const dated = harnessFor([
      "import",
      "--adapter=wishlist",
      "--file=wishlist.toml",
      "--as-of=2026-10-31",
    ]);
    await runPickListImport(dated.io);
    expect(dated.out).toEqual([
      "imported wishlist/wishlist as of 2026-10-31: 1 members (3 snapshots)\n",
    ]);
  });

  it("prints the snapshots on --dry-run without credentials or requests", async () => {
    const harness = harnessFor(
      [
        "import",
        "--adapter",
        "json",
        "--file",
        "lists.json",
        "--as-of",
        "2026-11-04",
        "--method",
        "adapter",
        "--sync-bucket",
        "core=TCORE",
        "--dry-run",
      ],
      { env: {} }
    );
    await expect(runPickListImport(harness.io)).resolves.toBe(0);
    expect(harness.post).not.toHaveBeenCalled();
    const printed = JSON.parse(harness.out.join("")) as unknown[];
    expect(printed).toHaveLength(2);
    expect(printed[1]).toMatchObject({
      asOf: "2026-11-04",
      list: { slug: "growth" },
      method: "adapter",
    });
  });

  it("rejects bad usage with exit code 2", async () => {
    const cases: [readonly string[], string][] = [
      [[], "the only command is import"],
      [["export"], "the only command is import"],
      [["import", "extra"], "the only command is import"],
      [["import", "--file", "x"], "--adapter is required"],
      [["import", "--adapter", "json"], "--file is required"],
      [["import", "--bogus"], "Unknown option '--bogus'"],
      [
        ["import", "--adapter", "csv", "--file", "x"],
        "--adapter must be one of: json, wishlist",
      ],
      [
        ["import", "--adapter", "json", "--file", "x", "--method", "scraped"],
        "--method must be one of: manual, adapter",
      ],
      [
        [
          "import",
          "--adapter",
          "wishlist",
          "--file",
          "x",
          "--method",
          "adapter",
        ],
        "--adapter wishlist only supports --method manual",
      ],
      [
        ["import", "--adapter", "json", "--file", "x", "--sync-bucket", "bad"],
        "--sync-bucket must have the form <slug>=<SYMBOL>: bad",
      ],
      [
        [
          "import",
          "--adapter",
          "json",
          "--file",
          "x",
          "--sync-bucket",
          "BAD_SLUG=TMOBY",
        ],
        "--sync-bucket has an invalid list slug: BAD_SLUG",
      ],
      [
        [
          "import",
          "--adapter",
          "json",
          "--file",
          "x",
          "--sync-bucket",
          "core=1BAD",
        ],
        "--sync-bucket has an invalid bucket symbol: 1BAD",
      ],
      [
        [
          "import",
          "--adapter",
          "json",
          "--file",
          "x",
          "--sync-bucket",
          "core=AAA",
          "--sync-bucket",
          "core=BBB",
        ],
        "duplicate --sync-bucket slug: core",
      ],
      [
        [
          "import",
          "--adapter",
          "json",
          "--file",
          "x",
          "--sync-bucket",
          "core=AAA",
          "--sync-bucket",
          "growth=aaa",
        ],
        "duplicate --sync-bucket symbol: AAA",
      ],
    ];
    for (const [argv, message] of cases) {
      const harness = harnessFor(argv);
      await expect(runPickListImport(harness.io)).resolves.toBe(2);
      expect(harness.err.join("")).toContain(message);
      expect(harness.err.join("")).toContain("usage: vertex:pick-lists");
    }
  });

  it("fails with exit code 1 on bad files, sync-bucket mismatches, missing settings and server errors", async () => {
    const run = async (
      argv: readonly string[],
      options: Parameters<typeof harnessFor>[1] = {}
    ) => {
      const harness = harnessFor(argv, options);
      const code = await runPickListImport(harness.io);
      return { code, err: harness.err.join(""), post: harness.post };
    };
    const json = [
      "import",
      "--adapter",
      "json",
      "--file",
      "lists.json",
      "--as-of",
      "2026-11-04",
    ];
    await expect(
      run(["import", "--adapter", "json", "--file", "missing.json"])
    ).resolves.toMatchObject({
      code: 1,
      err: "pick list import failed: ENOENT: missing.json\n",
    });
    await expect(
      run(json, {
        file: '{"source": "x", "sourceLabel": "X", "lists": []}',
      })
    ).resolves.toMatchObject({
      code: 1,
      err: "pick list import failed: the file holds no pick lists\n",
    });
    const missingSlug = await run([...json, "--sync-bucket", "other=TOTH"]);
    expect(missingSlug.code).toBe(1);
    expect(missingSlug.err).toBe(
      "pick list import failed: --sync-bucket slug other was not found in the loaded pick lists\n"
    );
    expect(missingSlug.post).not.toHaveBeenCalled();

    const duplicateSlug = await run([...json, "--sync-bucket", "core=TCORE"], {
      file: JSON.stringify({
        lists: [
          { members: [{ symbol: "AAPL" }], name: "Core 1", slug: "core" },
          { members: [{ symbol: "MSFT" }], name: "Core 2", slug: "core" },
        ],
        source: "newsletter",
        sourceLabel: "Monthly newsletter",
      }),
    });
    expect(duplicateSlug.code).toBe(1);
    expect(duplicateSlug.err).toBe(
      "pick list import failed: duplicate list slug core cannot be used with --sync-bucket\n"
    );
    expect(duplicateSlug.post).not.toHaveBeenCalled();

    await expect(
      run(json, { env: { VERTEX_ORIGIN: "https://vertex.test" } })
    ).resolves.toMatchObject({
      code: 1,
      err: "pick list import failed: VERTEX_AGENT_API_KEY is required\n",
    });
    await expect(
      run(json, { env: { VERTEX_AGENT_API_KEY: "k", VERTEX_ORIGIN: " " } })
    ).resolves.toMatchObject({
      code: 1,
      err: "pick list import failed: VERTEX_ORIGIN is required\n",
    });
    const refused = await run(json, {
      respond: () => new Response("forbidden", { status: 403 }),
    });
    expect(refused).toMatchObject({
      code: 1,
      err: "pick list import failed: pickLists.import returned HTTP 403 for newsletter/core: forbidden\n",
    });
    const syncConflict = await run([...json, "--sync-bucket", "core=TCORE"], {
      respond: (body, url) => {
        if (url.endsWith("/pickLists/syncBucket"))
          return new Response("conflict", { status: 409 });
        return Response.json(
          stored(
            body.json.source ?? "",
            body.json.list?.slug ?? "",
            body.json.asOf ?? ""
          )
        );
      },
    });
    expect(syncConflict).toMatchObject({
      code: 1,
      err: "pick list import failed: pickLists.syncBucket returned HTTP 409 for newsletter/core (TCORE): conflict\n",
    });
    const odd = await run(json, { respond: () => Response.json({ json: {} }) });
    expect(odd.code).toBe(1);
    expect(odd.err).toMatch(/^pick list import failed: /u);
  });

  it("reports a thrown non-error value", async () => {
    const harness = harnessFor(["import", "--adapter", "json", "--file", "x"]);
    const io: PickListImportIo = {
      ...harness.io,
      readText: () => Promise.reject("disk gone"),
    };
    await expect(runPickListImport(io)).resolves.toBe(1);
    expect(harness.err).toEqual(["pick list import failed: disk gone\n"]);
  });
});

describe("runtime helpers", () => {
  it("parses TOML with the Bun runtime it is given", () => {
    const parse = vi.fn(() => ({ symbol: [{ symbol: "AAA" }] }));
    expect(parseTomlWithBun("x = 1", { TOML: { parse } })).toEqual({
      symbol: [{ symbol: "AAA" }],
    });
    expect(parse).toHaveBeenCalledWith("x = 1");
  });

  it("refuses to parse TOML without the Bun runtime", () => {
    expect(() => parseTomlWithBun("x = 1", undefined)).toThrow(
      "Reading TOML needs the Bun runtime"
    );
    expect(() => parseTomlWithBun("x = 1", { TOML: null })).toThrow(
      "Reading TOML needs the Bun runtime"
    );
    expect(() => parseTomlWithBun("x = 1", { TOML: {} })).toThrow(
      "Reading TOML needs the Bun runtime"
    );
  });

  it("reads the global Bun runtime by default", () => {
    const hasBun = Reflect.get(globalThis, "Bun") !== undefined;
    if (hasBun) expect(parseTomlWithBun("x = 1")).toEqual({ x: 1 });
    else expect(() => parseTomlWithBun("x = 1")).toThrow("Bun runtime");
  });

  it("dates a moment in New York", () => {
    expect(newYorkDate(new Date("2026-11-05T03:00:00Z"))).toBe("2026-11-04");
    expect(newYorkDate(new Date("2026-11-05T15:00:00Z"))).toBe("2026-11-05");
  });
});
