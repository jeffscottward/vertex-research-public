// @vitest-environment jsdom
import type { ExposureSection, GexContext } from "@darkfactory/api";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { GexStrikeProfilePanel } from "./gex-strike-profile-panel.tsx";

const roots: Root[] = [];

beforeAll(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  for (const root of roots.splice(0)) {
    act(() => root.unmount());
  }
  document.body.innerHTML = "";
});

const render = async (ui: ReactElement): Promise<HTMLElement> => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(ui);
  });
  return container;
};

const makeContext = (
  over: Partial<GexContext> = {},
  levelsOver: Partial<GexContext["levels"]> = {}
): GexContext => ({
  dealerSignAssumption: "dealers long calls, short puts",
  expiry: {
    monthlyOpexDays: 10,
    nextExpiry: "2026-12-11",
    nextExpiryDte: 4,
    nextMonthlyOpex: "2026-12-18",
  },
  factors: [],
  flow: {
    bearishPremium: 0,
    bias: "balanced",
    bullishPremium: 0,
    newestTradeAt: null,
    weekShare: null,
    zeroDteShare: null,
  },
  greeks: { netCharm: null, netDex: null, netLambda: null, netVanna: null },
  iv: { backIv: null, frontIv: null, regime: "no_term_data" },
  levels: {
    callWall: 110,
    callWallMoves: 1,
    dailyMove: 10,
    flip: 95,
    flipMoves: -0.5,
    kingNode: 100,
    putWall: 90,
    putWallMoves: -1,
    ...levelsOver,
  },
  profile: [],
  regime: "positive",
  session: "midday",
  ...over,
});

const makeSection = (over: Partial<ExposureSection> = {}): ExposureSection => ({
  gexExpiry: "2026-12-11",
  maxPain: 100,
  message: null,
  status: "ok",
  strikes: [
    {
      callGex: 200_000,
      callOpenInterest: 500,
      gex: -1_800_000,
      putGex: -2_000_000,
      putOpenInterest: 4000,
      shareOfGrossGammaPct: 35.5,
      strike: 90,
    },
    {
      callGex: 1_500_000,
      callOpenInterest: 2500,
      gex: 500_000,
      putGex: -1_000_000,
      putOpenInterest: 1800,
      shareOfGrossGammaPct: 40.3,
      strike: 100,
    },
    {
      callGex: null,
      callOpenInterest: 100,
      gex: null,
      putGex: null,
      putOpenInterest: 100,
      shareOfGrossGammaPct: null,
      strike: 105,
    },
    {
      callGex: 1_500_000,
      callOpenInterest: 3000,
      gex: 1_500_000,
      putGex: 0,
      putOpenInterest: 0,
      shareOfGrossGammaPct: 24.2,
      strike: 110,
    },
  ],
  totalCallGex: 3_200_000,
  totalGex: 200_000,
  totalPutGex: -3_000_000,
  ...over,
});

