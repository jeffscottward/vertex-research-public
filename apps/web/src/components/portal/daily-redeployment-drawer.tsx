"use client";

import type {
  DailyRedeploymentGateVerdict,
  DailyRedeploymentPositionOutput,
  DailyRedeploymentSetPreferenceInput,
} from "@darkfactory/api";
import { summarizeRedeploymentGates } from "@darkfactory/api";
import { cn } from "@darkfactory/ui";
import { CheckCircle2, Clock, ShieldAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { OptionPayoffChart } from "./daily-redeployment-charts.tsx";

const PREFERENCE_OPTIONS: readonly Readonly<{
  value: DailyRedeploymentSetPreferenceInput["preference"];
  label: string;
  description: string;
}>[] = [
  {
    description: "Leave proposal unapproved pending manual review.",
    label: "Manual pending",
    value: "manual_pending",
  },
  {
    description: "Mark proposal approved as operator intent (no live order).",
    label: "Approve proposal",
    value: "approved_proposal",
  },
  {
    description:
      "Allow auto-rebalance eligibility for intraday/0DTE classified rows only.",
    label: "Auto-rebalance eligible",
    value: "auto_rebalance_eligible",
  },
  {
    description: "Skip this proposal for today's redeployment plan.",
    label: "Skip",
    value: "skipped",
  },
];

const formatOptionalNumber = (value: number | null, digits: number): string =>
  value === null ? "Not reported" : value.toFixed(digits);

const formatUsdNullable = (value: number | null, fallback: string): string =>
  value === null
    ? fallback
    : `$${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

const GATE_ROW_STYLES = {
  blocked: {
    detailClass: "text-foreground",
    Icon: ShieldAlert,
    iconClass: "text-destructive",
    label: "Blocked",
    rowClass: "border-destructive/50 bg-destructive/10",
  },
  not_live: {
    detailClass: "text-foreground",
    Icon: Clock,
    iconClass: "text-warning-foreground",
    label: "Quotes not live",
    rowClass: "border-warning-border bg-warning-subtle",
  },
  pass: {
    detailClass: "text-muted-foreground",
    Icon: CheckCircle2,
    iconClass: "text-success",
    label: "Pass",
    rowClass: "border-border bg-background",
  },
} as const;

const GateRow = ({ gate }: { readonly gate: DailyRedeploymentGateVerdict }) => {
  const { Icon, detailClass, iconClass, label, rowClass } =
    GATE_ROW_STYLES[summarizeRedeploymentGates([gate])];
  return (
    <li
      className={cn(
        "flex items-start gap-2 rounded border px-3 py-2",
        rowClass
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn("mt-0.5 size-4 shrink-0", iconClass)}
      />
      <div>
        <p className="font-medium text-foreground">
          {`${gate.label}: ${label}`}
        </p>
        <p className={detailClass}>{gate.detail}</p>
      </div>
    </li>
  );
};

export const DailyRedeploymentDetailDrawer = ({
  position,
  viewerReadOnly,
  saving,
  saveError,
  onClose,
  onSavePreference,
}: {
  readonly position: DailyRedeploymentPositionOutput;
  readonly viewerReadOnly: boolean;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly onClose: () => void;
  readonly onSavePreference: (
    preference: DailyRedeploymentSetPreferenceInput["preference"],
    note: string
  ) => void;
}) => {
  const [selectedPref, setSelectedPref] = useState<
    DailyRedeploymentSetPreferenceInput["preference"]
  >(position.operatorPreference);
  const [note, setNote] = useState<string>(position.operatorNote ?? "");
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setSelectedPref(position.operatorPreference);
    setNote(position.operatorNote ?? "");
  }, [
    position.positionKey,
    position.operatorPreference,
    position.operatorNote,
  ]);

  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeButtonRef.current?.focus();
    return () => {
      previousFocus?.focus();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const isOptionDisabled = (
    pref: DailyRedeploymentSetPreferenceInput["preference"]
  ): boolean => {
    if (viewerReadOnly || saving) return true;
    if (
      !position.allGatesPassed &&
      (pref === "approved_proposal" || pref === "auto_rebalance_eligible")
    ) {
      return true;
    }
    return (
      pref === "auto_rebalance_eligible" &&
      position.executionMode !== "auto_eligible_intraday"
    );
  };

  return (
    <div
      aria-labelledby="redeploy-drawer-title"
      aria-modal="true"
      className="fixed inset-0 z-50 flex justify-end bg-background/80 backdrop-blur-xs"
      data-testid="redeployment-detail-drawer"
      role="dialog"
    >
      <div className="flex h-full w-full max-w-2xl flex-col overflow-y-auto border-border border-l bg-card p-5 shadow-lg">
        <div className="flex items-start justify-between gap-3 border-border border-b pb-4">
          <div className="space-y-1">
            <h2
              className="font-semibold text-foreground text-lg"
              id="redeploy-drawer-title"
            >
              {`${position.symbol} · ${position.structure}`}
            </h2>
            <p className="text-muted-foreground text-xs">
              {`${position.bucketName} · ${position.phaseWindowLabel} · ${position.dte} DTE${position.isLeaps ? " (LEAPS)" : ""}`}
            </p>
          </div>
          <button
            aria-label="Close position detail"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border bg-background text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
            onClick={onClose}
            ref={closeButtonRef}
            type="button"
          >
            <X className="size-5" />
          </button>
        </div>

        <div className="mt-4 space-y-5">
          <OptionPayoffChart position={position} />

          <section className="space-y-2">
            <h3 className="font-semibold text-foreground text-sm">
              Option legs and Greeks
            </h3>
            <div className="overflow-x-auto rounded border border-border">
              <table className="w-full text-left text-xs">
                <thead className="border-border border-b bg-muted/50 text-muted-foreground">
                  <tr>
                    <th className="px-2.5 py-2 font-medium">Side</th>
                    <th className="px-2.5 py-2 font-medium">Type</th>
                    <th className="px-2.5 py-2 font-medium">Strike</th>
                    <th className="px-2.5 py-2 font-medium">Expiry</th>
                    <th className="px-2.5 py-2 font-medium">Price</th>
                    <th className="px-2.5 py-2 font-medium">Delta</th>
                    <th className="px-2.5 py-2 font-medium">IV</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border font-mono">
                  {position.legs.map((leg) => (
                    <tr
                      key={`${leg.side}-${leg.optionType}-${leg.strike}-${leg.expiry}`}
                    >
                      <td className="px-2.5 py-2 uppercase">{leg.side}</td>
                      <td className="px-2.5 py-2 uppercase">
                        {leg.optionType}
                      </td>
                      <td className="px-2.5 py-2">{`$${leg.strike.toFixed(2)}`}</td>
                      <td className="px-2.5 py-2">{leg.expiry}</td>
                      <td className="px-2.5 py-2">{`$${leg.premium.toFixed(2)}`}</td>
                      <td className="px-2.5 py-2">
                        {formatOptionalNumber(leg.delta, 2)}
                      </td>
                      <td className="px-2.5 py-2">
                        {leg.iv === null
                          ? "Not reported"
                          : `${(leg.iv * 100).toFixed(1)}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <dl className="grid grid-cols-2 gap-2 rounded border border-border bg-background p-3 text-xs sm:grid-cols-3">
              <div>
                <dt className="text-muted-foreground">Net delta</dt>
                <dd className="font-medium font-mono text-foreground">
                  {formatOptionalNumber(position.greeks.delta, 3)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Net gamma</dt>
                <dd className="font-medium font-mono text-foreground">
                  {formatOptionalNumber(position.greeks.gamma, 4)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Net theta</dt>
                <dd className="font-medium font-mono text-foreground">
                  {formatOptionalNumber(position.greeks.theta, 3)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Net vega</dt>
                <dd className="font-medium font-mono text-foreground">
                  {formatOptionalNumber(position.greeks.vega, 3)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Max loss (% NLV)</dt>
                <dd className="font-medium font-mono text-foreground">
                  {`${position.maxLossNlvPct.toFixed(2)}% (${formatUsdNullable(position.maxLossUsd, "Redacted")})`}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Max profit</dt>
                <dd className="font-medium font-mono text-foreground">
                  {position.structure === "longCall"
                    ? "Unlimited"
                    : formatUsdNullable(position.maxProfitUsd, "Redacted")}
                </dd>
              </div>
            </dl>
          </section>

          <section className="space-y-2">
            <h3 className="font-semibold text-foreground text-sm">
              Standing Vertex safety gates
            </h3>
            <ul className="space-y-1.5 text-xs">
              {position.gates.map((gate) => (
                <GateRow gate={gate} key={gate.id} />
              ))}
            </ul>
            <p className="text-muted-foreground text-xs">
              {position.rationale}
            </p>
          </section>

          <section className="space-y-3 rounded-md border border-border bg-background p-4">
            <div className="space-y-1">
              <h3 className="font-semibold text-foreground text-sm">
                Operator proposal preference
              </h3>
              <p className="text-muted-foreground text-xs">
                Saves proposal intent in PostgreSQL only. Never places live
                orders, never arms trading, and never modifies risk caps.
              </p>
            </div>

            {viewerReadOnly ? (
              <p className="rounded border border-border bg-muted px-3 py-2 text-muted-foreground text-xs">
                Read-only viewer session: preferences are locked.
              </p>
            ) : null}

            <div className="grid gap-2 sm:grid-cols-2">
              {PREFERENCE_OPTIONS.map((option) => {
                const disabled = isOptionDisabled(option.value);
                const active = selectedPref === option.value;
                return (
                  <button
                    aria-pressed={active}
                    className={cn(
                      "min-h-11 rounded-md border px-3 py-2 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                      active
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-border bg-card text-foreground hover:bg-accent",
                      disabled ? "cursor-not-allowed opacity-50" : ""
                    )}
                    disabled={disabled}
                    key={option.value}
                    onClick={() => setSelectedPref(option.value)}
                    type="button"
                  >
                    <span className="block font-semibold">{option.label}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {option.description}
                    </span>
                  </button>
                );
              })}
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-foreground">
                Operator note (optional, max 500 chars)
              </span>
              <input
                className="min-h-11 w-full rounded-md border border-input bg-card px-3 text-foreground text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
                disabled={viewerReadOnly || saving}
                maxLength={500}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Reason, entry trigger, or review note"
                type="text"
                value={note}
              />
            </label>

            {saveError === null ? null : (
              <p
                className="rounded border border-destructive/50 bg-destructive/10 px-3 py-2 text-destructive text-xs"
                role="alert"
              >
                {saveError}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-muted-foreground">
                {position.preferenceUpdatedAt === null
                  ? "No saved operator preference yet"
                  : `Saved at ${position.preferenceUpdatedAt}`}
              </span>
              <button
                className="min-h-11 rounded-md bg-primary px-4 font-medium text-primary-foreground text-sm hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
                disabled={viewerReadOnly || saving}
                onClick={() => onSavePreference(selectedPref, note)}
                type="button"
              >
                {saving ? "Saving..." : "Save preference"}
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
