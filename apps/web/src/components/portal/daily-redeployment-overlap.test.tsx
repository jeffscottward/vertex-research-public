// @vitest-environment jsdom
import type {
  DailyRedeploymentHoldingsOverlapOutput,
  RedeploymentIdeaOverlap,
} from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { labDailyRedeploymentGateway } from "../../lab/entries/redeployment.tsx";
import type { DailyRedeploymentGateway } from "./daily-redeployment-client.ts";
import { DailyRedeploymentWorkspace } from "./daily-redeployment-workspace.tsx";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
});

type OverlapRead = DailyRedeploymentGateway["holdingsOverlap"];

// The demo plan holds SPY (rank 1), GLD (blocked) and IWM (quotes not live).
const renderWith = async (
  holdingsOverlap: OverlapRead,
  overrides: Partial<DailyRedeploymentGateway> = {}
) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(
      <DailyRedeploymentWorkspace
        gateway={{
          ...labDailyRedeploymentGateway,
          ...overrides,
          holdingsOverlap,
        }}
      />
    )
  );
  return container;
};

const demoOverlap = async () =>
  await labDailyRedeploymentGateway.holdingsOverlap("2026-12-18");

const OVERLAP_COLUMN = 1;
const rows = (container: HTMLElement) =>
  [...container.querySelectorAll("tbody tr")].map((row) =>
    [...row.querySelectorAll("td")].map((cell) => cell.textContent)
  );
const overlapCells = (container: HTMLElement) =>
  rows(container).map((cells) => cells[OVERLAP_COLUMN]);
const withoutOverlap = (container: HTMLElement) =>
  rows(container).map((cells) => cells.toSpliced(OVERLAP_COLUMN, 1));
const againButton = (container: HTMLElement) =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Check overlap again"
  );

