"use client";

import {
  Dialog,
  DialogBody,
  DialogContent,
} from "@darkfactory/ui/client/dialog";

import { OrderPayoffChart } from "./order-payoff-chart.tsx";
import {
  buildOrderPayoffSummary,
  type OrderPayoffInput,
} from "./order-payoff-model.ts";

/**
 * Interactive payoff-range dialog opened when clicking any prepared draft or
 * submitted order in the Vertex dashboard.
 */
export const OrderPayoffDialog = ({
  onOpenChange,
  order,
}: Readonly<{
  onOpenChange: (open: boolean) => void;
  order: OrderPayoffInput | null;
}>) => {
  const summary = order === null ? null : buildOrderPayoffSummary(order);
  return (
    <Dialog onOpenChange={onOpenChange} open={order !== null}>
      <DialogContent
        className="max-w-2xl"
        description={
          order === null
            ? undefined
            : `${order.status} · Qty ${order.quantity} · Entry $${Math.abs(order.entryPrice).toFixed(2)}`
        }
        title={order?.contractLabel ?? "Order payoff graph"}
      >
        {order !== null && summary !== null ? (
          <DialogBody className="space-y-4">
            <div
              className="grid grid-cols-2 gap-3 sm:grid-cols-4"
              data-payoff-kpis=""
            >
              <div className="rounded-md border border-border p-2.5">
                <p className="text-muted-foreground text-xs">Entry / BE</p>
                <p className="font-semibold text-sm">
                  ${summary.entryPrice.toFixed(2)}
                </p>
              </div>
              <div className="rounded-md border border-border p-2.5">
                <p className="text-muted-foreground text-xs">Profit target</p>
                <p className="font-semibold text-sm text-success-foreground">
                  {summary.profitTargetPrice === null
                    ? "Missing profit target"
                    : `$${summary.profitTargetPrice.toFixed(2)}${
                        summary.maxProfitUsd === null
                          ? ""
                          : ` (+$${summary.maxProfitUsd.toLocaleString("en-US")})`
                      }`}
                </p>
              </div>
              <div className="rounded-md border border-border p-2.5">
                <p className="text-muted-foreground text-xs">Stop / max loss</p>
                <p className="font-semibold text-destructive text-sm">
                  {summary.stopLossPrice === null
                    ? "Missing stop exit"
                    : `$${summary.stopLossPrice.toFixed(2)}${
                        summary.maxLossUsd === null
                          ? ""
                          : ` (-$${summary.maxLossUsd.toLocaleString("en-US")})`
                      }`}
                </p>
              </div>
              <div className="rounded-md border border-border p-2.5">
                <p className="text-muted-foreground text-xs">Risk / Reward</p>
                <p className="font-semibold text-sm">
                  {summary.riskRewardRatio === null
                    ? "Needs both exits"
                    : `1 : ${summary.riskRewardRatio.toFixed(2)}`}
                </p>
              </div>
            </div>
            <OrderPayoffChart summary={summary} />
            {order.attachedExitPlan !== null &&
            order.attachedExitPlan !== undefined ? (
              <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
                <p className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                  Entry thesis
                </p>
                <p className="mt-1">{order.attachedExitPlan.entryThesis}</p>
              </div>
            ) : (
              <p className="text-sm text-warning-foreground">
                No two-sided attached exit plan recorded on this order yet.
              </p>
            )}
          </DialogBody>
        ) : null}
      </DialogContent>
    </Dialog>
  );
};
