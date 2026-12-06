import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript-api";
import { describe, expect, it, vi } from "vitest";
import viteConfig, {
  keepFontFilesExternal,
  selfHostedPreviewAllowedHosts,
} from "./vite.config";

const LINE_BREAK_PATTERN = /\r?\n/u;

const pluginMocks = vi.hoisted(() => ({
  tailwind: vi.fn(() => ({ name: "test-tailwind" })),
  cloudflare: vi.fn(() => ({ name: "test-cloudflare" })),
  vinext: vi.fn(() => ({ name: "test-vinext" })),
}));

vi.mock("@tailwindcss/vite", () => ({ default: pluginMocks.tailwind }));
vi.mock("@cloudflare/vite-plugin", () => ({
  cloudflare: pluginMocks.cloudflare,
}));
vi.mock("vinext", () => ({ default: pluginMocks.vinext }));

// Vitest 5 clears mock state before every test, so keep the calls made while
// vite.config was imported.
const importCalls = {
  cloudflare: [...pluginMocks.cloudflare.mock.calls],
  vinext: [...pluginMocks.vinext.mock.calls],
};

describe("TypeScript package typecheck", () => {
  it("keeps the package typecheck on its strict dedicated config", async () => {
    const packageJson = JSON.parse(
      await readFile(new URL("./package.json", import.meta.url), "utf8")
    ) as { scripts: { typecheck: string } };
    const typecheckConfigPath = fileURLToPath(
      new URL("./tsconfig.json", import.meta.url)
    );
    const parsedTypecheckConfig = ts.getParsedCommandLineOfConfigFile(
      typecheckConfigPath,
      undefined,
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: () => undefined,
      }
    );

    expect(packageJson.scripts.typecheck).toBe("tsc --noEmit -p tsconfig.json");
    expect(parsedTypecheckConfig?.errors).toEqual([]);
    expect(parsedTypecheckConfig?.options.strict).toBe(true);
    expect(
      parsedTypecheckConfig?.options.forceConsistentCasingInFileNames
    ).toBe(true);
    expect(parsedTypecheckConfig?.options.noCheck).not.toBe(true);
  });
});

