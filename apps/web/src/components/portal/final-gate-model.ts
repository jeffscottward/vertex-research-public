import {
  FLOW_INDEX_OPTION_TICKERS,
  type VertexFinalGate,
} from "@darkfactory/api";

// Pure wording for the final JEV + net drift / GEX order gate (no React, no I/O).
// Shared by FinalGatePanel and the Go-Live draft queue pre-check view.

type NetDriftRead = NonNullable<VertexFinalGate["netDriftRead"]>;
type NetDriftDirection = NonNullable<VertexFinalGate["netDriftDirection"]>;

const INDEX_TICKERS_LIST = FLOW_INDEX_OPTION_TICKERS.join(", ");

const NET_DRIFT_READ_WORDS: Readonly<Record<NetDriftRead, string>> =
  Object.freeze({
    "break-risk": "Break risk (price at wall, flow pushes through)",
    "hold-A": "Hold A (price at wall, flow supports hold)",
    "no-data": "No data (feed missing, stale, or off-hours)",
    "no-read": "No wall read (flow checked for opposing direction)",
    "not-applicable": `Not applicable (no dealer GEX/net-drift feed for non-index symbol; collected for ${INDEX_TICKERS_LIST})`,
    skipped: "Skipped (risk-reducing order)",
  });

const NET_DRIFT_DIRECTION_WORDS: Readonly<Record<NetDriftDirection, string>> =
  Object.freeze({
    bearish: "bearish",
    bullish: "bullish",
    neutral: "neutral",
  });

/** Plain-English label for the net drift + GEX gate read; never prints an ambiguous "unknown". */
export const netDriftReadText = (
  read: VertexFinalGate["netDriftRead"],
  direction?: VertexFinalGate["netDriftDirection"]
): string => {
  if (read === undefined) return "Not reported by this server version";
  const label = Object.hasOwn(NET_DRIFT_READ_WORDS, read)
    ? NET_DRIFT_READ_WORDS[read]
    : `Unrecognized gate read (${String(read)}) · reload after deploying the matching web build`;
  if (
    direction === undefined ||
    direction === null ||
    !Object.hasOwn(NET_DRIFT_DIRECTION_WORDS, direction)
  )
    return label;
  return `${label} · ${NET_DRIFT_DIRECTION_WORDS[direction]} drift`;
};
