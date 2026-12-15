"use client";

import type {
  PaperComboPreviewOutput,
  PaperFillRecordOutput,
  PaperJevAdvisory,
  PaperOrderRecordOutput,
  PaperOrdersStatus,
  PaperPositionRecordOutput,
  PaperSinglePreviewOutput,
  VertexComboInput,
  VertexOrderInput,
} from "@darkfactory/api";
import { Button, Input, Label, StatusBadge } from "@darkfactory/ui";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import {
  type PaperOrdersGateway,
  paperOrderErrorMessage,
} from "./paper-orders-client.ts";

// Isolated Paper Trading Ticket (LuxAlgo gap P7).
// Strictly paper identity: talks only to paperOrders.* (PostgreSQL simulated ledger) and never
// reaches live IBKR routing, live orders, or live arming.

export interface PaperTicketDraft {
  readonly mode: "single" | "vertical";
  readonly symbol: string;
  readonly expiry: string;
  readonly strike: string;
  readonly shortStrike?: string;
  readonly right: "C" | "P";
  readonly side?: "BUY" | "SELL";
  readonly verticalPreset?: VerticalPreset;
  readonly quantity: string;
  readonly limitPrice: string;
}

export type VerticalPreset =
  | "bull-call-debit"
  | "bear-put-debit"
  | "bull-put-credit"
  | "bear-call-credit";

interface SingleFormState {
  readonly symbol: string;
  readonly expiry: string;
  readonly strike: string;
  readonly right: "C" | "P";
  readonly side: "BUY" | "SELL";
  readonly quantity: string;
  readonly limitPrice: string;
}

interface VerticalFormState {
  readonly symbol: string;
  readonly expiry: string;
  readonly preset: VerticalPreset;
  readonly longStrike: string;
  readonly shortStrike: string;
  readonly quantity: string;
  readonly netLimit: string;
}

const DEFAULT_SINGLE: SingleFormState = {
  symbol: "",
  expiry: "",
  strike: "",
  right: "C",
  side: "BUY",
  quantity: "1",
  limitPrice: "",
};

const DEFAULT_VERTICAL: VerticalFormState = {
  symbol: "",
  expiry: "",
  preset: "bull-call-debit",
  longStrike: "",
  shortStrike: "",
  quantity: "1",
  netLimit: "",
};

const money = (value: number): string =>
  value.toLocaleString("en-US", { style: "currency", currency: "USD" });

const signedMoney = (value: number): string =>
  value > 0 ? `+${money(value)}` : money(value);

const SELECT_CLASS =
  "h-11 w-full rounded-md border border-input bg-background px-3 text-sm";

export const buildPaperSingleInput = (
  form: SingleFormState
): VertexOrderInput => ({
  expiry: form.expiry.replaceAll("-", ""),
  limitPrice: Number(form.limitPrice),
  orderType: "LMT",
  quantity: Number(form.quantity),
  right: form.right,
  secType: "OPT",
  side: form.side,
  strike: Number(form.strike),
  symbol: form.symbol.trim().toUpperCase(),
});

export const buildPaperVerticalInput = (
  form: VerticalFormState
): VertexComboInput => {
  const right: "C" | "P" =
    form.preset === "bull-call-debit" || form.preset === "bear-call-credit"
      ? "C"
      : "P";
  const isCredit =
    form.preset === "bull-put-credit" || form.preset === "bear-call-credit";
  const expiry = form.expiry.replaceAll("-", "");
  const rawLimit = Math.abs(Number(form.netLimit));
  return {
    legs: [
      {
        expiry,
        ratio: 1,
        right,
        side: "BUY",
        strike: Number(form.longStrike),
      },
      {
        expiry,
        ratio: 1,
        right,
        side: "SELL",
        strike: Number(form.shortStrike),
      },
    ],
    limitPrice: isCredit ? -rawLimit : rawLimit,
    quantity: Number(form.quantity),
    symbol: form.symbol.trim().toUpperCase(),
  };
};

