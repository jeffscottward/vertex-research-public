// @vitest-environment jsdom
import type { OrderMarketCheck, OrderMarketInstrument } from "@darkfactory/api";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  OrderMarketPanel,
  type TicketOrder,
  useOrderMarketCheck,
} from "./order-market-check.tsx";

const BANDS = [
  { from: 0, increment: 0.01 },
  { from: 3, increment: 0.05 },
];
const quoted = (bid: number, ask: number): OrderMarketInstrument => ({
  bands: BANDS,
  bandsReason: null,
  quote: { ask, bid },
  quoteReason: null,
});
const NONE: OrderMarketInstrument = {
  bands: null,
  bandsReason: "missing",
  quote: null,
  quoteReason: "missing",
};
const check = (over: Partial<OrderMarketCheck> = {}): OrderMarketCheck => ({
  ageMs: 1000,
  halt: { kind: null, reason: null, state: "not-halted" },
  legs: [quoted(4.1, 4.3)],
  underlying: NONE,
  ...over,
});
const CALL = {
  expiry: "20280121",
  ratio: 1,
  right: "C",
  side: "BUY",
  strike: 100,
} as const;
const ORDER: TicketOrder = { legs: [CALL], side: "BUY", symbol: "MOCKD" };

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const text = () => host.textContent ?? "";
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((el) =>
    el.textContent?.includes(label)
  );
const click = async (label: string) => {
  await act(async () => button(label)?.click());
  await wait(0);
};

type Props = Readonly<{
  initial?: string;
  locked?: boolean;
  marketCheck: () => Promise<OrderMarketCheck>;
  order?: TicketOrder | null;
  reviewing?: boolean;
}>;
const Ticket = ({
  initial = "",
  locked,
  marketCheck,
  order = ORDER,
  reviewing = false,
}: Props) => {
  const [limit, setLimit] = useState(initial);
  const [gateway] = useState({ marketCheck });
  const state = useOrderMarketCheck(gateway, order, reviewing);
  return (
    <>
      <output>{limit}</output>
      <OrderMarketPanel
        limit={limit}
        {...(locked === undefined ? {} : { locked })}
        {...(reviewing ? {} : { onUse: (price) => setLimit(String(price)) })}
        state={state}
      />
    </>
  );
};
const limit = () => host.querySelector("output")?.textContent;
const render = (props: Props) =>
  act(async () => root.render(<Ticket {...props} />));
const show = async (
  answer: OrderMarketCheck,
  props: Omit<Props, "marketCheck"> = {}
) => {
  const marketCheck = vi.fn(async () => answer);
  await render({ ...props, marketCheck });
  await wait(600);
  return marketCheck;
};

