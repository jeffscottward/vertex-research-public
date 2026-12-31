import { BAR_SYMBOL_PATTERN } from "@darkfactory/shared/universes";
import { oc } from "@orpc/contract";
import { z } from "zod";

import { StrategyDefinitionSchema } from "../strategy-dsl.ts";
import { CalendarDateSchema } from "./calendar-date.ts";
import {
  InstantBacktestBreakoutSchema,
  InstantBacktestSmaCrossSchema,
} from "./instant-backtest.ts";

// Sealed strategy validations (backtestRuns.validations.*): one run of the validation command
// (services/research/backtesting/validation.py) over stored daily bars. `submit` queues a run, the
// Nautilus research worker claims it, runs the command (about 15 minutes) and posts the report.
// The worker procedures need a write key; read keys may list and get. Operator-only. Research only:
// a report never authorizes a trade, and there is no order path.
// See docs/vertex-rebuild/backtest-validation.md.

export const STRATEGY_VALIDATION_REPORT_VERSION = "strategy-validation-v1";
/** Gate families that judge daily trades in the underlying (FAMILIES in validation.py). */
export const STRATEGY_VALIDATION_FAMILIES = [
  "swing-mean-reversion",
  "trend-following",
  "macro-regime",
] as const;
export const STRATEGY_VALIDATION_CASES_MAX = 64;
/** Most bars of a sealed run (MAX_BARS in nautilus_backtest/sealed.py). */
export const STRATEGY_VALIDATION_BARS_MAX = 20_000;
/** Most walk-forward windows (MAX_FOLDS in backtesting/optimizer.py). */
export const STRATEGY_VALIDATION_FOLDS_MAX = 100;
export const STRATEGY_VALIDATION_LIST_LIMIT = 50;
export const STRATEGY_VALIDATION_ERROR_LIMIT = 500;

const caseId = z.string().trim().min(1).max(120);

/** Each default is the default of the validation command. */
export const StrategyValidationSettingsSchema = z
  .object({
    blockBars: z.number().int().min(1).max(252).default(21),
    horizonBars: z.number().int().min(2).max(504).default(252),
    paths: z.number().int().min(1).max(1000).default(500),
    seed: z.number().int().min(0).max(2_147_483_647).default(20_261_230),
    testBars: z.number().int().min(5).max(2520).default(252),
    trainBars: z.number().int().min(50).max(5040).default(1008),
    warmupBars: z.number().int().min(2).max(2520).default(500),
  })
  .strict();

export const StrategyValidationSubmitInputSchema = z
  .object({
    /** The parameter sets that the walk-forward chooses from. */
    cases: z
      .array(
        z
          .object({
            id: caseId,
            rule: z.discriminatedUnion("kind", [
              InstantBacktestSmaCrossSchema,
              InstantBacktestBreakoutSchema,
              z
                .object({
                  definition: StrategyDefinitionSchema,
                  kind: z.literal("dsl"),
                })
                .strict(),
            ]),
          })
          .strict()
      )
      .min(1)
      .max(STRATEGY_VALIDATION_CASES_MAX)
      .refine(
        (cases) => new Set(cases.map((item) => item.id)).size === cases.length,
        { message: "Case ids must be unique" }
      ),
    costBps: z.number().min(1).max(250).default(5),
    family: z.enum(STRATEGY_VALIDATION_FAMILIES),
    from: CalendarDateSchema,
    name: z.string().trim().min(1).max(120),
    /**
     * Every variant of the idea that somebody tried before, also in other studies, and the variance
     * of their Sharpe ratios per bar. Without them the report would count too little luck.
     */
    priorTrials: z
      .object({
        count: z.number().int().min(0).max(1_000_000),
        sharpeVariance: z.number().positive().nullable(),
      })
      .strict()
      .refine((prior) => prior.count === 0 || prior.sharpeVariance !== null, {
        message: "A count above 0 needs the variance of the Sharpe ratios",
        path: ["sharpeVariance"],
      }),
    settings: StrategyValidationSettingsSchema.prefault({}),
    symbol: z.string().regex(BAR_SYMBOL_PATTERN),
    to: CalendarDateSchema,
  })
  .strict()
  .refine((input) => input.from <= input.to, {
    message: "from must not be after to",
    path: ["to"],
  });

const nullable = z.number().nullable();

const PeriodSchema = z.object({
  annualReturn: z.number(),
  bars: z.number().int(),
  exposure: z.number(),
  from: z.string(),
  maxDrawdown: z.number(),
  profitFactor: nullable,
  sharpe: z.number(),
  to: z.string(),
  totalReturn: z.number(),
  trades: z.number().int(),
  winRate: nullable,
});

const GroupsSchema = z
  .array(
    z.object({
      bars: z.number().int(),
      label: z.string(),
      sharpe: z.number(),
      totalReturn: z.number(),
      trades: z.number().int(),
    })
  )
  .max(200);

