import { FLOW_INDEX_OPTION_TICKERS } from "../contracts/flow.ts";
import type { JevVerdictOutput } from "../contracts/jev-verdict.ts";
import {
  type GexDriftDirection,
  type GexWallDriftInput,
  type GexWallDriftReadValue,
  gexDriftDirection,
  gradeGexWallDrift,
} from "../gex-wall-drift-rules.ts";
import { utcClock } from "./status-time.ts";
import {
  daysToExpiry,
  type OrderPosition,
  parseExpiry,
  sameContract,
} from "./vertex-orders-rules.ts";

// Final JEV + net drift / gamma order gate (merge plan P6 + owner decision 2026-12-13). One pure
// function that every order path (platform ticket, go-live draft pre-check, combo send) calls
// after its own code gates and immediately before transmit. Owner rules enforced here:
// - options only, defined risk: a long option, a debit vertical or a defined-width credit vertical;
//   no shares, no naked short options, no ratio or mixed-expiry shapes;
// - max possible loss of a new position <= 2% of account value; missing account value denies;
// - the P5 JEV verdict must be fresh and must not oppose the structure's direction; missing,
//   stale or unreachable denies;
// - net drift + gamma wall levels (gradeGexWallDrift) must be fresh (<= 5 min net drift, <= 30 min
//   GEX), must not read break-risk, and net drift direction must not oppose the structure's
//   direction; missing, stale, off-hours or uncollected data always fails closed on opening orders.
// - Risk-reducing orders (stops, closes) are sent when JEV is unreachable and are never blocked by
//   net drift or gamma outages, but an explicit JEV deny still blocks them. "Risk-reducing" is
//   derived from held positions (every leg reverses a held leg, no larger than the holding), never
//   a caller flag.
// JEV never changes size or price: this gate only answers allow or deny with reasons.
// This module places no orders and reads no environment.

const MULTIPLIER = 100;
const FINAL_GATE_MAX_LOSS_PCT = 2;
const COLLECTED_INDEX_TICKERS: ReadonlySet<string> = new Set(
  FLOW_INDEX_OPTION_TICKERS
);

export type FinalGateLeg = Readonly<{
  secType: string;
  expiry: string;
  strike: number;
  right: "C" | "P" | "";
  side: "BUY" | "SELL";
  ratio: number;
}>;

export type FinalGateOrder = Readonly<{
  symbol: string;
  legs: readonly FinalGateLeg[];
  quantity: number;
  // Per structure: positive = debit paid, negative = credit received.
  limitPrice: number;
  engine: string;
  reason: string;
}>;

export type StructureKind =
  | "long-option"
  | "debit-vertical"
  | "credit-vertical"
  | "debit-calendar"
  | "iron-butterfly"
  | "risk-reducing"
  | "rejected";

export type ClassifyStructureOptions = Readonly<{
  /** Only isolated paper paths may opt in to 4-leg iron butterflies; live callers keep false. */
  allowIronButterfly?: boolean | undefined;
}>;

export type Direction = "bullish" | "bearish";

export type Structure = Readonly<{
  kind: StructureKind;
  direction: Direction | null;
  maxLoss: number | null;
  reasons: readonly string[];
}>;

const round2 = (value: number): number => Math.round(value * 100) / 100;

const rejected = (reason: string): Structure => ({
  direction: null,
  kind: "rejected",
  maxLoss: null,
  reasons: [reason],
});

const classifyVertical = (
  first: FinalGateLeg,
  second: FinalGateLeg,
  quantity: number,
  limitPrice: number
): Structure => {
  if (first.expiry !== second.expiry || first.right !== second.right)
    return rejected("A vertical needs one expiry and one right on both legs.");
  if (first.side === second.side)
    return rejected("A vertical needs one BUY leg and one SELL leg.");
  if (first.strike === second.strike)
    return rejected("A vertical needs two different strikes.");
  const buy = first.side === "BUY" ? first : second;
  const sell = first.side === "BUY" ? second : first;
  const width = Math.abs(buy.strike - sell.strike);
  const call = buy.right === "C";
  // Calls: the lower strike costs more. Puts: the higher strike costs more.
  const debit = call ? buy.strike < sell.strike : buy.strike > sell.strike;
  if (debit) {
    if (!(limitPrice > 0 && limitPrice < width))
      return rejected(
        "A debit vertical needs a debit limit above 0 and below the strike width."
      );
    return {
      direction: call ? "bullish" : "bearish",
      kind: "debit-vertical",
      maxLoss: round2(limitPrice * quantity * MULTIPLIER),
      reasons: [],
    };
  }
  const credit = -limitPrice;
  if (!(credit > 0 && credit < width))
    return rejected(
      "A credit vertical needs a credit limit above 0 and below the strike width."
    );
  return {
    direction: call ? "bearish" : "bullish",
    kind: "credit-vertical",
    maxLoss: round2((width - credit) * quantity * MULTIPLIER),
    reasons: [],
  };
};