describe("halt status", () => {
  it("warns when the stock is halted, names the kind, and suggests no price", async () => {
    await show(
      check({ halt: { kind: "volatility", reason: null, state: "halted" } })
    );
    const alert = host.querySelector("[role=alert]");
    expect(alert?.textContent).toBe(
      "Trading in MOCKD is halted (volatility halt). Orders do not fill while the halt lasts."
    );
    expect(text()).toContain("No suggested prices during a halt.");
    expect(button("Middle")).toBeUndefined();
  });

  it("names a regulatory halt", async () => {
    await show(
      check({ halt: { kind: "general", reason: null, state: "halted" } })
    );
    expect(text()).toContain("is halted (regulatory halt)");
  });

  it("says not halted only from fresh data", async () => {
    await show(check());
    expect(text()).toContain("MOCKD is not halted.");
    expect(text()).toContain("read 1 s ago");
    expect(host.querySelector("[role=alert]")).toBeNull();
  });

  it("says unknown with the reason, and what old data said about a halt", async () => {
    await show(
      check({ halt: { kind: null, reason: "missing", state: "unconfirmed" } })
    );
    expect(text()).toContain("Halt status unknown: IBKR sent no value.");
    await act(async () => root.unmount());
    root = createRoot(host);
    await show(
      check({
        halt: { kind: "general", reason: "not-live", state: "unconfirmed" },
      })
    );
    expect(text()).toContain(
      "Halt status unknown: IBKR sent data that is not live, it said MOCKD was halted."
    );
    expect(text()).not.toContain("not halted");
  });

  it("turns to unknown with the age after 30 s, without a new read", async () => {
    const marketCheck = await show(check());
    await wait(29_000);
    expect(text()).toContain("MOCKD is not halted.");
    expect(button("Middle $4.20")).toBeDefined();
    await wait(2000);
    expect(text()).not.toContain("is not halted");
    expect(text()).toContain("Halt status unknown: last read 32 s ago.");
    expect(text()).toContain(
      "No suggested prices: bid and ask unknown, last read 32 s ago."
    );
    expect(button("Middle")).toBeUndefined();
    expect(marketCheck).toHaveBeenCalledTimes(1);
  });

  it("counts the time a computer slept, when only the wall clock moved on", async () => {
    const marketCheck = await show(check());
    vi.setSystemTime(Date.now() + 3_600_000);
    await wait(1000);
    expect(text()).toContain("Halt status unknown: last read 3602 s ago.");
    expect(button("Middle")).toBeUndefined();
    await render({ marketCheck, reviewing: true });
    await wait(0);
    expect(marketCheck).toHaveBeenCalledTimes(2);
  });

  it("counts the time an answer was on its way or waited for a suspended page", async () => {
    let finish: (value: OrderMarketCheck) => void = () => undefined;
    await render({
      marketCheck: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await wait(600);
    vi.setSystemTime(Date.now() + 600_000);
    finish(check());
    await wait(0);
    expect(text()).toContain("Halt status unknown: last read 601 s ago.");
    expect(button("Middle")).toBeUndefined();
  });

  it("does not fill a price that got too old since the last render", async () => {
    await show(check(), { initial: "5" });
    vi.setSystemTime(Date.now() + 3_600_000);
    // No tick since the computer woke: the button is still there.
    await act(async () => button("Middle $4.20")?.click());
    expect(limit()).toBe("5");
    expect(button("Middle")).toBeUndefined();
    expect(text()).toContain("Halt status unknown: last read");
  });

  it("does not look newer when the wall clock is set back", async () => {
    await show(check());
    vi.setSystemTime(Date.now() - 3_600_000);
    await wait(31_000);
    expect(text()).toContain("Halt status unknown: last read 32 s ago.");
  });

  it("keeps the memory of a halt when the data is too old", async () => {
    await show(
      check({
        ageMs: 31_000,
        halt: { kind: "volatility", reason: null, state: "halted" },
      })
    );
    expect(host.querySelector("[role=alert]")).toBeNull();
    expect(text()).toContain(
      "Halt status unknown: last read 31 s ago, it said MOCKD was halted."
    );
  });

  it("does not take a missing reason or age for good news", async () => {
    await show(
      check({
        ageMs: null,
        halt: { kind: null, reason: null, state: "unconfirmed" },
        legs: [{ ...NONE, quoteReason: "market-closed" }],
      })
    );
    expect(text()).toContain("Halt status unknown: IBKR sent no value.");
    expect(text()).toContain("Price step unknown: IBKR sent no value.");
    expect(text()).toContain("No suggested prices: the regular session is");
    expect(text()).not.toContain("read 0 s ago");
  });
});

describe("price step and suggestions", () => {
  it("names a price that does not fit and never changes it without a press", async () => {
    await show(check(), { initial: "4.12" });
    expect(text()).toContain(
      "$4.12 does not fit the $0.05 price step. IBKR can refuse it. Nearest prices that fit: $4.10 and $4.15."
    );
    await wait(60_000);
    expect(limit()).toBe("4.12");
    // The step is contract data: the note outlives the quote.
    expect(text()).toContain("does not fit");
    await click("Use $4.15");
    expect(limit()).toBe("4.15");
    // The pressed button is gone: focus is in the panel, not on the page body.
    expect(document.activeElement).toBe(host.querySelector("section"));
    expect(text()).not.toContain("does not fit");
  });

  it.each([
    ["2.02", "$2.02 does not fit the $0.05 price step", "$2.00 and $2.05"],
    ["4.15", "$4.15 does not fit the $0.10 price step", "$4.10 and $4.20"],
  ])(
    "names an in-between price of a $0.05/$0.10 class: %s",
    async (typed, note, nearest) => {
      // The exchange step of CASY options (IBKR market rule 110). SMART alone says $0.01.
      const nickel = {
        ...quoted(4.1, 4.3),
        bands: [
          { from: 0, increment: 0.05 },
          { from: 3, increment: 0.1 },
        ],
      };
      await show(check({ legs: [nickel] }), { initial: typed });
      expect(text()).toContain(
        `${note}. IBKR can refuse it. Nearest prices that fit: ${nearest}.`
      );
      expect(limit()).toBe(typed);
    }
  );

  it("says nothing about a price that fits or a field without a price", async () => {
    await show(check(), { initial: "2.99" });
    expect(text()).not.toContain("does not fit");
    await act(async () => root.unmount());
    root = createRoot(host);
    await show(check(), { initial: "abc" });
    expect(text()).not.toContain("does not fit");
  });

  it("offers wait, middle and fill sooner from the live quote", async () => {
    await show(check());
    expect(text()).toContain("Live bid $4.10, ask $4.30. Price step $0.05.");
    await click("Wait $4.10");
    expect(limit()).toBe("4.1");
    await click("Middle $4.20");
    expect(limit()).toBe("4.2");
    await click("Fill sooner $4.30");
    expect(limit()).toBe("4.3");
  });

  it("explains a wide market and shows four decimals for a fine step", async () => {
    await show(
      check({
        legs: [],
        underlying: {
          bands: [{ from: 0, increment: 0.0001 }],
          bandsReason: null,
          quote: { ask: 0.9, bid: 0.1234 },
          quoteReason: null,
        },
      }),
      { order: { legs: [], side: "SELL", symbol: "MOCKD" } }
    );
    expect(text()).toContain("there is no middle price");
    expect(button("Fill sooner $0.1234")).toBeDefined();
    expect(button("Middle")).toBeUndefined();
  });

  it("prices a combo by side and ratio, with the credit sign and no note on typed prices", async () => {
    await show(check({ legs: [quoted(1.2, 1.25), quoted(4.1, 4.2)] }), {
      initial: "-2.93",
      order: {
        legs: [CALL, { ...CALL, side: "SELL", strike: 90 }],
        side: "BUY",
        symbol: "MOCKD",
      },
    });
    expect(text()).toContain("Live net −$3.00 to −$2.85 (+ debit, − credit).");
    expect(text()).toContain("Suggestions use $0.05");
    expect(text()).not.toContain("does not fit");
    await click("Middle −$2.95");
    expect(limit()).toBe("-2.95");
  });

  it("names why there is no suggestion, also when an answer lacks a leg", async () => {
    await show(
      check({
        legs: [{ ...quoted(1, 2), quote: null, quoteReason: "crossed" }],
      })
    );
    expect(text()).toContain("No suggested prices: the bid is above the ask.");
    await act(async () => root.unmount());
    root = createRoot(host);
    await show(check({ legs: [] }));
    expect(text()).toContain("No suggested prices: IBKR sent no value.");
  });

  it("shows no price buttons while locked or in the review", async () => {
    await show(check(), { initial: "4.12", locked: true });
    expect(text()).toContain("does not fit");
    expect(button("Use")).toBeUndefined();
    expect(button("Middle")).toBeUndefined();
    await act(async () => root.unmount());
    root = createRoot(host);
    await show(check(), { initial: "4.12", reviewing: true });
    expect(text()).toContain("Live bid $4.10");
    expect(button("Use")).toBeUndefined();
  });
});

describe("when the ticket reads", () => {
  it("shows nothing and reads nothing for an incomplete contract", async () => {
    const marketCheck = vi.fn(async () => check());
    await render({
      marketCheck,
      order: { ...ORDER, legs: [{ ...CALL, expiry: "" }] },
    });
    await wait(5000);
    expect(host.querySelector("section")).toBeNull();
    await render({ marketCheck, order: null });
    await wait(5000);
    expect(marketCheck).not.toHaveBeenCalled();
  });

  it("has nothing to check again without a contract", async () => {
    const marketCheck = vi.fn(async () => check());
    const Bare = () => {
      const { checkAgain } = useOrderMarketCheck({ marketCheck }, null, false);
      return (
        <button onClick={checkAgain} type="button">
          again
        </button>
      );
    };
    await act(async () => root.render(<Bare />));
    await click("again");
    expect(marketCheck).not.toHaveBeenCalled();
  });

  it("reads 600 ms after the last contract change; price, side and ratio do not count", async () => {
    const marketCheck = vi.fn(async () => check());
    await render({ marketCheck });
    await wait(500);
    await render({
      marketCheck,
      order: { ...ORDER, legs: [{ ...CALL, strike: 105 }] },
    });
    await wait(500);
    expect(marketCheck).not.toHaveBeenCalled();
    expect(text()).toContain("Halt status, bid and ask not read yet.");
    await wait(100);
    expect(marketCheck).toHaveBeenCalledExactlyOnceWith({
      legs: [{ expiry: "20280121", right: "C", strike: 105 }],
      symbol: "MOCKD",
    });
    await render({
      marketCheck,
      order: {
        ...ORDER,
        legs: [{ ...CALL, ratio: 2, side: "SELL", strike: 105 }],
      },
    });
    await wait(5000);
    expect(marketCheck).toHaveBeenCalledTimes(1);
  });

  it("never shows the answer of the old contract for the new one", async () => {
    const marketCheck = await show(check());
    expect(text()).toContain("is not halted");
    await render({ marketCheck, order: { ...ORDER, symbol: "MOCKE" } });
    expect(text()).toContain("not read yet");
    expect(text()).not.toContain("halted.");
    expect(button("Middle")).toBeUndefined();
  });

  it("reads again when the review opens after a failed first read", async () => {
    const marketCheck = vi
      .fn<() => Promise<OrderMarketCheck>>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValueOnce(check());
    await render({ marketCheck });
    await wait(600);
    await render({ marketCheck, reviewing: true });
    await wait(0);
    expect(text()).toContain("MOCKD is not halted.");
  });

  it("does not read twice when the review opens before the first read", async () => {
    const marketCheck = vi.fn(async () => check());
    await render({ marketCheck, reviewing: true });
    await wait(5000);
    expect(marketCheck).toHaveBeenCalledTimes(1);
  });

  it("drops the late answer of an earlier contract", async () => {
    let finish: (value: OrderMarketCheck) => void = () => undefined;
    const marketCheck = vi
      .fn<() => Promise<OrderMarketCheck>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      )
      .mockRejectedValueOnce(new Error("Too many order requests"));
    await render({ marketCheck });
    await wait(600);
    expect(text()).toContain("checking…");
    expect(button("Check again")?.getAttribute("aria-disabled")).toBe("true");
    await click("Check again");
    expect(marketCheck).toHaveBeenCalledTimes(1);
    const other = { ...ORDER, symbol: "MOCKE" };
    await render({ marketCheck, order: other });
    finish(check());
    await wait(0);
    expect(text()).toContain("not read yet");
    await wait(600);
    expect(text()).toContain("Market check failed: Too many order requests");
    expect(text()).not.toContain("is not halted");
  });

  it("drops a late failure of an earlier contract", async () => {
    let fail: (error: Error) => void = () => undefined;
    const marketCheck = vi
      .fn<() => Promise<OrderMarketCheck>>()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          })
      )
      .mockResolvedValueOnce(check());
    await render({ marketCheck });
    await wait(600);
    await render({ marketCheck, order: { ...ORDER, symbol: "MOCKE" } });
    fail(new Error("late"));
    await wait(600);
    expect(text()).toContain("MOCKE is not halted.");
    expect(text()).not.toContain("late");
  });

  it("reads again on a press and keeps the older data when that fails", async () => {
    const marketCheck = vi
      .fn<() => Promise<OrderMarketCheck>>()
      .mockResolvedValueOnce(check())
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValueOnce(check({ ageMs: 0 }));
    await render({ marketCheck });
    await wait(600);
    await click("Check again");
    expect(text()).toContain("Market check failed: busy");
    expect(text()).toContain("MOCKD is not halted.");
    await click("Check again");
    expect(text()).not.toContain("failed");
    expect(text()).toContain("read 0 s ago");
  });

  it("reads again when the review opens on data older than 10 s, not on newer data", async () => {
    const marketCheck = vi.fn(async () => check());
    await render({ marketCheck });
    await wait(600);
    await render({ marketCheck, reviewing: true });
    await wait(0);
    expect(marketCheck).toHaveBeenCalledTimes(1);
    await render({ marketCheck, reviewing: false });
    await wait(11_000);
    await render({ marketCheck, reviewing: true });
    await wait(0);
    expect(marketCheck).toHaveBeenCalledTimes(2);
  });
});
