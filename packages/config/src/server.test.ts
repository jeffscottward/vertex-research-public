import { describe, expect, it, vi } from "vitest";
import { CANONICAL_APP_URL, toClientEnv } from "./client.ts";
import * as database from "./database.ts";
import {
  EnvironmentValidationError,
  getProviderCapabilities,
  parseServerEnv,
  serverEnvSchema,
} from "./server.ts";

const validCoreEnv = (): Record<string, string> => ({
  BETTER_AUTH_SECRET: "a".repeat(32),
  CONTACT_THROTTLE_SECRET: "c".repeat(32),
  // Production postgres requires an explicitly reviewed host allow-list.
  DATABASE_ALLOWED_HOSTS: "database.pg.psdb.cloud,db.example.com",
  DATABASE_URL:
    "postgresql://database.pg.psdb.cloud:6432/darkfactory_test?sslmode=verify-full",
});

const captureValidationError = (
  source: Record<string, string | undefined>
): EnvironmentValidationError => {
  try {
    parseServerEnv(source);
  } catch (error) {
    if (error instanceof EnvironmentValidationError) return error;
    throw error;
  }

  throw new Error("Expected environment validation to fail");
};

const developmentSecrets = [
  "vertex-local-development-only-not-a-production-secret",
  "vertex-local-development-only-contact-throttle-secret",
] as const;

const productionEnv = (): Record<string, string> => ({
  ...validCoreEnv(),
  APP_ENV: "production",
  APP_URL: "https://vertex.example.test",
  BETTER_AUTH_SECRET: "independent-fixture-authentication-key-32",
  BETTER_AUTH_URL: "https://vertex.example.test",
  CONTACT_THROTTLE_SECRET: "independent-fixture-contact-throttle-key-32",
  EMAIL_PROVIDER: "disabled",
  EMAIL_TRANSPORT: "disabled",
});

