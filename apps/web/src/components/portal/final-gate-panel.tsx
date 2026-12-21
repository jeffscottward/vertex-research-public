import type { VertexFinalGate } from "@darkfactory/api";
import { StatusBadge } from "@darkfactory/ui";

import { netDriftReadText } from "./final-gate-model.ts";

// Final JEV + net drift / GEX order gate verdict (merge plan P6), shown on every order review.
// The server decides; this panel only shows the decision.

const STRUCTURE: Readonly<Record<VertexFinalGate["structure"], string>> = {
  "credit-vertical": "Credit vertical (defined width)",
  "debit-calendar": "Long calendar spread (defined debit)",
  "debit-vertical": "Debit vertical",
  "iron-butterfly": "Iron butterfly (defined symmetric wings, paper-only)",
  "long-option": "Long option",
  rejected: "Not a defined-risk structure",
  "risk-reducing": "Risk-reducing (close)",
};

// Why the gate sent no max loss, by structure. The server computes a loss only for a defined-risk
// opening order (final-order-gate.ts); the reasons list below the panel gives the detail.
const NO_MAX_LOSS_CAUSE: Readonly<
  Record<VertexFinalGate["structure"], string>
> = {
  "credit-vertical": "the gate sent no amount for this structure",
  "debit-calendar": "the gate sent no amount for this structure",
  "debit-vertical": "the gate sent no amount for this structure",
  "iron-butterfly": "the gate sent no amount for this structure",
  "long-option": "the gate sent no amount for this structure",
  rejected: "the order is not a defined-risk structure",
  "risk-reducing":
    "a stop or closing order removes risk, no loss check applies",
};

export const FinalGatePanel = ({
  gate,
}: Readonly<{ gate: VertexFinalGate | null | undefined }>) => {
  if (gate === null || gate === undefined) return null;
  return (
    <section
      aria-label="Final JEV gate"
      className="space-y-2 rounded-md border border-border p-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Final JEV gate</span>
        <StatusBadge
          status={gate.decision === "allow" ? "success" : "destructive"}
        >
          {gate.decision === "allow" ? "Allow" : "Deny"}
        </StatusBadge>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
        <dt className="text-muted-foreground">Structure</dt>
        <dd>{STRUCTURE[gate.structure]}</dd>
        <dt className="text-muted-foreground">Max loss</dt>
        <dd className="tabular-nums">
          {gate.maxLoss === null
            ? `max loss not computed: ${NO_MAX_LOSS_CAUSE[gate.structure]}`
            : `$${gate.maxLoss.toLocaleString("en-US")}${gate.maxLossPct === null ? "" : ` (${gate.maxLossPct}% of account, limit 2%)`}`}
        </dd>
        <dt className="text-muted-foreground">JEV verdict</dt>
        <dd>
          {gate.jevStance ?? "none"} · {gate.jevState}
        </dd>
        <dt className="text-muted-foreground">Net drift + GEX</dt>
        <dd>{netDriftReadText(gate.netDriftRead, gate.netDriftDirection)}</dd>
      </dl>
      {gate.reasons.length === 0 ? null : (
        <ul className="list-disc space-y-1 pl-5">
          {gate.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
    </section>
  );
};
