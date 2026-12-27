"use client";

import {
  limitFit,
  ORDER_MARKET_MAX_AGE_MS,
  type OrderMarketCheck,
  type OrderMarketRequest,
  OrderMarketRequestSchema,
  type OrderMarketUnknown,
  type SuggestedLimit,
  suggestLimits,
} from "@darkfactory/api";
import { Button } from "@darkfactory/ui";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  orderErrorMessage,
  type VertexOrdersGateway,
} from "./vertex-orders-client.ts";

// Market checks of the order ticket (docs/vertex-orders.md): halt warning, price step and suggested
// limits. Advice only: nothing here changes a price without a press, sends, or disables a button.
// Missing or old data is "unknown", never "not halted" and never a suggested price.

export type TicketLeg = Readonly<{
  expiry: string;
  ratio: number;
  right: "C" | "P";
  side: "BUY" | "SELL";
  strike: number;
}>;

/** What the ticket trades. No legs: shares, on `side`. */
export type TicketOrder = Readonly<{
  legs: readonly TicketLeg[];
  side: "BUY" | "SELL";
  symbol: string;
}>;

const READ_DELAY_MS = 600;
// The review asks again when the last read is older than this.
const REVIEW_REREAD_MS = 10_000;

const REASONS: Readonly<Record<OrderMarketUnknown | "mixed-steps", string>> = {
  "ambiguous-contract": "IBKR lists more than one contract for this order",
  busy: "the IBKR data service is busy, check again",
  crossed: "the bid is above the ask",
  "market-closed": "the regular session is closed (09:30 to 16:00 New York)",
  missing: "IBKR sent no value",
  "mixed-steps": "the legs have price steps that do not fit together",
  "no-permission": "no IBKR market data permission",
  "not-configured": "no IBKR data service is configured",
  "not-live": "IBKR sent data that is not live",
  "one-sided": "only a bid or only an ask",
  "switched-off": "IBKR option quotes are switched off",
  "no-answer": "IBKR data did not arrive, check again",
  "no-contract": "IBKR found no US stock or stock option for this order",
  unsupported: "the IBKR data service needs an update",
};

type Read = Readonly<{
  check: OrderMarketCheck;
  key: string;
  // When the request was sent: the server cannot count the time its answer needs to get here, or
  // waits here while the page is suspended. The age is too high by the time of the request, never
  // too low.
  sentAt: Instant;
}>;

// Two clocks, and the larger difference counts: performance.now() can stop while the computer
// sleeps, and the wall clock can be set back. Neither alone may make old data look new.
type Instant = Readonly<{ monotonic: number; wall: number }>;
const instant = (): Instant => ({
  monotonic: performance.now(),
  wall: Date.now(),
});
const elapsedMs = (since: Instant): number => {
  const now = instant();
  return Math.max(now.monotonic - since.monotonic, now.wall - since.wall);
};

export type MarketCheckState = Readonly<{
  busy: boolean;
  checkAgain: () => void;
  /** Why the last request failed; older data stays until it is too old. */
  error: string | null;
  order: TicketOrder | null;
  read: Read | null;
}>;

const requestOf = (order: TicketOrder | null): OrderMarketRequest | null => {
  if (order === null) return null;
  const parsed = OrderMarketRequestSchema.safeParse({
    legs: order.legs.map(({ expiry, right, strike }) => ({
      expiry,
      right,
      strike,
    })),
    symbol: order.symbol,
  });
  return parsed.success ? parsed.data : null;
};

/**
 * Reads the market checks of the contract in the ticket: after its last change, when the review
 * opens and on "Check again". No polling: a read uses market data lines the live engine shares.
 * The price, the side and the quantity are not part of the read.
 */
export const useOrderMarketCheck = (
  gateway: Pick<VertexOrdersGateway, "marketCheck">,
  order: TicketOrder | null,
  reviewing: boolean
): MarketCheckState => {
  const request = requestOf(order);
  const key = request === null ? null : JSON.stringify(request);
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The newest read wins: an answer for an earlier contract or read is dropped.
  const latest = useRef(0);

  const load = useCallback(
    async (wanted: string) => {
      latest.current += 1;
      const turn = latest.current;
      const sentAt = instant();
      setBusy(true);
      try {
        const check = await gateway.marketCheck(
          JSON.parse(wanted) as OrderMarketRequest
        );
        if (turn !== latest.current) return;
        setRead({ check, key: wanted, sentAt });
        setError(null);
      } catch (failure) {
        if (turn !== latest.current) return;
        setError(orderErrorMessage(failure));
      }
      setBusy(false);
    },
    [gateway]
  );

  useEffect(() => {
    setError(null);
    setBusy(false);
    const timer =
      key === null
        ? undefined
        : setTimeout(() => void load(key), READ_DELAY_MS);
    return () => {
      clearTimeout(timer);
      latest.current += 1;
    };
  }, [key, load]);

  const current = read !== null && read.key === key ? read : null;
  // What the review finds when it opens: old data, or a first read that failed.
  const shown = useRef({ current, error });
  shown.current = { current, error };
  useEffect(() => {
    if (!reviewing || key === null) return;
    const before = shown.current;
    const outdated =
      before.current === null
        ? before.error !== null
        : elapsedMs(before.current.sentAt) > REVIEW_REREAD_MS;
    if (outdated) void load(key);
  }, [reviewing, key, load]);

  return {
    busy,
    checkAgain: () => {
      if (key !== null && !busy) void load(key);
    },
    error,
    order: key === null ? null : order,
    read: current,
  };
};

