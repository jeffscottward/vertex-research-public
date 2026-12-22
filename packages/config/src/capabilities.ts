import { AI_ADAPTERS } from "@darkfactory/ai/adapters";
import { ANALYTICS_ADAPTERS } from "@darkfactory/analytics/adapters";
import { EMAIL_ADAPTERS } from "@darkfactory/email/adapters";
import { z } from "zod";
import { DATABASE_PROVIDERS } from "./database.ts";

// Identity is free-form so a renamed project parses; providers come from the
// adapter registries exported next to each adapter; fixed architecture choices
// stay single-value enums so an unsupported swap fails validation.
const SLUG_PATTERN = /^[a-z][a-z0-9-]*$/;
const SEMVER_PATTERN =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const HTTPS_PROTOCOL = /^https$/;

const httpsUrl = z.url({ protocol: HTTPS_PROTOCOL });
const nonEmpty = z.string().min(1);
const strict = <Shape extends z.ZodRawShape>(shape: Shape) =>
  z.object(shape).strict();

// Vertex integrations are declared, not installed, verified or available.
// Declaration is never authority: activation needs a reviewed adapter, so the
// manifest can only record a non-operational runtime state.
export const PENDING_RUNTIME_STATES = [
  "disabled",
  "unknown",
  "incompatible",
] as const;
export type PendingRuntimeState = (typeof PENDING_RUNTIME_STATES)[number];
const pendingIntegration = <Provider extends string>(provider: Provider) =>
  strict({
    enabled: z.literal(false),
    provider: z.literal(provider),
    runtime_state: z.enum(PENDING_RUNTIME_STATES),
  });

export const capabilityManifestSchema = strict({
  ai: strict({ provider: z.enum(AI_ADAPTERS) }),
  analytics: strict({
    adapter_required: z.boolean(),
    provider: z.enum(ANALYTICS_ADAPTERS),
  }),
  api: strict({
    openapi: z.boolean(),
    provider: z.enum(["orpc"]),
    style: z.enum(["contract-first"]),
  }),
  auth: strict({ provider: z.enum(["better-auth"]) }),
  database: strict({
    engine: z.enum(["postgres"]),
    extensions_first: z.boolean(),
    orm: z.enum(["drizzle"]),
    provider: z.enum(DATABASE_PROVIDERS),
  }),
  deployment: strict({
    // Reserved, not installed: see docs/adr/0001-vinext-alchemy-boundary.md.
    ancillary_resources: strict({
      enabled: z.boolean(),
      infrastructure: z.enum(["alchemy"]),
      provider: z.enum(["cloudflare"]),
    }),
    web: strict({
      deployer: z.enum(["quantvps-node", "@vinext/cloudflare"]),
      provider: z.enum(["quantvps", "cloudflare"]),
    }),
  }),
  developer_context: strict({
    code_graph: strict({
      enabled: z.boolean(),
      provider: z.enum(["graphify"]),
    }),
  }),
  development: strict({
    https: strict({
      canonical_url: httpsUrl,
      certificate_fallback: z.enum(["mkcert"]),
      enabled: z.boolean(),
      fallback_hostnames: z.array(nonEmpty).min(1),
      provider: z.enum(["portless"]),
      service_name: z.string().regex(SLUG_PATTERN),
    }),
    seeded_accounts: strict({
      enabled: z.boolean(),
      // Seeded credentials are never allowed in production.
      production_allowed: z.literal(false),
      users: z.array(z.string().regex(SLUG_PATTERN)).min(1),
    }),
  }),
  email: strict({
    local_transport: z.enum(["preview"]),
    provider: z.enum(EMAIL_ADAPTERS),
  }),
  examples: strict({
    feature_stub: strict({
      enabled: z.boolean(),
      generator_source: z.boolean(),
      removable: z.boolean(),
    }),
  }),
  integrations: strict({
    browser_watch: pendingIntegration("jev"),
    charts: pendingIntegration("tanstack-charts-alpha"),
    market_data: pendingIntegration("quantdata-financialdatasets"),
    native_quant: pendingIntegration("nautilus-trader"),
    notifications: pendingIntegration("ntfy-resend"),
    research: pendingIntegration("agno-vllm"),
    rust_kernel: pendingIntegration("vertex-rust-kernel"),
  }),
  logging: strict({ provider: z.enum(["evlog"]) }),
  project: strict({
    build_tool: z.enum(["vite"]),
    framework_api: z.enum(["next-app-router"]),
    framework_implementation: z.enum(["vinext"]),
    language: z.enum(["typescript"]),
    name: nonEmpty,
    runtime: z.enum(["node", "cloudflare-workers"]),
    slug: z.string().regex(SLUG_PATTERN),
    version: z.string().regex(SEMVER_PATTERN),
  }),
  quality: strict({
    browser_tests: z.enum(["playwright"]),
    formatter_linter: z.enum(["ultracite"]),
    git_hooks: z.enum(["husky"]),
    unit_tests: z.enum(["vitest"]),
  }),
  state: strict({
    client_local: z.enum(["zustand"]),
    workflows: z.enum(["xstate"]),
  }),
  telemetry: strict({ provider: z.enum(["opentelemetry"]) }),
  ui: strict({
    components: z.enum(["shadcn"]),
    portal_reference: httpsUrl,
    public_reference: httpsUrl,
    styling: z.enum(["tailwind"]),
    typography: nonEmpty,
  }),
  workspace: strict({
    orchestration: z.enum(["turborepo"]),
    package_manager: z.enum(["pnpm"]),
    script_runtime: z.enum(["bun"]),
  }),
}).superRefine((manifest, context) => {
  const isNodeQuantVps =
    manifest.project.runtime === "node" &&
    manifest.deployment.web.provider === "quantvps" &&
    manifest.deployment.web.deployer === "quantvps-node";
  const isCloudflareWorkers =
    manifest.project.runtime === "cloudflare-workers" &&
    manifest.deployment.web.provider === "cloudflare" &&
    manifest.deployment.web.deployer === "@vinext/cloudflare";
  if (!(isNodeQuantVps || isCloudflareWorkers)) {
    context.addIssue({
      code: "custom",
      message:
        'project.runtime and deployment.web must pair ("node", "quantvps", "quantvps-node") or ("cloudflare-workers", "cloudflare", "@vinext/cloudflare")',
      path: ["deployment", "web"],
    });
  }
});

export type CapabilityManifest = z.infer<typeof capabilityManifestSchema>;