const classifyCalendar = (
  first: FinalGateLeg,
  second: FinalGateLeg,
  quantity: number,
  limitPrice: number
): Structure => {
  if (first.right !== second.right)
    return rejected("A calendar spread needs one right on both legs.");
  if (first.side === second.side)
    return rejected("A calendar spread needs one BUY leg and one SELL leg.");
  if (first.strike !== second.strike)
    return rejected(
      "A calendar spread needs the same strike on both legs (diagonals are refused)."
    );
  const buy = first.side === "BUY" ? first : second;
  const sell = first.side === "BUY" ? second : first;
  const buyDate = parseExpiry(buy.expiry);
  const sellDate = parseExpiry(sell.expiry);
  if (buyDate === null || sellDate === null)
    return rejected(
      "A calendar spread needs valid YYYYMMDD expiries on both legs."
    );
  if (buyDate.getTime() <= sellDate.getTime())
    return rejected(
      "A short calendar spread (buying the nearer expiry) has undefined risk: refused."
    );
  if (!(Number.isFinite(limitPrice) && limitPrice > 0))
    return rejected(
      "A long calendar spread needs a finite debit limit above 0."
    );
  return {
    direction: buy.right === "C" ? "bullish" : "bearish",
    kind: "debit-calendar",
    maxLoss: round2(limitPrice * quantity * MULTIPLIER),
    reasons: [],
  };
};

const classifyIronButterfly = (
  legs: readonly FinalGateLeg[],
  quantity: number,
  limitPrice: number
): Structure => {
  const expiry = legs[0]?.expiry;
  if (expiry === undefined || legs.some((leg) => leg.expiry !== expiry))
    return rejected("An iron butterfly needs one expiry on all four legs.");
  const shortCall = legs.find((l) => l.side === "SELL" && l.right === "C");
  const shortPut = legs.find((l) => l.side === "SELL" && l.right === "P");
  const buyPut = legs.find((l) => l.side === "BUY" && l.right === "P");
  const buyCall = legs.find((l) => l.side === "BUY" && l.right === "C");
  if (
    shortCall === undefined ||
    shortPut === undefined ||
    buyPut === undefined ||
    buyCall === undefined
  )
    return rejected(
      "An iron butterfly needs one short call, one short put, one long put, and one long call."
    );
  if (shortCall.strike !== shortPut.strike)
    return rejected(
      "An iron butterfly needs both short legs on the same ATM center strike."
    );
  const center = shortCall.strike;
  const lowerWing = center - buyPut.strike;
  const upperWing = buyCall.strike - center;
  if (
    !(lowerWing > 0 && upperWing > 0) ||
    Math.abs(upperWing - lowerWing) > 1e-6
  )
    return rejected(
      "An iron butterfly needs symmetric positive protective wings around the short strike."
    );
  const credit = -limitPrice;
  if (!(Number.isFinite(credit) && credit > 0 && credit < lowerWing))
    return rejected(
      "An iron butterfly needs a credit limit above 0 and below the wing width."
    );
  return {
    direction: null,
    kind: "iron-butterfly",
    maxLoss: round2((lowerWing - credit) * quantity * MULTIPLIER),
    reasons: [],
  };
};

export const classifyStructure = (
  order: FinalGateOrder,
  options?: ClassifyStructureOptions
): Structure => {
  const { legs, quantity, limitPrice } = order;
  if (legs.some((l) => l.secType !== "OPT"))
    return rejected("Options only: shares and other instruments are refused.");
  if (legs.some((l) => l.right !== "C" && l.right !== "P"))
    return rejected("Each leg needs right C or P.");
  if (legs.some((l) => l.ratio !== 1))
    return rejected("Ratio legs are refused: an extra short leg is naked.");
  if (!(quantity > 0 && Number.isInteger(quantity)))
    return rejected("Quantity must be a positive whole number.");

  const [first, second] = legs;
  if (legs.length === 1 && first !== undefined) {
    if (first.side !== "BUY")
      return rejected("A single SELL leg opens a naked short: refused.");
    if (!(limitPrice > 0))
      return rejected("A long option needs a debit limit.");
    return {
      direction: first.right === "C" ? "bullish" : "bearish",
      kind: "long-option",
      maxLoss: round2(limitPrice * quantity * MULTIPLIER),
      reasons: [],
    };
  }
  if (legs.length === 4 && options?.allowIronButterfly === true) {
    return classifyIronButterfly(legs, quantity, limitPrice);
  }
  if (legs.length !== 2 || first === undefined || second === undefined)
    return rejected(
      "Only single legs, two-leg verticals, and long calendar spreads are allowed."
    );

  return first.expiry === second.expiry
    ? classifyVertical(first, second, quantity, limitPrice)
    : classifyCalendar(first, second, quantity, limitPrice);
};