const FutureSchema = z.object({
  drawdownP5: z.number(),
  drawdownP50: z.number(),
  probabilityOfLoss: z.number(),
  returnP5: z.number(),
  returnP50: z.number(),
  returnP95: z.number(),
});

const window = z.tuple([z.number().int(), z.number().int()]);
const curve = z.array(z.number()).min(2).max(STRATEGY_VALIDATION_BARS_MAX);
const names = z.array(z.string()).max(100);

/** The report of the validation command, as validate() in validation.py builds it. */
export const StrategyValidationReportSchema = z.object({
  bars: z.number().int(),
  barsSha256: z.string(),
  cases: z
    .array(
      z.object({
        /** Bars whose decision differs when the rule sees later bars: above 0 is look-ahead. */
        changedByLaterBars: z.number().int().nullable(),
        decisionsSha256: z.string(),
        id: z.string(),
        sharpe: z.number(),
        trades: z.number().int(),
      })
    )
    .min(1)
    .max(STRATEGY_VALIDATION_CASES_MAX),
  costBps: z.number(),
  /** The out-of-sample run and buy and hold, both from 1. */
  curve: z
    .object({ buyHold: curve, strategy: curve, t: curve })
    .refine(
      (value) =>
        value.t.length === value.strategy.length &&
        value.t.length === value.buyHold.length,
      { message: "The curve columns must have equal length" }
    ),
  engine: z.string(),
  finalCase: z.object({ id: z.string(), trades: z.number().int() }),
  folds: z
    .array(
      z.object({
        case: z.string(),
        test: window,
        testFrom: z.string(),
        testReturn: z.number(),
        testSharpe: z.number(),
        testTo: z.string(),
        testTrades: z.number().int(),
        train: window,
        trainSharpe: nullable,
      })
    )
    .min(1)
    .max(STRATEGY_VALIDATION_FOLDS_MAX),
  from: z.string(),
  gate: z.object({
    checks: z
      .array(
        z.object({
          detail: z.string(),
          diagnostic: z.boolean(),
          id: z.string(),
          label: z.string(),
          passed: z.boolean(),
          threshold: z.string(),
          value: nullable,
        })
      )
      .max(100),
    /** Always "none": the gate judges a study and allows nothing. */
    executionAuthority: z.literal("none"),
    failed: names,
    family: z.string(),
    notTested: names,
    profileVersion: z.string(),
    status: z.enum(["pass", "pilot-only", "fail"]),
    warnings: names,
  }),
  limits: names,
  modelVersion: z.number().int(),
  name: z.string(),
  otherCasesThatHold: nullable,
  outOfSample: PeriodSchema.extend({
    buyHold: z.object({
      maxDrawdown: z.number(),
      sharpe: z.number(),
      totalReturn: z.number(),
    }),
    foldsWithProfit: z.number().int(),
    minimumTrackRecordBars: nullable,
    probabilityAboveZero: z.number(),
  }),
  overfitting: z.object({
    bestCase: z.string(),
    bestSharpe: z.number(),
    deflatedSharpe: z.number(),
    deflatedSharpeStrict: z.number(),
    effectiveTrials: z.number(),
    luckSharpe: z.number(),
    pbo: nullable,
    qValue: z.number(),
    sharpeVariance: z.number(),
    trials: z.number().int(),
  }),
  playForward: z
    .array(
      z.object({
        averageTrades: z.number(),
        buyHold: FutureSchema,
        horizonBars: z.number().int(),
        market: z.string(),
        paths: z.number().int(),
        strategy: FutureSchema,
        /** The return of the strategy on each path. */
        totals: z.array(z.number()).max(1000),
      })
    )
    .max(4),
  regimes: GroupsSchema,
  settings: StrategyValidationSettingsSchema.extend({
    workers: z.number().int(),
  }),
  stress: z.object({ doubleCost: PeriodSchema, oneBarLate: PeriodSchema }),
  to: z.string(),
  version: z.literal(STRATEGY_VALIDATION_REPORT_VERSION),
  years: GroupsSchema,
});

const runFields = {
  createdAt: z.date(),
  error: z.string().nullable(),
  finishedAt: z.date().nullable(),
  id: z.string(),
  startedAt: z.date().nullable(),
  status: z.enum(["queued", "running", "succeeded", "failed"]),
};

export const StrategyValidationRunSchema = z.object({
  ...runFields,
  report: StrategyValidationReportSchema.nullable(),
  spec: StrategyValidationSubmitInputSchema,
});

export const StrategyValidationSummarySchema = z.object({
  ...runFields,
  caseCount: z.number().int(),
  family: z.enum(STRATEGY_VALIDATION_FAMILIES),
  from: z.string(),
  /** Tested gate checks that failed: 0 with the status "fail" means that only untested checks are open. */
  gateFailed: z.number().int().nullable(),
  gateStatus: z.enum(["pass", "pilot-only", "fail"]).nullable(),
  name: z.string(),
  outOfSampleReturn: nullable,
  outOfSampleSharpe: nullable,
  symbol: z.string(),
  to: z.string(),
});