describe("GexStrikeProfilePanel", () => {
  it("renders banner, totals, mode toggles, and clickable strike inspector", async () => {
    const container = await render(
      <GexStrikeProfilePanel
        context={makeContext()}
        section={makeSection()}
        spot={100}
      />
    );
    expect(
      container.querySelector("[data-gex-regime-banner]")?.textContent
    ).toContain("Positive GEX");
    expect(container.querySelector("[data-total-call-gex]")?.textContent).toBe(
      "+$3.2M"
    );
    expect(container.querySelector("[data-total-put-gex]")?.textContent).toBe(
      "−$3.0M"
    );

    // Switch through all 4 modes: Net GEX, Call GEX, Put GEX, Call vs Put.
    const buttons = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ];
    for (const label of ["Net GEX", "Call GEX", "Put GEX", "Call vs Put"]) {
      const btn = buttons.find((b) => b.textContent === label);
      expect(btn).toBeDefined();
      await act(async () => {
        btn?.click();
      });
      expect(btn?.getAttribute("aria-pressed")).toBe("true");
    }

    // Click strike 100 to open inspector, then click unpriced strike 105, then toggle off.
    const row100 = container.querySelector<HTMLButtonElement>(
      '[data-gex-profile-row="100"]'
    );
    await act(async () => {
      row100?.click();
    });
    const inspector = container.querySelector("[data-gex-strike-inspector]");
    expect(inspector?.textContent).toContain("$100 (at spot)");
    expect(inspector?.textContent).toContain("+$1.5M / −$1.0M");

    const row105 = container.querySelector<HTMLButtonElement>(
      '[data-gex-profile-row="105"]'
    );
    await act(async () => {
      row105?.click();
    });
    expect(
      container.querySelector("[data-gex-strike-inspector]")?.textContent
    ).toContain("not computed / not computed");

    // Clicking the selected row again closes the inspector.
    await act(async () => {
      row105?.click();
    });
    expect(container.querySelector("[data-gex-strike-inspector]")).toBeNull();
  });

  it("renders empty-IV state and omits optional banner notes when spot/flip/move are null", async () => {
    const container = await render(
      <GexStrikeProfilePanel
        context={makeContext(
          { regime: "no_data" },
          { dailyMove: null, flip: null }
        )}
        section={makeSection({
          strikes: [
            {
              callGex: null,
              callOpenInterest: 100,
              gex: null,
              putGex: null,
              putOpenInterest: 100,
              shareOfGrossGammaPct: null,
              strike: 100,
            },
          ],
          totalCallGex: null,
          totalGex: null,
          totalPutGex: null,
        })}
        spot={null}
      />
    );
    expect(container.textContent).toContain(
      "No priced strikes with option-chain IV are available"
    );
    expect(container.querySelector("[data-gex-strike-bars]")).toBeNull();
    expect(
      container.querySelector("[data-gex-regime-banner]")?.textContent
    ).toBe("No GEX estimate (missing spot or option-chain IV)");
  });

  it("handles banner with flip only and inspector with null spot", async () => {
    const container = await render(
      <GexStrikeProfilePanel
        context={makeContext(
          { regime: "negative" },
          { dailyMove: null, flip: 105 }
        )}
        section={makeSection()}
        spot={null}
      />
    );
    const row90 = container.querySelector<HTMLButtonElement>(
      '[data-gex-profile-row="90"]'
    );
    await act(async () => {
      row90?.click();
    });
    expect(
      container.querySelector("[data-gex-strike-inspector]")?.textContent
    ).toContain("$90");
    expect(
      container.querySelector("[data-gex-strike-inspector]")?.textContent
    ).not.toContain("(");

    // Re-rendering without strike 90 hides the inspector cleanly.
    const root = roots.at(-1);
    await act(async () => {
      root?.render(
        <GexStrikeProfilePanel
          context={makeContext(
            { regime: "negative" },
            { dailyMove: null, flip: 105 }
          )}
          section={makeSection({
            strikes: makeSection().strikes.filter((row) => row.strike !== 90),
          })}
          spot={null}
        />
      );
    });
    expect(container.querySelector("[data-gex-strike-inspector]")).toBeNull();
  });

  it("renders flip note without expected move and expected move without flip", async () => {
    const flipOnly = await render(
      <GexStrikeProfilePanel
        context={makeContext(
          { regime: "negative" },
          { dailyMove: null, flip: 105 }
        )}
        section={makeSection()}
        spot={100}
      />
    );
    expect(
      flipOnly.querySelector("[data-gex-regime-banner]")?.textContent
    ).toContain("Spot is below Gamma flip");

    const emOnly = await render(
      <GexStrikeProfilePanel
        context={makeContext(
          { regime: "positive" },
          { dailyMove: 5, flip: null }
        )}
        section={makeSection()}
        spot={100}
      />
    );
    expect(
      emOnly.querySelector("[data-gex-regime-banner]")?.textContent
    ).toContain("±1σ daily expected move");
  });
});
