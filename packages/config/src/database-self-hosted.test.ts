import { describe, expect, it, vi } from "vitest";
import * as database from "./database.ts";
import {
  composeDatabaseProfile,
  parseDatabasePrivilegedRoles,
  parseSelfHostedDatabaseEndpoint,
  type RequestDatabaseEndpointConfiguration,
  RequestDatabaseEndpointError,
  SELF_HOSTED_DATABASE_PROFILE,
  validateRequestDatabaseEndpoint,
} from "./database.ts";
import { EnvironmentValidationError, parseServerEnv } from "./server.ts";

const ORIGIN = "https://vertex.example.test:3451";
const ENDPOINT = "127.0.0.1:5433";
const WEB_URL =
  "postgresql://vertex_web:web-password@127.0.0.1:5433/vertex_research_development";
const ownerUrl = (login: string): string =>
  `postgresql://${login}:owner-password@127.0.0.1:5433/vertex_research_development`;
const verifiedUrl = (login: string): string =>
  `postgresql://${login}:pw@db.example.com:5432/darkfactory?sslmode=verify-full`;

const selfHosted = (
  overrides: Partial<RequestDatabaseEndpointConfiguration> = {}
): RequestDatabaseEndpointConfiguration => ({
  appEnvironment: "production",
  provider: "postgres",
  connectionString: WEB_URL,
  privilegedRoles: ["vertex_research"],
  selfHostedEndpoint: ENDPOINT,
  selfHostedOrigin: ORIGIN,
  ...overrides,
});

const diagnosticOf = (configuration: RequestDatabaseEndpointConfiguration) => {
  try {
    validateRequestDatabaseEndpoint(configuration);
  } catch (error) {
    expect(error).toBeInstanceOf(RequestDatabaseEndpointError);
    expect(String(error)).not.toContain("password");
    return (error as RequestDatabaseEndpointError).diagnostic;
  }
  return;
};

describe("parseDatabasePrivilegedRoles", () => {
  it("returns an empty list for an empty value and trims entries", () => {
    expect(parseDatabasePrivilegedRoles("")).toEqual([]);
    expect(parseDatabasePrivilegedRoles("   ")).toEqual([]);
    expect(parseDatabasePrivilegedRoles(" vertex_research , owner$2 ")).toEqual(
      ["vertex_research", "owner$2"]
    );
  });

  it.each([
    "Vertex_Research",
    "vertex_research,",
    "vertex_research,vertex_research",
    "1role",
    "role-name",
    '"quoted"',
    `a${"b".repeat(63)}`,
    Array.from({ length: 33 }, (_, index) => `r${index}`).join(","),
  ])("rejects %j", (value) => {
    expect(() => parseDatabasePrivilegedRoles(value)).toThrow(
      /at most 32 unique lower-case PostgreSQL role names/
    );
  });
});

describe("parseSelfHostedDatabaseEndpoint", () => {
  it.each([
    ["127.0.0.1:5433", { host: "127.0.0.1", port: "5433" }],
    ["127.1.2.3:1", { host: "127.1.2.3", port: "1" }],
    ["[::1]:65535", { host: "::1", port: "65535" }],
  ])("accepts %s", (value, expected) => {
    expect(parseSelfHostedDatabaseEndpoint(value)).toEqual(expected);
  });

  it.each([
    "",
    "127.0.0.1",
    "127.0.0.1:0",
    "127.0.0.1:05433",
    "127.0.0.1:65536",
    "127.000.0.1:5433",
    "127.0.0.256:5433",
    "10.0.0.1:5433",
    "localhost:5433",
    "::1:5433",
    "[::2]:5433",
    "db.example.com:5432",
    " 127.0.0.1:5433",
    "127.0.0.1:5433/db",
  ])("rejects %j", (value) => {
    expect(() => parseSelfHostedDatabaseEndpoint(value)).toThrow(
      /one loopback address and port/
    );
  });
});