describe("parseServerEnv", () => {
  it.each(["BETTER_AUTH_SECRET", "CONTACT_THROTTLE_SECRET"] as const)(
    "rejects known development secrets in production %s with only field-specific diagnostics",
    (name) => {
      for (const secret of developmentSecrets) {
        for (const value of [secret, ` ${secret}\n`]) {
          const error = captureValidationError({
            ...productionEnv(),
            [name]: value,
          });
          expect(error.issues).toEqual([
            {
              message: `${name} cannot use a development or public-template secret in production`,
              path: name,
            },
          ]);
          expect(error.message).not.toContain(secret);
          expect(JSON.stringify(error.issues)).not.toContain(secret);
        }
      }
    }
  );

  it.each(["development", "test"])(
    "retains known local defaults under %s",
    (APP_ENV) => {
      const env = parseServerEnv({
        ...validCoreEnv(),
        APP_ENV,
        BETTER_AUTH_SECRET: developmentSecrets[0],
        CONTACT_THROTTLE_SECRET: developmentSecrets[1],
      });
      expect(env.BETTER_AUTH_SECRET).toBe(developmentSecrets[0]);
      return expect(env.CONTACT_THROTTLE_SECRET).toBe(developmentSecrets[1]);
    }
  );

  it.each(["BETTER_AUTH_SECRET", "CONTACT_THROTTLE_SECRET"] as const)(
    "rejects known development secrets in %s when a development build serves a non-local origin",
    (name) => {
      // QuantVPS serves the production build with APP_ENV=development on a
      // tailnet origin; public template secrets must not sign its sessions.
      const deployedOrigin = "https://vertex-host.example.test";
      for (const secret of developmentSecrets) {
        const error = captureValidationError({
          ...validCoreEnv(),
          APP_ENV: "development",
          APP_URL: deployedOrigin,
          BETTER_AUTH_URL: deployedOrigin,
          [name]: secret,
        });
        expect(error.issues).toEqual([
          {
            message: `${name} cannot use a development or public-template secret on a non-local APP_URL`,
            path: name,
          },
        ]);
        expect(error.message).not.toContain(secret);
      }
    }
  );

  it("accepts independent non-default synthetic production keys without enabling providers", () => {
    const source = productionEnv();
    const env = parseServerEnv(source);
    expect(env.BETTER_AUTH_SECRET).toBe(source["BETTER_AUTH_SECRET"]);
    expect(env.CONTACT_THROTTLE_SECRET).toBe(source["CONTACT_THROTTLE_SECRET"]);
    expect(env.BETTER_AUTH_SECRET).not.toBe(env.CONTACT_THROTTLE_SECRET);
    return expect(
      Object.values(getProviderCapabilities(env)).every((enabled) => !enabled)
    ).toBe(true);
  });

  it.each(["BETTER_AUTH_SECRET", "CONTACT_THROTTLE_SECRET"] as const)(
    "continues rejecting empty public-template %s fields in production",
    (name) => {
      const error = captureValidationError({ ...productionEnv(), [name]: "" });
      return expect(error.issues).toContainEqual({
        message: `${name} is required`,
        path: name,
      });
    }
  );
  it("accepts an optional absolute HTTPS Academy media base and rejects unsafe URLs", () => {
    const schema = serverEnvSchema.shape.VERTEX_ACADEMY_MEDIA_BASE_URL;
    expect(schema.safeParse(undefined).success).toBe(true);
    expect(schema.safeParse("").success).toBe(true);
    expect(schema.safeParse("https://rig.example.test/reports").success).toBe(
      true
    );
    for (const value of [
      "/reports/academy-media",
      "http://rig.example.test/reports",
      "https://user:pass@rig.example.test/reports",
      "https://rig.example.test/reports?token=secret",
      "https://rig.example.test/reports#private",
    ]) {
      expect(schema.safeParse(value).success).toBe(false);
    }
  });

  it("keeps the Vertex baseline read-only with no runtime readiness claims", () => {
    const env = parseServerEnv(validCoreEnv());
    expect(env).toMatchObject({
      IBKR_READ_ONLY: "true",
      IBKR_RECOVERY_POLICY: "human-trigger-only",
      IBKR_TRADING_MODE: "paper",
      NAUTILUS_TRADING_MODE: "paper",
      NOTIFICATION_PROVIDER: "disabled",
      STORAGE_ENABLED: false,
      VERTEX_ACCESS_MODE: "read-only",
      VERTEX_MODE: "research",
      VERTEX_ORDER_SUBMISSION: "disabled",
    });
    const states = Object.entries(env).filter(([key]) =>
      key.endsWith("_RUNTIME_STATE")
    );
    expect(states).toHaveLength(10);
    return expect(states.every(([_key, value]) => value === "disabled")).toBe(
      true
    );
  });

  it.each([
    ["VERTEX_MODE", "live"],
    ["VERTEX_ACCESS_MODE", "read-write"],
    // "enabled" is a valid owner choice since 2026-11-04 (live order path); other values stay invalid.
    ["VERTEX_ORDER_SUBMISSION", "on"],
    ["NAUTILUS_TRADING_MODE", "live"],
    ["IBKR_TRADING_MODE", "live"],
    ["IBKR_READ_ONLY", "false"],
    ["IBKR_RECOVERY_POLICY", "automatic"],
    ["QUANT_RUNTIME_STATE", "ready"],
    ["JEV_RUNTIME_STATE", "available"],
  ])("rejects unsafe configuration %s", (key, value) => {
    const error = captureValidationError({ ...validCoreEnv(), [key]: value });
    return expect(error.issues.some(({ path }) => path === key)).toBe(true);
  });

  it("defaults engine comparison to off and the host label to web server", () => {
    const env = parseServerEnv(validCoreEnv());
    expect(env.VERTEX_ENGINE_COMPARISON).toBe("off");
    expect(env.VERTEX_HOST_LABEL).toBe("web server");
    const set = parseServerEnv({
      ...validCoreEnv(),
      VERTEX_ENGINE_COMPARISON: "on",
      VERTEX_HOST_LABEL: " QuantVPS web (in-request) ",
    });
    expect(set.VERTEX_ENGINE_COMPARISON).toBe("on");
    expect(set.VERTEX_HOST_LABEL).toBe("QuantVPS web (in-request)");
    expect(
      parseServerEnv({
        ...validCoreEnv(),
        VERTEX_ENGINE_COMPARISON: "",
        VERTEX_HOST_LABEL: "",
      })
    ).toMatchObject({
      VERTEX_ENGINE_COMPARISON: "off",
      VERTEX_HOST_LABEL: "web server",
    });
    for (const [key, value] of [
      ["VERTEX_ENGINE_COMPARISON", "yes"],
      ["VERTEX_HOST_LABEL", "x".repeat(101)],
    ] as const) {
      const error = captureValidationError({ ...validCoreEnv(), [key]: value });
      expect(error.issues.some(({ path }) => path === key)).toBe(true);
    }
  });

  it("accepts an optional PostgreSQL SEMANTIC_DATABASE_URL", () => {
    expect(
      parseServerEnv(validCoreEnv()).SEMANTIC_DATABASE_URL
    ).toBeUndefined();
    expect(
      parseServerEnv({ ...validCoreEnv(), SEMANTIC_DATABASE_URL: "" })
        .SEMANTIC_DATABASE_URL
    ).toBeUndefined();
    expect(
      parseServerEnv({
        ...validCoreEnv(),
        SEMANTIC_DATABASE_URL:
          " postgresql://vertex_semantic_reader:x@127.0.0.1:55582/db ",
      }).SEMANTIC_DATABASE_URL
    ).toBe("postgresql://vertex_semantic_reader:x@127.0.0.1:55582/db");
    const error = captureValidationError({
      ...validCoreEnv(),
      SEMANTIC_DATABASE_URL: "https://example.com",
    });
    expect(error.message).toContain(
      "SEMANTIC_DATABASE_URL must be a PostgreSQL URL"
    );
  });

  it.each([
    ["postgresql://postgres:x@127.0.0.1:5433/db", "authenticate as"],
    ["postgresql://127.0.0.1:5433/db", "authenticate as"],
    ["postgresql://%E0:x@127.0.0.1:5433/db", "authenticate as"],
    [
      "postgresql://vertex_semantic_reader@127.0.0.1:5433/db?user=postgres",
      "must not carry user or password query parameters",
    ],
    [
      "postgresql://vertex_semantic_reader@127.0.0.1:5433/db?password=x",
      "must not carry user or password query parameters",
    ],
  ])("rejects SEMANTIC_DATABASE_URL %s", (value, message) => {
    const result = serverEnvSchema.safeParse({
      ...validCoreEnv(),
      SEMANTIC_DATABASE_URL: value,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        message: expect.stringContaining(message),
        path: ["SEMANTIC_DATABASE_URL"],
      }),
    ]);
  });

  it("reports only the PostgreSQL shape error for an unparseable SEMANTIC_DATABASE_URL", () => {
    const result = serverEnvSchema.safeParse({
      ...validCoreEnv(),
      SEMANTIC_DATABASE_URL: "not a url",
    });
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      "SEMANTIC_DATABASE_URL must be a PostgreSQL URL",
      "SEMANTIC_DATABASE_URL must authenticate as vertex_semantic_reader",
    ]);
  });

  it("accepts a local SEMANTIC_DATABASE_URL beside a local DATABASE_URL in development (QuantVPS)", () => {
    const env = parseServerEnv({
      ...validCoreEnv(),
      APP_ENV: "development",
      DATABASE_URL: "postgresql://vertex:x@127.0.0.1:5433/vertex",
      SEMANTIC_DATABASE_URL:
        "postgresql://vertex_semantic_reader:x@127.0.0.1:5433/vertex",
    });
    expect(env.SEMANTIC_DATABASE_URL).toBe(
      "postgresql://vertex_semantic_reader:x@127.0.0.1:5433/vertex"
    );
  });

  describe("production SEMANTIC_DATABASE_URL endpoint", () => {
    const reader = (host: string, query = "?sslmode=verify-full") =>
      `postgresql://vertex_semantic_reader:x@${host}/darkfactory${query}`;
    const semanticIssues = (overrides: Record<string, string>) => {
      const result = serverEnvSchema.safeParse({
        ...productionEnv(),
        ...overrides,
      });
      return result.success
        ? []
        : result.error.issues.filter(
            (issue) => issue.path[0] === "SEMANTIC_DATABASE_URL"
          );
    };

    it("accepts an allowed verified host", () => {
      expect(
        semanticIssues({
          SEMANTIC_DATABASE_URL: reader("database.pg.psdb.cloud:6432"),
        })
      ).toEqual([]);
      expect(
        semanticIssues({
          DATABASE_PROVIDER: "postgres",
          SEMANTIC_DATABASE_URL: reader("db.example.com:5432"),
        })
      ).toEqual([]);
    });

    it.each([
      ["a local host", { SEMANTIC_DATABASE_URL: reader("127.0.0.1:6432") }],
      [
        "a host outside the allow-list",
        {
          DATABASE_PROVIDER: "postgres",
          SEMANTIC_DATABASE_URL: reader("other.example.com:5432"),
        },
      ],
      [
        "missing TLS verification",
        {
          SEMANTIC_DATABASE_URL: reader(
            "database.pg.psdb.cloud:6432",
            "?sslmode=require"
          ),
        },
      ],
      [
        "hyperdrive with a non-allowed host",
        {
          DATABASE_PROVIDER: "hyperdrive",
          DATABASE_URL: "",
          SEMANTIC_DATABASE_URL: reader("other.example.com:5432"),
        },
      ],
    ])("rejects %s", (_label, overrides) => {
      const issues = semanticIssues(overrides);
      expect(issues).toHaveLength(1);
      expect(issues[0]?.message).toContain("SEMANTIC_DATABASE_URL");
    });

    it("validates hyperdrive deployments against the postgres profile", () => {
      expect(
        semanticIssues({
          DATABASE_PROVIDER: "hyperdrive",
          DATABASE_URL: "",
          SEMANTIC_DATABASE_URL: reader("db.example.com:5432"),
        })
      ).toEqual([]);
    });

    it("does not convert unexpected validator failures", () => {
      const unexpected = new Error("unexpected semantic validator failure");
      const original = database.validateRequestDatabaseEndpoint;
      const validate = vi
        .spyOn(database, "validateRequestDatabaseEndpoint")
        .mockImplementation((configuration) => {
          if (
            configuration.connectionString?.includes("vertex_semantic_reader")
          )
            throw unexpected;
          return original(configuration);
        });
      try {
        expect(() =>
          parseServerEnv({
            ...productionEnv(),
            SEMANTIC_DATABASE_URL: reader("database.pg.psdb.cloud:6432"),
          })
        ).toThrow(unexpected);
      } finally {
        validate.mockRestore();
      }
    });
  });

  it("defaults the backtest runs engine to typescript and accepts nautilus", () => {
    expect(parseServerEnv(validCoreEnv()).VERTEX_BACKTEST_RUNS_ENGINE).toBe(
      "typescript"
    );
    expect(
      parseServerEnv({ ...validCoreEnv(), VERTEX_BACKTEST_RUNS_ENGINE: " " })
        .VERTEX_BACKTEST_RUNS_ENGINE
    ).toBe("typescript");
    expect(
      parseServerEnv({
        ...validCoreEnv(),
        VERTEX_BACKTEST_RUNS_ENGINE: "nautilus",
      }).VERTEX_BACKTEST_RUNS_ENGINE
    ).toBe("nautilus");
    const error = captureValidationError({
      ...validCoreEnv(),
      VERTEX_BACKTEST_RUNS_ENGINE: "python",
    });
    expect(
      error.issues.some(({ path }) => path === "VERTEX_BACKTEST_RUNS_ENGINE")
    ).toBe(true);
  });

  it("parses VERTEX_AGENT_VIEWER_EMAILS and refuses overlap with operators", () => {
    expect(
      parseServerEnv({
        ...validCoreEnv(),
        VERTEX_AGENT_VIEWER_EMAILS: "Viewer@Domain.test",
      }).VERTEX_AGENT_VIEWER_EMAILS
    ).toEqual(["viewer@domain.test"]);
    expect(parseServerEnv(validCoreEnv()).VERTEX_AGENT_VIEWER_EMAILS).toEqual(
      []
    );
    const overlap = captureValidationError({
      ...validCoreEnv(),
      VERTEX_AGENT_VIEWER_EMAILS: "OP@domain.test",
      VERTEX_OPERATOR_EMAILS: "op@domain.test",
    });
    expect(
      overlap.issues.some(({ path }) => path === "VERTEX_AGENT_VIEWER_EMAILS")
    ).toBe(true);
    const invalid = captureValidationError({
      ...validCoreEnv(),
      VERTEX_AGENT_VIEWER_EMAILS: "not-an-email",
    });
    return expect(
      invalid.issues.some(({ path }) => path === "VERTEX_AGENT_VIEWER_EMAILS")
    ).toBe(true);
  });

  it.each(["disabled", "unknown", "incompatible"])(
    "retains explicit runtime state %s without enabling providers",
    (runtimeState) => {
      const env = parseServerEnv({
        ...validCoreEnv(),
        QUANT_RUNTIME_STATE: runtimeState,
        QUANT_VPS_API_TOKEN: "fictional-token",
        QUANT_VPS_API_URL: "https://quant.example.test",
      });
      expect(env.QUANT_RUNTIME_STATE).toBe(runtimeState);
      expect(env.VERTEX_ORDER_SUBMISSION).toBe("disabled");
      return expect(getProviderCapabilities(env).ai).toBe(false);
    }
  );

  it("keeps configured provider names and local corpus paths out of client output", () => {
    const env = parseServerEnv({
      ...validCoreEnv(),
      AGNO_API_TOKEN: "fictional-research-token",
      FINANCIAL_DATASETS_API_KEY: "fictional-financial-data-key",
      IBKR_ACCOUNT_ID: "fictional-paper-account",
      JEV_API_TOKEN: "fictional-browser-token",
      LSE_API_BASE_URL: "https://download.londonstrategicedge.com",
      LSE_API_KEY: "fictional-lse-data-key",
      NTFY_TOPIC: "fictional-private-topic",
      QUANT_VPS_API_TOKEN: "",
      QUANTDATA_API_KEY: "fictional-market-key",
      RESEARCH_CORPUS_ROOT: "/private/example/corpora",
      SSRN_CORPUS_PATH: "/private/example/papers",
    });
    expect(env.QUANTDATA_API_KEY).toBe("fictional-market-key");
    expect(env.LSE_API_BASE_URL).toBe(
      "https://download.londonstrategicedge.com"
    );
    expect(env.LSE_API_KEY).toBe("fictional-lse-data-key");
    expect(env.QUANT_VPS_API_TOKEN).toBeUndefined();
    expect(Object.keys(toClientEnv(env))).toEqual([
      "APP_ENV",
      "APP_URL",
      "APP_NAME",
    ]);
    return expect(JSON.stringify(toClientEnv(env))).not.toMatch(
      /fictional|private/
    );
  });
  it("rejects insecure LSE_API_BASE_URL or malformed LSE_API_KEY", () => {
    const httpError = captureValidationError({
      ...validCoreEnv(),
      LSE_API_BASE_URL: "http://download.londonstrategicedge.com",
    });
    expect(httpError.issues.some((i) => i.message.includes("HTTPS"))).toBe(
      true
    );
    const credsError = captureValidationError({
      ...validCoreEnv(),
      LSE_API_BASE_URL: "https://user:pass@download.londonstrategicedge.com",
    });
    expect(
      credsError.issues.some((i) => i.message.includes("credentials"))
    ).toBe(true);
    const keySpaceError = captureValidationError({
      ...validCoreEnv(),
      LSE_API_KEY: "bad key with spaces",
    });
    expect(
      keySpaceError.issues.some((i) => i.message.includes("printable ASCII"))
    ).toBe(true);
    const shortKeyError = captureValidationError({
      ...validCoreEnv(),
      LSE_API_KEY: "short",
    });
    expect(
      shortKeyError.issues.some((i) => i.message.includes("at least 8"))
    ).toBe(true);
  });

  it("requires every R2 key when storage is enabled", () => {
    const error = captureValidationError({
      ...validCoreEnv(),
      R2_BUCKET: "vertex-artifacts",
      STORAGE_ENABLED: "true",
    });
    expect(error.issues.map(({ path }) => path)).toEqual([
      "R2_ACCOUNT_ID",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
    ]);
    return expect(error.message).not.toContain("vertex-artifacts");
  });

  it.each([
    [
      "an invalid allow-list entry",
      { DATABASE_ALLOWED_HOSTS: "*.example.com" },
      "DATABASE_ALLOWED_HOSTS",
    ],
    [
      "a production postgres host outside the allow-list",
      {
        APP_ENV: "production",
        APP_URL: "https://vertex.example.test",
        BETTER_AUTH_URL: "https://vertex.example.test",
        DATABASE_URL:
          "postgresql://other.example.com:5432/vertex?sslmode=verify-full",
        EMAIL_PROVIDER: "disabled",
        EMAIL_TRANSPORT: "disabled",
      },
      "DATABASE_URL",
    ],
  ])("rejects %s", (_label, overrides, path) => {
    const error = captureValidationError({ ...validCoreEnv(), ...overrides });
    return expect(error.issues.some((issue) => issue.path === path)).toBe(true);
  });

  it("reports every missing core database and authentication variable", () => {
    const error = captureValidationError({});

    expect(error.message).toContain("DATABASE_URL");
    expect(error.message).toContain("BETTER_AUTH_SECRET");
    expect(error.message).toContain("CONTACT_THROTTLE_SECRET");
    return expect(error.issues.map(({ path }) => path)).toEqual([
      "BETTER_AUTH_SECRET",
      "CONTACT_THROTTLE_SECRET",
      "DATABASE_URL",
    ]);
  });

  it("reports a non-object environment at the stable root path", () => {
    const error = captureValidationError(null as never);

    expect(error.issues).toHaveLength(1);
    return expect(error.issues[0]?.path).toBe("environment");
  });

  it("rejects invalid core values without echoing their contents", () => {
    const invalidDatabaseUrl = "https://database.invalid/darkfactory";
    const shortAuthSecret = "s".repeat(8);
    const shortContactSecret = "c".repeat(8);
    const error = captureValidationError({
      BETTER_AUTH_SECRET: shortAuthSecret,
      CONTACT_THROTTLE_SECRET: shortContactSecret,
      DATABASE_URL: invalidDatabaseUrl,
    });

    expect(error.message).toContain("DATABASE_URL must be a PostgreSQL URL");
    expect(error.message).toContain(
      "BETTER_AUTH_SECRET must contain at least 32 characters"
    );
    expect(error.message).toContain(
      "CONTACT_THROTTLE_SECRET must contain at least 32 characters"
    );
    expect(error.message).not.toContain(invalidDatabaseUrl);
    expect(error.message).not.toContain(shortAuthSecret);
    return expect(error.message).not.toContain(shortContactSecret);
  });

  it("applies typed core defaults", () => {
    const env = parseServerEnv(validCoreEnv());

    expect(env).toMatchObject({
      AI_PROVIDER: "groq",
      ANALYTICS_PROVIDER: "posthog",
      APP_ENV: "development",
      APP_NAME: "Vertex Research",
      APP_URL: CANONICAL_APP_URL,
      BETTER_AUTH_URL: CANONICAL_APP_URL,
      DATABASE_PROVIDER: "postgres",
      EMAIL_FROM: "Vertex Research <noreply@domain.test>",
      EMAIL_PROVIDER: "resend",
      EMAIL_TRANSPORT: "preview",
      OTEL_ENABLED: true,
      OTEL_SERVICE_NAME: "darkfactory-web",
    });
    return expect(typeof env.OTEL_ENABLED).toBe("boolean");
  });

  it("parses an optional bounded contact recipient and treats an empty value as disabled", () => {
    expect(
      parseServerEnv({
        ...validCoreEnv(),
        CONTACT_EMAIL_TO: "  support@example.test  ",
      }).CONTACT_EMAIL_TO
    ).toBe("support@example.test");
    return expect(
      parseServerEnv({
        ...validCoreEnv(),
        CONTACT_EMAIL_TO: "  ",
      }).CONTACT_EMAIL_TO
    ).toBeUndefined();
  });

  it.each([
    { label: "a malformed contact recipient", value: "not-an-email" },
    {
      label: "a contact recipient with injected headers",
      value: "support@example.test\r\nBcc: attacker@example.test",
    },
    {
      label: "an oversized contact recipient",
      value: `${"a".repeat(245)}@test.test`,
    },
  ])("rejects $label without echoing its value", ({ value }) => {
    const error = captureValidationError({
      ...validCoreEnv(),
      CONTACT_EMAIL_TO: value,
    });

    expect(error.issues).toContainEqual({
      message:
        "CONTACT_EMAIL_TO must be a valid email address of at most 254 characters",
      path: "CONTACT_EMAIL_TO",
    });
    return expect(error.message).not.toContain(value);
  });

  it("accepts a mailbox or display mailbox sender and rejects header injection", () => {
    expect(
      parseServerEnv({
        ...validCoreEnv(),
        EMAIL_FROM: "DarkFactory Support <support@example.test>",
      }).EMAIL_FROM
    ).toBe("DarkFactory Support <support@example.test>");
    expect(
      parseServerEnv({
        ...validCoreEnv(),
        EMAIL_FROM: "support@example.test",
      }).EMAIL_FROM
    ).toBe("support@example.test");

    const injected =
      "DarkFactory <support@example.test>\r\nBcc: victim@example.test";
    const error = captureValidationError({
      ...validCoreEnv(),
      EMAIL_FROM: injected,
    });
    expect(error.issues).toContainEqual({
      message: "EMAIL_FROM must be a header-safe mailbox or display mailbox",
      path: "EMAIL_FROM",
    });
    return expect(error.message).not.toContain(injected);
  });

  it.each([
    ["an oversized sender", "x".repeat(401)],
    ["a sender without a mailbox", "DarkFactory Support"],
    ["an empty display name", "<support@example.test>"],
    ["an oversized display name", `${"x".repeat(101)} <support@example.test>`],
    ["an invalid display mailbox", "DarkFactory Support <invalid>"],
  ])("rejects $0 without reflecting it", (_label, value) => {
    const error = captureValidationError({
      ...validCoreEnv(),
      EMAIL_FROM: value,
    });

    expect(error.issues).toContainEqual({
      message: "EMAIL_FROM must be a header-safe mailbox or display mailbox",
      path: "EMAIL_FROM",
    });
    return expect(error.message).not.toContain(value);
  });

  it.each([
    ["a malformed URL", "not a URL"],
    ["a PostgreSQL URL without a host", "postgresql:///darkfactory"],
  ])("rejects DATABASE_URL with $0", (_label, value) => {
    const error = captureValidationError({
      ...validCoreEnv(),
      DATABASE_URL: value,
    });

    expect(error.issues).toContainEqual({
      message: "DATABASE_URL must be a PostgreSQL URL",
      path: "DATABASE_URL",
    });
    return expect(error.message).not.toContain(value);
  });

  it.each(["APP_URL", "BETTER_AUTH_URL"] as const)(
    "redacts a malformed credential-bearing %s",
    (name) => {
      const malformedUrl = "https://private-user:private-password@[invalid";
      const error = captureValidationError({
        ...validCoreEnv(),
        APP_ENV: "production",
        APP_URL: "https://app.darkfactory.example",
        BETTER_AUTH_URL: "https://app.darkfactory.example",
        EMAIL_TRANSPORT: "resend",
        RESEND_API_KEY: "r".repeat(32),
        [name]: malformedUrl,
      });

      expect(error.issues).toContainEqual({
        message: `${name} must be a valid URL`,
        path: name,
      });
      expect(error.message).not.toContain(malformedUrl);
      return expect(JSON.stringify(error.issues)).not.toContain(
        "private-password"
      );
    }
  );
  it("normalizes explicit booleans and rejects unsupported spellings", () => {
    expect(
      parseServerEnv({ ...validCoreEnv(), OTEL_ENABLED: " FALSE " })
        .OTEL_ENABLED
    ).toBe(false);
    expect(
      parseServerEnv({ ...validCoreEnv(), OTEL_ENABLED: "True" }).OTEL_ENABLED
    ).toBe(true);

    return expect(
      captureValidationError({
        ...validCoreEnv(),
        OTEL_ENABLED: "enabled",
      }).issues
    ).toContainEqual({
      message: "OTEL_ENABLED must be true or false",
      path: "OTEL_ENABLED",
    });
  });

  it("requires HTTPS before applying clean-origin validation", () =>
    expect(
      captureValidationError({
        ...validCoreEnv(),
        APP_URL: "http://app.domain.test",
        BETTER_AUTH_URL: "http://app.domain.test",
      }).issues
    ).toContainEqual({
      message: "APP_URL must use HTTPS",
      path: "APP_URL",
    }));
  it("keeps provider capabilities disabled when required variables are absent", () => {
    const env = parseServerEnv({
      ...validCoreEnv(),
      GROQ_API_KEY: "g".repeat(32),
      POSTHOG_KEY: "p".repeat(32),
    });

    expect(getProviderCapabilities(env)).toEqual({
      ai: false,
      analytics: false,
      emailDelivery: false,
      telemetryExport: false,
    });
    expect(env.GROQ_MODEL).toBeUndefined();
    expect(env.POSTHOG_HOST).toBeUndefined();
    return expect(env.RESEND_API_KEY).toBeUndefined();
  });

  it("parses disabled production email without a Resend key and reports delivery unavailable", () => {
    const env = parseServerEnv({
      ...validCoreEnv(),
      APP_ENV: "production",
      APP_URL: "https://staging.darkfactory.test",
      BETTER_AUTH_URL: "https://staging.darkfactory.test",
      EMAIL_FROM: "DarkFactory Staging <noreply@darkfactory.test>",
      EMAIL_PROVIDER: "disabled",
      EMAIL_TRANSPORT: "disabled",
    });

    expect(env.RESEND_API_KEY).toBeUndefined();
    return expect(getProviderCapabilities(env).emailDelivery).toBe(false);
  });

  it.each([
    {
      label: "disabled provider with an enabled transport",
      overrides: {
        EMAIL_PROVIDER: "disabled",
        EMAIL_TRANSPORT: "resend",
        RESEND_API_KEY: "r".repeat(32),
      },
    },
    {
      label: "enabled provider with the disabled transport",
      overrides: {
        EMAIL_PROVIDER: "resend",
        EMAIL_TRANSPORT: "disabled",
      },
    },
  ])("rejects $label", ({ overrides }) => {
    const error = captureValidationError({
      ...validCoreEnv(),
      ...overrides,
    });

    return expect(error.issues).toContainEqual({
      message: "EMAIL_PROVIDER and EMAIL_TRANSPORT must be disabled together",
      path: "EMAIL_TRANSPORT",
    });
  });

  it("enables provider capabilities only after complete configuration", () => {
    const env = parseServerEnv({
      ...validCoreEnv(),
      EMAIL_TRANSPORT: "resend",
      GROQ_API_KEY: "g".repeat(32),
      GROQ_MODEL: "provider-model",
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://telemetry.invalid/v1/traces",
      POSTHOG_HOST: "https://analytics.invalid",
      POSTHOG_KEY: "p".repeat(32),
      RESEND_API_KEY: "r".repeat(32),
    });

    return expect(getProviderCapabilities(env)).toEqual({
      ai: true,
      analytics: true,
      emailDelivery: true,
      telemetryExport: true,
    });
  });

  it("evaluates short-circuit capability operands without enabling partial providers", () => {
    const env = parseServerEnv(validCoreEnv());
    expect(getProviderCapabilities(env)).toEqual({
      ai: false,
      analytics: false,
      emailDelivery: false,
      telemetryExport: false,
    });

    const incompleteRuntimeEnv = {
      ...env,
      GROQ_MODEL: "configured-model",
      OTEL_ENABLED: false,
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://telemetry.invalid/v1/traces",
      POSTHOG_HOST: "https://analytics.invalid",
      RESEND_API_KEY: "r".repeat(32),
    };
    return expect(getProviderCapabilities(incompleteRuntimeEnv)).toEqual({
      ai: false,
      analytics: false,
      emailDelivery: false,
      telemetryExport: false,
    });
  });

  it.each([
    {
      label: "an APP_URL with a trailing slash",
      message: "APP_URL must not have a trailing slash",
      overrides: { APP_URL: `${CANONICAL_APP_URL}/` },
      path: "APP_URL",
    },
    {
      label: "a BETTER_AUTH_URL with a trailing slash",
      message: "BETTER_AUTH_URL must not have a trailing slash",
      overrides: { BETTER_AUTH_URL: `${CANONICAL_APP_URL}/` },
      path: "BETTER_AUTH_URL",
    },
    {
      label: "an authentication URL that differs from the application URL",
      message: "BETTER_AUTH_URL must match APP_URL",
      overrides: {
        BETTER_AUTH_URL: "https://auth.darkfactory.localhost",
      },
      path: "BETTER_AUTH_URL",
    },
    {
      label: "an APP_URL with a path",
      message: "APP_URL must be a clean HTTPS origin",
      overrides: { APP_URL: `${CANONICAL_APP_URL}/callback` },
      path: "APP_URL",
    },
    {
      label: "an authentication URL with a query",
      message: "BETTER_AUTH_URL must be a clean HTTPS origin",
      overrides: {
        APP_URL: `${CANONICAL_APP_URL}?return=dashboard`,
        BETTER_AUTH_URL: `${CANONICAL_APP_URL}?return=dashboard`,
      },
      path: "BETTER_AUTH_URL",
    },
    {
      label: "remote email without its provider key",
      message: "RESEND_API_KEY is required when EMAIL_TRANSPORT is resend",
      overrides: { EMAIL_TRANSPORT: "resend" },
      path: "RESEND_API_KEY",
    },
    {
      label: "the preview email transport in production",
      message: "EMAIL_TRANSPORT cannot use preview in production",
      overrides: { APP_ENV: "production" },
      path: "EMAIL_TRANSPORT",
    },
  ])("rejects $label", ({ overrides, path, message }) => {
    const error = captureValidationError({
      ...validCoreEnv(),
      ...overrides,
    });

    return expect(error.issues).toContainEqual({ message, path });
  });

  it.each([
    "https://darkfactory.localhost",
    "https://localhost",
    "https://127.0.0.1",
    "https://127.10.20.30",
    "https://0.0.0.0",
    "https://[::1]",
    "https://[::]",
    "https://localhost.",
    "https://app.darkfactory.localhost.",
    "https://[::ffff:127.0.0.1]",
    "https://169.254.169.254",
    "https://[fe80::1]",
  ])("rejects the local production origin %s", (applicationUrl) => {
    const error = captureValidationError({
      ...validCoreEnv(),
      APP_ENV: "production",
      APP_URL: applicationUrl,
      BETTER_AUTH_URL: applicationUrl,
      EMAIL_TRANSPORT: "resend",
      RESEND_API_KEY: "r".repeat(32),
    });

    return expect(error.issues).toContainEqual({
      message: "APP_URL cannot use a local origin in production",
      path: "APP_URL",
    });
  });

  it.each([
    "postgresql://database.example/darkfactory",
    "postgresql://database.example/darkfactory?sslmode=disable",
    "postgresql://database.example/darkfactory?sslmode=require",
    "postgresql://database.example/darkfactory?sslmode=no-verify",
    "postgresql://database.example/darkfactory?sslmode=verify-ca",
    "postgresql://database.example/darkfactory?sslmode=verify-full&sslmode=disable",
  ])(
    "rejects production DATABASE_URL without verified TLS: %s",
    (databaseUrl) => {
      const applicationUrl = "https://app.darkfactory.example";
      const error = captureValidationError({
        ...validCoreEnv(),
        APP_ENV: "production",
        APP_URL: applicationUrl,
        BETTER_AUTH_URL: applicationUrl,
        DATABASE_URL: databaseUrl,
        EMAIL_TRANSPORT: "resend",
        RESEND_API_KEY: "r".repeat(32),
      });

      return expect(error.issues).toContainEqual({
        message: "DATABASE_URL must use sslmode=verify-full in production",
        path: "DATABASE_URL",
      });
    }
  );

  it("requires the PlanetScale provider-managed PgBouncer endpoint in production", () => {
    const applicationUrl = "https://app.darkfactory.example";
    const directDatabaseUrl =
      "postgresql://private-user:private-password@database.pg.psdb.cloud:5432/darkfactory?sslmode=verify-full";
    const error = captureValidationError({
      ...validCoreEnv(),
      APP_ENV: "production",
      APP_URL: applicationUrl,
      BETTER_AUTH_URL: applicationUrl,
      DATABASE_PROVIDER: "planetscale",
      DATABASE_URL: directDatabaseUrl,
      EMAIL_TRANSPORT: "resend",
      RESEND_API_KEY: "r".repeat(32),
    });

    expect(error.issues).toContainEqual({
      message: expect.stringMatching(/PgBouncer endpoint on port 6432/),
      path: "DATABASE_URL",
    });
    expect(error.message).not.toContain(directDatabaseUrl);
    return expect(error.message).not.toContain("private-password");
  });

  it.each([
    {
      issue: undefined,
      label: "hyperdrive without DATABASE_URL in production",
      overrides: {
        APP_ENV: "production",
        DATABASE_PROVIDER: "hyperdrive",
        DATABASE_URL: undefined,
      },
    },
    {
      issue: undefined,
      label: "hyperdrive with a blank DATABASE_URL in production",
      overrides: {
        APP_ENV: "production",
        DATABASE_PROVIDER: "hyperdrive",
        DATABASE_URL: "  ",
      },
    },
    {
      issue: undefined,
      label: "hyperdrive without DATABASE_URL in development",
      overrides: { DATABASE_PROVIDER: "hyperdrive", DATABASE_URL: undefined },
    },
    {
      issue: undefined,
      label: "a remote verified postgres host in production",
      overrides: {
        APP_ENV: "production",
        DATABASE_URL:
          "postgresql://db.example.com:5432/darkfactory?sslmode=verify-full",
      },
    },
    {
      issue:
        "DATABASE_URL must be absent in production when DATABASE_PROVIDER=hyperdrive; the HYPERDRIVE binding supplies the connection",
      label: "hyperdrive beside a direct DATABASE_URL in production",
      overrides: {
        APP_ENV: "production",
        DATABASE_PROVIDER: "hyperdrive",
        DATABASE_URL:
          "postgresql://db.example.com:5432/darkfactory?sslmode=verify-full",
      },
    },
    {
      issue:
        "Production postgres DATABASE_URL must use a non-local host; loopback, *.localhost, unspecified and link-local addresses are rejected",
      label: "a loopback postgres host in production",
      overrides: {
        APP_ENV: "production",
        DATABASE_URL: "postgresql://127.1:5432/darkfactory?sslmode=verify-full",
      },
    },
    {
      issue: "DATABASE_URL is required",
      label: "postgres without DATABASE_URL",
      overrides: { DATABASE_PROVIDER: "postgres", DATABASE_URL: undefined },
    },
    {
      issue: "DATABASE_URL is required",
      label: "planetscale with a blank DATABASE_URL",
      overrides: { DATABASE_PROVIDER: "planetscale", DATABASE_URL: " " },
    },
  ])("applies the database profile to $label", ({ overrides, issue }) => {
    const applicationUrl = "https://app.darkfactory.example";
    const source = {
      ...validCoreEnv(),
      APP_URL: applicationUrl,
      BETTER_AUTH_URL: applicationUrl,
      EMAIL_TRANSPORT: "resend",
      RESEND_API_KEY: "r".repeat(32),
      ...overrides,
    };
    if (issue === undefined) {
      return expect(() => parseServerEnv(source)).not.toThrow();
    }
    return expect(captureValidationError(source).issues).toEqual([
      { message: issue, path: "DATABASE_URL" },
    ]);
  });

  it("does not convert unexpected database endpoint validator failures", () => {
    const applicationUrl = "https://app.darkfactory.example";
    const unexpected = new Error("unexpected endpoint validator failure");
    const validate = vi
      .spyOn(database, "validateRequestDatabaseEndpoint")
      .mockImplementationOnce(() => {
        throw unexpected;
      });
    try {
      return expect(() =>
        parseServerEnv({
          ...validCoreEnv(),
          APP_ENV: "production",
          APP_URL: applicationUrl,
          BETTER_AUTH_URL: applicationUrl,
          EMAIL_TRANSPORT: "resend",
          RESEND_API_KEY: "r".repeat(32),
        })
      ).toThrow(unexpected);
    } finally {
      validate.mockRestore();
    }
  });

  it("redacts a malformed credential-bearing production database URL", () => {
    const malformedDatabaseUrl =
      "postgresql://private-user:private-password@[invalid";
    const applicationUrl = "https://app.darkfactory.example";
    const error = captureValidationError({
      ...validCoreEnv(),
      APP_ENV: "production",
      APP_URL: applicationUrl,
      BETTER_AUTH_URL: applicationUrl,
      DATABASE_URL: malformedDatabaseUrl,
      EMAIL_TRANSPORT: "resend",
      RESEND_API_KEY: "r".repeat(32),
    });

    expect(error.issues).toContainEqual({
      message: "DATABASE_URL must be a PostgreSQL URL",
      path: "DATABASE_URL",
    });
    expect(error.message).not.toContain(malformedDatabaseUrl);
    return expect(JSON.stringify(error.issues)).not.toContain(
      "private-password"
    );
  });

  return it("accepts a complete production configuration", () => {
    const applicationUrl = "https://app.darkfactory.example";
    const env = parseServerEnv({
      ...validCoreEnv(),
      APP_ENV: "production",
      APP_URL: applicationUrl,
      BETTER_AUTH_URL: applicationUrl,
      EMAIL_TRANSPORT: "resend",
      RESEND_API_KEY: "r".repeat(32),
    });

    expect(env.APP_URL).toBe(applicationUrl);
    return expect(getProviderCapabilities(env).emailDelivery).toBe(true);
  });
});