describe("Vite application plugin contract", () => {
  it("keeps the environment policy after Tailwind, Vinext, and Cloudflare", () => {
    const plugins = Array.isArray(viteConfig.plugins) ? viteConfig.plugins : [];
    expect(
      plugins.map((plugin) => (plugin && "name" in plugin ? plugin.name : null))
    ).toEqual([
      "test-tailwind",
      "test-vinext",
      "test-cloudflare",
      "darkfactory:environment-optimizer-policy",
    ]);
  });

  it("deduplicates React runtime entry points across Vinext environments", () => {
    expect(viteConfig.resolve?.dedupe).toEqual([
      "react",
      "react-dom",
      "react/jsx-runtime",
      "react/jsx-dev-runtime",
    ]);
  });

  it("preserves Vinext route discovery and Cloudflare Worker environments", () => {
    expect(importCalls.vinext).toContainEqual([
      {
        nextConfig: {
          pageExtensions: ["tsx", "ts", "jsx", "js"],
        },
      },
    ]);
    expect(importCalls.cloudflare).toContainEqual([
      {
        viteEnvironment: {
          name: "rsc",
          childEnvironments: ["ssr"],
        },
      },
    ]);
  });

  it("runs the environment policy last and isolates known and unknown environments", () => {
    expect(viteConfig.environments).toBeUndefined();
    const plugins = Array.isArray(viteConfig.plugins) ? viteConfig.plugins : [];
    const policy = plugins.at(-1);
    expect(policy && "enforce" in policy ? policy.enforce : undefined).toBe(
      "post"
    );
    const hook =
      policy && "configEnvironment" in policy
        ? (policy.configEnvironment as {
            handler: (
              name: string,
              environment: {
                build?: { sourcemap?: boolean };
                optimizeDeps?: {
                  exclude?: string[];
                  include?: string[];
                  noDiscovery?: boolean;
                };
              }
            ) => void;
            order: string;
          })
        : undefined;
    expect(hook?.order).toBe("post");
    const rscEnvironment = {
      optimizeDeps: {
        exclude: ["vinext", "vinext"],
        include: ["@darkfactory/api > zod", "@darkfactory/api > zod"],
        noDiscovery: false,
      },
    };
    hook?.handler("rsc", rscEnvironment);
    expect(rscEnvironment.optimizeDeps.noDiscovery).toBe(true);
    expect(rscEnvironment).toMatchObject({ build: { sourcemap: true } });
    expect(rscEnvironment.optimizeDeps.include).toContain(
      "@darkfactory/auth > better-auth"
    );
    expect(rscEnvironment.optimizeDeps.include).toContain(
      "@darkfactory/api > zod"
    );
    expect(
      rscEnvironment.optimizeDeps.include.filter(
        (entry) => entry === "@darkfactory/api > zod"
      )
    ).toHaveLength(1);

    expect(
      rscEnvironment.optimizeDeps.include.some((entry) =>
        [
          "react",
          "react-dom",
          "react/jsx-runtime",
          "react/jsx-dev-runtime",
        ].includes(entry)
      )
    ).toBe(false);
    const clientEnvironment = {
      optimizeDeps: {
        exclude: ["next/link", "next/link"],
        include: ["react", "react"],
        noDiscovery: false,
      },
    };
    hook?.handler("client", clientEnvironment);
    expect(clientEnvironment.optimizeDeps.noDiscovery).toBe(false);
    expect(clientEnvironment).toMatchObject({ build: { sourcemap: false } });
    expect(clientEnvironment.optimizeDeps.include).toContain(
      "@tanstack/react-form"
    );
    expect(clientEnvironment.optimizeDeps.include).toContain("lucide-react");
    expect(clientEnvironment.optimizeDeps.exclude).not.toContain(
      "lucide-react"
    );
    expect(new Set(clientEnvironment.optimizeDeps.include).size).toBe(
      clientEnvironment.optimizeDeps.include.length
    );
    expect(new Set(clientEnvironment.optimizeDeps.exclude).size).toBe(
      clientEnvironment.optimizeDeps.exclude.length
    );

    const unknownEnvironment = {
      optimizeDeps: {
        exclude: ["custom-exclude"],
        include: ["custom-include"],
      },
    };
    hook?.handler("custom", unknownEnvironment);
    expect(unknownEnvironment).toEqual({
      optimizeDeps: {
        exclude: ["custom-exclude"],
        include: ["custom-include"],
      },
    });
  });

  it("binds production preview to the same validated Portless endpoint", () => {
    expect(viteConfig.preview).toEqual({
      host: "127.0.0.1",
      strictPort: true,
    });
  });

  it("allows only the exact self-hosted HTTPS host in production preview", () => {
    const origin = "https://quant-vps-host.example-tailnet.ts.net:3451";
    const valid = {
      VERTEX_SELF_HOSTED_ORIGIN: origin,
      HOST: "127.0.0.1",
      CLOUDFLARE_INCLUDE_PROCESS_ENV: "false",
    };
    expect(selfHostedPreviewAllowedHosts({})).toBeUndefined();
    expect(selfHostedPreviewAllowedHosts(valid)).toEqual([
      "quant-vps-host.example-tailnet.ts.net",
    ]);
    for (const unsafe of [
      {
        VERTEX_SELF_HOSTED_ORIGIN:
          "http://quant-vps-host.example-tailnet.ts.net",
      },
      { VERTEX_SELF_HOSTED_ORIGIN: `${origin}/` },
      { VERTEX_SELF_HOSTED_ORIGIN: "not a url" },
      { HOST: "0.0.0.0" },
      { CLOUDFLARE_INCLUDE_PROCESS_ENV: undefined },
      { VERTEX_LOCAL_NAMED: "1" },
      { VERTEX_LOCAL_HTTPS: "1" },
    ]) {
      expect(() =>
        selfHostedPreviewAllowedHosts({ ...valid, ...unsafe })
      ).toThrow("Self-hosted preview requires");
    }
  });

  it("pretransforms the portal and public client boundaries during dev startup", () => {
    expect(viteConfig.server?.warmup?.clientFiles).toEqual([
      "./src/components/portal-shell.tsx",
      "./src/components/public-shell.tsx",
    ]);
  });

  it("never inlines font files as base64 assets", () => {
    expect(viteConfig.build?.assetsInlineLimit).toBe(keepFontFilesExternal);
    for (const file of [
      "/fonts/manrope-cyrillic-ext-wght-normal.woff2",
      "/fonts/legacy.WOFF",
      "/fonts/display.ttf",
      "/fonts/display.otf",
      "/fonts/display.eot",
    ]) {
      expect(keepFontFilesExternal(file)).toBe(false);
    }
    expect(keepFontFilesExternal("/images/favicon.svg")).toBeUndefined();
    expect(keepFontFilesExternal("/fonts/notes.woff2.txt")).toBeUndefined();
  });

  it("defines the build commit for the click log", () => {
    const value = viteConfig.define?.["__VERTEX_BUILD_SHA__"];
    expect(typeof value).toBe("string");
    expect(JSON.parse(String(value))).toMatch(/^(?:[0-9a-f]{7,40}|unknown)$/u);
  });

  // A turbo cache hit replays dist/ with the SHA baked in at that build. The web
  // build hash must therefore include VERTEX_BUILD_SHA, and the root build script
  // must set it to HEAD (card vertex-build-sha-turbo-cache, 2026-11-07).
  it("keys the turbo web build cache on the build commit", async () => {
    const turbo = JSON.parse(
      await readFile(new URL("../../turbo.json", import.meta.url), "utf8")
    ) as {
      tasks: Record<string, { env?: string[]; outputs?: string[] }>;
    };
    // A `pkg#task` entry replaces the generic task, so it must repeat it: the
    // same config plus the SHA key. The outputs must keep the Worker deploy
    // config vinext writes (infra/quant-vps/web/README.md copies
    // .wrangler/deploy/config.json).
    const generic = turbo.tasks["build"];
    expect(turbo.tasks["@darkfactory/web#build"]).toEqual({
      ...generic,
      env: [...(generic?.env ?? []), "VERTEX_BUILD_SHA"],
    });
    expect(turbo.tasks["@darkfactory/web#build"]?.outputs).toContain(
      ".wrangler/deploy/**"
    );

    const manifest = JSON.parse(
      await readFile(new URL("../../package.json", import.meta.url), "utf8")
    ) as { scripts: Record<string, string> };
    expect(manifest.scripts["build"]).toBe(
      "bun scripts/install-dependencies.ts && bun scripts/with-build-sha.ts bunx --no-install turbo run build"
    );
  });

  it("keeps Worker dev-var files out of source control", async () => {
    const rootGitignore = await readFile(
      new URL("../../.gitignore", import.meta.url),
      "utf8"
    );
    expect(rootGitignore.split(LINE_BREAK_PATTERN)).toContain(".dev.vars*");
  });
});