describe("privileged login roles in production", () => {
  it.each(["postgres", "POSTGRES", "post%67res", "postgres.abc123"])(
    "refuses the superuser login %s on every URL provider",
    (login) => {
      for (const configuration of [
        {
          appEnvironment: "production",
          provider: "postgres",
          connectionString: verifiedUrl(login),
          allowedHosts: ["db.example.com"],
        },
        {
          appEnvironment: "production",
          provider: "planetscale",
          connectionString: `postgresql://${login}:pw@aws.pg.psdb.cloud:6432/db?sslmode=verify-full`,
        },
      ] as const) {
        expect(diagnosticOf(configuration)).toMatch(
          /must not log in as the PostgreSQL superuser or a role in DATABASE_PRIVILEGED_ROLES/
        );
      }
    }
  );

  it("refuses a role listed in DATABASE_PRIVILEGED_ROLES and accepts other logins", () => {
    const base = {
      appEnvironment: "production",
      provider: "postgres",
      allowedHosts: ["db.example.com"],
      privilegedRoles: ["vertex_research"],
    } as const;
    expect(
      diagnosticOf({
        ...base,
        connectionString: verifiedUrl("vertex_research"),
      })
    ).toMatch(/DATABASE_PRIVILEGED_ROLES/);
    expect(
      diagnosticOf({
        ...base,
        connectionString: verifiedUrl("vertex_research.abc123"),
      })
    ).toMatch(/DATABASE_PRIVILEGED_ROLES/);
    expect(
      diagnosticOf({ ...base, connectionString: verifiedUrl("vertex_web") })
    ).toBeUndefined();
    // A URL without a login names no role; the standard profiles keep accepting it.
    expect(
      diagnosticOf({
        ...base,
        connectionString:
          "postgresql://db.example.com:5432/darkfactory?sslmode=verify-full",
      })
    ).toBeUndefined();
    // A malformed login encoding names no role either.
    expect(
      diagnosticOf({ ...base, connectionString: verifiedUrl("bad%E0") })
    ).toBeUndefined();
  });

  it("applies no role rule outside production", () => {
    expect(
      diagnosticOf({
        appEnvironment: "development",
        provider: "postgres",
        connectionString: ownerUrl("postgres"),
      })
    ).toBeUndefined();
  });
});

