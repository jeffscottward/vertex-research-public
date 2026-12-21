import {
  DatabaseConflictError,
  type PaperFillRecord,
  type PaperLedgerState,
  PaperOrderNotFoundError,
  type PaperOrderRecord,
  PaperOrderStateError,
  type PaperOrdersRepository,
  type PaperPositionRecord,
} from "@darkfactory/db/server";
import type { SemanticEvent } from "@darkfactory/observability/port";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import type { JevVerdictOutput } from "../contracts/jev-verdict.ts";
import type {
  PaperAccountSummary,
  PaperFillRecordOutput,
  PaperJevAdvisory,
  PaperOrderRecordOutput,
  PaperPositionRecordOutput,
} from "../contracts/paper-orders.ts";
import type {
  VertexComboInput,
  VertexOrderInput,
} from "../contracts/vertex-orders.ts";
import type { ApiContext } from "./context.ts";
import {
  classifyStructure,
  type FinalGateOrder,
  isRiskReducing,
  type StructureKind,
} from "./final-order-gate.ts";
import { readCachedJevVerdict } from "./jev-verdict.ts";
import { requireOperator } from "./operator-access.ts";
import {
  CONFIRM_TTL_MS,
  consumeConfirmToken,
  issueConfirmToken,
} from "./vertex-orders-confirm.ts";
import {
  contractLabel,
  evaluateCombo,
  evaluateOpeningCombo,
  evaluateOrder,
  type GatewayOpenOrder,
  type OrderAccount,
  type PremiumCaps,
} from "./vertex-orders-rules.ts";

// Isolated paper-only options order router (LuxAlgo gap P7).
// Strictly paper identity: zero imports of live bridge, arming, or live order env vars.
// Enforces defined-risk options rules, the 2% max-loss gate, 6% LEAPS / 2% short-dated per-name
// premium caps, buying-power checks, and domain-separated HMAC confirmation tokens.

const CONTRACT_MULTIPLIER = 100;
const MAX_LOSS_PCT = 2;
const MIN_SECRET_LENGTH = 32;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMITS = { preview: 30, submit: 10 } as const;
const VALUATION_NOTE = "Marked at entry · no live IBKR option feed";
const PAPER_CAPS: PremiumCaps = {
  leapsMinDays: 365,
  leapsPct: 6,
  shortPct: 2,
};

interface PaperOrdersDeps {
  jevVerdict: (symbol: string) => JevVerdictOutput | null;
  now: () => Date;
}

let dependencies: PaperOrdersDeps | undefined;
const deps = (): PaperOrdersDeps => {
  dependencies ??= {
    jevVerdict: (symbol) => readCachedJevVerdict(symbol),
    now: () => new Date(),
  };
  return dependencies;
};

export const setPaperOrdersDependenciesForTesting = (
  next: PaperOrdersDeps | undefined
): void => {
  dependencies = next;
  rateBuckets.clear();
};

const rateBuckets = new Map<string, number[]>();
const round2 = (value: number): number => Math.round(value * 100) / 100;

const allowRate = (key: string, max: number, nowMs: number): boolean => {
  const recent = (rateBuckets.get(key) ?? []).filter(
    (t) => t > nowMs - RATE_WINDOW_MS
  );
  if (recent.length >= max) {
    rateBuckets.set(key, recent);
    return false;
  }
  recent.push(nowMs);
  rateBuckets.set(key, recent);
  return true;
};

type Failures = Readonly<{
  AUDIT_UNAVAILABLE: (options?: { message?: string }) => Error;
  CONFLICT: (options?: { message?: string }) => Error;
  CONFIRM_INVALID: (options?: { message?: string }) => Error;
  FORBIDDEN: (options?: { message?: string }) => Error;
  NOT_CONFIGURED: (options?: { message?: string }) => Error;
  NOT_FOUND: (options?: { message?: string }) => Error;
  ORDER_REJECTED: (options?: { message?: string }) => Error;
  RATE_LIMITED: (options?: { message?: string }) => Error;
  UNAUTHORIZED: (options?: { message?: string }) => Error;
}>;