describe("toClientEnv", () =>
  it("returns an explicit public allowlist and redacts every server secret", () => {
    const databaseUrl = "postgresql://localhost/darkfactory_test";
    const authSecret = "a".repeat(32);
    const providerSecret = "g".repeat(32);
    const env = parseServerEnv({
      BETTER_AUTH_SECRET: authSecret,
      CONTACT_THROTTLE_SECRET: "c".repeat(32),
      DATABASE_URL: databaseUrl,
      GROQ_API_KEY: providerSecret,
      GROQ_MODEL: "provider-model",
    });

    const clientEnv = toClientEnv(env);
    const serializedClientEnv = JSON.stringify(clientEnv);

    expect(clientEnv).toEqual({
      APP_ENV: "development",
      APP_NAME: "Vertex Research",
      APP_URL: CANONICAL_APP_URL,
    });
    expect(Object.keys(clientEnv)).toEqual(["APP_ENV", "APP_URL", "APP_NAME"]);
    expect(serializedClientEnv).not.toContain(databaseUrl);
    expect(serializedClientEnv).not.toContain(authSecret);
    expect(serializedClientEnv).not.toContain(providerSecret);
    expect(clientEnv).not.toHaveProperty("DATABASE_URL");
    expect(clientEnv).not.toHaveProperty("BETTER_AUTH_SECRET");
    return expect(clientEnv).not.toHaveProperty("GROQ_API_KEY");
  }));

