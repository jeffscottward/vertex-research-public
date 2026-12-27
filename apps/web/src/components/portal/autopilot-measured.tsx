import type { AutopilotCandidateDetailOutput } from "@darkfactory/api";
import type { ReactNode } from "react";

import { percent } from "./autopilot-model.ts";
import { alphaText, spanText } from "./portfolio-combos-edge.tsx";

// What a candidate adds to holding its underlying and the S&P 500. The server calculates everything
// (packages/api/src/autopilot-measured.ts); this file only shows it. Read-only: no gate uses it.

type Measured = AutopilotCandidateDetailOutput["measured"];

const Row = ({
  children,
  label,
  reason,
}: Readonly<{
  children: ReactNode;
  label: string;
  reason: string | null;
}>) => (
  <div className="grid gap-1 border-b py-2 sm:grid-cols-[16rem_1fr] sm:gap-4">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="grid gap-0.5">
      {reason === null ? (
        children
      ) : (
        <>
          <span className="font-medium">No estimate</span>
          <span className="text-muted-foreground text-xs">{reason}</span>
        </>
      )}
    </dd>
  </div>
);

const Value = ({
  detail,
  text,
}: Readonly<{ detail: string; text: string }>) => (
  <>
    <span className="font-medium tabular-nums">{text}</span>
    <span className="text-muted-foreground text-xs tabular-nums">{detail}</span>
  </>
);

const drawdownText = (reduction: number): string => {
  const size = percent(Math.abs(reduction));
  if (size === percent(0)) return "No change";
  return `${size} ${reduction < 0 ? "deeper" : "smaller"}`;
};

export const CandidateMeasured = ({
  measured: { alphas, drawdown },
}: Readonly<{ measured: Measured }>) => (
  <section aria-label="Alpha and marginal value" className="grid gap-2 text-sm">
    <h3 className="font-semibold text-base">Alpha and marginal value</h3>
    <p className="text-muted-foreground">
      Read-only, from the stored out-of-sample returns. The gate does not use
      these numbers.
    </p>
    <dl>
      {alphas.map(({ estimate, reason, symbol }) => (
        <Row
          key={symbol}
          label={`Alpha per year over ${symbol}`}
          reason={reason}
        >
          {estimate === null ? null : (
            <Value
              detail={`${spanText(estimate)}, beta ${estimate.beta.toFixed(2)}`}
              text={alphaText(estimate)}
            />
          )}
        </Row>
      ))}
      <Row
        label={`Max drawdown when paired with ${drawdown.symbol}`}
        reason={drawdown.reason}
      >
        {drawdown.estimate === null ? null : (
          <Value
            detail={`${percent(drawdown.estimate.maxDrawdownWithCandidate)} with half the money in the candidate, ${percent(drawdown.estimate.maxDrawdownWithCash)} with that half in cash; ${spanText(drawdown.estimate)}`}
            text={drawdownText(drawdown.estimate.reduction)}
          />
        )}
      </Row>
    </dl>
    <p className="text-muted-foreground text-xs">
      Alpha is the return that holding the symbol does not explain, after the
      campaign cost. It leaves out dividends, interest, option time decay and
      roll cost. Drawdowns use the stored points, so daily falls can be deeper.
    </p>
  </section>
);