const priceText = (value: number): string => {
  const digits = Math.abs(value * 100 - Math.round(value * 100)) < 1e-6 ? 2 : 4;
  const text = `$${Math.abs(value).toFixed(digits)}`;
  return value < 0 ? `−${text}` : text;
};

const SUGGESTION_LABEL: Readonly<Record<SuggestedLimit["kind"], string>> = {
  middle: "Middle",
  now: "Fill sooner",
  wait: "Wait",
};

const UseButton = ({
  children,
  onUse,
  price,
}: Readonly<{
  children: string;
  onUse: (price: number) => void;
  price: number;
}>) => (
  <Button
    onClick={() => onUse(price)}
    size="sm"
    type="button"
    variant="outline"
  >
    {children}
  </Button>
);

const HaltLine = ({
  age,
  check,
  stale,
  symbol,
}: Readonly<{
  age: string;
  check: OrderMarketCheck;
  stale: boolean;
  symbol: string;
}>) => {
  const { kind, reason, state } = check.halt;
  if (state === "halted" && !stale)
    return (
      <p
        className="rounded-md border border-destructive-border bg-destructive-subtle p-3 font-medium text-destructive text-sm"
        role="alert"
      >
        {`Trading in ${symbol} is halted (${kind === "volatility" ? "volatility halt" : "regulatory halt"}). Orders do not fill while the halt lasts.`}
      </p>
    );
  if (state === "not-halted" && !stale)
    return <p className="text-sm">{`${symbol} is not halted.`}</p>;
  const why = stale ? `last read ${age}` : REASONS[reason ?? "missing"];
  const said = kind === null ? "" : `, it said ${symbol} was halted`;
  return (
    <p className="text-sm text-warning-foreground">
      {`Halt status unknown: ${why}${said}.`}
    </p>
  );
};

const FitNote = ({
  bands,
  limit,
  onUse,
}: Readonly<{
  bands: OrderMarketCheck["underlying"]["bands"];
  limit: string;
  onUse: ((price: number) => void) | undefined;
}>) => {
  const fit =
    bands === null || limit.trim() === ""
      ? null
      : limitFit(bands, Number(limit));
  if (fit === null || fit.fits) return null;
  const nearest = [fit.below, fit.above].filter((price) => price !== null);
  return (
    <div className="space-y-2 rounded-md border border-warning-border bg-warning-subtle p-3 text-sm text-warning-foreground">
      <p>
        {`${priceText(Number(limit))} does not fit the ${priceText(fit.step)} price step. IBKR can refuse it. Nearest prices that fit: ${nearest.map(priceText).join(" and ")}.`}
      </p>
      {onUse === undefined ? null : (
        <div className="flex flex-wrap gap-2">
          {nearest.map((price) => (
            <UseButton key={price} onUse={onUse} price={price}>
              {`Use ${priceText(price)}`}
            </UseButton>
          ))}
        </div>
      )}
    </div>
  );
};