const api = implement(appContract).$context<ApiContext>();

type OperatorContext = ApiContext &
  Readonly<{
    callerCanWrite?: boolean;
    principal: Readonly<{ userId: string }>;
  }>;

const userOf = (context: OperatorContext): string => context.principal.userId;

const requirePaperWriter = api
  .$context<OperatorContext>()
  .middleware(async ({ context, next, errors }) => {
    const failures = errors as unknown as Failures;
    if (context.agentApiKeyPresented === true) {
      throw failures.FORBIDDEN({
        message: "Agent API keys cannot submit or modify paper orders.",
      });
    }
    if (context.callerCanWrite !== true) {
      throw failures.FORBIDDEN({
        message: "Write access is required for paper order actions.",
      });
    }
    return await next({});
  });

const repoOf = (
  context: ApiContext,
  failures: Failures
): PaperOrdersRepository => {
  const repo = context.repositories.paperOrders;
  if (repo === undefined) {
    throw failures.NOT_CONFIGURED({
      message: "Paper orders repository is not configured.",
    });
  }
  return repo;
};

const confirmSecretOf = (context: ApiContext, failures: Failures): string => {
  const raw = context.paperOrdersConfirmSecret ?? "";
  if (raw.length < MIN_SECRET_LENGTH) {
    throw failures.NOT_CONFIGURED({
      message: "Paper order confirm secret is not configured.",
    });
  }
  return `paper-orders-confirm:${raw}`;
};

const rateCheck = (
  context: OperatorContext,
  failures: Failures,
  bucket: keyof typeof RATE_LIMITS
): void => {
  const key = `${userOf(context)}:${bucket}`;
  if (!allowRate(key, RATE_LIMITS[bucket], deps().now().getTime())) {
    throw failures.RATE_LIMITED({
      message: "Too many paper order requests; wait a minute.",
    });
  }
};

const emitPaperAudit = async (
  context: OperatorContext,
  failures: Failures,
  action: string,
  outcome: "success" | "failure",
  attributes: Readonly<Record<string, string | number | boolean>>
): Promise<void> => {
  if (context.semanticEvents === undefined) return;
  const event: SemanticEvent = {
    action,
    attributes: { identity: "paper", userId: userOf(context), ...attributes },
    correlation: {
      ...(context.span?.correlation ?? {}),
      procedure: `paperOrders.${action}`,
      requestId: context.requestId,
    },
    entityType: "paper-option-order",
    eventId: crypto.randomUUID(),
    name: `vertex.paper_order.${action}`,
    occurredAt: deps().now().toISOString(),
    outcome,
    source: "api",
  };
  try {
    const result = await context.semanticEvents.emit(event);
    if (result.structuredEvent !== "emitted") {
      throw new Error("not emitted");
    }
  } catch {
    throw failures.AUDIT_UNAVAILABLE({
      message: "Paper order audit record could not be written.",
    });
  }
};

const summarizeAccount = (state: PaperLedgerState): PaperAccountSummary => {
  const openPositionValue = round2(
    state.positions.reduce(
      (sum, p) => sum + p.quantity * p.avgPrice * CONTRACT_MULTIPLIER,
      0
    )
  );
  const netLiquidation = round2(state.account.cash + openPositionValue);
  const buyingPower = round2(
    state.account.cash - state.account.reservedCollateral
  );
  const realizedPnl = round2(
    state.fills.reduce((sum, f) => sum + (f.realizedPnl ?? 0), 0)
  );
  return {
    buyingPower,
    cash: state.account.cash,
    identity: "paper",
    netLiquidation,
    openPositionValue,
    realizedPnl,
    reservedCollateral: state.account.reservedCollateral,
    resetCount: state.account.resetCount,
    startingCash: state.account.startingCash,
    valuationNote: VALUATION_NOTE,
  };
};

