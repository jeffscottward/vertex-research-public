"use client";

import {
  deriveReplaySnapshot,
  evaluateReplayOptionOrder,
  futurePaperExpiryFromDte,
  type ReplayPaperAction,
  type ReplayPaperState,
  type ReplayStructureKind,
} from "@darkfactory/api";
import { Button, Input, Label, StatusBadge } from "@darkfactory/ui";
import { type Dispatch, useEffect, useId, useMemo, useState } from "react";

import type { PaperTicketDraft } from "../../components/portal/paper-orders.tsx";
import { TerminalSelect } from "../../components/portal/terminal-controls.tsx";

const money = (value: number): string =>
  value.toLocaleString("en-US", { currency: "USD", style: "currency" });

const signedMoney = (value: number): string =>
  value > 0 ? `+${money(value)}` : money(value);

const roundStrike = (spot: number): number => {
  if (spot >= 200) return Math.round(spot / 5) * 5;
  if (spot >= 20) return Math.round(spot);
  return Math.round(spot * 2) / 2;
};

export interface ReplayTradingPanelProps {
  readonly dispatch: Dispatch<ReplayPaperAction>;
  readonly onLoadTicket?: (draft: PaperTicketDraft) => void;
  readonly secType: string;
  readonly state: ReplayPaperState;
  readonly symbol: string;
}

