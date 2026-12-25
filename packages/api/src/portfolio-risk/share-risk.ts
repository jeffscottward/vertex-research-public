// What: finds the held options that exercise or assignment can turn into shares: short options that
// can be assigned early, and long and short options at expiry. Section `shareRisk` of the portfolio
// risk report; card vertex-quants-md-algo-infra-audit, see
// docs/vertex-rebuild/algo-trading-skills-audit.md.
// Why: Vertex never holds shares (owner rule), but every vertical and calendar has a short American
// option, and an option in the money at expiry is exercised automatically.
// The early-exercise and expiry rules are adapted from the modules
// early-exercise-assignment-risk-management and options-pin-risk-management-at-expiry of
// https://github.com/HimanshuJ16/Algo-Trading-Skills (Apache-2.0, commit 925e831b; see NOTICE).
// Pure function of its inputs. It shows no probability: the clearing house and the broker choose
// who is assigned. Nothing here places, changes or cancels an order.
import type {
  PortfolioMonitorOutput,
  PortfolioMonitorPosition,
} from "../contracts/portfolio-monitor.ts";
import {
  PORTFOLIO_SHARE_RISK_STATUSES,
  type PortfolioShareRisk,
  type PortfolioShareRiskRow,
} from "../contracts/portfolio-risk.ts";
import { isNyseTradingDay, isoDayOf, utcDayOfIso } from "../nyse-calendar.ts";
import {
  daysToExpiry,
  yearsToExpiry,
} from "../options/options-chain-greeks.ts";
import { parsePositionOptionContract } from "../position-option-contract.ts";
import { newYorkClock } from "../signal-alerts.ts";
import { impliedVolatility } from "./portfolio-risk-math.ts";
import {
  isCurrentAt,
  nextDividend,
  sessionCloseMinute,
  type UnderlyingQuote,
} from "./underlying-quote.ts";

// Index option symbols and roots that settle in cash. Exact match only: SPY, QQQ, IWM, VIXY and
// every other fund deliver shares.
const CASH_SETTLED = new Set(
  "SPX SPXW XSP NDX NDXP XND RUT RUTW MRUT VIX VIXW DJX OEX XEO".split(" ")
);
// Within this distance of the strike the result at expiry is open (rule 1a of
// docs/specs/research/5etf-core-options-funnel.md).
const NEAR_STRIKE_PCT = 1;
// The owner exit rule closes a losing option three trading days before expiry.
const EXPIRY_WATCH_SESSIONS = 3;
// Until then an option this close to the strike can still end in the money.
const EXPIRY_WATCH_PCT = 5;
// No time value left: at most $0.05 or 0.05% of the strike (upstream defaults).
const MIN_TIME_VALUE = 0.05;
const MIN_TIME_VALUE_OF_STRIKE = 0.0005;
// IBKR sends the mark, but a holder sells at the bid. The widest measured half-spread is about 5% of
// the mark (options-engine/pricing.ts), so below that the bid can have no time value left.
const LOW_TIME_VALUE_OF_MARK = 0.05;
// An ex-date that can come this soon is urgent.
const DIVIDEND_NEAR_DAYS = 14;
// The next dividend can be larger than every dividend of the last two years.
const DIVIDEND_GROWTH = 1.5;
// A mark that needs more volatility than this does not belong to the price: the price is old, or the
// contract was adjusted (after a reverse split the strike and the price no longer fit).
const MAX_PLAUSIBLE_VOLATILITY = 3;
// The same when the mark is below the intrinsic value by more than a wide spread explains.
const MIN_MARK_GAP = 0.5;
const MARK_GAP_OF_INTRINSIC = 0.05;
const SHARES_PER_CONTRACT = 100;

type Status = PortfolioShareRiskRow["status"];
type Finding = Readonly<{ status: Status; reason: string }>;
// New York date (YYYY-MM-DD) and minutes after midnight.
type Clock = Readonly<{ day: string; minute: number }>;

export type ShareRiskInput = Readonly<{
  snapshot: PortfolioMonitorOutput;
  // Current price and dividends per underlying; a missing name had no current quote.
  quotes: ReadonlyMap<string, UnderlyingQuote>;
  // Last price known from a held stock row or a daily close.
  lastPrices: ReadonlyMap<string, number>;
  now: Date;
}>;

type Leg = Readonly<{
  id: string;
  underlying: string;
  right: "call" | "put";
  strike: number;
  expiry: string;
  quantity: number;
  mark: number | null;
  // Null when the contract does not deliver 100 shares, or without the values that prove it.
  shares: number | null;
}>;

const upper = (text: string): string => text.trim().toUpperCase();

const isOption = (position: PortfolioMonitorPosition): boolean =>
  ["OPT", "FOP"].includes(upper(position.secType)) && position.position !== 0;