const mapOrderOut = (o: PaperOrderRecord): PaperOrderRecordOutput => ({
  collateralDelta: o.collateralDelta,
  createdAt: o.createdAt.toISOString(),
  fillPrice: o.fillPrice,
  id: o.id,
  identity: "paper",
  kind: o.kind,
  legs: [...o.legs],
  limitPrice: o.limitPrice,
  maxLoss: o.maxLoss,
  orderRef: o.orderRef,
  quantity: o.quantity,
  side: o.side,
  status: o.status,
  structure: o.structure,
  symbol: o.symbol,
  updatedAt: o.updatedAt.toISOString(),
});

const mapPositionOut = (p: PaperPositionRecord): PaperPositionRecordOutput => ({
  avgPrice: p.avgPrice,
  expiry: p.expiry,
  id: p.id,
  identity: "paper",
  markValue: round2(p.quantity * p.avgPrice * CONTRACT_MULTIPLIER),
  quantity: p.quantity,
  right: p.right,
  strike: p.strike,
  symbol: p.symbol,
  updatedAt: p.updatedAt.toISOString(),
});

const mapFillOut = (f: PaperFillRecord): PaperFillRecordOutput => ({
  fillPrice: f.fillPrice,
  filledAt: f.filledAt.toISOString(),
  id: f.id,
  identity: "paper",
  kind: f.kind,
  label: f.label,
  netCashDelta: f.netCashDelta,
  orderId: f.orderId,
  quantity: f.quantity,
  realizedPnl: f.realizedPnl,
  symbol: f.symbol,
});

const toOrderAccount = (state: PaperLedgerState): OrderAccount => {
  const summary = summarizeAccount(state);
  const workingOrders: GatewayOpenOrder[] = state.orders
    .filter((o) => o.status === "working")
    .map((o, idx) => {
      const singleLeg = o.kind === "single" ? o.legs[0] : undefined;
      return {
        expiry: singleLeg === undefined ? null : singleLeg.expiry,
        limitPrice: o.limitPrice,
        orderRef: o.orderRef,
        orderType: "LMT",
        permId: idx + 1,
        quantity: o.quantity,
        right: singleLeg === undefined ? null : singleLeg.right,
        secType: o.kind === "combo" ? "BAG" : "OPT",
        side: o.side,
        status: "Submitted",
        strike: singleLeg === undefined ? null : singleLeg.strike,
        symbol: o.symbol,
      };
    });
  return {
    caps: PAPER_CAPS,
    gates: { killSwitch: false, optionsOnly: true },
    netLiquidation: summary.netLiquidation,
    openOrders: workingOrders,
    positions: state.positions.map((p) => ({
      expiry: p.expiry,
      premium:
        p.quantity > 0
          ? round2(p.quantity * p.avgPrice * CONTRACT_MULTIPLIER)
          : 0,
      quantity: p.quantity,
      right: p.right,
      secType: "OPT",
      strike: p.strike,
      symbol: p.symbol,
    })),
  };
};

const jevAdvisoryFor = (symbol: string): PaperJevAdvisory => {
  const cached = deps().jevVerdict(symbol);
  if (cached === null) return { stance: null, state: "none" };
  return {
    stance: cached.verdict?.stance ?? null,
    state: cached.state,
  };
};

const singleActionString = (order: VertexOrderInput): string =>
  `paper:order:${JSON.stringify(order)}`;

const comboActionString = (order: VertexComboInput): string =>
  `paper:combo:${JSON.stringify(order)}`;

const checkMaxLossAndBuyingPower = (
  params: Readonly<{
    buyingPower: number;
    maxLoss: number | null;
    nlv: number;
    requiredBuyingPower: number;
  }>
): { maxLossPct: number | null; reasons: string[] } => {
  const { buyingPower, maxLoss, nlv, requiredBuyingPower } = params;
  const reasons: string[] = [];
  if (!(nlv > 0)) {
    reasons.push(
      "Paper account net liquidation is not positive: no new positions."
    );
    return { maxLossPct: null, reasons };
  }
  let maxLossPct: number | null = null;
  if (maxLoss !== null) {
    maxLossPct = round2((maxLoss / nlv) * 100);
    const limit = round2((nlv * MAX_LOSS_PCT) / 100);
    if (maxLoss > limit + 1e-6) {
      reasons.push(
        `Max loss $${maxLoss} is ${maxLossPct}%; the limit is ${MAX_LOSS_PCT}% ($${limit}).`
      );
    }
  }
  if (requiredBuyingPower > buyingPower + 1e-6) {
    reasons.push(
      `Insufficient paper buying power ($${buyingPower}) for required $${round2(requiredBuyingPower)}.`
    );
  }
  return { maxLossPct, reasons };
};

