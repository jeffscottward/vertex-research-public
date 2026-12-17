"use client";

import type {
  AgentAlertEvaluateOutput,
  AgentAlertEventOutput,
  AgentAlertMetricKind,
  AgentAlertRuleOutput,
  AgentMemoryEntryOutput,
  AgentRolloutArmSummaryOutput,
  AgentRolloutAssignmentOutput,
  AgentRolloutExperimentOutput,
  AgentSteeringDirectiveOutput,
} from "@darkfactory/api";
import { ROLLOUT_TOTAL_WEIGHT_BPS } from "@darkfactory/api";
import {
  Button,
  Input,
  SectionHeader,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import {
  Bell,
  Brain,
  Check,
  Compass,
  GitBranch,
  Play,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { OperatorAccessRequired } from "./agent-ops-client.tsx";
import { TerminalSelect } from "./quant-controls.tsx";
import {
  type AgentProductionGateway,
  type AgentProductionTab,
  createBrowserAgentProductionGateway,
  describeAgentProductionFailure,
  formatBps,
  formatPercent,
  isAgentProductionForbidden,
} from "./agent-production-client.ts";

export interface AgentProductionSectionProps {
  readonly gateway?: AgentProductionGateway;
  readonly initialTab?: AgentProductionTab;
}

const selectClass =
  "h-11 rounded-md border border-border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const TABS: readonly Readonly<{
  id: AgentProductionTab;
  label: string;
}>[] = [
  { id: "rollouts", label: "A/B Rollouts" },
  { id: "alerts", label: "Production Alerts" },
  { id: "memory", label: "Agent Memory" },
  { id: "steering", label: "Subagent Steering" },
];

const TabIcon = ({ tab }: { readonly tab: AgentProductionTab }) => {
  if (tab === "rollouts") {
    return <GitBranch aria-hidden="true" className="size-4" />;
  }
  if (tab === "alerts") return <Bell aria-hidden="true" className="size-4" />;
  if (tab === "memory") return <Brain aria-hidden="true" className="size-4" />;
  return <Compass aria-hidden="true" className="size-4" />;
};

type ActionRunner = (work: () => Promise<void>) => Promise<void>;

const RolloutsPanel = ({
  busy,
  gateway,
  reload,
  rollouts,
  runAction,
}: {
  readonly busy: boolean;
  readonly gateway: AgentProductionGateway;
  readonly reload: () => Promise<void>;
  readonly rollouts: readonly AgentRolloutExperimentOutput[];
  readonly runAction: ActionRunner;
}) => {
  const [expKey, setExpKey] = useState("");
  const [expName, setExpName] = useState("");
  const [expFramework, setExpFramework] = useState("tradingagents");
  const [controlWeight, setControlWeight] = useState("8000");
  const [candidateWeight, setCandidateWeight] = useState("2000");
  const [previewSubject, setPreviewSubject] = useState("run-subject-1");
  const [previewResult, setPreviewResult] =
    useState<AgentRolloutAssignmentOutput | null>(null);
  const [comparison, setComparison] = useState<{
    experiment: AgentRolloutExperimentOutput;
    arms: AgentRolloutArmSummaryOutput[];
  } | null>(null);

  const controlBps = Number.parseInt(controlWeight, 10) || 0;
  const candidateBps = Number.parseInt(candidateWeight, 10) || 0;
  const totalBps = controlBps + candidateBps;
  const weightValid =
    controlBps >= 0 &&
    candidateBps >= 0 &&
    totalBps === ROLLOUT_TOTAL_WEIGHT_BPS;

  return (
    <div className="space-y-6">
      <form
        className="grid gap-3 rounded-md border border-border p-4 sm:grid-cols-2 lg:grid-cols-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (!weightValid) return;
          void runAction(async () => {
            await gateway.createRollout({
              experimentKey: expKey.trim(),
              name: expName.trim(),
              optInOverrides: {},
              status: "draft",
              targetFramework: expFramework.trim(),
              variants: [
                { name: "control", weightBps: controlBps },
                { name: "candidate", weightBps: candidateBps },
              ],
            });
            setExpKey("");
            setExpName("");
            await reload();
          });
        }}
      >
        <label className="space-y-1 text-sm">
          <span className="font-medium">Experiment key</span>
          <Input
            className="min-h-11"
            onChange={(e) => setExpKey(e.target.value)}
            placeholder="prompt-v2-canary"
            required
            value={expKey}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Name</span>
          <Input
            className="min-h-11"
            onChange={(e) => setExpName(e.target.value)}
            placeholder="Prompt v2 canary"
            required
            value={expName}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Framework</span>
          <Input
            className="min-h-11 font-mono"
            onChange={(e) => setExpFramework(e.target.value)}
            required
            value={expFramework}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Control bps</span>
          <Input
            className="min-h-11 font-mono tabular-nums"
            inputMode="numeric"
            onChange={(e) => setControlWeight(e.target.value)}
            value={controlWeight}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Candidate bps</span>
          <Input
            className="min-h-11 font-mono tabular-nums"
            inputMode="numeric"
            onChange={(e) => setCandidateWeight(e.target.value)}
            value={candidateWeight}
          />
        </label>
        <div className="flex flex-col justify-end gap-1">
          <span
            className={
              weightValid
                ? "font-mono text-muted-foreground text-xs"
                : "font-mono text-destructive text-xs"
            }
          >
            Total: {totalBps} / {ROLLOUT_TOTAL_WEIGHT_BPS} bps
          </span>
          <Button
            className="min-h-11"
            disabled={busy || !weightValid}
            type="submit"
          >
            Create rollout
          </Button>
        </div>
      </form>

      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-sm">
          <span className="font-medium">Sample routing subject</span>
          <Input
            className="min-h-11 w-60 font-mono"
            onChange={(e) => setPreviewSubject(e.target.value)}
            value={previewSubject}
          />
        </label>
        {previewResult === null ? null : (
          <p className="rounded-md border border-border bg-muted px-3 py-2 font-mono text-xs">
            {previewResult.experimentKey} → {previewResult.variant.name} (bucket{" "}
            {previewResult.bucket}
            {previewResult.matchedOverride ? ", override" : ""})
          </p>
        )}
      </div>

      {rollouts.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No A/B rollout experiments configured yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Experiment</TableHead>
                <TableHead>Framework</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Arms</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rollouts.map((exp) => (
                <TableRow key={exp.id}>
                  <TableCell>
                    <div className="font-medium">{exp.name}</div>
                    <div className="font-mono text-muted-foreground text-xs">
                      {exp.experimentKey}
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {exp.targetFramework}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {exp.status}
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {exp.variants
                      .map((v) => `${v.name}: ${formatBps(v.weightBps)}`)
                      .join(" · ")}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        className="min-h-11"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            await gateway.updateRollout({
                              id: exp.id,
                              status:
                                exp.status === "active" ? "paused" : "active",
                            });
                            await reload();
                          })
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {exp.status === "active" ? "Pause" : "Activate"}
                      </Button>
                      <Button
                        className="min-h-11"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            const res = await gateway.previewAssignment(
                              exp.id,
                              previewSubject.trim()
                            );
                            setPreviewResult(res.assignment);
                          })
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        Preview
                      </Button>
                      <Button
                        className="min-h-11"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            const res = await gateway.compareRollout(exp.id);
                            setComparison(res);
                          })
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        Compare
                      </Button>
                      <Button
                        aria-label={`Delete rollout ${exp.name}`}
                        className="min-h-11 min-w-11"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            await gateway.deleteRollout(exp.id);
                            await reload();
                          })
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        <Trash2 aria-hidden="true" className="size-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {comparison === null ? null : (
        <div className="space-y-2 rounded-md border border-border p-4">
          <h3 className="font-medium text-sm">
            Variant outcomes: {comparison.experiment.name}
          </h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Variant</TableHead>
                <TableHead>Runs</TableHead>
                <TableHead>Success rate</TableHead>
                <TableHead>Delta vs baseline</TableHead>
                <TableHead>p95 latency</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {comparison.arms.map((arm) => (
                <TableRow key={arm.variant}>
                  <TableCell className="font-mono text-xs">
                    {arm.variant}
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {arm.totalRuns}
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {formatPercent(arm.successRate)}
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {formatPercent(arm.deltaSuccessRateVsBaseline)}
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {arm.p95LatencyMs === null
                      ? "Not recorded"
                      : `${arm.p95LatencyMs} ms`}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
};

const AlertsPanel = ({
  busy,
  events,
  gateway,
  reload,
  rules,
  runAction,
}: {
  readonly busy: boolean;
  readonly events: readonly AgentAlertEventOutput[];
  readonly gateway: AgentProductionGateway;
  readonly reload: () => Promise<void>;
  readonly rules: readonly AgentAlertRuleOutput[];
  readonly runAction: ActionRunner;
}) => {
  const [ruleName, setRuleName] = useState("");
  const [ruleFramework, setRuleFramework] = useState("");
  const [ruleMetric, setRuleMetric] =
    useState<AgentAlertMetricKind>("error_rate");
  const [ruleThreshold, setRuleThreshold] = useState("0.2");
  const [lastEval, setLastEval] = useState<AgentAlertEvaluateOutput | null>(
    null
  );

  return (
    <div className="space-y-6">
      <form
        className="grid gap-3 rounded-md border border-border p-4 sm:grid-cols-2 lg:grid-cols-5"
        onSubmit={(event) => {
          event.preventDefault();
          void runAction(async () => {
            await gateway.createRule({
              cooldownMinutes: 60,
              metric: ruleMetric,
              minSamples: 5,
              name: ruleName.trim(),
              notifyPhone: true,
              targetFramework:
                ruleFramework.trim().length > 0 ? ruleFramework.trim() : null,
              threshold: Number(ruleThreshold),
              windowMinutes: 60,
            });
            setRuleName("");
            await reload();
          });
        }}
      >
        <label className="space-y-1 text-sm">
          <span className="font-medium">Rule name</span>
          <Input
            className="min-h-11"
            onChange={(e) => setRuleName(e.target.value)}
            placeholder="High error rate"
            required
            value={ruleName}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Framework (optional)</span>
          <Input
            className="min-h-11 font-mono"
            onChange={(e) => setRuleFramework(e.target.value)}
            placeholder="all frameworks"
            value={ruleFramework}
          />
        </label>
        <div className="space-y-1 text-sm">
          <span className="block font-medium">Metric</span>
          <TerminalSelect
            ariaLabel="Metric"
            onChange={(value) => setRuleMetric(value as AgentAlertMetricKind)}
            options={[
              { label: "error_rate (>=)", value: "error_rate" },
              { label: "p95_latency_ms (>=)", value: "p95_latency_ms" },
              { label: "outcome_score (<=)", value: "outcome_score" },
            ]}
            triggerClassName={selectClass}
            value={ruleMetric}
          />
        </div>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Threshold</span>
          <Input
            className="min-h-11 font-mono tabular-nums"
            onChange={(e) => setRuleThreshold(e.target.value)}
            required
            value={ruleThreshold}
          />
        </label>
        <div className="flex items-end gap-2">
          <Button className="min-h-11" disabled={busy} type="submit">
            Add rule
          </Button>
          <Button
            className="min-h-11 gap-1.5"
            disabled={busy}
            onClick={() =>
              void runAction(async () => {
                const result = await gateway.evaluateNow();
                setLastEval(result);
                await reload();
              })
            }
            type="button"
            variant="outline"
          >
            <Play aria-hidden="true" className="size-4" />
            <span>Evaluate now</span>
          </Button>
        </div>
      </form>

      {lastEval === null ? null : (
        <p className="rounded-md border border-border bg-muted px-3 py-2 font-mono text-xs">
          Evaluated {lastEval.evaluatedRules} rules · fired{" "}
          {lastEval.triggeredEvents.length} · skipped{" "}
          {lastEval.skippedRules.length}
        </p>
      )}

      {rules.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No agent alert rules configured yet.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Rule</TableHead>
              <TableHead>Scope</TableHead>
              <TableHead>Condition</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rules.map((rule) => (
              <TableRow key={rule.id}>
                <TableCell className="font-medium">{rule.name}</TableCell>
                <TableCell className="font-mono text-xs">
                  {rule.targetFramework ?? "all"} ({rule.purpose})
                </TableCell>
                <TableCell className="font-mono text-xs tabular-nums">
                  {rule.metric} {rule.comparator} {rule.threshold} (
                  {rule.windowMinutes}m)
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {rule.enabled ? "enabled" : "disabled"}
                </TableCell>
                <TableCell>
                  <div className="flex gap-2">
                    <Button
                      className="min-h-11"
                      disabled={busy}
                      onClick={() =>
                        void runAction(async () => {
                          await gateway.updateRule({
                            enabled: !rule.enabled,
                            id: rule.id,
                          });
                          await reload();
                        })
                      }
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {rule.enabled ? "Disable" : "Enable"}
                    </Button>
                    <Button
                      aria-label={`Delete alert rule ${rule.name}`}
                      className="min-h-11 min-w-11"
                      disabled={busy}
                      onClick={() =>
                        void runAction(async () => {
                          await gateway.deleteRule(rule.id);
                          await reload();
                        })
                      }
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <Trash2 aria-hidden="true" className="size-4" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {events.length === 0 ? null : (
        <div className="space-y-2">
          <h3 className="font-medium text-sm">Recent alert events</h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Rule</TableHead>
                <TableHead>Summary</TableHead>
                <TableHead>Delivery</TableHead>
                <TableHead>Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((ev) => (
                <TableRow key={ev.id}>
                  <TableCell className="font-medium">{ev.ruleName}</TableCell>
                  <TableCell className="text-xs">{ev.summary}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {ev.deliveryStatus}
                  </TableCell>
                  <TableCell>
                    {ev.acknowledgedAt === null ? (
                      <Button
                        className="min-h-11 gap-1.5"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            await gateway.acknowledgeEvent(ev.id);
                            await reload();
                          })
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        <Check aria-hidden="true" className="size-4" />
                        <span>Acknowledge</span>
                      </Button>
                    ) : (
                      <span className="font-mono text-muted-foreground text-xs">
                        acknowledged
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
};

const MemoryPanel = ({
  busy,
  gateway,
  memories,
  memQuery,
  onQueryChange,
  reload,
  runAction,
}: {
  readonly busy: boolean;
  readonly gateway: AgentProductionGateway;
  readonly memories: readonly AgentMemoryEntryOutput[];
  readonly memQuery: string;
  readonly onQueryChange: (value: string) => void;
  readonly reload: () => Promise<void>;
  readonly runAction: ActionRunner;
}) => {
  const [memNamespace, setMemNamespace] = useState("research-findings");
  const [memScopeKey, setMemScopeKey] = useState("global");
  const [memEntryKey, setMemEntryKey] = useState("");
  const [memSummary, setMemSummary] = useState("");
  const [memTags, setMemTags] = useState("");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-sm">
          <span className="font-medium">Search memory</span>
          <Input
            className="min-h-11 w-64"
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Filter summary or key"
            value={memQuery}
          />
        </label>
        <Button
          className="min-h-11"
          disabled={busy}
          onClick={() => void reload()}
          type="button"
          variant="outline"
        >
          Search
        </Button>
      </div>

      <form
        className="grid gap-3 rounded-md border border-border p-4 sm:grid-cols-2 lg:grid-cols-6"
        onSubmit={(event) => {
          event.preventDefault();
          const tags = memTags
            .split(",")
            .map((item) => item.trim())
            .filter((item) => item.length > 0);
          void runAction(async () => {
            await gateway.upsertMemory({
              confidence: 1,
              entryKey: memEntryKey.trim(),
              namespace: memNamespace.trim(),
              scopeKey: memScopeKey.trim(),
              summary: memSummary.trim(),
              tags,
            });
            setMemEntryKey("");
            setMemSummary("");
            setMemTags("");
            await reload();
          });
        }}
      >
        <label className="space-y-1 text-sm">
          <span className="font-medium">Namespace</span>
          <Input
            className="min-h-11 font-mono"
            onChange={(e) => setMemNamespace(e.target.value)}
            required
            value={memNamespace}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Target ticker or desk</span>
          <Input
            className="min-h-11 font-mono"
            onChange={(e) => setMemScopeKey(e.target.value)}
            required
            value={memScopeKey}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Entry key</span>
          <Input
            className="min-h-11 font-mono"
            onChange={(e) => setMemEntryKey(e.target.value)}
            placeholder="vix-regime-note"
            required
            value={memEntryKey}
          />
        </label>
        <label className="space-y-1 text-sm lg:col-span-2">
          <span className="font-medium">Summary (redacted)</span>
          <Input
            className="min-h-11"
            onChange={(e) => setMemSummary(e.target.value)}
            placeholder="Redacted research observation"
            required
            value={memSummary}
          />
        </label>
        <div className="flex flex-col justify-end gap-1">
          <Input
            aria-label="Tags (comma-separated)"
            className="min-h-11 font-mono text-xs"
            onChange={(e) => setMemTags(e.target.value)}
            placeholder="tag1, tag2"
            value={memTags}
          />
          <Button className="min-h-11" disabled={busy} type="submit">
            Save memory
          </Button>
        </div>
      </form>

      {memories.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No active agent memory entries found.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Key</TableHead>
              <TableHead>Summary</TableHead>
              <TableHead>Tags</TableHead>
              <TableHead>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {memories.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell className="font-mono text-xs">
                  {entry.namespace}/{entry.scopeKey}/{entry.entryKey}
                </TableCell>
                <TableCell className="text-sm">{entry.summary}</TableCell>
                <TableCell className="font-mono text-xs">
                  {entry.tags.join(", ") || "No tags"}
                </TableCell>
                <TableCell>
                  <div className="flex gap-2">
                    <Button
                      className="min-h-11"
                      disabled={busy}
                      onClick={() =>
                        void runAction(async () => {
                          await gateway.archiveMemory(entry.id);
                          await reload();
                        })
                      }
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      Archive
                    </Button>
                    <Button
                      aria-label={`Delete memory ${entry.entryKey}`}
                      className="min-h-11 min-w-11"
                      disabled={busy}
                      onClick={() =>
                        void runAction(async () => {
                          await gateway.deleteMemory(entry.id);
                          await reload();
                        })
                      }
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <Trash2 aria-hidden="true" className="size-4" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
};

const SteeringPanel = ({
  busy,
  directives,
  gateway,
  reload,
  runAction,
  steerParent,
  onParentChange,
}: {
  readonly busy: boolean;
  readonly directives: readonly AgentSteeringDirectiveOutput[];
  readonly gateway: AgentProductionGateway;
  readonly reload: () => Promise<void>;
  readonly runAction: ActionRunner;
  readonly steerParent: string;
  readonly onParentChange: (value: string) => void;
}) => {
  const [steerChild, setSteerChild] = useState("");
  const [steerKind, setSteerKind] = useState<
    "focus" | "constrain" | "reprioritize" | "pause" | "cancel"
  >("focus");
  const [steerInstruction, setSteerInstruction] = useState("");

  return (
    <div className="space-y-6">
      <form
        className="grid gap-3 rounded-md border border-border p-4 sm:grid-cols-2 lg:grid-cols-5"
        onSubmit={(event) => {
          event.preventDefault();
          void runAction(async () => {
            await gateway.sendSteering({
              childRunId: steerChild.trim(),
              instruction: steerInstruction.trim(),
              kind: steerKind,
              parentRunId: steerParent.trim(),
            });
            setSteerInstruction("");
            await reload();
          });
        }}
      >
        <label className="space-y-1 text-sm">
          <span className="font-medium">Parent task key</span>
          <Input
            className="min-h-11 font-mono"
            onChange={(e) => onParentChange(e.target.value)}
            placeholder="run-parent-1"
            required
            value={steerParent}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Subagent task key</span>
          <Input
            className="min-h-11 font-mono"
            onChange={(e) => setSteerChild(e.target.value)}
            placeholder="run-parent-1-sub-a"
            required
            value={steerChild}
          />
        </label>
        <div className="space-y-1 text-sm">
          <span className="block font-medium">Kind</span>
          <TerminalSelect
            ariaLabel="Kind"
            onChange={(value) =>
              setSteerKind(
                value as
                  | "focus"
                  | "constrain"
                  | "reprioritize"
                  | "pause"
                  | "cancel"
              )
            }
            options={[
              { label: "focus", value: "focus" },
              { label: "constrain", value: "constrain" },
              { label: "reprioritize", value: "reprioritize" },
              { label: "pause", value: "pause" },
              { label: "cancel", value: "cancel" },
            ]}
            triggerClassName={selectClass}
            value={steerKind}
          />
        </div>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Instruction</span>
          <Input
            className="min-h-11"
            onChange={(e) => setSteerInstruction(e.target.value)}
            placeholder="Focus on earnings volatility"
            required
            value={steerInstruction}
          />
        </label>
        <div className="flex items-end">
          <Button className="min-h-11 w-full" disabled={busy} type="submit">
            Send directive
          </Button>
        </div>
      </form>

      {directives.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No steering directives recorded.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Seq</TableHead>
              <TableHead>Target</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead>Instruction</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {directives.map((dir) => (
              <TableRow key={dir.id}>
                <TableCell className="font-mono text-xs tabular-nums">
                  #{dir.seq}
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {dir.parentRunId} → {dir.childRunId}
                </TableCell>
                <TableCell className="font-mono text-xs">{dir.kind}</TableCell>
                <TableCell className="text-sm">{dir.instruction}</TableCell>
                <TableCell className="font-mono text-xs">
                  {dir.status}
                </TableCell>
                <TableCell>
                  {dir.status === "pending" ? (
                    <div className="flex gap-2">
                      <Button
                        className="min-h-11"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            await gateway.acknowledgeSteering(dir.id);
                            await reload();
                          })
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        Acknowledge
                      </Button>
                      <Button
                        className="min-h-11"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            await gateway.supersedeSteering(dir.id);
                            await reload();
                          })
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        Supersede
                      </Button>
                    </div>
                  ) : (
                    <span className="font-mono text-muted-foreground text-xs">
                      {dir.status}
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
};

export const AgentProductionSection = ({
  gateway: injectedGateway,
  initialTab = "rollouts",
}: AgentProductionSectionProps) => {
  const gatewayRef = useRef<AgentProductionGateway | null>(
    injectedGateway ?? null
  );
  if (gatewayRef.current === null) {
    gatewayRef.current = createBrowserAgentProductionGateway();
  }
  const gateway = gatewayRef.current;

  const [tab, setTab] = useState<AgentProductionTab>(initialTab);
  const [phase, setPhase] = useState<
    "loading" | "ready" | "error" | "forbidden"
  >("loading");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [busy, setBusy] = useState(false);

  const [rollouts, setRollouts] = useState<AgentRolloutExperimentOutput[]>([]);
  const [rules, setRules] = useState<AgentAlertRuleOutput[]>([]);
  const [events, setEvents] = useState<AgentAlertEventOutput[]>([]);
  const [memories, setMemories] = useState<AgentMemoryEntryOutput[]>([]);
  const [memQuery, setMemQuery] = useState("");
  const [directives, setDirectives] = useState<AgentSteeringDirectiveOutput[]>(
    []
  );
  const [steerParent, setSteerParent] = useState("");

  const mountedRef = useRef(true);
  const requestIdRef = useRef(0);
  const memQueryRef = useRef(memQuery);
  memQueryRef.current = memQuery;
  const steerParentRef = useRef(steerParent);
  steerParentRef.current = steerParent;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchTabData = useCallback(
    async (
      activeTab: AgentProductionTab,
      requestId: number
    ): Promise<boolean> => {
      if (activeTab === "rollouts") {
        const data = await gateway.listRollouts();
        if (!mountedRef.current || requestIdRef.current !== requestId) {
          return false;
        }
        setRollouts(data.experiments);
        return true;
      }
      if (activeTab === "alerts") {
        const [rulesRes, eventsRes] = await Promise.all([
          gateway.listRules(),
          gateway.listEvents(),
        ]);
        if (!mountedRef.current || requestIdRef.current !== requestId) {
          return false;
        }
        setRules(rulesRes.rules);
        setEvents(eventsRes.events);
        return true;
      }
      if (activeTab === "memory") {
        const query = memQueryRef.current.trim();
        const data = await gateway.listMemory(
          query.length > 0 ? { query } : undefined
        );
        if (!mountedRef.current || requestIdRef.current !== requestId) {
          return false;
        }
        setMemories(data.entries);
        return true;
      }
      const parent = steerParentRef.current.trim();
      const data = await gateway.listSteering(
        parent.length > 0 ? parent : undefined
      );
      if (!mountedRef.current || requestIdRef.current !== requestId) {
        return false;
      }
      setDirectives(data.directives);
      return true;
    },
    [gateway]
  );

  const loadTab = useCallback(
    async (activeTab: AgentProductionTab, keepMounted = false) => {
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      if (!keepMounted) setPhase("loading");
      setErrorMessage("");
      try {
        const applied = await fetchTabData(activeTab, requestId);
        if (applied) setPhase("ready");
      } catch (error) {
        if (!mountedRef.current || requestIdRef.current !== requestId) return;
        if (isAgentProductionForbidden(error)) {
          setPhase("forbidden");
          return;
        }
        setErrorMessage(describeAgentProductionFailure(error));
        if (!keepMounted) setPhase("error");
      }
    },
    [fetchTabData]
  );

  useEffect(() => {
    void loadTab(tab, false);
  }, [tab, loadTab]);

  const runAction: ActionRunner = async (work) => {
    setBusy(true);
    setErrorMessage("");
    try {
      await work();
    } catch (error) {
      if (!mountedRef.current) return;
      if (isAgentProductionForbidden(error)) {
        setPhase("forbidden");
      } else {
        setErrorMessage(describeAgentProductionFailure(error));
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby="agent-production-heading"
      className="space-y-4 rounded-lg border border-border bg-card p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <SectionHeader
            id="agent-production-heading"
            title="Agent production controls"
          />
          <p className="text-muted-foreground text-sm">
            Postgres A/B rollouts, operational alert rules, redacted long-term
            memory, and parent-to-child steering. Research only; no live order
            paths.
          </p>
        </div>
        <Link
          className="inline-flex min-h-11 items-center rounded-md border border-border px-3 font-medium text-foreground text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          href="/agents/benchmark"
          prefetch={false}
        >
          Open paired benchmark
        </Link>
      </div>

      <div
        aria-label="Agent production control panels"
        className="flex flex-wrap gap-2 border-border border-b pb-3"
        role="tablist"
      >
        {TABS.map((item) => {
          const active = tab === item.id;
          return (
            <Button
              aria-selected={active}
              className="min-h-11 gap-2"
              key={item.id}
              onClick={() => setTab(item.id)}
              role="tab"
              type="button"
              variant={active ? "default" : "outline"}
            >
              <TabIcon tab={item.id} />
              <span>{item.label}</span>
            </Button>
          );
        })}
      </div>

      {phase === "forbidden" ? (
        <OperatorAccessRequired feature="agent-runs" />
      ) : null}

      {errorMessage.length > 0 && phase !== "forbidden" ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-destructive text-sm"
          role="alert"
        >
          <span>{errorMessage}</span>
          <Button
            className="min-h-11"
            onClick={() => void loadTab(tab)}
            size="sm"
            type="button"
            variant="outline"
          >
            Retry
          </Button>
        </div>
      ) : null}

      {phase === "loading" ? (
        <div className="space-y-3" data-testid="agent-production-loading">
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      ) : null}

      {phase === "ready" && tab === "rollouts" ? (
        <RolloutsPanel
          busy={busy}
          gateway={gateway}
          reload={() => loadTab("rollouts", true)}
          rollouts={rollouts}
          runAction={runAction}
        />
      ) : null}

      {phase === "ready" && tab === "alerts" ? (
        <AlertsPanel
          busy={busy}
          events={events}
          gateway={gateway}
          reload={() => loadTab("alerts", true)}
          rules={rules}
          runAction={runAction}
        />
      ) : null}

      {phase === "ready" && tab === "memory" ? (
        <MemoryPanel
          busy={busy}
          gateway={gateway}
          memories={memories}
          memQuery={memQuery}
          onQueryChange={setMemQuery}
          reload={() => loadTab("memory", true)}
          runAction={runAction}
        />
      ) : null}

      {phase === "ready" && tab === "steering" ? (
        <SteeringPanel
          busy={busy}
          directives={directives}
          gateway={gateway}
          onParentChange={setSteerParent}
          reload={() => loadTab("steering", true)}
          runAction={runAction}
          steerParent={steerParent}
        />
      ) : null}
    </section>
  );
};
