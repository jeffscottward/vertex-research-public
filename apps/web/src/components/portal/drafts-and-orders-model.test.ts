import type {
  GoLiveDraftOutput,
  GoLiveQueueOutput,
  VertexOrdersStatus,
} from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  checkedText,
  draftRows,
  moneyText,
  orderRows,
  summaryText,
  waitingFor,
} from "./drafts-and-orders-model.ts";

const AT = new Date("2026-11-20T15:30:00.000Z");

const draft = (overrides: Partial<GoLiveDraftOutput>): GoLiveDraftOutput =>
  ({
    approvedRoom: null,
    expiry: "20261218",
    id: "d1",
    longStrike: 500,
    notApprovable: [],
    send: null,
    shortStrike: 490,
    sizing: { maxLoss: null } as unknown as GoLiveDraftOutput["sizing"],
    state: "proposed",
    structure: "putDebitVertical",
    symbol: "QQQ",
    ...overrides,
  }) as GoLiveDraftOutput;

const queue = (drafts: GoLiveDraftOutput[]): GoLiveQueueOutput =>
  ({ drafts }) as GoLiveQueueOutput;

const ORDER: VertexOrdersStatus["openOrders"][number] = {
  cancellable: true,
  expiry: "20261218",
  limitPrice: 9.5,
  orderRef: "ref",
  orderType: "LMT",
  permId: 7,
  quantity: 1,
  right: "P",
  secType: "OPT",
  side: "BUY",
  status: "Submitted",
  strike: 500,
  symbol: "QQQ",
};

const live = (
  openOrders: VertexOrdersStatus["openOrders"],
  mode: "live" | "simulated" = "live"
): VertexOrdersStatus =>
  ({ gates: { mode }, openOrders }) as unknown as VertexOrdersStatus;

const liveRows = (openOrders: VertexOrdersStatus["openOrders"]) => {
  const rows = orderRows(live(openOrders));
  if (rows === "simulated") throw new Error("expected live rows");
  return rows;
};

describe("waitingFor", () => {
  it("names the next step for each state", () => {
    expect(waitingFor(draft({}))).toBe("Your Approve");
    expect(waitingFor(draft({ notApprovable: ["PLAN_NOT_APPROVED"] }))).toBe(
      "Cannot be approved now (see the draft)"
    );
    expect(waitingFor(draft({ send: "not_sent", state: "approved" }))).toBe(
      "Arm, then Send approved order"
    );
    expect(waitingFor(draft({ send: null, state: "approved" }))).toBe(
      "Send state not shown"
    );
    expect(waitingFor(draft({ state: "rejected" }))).toBe("Nothing");
  });
});

describe("draftRows", () => {
  it("keeps open drafts, links each one and takes the approved room first", () => {
    const rows = draftRows(
      queue([
        draft({
          id: "a",
          sizing: { maxLoss: 900 } as GoLiveDraftOutput["sizing"],
        }),
        draft({
          approvedRoom: { maxLoss: 800, maxLossPctNlv: null },
          id: "b",
          send: "sent",
          state: "approved",
        }),
        draft({ id: "c" }),
        draft({ id: "d", state: "expired" }),
      ])
    );
    expect(rows.map((row) => [row.id, row.maxLoss, row.href])).toEqual([
      ["a", 900, "/drafts#draft-a"],
      ["b", 800, "/drafts#draft-b"],
      ["c", null, "/drafts#draft-c"],
    ]);
    expect(rows[0]?.label).toContain("QQQ");
  });
});

describe("orderRows and texts", () => {
  it("labels working orders", () => {
    expect(liveRows([ORDER])).toEqual([
      {
        attachedExitPlan: null,
        key: "7-ref",
        label: "BUY 1 QQQ OPT 20261218 500 P @ 9.5",
        payoffInput: {
          attachedExitPlan: null,
          contractLabel: "BUY 1 QQQ OPT 20261218 500 P @ 9.5",
          entryPrice: 9.5,
          quantity: 1,
          status: "Submitted",
          symbol: "QQQ",
        },
        status: "Submitted",
      },
    ]);
    expect(
      liveRows([
        {
          ...ORDER,
          expiry: null,
          limitPrice: null,
          right: null,
          strike: null,
        },
      ])[0]?.label
    ).toBe("BUY 1 QQQ OPT LMT");
  });

  it("never reads mock orders of the simulated gateway as IBKR orders", () => {
    expect(orderRows(live([ORDER], "simulated"))).toBe("simulated");
    expect(
      summaryText({ checkedAt: AT, drafts: [], orders: "simulated" })
    ).toBe(
      `No drafts. IBKR orders not read: the order screen runs in simulated mode. Checked ${checkedText(AT)}.`
    );
  });

  it("formats money and the summary", () => {
    expect(moneyText(null)).toBe("not sized");
    expect(moneyText(1234.4)).toBe("$1,234");
    const at = checkedText(AT);
    expect(summaryText({ checkedAt: AT, drafts: [], orders: [] })).toBe(
      `No drafts. No working orders at IBKR. Checked ${at}.`
    );
    expect(summaryText({ checkedAt: AT, drafts: null, orders: null })).toBe(
      `Drafts not loaded: the draft list request failed. Working IBKR orders not loaded: the order status request failed. Checked ${at}.`
    );
    const row = draftRows(queue([draft({})]));
    const order = liveRows([ORDER, ORDER]);
    expect(summaryText({ checkedAt: AT, drafts: row, orders: order })).toBe(
      `1 open draft. 2 working orders at IBKR. Checked ${at}.`
    );
    expect(
      summaryText({
        checkedAt: AT,
        drafts: [...row, ...row],
        orders: order.slice(1),
      })
    ).toContain("2 open drafts. 1 working order at IBKR.");
  });
});
