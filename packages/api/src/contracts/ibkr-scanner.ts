import { z } from "zod";

// IBKR market scanner (ibkrMonitor.scanner): the names IBKR ranks highest for one factor, read from
// ibkr-monitor GET /api/scanner (IB client 195, US major listings). The presets are the allow-list
// of that endpoint; a free scan code cannot be sent. Discovery only: a rank is not a signal, and
// nothing here can place, change or cancel an order.

export const IBKR_SCANNER_PRESETS = [
  "top-momentum",
  "volume-breakout",
  "52w-high-leaders",
  "oversold-pullback",
  "options-volume-leaders",
  "high-iv-options",
  "iv-hv-premium",
  "dividend-value",
] as const;
export type IbkrScannerPreset = (typeof IBKR_SCANNER_PRESETS)[number];

export type IbkrScannerPresetInfo = Readonly<{
  /** What the scan ranks, as one sentence. */
  description: string;
  /** Factor the preset stands for. */
  factor: string;
  label: string;
  minPrice: number;
  /** Lowest share volume of the day. */
  minVolume: number;
  /** IBKR scan code of the preset. */
  scanCode: string;
}>;

/** Scan code and filters of each preset; ibkr-monitor maps the same ids to the same codes. */
export const IBKR_SCANNER_PRESET_INFO: Readonly<
  Record<IbkrScannerPreset, IbkrScannerPresetInfo>
> = {
  "52w-high-leaders": {
    description: "Price closest to or above its 52-week high.",
    factor: "Trend",
    label: "52-week highs",
    minPrice: 15,
    minVolume: 500_000,
    scanCode: "HIGH_VS_52W_HL",
  },
  "dividend-value": {
    description: "Highest dividend yield.",
    factor: "Income",
    label: "Dividend yield",
    minPrice: 15,
    minVolume: 300_000,
    scanCode: "HIGH_DIVIDEND_YIELD_IB",
  },
  "high-iv-options": {
    description: "Highest option implied volatility.",
    factor: "Volatility",
    label: "High implied volatility",
    minPrice: 10,
    minVolume: 500_000,
    scanCode: "HIGH_OPT_IMP_VOLAT",
  },
  "iv-hv-premium": {
    description:
      "Highest implied volatility relative to historical volatility.",
    factor: "Volatility premium",
    label: "Implied over historical",
    minPrice: 10,
    minVolume: 500_000,
    scanCode: "HIGH_OPT_IMP_VOLAT_OVER_HIST",
  },
  "options-volume-leaders": {
    description: "Most option contracts traded today.",
    factor: "Option activity",
    label: "Option volume",
    minPrice: 10,
    minVolume: 500_000,
    scanCode: "OPT_VOLUME_MOST_ACTIVE",
  },
  "oversold-pullback": {
    description: "Largest percent loss today.",
    factor: "Reversal",
    label: "Largest losses",
    minPrice: 15,
    minVolume: 500_000,
    scanCode: "TOP_PERC_LOSE",
  },
  "top-momentum": {
    description: "Largest percent gain today.",
    factor: "Momentum",
    label: "Largest gains",
    minPrice: 10,
    minVolume: 500_000,
    scanCode: "TOP_PERC_GAIN",
  },
  "volume-breakout": {
    description: "Volume today highest relative to its average.",
    factor: "Volume",
    label: "Unusual volume",
    minPrice: 10,
    minVolume: 1_000_000,
    scanCode: "HOT_BY_VOLUME",
  },
};

/** Rows of one scan (the most IBKR and ibkr-monitor give). */
export const IBKR_SCANNER_MAX_ROWS = 50;
/** US ticker as ibkr-monitor sends it: a class suffix has a point (BRK.B). */
export const IBKR_SCANNER_SYMBOL_PATTERN = /^[A-Z][A-Z0-9.-]{0,11}$/u;

export const IbkrScannerInputSchema = z
  .object({ preset: z.enum(IBKR_SCANNER_PRESETS) })
  .strict();

const isoTime = z.iso.datetime();
const optionalText = (max: number) => z.string().min(1).max(max).nullable();

export const IbkrScannerItemSchema = z
  .object({
    exchange: optionalText(40),
    industry: optionalText(80),
    rank: z.number().int().min(1).max(IBKR_SCANNER_MAX_ROWS),
    /** Sector as IBKR names it; IBKR usually sends none with a scan row. */
    sector: optionalText(60),
    symbol: z.string().regex(IBKR_SCANNER_SYMBOL_PATTERN),
  })
  .strict();
export type IbkrScannerItem = z.infer<typeof IbkrScannerItemSchema>;

export const IbkrScannerOutputSchema = z
  .object({
    /** When IBKR answered the scan (at most 30 seconds before `receivedAt`: ibkr-monitor caches). */
    asOf: isoTime,
    /** Why there is no current scan (bridge down, account mode mismatch, IBKR error); null when it ran. */
    error: z.string().min(1).max(400).nullable(),
    filters: z
      .object({
        minPrice: z.number().positive(),
        minVolume: z.number().int().nonnegative(),
        rows: z.number().int().min(1).max(IBKR_SCANNER_MAX_ROWS),
      })
      .strict(),
    items: z.array(IbkrScannerItemSchema).max(IBKR_SCANNER_MAX_ROWS),
    preset: z.enum(IBKR_SCANNER_PRESETS),
    receivedAt: isoTime,
    scanCode: z.string(),
  })
  .strict();
export type IbkrScannerOutput = z.infer<typeof IbkrScannerOutputSchema>;