describe("self-hosted database profile", () => {
  it("names each production rule that it relaxes", () => {
    expect(SELF_HOSTED_DATABASE_PROFILE.relaxedRules).toHaveLength(4);
    expect(SELF_HOSTED_DATABASE_PROFILE.productionRequirement).toMatch(
      /DATABASE_SELF_HOSTED_ENDPOINT/
    );
  });

  it("accepts the loopback endpoint with the web role", () => {
    expect(diagnosticOf(selfHosted())).toBeUndefined();
    expect(
      diagnosticOf(
        selfHosted({
          connectionString:
            "postgres://vertex_web:pw@[::1]:6000/db?sslmode=disable",
          selfHostedEndpoint: "[::1]:6000",
        })
      )
    ).toBeUndefined();
  });

  it.each([
    [
      "the owner role",
      { connectionString: ownerUrl("vertex_research") },
      /DATABASE_PRIVILEGED_ROLES; use the least-privilege web role/,
    ],
    [
      "the superuser",
      { connectionString: ownerUrl("postgres") },
      /PostgreSQL superuser/,
    ],
    [
      "a URL without a login",
      {
        connectionString:
          "postgresql://127.0.0.1:5433/vertex_research_development",
      },
      /must name its login role/,
    ],
    [
      "another provider",
      { provider: "planetscale" },
      /requires DATABASE_PROVIDER=postgres/,
    ],
    [
      "a missing origin binding",
      { selfHostedOrigin: undefined },
      /VERTEX_SELF_HOSTED_ORIGIN binding/,
    ],
    [
      "an http origin",
      { selfHostedOrigin: "http://vertex.example.test:3451" },
      /VERTEX_SELF_HOSTED_ORIGIN binding/,
    ],
    [
      "an origin with a path",
      { selfHostedOrigin: `${ORIGIN}/app` },
      /VERTEX_SELF_HOSTED_ORIGIN binding/,
    ],
    [
      "an origin that is not a URL",
      { selfHostedOrigin: "not a url" },
      /VERTEX_SELF_HOSTED_ORIGIN binding/,
    ],
    [
      "no privileged role list",
      { privilegedRoles: [] },
      /DATABASE_PRIVILEGED_ROLES to name the database owner role/,
    ],
    [
      "an undefined privileged role list",
      { privilegedRoles: undefined },
      /DATABASE_PRIVILEGED_ROLES to name the database owner role/,
    ],
    [
      "a missing DATABASE_URL",
      { connectionString: undefined },
      /DATABASE_URL must be a PostgreSQL URL/,
    ],
    [
      "another port",
      {
        connectionString:
          "postgresql://vertex_web:pw@127.0.0.1:5432/vertex_research_development",
      },
      /exactly the address and port of DATABASE_SELF_HOSTED_ENDPOINT/,
    ],
    [
      "another loopback address",
      {
        connectionString:
          "postgresql://vertex_web:pw@127.0.0.2:5433/vertex_research_development",
      },
      /exactly the address and port/,
    ],
    [
      "a non-local host",
      {
        connectionString:
          "postgresql://vertex_web:pw@db.example.com:5433/vertex_research_development",
      },
      /exactly the address and port/,
    ],
    [
      "an implicit port",
      {
        connectionString:
          "postgresql://vertex_web:pw@127.0.0.1/vertex_research_development",
      },
      /exactly the address and port/,
    ],
    [
      "a host override parameter",
      { connectionString: `${WEB_URL}?host=/tmp` },
      /must not override connection authority/,
    ],
    [
      "a user override parameter",
      { connectionString: `${WEB_URL}?user=vertex_research` },
      /must not override connection authority/,
    ],
    [
      "a malformed endpoint",
      { selfHostedEndpoint: "localhost:5433" },
      /one loopback address and port/,
    ],
  ] as const)("refuses %s", (_label, overrides, pattern) => {
    expect(diagnosticOf(selfHosted(overrides))).toMatch(pattern);
  });

  it("does not apply outside production", () => {
    expect(
      diagnosticOf(
        selfHosted({
          appEnvironment: "development",
          connectionString: ownerUrl("vertex_research"),
        })
      )
    ).toBeUndefined();
  });

  it("flows from the parsed server env through composeDatabaseProfile", () => {
    const env = {
      APP_ENV: "production",
      DATABASE_PROVIDER: "postgres",
      DATABASE_URL: WEB_URL,
      DATABASE_ALLOWED_HOSTS: [],
      DATABASE_PRIVILEGED_ROLES: ["vertex_research"],
      DATABASE_SELF_HOSTED_ENDPOINT: ENDPOINT,
      VERTEX_SELF_HOSTED_ORIGIN: ORIGIN,
    } as const;
    expect(composeDatabaseProfile(env).connection.connectionString).toBe(
      WEB_URL
    );
    expect(() =>
      composeDatabaseProfile({
        ...env,
        DATABASE_URL: ownerUrl("vertex_research"),
      })
    ).toThrow(RequestDatabaseEndpointError);
  });
});

