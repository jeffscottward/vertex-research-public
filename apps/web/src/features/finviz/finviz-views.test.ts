import { FINVIZ_LIST_IDS } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  compactText,
  FINVIZ_PATTERNS,
  FINVIZ_SECTIONS,
  parseFinvizView,
  percentText,
  priceText,
  ratioText,
  relativeVolume,
  sectionOf,
  signedPercentText,
  usdCompactText,
} from "./finviz-views.ts";

describe("Finviz views", () => {
  it("reads the view from the address and opens Upgrades for anything else", () => {
    expect(parseFinvizView({ view: "industries" })).toBe("industries");
    expect(parseFinvizView({ view: "wedge" })).toBe("wedge");
    for (const view of [undefined, "nope", ["wedge"]])
      expect(parseFinvizView({ view })).toBe("upgrades");
  });

  it("reaches every list from a button or the pattern control", () => {
    const reachable = new Set([
      ...FINVIZ_SECTIONS.map(({ value }) => value),
      ...FINVIZ_PATTERNS.map(({ id }) => id),
    ]);
    expect(reachable).toEqual(new Set([...FINVIZ_LIST_IDS, "industries"]));
    expect(FINVIZ_PATTERNS).toHaveLength(17);
    expect(sectionOf("wedge")).toBe("channel_up");
    expect(sectionOf("new_highs")).toBe("new_highs");
    expect(sectionOf("industries")).toBe("industries");
  });
});

describe("Finviz numbers", () => {
  it("writes each kind of number, and says when there is none", () => {
    expect(compactText(12_345_678)).toBe("12.3M");
    expect(usdCompactText(100_500_000_000)).toBe("$100.5B");
    expect(priceText(2.499_999_9)).toBe("$2.50");
    expect(priceText(0.1234)).toBe("$0.1234");
    expect(percentText(-5.504)).toBe("-5.50%");
    expect(signedPercentText(1.5)).toBe("+1.50%");
    expect(signedPercentText(-1.5)).toBe("-1.50%");
    expect(ratioText(12)).toBe("12.00");
    expect(ratioText(null)).toBe("None");
  });

  it("compares the volume with its average", () => {
    expect(relativeVolume(300, 100)).toBe(3);
    for (const [volume, average] of [
      [null, 100],
      [300, null],
      [300, 0],
    ] as const)
      expect(relativeVolume(volume, average)).toBeNull();
  });
});
