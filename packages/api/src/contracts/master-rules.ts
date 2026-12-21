import { oc } from "@orpc/contract";
import { z } from "zod";

// Trader master rules (research/master-rules): rules that several trader knowledge bases (KBs) agree
// on, classified A-D against the owner's style, each with the KB records it was clustered from.
// Read-only research input. No rule places, sizes or approves an order.

const MASTER_RULE_CLASSES = ["A", "B", "C", "D"] as const;
export const MASTER_RULES_SEARCH_DEFAULT_LIMIT = 10;
export const MASTER_RULES_SEARCH_MAX_LIMIT = 25;
export const MASTER_RULES_NOTE =
  "Advisory research input from trader knowledge bases. It never authorizes a trade: no rule here places, sizes or approves an order. Cite the knowledge base (kb) names and the source URLs you use; a source with url null has no public link.";

const MasterRuleClassSchema = z.enum(MASTER_RULE_CLASSES);

const KbIdSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]{0,63}$/u,
    "Use a knowledge base id such as jay-medrow"
  );

/** Statement text of a paid-source record whose statement is withheld (build-master-rule-pack.mjs PAID_STATEMENT). */
export const PAID_SOURCE_PLACEHOLDER = "Paid source: statement withheld.";

/** One cited KB record: the paraphrased statement and its public post URL, when one is known. */
const MasterRuleSourceSchema = z
  .object({
    kb: z.string().max(64),
    recordId: z.string().max(128),
    // build-master-rule-pack.mjs caps statements at 300 characters (STATEMENT_MAX).
    statement: z.string().max(300),
    url: z
      .url({ protocol: /^https$/u })
      .max(300)
      .nullable(),
  })
  .strict();

const MasterRuleSourceTierSchema = z.string().nullable();

/** One searchable rule of the master-rules dataset stored in Postgres. */
const MasterRuleIndexRowSchema = z
  .object({
    cls: MasterRuleClassSchema,
    consensus: z.number().int().nullable(),
    id: z.string(),
    kbs: z.array(z.string()),
    kind: z.string(),
    reason: z.string(),
    rule: z.string(),
    sources: z.array(MasterRuleSourceSchema),
    title: z.string(),
  })
  .strict();

export const MasterRulesIndexSchema = z
  .object({
    clusters: z.number().int(),
    debates: z.number().int(),
    kbTiers: z.record(z.string(), MasterRuleSourceTierSchema),
    rows: z.array(MasterRuleIndexRowSchema),
  })
  .strict();

// Key order (query, kb, cls, limit) is pinned to the recorded semantic-layer MCP tool-list digest.
export const MasterRulesSearchInputSchema = z
  .object({
    query: z.string().trim().min(1).max(200),
    kb: KbIdSchema.optional(),
    cls: z.array(MasterRuleClassSchema).min(1).max(4).optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MASTER_RULES_SEARCH_MAX_LIMIT)
      .default(MASTER_RULES_SEARCH_DEFAULT_LIMIT),
  })
  .strict();

const MasterRuleMatchSchema = z
  .object({
    cls: MasterRuleClassSchema,
    consensus: z.number().int().nullable(),
    id: z.string(),
    // Source tier of each KB in kbs ("top" for the owner's top sources, else null).
    kbTiers: z.record(z.string(), MasterRuleSourceTierSchema),
    kbs: z.array(z.string()),
    kind: z.string(),
    reason: z.string(),
    rule: z.string(),
    score: z.number(),
    sources: z.array(MasterRuleSourceSchema),
    title: z.string(),
  })
  .strict();

export const MasterRulesSearchOutputSchema = z
  .object({
    cls: z.array(MasterRuleClassSchema).nullable(),
    kb: z.string().nullable(),
    // False when the kb filter names no knowledge base in the index; null without a kb filter.
    kbKnown: z.boolean().nullable(),
    matches: z.array(MasterRuleMatchSchema),
    note: z.string(),
    query: z.string(),
    total: z.number().int().min(0),
  })
  .strict();

export type MasterRulesSearchOutput = z.infer<
  typeof MasterRulesSearchOutputSchema
>;

export const MASTER_RULES_API_ERRORS = {
  BAD_REQUEST: { message: "Invalid request", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  STORAGE_ERROR: { message: "Master rules storage failed", status: 503 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const masterRules = oc.errors(MASTER_RULES_API_ERRORS);

const search = masterRules
  .route({
    method: "POST",
    operationId: "masterRules.search",
    path: "/master-rules/search",
    summary:
      "Search the trader master rules (advisory research input) with their knowledge bases and cited source URLs",
    tags: ["Master rules"],
  })
  .input(MasterRulesSearchInputSchema)
  .output(MasterRulesSearchOutputSchema);

export const masterRulesContract = { search };
