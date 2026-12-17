"use client";

import type { GoLiveQueueOutput, VertexOrdersStatus } from "@darkfactory/api";
import Link from "next/link";
import { useEffect, useState } from "react";

import { isOperatorAccessDenied } from "./agent-ops-client.tsx";

import {
  type DraftsAndOrdersView,
  draftRows,
  moneyText,
  orderRows,
  summaryText,
} from "./drafts-and-orders-model.ts";
import { OrderPayoffDialog } from "./order-payoff-dialog.tsx";
import type { OrderPayoffInput } from "./order-payoff-model.ts";

export type DraftsAndOrdersGateway = Readonly<{
  drafts: (
    options: Readonly<{ signal: AbortSignal }>
  ) => Promise<GoLiveQueueOutput>;
  /** Absent for non-owner operators, so the browser skips the admin-only order status call. */
  orders?:
    | ((
        options: Readonly<{ signal: AbortSignal }>
      ) => Promise<VertexOrdersStatus>)
    | undefined;
}>;

// Each feed is read on its own: one failed feed shows "unknown" for that feed only.
const settle = async <T, R>(
  read: () => Promise<T>,
  map: (value: T) => R
): Promise<R | null> => {
  try {
    return map(await read());
  } catch {
    return null;
  }
};

/** Portfolio section: open order drafts and working IBKR orders. Read only. */
export const DraftsAndOrders = ({
  gateway,
}: Readonly<{ gateway: DraftsAndOrdersGateway }>) => {
  const [view, setView] = useState<DraftsAndOrdersView | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<OrderPayoffInput | null>(
    null
  );
  useEffect(() => {
    const abort = new AbortController();
    const readOrders = gateway.orders;
    const ordersPromise: Promise<DraftsAndOrdersView["orders"]> =
      readOrders === undefined
        ? Promise.resolve("owner-only" as const)
        : // A sync throw (client not ready) and a rejection both end here.
          (async () => readOrders({ signal: abort.signal }))()
            .then(orderRows)
            .catch((error: unknown) =>
              isOperatorAccessDenied(error) ? ("owner-only" as const) : null
            );
    void Promise.all([
      settle(() => gateway.drafts({ signal: abort.signal }), draftRows),
      ordersPromise,
    ]).then(([drafts, orders]) => {
      if (!abort.signal.aborted)
        setView({ checkedAt: new Date(), drafts, orders });
    });
    return () => abort.abort();
  }, [gateway]);
  const workingOrders =
    view === null ||
    view.orders === null ||
    view.orders === "simulated" ||
    view.orders === "owner-only"
      ? []
      : view.orders;
  const statusLine =
    view === null
      ? gateway.orders === undefined
        ? "Checking drafts…"
        : "Checking drafts and IBKR orders…"
      : summaryText(view);
  return (
    <section
      aria-labelledby="drafts-and-orders-title"
      className="space-y-2 rounded-lg border border-border bg-card px-4 py-2.5"
      data-drafts-and-orders=""
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="font-semibold text-sm" id="drafts-and-orders-title">
            Drafts and orders
          </h2>
          <p
            aria-live="polite"
            className="rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-muted-foreground text-xs"
          >
            {statusLine}
          </p>
        </div>
        <Link
          className="inline-flex min-h-11 items-center rounded-md border border-border px-3 font-medium text-xs hover:bg-muted"
          href="/drafts"
          prefetch={false}
        >
          Open order drafts
        </Link>
      </div>
      {view !== null && view.drafts !== null && view.drafts.length > 0 ? (
        <ul className="space-y-2" data-drafts-list="">
          {view.drafts.map((draft) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 text-sm"
              key={draft.id}
            >
              <div>
                <Link
                  className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
                  href={draft.href}
                  prefetch={false}
                >
                  {draft.label}
                </Link>{" "}
                <span className="text-muted-foreground">
                  · {draft.state} · max loss {moneyText(draft.maxLoss)} ·
                  waiting for: {draft.waitingFor}
                </span>
                {draft.attachedExitPlan === null ? null : (
                  <span
                    className="ml-2 inline-flex items-center gap-1.5 text-xs"
                    data-attached-exits="present"
                  >
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-success-foreground">
                      TP ${draft.attachedExitPlan.profitTargetPrice.toFixed(2)}
                    </span>
                    <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-destructive">
                      SL ${draft.attachedExitPlan.stopLossPrice.toFixed(2)}
                    </span>
                  </span>
                )}
              </div>
              {draft.payoffInput === null ? null : (
                <button
                  className="inline-flex min-h-11 items-center rounded-md border border-border px-3 font-medium text-xs hover:bg-muted"
                  data-payoff-trigger=""
                  onClick={() => setSelectedOrder(draft.payoffInput)}
                  type="button"
                >
                  Payoff graph
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {workingOrders.length > 0 ? (
        <ul className="space-y-2" data-orders-list="">
          {workingOrders.map((order) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 text-sm"
              key={order.key}
            >
              <div>
                <span>{order.label}</span>{" "}
                <span className="text-muted-foreground">· {order.status}</span>
                {order.attachedExitPlan === null ? null : (
                  <span
                    className="ml-2 inline-flex items-center gap-1.5 text-xs"
                    data-attached-exits="present"
                  >
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-success-foreground">
                      TP ${order.attachedExitPlan.profitTargetPrice.toFixed(2)}
                    </span>
                    <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-destructive">
                      SL ${order.attachedExitPlan.stopLossPrice.toFixed(2)}
                    </span>
                  </span>
                )}
              </div>
              {order.payoffInput === null ? null : (
                <button
                  className="inline-flex min-h-11 items-center rounded-md border border-border px-3 font-medium text-xs hover:bg-muted"
                  data-payoff-trigger=""
                  onClick={() => setSelectedOrder(order.payoffInput)}
                  type="button"
                >
                  Payoff graph
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <OrderPayoffDialog
        onOpenChange={() => setSelectedOrder(null)}
        order={selectedOrder}
      />
    </section>
  );
};