const reviewSinglePaperOrder = (
  order: VertexOrderInput,
  state: PaperLedgerState,
  now: Date
) => {
  const account = toOrderAccount(state);
  const summary = summarizeAccount(state);
  const base = evaluateOrder(order, account, now);
  const gateOrder: FinalGateOrder = {
    engine: "paper-ticket",
    legs: [
      {
        expiry: order.expiry,
        ratio: 1,
        right: order.right,
        secType: order.secType,
        side: order.side,
        strike: order.strike,
      },
    ],
    limitPrice: order.limitPrice,
    quantity: order.quantity,
    reason: "paper-single",
    symbol: order.symbol,
  };
  const reducing = isRiskReducing(gateOrder, account.positions);
  if (reducing) {
    return {
      maxLoss: null,
      maxLossPct: null,
      review: base,
      structure: "risk-reducing" as StructureKind,
    };
  }
  const classified = classifyStructure(gateOrder);
  const reasons = [...base.reasons];
  for (const r of classified.reasons) reasons.push(r);
  const required = round2(
    order.limitPrice * order.quantity * CONTRACT_MULTIPLIER
  );
  const check = checkMaxLossAndBuyingPower({
    buyingPower: summary.buyingPower,
    maxLoss: classified.maxLoss,
    nlv: summary.netLiquidation,
    requiredBuyingPower: required,
  });
  for (const r of check.reasons) reasons.push(r);
  return {
    maxLoss: classified.maxLoss,
    maxLossPct: check.maxLossPct,
    review: {
      ...base,
      accepted: reasons.length === 0,
      reasons,
    },
    structure: classified.kind,
  };
};

const comboWingWidth = (order: VertexComboInput): number => {
  const groups = new Map<string, VertexComboInput["legs"][number][]>();
  for (const leg of order.legs) {
    const key = `${leg.expiry}:${leg.right}`;
    const list = groups.get(key) ?? [];
    list.push(leg);
    groups.set(key, list);
  }
  const widths: number[] = [];
  for (const list of groups.values()) {
    if (list.length === 2) {
      widths.push(
        Math.abs(
          (list[0] as VertexComboInput["legs"][number]).strike -
            (list[1] as VertexComboInput["legs"][number]).strike
        )
      );
    }
  }
  // A 4-leg same-expiry iron butterfly shares a center strike between its put and call wings,
  // so only one wing can finish in the money (collateral = max wing, not sum of both wings).
  const isSharedCenterFly =
    order.legs.length === 4 &&
    widths.length === 2 &&
    order.legs.some(
      (a) =>
        a.right === "P" &&
        order.legs.some(
          (b) =>
            b.right === "C" &&
            b.expiry === a.expiry &&
            b.strike === a.strike &&
            b.side === a.side
        )
    );
  return isSharedCenterFly
    ? Math.max(...widths)
    : widths.reduce((sum, w) => sum + w, 0);
};

const computeComboCollateralDelta = (
  order: VertexComboInput,
  structure: StructureKind,
  state: PaperLedgerState
): number => {
  const width = comboWingWidth(order);
  const notionalWidth = round2(width * order.quantity * CONTRACT_MULTIPLIER);
  if (structure === "credit-vertical" || structure === "iron-butterfly")
    return notionalWidth;
  if (structure === "risk-reducing") {
    const closesCreditSpread =
      order.limitPrice > 0 &&
      order.legs.some((leg) => {
        const held = state.positions.find(
          (p) =>
            p.symbol === order.symbol &&
            p.expiry === leg.expiry &&
            p.strike === leg.strike &&
            p.right === leg.right
        );
        return held !== undefined && held.quantity < 0 && leg.side === "BUY";
      });
    return closesCreditSpread ? -notionalWidth : 0;
  }
  return 0;
};