// true when every leg only reduces a held leg of the same instrument: SELL against a long, BUY
// against a short. Two legs on one contract are never risk-reducing (they could add up past the
// holding). Resting orders on the contract are refused by the order rules before this gate.
export const isRiskReducing = (
  order: FinalGateOrder,
  positions: readonly OrderPosition[]
): boolean => {
  const keys = order.legs.map(
    (leg) => `${leg.secType}:${leg.expiry}:${leg.strike}:${leg.right}`
  );
  if (keys.length === 0 || new Set(keys).size !== keys.length) return false;
  return order.legs.every((leg) => {
    const held = positions
      .filter(
        (p) =>
          p.secType === leg.secType &&
          p.symbol === order.symbol &&
          (leg.secType !== "OPT" ||
            sameContract({ symbol: order.symbol, ...leg }, p))
      )
      .reduce((sum, p) => sum + p.quantity, 0);
    const size = leg.ratio * order.quantity;
    return leg.side === "SELL" ? size <= held : size <= -held;
  });
};

export type FinalGateNetDriftNotApplicable = Readonly<{
  kind: "not-applicable";
}>;

export type FinalGateNetDriftInput =
  | Pick<GexWallDriftInput, "drift" | "levels">
  | FinalGateNetDriftNotApplicable;

export type FinalGateNetDriftRead =
  | GexWallDriftReadValue
  | "not-applicable"
  | "skipped";

export type FinalGateInput = Readonly<{
  order: FinalGateOrder;
  // Account gates from the same snapshot. Kill switch on or OPTIONS_ONLY not confirmed: no new
  // positions; risk-reducing orders still pass (owner 2026-11-04: close no matter what).
  accountGates?: Readonly<{ killSwitch: boolean; optionsOnly: boolean }>;
  // Held positions from the same fresh snapshot; decides whether the order is risk-reducing.
  positions: readonly OrderPosition[];
  // Account value (NLV) from a fresh snapshot; null when missing.
  accountValue: number | null;
  // P5 verdict; null when JEV or the verdict store is unreachable.
  jev: JevVerdictOutput | null;
  // true when JEV was reached for this order and answered deny.
  jevDenied?: boolean;
  // GEX wall levels + settled net drift series graded at `now` via gradeGexWallDrift.
  // Missing, null, stale (>5 min), off-hours or uncollected data always fails closed on opening
  // orders; never blocks risk-reducing closes or protective stops.
  netDrift?: FinalGateNetDriftInput | null | undefined;
  now: Date;
}>;

export type FinalGateDecision = Readonly<{
  decision: "allow" | "deny";
  structure: StructureKind;
  maxLoss: number | null;
  maxLossPct: number | null;
  jevState: "fresh" | "stale" | "none" | "unreachable";
  jevStance: "BULLISH" | "NEUTRAL" | "BEARISH" | null;
  netDriftRead: FinalGateNetDriftRead;
  netDriftDirection: GexDriftDirection | null;
  reasons: readonly string[];
}>;

const jevReasons = (
  jev: JevVerdictOutput | null,
  direction: Direction | null
): string[] => {
  if (jev === null) return ["JEV verdict is unreachable: deny."];
  if (jev.state !== "fresh" || jev.verdict === null)
    return [`JEV verdict is ${jev.state}: a fresh verdict is required.`];
  const stance = jev.verdict.stance;
  if (
    (direction === "bullish" && stance === "BEARISH") ||
    (direction === "bearish" && stance === "BULLISH")
  )
    return [`JEV stance ${stance} opposes this ${direction} structure.`];
  return [];
};

