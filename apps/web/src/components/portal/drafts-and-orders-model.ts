import type {
  AttachedExitPlan,
  GoLiveDraftOutput,
  GoLiveQueueOutput,
  VertexOrdersStatus,
} from "@darkfactory/api";
import { strikesText, structureText } from "./golive-draft-queue-model.ts";
import type { OrderPayoffInput } from "./order-payoff-model.ts";

// Portfolio "Drafts and orders" (owner 2026-11-20): the open order drafts of the trading day and
// the working IBKR orders, so the owner sees from the portfolio page what waits for him. Read
// only: this view never approves, arms or sends anything.

export type DraftRow = Readonly<{
  attachedExitPlan: AttachedExitPlan | null;
  href: string;
  id: string;
  label: string;
  maxLoss: number | null;
  payoffInput: OrderPayoffInput | null;
  state: string;
  waitingFor: string;
}>;

export type OrderRow = Readonly<{
  attachedExitPlan: AttachedExitPlan | null;
  key: string;
  label: string;
  payoffInput: OrderPayoffInput | null;
  status: string;
}>;

// null: the feed was not read (error or not ready). An empty list is a definite "none".
// "simulated": the order screen runs on the simulated gateway, so IBKR was not read.
// "owner-only": the server refused the read (FORBIDDEN): only the owner reads IBKR orders.
export type DraftsAndOrdersView = Readonly<{
  checkedAt: Date;
  drafts: readonly DraftRow[] | null;
  orders: readonly OrderRow[] | "simulated" | "owner-only" | null;
}>;

const SEND_WAIT: Readonly<
  Record<NonNullable<GoLiveDraftOutput["send"]>, string>
> = {
  not_found: "Check at IBKR: the order was not found",
  not_sent: "Arm, then Send approved order",
  not_taken: "Check at IBKR: the order was not taken",
  refused: "Arm, then Send approved order (last send was refused)",
  sent: "IBKR fill",
  unavailable: "Send state not read: the order store did not answer",
  unknown: "The IBKR answer to the send",
};

/** What the owner (or IBKR) must do next for one draft. */
export const waitingFor = (draft: GoLiveDraftOutput): string => {
  if (draft.state === "proposed")
    return draft.notApprovable.length === 0
      ? "Your Approve"
      : "Cannot be approved now (see the draft)";
  if (draft.state === "approved")
    return draft.send === null ? "Send state not shown" : SEND_WAIT[draft.send];
  return "Nothing";
};

/** Open drafts: proposed or approved (an approved draft stays listed until its day ends). */
export const draftRows = (queue: GoLiveQueueOutput): DraftRow[] =>
  queue.drafts
    .filter((draft) => draft.state === "proposed" || draft.state === "approved")
    .map((draft) => {
      const label = `${draft.symbol} ${structureText(draft.structure)} ${draft.expiry} ${strikesText(draft)}`;
      const order = draft.approvedOrder ?? draft.order ?? null;
      const attachedExitPlan = order?.attachedExitPlan ?? null;
      const payoffInput: OrderPayoffInput | null =
        order === null
          ? null
          : {
              attachedExitPlan,
              contractLabel: label,
              entryPrice: order.limitPrice,
              quantity: order.quantity,
              status: draft.state,
              symbol: draft.symbol,
            };
      return {
        attachedExitPlan,
        href: `/drafts#draft-${draft.id}`,
        id: draft.id,
        label,
        maxLoss: draft.approvedRoom?.maxLoss ?? draft.sizing.maxLoss ?? null,
        payoffInput,
        state: draft.state,
        waitingFor: waitingFor(draft),
      };
    });

const orderLabel = (order: VertexOrdersStatus["openOrders"][number]): string =>
  [
    order.side,
    order.quantity,
    order.symbol,
    order.secType,
    order.expiry,
    order.strike,
    order.right,
    order.limitPrice === null ? order.orderType : `@ ${order.limitPrice}`,
  ]
    .filter((part) => part !== null && part !== "")
    .join(" ");

/** Working orders read from IBKR; "simulated" when the gateway is not IBKR (mock orders). */
export const orderRows = (
  status: VertexOrdersStatus
): OrderRow[] | "simulated" =>
  status.gates.mode === "live"
    ? status.openOrders.map((order) => {
        const label = orderLabel(order);
        const attachedExitPlan = order.attachedExitPlan ?? null;
        const payoffInput: OrderPayoffInput | null =
          order.secType !== "STK" &&
          !(order.secType === "OPT" && order.side === "SELL") &&
          order.limitPrice !== null &&
          order.limitPrice !== 0
            ? {
                attachedExitPlan,
                contractLabel: label,
                entryPrice: order.limitPrice,
                quantity: order.quantity,
                status: order.status,
                symbol: order.symbol,
              }
            : null;
        return {
          attachedExitPlan,
          key: `${order.permId}-${order.orderRef}`,
          label,
          payoffInput,
          status: order.status,
        };
      })
    : "simulated";

export const moneyText = (value: number | null): string =>
  value === null
    ? "not sized"
    : value.toLocaleString("en-US", {
        currency: "USD",
        maximumFractionDigits: 0,
        style: "currency",
      });

export const checkedText = (at: Date): string =>
  at.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/New_York",
    timeZoneName: "short",
  });

// The orders line of every state that is not a list of IBKR orders.
const ORDERS_NOT_READ: Readonly<
  Record<"null" | "owner-only" | "simulated", string>
> = {
  null: "Working IBKR orders not loaded: the order status request failed.",
  "owner-only": "IBKR orders: only the owner can read them.",
  simulated: "IBKR orders not read: the order screen runs in simulated mode.",
};

const ordersText = (orders: DraftsAndOrdersView["orders"]): string => {
  if (orders === null) return ORDERS_NOT_READ.null;
  if (typeof orders === "string") return ORDERS_NOT_READ[orders];
  if (orders.length === 0) return "No working orders at IBKR.";
  return `${orders.length} working order${orders.length === 1 ? "" : "s"} at IBKR.`;
};

/** The one-line summary: definite when both feeds were read, unknown otherwise. */
export const summaryText = (view: DraftsAndOrdersView): string => {
  const at = checkedText(view.checkedAt);
  const drafts =
    view.drafts === null
      ? "Drafts not loaded: the draft list request failed."
      : view.drafts.length === 0
        ? "No drafts."
        : `${view.drafts.length} open draft${view.drafts.length === 1 ? "" : "s"}.`;
  return `${drafts} ${ordersText(view.orders)} Checked ${at}.`;
};
