import {
  SECTOR_ROTATION_BENCHMARK,
  type SectorRotationMapOutput,
  STAPLES_RELATIVE_AHEAD_PCT,
  STAPLES_RELATIVE_LOOKBACK_SESSIONS,
  STAPLES_RELATIVE_SYMBOL,
  STAPLES_RELATIVE_WARNING_PCT,
  type StaplesRelative,
  type StaplesRelativeState,
} from "@darkfactory/api";
import { Panel } from "@darkfactory/ui";

// Staples vs S&P 500 (12 months): the server's XLP ÷ SPY readout on the daily sector map.
// Research readout only: it describes past prices; no order path, no alert, no instruction to trade.

export const STAPLES_RELATIVE_SOURCE_LINE =
  "Source idea: Michael Silva (@figuringoutmoney) 'Toothpaste indicator'. Research readout only; not a trade signal.";

const STATE_LABELS: Readonly<Record<StaplesRelativeState, string>> = {
  insufficient_history: "Too little shared price history for a 12-month change",
  read_failed: `${STAPLES_RELATIVE_SYMBOL} or ${SECTOR_ROTATION_BENCHMARK} closes could not be read`,
  sp500_ahead: `S&P 500 ahead or level: staples at or below ${STAPLES_RELATIVE_AHEAD_PCT}% against it`,
  staples_ahead: `Staples ahead by ${STAPLES_RELATIVE_WARNING_PCT}% or less: defensive rotation`,
  staples_warning: `Staples ahead by more than ${STAPLES_RELATIVE_WARNING_PCT}%: defensive warning zone`,
};

// The label is always shown; the color only adds a hint (theme tokens, light and dark).
const STATE_TONES: Readonly<Record<StaplesRelativeState, string>> = {
  insufficient_history: "text-muted-foreground",
  read_failed: "text-muted-foreground",
  sp500_ahead: "text-foreground",
  staples_ahead: "text-foreground",
  staples_warning: "text-destructive",
};

export type StaplesRelativeView = Readonly<{
  /** The headline: the signed change, or the sessions found against the sessions needed. */
  value: string;
  label: string;
  tone: string;
  /** The compared dates and the as-of date. */
  period: string;
  reason: string;
}>;

const NEEDED = STAPLES_RELATIVE_LOOKBACK_SESSIONS + 1;

/** Display texts of one readout. */
export const staplesRelativeView = (
  readout: StaplesRelative
): StaplesRelativeView => {
  const label = STATE_LABELS[readout.state];
  const tone = STATE_TONES[readout.state];
  if (readout.state === "read_failed")
    return {
      label,
      period:
        "The server reads the closes again on a page load after 60 seconds.",
      reason: readout.reason,
      tone,
      value: "No change computed",
    };
  if (readout.state === "insufficient_history")
    return {
      label,
      period:
        readout.asOf === null
          ? `No date with both ${STAPLES_RELATIVE_SYMBOL} and ${SECTOR_ROTATION_BENCHMARK} closes yet.`
          : `As of ${readout.asOf}.`,
      reason: readout.reason,
      tone,
      value: `${readout.sessions} of ${NEEDED} sessions`,
    };
  const sign = readout.changePct > 0 ? "+" : "";
  return {
    label,
    period: `${readout.fromDate} to ${readout.asOf} (${STAPLES_RELATIVE_LOOKBACK_SESSIONS} sessions). As of ${readout.asOf}.`,
    reason: readout.reason,
    tone,
    value: `${sign}${readout.changePct.toFixed(2)}%`,
  };
};

/**
 * The card, on the daily sector map only (the default universe holds XLP). A custom list, a weekly
 * map or a map without the readout draws nothing.
 */
export const StaplesRelativeCard = ({
  map,
}: {
  readonly map: SectorRotationMapOutput | null;
}) => {
  const readout = map?.staplesVsSp500;
  if (
    map === null ||
    readout === undefined ||
    map.universe !== "sectors" ||
    map.timeframe !== "daily"
  )
    return null;
  const view = staplesRelativeView(readout);
  return (
    <Panel
      contentClassName="space-y-2 text-sm"
      description={`${STAPLES_RELATIVE_SYMBOL} ÷ ${SECTOR_ROTATION_BENCHMARK} change over ${STAPLES_RELATIVE_LOOKBACK_SESSIONS} sessions`}
      headingId="sector-rotation-staples"
      title="Staples vs S&P 500 (12 months)"
    >
      <p
        className={`font-semibold text-2xl tabular-nums ${view.tone}`}
        data-staples-state={readout.state}
      >
        {view.value}
      </p>
      <p className={`font-medium ${view.tone}`}>{view.label}</p>
      <p className="text-muted-foreground">{view.period}</p>
      <p className="text-muted-foreground">{view.reason}</p>
      <p className="text-muted-foreground">
        Thresholds: above {STAPLES_RELATIVE_AHEAD_PCT}% = staples ahead of the
        S&amp;P 500; above +{STAPLES_RELATIVE_WARNING_PCT}% = warning zone.
      </p>
      <p className="text-muted-foreground text-xs">
        {STAPLES_RELATIVE_SOURCE_LINE}
      </p>
    </Panel>
  );
};