export const ReplayTradingPanel = ({
  dispatch,
  onLoadTicket,
  secType,
  state,
  symbol,
}: ReplayTradingPanelProps) => {
  const idPrefix = useId();
  const [structure, setStructure] = useState<ReplayStructureKind>("long-call");
  const [strike, setStrike] = useState<string>("");
  const [spreadWidth, setSpreadWidth] = useState<string>("5");
  const [dte, setDte] = useState<string>("30");
  const [ivPct, setIvPct] = useState<string>("25");
  const [quantity, setQuantity] = useState<string>("1");

  const spot = state.cursorSpot;

  useEffect(() => {
    if (spot !== null && strike === "") {
      setStrike(String(roundStrike(spot)));
    }
  }, [spot, strike]);

  const request = useMemo(
    () => ({
      dte: Number(dte),
      iv: Number(ivPct) / 100,
      quantity: Number(quantity),
      spreadWidth: Number(spreadWidth),
      strike: Number(strike),
      structure,
    }),
    [dte, ivPct, quantity, spreadWidth, strike, structure]
  );

  const snapshot = useMemo(() => deriveReplaySnapshot(state), [state]);
  const evaluation = useMemo(
    () => evaluateReplayOptionOrder(state, request),
    [state, request]
  );

  if (secType !== "STK") {
    return (
      <section
        aria-label="Replay paper trading"
        className="rounded-md border border-border bg-surface p-3 text-muted-foreground text-sm"
        data-replay-trading="unsupported"
      >
        Replay option trading is available for equity/ETF charts (STK). Current
        chart instrument type: {secType}.
      </section>
    );
  }

  const isVertical =
    structure === "bull-call-debit" || structure === "bear-put-debit";

  const handleLoadTicket = (callback: (draft: PaperTicketDraft) => void) => {
    const expiry = futurePaperExpiryFromDte(Number(dte));
    const parsedStrike = Number(strike);
    const width = Number(spreadWidth);
    const right: "C" | "P" =
      structure === "long-call" || structure === "bull-call-debit" ? "C" : "P";
    if (!isVertical) {
      callback({
        expiry,
        limitPrice: String(evaluation.entryPrice),
        mode: "single",
        quantity,
        right,
        side: "BUY",
        strike,
        symbol,
      });
      return;
    }
    const shortStrike =
      structure === "bull-call-debit"
        ? parsedStrike + width
        : Math.max(0.5, parsedStrike - width);
    callback({
      expiry,
      limitPrice: String(evaluation.entryPrice),
      mode: "vertical",
      quantity,
      right,
      shortStrike: String(shortStrike),
      strike,
      symbol,
      verticalPreset: structure,
    });
  };

  return (
    <section
      aria-label="Replay paper trading"
      className="space-y-4 rounded-md border border-border bg-surface p-4"
      data-replay-trading="active"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="font-semibold text-sm">
            Replay paper trading · {symbol}
            {spot === null ? "" : ` @ ${money(spot)}`}
          </h3>
          <p className="text-muted-foreground text-xs">
            Replay simulation · Modeled Black-Scholes option marks (constant IV,
            r = 4.5%). No IBKR connection.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status="info">Paper replay</StatusBadge>
          <Button
            className="min-h-11"
            onClick={() => dispatch({ symbol, type: "reset" })}
            size="sm"
            type="button"
            variant="outline"
          >
            Reset replay
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded border border-border bg-background p-2">
          <p className="text-muted-foreground">Replay equity</p>
          <p className="font-semibold text-sm tabular-nums">
            {money(snapshot.equity)}
          </p>
        </div>
        <div className="rounded border border-border bg-background p-2">
          <p className="text-muted-foreground">Cash</p>
          <p className="font-semibold text-sm tabular-nums">
            {money(snapshot.cash)}
          </p>
        </div>
        <div className="rounded border border-border bg-background p-2">
          <p className="text-muted-foreground">Unrealized P&amp;L</p>
          <p className="font-semibold text-sm tabular-nums">
            {signedMoney(snapshot.unrealizedPnl)}
          </p>
        </div>
        <div className="rounded border border-border bg-background p-2">
          <p className="text-muted-foreground">Realized P&amp;L</p>
          <p className="font-semibold text-sm tabular-nums">
            {signedMoney(snapshot.realizedPnl)}
          </p>
        </div>
        <div className="rounded border border-border bg-background p-2">
          <p className="text-muted-foreground">Win rate</p>
          <p className="font-semibold text-sm tabular-nums">
            {snapshot.winRate === null ? "No closed" : `${snapshot.winRate}%`}
          </p>
        </div>
        <div className="rounded border border-border bg-background p-2">
          <p className="text-muted-foreground">Max drawdown</p>
          <p className="font-semibold text-sm tabular-nums">
            {snapshot.maxDrawdownPct}%
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-struct`}>Structure</Label>
          <TerminalSelect
            ariaLabel="Structure"
            className="w-full"
            id={`${idPrefix}-struct`}
            onChange={(value) => setStructure(value as ReplayStructureKind)}
            options={[
              { label: "Long call", value: "long-call" },
              { label: "Long put", value: "long-put" },
              { label: "Bull call debit", value: "bull-call-debit" },
              { label: "Bear put debit", value: "bear-put-debit" },
            ]}
            value={structure}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-strike`}>Strike</Label>
          <div className="flex gap-1">
            <Input
              className="h-11"
              id={`${idPrefix}-strike`}
              onChange={(e) => setStrike(e.target.value)}
              step="any"
              type="number"
              value={strike}
            />
            {spot === null ? null : (
              <Button
                className="min-h-11 px-2"
                onClick={() => setStrike(String(roundStrike(spot)))}
                size="sm"
                type="button"
                variant="outline"
              >
                ATM
              </Button>
            )}
          </div>
        </div>
        {isVertical ? (
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-width`}>Width</Label>
            <Input
              className="h-11"
              id={`${idPrefix}-width`}
              onChange={(e) => setSpreadWidth(e.target.value)}
              step="any"
              type="number"
              value={spreadWidth}
            />
          </div>
        ) : null}
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-dte`}>DTE (days)</Label>
          <Input
            className="h-11"
            id={`${idPrefix}-dte`}
            min={1}
            onChange={(e) => setDte(e.target.value)}
            type="number"
            value={dte}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-iv`}>IV (%)</Label>
          <Input
            className="h-11"
            id={`${idPrefix}-iv`}
            max={200}
            min={5}
            onChange={(e) => setIvPct(e.target.value)}
            step="any"
            type="number"
            value={ivPct}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-qty`}>Qty</Label>
          <Input
            className="h-11"
            id={`${idPrefix}-qty`}
            min={1}
            onChange={(e) => setQuantity(e.target.value)}
            type="number"
            value={quantity}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-border bg-background p-3 text-sm">
        <div className="space-y-0.5">
          <p className="tabular-nums">
            Modeled mark: <strong>{money(evaluation.entryPrice)}</strong> · Max
            loss:{" "}
            <strong>
              {money(evaluation.maxLoss)} ({evaluation.maxLossPct ?? 0}%)
            </strong>
          </p>
          {evaluation.reasons.length > 0 ? (
            <p className="text-destructive text-xs" role="alert">
              {evaluation.reasons.join(" ")}
            </p>
          ) : null}
          {state.lastError === null ? null : (
            <p className="text-destructive text-xs" role="alert">
              {state.lastError}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            className="min-h-11"
            disabled={!evaluation.accepted}
            onClick={() => dispatch({ request, type: "open" })}
            type="button"
          >
            Open replay trade
          </Button>
          {onLoadTicket === undefined ? null : (
            <Button
              className="min-h-11"
              onClick={() => handleLoadTicket(onLoadTicket)}
              type="button"
              variant="outline"
            >
              Load into Paper ticket
            </Button>
          )}
        </div>
      </div>

      {snapshot.openPositions.length > 0 ? (
        <div className="space-y-2">
          <h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
            Open replay positions ({snapshot.openPositions.length})
          </h4>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-border border-b text-muted-foreground text-xs">
                  <th className="py-1.5 pr-3">Structure</th>
                  <th className="py-1.5 pr-3">Strike</th>
                  <th className="py-1.5 pr-3">Qty</th>
                  <th className="py-1.5 pr-3">DTE left</th>
                  <th className="py-1.5 pr-3">Entry / Mark</th>
                  <th className="py-1.5 pr-3">Unrealized</th>
                  <th className="py-1.5">Action</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.openPositions.map((pos) => (
                  <tr className="border-border border-b" key={pos.trade.id}>
                    <td className="py-1.5 pr-3 font-medium">
                      {pos.trade.structure}
                    </td>
                    <td className="py-1.5 pr-3 tabular-nums">
                      {pos.trade.strike}
                    </td>
                    <td className="py-1.5 pr-3 tabular-nums">
                      {pos.trade.quantity}
                    </td>
                    <td className="py-1.5 pr-3 tabular-nums">
                      {pos.remainingDte}d
                    </td>
                    <td className="py-1.5 pr-3 tabular-nums">
                      {money(pos.trade.entryPrice)} / {money(pos.currentPrice)}
                    </td>
                    <td className="py-1.5 pr-3 tabular-nums">
                      {signedMoney(pos.unrealizedPnl)}
                    </td>
                    <td className="py-1.5">
                      <Button
                        className="min-h-11"
                        onClick={() =>
                          dispatch({ tradeId: pos.trade.id, type: "close" })
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        Close
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {snapshot.closedTrades.length > 0 ? (
        <div className="space-y-2">
          <h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
            Closed replay trades ({snapshot.closedTrades.length})
          </h4>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-border border-b text-muted-foreground text-xs">
                  <th className="py-1.5 pr-3">Structure</th>
                  <th className="py-1.5 pr-3">Strike</th>
                  <th className="py-1.5 pr-3">Entry / Exit</th>
                  <th className="py-1.5 pr-3">Reason</th>
                  <th className="py-1.5">Realized P&amp;L</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.closedTrades.map((closed) => (
                  <tr className="border-border border-b" key={closed.trade.id}>
                    <td className="py-1.5 pr-3 font-medium">
                      {closed.trade.structure}
                    </td>
                    <td className="py-1.5 pr-3 tabular-nums">
                      {closed.trade.strike}
                    </td>
                    <td className="py-1.5 pr-3 tabular-nums">
                      {money(closed.trade.entryPrice)} /{" "}
                      {money(closed.exitPrice)}
                    </td>
                    <td className="py-1.5 pr-3">{closed.reason}</td>
                    <td className="py-1.5 tabular-nums">
                      {signedMoney(closed.realizedPnl)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
};
