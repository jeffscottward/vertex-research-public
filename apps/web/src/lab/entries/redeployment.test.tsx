// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { mountLab, unmountLab } from "../test-support.tsx";
import {
  labDailyRedeploymentGateway,
  REDEPLOYMENT_LAB_ENTRIES,
} from "./redeployment.tsx";

afterEach(async () => {
  await unmountLab();
});

describe("redeployment lab entry", () => {
  it("renders Daily redeployment workspace with fake data and supports preference updates", async () => {
    const [entry] = REDEPLOYMENT_LAB_ENTRIES;
    expect(entry?.route).toBe("/redeployment");
    if (entry === undefined) throw new Error("Missing redeployment lab entry");
    const host = await mountLab(entry.render(new URLSearchParams()));
    await Promise.resolve();
    expect(host.querySelector("h1")?.textContent).toBe("Redeployment");

    const latest = await labDailyRedeploymentGateway.latest();
    expect(latest.proposalOnly).toBe(true);

    const overlap =
      await labDailyRedeploymentGateway.holdingsOverlap("2026-12-18");
    expect(overlap.ideas.map((idea) => idea.symbol)).toEqual(
      latest.plan?.positions.map((position) => position.symbol)
    );

    const saved = await labDailyRedeploymentGateway.setPreference({
      note: "Lab note",
      planDate: "2026-12-18",
      positionKey: "lab-spy-put-debit",
      preference: "approved_proposal",
    });
    expect(saved.position.operatorPreference).toBe("approved_proposal");
    expect(saved.position.operatorNote).toBe("Lab note");

    const savedNull = await labDailyRedeploymentGateway.setPreference({
      planDate: "2026-12-18",
      positionKey: "lab-gld-put-debit",
      preference: "skipped",
    });
    expect(savedNull.position.operatorNote).toBeNull();
    expect(savedNull.position.symbol).toBe("GLD");

    await expect(
      labDailyRedeploymentGateway.setPreference({
        planDate: "2026-12-18",
        positionKey: "lab-missing",
        preference: "skipped",
      })
    ).rejects.toThrow("Demo position not found");
  });
});
