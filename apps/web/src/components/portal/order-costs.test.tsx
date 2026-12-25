// @vitest-environment jsdom
import type { ApiClient, OrderCostReport } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({ client: null as ApiClient | null }));

vi.mock("@darkfactory/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@darkfactory/api")>()),
  createApiClient: vi.fn(() => runtime.client as ApiClient),
}));

import { labOrderCostReport } from "../../lab/fixtures/order-costs.ts";
import { OrderCosts } from "./order-costs.tsx";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  runtime.client = null;
});

const render = async (load?: () => Promise<OrderCostReport>) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(
      load === undefined ? <OrderCosts /> : <OrderCosts load={load} />
    )
  );
  return container;
};
const show = (report: OrderCostReport) => render(async () => report);
const textOf = (host: Element | null) =>
  (host?.textContent ?? "").replaceAll(/\s+/gu, " ");

const withCoverage = (
  coverage: Partial<OrderCostReport["coverage"]>,
  fields: Partial<OrderCostReport> = {}
): OrderCostReport => ({
  ...labOrderCostReport,
  ...fields,
  coverage: { ...labOrderCostReport.coverage, ...coverage },
});

describe("OrderCosts", () => {
  it("asks the API for 90 days by default", async () => {
    const report = vi.fn(async () => labOrderCostReport);
    runtime.client = { orderCosts: { report } } as unknown as ApiClient;
    const host = await render();
    expect(report).toHaveBeenCalledExactlyOnceWith({ days: 90 });
    expect(host.querySelectorAll("tbody tr")).toHaveLength(3);
  });

  it("states the sample and every reason for a missing cost", async () => {
    const coverage = textOf(
      (await show(labOrderCostReport)).querySelector(
        '[data-order-costs="coverage"]'
      )
    );
    expect(coverage).toContain("18 of 26 filled orders measured");
    expect(coverage).toContain("(31 of 41 fills)");
    expect(coverage).toContain("9 fills without a usable quote");
    expect(coverage).toContain(
      "Orders not measured: 4 no quote saved, 1 no bid or no ask, 2 quote older than 2 minutes, 1 combo filled unevenly"
    );
    expect(coverage).toContain("3 sent orders with no fill stored");
    expect(coverage).toContain("Last fill stored");
  });

  it("shows costs, sample size and markouts per symbol and structure", async () => {
    const host = await show(labOrderCostReport);
    const row = (name: string) =>
      [
        ...(host.querySelector(`[data-order-costs-group="${name}"]`)
          ?.children ?? []),
      ].map((cell) => textOf(cell));
    expect(row("MOCKA single call")).toEqual([
      "MOCKAsingle call",
      "$186.00",
      "1114 fills2 filled late",
      "0.4024 s old",
      "0.3178% of quoted",
      "-0.045",
      "-0.088 orders",
      "+0.425 orders",
    ]);
    expect(row("MOCKB vertical")).toEqual([
      "MOCKBvertical",
      "$48.00",
      "412 fillsSmall sample",
      "0.3041 s old",
      "0.1240% of quoted",
      "-0.09",
      "+0.192 orders",
      "No mark",
    ]);
    expect(row("MOCKA single put")[1]).toBe("-$15.00");
    expect(row("MOCKA single put")[7]).toBe("-0.201 order");
  });

  it("leaves out what is not known", async () => {
    const [group] = labOrderCostReport.groups;
    if (group === undefined) throw new Error("the fixture has groups");
    const host = await show(
      withCoverage(
        {
          excludedOrders: {
            crossed: 0,
            missing: 0,
            oneSided: 0,
            stale: 0,
            unevenLegs: 0,
          },
        },
        {
          groups: [{ ...group, quotedSpreadPaidPct: null }],
          lastFillStoredAt: null,
        }
      )
    );
    const text = textOf(host);
    expect(text).not.toContain("Orders not measured");
    expect(text).not.toContain("Last fill stored");
    expect(text).not.toContain("of quoted");
  });

  it("says when there are no fills, or no measured order", async () => {
    expect(
      textOf(
        await show(
          withCoverage(
            { ordersWithFills: 0, ordersWithoutFill: 0 },
            { groups: [] }
          )
        )
      )
    ).toContain("after the next 5-minute check");
    expect(
      textOf(await show(withCoverage({ ordersWithFills: 0 }, { groups: [] })))
    ).toContain("No fills stored yet3 sent orders with no fill stored");
    const unmeasured = await show(
      withCoverage({ ordersMeasured: 0 }, { groups: [] })
    );
    expect(textOf(unmeasured)).toContain(
      "No filled order could be measured yet"
    );
    expect(unmeasured.querySelector("table")).toBeNull();
  });

  it("shows loading, then an error that can be tried again", async () => {
    const waiting = await render(() => new Promise(() => undefined));
    expect(textOf(waiting)).toContain("Loading fill costs");

    let calls = 0;
    const host = await render(async () => {
      calls += 1;
      if (calls === 1)
        throw Object.assign(
          new Error("The stored order quotes and fills could not be read"),
          { code: "STORAGE_ERROR" }
        );
      return labOrderCostReport;
    });
    expect(textOf(host)).toContain("STORAGE_ERROR");
    await act(async () => host.querySelector("button")?.click());
    expect(calls).toBe(2);
    expect(host.querySelector("table")).not.toBeNull();
  });

  it("stays away for a user without access", async () => {
    const host = await render(() =>
      Promise.reject(Object.assign(new Error("no"), { code: "FORBIDDEN" }))
    );
    expect(host.childElementCount).toBe(0);
  });
});
