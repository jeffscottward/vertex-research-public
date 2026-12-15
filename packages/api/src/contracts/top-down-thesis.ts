import { z } from "zod";

// Top-Down Macro-First Pre-Trade Thesis (owner decision 2026-12-15, owner Discord message (private)).
// Every opening trade draft in Vertex must answer these four questions in strict top-down order
// (macro first) alongside entry and exit rules. Closing/risk-reducing orders are exempt.
// Pure Zod contract + validation helper: no order-route imports, no I/O, no UI prose.

/** Canonical field order: Macro Top-Down Context is always FIRST. */
export const TOP_DOWN_THESIS_KEYS = [
  "macroTopDown",
  "portfolioVolatilityTarget",
  "ideaDriver",
  "systematicProcess",
] as const;

export type TopDownThesisKey = (typeof TOP_DOWN_THESIS_KEYS)[number];

export const TOP_DOWN_THESIS_MIN_LENGTH = 1;
export const TOP_DOWN_THESIS_MAX_LENGTH = 1000;

export const TopDownThesisAnswerSchema = z
  .string()
  .trim()
  .min(TOP_DOWN_THESIS_MIN_LENGTH, "Top-down thesis answer must not be empty")
  .max(
    TOP_DOWN_THESIS_MAX_LENGTH,
    `Top-down thesis answer must be at most ${TOP_DOWN_THESIS_MAX_LENGTH} characters`
  );

// Field order matches TOP_DOWN_THESIS_KEYS: macroTopDown first.
export const TopDownThesisSchema = z
  .object({
    macroTopDown: TopDownThesisAnswerSchema,
    portfolioVolatilityTarget: TopDownThesisAnswerSchema,
    ideaDriver: TopDownThesisAnswerSchema,
    systematicProcess: TopDownThesisAnswerSchema,
  })
  .strict();

export type TopDownThesis = z.infer<typeof TopDownThesisSchema>;

export type TopDownThesisOrderKind = "entry" | "exit" | "opening" | "closing";

export type TopDownThesisValidationInput = Readonly<{
  kind: TopDownThesisOrderKind | (string & {});
  topDownThesis: unknown;
}>;

export type TopDownThesisValidationResult =
  | Readonly<{
      exempt: true;
      missingFields: readonly [];
      ok: true;
      thesis: null;
    }>
  | Readonly<{
      exempt: false;
      missingFields: readonly [];
      ok: true;
      thesis: TopDownThesis;
    }>
  | Readonly<{
      exempt: false;
      missingFields: readonly TopDownThesisKey[];
      ok: false;
      thesis: null;
    }>;

/**
 * Validates the 4-part Top-Down Pre-Trade Thesis for a draft/order.
 * Only closing/risk-reducing orders ("exit" or "closing") are exempt; all other kinds
 * ("entry", "opening", or any unexpected runtime kind) fail closed and require all four
 * non-empty answers in TOP_DOWN_THESIS_KEYS order with no unrecognized keys.
 */
export const validateTopDownThesis = (
  input: TopDownThesisValidationInput
): TopDownThesisValidationResult => {
  if (input.kind === "exit" || input.kind === "closing") {
    return {
      exempt: true,
      missingFields: [],
      ok: true,
      thesis: null,
    };
  }
  const parsed = TopDownThesisSchema.safeParse(input.topDownThesis);
  if (parsed.success) {
    return {
      exempt: false,
      missingFields: [],
      ok: true,
      thesis: parsed.data,
    };
  }
  const record =
    typeof input.topDownThesis === "object" && input.topDownThesis !== null
      ? (input.topDownThesis as Readonly<Record<string, unknown>>)
      : null;
  const missingFields = TOP_DOWN_THESIS_KEYS.filter(
    (key) =>
      record === null ||
      !TopDownThesisAnswerSchema.safeParse(record[key]).success
  );
  return {
    exempt: false,
    missingFields,
    ok: false,
    thesis: null,
  };
};
