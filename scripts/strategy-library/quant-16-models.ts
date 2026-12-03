// Typed catalog and repository-backed seeder for the 16 quant models from the quantfinance.ai
// Instagram carousel (2026-11-09, card vertex-quant-16-models-catalog).
// Writes exclusively through StrategyLibraryRepository (zero raw SQL). Research only.
import type { StrategyParam } from "@darkfactory/db/schema";
import {
  type CreateStrategyInput,
  createNodeDatabase,
  createStrategyLibraryRepository,
  DatabaseConflictError,
  STRATEGIES_MAX_LISTED,
  type StrategyLibraryRepository,
} from "@darkfactory/db/server";

export const QUANT_16_SOURCE_URL = "https://www.instagram.com/p/DfhdwYLISKb/";
export const QUANT_16_MARKET_NOTE_ID = "b947ef4a-1183-4949-9968-c726005ccfd8";
export const QUANT_16_MARKET_NOTE_THEME = "quant-model-validation";
export const QUANT_16_SECTION = "Quant models";
export const QUANT_16_SOURCE_REF =
  "docs/specs/strategies/quant-16-models-catalog.md";

const USAGE =
  "usage: bun run vertex:strategy-library:seed-quant-16 -- [--dry-run] (env DATABASE_URL)";

export type QuantModelCatalogEntry = Readonly<{
  slug: string;
  name: string;
  formula: string;
  whereItBreaks: string;
  howToValidate: string;
  tags: readonly string[];
  params: readonly StrategyParam[];
  academyLessons: readonly string[];
}>;

const buildDescription = (entry: QuantModelCatalogEntry): string => {
  const academyPart =
    entry.academyLessons.length === 0
      ? ""
      : ` Academy: ${entry.academyLessons.map((slug) => `/academy/${slug}`).join(", ")}.`;
  return (
    `${entry.formula} ` +
    `Where it breaks: ${entry.whereItBreaks} ` +
    `How to validate: ${entry.howToValidate} ` +
    `Source: quantfinance.ai carousel (2026-11-09, ${QUANT_16_SOURCE_URL}). ` +
    `Market note: ${QUANT_16_MARKET_NOTE_ID} (${QUANT_16_MARKET_NOTE_THEME}).` +
    `${academyPart} ` +
    `Spec: ${QUANT_16_SOURCE_REF}. Research only.`
  );
};