const evaluateNetDrift = (
  netDrift: FinalGateNetDriftInput | null | undefined,
  orderSymbol: string,
  direction: Direction | null,
  now: Date
): Readonly<{
  direction: GexDriftDirection | null;
  read: GexWallDriftReadValue | "not-applicable";
  reasons: readonly string[];
}> => {
  if (netDrift === null || netDrift === undefined) {
    return {
      direction: null,
      read: "no-data",
      reasons: [
        `Net drift + gamma validation missing at ${utcClock(now, now)}: fresh net drift (<= 5 min) and GEX wall levels are required for opening orders.`,
      ],
    };
  }
  if ("kind" in netDrift) {
    const normalizedSymbol = orderSymbol.trim().toUpperCase();
    if (
      normalizedSymbol === "" ||
      COLLECTED_INDEX_TICKERS.has(normalizedSymbol)
    ) {
      return {
        direction: null,
        read: "no-data",
        reasons: [
          `Net drift + gamma validation cannot be marked not-applicable for collected index symbol ${normalizedSymbol || "(empty)"}: fresh net drift (<= 5 min) and GEX wall levels are required.`,
        ],
      };
    }
    return {
      direction: null,
      read: "not-applicable",
      reasons: [],
    };
  }
  const graded = gradeGexWallDrift({
    drift: netDrift.drift,
    levels: netDrift.levels,
    now,
  });
  if (graded.read === "no-data") {
    return {
      direction: null,
      read: "no-data",
      reasons: [
        `Net drift + gamma validation failed closed (${graded.code}): ${graded.reason}.`,
      ],
    };
  }
  const driftDirection = gexDriftDirection(graded);
  const reasons: string[] = [];
  if (graded.read === "break-risk") {
    reasons.push(
      `Net drift + gamma reads break-risk (${graded.reason}): opening order denied.`
    );
  }
  if (
    (direction === "bullish" && driftDirection === "bearish") ||
    (direction === "bearish" && driftDirection === "bullish")
  ) {
    reasons.push(
      `Net drift direction ${driftDirection} opposes this ${direction} structure (${graded.reason}).`
    );
  }
  return {
    direction: driftDirection,
    read: graded.read,
    reasons,
  };
};

const expiryReasons = (order: FinalGateOrder, now: Date): string[] =>
  order.legs
    .filter((l) => {
      const days = l.secType === "OPT" ? daysToExpiry(l.expiry, now) : 0;
      return days === null || days < 0;
    })
    .map((l) => `Leg ${l.expiry} ${l.strike}${l.right}: expiry is not valid.`);

export const evaluateFinalOrderGate = (
  input: FinalGateInput
): FinalGateDecision => {
  const { order, accountValue, jev, now } = input;
  const jevState = jev === null ? "unreachable" : jev.state;
  const jevStance = jev?.verdict?.stance ?? null;
  const reasons: string[] = expiryReasons(order, now);
  if (input.jevDenied === true) reasons.push("JEV denied this order.");

  if (isRiskReducing(order, input.positions)) {
    // Stops and closes: no structure, loss, or net drift check (they remove risk);
    // a JEV or net drift outage never blocks a risk-reducing order.
    return {
      decision: reasons.length === 0 ? "allow" : "deny",
      jevStance,
      jevState,
      maxLoss: null,
      maxLossPct: null,
      netDriftDirection: null,
      netDriftRead: "skipped",
      reasons:
        reasons.length === 0 && jevState !== "fresh"
          ? ["Risk-reducing order sent without a fresh JEV verdict (logged)."]
          : reasons,
      structure: "risk-reducing",
    };
  }

  const structure = classifyStructure(order);
  reasons.push(...structure.reasons);
  if (input.accountGates?.killSwitch === true)
    reasons.push("Kill switch is on: no new positions.");
  if (input.accountGates?.optionsOnly === false)
    reasons.push("OPTIONS_ONLY is not confirmed on: no new positions.");

  let maxLossPct: number | null = null;
  // Both cases deny. `now` is the time of the IBKR account read the caller passes in.
  if (accountValue === null || !(accountValue > 0))
    reasons.push(
      accountValue === null
        ? `Account value (net liquidation) not received from IBKR in the account read at ${utcClock(now, now)}: the 2% max-loss gate cannot be checked · no new position · refresh the account`
        : `Account value (net liquidation) reported as ${accountValue} (not above zero) in the account read at ${utcClock(now, now)}: the 2% max-loss gate cannot be checked · no new position`
    );
  else if (structure.maxLoss !== null) {
    maxLossPct = round2((structure.maxLoss / accountValue) * 100);
    if (
      structure.maxLoss >
      (accountValue * FINAL_GATE_MAX_LOSS_PCT) / 100 + 1e-6
    )
      reasons.push(
        `Max loss $${structure.maxLoss} is ${maxLossPct}%; the limit is ${FINAL_GATE_MAX_LOSS_PCT}% of account value.`
      );
  }

  reasons.push(...jevReasons(jev, structure.direction));
  const netDriftCheck = evaluateNetDrift(
    input.netDrift,
    order.symbol,
    structure.direction,
    now
  );
  reasons.push(...netDriftCheck.reasons);

  return {
    decision: reasons.length === 0 ? "allow" : "deny",
    jevStance,
    jevState,
    maxLoss: structure.maxLoss,
    maxLossPct,
    netDriftDirection: netDriftCheck.direction,
    netDriftRead: netDriftCheck.read,
    reasons,
    structure: structure.kind,
  };
};