const reviewComboPaperOrder = (
  order: VertexComboInput,
  state: PaperLedgerState,
  now: Date
) => {
  const account = toOrderAccount(state);
  const summary = summarizeAccount(state);
  const gateOrder: FinalGateOrder = {
    engine: "paper-ticket",
    legs: order.legs.map((l) => ({
      expiry: l.expiry,
      ratio: l.ratio,
      right: l.right,
      secType: "OPT",
      side: l.side,
      strike: l.strike,
    })),
    limitPrice: order.limitPrice,
    quantity: order.quantity,
    reason: "paper-combo",
    symbol: order.symbol,
  };
  const reducing = isRiskReducing(gateOrder, account.positions);
  if (reducing) {
    const closeReview = evaluateCombo(order, account, now);
    return {
      collateralDelta: computeComboCollateralDelta(
        order,
        "risk-reducing",
        state
      ),
      maxLoss: null,
      maxLossPct: null,
      review: closeReview,
      structure: "risk-reducing" as StructureKind,
    };
  }
  const openReview = evaluateOpeningCombo(order, account, now, {
    allowZeroDte: true,
  });
  const classified = classifyStructure(gateOrder, {
    allowIronButterfly: true,
  });
  const reasons = [...openReview.reasons];
  for (const r of classified.reasons) reasons.push(r);
  const required = classified.maxLoss ?? 0;
  const check = checkMaxLossAndBuyingPower({
    buyingPower: summary.buyingPower,
    maxLoss: classified.maxLoss,
    nlv: summary.netLiquidation,
    requiredBuyingPower: required,
  });
  for (const r of check.reasons) reasons.push(r);
  return {
    collateralDelta: computeComboCollateralDelta(order, classified.kind, state),
    maxLoss: classified.maxLoss,
    maxLossPct: check.maxLossPct,
    review: {
      ...openReview,
      accepted: reasons.length === 0,
      reasons,
    },
    structure: classified.kind,
  };
};

const mapRepositoryError = (error: unknown, failures: Failures): never => {
  if (error instanceof PaperOrderNotFoundError) {
    throw failures.NOT_FOUND({ message: error.message });
  }
  if (
    error instanceof DatabaseConflictError ||
    error instanceof PaperOrderStateError
  ) {
    throw failures.CONFLICT({ message: error.message });
  }
  throw error;
};

const status = api.paperOrders.status
  .use(requireOperator)
  .handler(async ({ context, errors }) => {
    const failures = errors as unknown as Failures;
    const state = await repoOf(context, failures).getState(userOf(context));
    return {
      account: summarizeAccount(state),
      fills: state.fills.map(mapFillOut),
      identity: "paper" as const,
      orders: state.orders.map(mapOrderOut),
      positions: state.positions.map(mapPositionOut),
    };
  });