const SummaryMetric = ({
  label,
  value,
}: Readonly<{ label: string; value: string }>) => (
  <div className="rounded-md border border-border bg-surface p-3">
    <p className="text-muted-foreground text-xs">{label}</p>
    <p className="font-semibold text-base tabular-nums">{value}</p>
  </div>
);

const JevAdvisoryBadge = ({
  advisory,
}: Readonly<{ advisory: PaperJevAdvisory }>) => {
  const label =
    advisory.state === "none"
      ? "JEV advisory: none cached (informational only)"
      : `JEV advisory (${advisory.state}): ${advisory.stance ?? "none"}`;
  return (
    <p className="text-muted-foreground text-xs" data-paper-jev-advisory="">
      {label}
    </p>
  );
};

const SingleReviewPanel = ({
  busy,
  fillImmediately,
  onClear,
  onConfirm,
  preview,
}: Readonly<{
  busy: boolean;
  fillImmediately: boolean;
  onClear: () => void;
  onConfirm: (token: string, order: VertexOrderInput) => void;
  preview: PaperSinglePreviewOutput;
}>) => (
  <div
    className="space-y-3 rounded-md border border-border bg-surface p-4"
    data-paper-review="single"
  >
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold text-sm">
        Paper order review · {preview.review.contractLabel}
      </h3>
      <StatusBadge status={preview.review.accepted ? "success" : "destructive"}>
        {preview.review.accepted ? "Ready to confirm" : "Rejected by rules"}
      </StatusBadge>
    </div>
    <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
      <div>
        <dt className="text-muted-foreground text-xs">Structure</dt>
        <dd className="font-medium">{preview.structure}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground text-xs">Max loss vs 2% gate</dt>
        <dd className="font-medium tabular-nums">
          {preview.maxLoss === null
            ? "Risk-reducing close"
            : `${money(preview.maxLoss)} (${preview.maxLossPct}%)`}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground text-xs">Premium cap</dt>
        <dd className="font-medium tabular-nums">
          {money(preview.review.cap.afterOrder)} /{" "}
          {money(preview.review.cap.limitAmount)} ({preview.review.cap.limitPct}
          %)
        </dd>
      </div>
    </dl>
    <JevAdvisoryBadge advisory={preview.jevAdvisory} />
    {preview.review.reasons.length > 0 ? (
      <ul
        className="list-disc space-y-1 pl-5 text-destructive text-sm"
        role="alert"
      >
        {preview.review.reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    ) : null}
    <div className="flex flex-wrap gap-2">
      {preview.review.accepted && preview.confirmToken !== null ? (
        <Button
          className="min-h-11"
          disabled={busy}
          onClick={() =>
            onConfirm(preview.confirmToken as string, preview.review.order)
          }
          type="button"
        >
          {fillImmediately
            ? "Confirm & fill paper order"
            : "Confirm working paper order"}
        </Button>
      ) : null}
      <Button
        className="min-h-11"
        disabled={busy}
        onClick={onClear}
        type="button"
        variant="outline"
      >
        Edit order
      </Button>
    </div>
  </div>
);

const ComboReviewPanel = ({
  busy,
  fillImmediately,
  onClear,
  onConfirm,
  preview,
}: Readonly<{
  busy: boolean;
  fillImmediately: boolean;
  onClear: () => void;
  onConfirm: (token: string, order: VertexComboInput) => void;
  preview: PaperComboPreviewOutput;
}>) => (
  <div
    className="space-y-3 rounded-md border border-border bg-surface p-4"
    data-paper-review="combo"
  >
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold text-sm">
        Paper spread review · {preview.review.label}
      </h3>
      <StatusBadge status={preview.review.accepted ? "success" : "destructive"}>
        {preview.review.accepted ? "Ready to confirm" : "Rejected by rules"}
      </StatusBadge>
    </div>
    <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
      <div>
        <dt className="text-muted-foreground text-xs">Structure</dt>
        <dd className="font-medium">{preview.structure}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground text-xs">Net debit / credit</dt>
        <dd className="font-medium tabular-nums">
          {signedMoney(preview.review.netAmount)}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground text-xs">Max loss vs 2% gate</dt>
        <dd className="font-medium tabular-nums">
          {preview.maxLoss === null
            ? "Risk-reducing close"
            : `${money(preview.maxLoss)} (${preview.maxLossPct}%)`}
        </dd>
      </div>
    </dl>
    <JevAdvisoryBadge advisory={preview.jevAdvisory} />
    {preview.review.reasons.length > 0 ? (
      <ul
        className="list-disc space-y-1 pl-5 text-destructive text-sm"
        role="alert"
      >
        {preview.review.reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    ) : null}
    <div className="flex flex-wrap gap-2">
      {preview.review.accepted && preview.confirmToken !== null ? (
        <Button
          className="min-h-11"
          disabled={busy}
          onClick={() =>
            onConfirm(preview.confirmToken as string, preview.review.order)
          }
          type="button"
        >
          {fillImmediately
            ? "Confirm & fill paper spread"
            : "Confirm working paper spread"}
        </Button>
      ) : null}
      <Button
        className="min-h-11"
        disabled={busy}
        onClick={onClear}
        type="button"
        variant="outline"
      >
        Edit spread
      </Button>
    </div>
  </div>
);

const WorkingOrdersTable = ({
  busy,
  onCancel,
  onFill,
  orders,
}: Readonly<{
  busy: boolean;
  onCancel: (orderId: string) => void;
  onFill: (orderId: string) => void;
  orders: readonly PaperOrderRecordOutput[];
}>) => {
  const working = orders.filter((o) => o.status === "working");
  if (working.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">No working paper orders.</p>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-border border-b text-muted-foreground text-xs">
            <th className="py-2 pr-3">Symbol</th>
            <th className="py-2 pr-3">Structure</th>
            <th className="py-2 pr-3">Qty</th>
            <th className="py-2 pr-3">Limit</th>
            <th className="py-2">Actions</th>
          </tr>
        </thead>
        <tbody>
          {working.map((order) => (
            <tr className="border-border border-b" key={order.id}>
              <td className="py-2 pr-3 font-medium">{order.symbol}</td>
              <td className="py-2 pr-3">{order.structure}</td>
              <td className="py-2 pr-3 tabular-nums">{order.quantity}</td>
              <td className="py-2 pr-3 tabular-nums">
                {money(order.limitPrice)}
              </td>
              <td className="py-2">
                <div className="flex flex-wrap gap-2">
                  <Button
                    className="min-h-11"
                    disabled={busy}
                    onClick={() => onFill(order.id)}
                    size="sm"
                    type="button"
                  >
                    Simulate fill
                  </Button>
                  <Button
                    className="min-h-11"
                    disabled={busy}
                    onClick={() => onCancel(order.id)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    Cancel
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const PositionsTable = ({
  onPrepareClose,
  positions,
}: Readonly<{
  onPrepareClose: (position: PaperPositionRecordOutput) => void;
  positions: readonly PaperPositionRecordOutput[];
}>) => {
  if (positions.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">No open paper positions.</p>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-border border-b text-muted-foreground text-xs">
            <th className="py-2 pr-3">Contract</th>
            <th className="py-2 pr-3">Qty</th>
            <th className="py-2 pr-3">Avg price</th>
            <th className="py-2 pr-3">Mark value</th>
            <th className="py-2">Action</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((pos) => (
            <tr className="border-border border-b" key={pos.id}>
              <td className="py-2 pr-3 font-medium">
                {pos.symbol} {pos.expiry} {pos.strike}
                {pos.right}
              </td>
              <td className="py-2 pr-3 tabular-nums">{pos.quantity}</td>
              <td className="py-2 pr-3 tabular-nums">{money(pos.avgPrice)}</td>
              <td className="py-2 pr-3 tabular-nums">{money(pos.markValue)}</td>
              <td className="py-2">
                {pos.quantity > 0 ? (
                  <Button
                    className="min-h-11"
                    onClick={() => onPrepareClose(pos)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    Close
                  </Button>
                ) : (
                  <span className="text-muted-foreground text-xs">
                    Close as combo
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const FillsTable = ({
  fills,
}: Readonly<{ fills: readonly PaperFillRecordOutput[] }>) => {
  if (fills.length === 0) {
    return <p className="text-muted-foreground text-sm">No paper fills yet.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-border border-b text-muted-foreground text-xs">
            <th className="py-2 pr-3">Label</th>
            <th className="py-2 pr-3">Qty</th>
            <th className="py-2 pr-3">Fill price</th>
            <th className="py-2 pr-3">Cash delta</th>
            <th className="py-2">Realized P&amp;L</th>
          </tr>
        </thead>
        <tbody>
          {fills.map((fill) => (
            <tr className="border-border border-b" key={fill.id}>
              <td className="py-2 pr-3 font-medium">{fill.label}</td>
              <td className="py-2 pr-3 tabular-nums">{fill.quantity}</td>
              <td className="py-2 pr-3 tabular-nums">
                {money(fill.fillPrice)}
              </td>
              <td className="py-2 pr-3 tabular-nums">
                {signedMoney(fill.netCashDelta)}
              </td>
              <td className="py-2 tabular-nums">
                {fill.realizedPnl === null
                  ? "Open"
                  : signedMoney(fill.realizedPnl)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export interface PaperOrdersProps {
  readonly gateway: PaperOrdersGateway;
  readonly initialDraft?: PaperTicketDraft | null;
}

export const PaperOrders = ({ gateway, initialDraft }: PaperOrdersProps) => {
  const idPrefix = useId();
  const [status, setStatus] = useState<PaperOrdersStatus | null>(null);
  const [mode, setMode] = useState<"single" | "vertical">(
    initialDraft?.mode ?? "single"
  );
  const [singleForm, setSingleForm] = useState<SingleFormState>(DEFAULT_SINGLE);
  const [verticalForm, setVerticalForm] =
    useState<VerticalFormState>(DEFAULT_VERTICAL);
  const [fillImmediately, setFillImmediately] = useState(true);
  const [singlePreview, setSinglePreview] =
    useState<PaperSinglePreviewOutput | null>(null);
  const [comboPreview, setComboPreview] =
    useState<PaperComboPreviewOutput | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetCash, setResetCash] = useState("100000");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const mounted = useRef(false);
  const refreshAbort = useRef<AbortController | null>(null);

  const abortPendingRefresh = useCallback(() => {
    refreshAbort.current?.abort();
  }, []);

  const refresh = useCallback(async () => {
    abortPendingRefresh();
    const controller = new AbortController();
    refreshAbort.current = controller;
    let next: PaperOrdersStatus;
    try {
      next = await gateway.status({}, { signal: controller.signal });
    } catch (error) {
      if (!controller.signal.aborted) {
        setMessage(paperOrderErrorMessage(error));
      }
      return;
    }
    if (!controller.signal.aborted) {
      setStatus(next);
    }
  }, [abortPendingRefresh, gateway]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      abortPendingRefresh();
    };
  }, [abortPendingRefresh, refresh]);

  useEffect(() => {
    if (initialDraft === undefined || initialDraft === null) return;
    setMode(initialDraft.mode);
    setSinglePreview(null);
    setComboPreview(null);
    if (initialDraft.mode === "single") {
      setSingleForm({
        expiry: initialDraft.expiry,
        limitPrice: initialDraft.limitPrice,
        quantity: initialDraft.quantity,
        right: initialDraft.right,
        side: initialDraft.side ?? "BUY",
        strike: initialDraft.strike,
        symbol: initialDraft.symbol,
      });
    } else {
      setVerticalForm({
        expiry: initialDraft.expiry,
        longStrike: initialDraft.strike,
        netLimit: initialDraft.limitPrice,
        preset: initialDraft.verticalPreset ?? "bull-call-debit",
        quantity: initialDraft.quantity,
        shortStrike: initialDraft.shortStrike ?? "",
        symbol: initialDraft.symbol,
      });
    }
  }, [initialDraft]);

  const runAction = async <T,>(
    request: () => Promise<T>,
    apply: (result: T) => Promise<void> | void
  ) => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await request();
      if (!mounted.current) return;
      await apply(result);
    } catch (error) {
      if (mounted.current) {
        setMessage(paperOrderErrorMessage(error));
      }
    } finally {
      if (mounted.current) {
        setBusy(false);
      }
    }
  };

  const handleSinglePreview = (event: FormEvent) => {
    event.preventDefault();
    void runAction(
      () => gateway.preview(buildPaperSingleInput(singleForm)),
      (result) => {
        setSinglePreview(result);
        setComboPreview(null);
      }
    );
  };

  const handleComboPreview = (event: FormEvent) => {
    event.preventDefault();
    void runAction(
      () => gateway.comboPreview(buildPaperVerticalInput(verticalForm)),
      (result) => {
        setComboPreview(result);
        setSinglePreview(null);
      }
    );
  };

  const handleSingleSubmit = (token: string, order: VertexOrderInput) => {
    void runAction(
      () =>
        gateway.submit({
          confirm: true,
          confirmToken: token,
          fillImmediately,
          order,
        }),
      async (res) => {
        setSinglePreview(null);
        setMessage(res.message);
        await refresh();
      }
    );
  };

  const handleComboSubmit = (token: string, order: VertexComboInput) => {
    void runAction(
      () =>
        gateway.comboSubmit({
          confirm: true,
          confirmToken: token,
          fillImmediately,
          order,
        }),
      async (res) => {
        setComboPreview(null);
        setMessage(res.message);
        await refresh();
      }
    );
  };

  const handleFillWorking = (orderId: string) => {
    void runAction(
      () => gateway.fill({ orderId }),
      async (res) => {
        setMessage(res.message);
        await refresh();
      }
    );
  };

  const handleCancelWorking = (orderId: string) => {
    void runAction(
      () => gateway.cancel({ orderId }),
      async (res) => {
        setMessage(res.message);
        await refresh();
      }
    );
  };

  const handleResetConfirm = (event: FormEvent) => {
    event.preventDefault();
    void runAction(
      () =>
        gateway.reset({
          confirm: true,
          startingCash: Number(resetCash),
        }),
      async (res) => {
        setResetOpen(false);
        setSinglePreview(null);
        setComboPreview(null);
        setMessage(res.message);
        await refresh();
      }
    );
  };

  const handlePrepareClose = (pos: PaperPositionRecordOutput) => {
    setMode("single");
    setSinglePreview(null);
    setComboPreview(null);
    setSingleForm({
      expiry: pos.expiry,
      limitPrice: String(pos.avgPrice),
      quantity: String(pos.quantity),
      right: pos.right,
      side: "SELL",
      strike: String(pos.strike),
      symbol: pos.symbol,
    });
  };

  return (
    <section
      aria-label="Paper trading ticket"
      className="space-y-6"
      data-paper-orders=""
    >
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-info-border bg-info-subtle p-3 text-info-foreground text-sm"
        role="status"
      >
        <span>
          Paper account · Simulated PostgreSQL ledger (no IBKR connection).
          Defined-risk options only; 2% max-loss and 6%/2% premium caps apply.
        </span>
        <StatusBadge status="info">Paper only</StatusBadge>
      </div>

      {message === null ? null : (
        <p
          className="rounded-md border border-border bg-surface p-3 text-sm"
          role="status"
        >
          {message}
        </p>
      )}

      {status === null ? null : (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <SummaryMetric
              label="Paper NLV"
              value={money(status.account.netLiquidation)}
            />
            <SummaryMetric label="Cash" value={money(status.account.cash)} />
            <SummaryMetric
              label="Buying power"
              value={money(status.account.buyingPower)}
            />
            <SummaryMetric
              label="Collateral"
              value={money(status.account.reservedCollateral)}
            />
            <SummaryMetric
              label="Open value"
              value={money(status.account.openPositionValue)}
            />
            <SummaryMetric
              label="Realized P&L"
              value={signedMoney(status.account.realizedPnl)}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs">
            <span>{status.account.valuationNote}</span>
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={() => setResetOpen((prev) => !prev)}
              size="sm"
              type="button"
              variant="outline"
            >
              {resetOpen ? "Cancel reset" : "Reset paper account"}
            </Button>
          </div>
          {resetOpen ? (
            <form
              className="flex flex-wrap items-end gap-3 rounded-md border border-border bg-surface p-3"
              onSubmit={handleResetConfirm}
            >
              <div className="space-y-1">
                <Label htmlFor={`${idPrefix}-reset-cash`}>
                  Starting cash ($)
                </Label>
                <Input
                  className="h-11 w-40"
                  id={`${idPrefix}-reset-cash`}
                  min={1000}
                  max={10_000_000}
                  onChange={(e) => setResetCash(e.target.value)}
                  required
                  type="number"
                  value={resetCash}
                />
              </div>
              <Button className="min-h-11" disabled={busy} type="submit">
                Confirm reset ledger
              </Button>
            </form>
          ) : null}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          aria-pressed={mode === "single"}
          className="min-h-11"
          onClick={() => {
            setMode("single");
            setComboPreview(null);
          }}
          type="button"
          variant={mode === "single" ? "default" : "outline"}
        >
          Single option
        </Button>
        <Button
          aria-pressed={mode === "vertical"}
          className="min-h-11"
          onClick={() => {
            setMode("vertical");
            setSinglePreview(null);
          }}
          type="button"
          variant={mode === "vertical" ? "default" : "outline"}
        >
          Vertical spread
        </Button>
        <label className="ml-auto inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
          <input
            checked={fillImmediately}
            className="size-4"
            onChange={(e) => setFillImmediately(e.target.checked)}
            type="checkbox"
          />
          Fill immediately at limit
        </label>
      </div>

      {mode === "single" ? (
        <form
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={handleSinglePreview}
        >
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-sym`}>Symbol</Label>
            <Input
              className="h-11"
              id={`${idPrefix}-sym`}
              onChange={(e) =>
                setSingleForm((f) => ({ ...f, symbol: e.target.value }))
              }
              placeholder="SPY"
              required
              value={singleForm.symbol}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-exp`}>Expiry (YYYYMMDD)</Label>
            <Input
              className="h-11"
              id={`${idPrefix}-exp`}
              onChange={(e) =>
                setSingleForm((f) => ({ ...f, expiry: e.target.value }))
              }
              placeholder="20270115"
              required
              value={singleForm.expiry}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-strike`}>Strike</Label>
            <Input
              className="h-11"
              id={`${idPrefix}-strike`}
              onChange={(e) =>
                setSingleForm((f) => ({ ...f, strike: e.target.value }))
              }
              placeholder="500"
              required
              step="any"
              type="number"
              value={singleForm.strike}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-right`}>Right</Label>
            <select
              className={SELECT_CLASS}
              id={`${idPrefix}-right`}
              onChange={(e) =>
                setSingleForm((f) => ({
                  ...f,
                  right: e.target.value as "C" | "P",
                }))
              }
              value={singleForm.right}
            >
              <option value="C">Call</option>
              <option value="P">Put</option>
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-side`}>Side</Label>
            <select
              className={SELECT_CLASS}
              id={`${idPrefix}-side`}
              onChange={(e) =>
                setSingleForm((f) => ({
                  ...f,
                  side: e.target.value as "BUY" | "SELL",
                }))
              }
              value={singleForm.side}
            >
              <option value="BUY">Buy to open</option>
              <option value="SELL">Sell to close</option>
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-qty`}>Quantity</Label>
            <Input
              className="h-11"
              id={`${idPrefix}-qty`}
              min={1}
              onChange={(e) =>
                setSingleForm((f) => ({ ...f, quantity: e.target.value }))
              }
              required
              type="number"
              value={singleForm.quantity}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-limit`}>Limit price</Label>
            <Input
              className="h-11"
              id={`${idPrefix}-limit`}
              onChange={(e) =>
                setSingleForm((f) => ({ ...f, limitPrice: e.target.value }))
              }
              placeholder="2.50"
              required
              step="any"
              type="number"
              value={singleForm.limitPrice}
            />
          </div>
          <div className="flex items-end">
            <Button className="min-h-11 w-full" disabled={busy} type="submit">
              Review paper order
            </Button>
          </div>
        </form>
      ) : (
        <form
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={handleComboPreview}
        >
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-vsym`}>Symbol</Label>
            <Input
              className="h-11"
              id={`${idPrefix}-vsym`}
              onChange={(e) =>
                setVerticalForm((f) => ({ ...f, symbol: e.target.value }))
              }
              placeholder="SPY"
              required
              value={verticalForm.symbol}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-vexp`}>Expiry (YYYYMMDD)</Label>
            <Input
              className="h-11"
              id={`${idPrefix}-vexp`}
              onChange={(e) =>
                setVerticalForm((f) => ({ ...f, expiry: e.target.value }))
              }
              placeholder="20270115"
              required
              value={verticalForm.expiry}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-vpreset`}>Vertical type</Label>
            <select
              className={SELECT_CLASS}
              id={`${idPrefix}-vpreset`}
              onChange={(e) =>
                setVerticalForm((f) => ({
                  ...f,
                  preset: e.target.value as VerticalPreset,
                }))
              }
              value={verticalForm.preset}
            >
              <option value="bull-call-debit">Bull call debit</option>
              <option value="bear-put-debit">Bear put debit</option>
              <option value="bull-put-credit">Bull put credit</option>
              <option value="bear-call-credit">Bear call credit</option>
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-vlong`}>Buy strike</Label>
            <Input
              className="h-11"
              id={`${idPrefix}-vlong`}
              onChange={(e) =>
                setVerticalForm((f) => ({ ...f, longStrike: e.target.value }))
              }
              placeholder="500"
              required
              step="any"
              type="number"
              value={verticalForm.longStrike}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-vshort`}>Sell strike</Label>
            <Input
              className="h-11"
              id={`${idPrefix}-vshort`}
              onChange={(e) =>
                setVerticalForm((f) => ({ ...f, shortStrike: e.target.value }))
              }
              placeholder="510"
              required
              step="any"
              type="number"
              value={verticalForm.shortStrike}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-vqty`}>Quantity</Label>
            <Input
              className="h-11"
              id={`${idPrefix}-vqty`}
              min={1}
              onChange={(e) =>
                setVerticalForm((f) => ({ ...f, quantity: e.target.value }))
              }
              required
              type="number"
              value={verticalForm.quantity}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-vlimit`}>Net debit/credit</Label>
            <Input
              className="h-11"
              id={`${idPrefix}-vlimit`}
              onChange={(e) =>
                setVerticalForm((f) => ({ ...f, netLimit: e.target.value }))
              }
              placeholder="2.00"
              required
              step="any"
              type="number"
              value={verticalForm.netLimit}
            />
          </div>
          <div className="flex items-end">
            <Button className="min-h-11 w-full" disabled={busy} type="submit">
              Review paper spread
            </Button>
          </div>
        </form>
      )}

      {singlePreview === null ? null : (
        <SingleReviewPanel
          busy={busy}
          fillImmediately={fillImmediately}
          onClear={() => setSinglePreview(null)}
          onConfirm={handleSingleSubmit}
          preview={singlePreview}
        />
      )}

      {comboPreview === null ? null : (
        <ComboReviewPanel
          busy={busy}
          fillImmediately={fillImmediately}
          onClear={() => setComboPreview(null)}
          onConfirm={handleComboSubmit}
          preview={comboPreview}
        />
      )}

      {status === null ? null : (
        <div className="space-y-6">
          <div className="space-y-2">
            <h3 className="font-semibold text-sm">Working paper orders</h3>
            <WorkingOrdersTable
              busy={busy}
              onCancel={handleCancelWorking}
              onFill={handleFillWorking}
              orders={status.orders}
            />
          </div>
          <div className="space-y-2">
            <h3 className="font-semibold text-sm">Open paper positions</h3>
            <PositionsTable
              onPrepareClose={handlePrepareClose}
              positions={status.positions}
            />
          </div>
          <div className="space-y-2">
            <h3 className="font-semibold text-sm">Paper fills</h3>
            <FillsTable fills={status.fills} />
          </div>
        </div>
      )}
    </section>
  );
};