export const QUANT_16_MODELS: readonly QuantModelCatalogEntry[] = Object.freeze(
  [
    {
      academyLessons: [
        "linear-regression-alpha-r2",
        "fama-french-three-factor-model",
        "market-beta",
      ],
      formula:
        "Linear factor model r_t = alpha + beta' f_t + eps_t fit by ordinary least squares over a rolling window.",
      howToValidate: "OOS R^2, Newey-West t-stats, rolling beta stability.",
      name: "OLS / Factor Regression",
      params: [
        {
          default: 252,
          max: 1260,
          min: 30,
          name: "window_days",
          step: 21,
          title: "Estimation window (days)",
          type: "integer",
        },
        {
          default: 5,
          max: 30,
          min: 0,
          name: "newey_west_lags",
          step: 1,
          title: "Newey-West HAC lags",
          type: "integer",
        },
      ],
      slug: "ols-factor-regression",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "factor-regression",
        "ols",
        "newey-west",
      ],
      whereItBreaks: "Outliers and regime shifts break betas.",
    },
    {
      academyLessons: [],
      formula:
        "Penalized regression minimizing MSE + lambda * (alpha * L1 + (1 - alpha)/2 * L2) for correlated predictors.",
      howToValidate: "Nested purged walk-forward CV for lambda.",
      name: "Elastic Net",
      params: [
        {
          default: 0.5,
          max: 1,
          min: 0,
          name: "l1_ratio",
          step: 0.05,
          title: "L1/L2 mix ratio (alpha)",
          type: "decimal",
        },
        {
          default: 0.01,
          max: 10,
          min: 0.0001,
          name: "penalty_lambda",
          step: 0.001,
          title: "Regularization strength (lambda)",
          type: "decimal",
        },
        {
          default: 5,
          max: 10,
          min: 3,
          name: "cv_folds",
          step: 1,
          title: "Purged CV folds",
          type: "integer",
        },
      ],
      slug: "elastic-net",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "regularization",
        "elastic-net",
        "walk-forward-cv",
      ],
      whereItBreaks: "Shrinkage bias; lambda tuning can leak future info.",
    },
    {
      academyLessons: ["garch-volatility-clustering", "gjr-garch-down-moves"],
      formula:
        "Conditional variance recursion sigma_t^2 = omega + alpha * eps_{t-1}^2 + beta * sigma_{t-1}^2 forecasting volatility clustering.",
      howToValidate:
        "Ljung-Box on residual squares, QLIKE loss, VaR exceedances.",
      name: "GARCH(1,1)",
      params: [
        {
          default: 504,
          max: 2520,
          min: 126,
          name: "estimation_window",
          step: 21,
          title: "Estimation window (days)",
          type: "integer",
        },
        {
          default: "student-t",
          name: "distribution",
          options: ["normal", "student-t"],
          title: "Innovation distribution",
          type: "choice",
        },
      ],
      slug: "garch-1-1",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "volatility",
        "garch",
        "qlike",
      ],
      whereItBreaks:
        "Slow after jumps; treats positive and negative shocks symmetrically.",
    },
    {
      academyLessons: ["kalman-filter-noise-fade"],
      formula:
        "Recursive linear-Gaussian state-space filter (x_t = F x_{t-1} + w_t, y_t = H x_t + v_t) updating latent states via the Kalman gain.",
      howToValidate: "Innovations white-noise test, OOS residual stationarity.",
      name: "Kalman Filter",
      params: [
        {
          default: 0.0001,
          max: 1,
          min: 0.000_001,
          name: "process_noise_q",
          step: 0.0001,
          title: "Process noise variance (Q)",
          type: "decimal",
        },
        {
          default: 0.001,
          max: 1,
          min: 0.000_001,
          name: "observation_noise_r",
          step: 0.0001,
          title: "Observation noise variance (R)",
          type: "decimal",
        },
      ],
      slug: "kalman-filter",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "state-space",
        "kalman-filter",
      ],
      whereItBreaks: "Q and R need tuning; Gaussian noise only.",
    },
    {
      academyLessons: [
        "pairs-trading-spread-z-score",
        "mean-reversion-half-life",
      ],
      formula:
        "Stationary spread s_t = y_t - beta x_t between cointegrated series traded on standardized z-score mean reversion.",
      howToValidate:
        "OOS ADF on the spread, stable half-life, multiple-testing correction.",
      name: "Cointegration Pairs",
      params: [
        {
          default: 252,
          max: 756,
          min: 60,
          name: "lookback_days",
          step: 21,
          title: "Spread estimation window (days)",
          type: "integer",
        },
        {
          default: 2,
          max: 4,
          min: 0.5,
          name: "entry_z",
          step: 0.25,
          title: "Entry z-score threshold",
          type: "decimal",
        },
        {
          default: 0.5,
          max: 2,
          min: 0,
          name: "exit_z",
          step: 0.25,
          title: "Exit z-score threshold",
          type: "decimal",
        },
      ],
      slug: "cointegration-pairs",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "cointegration",
        "pairs",
        "mean-reversion",
      ],
      whereItBreaks: "The relationship can break permanently.",
    },
    {
      academyLessons: [],
      formula:
        "Latent discrete Markov chain P(s_t = j | s_{t-1} = i) = A_ij with state-conditional emissions inferred via the forward filter.",
      howToValidate: "Filtered probabilities only, OOS regime persistence.",
      name: "Hidden Markov Model",
      params: [
        {
          default: 2,
          max: 5,
          min: 2,
          name: "num_states",
          step: 1,
          title: "Number of latent regimes",
          type: "integer",
        },
        {
          default: 756,
          max: 2520,
          min: 252,
          name: "fit_window_days",
          step: 63,
          title: "Rolling fit window (days)",
          type: "integer",
        },
      ],
      slug: "hidden-markov-model",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "regime",
        "hmm",
      ],
      whereItBreaks: "Lagging signals, unstable states.",
    },
    {
      academyLessons: [],
      formula:
        "Spectral decomposition Sigma = Q Lambda Q' of the return covariance or correlation matrix into orthogonal statistical factors.",
      howToValidate:
        "Eigenvector stability across windows, OOS risk bias test.",
      name: "PCA",
      params: [
        {
          default: 3,
          max: 20,
          min: 1,
          name: "num_components",
          step: 1,
          title: "Principal components (k)",
          type: "integer",
        },
        {
          default: 252,
          max: 1260,
          min: 60,
          name: "window_days",
          step: 21,
          title: "Covariance window (days)",
          type: "integer",
        },
      ],
      slug: "pca",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "pca",
        "factor-risk",
      ],
      whereItBreaks: "Unstable eigenvectors, hard to interpret.",
    },
    {
      academyLessons: [
        "value-at-risk-and-expected-shortfall",
        "fat-tails-student-t",
      ],
      formula:
        "Tail-loss quantile VaR_alpha and conditional tail expectation ES_alpha = -E[R | R <= -VaR_alpha] at confidence 1 - alpha.",
      howToValidate: "Kupiec and Christoffersen tests, exceedance count.",
      name: "VaR / Expected Shortfall",
      params: [
        {
          default: 0.99,
          max: 0.999,
          min: 0.9,
          name: "confidence_level",
          step: 0.005,
          title: "Confidence level (1 - alpha)",
          type: "decimal",
        },
        {
          default: 1,
          max: 20,
          min: 1,
          name: "horizon_days",
          step: 1,
          title: "Risk horizon (days)",
          type: "integer",
        },
        {
          default: 252,
          max: 1260,
          min: 60,
          name: "window_days",
          step: 21,
          title: "Lookback window (days)",
          type: "integer",
        },
      ],
      slug: "var-expected-shortfall",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "tail-risk",
        "var",
        "expected-shortfall",
      ],
      whereItBreaks: "Underestimates tails; VaR ignores severity.",
    },
    {
      academyLessons: ["efficient-frontier-markowitz"],
      formula:
        "Markowitz quadratic program max_w w' mu - (lambda / 2) w' Sigma w subject to budget and weight bounds.",
      howToValidate: "Realized vs forecast vol, input sensitivity, turnover.",
      name: "Mean-Variance",
      params: [
        {
          default: 2,
          max: 20,
          min: 0.1,
          name: "risk_aversion",
          step: 0.1,
          title: "Risk aversion (lambda)",
          type: "decimal",
        },
        {
          default: 0.25,
          max: 1,
          min: 0.05,
          name: "max_weight",
          step: 0.05,
          title: "Single-asset weight cap",
          type: "decimal",
        },
      ],
      slug: "mean-variance",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "portfolio",
        "mean-variance",
        "markowitz",
      ],
      whereItBreaks: "Error maximizer, extreme weights.",
    },
    {
      academyLessons: ["risk-parity-inverse-volatility"],
      formula:
        "Equal marginal risk contributions w_i (Sigma w)_i = sigma_p^2 / N, or Hierarchical Risk Parity via tree clustering and recursive bisection.",
      howToValidate: "Realized risk contributions vs target, stress drawdowns.",
      name: "Risk Parity / HRP",
      params: [
        {
          default: "hrp",
          name: "method",
          options: ["erc", "hrp"],
          title: "Allocation method",
          type: "choice",
        },
        {
          default: 126,
          max: 504,
          min: 21,
          name: "vol_window_days",
          step: 21,
          title: "Volatility/covariance window (days)",
          type: "integer",
        },
      ],
      slug: "risk-parity-hrp",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "portfolio",
        "risk-parity",
        "hrp",
      ],
      whereItBreaks: "Needs leverage, rate sensitivity.",
    },
    {
      academyLessons: [
        "black-scholes-call-price",
        "put-call-parity-call-minus-put",
        "volatility-smile-and-skew",
        "delta-hedging-a-short-call",
      ],
      formula:
        "Closed-form European option price C = S N(d_1) - K e^{-rT} N(d_2) under constant volatility and frictionless delta hedging.",
      howToValidate:
        "Calibrate to the IV surface, put-call parity, hedging P&L attribution.",
      name: "Black-Scholes",
      params: [],
      slug: "black-scholes",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "options",
        "black-scholes",
        "iv-surface",
      ],
      whereItBreaks: "Ignores smile, jumps and costs.",
    },
    {
      academyLessons: ["monte-carlo-simulation", "faster-monte-carlo"],
      formula:
        "Pathwise expectation E[e^{-rT} f(S_T)] estimated by averaging N simulated stochastic trajectories.",
      howToValidate:
        "Standard-error check, analytic benchmark, variance reduction.",
      name: "Monte Carlo Simulation",
      params: [
        {
          default: 10_000,
          max: 1_000_000,
          min: 1000,
          name: "num_paths",
          step: 1000,
          title: "Simulated paths (N)",
          type: "integer",
        },
        {
          default: "antithetic",
          name: "variance_reduction",
          options: ["none", "antithetic", "control-variate"],
          title: "Variance reduction",
          type: "choice",
        },
      ],
      slug: "monte-carlo-simulation",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "simulation",
        "monte-carlo",
      ],
      whereItBreaks: "Slow; error shrinks as 1/sqrt(N).",
    },
    {
      academyLessons: [],
      formula:
        "Additive tree ensemble F_M(x) = sum_{m=1}^M eta * h_m(x) sequentially fitting shallow trees to negative loss gradients.",
      howToValidate:
        "Purged K-fold + embargo, deflated Sharpe, stable feature importance.",
      name: "Gradient Boosting",
      params: [
        {
          default: 3,
          max: 8,
          min: 1,
          name: "max_depth",
          step: 1,
          title: "Maximum tree depth",
          type: "integer",
        },
        {
          default: 0.05,
          max: 0.3,
          min: 0.005,
          name: "learning_rate",
          step: 0.005,
          title: "Shrinkage learning rate (eta)",
          type: "decimal",
        },
        {
          default: 200,
          max: 2000,
          min: 20,
          name: "n_estimators",
          step: 20,
          title: "Number of boosting rounds",
          type: "integer",
        },
        {
          default: 0.01,
          max: 0.1,
          min: 0,
          name: "embargo_pct",
          step: 0.005,
          title: "Purged CV embargo fraction",
          type: "decimal",
        },
      ],
      slug: "gradient-boosting",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "ml",
        "gradient-boosting",
        "deflated-sharpe",
      ],
      whereItBreaks: "Overfits low signal-to-noise data.",
    },
    {
      academyLessons: [],
      formula:
        "Deep sequence architectures using gated recurrence or scaled dot-product self-attention over lagged multi-feature windows.",
      howToValidate:
        "Walk-forward, multiple seeds, ablations, cost-adjusted P&L.",
      name: "LSTM / Transformer",
      params: [
        {
          default: 60,
          max: 256,
          min: 10,
          name: "sequence_length",
          step: 5,
          title: "Input sequence length (bars)",
          type: "integer",
        },
        {
          default: 5,
          max: 20,
          min: 3,
          name: "num_seeds",
          step: 1,
          title: "Validation random seeds",
          type: "integer",
        },
      ],
      slug: "lstm-transformer",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "deep-learning",
        "sequence-model",
      ],
      whereItBreaks: "Data hungry, overfits, opaque.",
    },
    {
      academyLessons: [],
      formula:
        "Sequential policy optimization max_pi E[sum_t gamma^t r(s_t, a_t)] learning actions from state transitions and risk-adjusted rewards.",
      howToValidate:
        "Realistic LOB sim, shortfall vs TWAP/VWAP, unseen regimes.",
      name: "Reinforcement Learning",
      params: [
        {
          default: 0.99,
          max: 0.999,
          min: 0.8,
          name: "discount_gamma",
          step: 0.005,
          title: "Reward discount factor (gamma)",
          type: "decimal",
        },
      ],
      slug: "reinforcement-learning",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "rl",
        "execution",
        "lob-sim",
      ],
      whereItBreaks: "Sim-to-real gap, unstable training.",
    },
    {
      academyLessons: [],
      formula:
        "Optimal execution schedule minimizing E[IS] + lambda * Var[IS] under linear permanent impact gamma*v and temporary impact eta*v.",
      howToValidate: "Implementation shortfall vs arrival, recalibrate impact.",
      name: "Almgren-Chriss",
      params: [
        {
          default: 60,
          max: 390,
          min: 5,
          name: "horizon_minutes",
          step: 5,
          title: "Execution horizon (minutes)",
          type: "integer",
        },
        {
          default: 0.000_001,
          max: 0.01,
          min: 0,
          name: "risk_aversion",
          step: 0.000_001,
          title: "Execution risk aversion (lambda)",
          type: "decimal",
        },
      ],
      slug: "almgren-chriss",
      tags: [
        "instagram-carousel",
        "research-only",
        "quant-model",
        "execution",
        "almgren-chriss",
        "market-impact",
      ],
      whereItBreaks: "Simple impact model.",
    },
  ]
);

