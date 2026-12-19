"use client";

import type {
  DailyRedeploymentLatestOutput,
  DailyRedeploymentPlanOutput,
  DailyRedeploymentPositionOutput,
  DailyRedeploymentSetPreferenceInput,
} from "@darkfactory/api";
import { cn } from "@darkfactory/ui";
import { ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import {
  RedeploymentAllocationDonut,
  RedeploymentPhasedGantt,
} from "./daily-redeployment-charts.tsx";
import {
  createBrowserDailyRedeploymentGateway,
  type DailyRedeploymentGateway,
} from "./daily-redeployment-client.ts";
import { DailyRedeploymentDetailDrawer } from "./daily-redeployment-drawer.tsx";

const REGIME_LABELS: Record<
  DailyRedeploymentPlanOutput["regimeSummary"],
  string
> = {
  incomplete: "Regime: Incomplete inputs",
  mixed: "Regime: Mixed",
  risk_off: "Regime: Risk-off",
  risk_on: "Regime: Risk-on",
};

const PREFERENCE_LABELS: Record<
  DailyRedeploymentPositionOutput["operatorPreference"],
  string
> = {
  approved_proposal: "Approved proposal",
  auto_rebalance_eligible: "Auto-rebalance eligible",
  manual_pending: "Manual pending",
  skipped: "Skipped",
};

const formatNlv = (value: number | null): string =>
  value === null
    ? "Redacted"
    : `$${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

const PlanKpiRow = ({
  plan,
}: {
  readonly plan: DailyRedeploymentPlanOutput;
}) => {
  const passedCount = plan.positions.filter((pos) => pos.allGatesPassed).length;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="min-h-24 rounded-md border border-border bg-card p-4">
        <p className="text-muted-foreground text-xs">Reference NLV</p>
        <p className="mt-1 font-bold font-mono text-foreground text-xl">
          {formatNlv(plan.nlvReferenceUsd)}
        </p>
        <p className="mt-1 text-muted-foreground text-xs">
          {plan.nlvSource === "configured_reference"
            ? "Configured reference"
            : "Model reference"}
        </p>
      </div>
      <div className="min-h-24 rounded-md border border-border bg-card p-4">
        <p className="text-muted-foreground text-xs">
          Portfolio at-risk budget
        </p>
        <p className="mt-1 font-bold font-mono text-foreground text-xl">
          {`${plan.currentAtRiskPct.toFixed(1)}% -> ${plan.targetAtRiskPct.toFixed(1)}%`}
        </p>
        <p className="mt-1 text-muted-foreground text-xs">
          Defined-risk max loss (% NLV)
        </p>
      </div>
      <div className="min-h-24 rounded-md border border-border bg-card p-4">
        <p className="text-muted-foreground text-xs">Target cash reserve</p>
        <p className="mt-1 font-bold font-mono text-foreground text-xl">
          {`${plan.cashReservePct.toFixed(1)}%`}
        </p>
        <p className="mt-1 text-muted-foreground text-xs">
          Unallocated reserve held in cash
        </p>
      </div>
      <div className="min-h-24 rounded-md border border-border bg-card p-4">
        <p className="text-muted-foreground text-xs">Safety gate status</p>
        <p className="mt-1 font-bold font-mono text-foreground text-xl">
          {`${passedCount} / ${plan.positions.length} pass`}
        </p>
        <p className="mt-1 text-muted-foreground text-xs">
          Options only · &lt;= 2% max loss
        </p>
      </div>
    </div>
  );
};

const MarketNotesContext = ({
  notes,
}: {
  readonly notes: DailyRedeploymentPlanOutput["marketNotes"];
}) => (
  <details className="rounded-md border border-border bg-card p-4">
    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 font-semibold text-foreground text-sm">
      <span>{`Active Market Notes context (${notes.length})`}</span>
      <span className="font-normal text-muted-foreground text-xs">
        Research context only — never authorizes orders
      </span>
    </summary>
    {notes.length === 0 ? (
      <p className="mt-3 text-muted-foreground text-sm">
        No active owner Market Notes were attached to this snapshot.
      </p>
    ) : (
      <ul className="mt-3 divide-y divide-border text-xs">
        {notes.map((note) => (
          <li className="space-y-1 py-2.5" key={note.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-foreground">{note.theme}</span>
              <span className="font-mono text-muted-foreground">
                {`${note.stance} · ${note.confidence}${note.reviewBy === null ? "" : ` · review ${note.reviewBy}`}`}
              </span>
            </div>
            <p className="font-mono text-[11px] text-muted-foreground">
              {`Claims: ${note.claimCounts.supported} supported, ${note.claimCounts.contradicted} contradicted, ${note.claimCounts.unverified} unverified, ${note.claimCounts.cannotCheck} cannot check`}
            </p>
          </li>
        ))}
      </ul>
    )}
  </details>
);

const PositionsTable = ({
  positions,
  onInspect,
}: {
  readonly positions: readonly DailyRedeploymentPositionOutput[];
  readonly onInspect: (positionKey: string) => void;
}) => (
  <section
    aria-labelledby="redeploy-positions-title"
    className="space-y-3 rounded-md border border-border bg-card p-4"
  >
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2
        className="font-semibold text-base text-foreground"
        id="redeploy-positions-title"
      >
        Daily redeployment and rebalancing proposals
      </h2>
      <span className="text-muted-foreground text-xs">
        Select any position to inspect both-sides option payoff and save intent
      </span>
    </div>

    {positions.length === 0 ? (
      <p className="text-muted-foreground text-sm">
        No proposed option positions for this date (100% cash stance).
      </p>
    ) : (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="border-border border-b text-muted-foreground text-xs">
            <tr>
              <th className="py-2 pr-3 font-medium">Position</th>
              <th className="py-2 pr-3 font-medium">Bucket</th>
              <th className="py-2 pr-3 font-medium">Action</th>
              <th className="py-2 pr-3 font-medium">NLV (Cur -&gt; Tgt)</th>
              <th className="py-2 pr-3 font-medium">Max loss</th>
              <th className="py-2 pr-3 font-medium">Execution class</th>
              <th className="py-2 pr-3 font-medium">Gates</th>
              <th className="py-2 pr-3 font-medium">Intent</th>
              <th className="py-2 text-right font-medium">Payoff</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {positions.map((pos) => {
              const deltaSign = pos.deltaNlvPct > 0 ? "+" : "";
              const isAuto = pos.executionMode === "auto_eligible_intraday";
              return (
                <tr key={pos.positionKey}>
                  <td className="py-2.5 pr-3">
                    <div className="font-mono font-semibold text-foreground">
                      {pos.symbol}
                    </div>
                    <div className="text-muted-foreground text-xs">
                      {`${pos.structure} · ${pos.dte}d`}
                    </div>
                  </td>
                  <td className="py-2.5 pr-3 text-foreground text-xs">
                    {pos.bucketName}
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-foreground text-xs uppercase">
                    {pos.action}
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-foreground text-xs">
                    {`${pos.currentNlvPct.toFixed(2)}% -> ${pos.targetNlvPct.toFixed(2)}% (${deltaSign}${pos.deltaNlvPct.toFixed(2)}%)`}
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-foreground text-xs">
                    {`${pos.maxLossNlvPct.toFixed(2)}%`}
                  </td>
                  <td className="py-2.5 pr-3 text-xs">
                    <span
                      className={cn(
                        "inline-block rounded-full border px-2 py-0.5 font-mono text-[11px]",
                        isAuto
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                          : "border-border bg-muted text-muted-foreground"
                      )}
                    >
                      {isAuto ? "Auto-eligible 0DTE" : "Manual approval"}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 text-xs">
                    <span
                      className={cn(
                        "inline-block rounded-full border px-2 py-0.5 font-mono text-[11px]",
                        pos.allGatesPassed
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                          : "border-destructive/50 bg-destructive/10 text-destructive"
                      )}
                    >
                      {pos.allGatesPassed ? "Pass (5/5)" : "Blocked"}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 text-foreground text-xs">
                    {PREFERENCE_LABELS[pos.operatorPreference]}
                  </td>
                  <td className="py-2.5 text-right">
                    <button
                      className="min-h-11 rounded-md border border-border bg-background px-3 font-medium text-foreground text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                      onClick={() => onInspect(pos.positionKey)}
                      type="button"
                    >
                      Inspect payoff
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    )}
  </section>
);

export const DailyRedeploymentWorkspace = ({
  gateway: injectedGateway,
}: {
  readonly gateway?: DailyRedeploymentGateway;
}) => {
  const [gateway] = useState<DailyRedeploymentGateway>(
    () => injectedGateway ?? createBrowserDailyRedeploymentGateway()
  );
  const [selectedDate, setSelectedDate] = useState<string | undefined>(
    undefined
  );
  const [data, setData] = useState<DailyRedeploymentLatestOutput | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activePositionKey, setActivePositionKey] = useState<string | null>(
    null
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const loadPlan = useCallback(
    async (planDate?: string) => {
      setLoading(true);
      setLoadError(null);
      try {
        const result = await gateway.latest(planDate);
        setData(result);
      } catch (error) {
        setLoadError(
          error instanceof Error
            ? error.message
            : "Failed to load daily redeployment plan"
        );
      } finally {
        setLoading(false);
      }
    },
    [gateway]
  );

  useEffect(() => {
    void loadPlan(selectedDate);
  }, [loadPlan, selectedDate]);

  const handleDateChange = (nextDate: string) => {
    setActivePositionKey(null);
    setSaveError(null);
    setSelectedDate(nextDate);
  };

  const handleSavePreference = async (
    currentData: DailyRedeploymentLatestOutput,
    currentPlan: DailyRedeploymentPlanOutput,
    positionKey: string,
    preference: DailyRedeploymentSetPreferenceInput["preference"],
    note: string
  ) => {
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await gateway.setPreference({
        note,
        planDate: currentPlan.planDate,
        positionKey,
        preference,
      });
      setData({
        ...currentData,
        plan: {
          ...currentPlan,
          positions: currentPlan.positions.map((pos) =>
            pos.positionKey === updated.position.positionKey
              ? updated.position
              : pos
          ),
        },
      });
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : "Failed to save preference"
      );
    } finally {
      setSaving(false);
    }
  };

  const plan = data?.plan ?? null;
  const activePosition =
    plan?.positions.find((pos) => pos.positionKey === activePositionKey) ??
    null;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-bold text-2xl text-foreground">
            Daily redeployment
          </h1>
          <p className="text-muted-foreground text-sm">
            Midnight 24/7 defined-risk options rebalancing plan (00:00 ET)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data !== null && data.recentDates.length > 0 ? (
            <label className="flex items-center gap-2 text-muted-foreground text-xs">
              <span>Plan date</span>
              <select
                aria-label="Plan date"
                className="min-h-11 rounded-md border border-input bg-card px-3 font-mono text-foreground text-sm focus-visible:outline-2 focus-visible:outline-ring"
                onChange={(event) => handleDateChange(event.target.value)}
                value={plan?.planDate ?? data.recentDates[0]?.planDate}
              >
                {data.recentDates.map((entry) => (
                  <option key={entry.planDate} value={entry.planDate}>
                    {`${entry.planDate} (${entry.regimeSummary})`}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {plan === null ? null : (
            <span className="rounded-full border border-border bg-muted px-3 py-1.5 font-mono text-foreground text-xs">
              {REGIME_LABELS[plan.regimeSummary]}
            </span>
          )}
        </div>
      </header>

      <div
        className="flex items-start gap-2.5 rounded-md border border-border bg-muted/40 px-4 py-3 text-foreground text-xs"
        role="note"
      >
        <ShieldCheck
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-emerald-500"
        />
        <p>
          Proposal and preference view only. Approve and Auto-rebalance save
          operator intent in PostgreSQL and never place live orders, arm
          trading, or modify risk caps. Defined-risk options only — zero shares.
        </p>
      </div>

      {loading ? (
        <div
          aria-busy="true"
          className="min-h-64 space-y-3 rounded-md border border-border bg-card p-6"
          data-testid="redeployment-loading"
        >
          <p className="text-muted-foreground text-sm">
            Loading daily redeployment plan...
          </p>
        </div>
      ) : loadError === null ? (
        plan === null ? (
          <div className="space-y-2 rounded-md border border-border bg-card p-6">
            <h2 className="font-semibold text-base text-foreground">
              No daily redeployment snapshot stored yet
            </h2>
            <p className="text-muted-foreground text-sm">
              Run the midnight generator to ingest today&apos;s defined-risk
              rebalancing plan into PostgreSQL.
            </p>
          </div>
        ) : (
          <>
            <p className="font-medium text-foreground text-sm">
              {plan.summaryHeadline}
            </p>
            <PlanKpiRow plan={plan} />
            <div className="grid gap-4 lg:grid-cols-2">
              <RedeploymentAllocationDonut
                buckets={plan.buckets}
                cashReservePct={plan.cashReservePct}
              />
              <RedeploymentPhasedGantt
                phases={plan.phases}
                positions={plan.positions}
              />
            </div>
            <PositionsTable
              onInspect={(key) => {
                setSaveError(null);
                setActivePositionKey(key);
              }}
              positions={plan.positions}
            />
            <MarketNotesContext notes={plan.marketNotes} />
          </>
        )
      ) : (
        <div
          className="space-y-3 rounded-md border border-destructive/50 bg-destructive/10 p-5"
          role="alert"
        >
          <p className="font-medium text-destructive text-sm">{loadError}</p>
          <button
            className="min-h-11 rounded-md border border-border bg-card px-4 font-medium text-foreground text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => void loadPlan(selectedDate)}
            type="button"
          >
            Retry
          </button>
        </div>
      )}

      {activePosition === null || data === null || plan === null ? null : (
        <DailyRedeploymentDetailDrawer
          onClose={() => {
            setActivePositionKey(null);
            setSaveError(null);
          }}
          onSavePreference={(pref, note) =>
            void handleSavePreference(
              data,
              plan,
              activePosition.positionKey,
              pref,
              note
            )
          }
          position={activePosition}
          saveError={saveError}
          saving={saving}
          viewerReadOnly={data.viewerReadOnly}
        />
      )}
    </div>
  );
};
