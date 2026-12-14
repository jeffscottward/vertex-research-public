import {
  SECTOR_ROTATION_BENCHMARK,
  STAPLES_RELATIVE_AHEAD_PCT,
  STAPLES_RELATIVE_LOOKBACK_SESSIONS,
  STAPLES_RELATIVE_SYMBOL,
  STAPLES_RELATIVE_WARNING_PCT,
  type StaplesRelative,
} from "./contracts/sector-rotation.ts";
import { alignRelativeStrength, type ClosePoint } from "./sector-rotation.ts";

// Staples vs S&P 500 (12 months), from Michael Silva's (@figuringoutmoney) "Toothpaste indicator":
// the change of the XLP ÷ SPY close ratio between the newest common session and the common session
// 252 sessions earlier. Only dates where both symbols have a usable close count. The change is
// rounded to 0.01 percentage point before it is classified, so the shown value and the state agree
// (exactly 0.00% is S&P 500 ahead, exactly +5.00% is staples ahead). Research readout only: it
// describes past prices and is never an instruction to trade.

const PAIR = `${STAPLES_RELATIVE_SYMBOL}/${SECTOR_ROTATION_BENCHMARK}`;

const signed = (value: number): string =>
  `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;

/** The readout from dated XLP and SPY closes (any order; unusable or unmatched dates are skipped). */
export const staplesRelative = (
  staples: readonly ClosePoint[],
  benchmark: readonly ClosePoint[]
): StaplesRelative => {
  const aligned = alignRelativeStrength(staples, benchmark);
  const sessions = aligned.length;
  const last = aligned.at(-1);
  const first = aligned.at(-1 - STAPLES_RELATIVE_LOOKBACK_SESSIONS);
  if (last === undefined || first === undefined)
    return {
      asOf: last?.date ?? null,
      changePct: null,
      fromDate: null,
      reason: `${sessions} common ${STAPLES_RELATIVE_SYMBOL} and ${SECTOR_ROTATION_BENCHMARK} sessions; ${STAPLES_RELATIVE_LOOKBACK_SESSIONS + 1} needed for a ${STAPLES_RELATIVE_LOOKBACK_SESSIONS}-session change.`,
      sessions,
      state: "insufficient_history",
    };
  // `+ 0` turns a rounded -0 into 0.
  const changePct = Math.round((last.rs / first.rs - 1) * 10_000) / 100 + 0;
  const span = `${PAIR} changed ${signed(changePct)} over ${STAPLES_RELATIVE_LOOKBACK_SESSIONS} sessions (${first.date} to ${last.date})`;
  const base = { asOf: last.date, changePct, fromDate: first.date, sessions };
  if (changePct > STAPLES_RELATIVE_WARNING_PCT)
    return {
      ...base,
      reason: `${span}: above +${STAPLES_RELATIVE_WARNING_PCT}%, the warning zone.`,
      state: "staples_warning",
    };
  if (changePct > STAPLES_RELATIVE_AHEAD_PCT)
    return {
      ...base,
      reason: `${span}: above ${STAPLES_RELATIVE_AHEAD_PCT}% and at or below +${STAPLES_RELATIVE_WARNING_PCT}%.`,
      state: "staples_ahead",
    };
  return {
    ...base,
    reason: `${span}: at or below ${STAPLES_RELATIVE_AHEAD_PCT}%.`,
    state: "sp500_ahead",
  };
};