/** Converts one catalog entry into the repository create payload (no presets, no deploy authority). */
export const toStrategyCreateInput = (
  entry: QuantModelCatalogEntry
): CreateStrategyInput => ({
  description: buildDescription(entry),
  externalValidation: null,
  favorite: false,
  kind: "python",
  name: entry.name,
  params: entry.params.map((param) => ({ ...param })),
  priority: "normal",
  section: QUANT_16_SECTION,
  slug: entry.slug,
  sourceRef: QUANT_16_SOURCE_REF,
  status: "idea",
  tags: [...entry.tags],
});

export type Quant16SeedResult = Readonly<{
  created: readonly string[];
  skipped: readonly string[];
}>;

export type SeedRepository = Pick<StrategyLibraryRepository, "list" | "create">;

/**
 * Seeds missing catalog entries through StrategyLibraryRepository.create (zero raw SQL).
 * Existing slugs are kept untouched so reruns are safe and idempotent.
 */
export const seedQuant16Models = async (
  repository: SeedRepository,
  entries: readonly QuantModelCatalogEntry[] = QUANT_16_MODELS
): Promise<Quant16SeedResult> => {
  const existing = await repository.list({ limit: STRATEGIES_MAX_LISTED });
  const existingSlugs = new Set(existing.map((row) => row.slug));
  const created: string[] = [];
  const skipped: string[] = [];
  for (const entry of entries) {
    if (existingSlugs.has(entry.slug)) {
      skipped.push(entry.slug);
      continue;
    }
    try {
      await repository.create(toStrategyCreateInput(entry));
      created.push(entry.slug);
    } catch (error) {
      if (error instanceof DatabaseConflictError) {
        skipped.push(entry.slug);
        continue;
      }
      throw error;
    }
  }
  return { created, skipped };
};