const toLeg = (position: PortfolioMonitorPosition): Leg | null => {
  const contract = parsePositionOptionContract(position);
  if (contract === null) return null;
  const { expiry: day, strike, symbol } = contract;
  const expiry = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
  if (!(Number.isFinite(utcDayOfIso(expiry)) && strike > 0)) return null;
  const quantity = position.position;
  const mark = (position.last ?? 0) > 0 ? position.last : null;
  const multiplier =
    mark === null || position.marketValue === null
      ? null
      : Math.round(position.marketValue / (quantity * mark));
  const direction = contract.right === "C" ? 1 : -1;
  return {
    expiry,
    id: position.id,
    mark,
    quantity,
    right: contract.right === "C" ? "call" : "put",
    shares:
      multiplier === SHARES_PER_CONTRACT
        ? direction * quantity * SHARES_PER_CONTRACT
        : null,
    strike,
    underlying: symbol,
  };
};

// The date of the NYSE session `sessions` after `today`.
const sessionAfter = (today: string, sessions: number): string => {
  let day = utcDayOfIso(today);
  for (let left = sessions; left > 0; ) {
    day += 1;
    if (isNyseTradingDay(day)) left -= 1;
  }
  return isoDayOf(day);
};

const tradingEnded = (leg: Leg, clock: Clock): boolean =>
  leg.expiry < clock.day ||
  (leg.expiry === clock.day && clock.minute >= sessionCloseMinute(clock.day));

// The holder decides on a long option, so it matters only near expiry.
const needsCheck = (leg: Leg, today: string): boolean =>
  leg.quantity < 0 || leg.expiry <= sessionAfter(today, EXPIRY_WATCH_SESSIONS);

const usd = (value: number): string => `$${value.toFixed(2)}`;

const intrinsicOf = (leg: Leg, price: number): number =>
  Math.max(0, leg.right === "call" ? price - leg.strike : leg.strike - price);

const strikeDistancePct = (leg: Leg, price: number): number =>
  (Math.abs(price - leg.strike) / leg.strike) * 100;

type LegValue = Readonly<{
  extrinsic: number | null;
  intrinsic: number;
  moneynessPct: number;
}>;
const NO_VALUE = { extrinsic: null, intrinsic: 0, moneynessPct: null } as const;

const legValue = (leg: Leg, price: number): LegValue => {
  const inMoney =
    leg.right === "call" ? price - leg.strike : leg.strike - price;
  const intrinsic = intrinsicOf(leg, price);
  return {
    // Rounded to 1/100 cent, so that a limit of $0.05 includes a time value of $0.05.
    extrinsic:
      leg.mark === null
        ? null
        : Math.round((leg.mark - intrinsic) * 10_000) / 10_000,
    intrinsic,
    moneynessPct: (inMoney / price) * 100,
  };
};

// Expiry: automatic exercise in the money, an open result near the strike.
const expiryFinding = (leg: Leg, price: number, clock: Clock): Finding => {
  const { moneynessPct } = legValue(leg, price);
  const near = strikeDistancePct(leg, price) <= NEAR_STRIKE_PCT;
  const atRisk = near || moneynessPct > 0;
  const place = near
    ? `within ${NEAR_STRIKE_PCT}% of the strike`
    : moneynessPct > 0
      ? "in the money"
      : `${Math.abs(moneynessPct).toFixed(1)}% out of the money`;
  if (tradingEnded(leg, clock))
    return {
      reason: `Expired ${place}. IBKR still lists it: check the exercise result there.`,
      status: atRisk ? "high" : "incomplete",
    };
  if (leg.expiry > clock.day)
    return {
      reason: `Expires within ${EXPIRY_WATCH_SESSIONS} sessions, ${place}.`,
      status:
        moneynessPct > 0 || strikeDistancePct(leg, price) <= EXPIRY_WATCH_PCT
          ? "watch"
          : "clear",
    };
  const result = near
    ? "the last price decides if it is exercised"
    : "it is exercised automatically";
  return {
    reason: `Expires today, ${place}${atRisk ? `: ${result}` : ""}.`,
    status: atRisk ? "high" : "watch",
  };
};

const timeValueFinding = (
  leg: Leg,
  extrinsic: number | null
): Finding | null => {
  if (extrinsic === null)
    return {
      reason: "No option mark: time value and early assignment not checked.",
      status: "incomplete",
    };
  const timeValue = `Time value ${usd(Math.max(0, extrinsic))} per share`;
  if (
    extrinsic <= Math.max(MIN_TIME_VALUE, MIN_TIME_VALUE_OF_STRIKE * leg.strike)
  )
    return {
      reason: `${timeValue}: the holder loses nothing by exercising now.`,
      status: "high",
    };
  return extrinsic <= LOW_TIME_VALUE_OF_MARK * (leg.mark as number)
    ? {
        reason: `${timeValue} at the mark: at the bid it can be gone.`,
        status: "watch",
      }
    : null;
};