describe("plain-HTTP localhost app origin", () => {
  const appUrlIssues = (
    APP_ENV: string,
    APP_URL: string
  ): readonly string[] => {
    try {
      parseServerEnv({
        ...validCoreEnv(),
        APP_ENV,
        APP_URL,
        BETTER_AUTH_URL: APP_URL,
      });
      return [];
    } catch (error) {
      if (!(error instanceof EnvironmentValidationError)) throw error;
      return error.issues
        .filter(
          (issue) =>
            issue.path === "APP_URL" || issue.path === "BETTER_AUTH_URL"
        )
        .map((issue) => `${issue.path}: ${issue.message}`);
    }
  };

  it("accepts http://*.localhost without a port in development", () =>
    expect(appUrlIssues("development", "http://vertex.localhost")).toEqual([]));

  it("rejects http://*.localhost outside development", () => {
    for (const environment of ["test", "production"]) {
      expect(appUrlIssues(environment, "http://vertex.localhost")).toContain(
        "APP_URL: APP_URL may use http://*.localhost only in development"
      );
    }
  });

  it("rejects other plain-HTTP origins in development", () => {
    for (const value of [
      "http://vertex.example",
      "http://vertex.localhost:3450",
    ]) {
      expect(appUrlIssues("development", value).length).toBeGreaterThan(0);
    }
  });
});