export type CliIo = Readonly<{
  env: NodeJS.ProcessEnv;
  stdout: Pick<NodeJS.WriteStream, "write">;
  stderr: Pick<NodeJS.WriteStream, "write">;
}>;

const run = async (
  argv: readonly string[],
  env: NodeJS.ProcessEnv
): Promise<string> => {
  if (argv.includes("--help") || argv.includes("-h")) return USAGE;
  const dryRun = argv.includes("--dry-run");
  const unknown = argv.filter((arg) => arg !== "--dry-run");
  if (unknown.length > 0) throw new Error(USAGE);
  if (dryRun) {
    return JSON.stringify({
      count: QUANT_16_MODELS.length,
      dryRun: true,
      marketNoteId: QUANT_16_MARKET_NOTE_ID,
      section: QUANT_16_SECTION,
      slugs: QUANT_16_MODELS.map((entry) => entry.slug),
    });
  }
  const databaseUrl = env["DATABASE_URL"];
  if (databaseUrl === undefined || databaseUrl === "") {
    throw new Error("DATABASE_URL is required");
  }
  const resource = createNodeDatabase({ connectionString: databaseUrl });
  try {
    const result = await seedQuant16Models(
      createStrategyLibraryRepository(resource.db)
    );
    return JSON.stringify(result);
  } finally {
    await resource.close();
  }
};

/** Runs the 16 quant models seed CLI and returns the exit code (0 on success). */
export const runQuant16ModelsSeed = async (
  argv: readonly string[],
  io: CliIo
): Promise<number> => {
  try {
    io.stdout.write(`${await run(argv, io.env)}\n`);
    return 0;
  } catch (error) {
    io.stderr.write(
      `quant-16 seed failed: ${error instanceof Error ? error.message : String(error)}\n`
    );
    return 1;
  }
};