type DividendCheck = Readonly<{
  finding: Finding | null;
  next: PortfolioShareRiskRow["nextDividend"];
}>;

// A call holder exercises on the evening before the ex-date when the dividend is worth more than
// the time value that exercise gives up.
const dividendCheck = (
  leg: Leg,
  extrinsic: number | null,
  quote: UnderlyingQuote | undefined,
  today: string
): DividendCheck => {
  const incomplete = (reason: string): DividendCheck => ({
    finding: { reason, status: "incomplete" },
    next: null,
  });
  if (quote === undefined)
    return incomplete("Dividends not loaded: dividend check not done.");
  const expected = nextDividend(quote.dividends, today);
  if (expected.kind === "none") return { finding: null, next: null };
  if (expected.kind === "no-estimate")
    return incomplete(
      "The next ex-dividend date cannot be estimated: dividend check not done."
    );
  const { earliestExDate, largestAmount, usualAmount } = expected;
  const next = { amount: usualAmount, earliestExDate };
  if (
    extrinsic === null ||
    earliestExDate > leg.expiry ||
    extrinsic > largestAmount * DIVIDEND_GROWTH
  )
    return { finding: null, next };
  const timeValue = usd(Math.max(0, extrinsic));
  if (extrinsic > usualAmount)
    return {
      finding: {
        reason: `Time value ${timeValue}: a large dividend like in the last two years (up to ${usd(largestAmount)}) can be worth more. Check the announced dividend.`,
        status: "incomplete",
      },
      next,
    };
  const days = utcDayOfIso(earliestExDate) - utcDayOfIso(today);
  return {
    finding: {
      reason: `The next dividend (about ${usd(usualAmount)}, ex-date from ${earliestExDate}) is worth more than the time value ${timeValue}.`,
      status: days <= DIVIDEND_NEAR_DAYS ? "high" : "watch",
    },
    next,
  };
};

// Signs that the holder of a short option in the money exercises before expiry.
const earlyExercise = (
  leg: Leg,
  extrinsic: number | null,
  quote: UnderlyingQuote | undefined,
  today: string
): Readonly<{ findings: Finding[]; next: DividendCheck["next"] }> => {
  const dividend =
    leg.right === "call"
      ? dividendCheck(leg, extrinsic, quote, today)
      : { finding: null, next: null };
  return {
    findings: [timeValueFinding(leg, extrinsic), dividend.finding].filter(
      (finding): finding is Finding => finding !== null
    ),
    next: dividend.next,
  };
};

const markFits = (leg: Leg, price: number, now: Date): boolean => {
  const years = yearsToExpiry(leg.expiry, now);
  if (leg.mark === null) return true;
  const intrinsic = intrinsicOf(leg, price);
  if (
    intrinsic - leg.mark >
    Math.max(MIN_MARK_GAP, MARK_GAP_OF_INTRINSIC * intrinsic)
  )
    return false;
  return (
    years <= 0 ||
    impliedVolatility(leg.right, leg.mark, price, leg.strike, years)
      .volatility <= MAX_PLAUSIBLE_VOLATILITY
  );
};

// Inputs that are missing or old. The row then lists them, also when another check already warns.
const inputFindings = (
  leg: Leg,
  price: number | null,
  quote: UnderlyingQuote | undefined,
  oldFeed: boolean,
  now: Date
): Finding[] => {
  const reasons = [
    price === null ? `No price for ${leg.underlying}: nothing checked.` : null,
    price !== null && quote === undefined
      ? `No current quote for ${leg.underlying}: the last known price can be old.`
      : null,
    price !== null && !markFits(leg, price, now)
      ? `The option mark does not fit the price of ${leg.underlying}: old price or adjusted contract.`
      : null,
    leg.shares === null
      ? "IBKR values do not show 100 shares per contract: no value sent, or an adjusted contract."
      : null,
    oldFeed ? "IBKR data is not current." : null,
  ];
  return reasons
    .filter((reason): reason is string => reason !== null)
    .map((reason) => ({ reason, status: "incomplete" }));
};

const worst = (findings: readonly Finding[]): Status =>
  PORTFOLIO_SHARE_RISK_STATUSES.find((status) =>
    findings.some((finding) => finding.status === status)
  ) ?? "clear";

const feedProblemOf = (
  { status }: PortfolioMonitorOutput,
  now: Date
): string | null => {
  if (!status.connected || status.dataAsOf === null)
    return "IBKR is not connected, so the positions can be missing or old.";
  return isCurrentAt(new Date(status.dataAsOf), now)
    ? null
    : `The last IBKR update is from ${status.dataAsOf}, so prices and positions can be old.`;
};