const Suggestions = ({
  age,
  check,
  onUse,
  order,
  stale,
}: Readonly<{
  age: string;
  check: OrderMarketCheck;
  onUse: ((price: number) => void) | undefined;
  order: TicketOrder;
  stale: boolean;
}>) => {
  if (check.halt.state === "halted" && !stale)
    return (
      <p className="text-muted-foreground text-sm">
        No suggested prices during a halt.
      </p>
    );
  const combo = order.legs.length > 1;
  const suggested = suggestLimits(
    order.legs.length === 0
      ? [{ instrument: check.underlying, ratio: 1, side: order.side }]
      : order.legs.flatMap((leg, index) => {
          const instrument = check.legs[index];
          return instrument === undefined
            ? []
            : [{ instrument, ratio: leg.ratio, side: leg.side }];
        })
  );
  if (stale || suggested.state === "none")
    return (
      <p className="text-muted-foreground text-sm">
        {`No suggested prices: ${suggested.state === "none" ? REASONS[suggested.reason] : `bid and ask unknown, last read ${age}`}.`}
      </p>
    );
  return (
    <div className="space-y-2 text-sm">
      <p className="tabular-nums">
        {combo
          ? `Live net ${priceText(suggested.bid)} to ${priceText(suggested.ask)} (+ debit, − credit).`
          : `Live bid ${priceText(suggested.bid)}, ask ${priceText(suggested.ask)}.`}{" "}
        {combo
          ? `Suggestions use ${priceText(suggested.step)}, the largest price step of the legs. The exchange can take finer net prices.`
          : `Price step ${priceText(suggested.step)}.`}
      </p>
      {suggested.wide ? (
        <p className="text-muted-foreground">
          The bid and ask are far apart, so there is no middle price.
        </p>
      ) : null}
      {onUse === undefined ? null : (
        <div className="flex flex-wrap gap-2">
          {suggested.prices.map(({ kind, price }) => (
            <UseButton key={kind} onUse={onUse} price={price}>
              {`${SUGGESTION_LABEL[kind]} ${priceText(price)}`}
            </UseButton>
          ))}
        </div>
      )}
    </div>
  );
};

const ageOf = (read: Read | null): number | null =>
  read === null || read.check.ageMs === null
    ? null
    : read.check.ageMs + elapsedMs(read.sentAt);
const isStale = (ageMs: number | null): boolean =>
  ageMs !== null && ageMs > ORDER_MARKET_MAX_AGE_MS;

// Re-renders the panel once a second while it shows data that ages.
const useTick = (read: Read | null): (() => void) => {
  const ages = read !== null && read.check.ageMs !== null;
  const [, setCount] = useState(0);
  const tick = useCallback(() => setCount((count) => count + 1), []);
  useEffect(() => {
    if (!ages) return;
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [ages, tick]);
  return tick;
};

/**
 * The checks as text, and price buttons: `onUse` fills the limit field like typing does. Without
 * `onUse`, or `locked` (a review is shown, a request runs, the order is sent), there are no buttons.
 * Focus goes to the panel after a press, because the pressed button can disappear.
 */
export const OrderMarketPanel = ({
  className = "",
  limit,
  locked = false,
  onUse: fill,
  state,
}: Readonly<{
  className?: string;
  limit: string;
  locked?: boolean;
  onUse?: (price: number) => void;
  state: MarketCheckState;
}>) => {
  const { busy, checkAgain, error, order, read } = state;
  const tick = useTick(read);
  const ageMs = ageOf(read);
  const panel = useRef<HTMLElement>(null);
  if (order === null) return null;
  const onUse =
    locked || fill === undefined
      ? undefined
      : (price: number) => {
          panel.current?.focus();
          fill(price);
        };
  const symbol = order.symbol.trim().toUpperCase();
  const stale = isStale(ageMs);
  // Just after a computer wakes, the panel can still show the quote from before its sleep.
  const onSuggestion =
    onUse === undefined
      ? undefined
      : (price: number) => (isStale(ageOf(read)) ? tick() : onUse(price));
  const age = `${Math.floor((ageMs ?? 0) / 1000)} s ago`;
  const only =
    order.legs.length > 1
      ? null
      : (read?.check.legs[0] ?? read?.check.underlying ?? null);
  return (
    <section
      aria-label="Market check"
      className={`space-y-3 rounded-lg border border-border p-3 outline-none ${className}`}
      data-order-market-check="true"
      ref={panel}
      tabIndex={-1}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs">
          Market check
          {ageMs === null ? "" : ` · read ${age}`}
          {busy ? " · checking…" : ""}
        </p>
        <Button
          aria-disabled={busy}
          onClick={checkAgain}
          size="sm"
          type="button"
          variant="ghost"
        >
          Check again
        </Button>
      </div>
      {error === null ? null : (
        <p className="text-sm text-warning-foreground">
          {`Market check failed: ${error}`}
        </p>
      )}
      {read === null ? (
        <p className="text-muted-foreground text-sm">
          Halt status, bid and ask not read yet.
        </p>
      ) : (
        <>
          <HaltLine
            age={age}
            check={read.check}
            stale={stale}
            symbol={symbol}
          />
          <FitNote bands={only?.bands ?? null} limit={limit} onUse={onUse} />
          {only !== null && only.bandsReason !== null ? (
            <p className="text-muted-foreground text-sm">
              {`Price step unknown: ${REASONS[only.bandsReason]}.`}
            </p>
          ) : null}
          <Suggestions
            age={age}
            check={read.check}
            onUse={onSuggestion}
            order={order}
            stale={stale}
          />
        </>
      )}
    </section>
  );
};