describe("development email capture", () => {
  const captureKey = Buffer.alloc(32, 7).toString("base64url");
  const captureEnv = (
    overrides: Record<string, string>
  ): Record<string, string> => ({
    ...validCoreEnv(),
    DEV_EMAIL_PREVIEW_ENDPOINT: "http://127.0.0.1:43123/v1/capture",
    DEV_EMAIL_PREVIEW_KEY: captureKey,
    ...overrides,
  });

  it("accepts an exact loopback capture URL and canonical key in development", () => {
    const env = parseServerEnv(captureEnv({}));
    return expect(env.DEV_EMAIL_PREVIEW_ENDPOINT).toBe(
      "http://127.0.0.1:43123/v1/capture"
    );
  });

  it.each([
    ["outside development", { APP_ENV: "test" }, "DEV_EMAIL_PREVIEW_ENDPOINT"],
    [
      "a non-preview transport",
      { EMAIL_PROVIDER: "disabled", EMAIL_TRANSPORT: "disabled" },
      "DEV_EMAIL_PREVIEW_ENDPOINT",
    ],
    [
      "a non-loopback capture host",
      { DEV_EMAIL_PREVIEW_ENDPOINT: "http://10.0.0.1:43123/v1/capture" },
      "DEV_EMAIL_PREVIEW_ENDPOINT",
    ],
    [
      "a non-canonical capture URL",
      { DEV_EMAIL_PREVIEW_ENDPOINT: "http://127.0.0.1:043123/v1/capture" },
      "DEV_EMAIL_PREVIEW_ENDPOINT",
    ],
    [
      "a short capture key",
      { DEV_EMAIL_PREVIEW_KEY: "short" },
      "DEV_EMAIL_PREVIEW_KEY",
    ],
  ])("rejects %s", (_label, overrides, path) => {
    const error = captureValidationError(captureEnv(overrides));
    expect(error.issues.some((issue) => issue.path === path)).toBe(true);
    return expect(error.message).not.toContain(captureKey);
  });
});