const preview = api.paperOrders.preview
  .use(requireOperator)
  .use(requirePaperWriter)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    rateCheck(context, failures, "preview");
    const secret = confirmSecretOf(context, failures);
    const state = await repoOf(context, failures).getState(userOf(context));
    const now = deps().now();
    const evaluated = reviewSinglePaperOrder(input, state, now);
    const jevAdvisory = jevAdvisoryFor(input.symbol);
    if (!evaluated.review.accepted) {
      return {
        confirmToken: null,
        expiresAt: null,
        identity: "paper" as const,
        jevAdvisory,
        maxLoss: evaluated.maxLoss,
        maxLossPct: evaluated.maxLossPct,
        review: evaluated.review,
        structure: evaluated.structure,
      };
    }
    const expiresAt = now.getTime() + CONFIRM_TTL_MS;
    const confirmToken = await issueConfirmToken(secret, {
      action: singleActionString(input),
      expiresAt,
      nonce: `paper-${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
      userId: userOf(context),
    });
    return {
      confirmToken,
      expiresAt: new Date(expiresAt).toISOString(),
      identity: "paper" as const,
      jevAdvisory,
      maxLoss: evaluated.maxLoss,
      maxLossPct: evaluated.maxLossPct,
      review: evaluated.review,
      structure: evaluated.structure,
    };
  });

const submit = api.paperOrders.submit
  .use(requireOperator)
  .use(requirePaperWriter)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    rateCheck(context, failures, "submit");
    const secret = confirmSecretOf(context, failures);
    const now = deps().now();
    const claims = await consumeConfirmToken(
      secret,
      input.confirmToken,
      { action: singleActionString(input.order), userId: userOf(context) },
      now.getTime()
    );
    if (claims === null) {
      throw failures.CONFIRM_INVALID();
    }
    const repo = repoOf(context, failures);
    const state = await repo.getState(userOf(context));
    const evaluated = reviewSinglePaperOrder(input.order, state, now);
    if (!evaluated.review.accepted) {
      throw failures.ORDER_REJECTED({
        message: evaluated.review.reasons.join(" "),
      });
    }
    const label = `${contractLabel(input.order)} ${input.order.side} x${input.order.quantity}`;
    await emitPaperAudit(context, failures, "submit", "success", {
      fillImmediately: input.fillImmediately,
      orderRef: claims.nonce,
      structure: evaluated.structure,
      symbol: input.order.symbol,
    });
    try {
      const created = await repo.createOrder({
        collateralDelta: 0,
        fillImmediately: input.fillImmediately,
        kind: "single",
        label,
        legs: [
          {
            expiry: input.order.expiry,
            ratio: 1,
            right: input.order.right === "P" ? "P" : "C",
            side: input.order.side,
            strike: input.order.strike,
          },
        ],
        limitPrice: input.order.limitPrice,
        maxLoss: evaluated.maxLoss,
        orderRef: claims.nonce,
        quantity: input.order.quantity,
        side: input.order.side,
        structure: evaluated.structure,
        symbol: input.order.symbol,
        userId: userOf(context),
      });
      return {
        fill: created.fill === null ? null : mapFillOut(created.fill),
        identity: "paper" as const,
        message:
          created.fill === null
            ? "Paper order recorded as working in PostgreSQL ledger."
            : "Paper order filled in PostgreSQL ledger (no IBKR connection).",
        order: mapOrderOut(created.order),
      };
    } catch (error) {
      return mapRepositoryError(error, failures);
    }
  });

const comboPreview = api.paperOrders.comboPreview
  .use(requireOperator)
  .use(requirePaperWriter)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    rateCheck(context, failures, "preview");
    const secret = confirmSecretOf(context, failures);
    const state = await repoOf(context, failures).getState(userOf(context));
    const now = deps().now();
    const evaluated = reviewComboPaperOrder(input, state, now);
    const jevAdvisory = jevAdvisoryFor(input.symbol);
    if (!evaluated.review.accepted) {
      return {
        confirmToken: null,
        expiresAt: null,
        identity: "paper" as const,
        jevAdvisory,
        maxLoss: evaluated.maxLoss,
        maxLossPct: evaluated.maxLossPct,
        review: evaluated.review,
        structure: evaluated.structure,
      };
    }
    const expiresAt = now.getTime() + CONFIRM_TTL_MS;
    const confirmToken = await issueConfirmToken(secret, {
      action: comboActionString(input),
      expiresAt,
      nonce: `paper-${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
      userId: userOf(context),
    });
    return {
      confirmToken,
      expiresAt: new Date(expiresAt).toISOString(),
      identity: "paper" as const,
      jevAdvisory,
      maxLoss: evaluated.maxLoss,
      maxLossPct: evaluated.maxLossPct,
      review: evaluated.review,
      structure: evaluated.structure,
    };
  });

