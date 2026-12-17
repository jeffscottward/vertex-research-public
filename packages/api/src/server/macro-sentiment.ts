import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import type { MacroSentimentOutput } from "../contracts/macro-sentiment.ts";
import { addDays } from "../cross-asset-readouts.ts";
import {
  computeMacroSentimentReadouts,
  MACRO_SENTIMENT_BUFFETT_FROM,
  MACRO_SENTIMENT_BUFFETT_IDS,
  MACRO_SENTIMENT_RECENT_IDS,
  MACRO_SENTIMENT_RECENT_LOOKBACK_DAYS,
  unavailableMacroSentimentReadouts,
} from "../macro-sentiment-readouts.ts";
import type { ApiContext } from "./context.ts";
import { newYorkDate } from "./gex-context.ts";
import { readOpenbbMacro } from "./openbb.ts";
import { requireOperator } from "./operator-access.ts";

// macroSentiment.get: Buffett Indicator (#15), consumer stress & yield-curve timing (#16), and
// NAAIM Exposure Index (#21) from stored OpenBB macro_points via two split-horizon reads.
// Operator-only, read-only, research context only.

export type MacroSentimentOptions = Readonly<{ now?: () => Date }>;

let macroSentimentOptions: MacroSentimentOptions = {};

/** Test seam: injects the request clock. */
export const setMacroSentimentOptionsForTesting = (
  options: MacroSentimentOptions | null
): void => {
  macroSentimentOptions = options ?? {};
};

const api = implement(appContract).$context<ApiContext>();

const get = api.macroSentiment.get
  .use(requireOperator)
  .handler(async ({ context }): Promise<MacroSentimentOutput> => {
    const now = (macroSentimentOptions.now ?? (() => new Date()))();
    const asOf = newYorkDate(now);
    const openbb = context.repositories.openbb;
    if (openbb === undefined) {
      return unavailableMacroSentimentReadouts(
        asOf,
        "Missing: OpenBB macro series storage is not configured."
      );
    }
    try {
      const recentFrom = addDays(asOf, -MACRO_SENTIMENT_RECENT_LOOKBACK_DAYS);
      const [buffettMacro, recentMacro] = await Promise.all([
        readOpenbbMacro(
          openbb,
          MACRO_SENTIMENT_BUFFETT_IDS,
          MACRO_SENTIMENT_BUFFETT_FROM,
          now
        ),
        readOpenbbMacro(openbb, MACRO_SENTIMENT_RECENT_IDS, recentFrom, now),
      ]);
      return computeMacroSentimentReadouts(
        [...buffettMacro.series, ...recentMacro.series],
        asOf
      );
    } catch {
      return unavailableMacroSentimentReadouts(
        asOf,
        "Missing: OpenBB macro series read failed."
      );
    }
  });

export const macroSentimentRouter = { get };