describe("AUTH_SECOND_FACTOR and AUTH_SIGN_UP", () => {
  it("defaults AUTH_SECOND_FACTOR to enforced and AUTH_SIGN_UP to closed", () => {
    const env = parseServerEnv(validCoreEnv());
    expect(env.AUTH_SECOND_FACTOR).toBe("enforced");
    expect(env.AUTH_SIGN_UP).toBe("closed");
  });

  it("accepts off and open on a local development origin when order submission is disabled", () => {
    const env = parseServerEnv({
      ...validCoreEnv(),
      AUTH_SECOND_FACTOR: "off",
      AUTH_SIGN_UP: "open",
      VERTEX_ORDER_SUBMISSION: "disabled",
    });
    expect(env.AUTH_SECOND_FACTOR).toBe("off");
    expect(env.AUTH_SIGN_UP).toBe("open");
  });

  it("rejects AUTH_SECOND_FACTOR=off when VERTEX_ORDER_SUBMISSION is enabled", () => {
    const error = captureValidationError({
      ...validCoreEnv(),
      AUTH_SECOND_FACTOR: "off",
      VERTEX_ORDER_SUBMISSION: "enabled",
    });
    expect(
      error.issues.some((issue) => issue.path === "AUTH_SECOND_FACTOR")
    ).toBe(true);
  });

  it("rejects AUTH_SECOND_FACTOR=off and AUTH_SIGN_UP=open on a non-local APP_URL even in development", () => {
    const error = captureValidationError({
      ...validCoreEnv(),
      APP_ENV: "development",
      APP_URL: "https://vertex.example.test",
      BETTER_AUTH_URL: "https://vertex.example.test",
      AUTH_SECOND_FACTOR: "off",
      AUTH_SIGN_UP: "open",
    });
    expect(
      error.issues.some((issue) => issue.path === "AUTH_SECOND_FACTOR")
    ).toBe(true);
    expect(error.issues.some((issue) => issue.path === "AUTH_SIGN_UP")).toBe(
      true
    );
  });

  it("accepts AUTH_SIGN_UP=guest on non-local and production APP_URL while keeping open rejected", () => {
    const env = parseServerEnv({
      ...validCoreEnv(),
      APP_ENV: "production",
      APP_URL: "https://vertex.example.test",
      AUTH_SECOND_FACTOR: "enforced",
      AUTH_SIGN_UP: "guest",
      BETTER_AUTH_SECRET:
        "prod-better-auth-secret-0123456789abcdefghijklmnopqrstuvwxyz",
      BETTER_AUTH_URL: "https://vertex.example.test",
      CONTACT_THROTTLE_SECRET:
        "prod-contact-throttle-secret-0123456789abcdefghijklmnopqrstuv",
      DATABASE_ALLOWED_HOSTS: "us-east.pg.psdb.cloud",
      DATABASE_PROVIDER: "planetscale",
      DATABASE_URL:
        "postgresql://app:prod-secret@us-east.pg.psdb.cloud:6432/vertex?sslmode=verify-full",
      EMAIL_FROM: "Vertex Research <noreply@vertex.example.test>",
      EMAIL_PROVIDER: "resend",
      EMAIL_TRANSPORT: "resend",
      RESEND_API_KEY: "re_prod_example_key_123456789",
    });
    expect(env.AUTH_SIGN_UP).toBe("guest");
  });
});