const id = z.string().trim().min(1).max(128);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/u);
/** JSON has no NaN, so a missing value is null; the command refuses a missing price. */
const values = z.array(z.number().nullable());

/** The claimed run: the request of the validation command, without `settings.workers`. */
export const StrategyValidationClaimOutputSchema = z.object({
  run: z
    .object({
      /** Hash of the bars of the request; `complete` sends it back. */
      barsSha256: sha256,
      id: z.string(),
      request: z.object({
        bars: z.object({
          c: values,
          h: values,
          l: values,
          o: values,
          t: values,
          v: values.optional(),
        }),
        cases: z.array(
          z.object({
            id: z.string(),
            spec: z.object({
              costBps: z.number(),
              rule: z.record(z.string(), z.unknown()),
              stopLossPct: z.number(),
              takeProfitPct: z.number(),
            }),
          })
        ),
        family: z.enum(STRATEGY_VALIDATION_FAMILIES),
        name: z.string(),
        priorTrials: z.object({
          count: z.number().int(),
          sharpeVariance: nullable,
        }),
        settings: StrategyValidationSettingsSchema,
      }),
    })
    .nullable(),
});

export const StrategyValidationCompleteInputSchema = z
  .object({ barsSha256: sha256, id, report: StrategyValidationReportSchema })
  .strict();

export const StrategyValidationFailInputSchema = z
  .object({
    error: z.string().trim().min(1).max(STRATEGY_VALIDATION_ERROR_LIMIT),
    id,
    /** The worker stopped before the end: put the run back in the queue (a limited number of times). */
    retry: z.boolean().default(false),
  })
  .strict();

const StrategyValidationOutcomeSchema = z.object({
  id: z.string(),
  status: runFields.status,
});

export const STRATEGY_VALIDATION_ERRORS = {
  BAD_REQUEST: { message: "Invalid validation run", status: 400 },
  CONFLICT: { message: "The validation run is not running", status: 409 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  NOT_FOUND: { message: "Validation run not found", status: 404 },
  STORAGE_ERROR: {
    message: "Validation storage request failed. Try again.",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
  VALIDATION_ERROR: {
    message: "A sealed validation cannot run this strategy",
    status: 422,
  },
} as const;

const validations = oc.errors(STRATEGY_VALIDATION_ERRORS);
const tags = ["Strategy validations"];

export const strategyValidationsContract = {
  claim: validations
    .route({
      method: "POST",
      operationId: "backtestRuns.validations.claim",
      path: "/strategy-validations/claim",
      summary:
        "Research worker: claim the oldest queued validation with its daily bars (no orders)",
      tags,
    })
    .input(z.object({}).strict())
    .output(StrategyValidationClaimOutputSchema),
  complete: validations
    .route({
      method: "POST",
      operationId: "backtestRuns.validations.complete",
      path: "/strategy-validations/complete",
      summary: "Research worker: store the report of a claimed validation",
      tags,
    })
    .input(StrategyValidationCompleteInputSchema)
    .output(StrategyValidationOutcomeSchema),
  fail: validations
    .route({
      method: "POST",
      operationId: "backtestRuns.validations.fail",
      path: "/strategy-validations/fail",
      summary:
        "Research worker: store the error of a claimed validation, or put it back in the queue",
      tags,
    })
    .input(StrategyValidationFailInputSchema)
    .output(StrategyValidationOutcomeSchema),
  get: validations
    .route({
      method: "GET",
      operationId: "backtestRuns.validations.get",
      path: "/strategy-validations/{id}",
      summary: "Read one validation with its report when it has finished",
      tags,
    })
    .input(z.object({ id }).strict())
    .output(StrategyValidationRunSchema),
  list: validations
    .route({
      method: "GET",
      operationId: "backtestRuns.validations.list",
      path: "/strategy-validations",
      summary: "List the newest validations without their reports",
      tags,
    })
    .input(z.object({}).strict())
    .output(
      z.object({
        runs: z
          .array(StrategyValidationSummarySchema)
          .max(STRATEGY_VALIDATION_LIST_LIMIT),
      })
    ),
  submit: validations
    .route({
      method: "POST",
      operationId: "backtestRuns.validations.submit",
      path: "/strategy-validations",
      summary:
        "Queue a sealed validation of a strategy over stored daily bars (research only, no orders)",
      tags,
    })
    .input(StrategyValidationSubmitInputSchema)
    .output(StrategyValidationRunSchema),
};

export type StrategyValidationSubmitInput = z.input<
  typeof StrategyValidationSubmitInputSchema
>;
export type StrategyValidationSpec = z.infer<
  typeof StrategyValidationSubmitInputSchema
>;
export type StrategyValidationReport = z.infer<
  typeof StrategyValidationReportSchema
>;
export type StrategyValidationRun = z.infer<typeof StrategyValidationRunSchema>;
export type StrategyValidationSummary = z.infer<
  typeof StrategyValidationSummarySchema
>;
export type StrategyValidationClaimOutput = z.infer<
  typeof StrategyValidationClaimOutputSchema
>;