describe("server env: self-hosted production", () => {
  const production = {
    APP_ENV: "production",
    APP_URL: ORIGIN,
    BETTER_AUTH_URL: ORIGIN,
    BETTER_AUTH_SECRET: "s".repeat(40),
    CONTACT_THROTTLE_SECRET: "t".repeat(40),
    DATABASE_PROVIDER: "postgres",
    DATABASE_URL: WEB_URL,
    DATABASE_PRIVILEGED_ROLES: "vertex_research",
    DATABASE_SELF_HOSTED_ENDPOINT: ENDPOINT,
    EMAIL_PROVIDER: "disabled",
    EMAIL_TRANSPORT: "disabled",
    VERTEX_SELF_HOSTED_ORIGIN: ORIGIN,
  };
  const issuesOf = (source: Record<string, string>) => {
    try {
      parseServerEnv(source);
      return [];
    } catch (error) {
      expect(error).toBeInstanceOf(EnvironmentValidationError);
      return (error as EnvironmentValidationError).issues.map(
        (issue) => `${issue.path}: ${issue.message}`
      );
    }
  };

  it("accepts the QuantVPS web role on the loopback endpoint", () => {
    const env = parseServerEnv(production);
    expect(env.DATABASE_PRIVILEGED_ROLES).toEqual(["vertex_research"]);
    expect(env.DATABASE_SELF_HOSTED_ENDPOINT).toBe(ENDPOINT);
    expect(env.VERTEX_SELF_HOSTED_ORIGIN).toBe(ORIGIN);
  });

  it("refuses the owner role as DATABASE_URL and as SEMANTIC_DATABASE_URL host rules", () => {
    expect(
      issuesOf({ ...production, DATABASE_URL: ownerUrl("vertex_research") })
    ).toEqual([
      expect.stringMatching(/^DATABASE_URL: .*DATABASE_PRIVILEGED_ROLES/),
    ]);
    expect(
      issuesOf({
        ...production,
        SEMANTIC_DATABASE_URL:
          "postgresql://vertex_semantic_reader:pw@127.0.0.1:5433/vertex_research_development",
      })
    ).toEqual([]);
  });

  it("keeps the rules that the profile does not relax", () => {
    expect(issuesOf({ ...production, VERTEX_UI_LAB: "on" })).toEqual([
      expect.stringMatching(/^VERTEX_UI_LAB: /),
    ]);
    expect(
      issuesOf({ ...production, BETTER_AUTH_SECRET: "x".repeat(10) })
    ).toEqual([expect.stringMatching(/^BETTER_AUTH_SECRET: /)]);
    expect(
      issuesOf({
        ...production,
        APP_URL: "https://localhost:3451",
        BETTER_AUTH_URL: "https://localhost:3451",
      })
    ).toEqual(expect.arrayContaining([expect.stringMatching(/local origin/)]));
  });

  it("refuses the loopback URL without the profile", () => {
    const { DATABASE_SELF_HOSTED_ENDPOINT: _endpoint, ...standard } =
      production;
    expect(issuesOf(standard)).toEqual([
      expect.stringMatching(/^DATABASE_URL: .*sslmode=verify-full/),
    ]);
  });

  it.each([
    [
      "DATABASE_SELF_HOSTED_ENDPOINT",
      "localhost:5433",
      /one loopback address and port/,
    ],
    ["DATABASE_PRIVILEGED_ROLES", "Owner", /lower-case PostgreSQL role names/],
    [
      "VERTEX_SELF_HOSTED_ORIGIN",
      `${ORIGIN}/path`,
      /https origin without a path/,
    ],
  ])("validates the %s field", (name, value, pattern) => {
    expect(issuesOf({ ...production, [name]: value })).toEqual(
      expect.arrayContaining([expect.stringMatching(pattern)])
    );
  });

  it("treats empty self-hosted fields as unset", () => {
    const env = parseServerEnv({
      BETTER_AUTH_SECRET: "a".repeat(32),
      CONTACT_THROTTLE_SECRET: "c".repeat(32),
      DATABASE_URL: "postgresql://localhost/darkfactory_test",
      DATABASE_SELF_HOSTED_ENDPOINT: " ",
      VERTEX_SELF_HOSTED_ORIGIN: "",
    });
    expect(env.DATABASE_SELF_HOSTED_ENDPOINT).toBeUndefined();
    expect(env.VERTEX_SELF_HOSTED_ORIGIN).toBeUndefined();
    expect(env.DATABASE_PRIVILEGED_ROLES).toEqual([]);
  });

  it.each([
    ["parseDatabasePrivilegedRoles", "DATABASE_PRIVILEGED_ROLES", "owner"],
    [
      "parseSelfHostedDatabaseEndpoint",
      "DATABASE_SELF_HOSTED_ENDPOINT",
      "127.0.0.1:5433",
    ],
  ] as const)(
    "does not convert unexpected %s failures into issues",
    (parser, name, value) => {
      const unexpected = new TypeError(`unexpected ${parser} failure`);
      const spy = vi.spyOn(database, parser).mockImplementation(() => {
        throw unexpected;
      });
      try {
        expect(() => parseServerEnv({ ...production, [name]: value })).toThrow(
          unexpected
        );
      } finally {
        spy.mockRestore();
      }
    }
  );
});