const comboSubmit = api.paperOrders.comboSubmit
  .use(requireOperator)
  .use(requirePaperWriter)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    rateCheck(context, failures, "submit");
    const secret = confirmSecretOf(context, failures);
    const now = deps().now();
    const claims = await consumeConfirmToken(
      secret,
      input.confirmToken,
      { action: comboActionString(input.order), userId: userOf(context) },
      now.getTime()
    );
    if (claims === null) {
      throw failures.CONFIRM_INVALID();
    }
    const repo = repoOf(context, failures);
    const state = await repo.getState(userOf(context));
    const evaluated = reviewComboPaperOrder(input.order, state, now);
    if (!evaluated.review.accepted) {
      throw failures.ORDER_REJECTED({
        message: evaluated.review.reasons.join(" "),
      });
    }
    await emitPaperAudit(context, failures, "comboSubmit", "success", {
      fillImmediately: input.fillImmediately,
      orderRef: claims.nonce,
      structure: evaluated.structure,
      symbol: input.order.symbol,
    });
    try {
      const created = await repo.createOrder({
        collateralDelta: evaluated.collateralDelta,
        fillImmediately: input.fillImmediately,
        kind: "combo",
        label: evaluated.review.label,
        legs: input.order.legs,
        limitPrice: input.order.limitPrice,
        maxLoss: evaluated.maxLoss,
        orderRef: claims.nonce,
        quantity: input.order.quantity,
        side: "COMBO",
        structure: evaluated.structure,
        symbol: input.order.symbol,
        userId: userOf(context),
      });
      return {
        fill: created.fill === null ? null : mapFillOut(created.fill),
        identity: "paper" as const,
        message:
          created.fill === null
            ? "Paper vertical order recorded as working in PostgreSQL ledger."
            : "Paper vertical order filled in PostgreSQL ledger (no IBKR connection).",
        order: mapOrderOut(created.order),
      };
    } catch (error) {
      return mapRepositoryError(error, failures);
    }
  });

const fill = api.paperOrders.fill
  .use(requireOperator)
  .use(requirePaperWriter)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    rateCheck(context, failures, "submit");
    const repo = repoOf(context, failures);
    await emitPaperAudit(context, failures, "fill", "success", {
      orderId: input.orderId,
    });
    try {
      const result = await repo.fillOrder({
        ...(input.fillPrice === undefined
          ? {}
          : { fillPrice: input.fillPrice }),
        orderId: input.orderId,
        userId: userOf(context),
      });
      return {
        fill: mapFillOut(result.fill),
        identity: "paper" as const,
        message: "Simulated paper fill recorded in PostgreSQL ledger.",
        order: mapOrderOut(result.order),
      };
    } catch (error) {
      return mapRepositoryError(error, failures);
    }
  });

const cancel = api.paperOrders.cancel
  .use(requireOperator)
  .use(requirePaperWriter)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    rateCheck(context, failures, "submit");
    const repo = repoOf(context, failures);
    await emitPaperAudit(context, failures, "cancel", "success", {
      orderId: input.orderId,
    });
    try {
      const cancelled = await repo.cancelOrder(userOf(context), input.orderId);
      return {
        identity: "paper" as const,
        message: "Working paper order cancelled.",
        order: mapOrderOut(cancelled),
      };
    } catch (error) {
      return mapRepositoryError(error, failures);
    }
  });

const reset = api.paperOrders.reset
  .use(requireOperator)
  .use(requirePaperWriter)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    rateCheck(context, failures, "submit");
    const repo = repoOf(context, failures);
    await emitPaperAudit(context, failures, "reset", "success", {
      startingCash: input.startingCash,
    });
    const account = await repo.resetAccount(
      userOf(context),
      input.startingCash
    );
    return {
      account: summarizeAccount({
        account,
        fills: [],
        orders: [],
        positions: [],
      }),
      identity: "paper" as const,
      message: `Paper account reset to $${account.startingCash.toLocaleString("en-US")}.`,
    };
  });

export const paperOrdersRouter = {
  cancel,
  comboPreview,
  comboSubmit,
  fill,
  preview,
  reset,
  status,
  submit,
};
