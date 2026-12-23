// What: reads the option contract (underlying, expiry, strike, right) of one portfolio position row.
// Why: the ibkr-monitor feed sends options without structured contract fields, so the contract
// comes from the description text there. One parser for the position buttons (apps/web
// position-actions-model.ts) and the server risk report (portfolio-risk/).
// Pure text parsing; nothing here places, changes or cancels an order.
import type { PortfolioMonitorPosition } from "./contracts/portfolio-monitor.ts";

export type PositionOptionContract = Readonly<{
  symbol: string;
  // YYYYMMDD
  expiry: string;
  strike: number;
  right: "C" | "P";
}>;

type ContractParts = Readonly<{
  root: string;
  expiry: string;
  strike: number;
  right: string;
}>;

// Two description forms: the Vertex portfolio feed ("SYMBOL YYYYMMDD STRIKE RIGHT", see
// describePosition in packages/api/src/server/portfolio-monitor.ts) and the OCC option symbol
// (root, YYMMDD, C or P, strike x 1000 in 8 digits, for example "SPY   261218C00500000").
const FEED = /^\s*\S+\s+(\d{8})\s+(\d+(?:\.\d+)?)\s+(C|P|CALL|PUT)\s*$/u;
const OCC = /^\s*([A-Z0-9.]{1,6})\s*(\d{2})(\d{4})([CP])(\d{8})\s*$/u;

const contractParts = (description: string): ContractParts | null => {
  const text = description.toUpperCase();
  const feed = FEED.exec(text);
  if (feed !== null)
    return {
      root: "",
      expiry: String(feed[1]),
      strike: Number(feed[2]),
      right: String(feed[3]),
    };
  const occ = OCC.exec(text);
  if (occ === null) return null;
  return {
    root: String(occ[1]),
    expiry: `20${occ[2]}${occ[3]}`,
    strike: Number(occ[5]) / 1000,
    right: String(occ[4]),
  };
};

// Structured IBKR fields first (expiry YYYYMMDD, strike > 0, right C/P/CALL/PUT), else the text.
const structuredParts = (
  option: PortfolioMonitorPosition["option"]
): ContractParts | null => {
  if (option === undefined) return null;
  const right = option.right.trim().toUpperCase();
  const expiry = option.expiry.trim().slice(0, 8);
  return /^\d{8}$/u.test(expiry) &&
    option.strike > 0 &&
    /^(C|P|CALL|PUT)$/u.test(right)
    ? { root: "", expiry, strike: option.strike, right }
    : null;
};

/** The option contract of an OPT row, or null for other rows and unrecognized text. */
export const parsePositionOptionContract = (
  position: Pick<
    PortfolioMonitorPosition,
    "secType" | "description" | "symbol" | "option"
  >
): PositionOptionContract | null => {
  if (position.secType.trim().toUpperCase() !== "OPT") return null;
  const parts =
    structuredParts(position.option) ?? contractParts(position.description);
  if (parts === null) return null;
  return {
    symbol: position.symbol.trim().toUpperCase() || parts.root,
    expiry: parts.expiry,
    strike: parts.strike,
    right: parts.right.startsWith("P") ? "P" : "C",
  };
};