/** Underlyings whose current price and dividends the check needs. */
export const shareRiskSymbols = (
  snapshot: Pick<PortfolioMonitorOutput, "positions">,
  now: Date
): string[] => {
  const today = newYorkClock(now).day;
  return [
    ...new Set(
      snapshot.positions
        .filter(isOption)
        .map(toLeg)
        .filter((leg): leg is Leg => leg !== null && needsCheck(leg, today))
        .map((leg) => leg.underlying)
        .filter((symbol) => !CASH_SETTLED.has(symbol))
    ),
  ];
};

export const buildShareRisk = ({
  snapshot,
  quotes,
  lastPrices,
  now,
}: ShareRiskInput): PortfolioShareRisk => {
  const clock = newYorkClock(now);
  const watchUntil = sessionAfter(clock.day, EXPIRY_WATCH_SESSIONS);
  const feedProblem = feedProblemOf(snapshot, now);
  const legs: Leg[] = [];
  const notRead: string[] = [];
  let cashSettled = 0;
  for (const position of snapshot.positions.filter(isOption)) {
    const leg = toLeg(position);
    if (leg === null) notRead.push(upper(position.symbol));
    else if (CASH_SETTLED.has(leg.underlying)) cashSettled += 1;
    else legs.push(leg);
  }

  const priceOf = (leg: Leg): number | null =>
    quotes.get(leg.underlying)?.price ?? lastPrices.get(leg.underlying) ?? null;
  const priceSourceOf = (leg: Leg): PortfolioShareRiskRow["priceSource"] =>
    quotes.has(leg.underlying)
      ? "quote"
      : lastPrices.has(leg.underlying)
        ? "last-known"
        : null;
  // Null while the sum is open: old data, or a leg that cannot be read, is near its strike or has a
  // mark that does not fit the price.
  const netShares = (row: Leg): number | null => {
    const price = quotes.get(row.underlying)?.price;
    if (
      price === undefined ||
      feedProblem !== null ||
      notRead.includes(row.underlying)
    )
      return null;
    let total = 0;
    for (const leg of legs) {
      if (leg.underlying !== row.underlying || leg.expiry !== row.expiry)
        continue;
      if (
        leg.shares === null ||
        strikeDistancePct(leg, price) <= NEAR_STRIKE_PCT ||
        !markFits(leg, price, now)
      )
        return null;
      if (intrinsicOf(leg, price) > 0) total += leg.shares;
    }
    return total;
  };

  const toRow = (leg: Leg): PortfolioShareRiskRow | null => {
    const short = leg.quantity < 0;
    const atExpiry = leg.expiry <= watchUntil;
    const price = priceOf(leg);
    const quote = quotes.get(leg.underlying);
    const value = price === null ? NO_VALUE : legValue(leg, price);
    // On expiry day the expiry check already covers every option in the money.
    const early =
      short && leg.expiry > clock.day && value.intrinsic > 0
        ? earlyExercise(leg, value.extrinsic, quote, clock.day)
        : { findings: [], next: null };
    const findings = [
      ...(price !== null && atExpiry ? [expiryFinding(leg, price, clock)] : []),
      ...early.findings,
      ...inputFindings(leg, price, quote, feedProblem !== null, now),
    ];
    const status = worst(findings);
    // A long option that is not near exercise needs no row.
    if (!short && status === "clear") return null;
    return {
      contracts: Math.abs(leg.quantity),
      daysToExpiry: daysToExpiry(leg.expiry, clock.day),
      expiry: leg.expiry,
      extrinsic: value.extrinsic,
      id: leg.id,
      moneynessPct: value.moneynessPct,
      netSharesAtExpiry: atExpiry ? netShares(leg) : null,
      nextDividend: early.next,
      price,
      priceSource: priceSourceOf(leg),
      reasons:
        findings.length === 0
          ? ["No sign of early exercise at the IBKR mark."]
          : findings.map((finding) => finding.reason),
      right: leg.right,
      shares: leg.shares,
      side: short ? "short" : "long",
      status,
      strike: leg.strike,
      underlying: leg.underlying,
    };
  };

  return {
    cashSettled,
    feedProblem,
    notChecked: notRead,
    rows: legs
      .filter((leg) => needsCheck(leg, clock.day))
      .map(toRow)
      .filter((row): row is PortfolioShareRiskRow => row !== null)
      .toSorted(
        (left, right) =>
          PORTFOLIO_SHARE_RISK_STATUSES.indexOf(left.status) -
            PORTFOLIO_SHARE_RISK_STATUSES.indexOf(right.status) ||
          left.expiry.localeCompare(right.expiry) ||
          left.underlying.localeCompare(right.underlying) ||
          left.strike - right.strike
      ),
  };
};