describe("production Worker runtime configuration", () => {
  it("bounds CPU and persists complete invocation logs without traces", async () => {
    const source = await readFile(
      new URL("./wrangler.jsonc", import.meta.url),
      "utf8"
    );
    const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", source);

    expect(parsed.error).toBeUndefined();
    const config = parsed.config as {
      limits?: unknown;
      observability?: unknown;
    };
    expect({
      limits: config.limits,
      observability: config.observability,
    }).toEqual({
      limits: {
        cpu_ms: 500,
      },
      observability: {
        enabled: true,
        logs: {
          enabled: true,
          head_sampling_rate: 1,
          invocation_logs: true,
          persist: true,
        },
        traces: {
          enabled: false,
        },
      },
    });
  });

  it("keeps the production database URL secret-bound under the PlanetScale provider contract", async () => {
    const source = await readFile(
      new URL("./wrangler.jsonc", import.meta.url),
      "utf8"
    );
    const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", source);

    expect(parsed.error).toBeUndefined();
    type WranglerVars = Readonly<
      Record<string, unknown> & { DATABASE_PROVIDER?: unknown }
    >;
    const config = parsed.config as {
      vars?: WranglerVars;
      env?: {
        staging?: {
          vars?: WranglerVars;
        };
      };
    };
    expect(config.vars?.DATABASE_PROVIDER).toBe("postgres");
    expect(config.vars).not.toHaveProperty("DATABASE_URL");
    expect(config.env?.staging?.vars?.DATABASE_PROVIDER).toBe("postgres");
    expect(config.env?.staging?.vars).not.toHaveProperty("DATABASE_URL");
  });

  it("keeps staging off the production custom domain", async () => {
    const source = await readFile(
      new URL("./wrangler.jsonc", import.meta.url),
      "utf8"
    );
    const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", source);

    expect(parsed.error).toBeUndefined();
    const config = parsed.config as {
      env?: {
        staging?: {
          routes?: unknown;
        };
      };
    };
    expect(config.env?.staging?.routes).toEqual([]);
  });

  it("binds every deployed Worker to APP_ENV=production without E2E fixture bindings", async () => {
    const source = await readFile(
      new URL("./wrangler.jsonc", import.meta.url),
      "utf8"
    );
    const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", source);

    expect(parsed.error).toBeUndefined();
    type WranglerVars = Readonly<Record<string, unknown>>;
    const config = parsed.config as {
      vars?: WranglerVars;
      env?: Readonly<Record<string, { vars?: WranglerVars }>>;
    };
    // Wrangler vars are not inherited, so each environment must pin its own.
    const deployments: Record<string, WranglerVars | undefined> = {
      production: config.vars,
      ...Object.fromEntries(
        Object.entries(config.env ?? {}).map(([name, environment]) => [
          name,
          environment.vars,
        ])
      ),
    };
    const fixtureGateInputs = Object.fromEntries(
      Object.entries(deployments).map(([name, vars]) => [
        name,
        {
          APP_ENV: vars?.["APP_ENV"],
          e2eBindings: Object.keys(vars ?? {}).filter((key) =>
            key.startsWith("E2E_")
          ),
        },
      ])
    );
    expect(fixtureGateInputs).toEqual({
      production: { APP_ENV: "production", e2eBindings: [] },
      staging: { APP_ENV: "production", e2eBindings: [] },
    });
  });
});
