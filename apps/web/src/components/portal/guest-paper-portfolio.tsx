"use client";

// Isolated read-only paper portfolio view for Guest accounts (owner decision 2026-12-20).
// Calls only `paperOrders.status` for the guest user's own simulated paper account; never
// touches live IBKR portfolio, positions, trade history, orders, or execution controls.

import { Panel, StatCard, StatusBadge } from "@darkfactory/ui";
import { useMemo } from "react";

import {
  type PaperOrdersGateway,
  paperOrderErrorMessage,
} from "./paper-orders-client.ts";
import { useLoadOnce } from "./trade-journal-client.ts";

const formatUsd = (value: number): string =>
  value.toLocaleString("en-US", {
    currency: "USD",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
    style: "currency",
  });

export interface GuestPaperPortfolioProps {
  readonly gateway: PaperOrdersGateway;
}

export const GuestPaperPortfolio = ({ gateway }: GuestPaperPortfolioProps) => {
  const load = useMemo(() => () => gateway.status({}), [gateway]);
  const state = useLoadOnce(load);

  return (
    <div className="space-y-4" data-portfolio-view="guest-paper">
      <Panel
        actions={<StatusBadge status="info">Paper · Read-only</StatusBadge>}
        description="Isolated simulated paper account for guest research. No personal portfolio positions, live orders, or trade history are accessible from this account."
        title="Paper account (Guest mode)"
      >
        {state.type === "ready" ? (
          <div className="space-y-6">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                label="Simulated equity"
                value={formatUsd(state.value.account.netLiquidation)}
              />
              <StatCard
                label="Paper cash"
                value={formatUsd(state.value.account.cash)}
              />
              <StatCard
                label="Buying power"
                value={formatUsd(state.value.account.buyingPower)}
              />
              <StatCard
                label="Open positions"
                value={String(state.value.positions.length)}
              />
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <section
                aria-labelledby="guest-paper-positions"
                className="space-y-2 rounded-md border border-border p-4"
              >
                <h3 className="font-medium text-sm" id="guest-paper-positions">
                  Open paper positions ({state.value.positions.length})
                </h3>
                {state.value.positions.length === 0 ? (
                  <p className="text-muted-foreground text-sm">
                    No open positions in this guest paper account.
                  </p>
                ) : (
                  <ul className="space-y-1 text-sm tabular-nums">
                    {state.value.positions.map((position) => (
                      <li
                        className="flex items-center justify-between gap-2 border-border border-b py-1.5 last:border-b-0"
                        key={position.id}
                      >
                        <span className="font-medium">
                          {position.symbol} {position.expiry} {position.strike}
                          {position.right}
                        </span>
                        <span>
                          Qty {position.quantity} ·{" "}
                          {formatUsd(position.markValue)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section
                aria-labelledby="guest-paper-history"
                className="space-y-2 rounded-md border border-border p-4"
              >
                <h3 className="font-medium text-sm" id="guest-paper-history">
                  Paper order and fill history ({state.value.fills.length})
                </h3>
                {state.value.fills.length === 0 ? (
                  <p className="text-muted-foreground text-sm">
                    No trade history in this guest paper account.
                  </p>
                ) : (
                  <ul className="space-y-1 text-sm tabular-nums">
                    {state.value.fills.map((fill) => (
                      <li
                        className="flex items-center justify-between gap-2 border-border border-b py-1.5 last:border-b-0"
                        key={fill.id}
                      >
                        <span className="font-medium">{fill.label}</span>
                        <span>
                          Qty {fill.quantity} @ {formatUsd(fill.fillPrice)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>
        ) : state.type === "error" ? (
          <p className="text-destructive text-sm" role="status">
            {paperOrderErrorMessage(state.error)}
          </p>
        ) : (
          <p className="text-muted-foreground text-sm">
            Loading simulated paper account…
          </p>
        )}
      </Panel>
    </div>
  );
};
