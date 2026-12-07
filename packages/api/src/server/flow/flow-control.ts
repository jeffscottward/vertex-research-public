// What: the pure assembly of flow-control.v1 (flow.control) from stored rows.
// Composes options-side, futures-side, and deep-trade sub-modules. No I/O.
// Research only: a state describes recent flow and is never a trade signal.
// Doc: docs/vertex-rebuild/flow-pipeline.md.
import {
  FLOW_CONTROL_VERSION,
  FLOW_FILTER_PROFILE,
  type FlowControl,
} from "../../contracts/flow.ts";
import {
  agreementOf,
  describeAgreement,
  describeCrossCheck,
  describeStudy,
  FLOW_CONTROL_RULES,
  FLOW_CONTROL_STUDY_ID,
  FLOW_FUTURES_RULES,
  FLOW_STUDY_AGREEMENT_DETAIL,
} from "../../flow/flow-control-rules.ts";
import { FLOW_GROUPS } from "../../flow/flow-features.ts";
import {
  buildDeepTrades,
  buildLevels,
  deepTradeNotes,
} from "../flow-control/deep-trades.ts";
import {
  agreementSince,
  buildFuturesSide,
  futuresSessionOf,
} from "../flow-control/futures-side.ts";
import {
  buildCrossCheck,
  buildFreshnessRow,
  buildOptionsSide,
  buildSeries,
  foldTicker,
} from "../flow-control/options-side.ts";
import {
  type FlowControlRows,
  optionsSessionRange,
} from "../flow-control/shared.ts";
import { flowSessionOpen } from "./flow-snapshot.ts";

export const buildFlowControl = (rows: FlowControlRows): FlowControl => {
  const group = FLOW_GROUPS[rows.group];
  const { from, to } = optionsSessionRange(rows.sessionDate);
  const primary = foldTicker(rows, group.primaryTicker, from, to);
  const check = foldTicker(rows, group.checkTicker, from, to);
  const options = buildOptionsSide(rows, primary, check, from);
  const session = futuresSessionOf(rows, group);
  const deepTrades = buildDeepTrades(rows, group, session);
  const futures = buildFuturesSide(rows, group, session);
  const agreement = agreementOf(futures.state, options.state);
  const agreementText = describeAgreement(agreement, futures, options);
  const cross = buildCrossCheck(rows, options);
  const optionsOpen = flowSessionOpen("options", group.future, rows.now);
  const futuresOpen = flowSessionOpen("ticks", group.future, rows.now);
  return {
    agreement: {
      detail: agreementText.detail,
      direction: agreement.direction,
      label: agreementText.label,
      since: agreementSince(agreement, futures, options),
      state: agreement.state,
    },
    crossCheck: { ...cross, detail: describeCrossCheck(cross) },
    deepTrades,
    freshness: [
      buildFreshnessRow(rows, "net_drift", primary.symbol, primary.ticker),
      buildFreshnessRow(rows, "net_drift", check.symbol, check.ticker),
      buildFreshnessRow(rows, "ticks", group.future, group.future),
    ],
    futures,
    futuresRules: FLOW_FUTURES_RULES,
    generatedAt: rows.now.toISOString(),
    group: rows.group,
    levels: buildLevels(rows, group),
    netDrift: [
      buildSeries(primary, "primary", from),
      buildSeries(check, "check", from),
    ],
    notes: [
      `Net drift filter ${FLOW_FILTER_PROFILE}: out-of-the-money options only, without complex, tied, floor and cancelled trades.`,
      "Net drift values are the vendor's signed per-minute values; sums start at 09:30 New York.",
      "The newest net drift minute is left out until it has closed.",
      ...deepTradeNotes(
        rows,
        group,
        deepTrades,
        session.trades.filter((row) => row.signing === "tick").length
      ),
      "Research only; a state describes recent flow and is not a trade signal.",
    ],
    options,
    rules: FLOW_CONTROL_RULES,
    schemaVersion: FLOW_CONTROL_VERSION,
    session: {
      date: rows.sessionDate,
      event: rows.sessionEvent.event,
      futuresOpen,
      open: optionsOpen || futuresOpen,
      optionsOpen,
    },
    study: {
      agreementDetail: FLOW_STUDY_AGREEMENT_DETAIL,
      detail: describeStudy(rows.study),
      rulesVersion: rows.study.rulesVersion,
      status: rows.study.status,
      strategyId: FLOW_CONTROL_STUDY_ID,
      testedOn: rows.study.testedOn,
    },
  };
};