describe("overlap with holdings column", () => {
  it("shows correlation, held name, beta and return counts, or no estimate with the reason", async () => {
    const container = await renderWith(demoOverlap);
    expect(container.querySelectorAll("th")[OVERLAP_COLUMN]?.textContent).toBe(
      "Overlap with holdings"
    );
    expect(overlapCells(container)).toEqual([
      "0.87 QQQ · 250 returns · 3 of 4 held names comparedBeta to SPY 1.00 · 250 returns",
      "1.00 GLD · 248 returns · 3 of 4 held names comparedBeta to SPY 0.12 · 248 returnsName already held",
      "Correlation and beta: no estimate (IWM: History request deferred for IBKR pacing; reload in a minute)",
    ]);
    expect(container.textContent).toContain(
      "Held stock and option names at 2026-12-18 14:59 UTC: 4. Other held rows, not compared: 1."
    );
    expect(container.textContent).toContain(
      "DEMO: Only 41 daily returns; 60 needed"
    );
  });

  it("keeps order, sizes and gates the same while it loads, when it fails and when it is ready", async () => {
    let finish: (value: DailyRedeploymentHoldingsOverlapOutput) => void = () =>
      undefined;
    const container = await renderWith(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    expect(overlapCells(container)).toEqual(
      new Array(3).fill("Checking daily returns...")
    );
    expect(againButton(container)).toBeUndefined();
    const loading = withoutOverlap(container);
    expect(loading.map((cells) => cells[0])).toEqual([
      "SPYputDebitVertical · 45d",
      "GLDputDebitVertical · 45d",
      "IWMputDebitVertical · 45d",
    ]);
    await act(async () => finish(await demoOverlap()));
    expect(overlapCells(container)[0]).toContain("0.87 QQQ");
    expect(withoutOverlap(container)).toEqual(loading);

    const failed = await renderWith(() =>
      Promise.reject(new Error("history is down"))
    );
    expect(overlapCells(failed)).toEqual(
      new Array(3).fill("Overlap: no estimate (history is down)")
    );
    expect(withoutOverlap(failed)).toEqual(loading);
    const unnamed = await renderWith(() => Promise.reject("broken"));
    expect(overlapCells(unnamed)[0]).toBe(
      "Overlap: no estimate (The overlap read failed)"
    );
  });

  it("reads the overlap again on request, without reading the plan again", async () => {
    const holdingsOverlap = vi
      .fn<OverlapRead>()
      .mockRejectedValueOnce(new Error("history is down"))
      .mockImplementation(demoOverlap);
    const latest = vi.fn(labDailyRedeploymentGateway.latest);
    const container = await renderWith(holdingsOverlap, { latest });
    await act(async () => againButton(container)?.click());
    expect(holdingsOverlap).toHaveBeenCalledTimes(2);
    expect(holdingsOverlap).toHaveBeenLastCalledWith("2026-12-18");
    expect(latest).toHaveBeenCalledTimes(1);
    expect(overlapCells(container)[0]).toContain("0.87 QQQ");
  });

  it("ignores an older answer that arrives after a newer one", async () => {
    const answers: ((value: DailyRedeploymentHoldingsOverlapOutput) => void)[] =
      [];
    const holdingsOverlap = vi
      .fn<OverlapRead>()
      .mockImplementation(
        () => new Promise((resolve) => answers.push(resolve))
      );
    const demo = await labDailyRedeploymentGateway.latest();
    if (demo.plan === null) throw new Error("Expected a demo plan");
    const { plan } = demo;
    const container = await renderWith(holdingsOverlap, {
      latest: async (planDate) => ({
        ...demo,
        plan: { ...plan, planDate: planDate ?? plan.planDate },
        recentDates: ["2026-12-18", "2026-12-17"].map((date) => ({
          approvedCount: 0,
          autoEligibleCount: 0,
          generatedAt: plan.generatedAt,
          passedGateCount: 1,
          planDate: date,
          positionCount: 3,
          regimeSummary: "risk_off" as const,
          targetAtRiskPct: 1.5,
        })),
      }),
    });
    const select = container.querySelector("select");
    if (select === null) throw new Error("Expected the date select");
    await act(async () => {
      select.value = "2026-12-17";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(holdingsOverlap).toHaveBeenLastCalledWith("2026-12-17");
    const newer = await demoOverlap();
    await act(async () => answers.at(-1)?.({ ...newer, ideas: [] }));
    await act(async () => answers[0]?.(newer));
    expect(overlapCells(container)).toEqual(
      new Array(3).fill(
        "Overlap: no estimate (the stored plan changed; load it again)"
      )
    );
  });

  it("says when the held names are unknown or only the last known ones", async () => {
    const demo = await demoOverlap();
    const reason =
      "Could not read the held names: ibkr-monitor is not configured";
    const estimate: RedeploymentIdeaOverlap = {
      alreadyHeld: null,
      beta: { beta: 1.2, observations: 250, status: "estimate" },
      correlation: { reason, status: "no_estimate" },
      symbol: "SPY",
    };
    const unknown = await renderWith(async () => ({
      ...demo,
      holdings: {
        connected: false,
        dataAsOf: null,
        missingHistory: [],
        names: null,
        notCompared: 0,
        reason,
      },
      ideas: [estimate],
    }));
    expect(overlapCells(unknown)[0]).toBe(
      `Correlation: no estimate (${reason})Beta to SPY 1.20 · 250 returns`
    );
    expect(unknown.textContent).toContain(`${reason}.`);
    expect(againButton(unknown)).toBeDefined();

    const complete = await renderWith(async () => ({
      ...demo,
      holdings: {
        connected: false,
        dataAsOf: null,
        missingHistory: [],
        names: 1,
        notCompared: 0,
        reason: null,
      },
      ideas: [
        {
          ...estimate,
          alreadyHeld: false,
          correlation: {
            comparedNames: 1,
            correlation: -0.2,
            heldSymbol: "TLT",
            observations: 90,
            status: "estimate",
          },
        },
      ],
    }));
    expect(overlapCells(complete)[0]).toBe(
      "-0.20 TLT · 90 returnsBeta to SPY 1.20 · 250 returns"
    );
    expect(complete.textContent).toContain(
      "Held stock and option names (no IBKR data time): 1. IBKR is not connected, so these are the last known names."
    );
    expect(againButton(complete)).toBeUndefined();

    const noBeta = await renderWith(async () => ({
      ...demo,
      ideas: [
        {
          ...estimate,
          beta: { reason: "SPY: pacing", status: "no_estimate" },
        },
      ],
    }));
    expect(overlapCells(noBeta)[0]).toBe(
      `Correlation: no estimate (${reason})Beta to SPY: no estimate (SPY: pacing)`
    );
  });

  it("makes no request for a plan without positions", async () => {
    const demo = await labDailyRedeploymentGateway.latest();
    if (demo.plan === null) throw new Error("Expected a demo plan");
    const { plan } = demo;
    const holdingsOverlap = vi.fn(demoOverlap);
    const container = await renderWith(holdingsOverlap, {
      latest: async () => ({ ...demo, plan: { ...plan, positions: [] } }),
    });
    expect(holdingsOverlap).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Overlap with holdings");
  });
});
