// @vitest-environment jsdom
import { act, useLayoutEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSeededRandom } from "../../lab/fixtures/core.ts";
import { settleAfterTeardown } from "../../test/settle-after-teardown.ts";
import { useOrderReview } from "./order-review.ts";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Order = Readonly<{ limitPrice: number; quantity: number }>;
type Answer = Readonly<{ order: Order; request: number }>;
type Request = Readonly<{
  answer: () => void;
  fail: () => void;
  order: Order;
}>;

// A ticket that shows `order` and records what the hook gives it in every render.
const setup = () => {
  const requests: Request[] = [];
  const renders: Readonly<{ order: Order; review: Answer | null }>[] = [];
  const failures: string[] = [];
  let ticket: ReturnType<typeof useOrderReview<Order, Answer>> | undefined;
  const Ticket = ({ order }: Readonly<{ order: Order }>) => {
    ticket = useOrderReview(
      order,
      (asked: Order) =>
        new Promise<Answer>((resolve, reject) => {
          const request = requests.length;
          requests.push({
            answer: () => resolve({ order: asked, request }),
            fail: () => reject(new Error(`failure ${request}`)),
            order: asked,
          });
        }),
      (failure) => failures.push((failure as Error).message)
    );
    renders.push({ order, review: ticket.review });
    return null;
  };
  return {
    failures,
    renders,
    requests,
    show: (order: Order) =>
      act(async () => root.render(<Ticket order={order} />)),
    ticket: () => {
      if (ticket === undefined) throw new Error("not rendered");
      return ticket;
    },
  };
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

const FIRST: Order = { limitPrice: 1.9, quantity: 3 };

describe("useOrderReview", () => {
  it("loads, answers, clears, and names a failure", async () => {
    const { failures, requests, show, ticket } = setup();
    await show(FIRST);
    expect(ticket()).toMatchObject({ loading: false, review: null });
    await act(async () => void ticket().ask());
    expect(ticket()).toMatchObject({ loading: true, review: null });
    await act(async () => requests[0]?.answer());
    expect(ticket()).toMatchObject({
      loading: false,
      review: { order: FIRST },
    });
    expect(failures).toEqual([]);
    await act(async () => ticket().clear());
    expect(ticket().review).toBeNull();
    await act(async () => void ticket().ask());
    await act(async () => requests[1]?.fail());
    expect(ticket()).toMatchObject({ loading: false, review: null });
    expect(failures).toEqual(["failure 1"]);
  });

  it("a throw in the request is a failure too", async () => {
    const failures: unknown[] = [];
    const Broken = () => {
      const { ask, loading } = useOrderReview<Order, Answer>(
        FIRST,
        () => {
          throw new Error("no API client");
        },
        (failure) => failures.push(failure)
      );
      return (
        <button onClick={() => void ask()} type="button">
          {String(loading)}
        </button>
      );
    };
    await act(async () => root.render(<Broken />));
    await act(async () => host.querySelector("button")?.click());
    expect(failures).toEqual([new Error("no API client")]);
    expect(host.textContent).toBe("false");
  });

  it("clear abandons an open request", async () => {
    const { requests, show, ticket } = setup();
    await show(FIRST);
    await act(async () => void ticket().ask());
    await act(async () => ticket().clear());
    expect(ticket().loading).toBe(false);
    await act(async () => requests[0]?.answer());
    expect(ticket().review).toBeNull();
  });

  it("keeps the review while the same order is reviewed again", async () => {
    const { requests, show, ticket } = setup();
    await show(FIRST);
    await act(async () => void ticket().ask());
    await act(async () => requests[0]?.answer());
    await act(async () => void ticket().ask());
    expect(ticket()).toMatchObject({ loading: true, review: { request: 0 } });
    await act(async () => requests[1]?.fail());
    expect(ticket()).toMatchObject({ loading: false, review: { request: 0 } });
    await act(async () => void ticket().ask());
    await act(async () => requests[2]?.answer());
    expect(ticket()).toMatchObject({ loading: false, review: { request: 2 } });
  });

  it("a request made as soon as the change is on the screen counts", async () => {
    const answers: Array<() => void> = [];
    const Eager = ({ order }: Readonly<{ order: Order }>) => {
      const { ask, review } = useOrderReview<Order, Order>(
        order,
        (asked) =>
          new Promise((resolve) => {
            answers.push(() => resolve(asked));
          }),
        () => undefined
      );
      const press = useRef(ask);
      press.current = ask;
      useLayoutEffect(() => {
        void press.current();
      }, [order]);
      return <p>{review === null ? "none" : review.limitPrice}</p>;
    };
    await act(async () => root.render(<Eager order={FIRST} />));
    await act(async () =>
      root.render(<Eager order={{ ...FIRST, limitPrice: 1.5 }} />)
    );
    await act(async () => answers[1]?.());
    expect(host.textContent).toBe("1.5");
  });

  it("changes nothing after the ticket is gone", async () => {
    const { renders, requests, show, ticket } = setup();
    await show(FIRST);
    await act(async () => void ticket().ask());
    const before = renders.length;
    const unhandled = await settleAfterTeardown(
      () => act(async () => root.unmount()),
      [() => requests[0]?.answer()]
    );
    expect(unhandled).toEqual([]);
    expect(renders).toHaveLength(before);
    root = createRoot(host);
  });

  // Random changes, presses, answers and failures in any order, from fixed seeds.
  it.each(["a", "b", "c", "d", "e"])(
    "shows only the answer to the last press on the shown values (seed %s)",
    async (seed) => {
      const random = createSeededRandom(`order-review-${seed}`);
      const pick = (below: number): number => Math.floor(random() * below);
      const { failures, renders, requests, show, ticket } = setup();
      let shown: Order = FIRST;
      // The open request that still counts, and the last answer for the shown values.
      let counts: number | null = null;
      let answered: Answer | null = null;
      const settled = new Set<number>();
      const expectedFailures: string[] = [];
      const seen = { dropped: 0, reviews: 0 };
      await show(shown);
      for (let step = 0; step < 600; step += 1) {
        // 0 to 3: change; 4 to 7: press; 8: Back; else an answer or a failure.
        const action = pick(16);
        if (action < 4) {
          const next: Order = {
            limitPrice: 1 + pick(2),
            quantity: 1 + pick(2),
          };
          if (JSON.stringify(next) !== JSON.stringify(shown)) {
            counts = null;
            answered = null;
          }
          shown = next;
          await show(shown);
        } else if (action < 8) {
          if (ticket().loading) continue;
          counts = requests.length;
          await act(async () => void ticket().ask());
        } else if (action === 8) {
          counts = null;
          answered = null;
          await act(async () => ticket().clear());
        } else {
          const open = requests.flatMap((_, index) =>
            settled.has(index) ? [] : [index]
          );
          const index = open[pick(Math.max(open.length, 1))];
          if (index === undefined) continue;
          settled.add(index);
          const outcome = pick(4) === 0 ? "failure" : "answer";
          if (index === counts) {
            counts = null;
            if (outcome === "failure")
              expectedFailures.push(`failure ${index}`);
            else answered = { order: shown, request: index };
          } else seen.dropped += 1;
          await act(async () =>
            outcome === "answer"
              ? requests[index]?.answer()
              : requests[index]?.fail()
          );
        }
        const now = ticket();
        expect(now.loading).toBe(counts !== null);
        expect(failures).toEqual(expectedFailures);
        expect(now.review).toEqual(answered);
        if (now.review !== null) seen.reviews += 1;
      }
      // No render at all, also not the one right after a change, shows another order.
      for (const { order, review } of renders)
        if (review !== null) expect(review.order).toEqual(order);
      expect(seen.reviews).toBeGreaterThan(20);
      expect(seen.dropped).toBeGreaterThan(20);
    }
  );
});
