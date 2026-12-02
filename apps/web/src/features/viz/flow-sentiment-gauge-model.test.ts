import { describe, expect, it } from "vitest";

import {
  GAUGE_ARCS,
  GAUGE_CX,
  GAUGE_CY,
  toFlowSentimentGaugeModel,
} from "./flow-sentiment-gauge-model.ts";

describe("flow-sentiment-gauge-model", () => {
  it("returns null when directional premium is zero or non-finite", () => {
    expect(toFlowSentimentGaugeModel(0, 0)).toBeNull();
    expect(toFlowSentimentGaugeModel(-100, Number.NaN)).toBeNull();
  });

  it("computes bullish, bearish, and balanced needle angles and labels", () => {
    const bull = toFlowSentimentGaugeModel(6_200_000, 3_800_000);
    expect(bull).toMatchObject({
      bearishLabel: "$3.8M",
      bearishPct: 38,
      bullishLabel: "$6.2M",
      bullishPct: 62,
      headline: "62% bullish premium",
      tone: "bullish",
    });
    expect(bull?.needleX).toBeGreaterThan(GAUGE_CX);
    expect(bull?.needleY).toBeLessThan(GAUGE_CY);

    const bear = toFlowSentimentGaugeModel(2_500_000, 7_500_000);
    expect(bear).toMatchObject({
      bearishPct: 75,
      bullishPct: 25,
      headline: "75% bearish premium",
      tone: "bearish",
    });
    expect(bear?.needleX).toBeLessThan(GAUGE_CX);

    const balanced = toFlowSentimentGaugeModel(5_000_000, 5_000_000);
    expect(balanced).toMatchObject({
      bullishPct: 50,
      headline: "50% bullish · balanced",
      needleX: GAUGE_CX,
      tone: "neutral",
    });

    expect(GAUGE_ARCS.bearish).toContain("A76,76");
    expect(GAUGE_ARCS.neutral).toContain("A76,76");
    expect(GAUGE_ARCS.bullish).toContain("A76,76");
  });
});
