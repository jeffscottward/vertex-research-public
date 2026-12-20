import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { drizzle } from "drizzle-orm/node-postgres";

// The standalone Better Auth CLI loads this file outside the Worker runtime, so
// it cannot build the request-scoped production factory. This Node-only mirror
// contains no runtime binding or connection. The stale check and integration schema
// comparison keep its generated contract aligned with the production factory.
const toolingDatabase = drizzle.mock();

export const auth = betterAuth({
  advanced: {
    disableCSRFCheck: false,
    disableOriginCheck: false,
    ipAddress: {
      ipAddressHeaders: ["cf-connecting-ip"],
    },
    useSecureCookies: true,
  },
  baseURL: "https://darkfactory.localhost",
  database: drizzleAdapter(toolingDatabase, {
    provider: "pg",
    schema: {},
    transaction: true,
  }),
  emailAndPassword: {
    autoSignIn: false,
    enabled: true,
  },
  // (createAgentApiKeyPlugin). Only the per-key rate-limit defaults change the
  // generated schema; keep both copies aligned.
  plugins: [
    apiKey({
      apiKeyHeaders: "x-api-key",
      defaultPrefix: "vrk_",
      enableMetadata: false,
      enableSessionForAPIKeys: false,
      maximumNameLength: 64,
      rateLimit: { enabled: true, maxRequests: 600, timeWindow: 60_000 },
      requireName: true,
    }),
    passkey({
      origin: "https://darkfactory.localhost",
      rpID: "darkfactory.localhost",
      rpName: "Vertex Research",
    }),
  ],
  rateLimit: {
    storage: "database",
  },
  secret: "schema-generation-only-secret-32-characters",
  session: {
    additionalFields: {
      factorVerifiedAt: {
        input: false,
        required: false,
        returned: true,
        type: "date",
      },
      registrationAllowedUntil: {
        input: false,
        required: false,
        returned: false,
        type: "date",
      },
    },
  },
  trustedOrigins: ["https://darkfactory.localhost"],
  user: {
    additionalFields: {
      role: {
        defaultValue: "member",
        input: false,
        required: true,
        returned: true,
        type: ["member", "admin", "guest"],
      },
      status: {
        defaultValue: "active",
        input: false,
        required: true,
        returned: true,
        type: ["active", "suspended", "deactivated"],
      },
    },
  },
});
