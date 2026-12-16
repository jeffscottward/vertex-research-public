// @vitest-environment jsdom
import type { ApiClient, SectorBreadthCalendar } from "@darkfactory/api";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  client: null as ApiClient | null,
  origins: [] as string[],
}));

vi.mock("@darkfactory/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@darkfactory/api")>()),
  createApiClient: vi.fn((options: Readonly<{ baseUrl: string }>) => {
    runtime.origins.push(options.baseUrl);
    return runtime.client as ApiClient;
  }),
}));

import { labSectorBreadthCalendar } from "../../../lab/fixtures/lenses.ts";
import { SectorBreadthCalendarCard } from "./sector-breadth-calendar.tsx";
import {
  createBrowserSectorBreadthGateway,
  describeSectorBreadthFailure,
  SECTOR_BREADTH_NOT_COLLECTED_TEXT,
  type SectorBreadthGateway,
} from "./sector-breadth-client.ts";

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
  runtime.origins = [];
});

const render = async (gateway?: SectorBreadthGateway, strict = false) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    const card = <SectorBreadthCalendarCard gateway={gateway} />;
    root.render(strict ? <StrictMode>{card}</StrictMode> : card);
  });
  return container;
};

const gatewayOf = (
  calendar: () => Promise<SectorBreadthCalendar>
): SectorBreadthGateway => ({ calendar: vi.fn(calendar) });

describe("SectorBreadthCalendarCard", () => {
  it("draws 11 sectors by 65 sessions with values, gaps, legend and footer", async () => {
    const calendar = labSectorBreadthCalendar();
    const container = await render(gatewayOf(async () => calendar));
    expect(container.querySelector("h2, h3")?.textContent).toContain(
      "Sector breadth heat calendar"
    );
    const rows = container.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(11);
    expect(rows[0]?.querySelectorAll("td")).toHaveLength(65);
    const gap = container.querySelector('td[data-status="no-data"]');
    expect(gap?.textContent).toBe("");
    expect(gap?.getAttribute("aria-label")).toContain("no stored prices");
    const low = container.querySelector('td[data-status="low-coverage"]');
    expect(low?.getAttribute("title")).toContain("not enough prices");
    const ok = container.querySelector('td[data-status="ok"]') as HTMLElement;
    expect(ok.textContent).toMatch(/^\d+$/u);
    expect(ok.style.background).toContain("color-mix");
    expect(container.textContent).toContain(`Data through ${calendar.asOf}`);
    expect(container.textContent).toContain("Current");
    expect(container.textContent).toContain("Too few members with prices");
    expect(container.textContent).toContain("Research only.");
    expect(
      container.querySelectorAll('th[scope="colgroup"]').length
    ).toBeGreaterThan(1);
  });

  it("switches the selected session list with the session picker", async () => {
    const calendar = labSectorBreadthCalendar();
    const container = await render(gatewayOf(async () => calendar));
    expect(container.querySelector("select")).toBeNull();
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[role="combobox"][aria-label="Session"]'
    );
    expect(trigger?.getAttribute("data-select-value")).toBe(
      calendar.sessions.at(-1)
    );
    const gap = calendar.sessions[30] as string;
    await act(async () => trigger?.click());
    const option = container.querySelector<HTMLButtonElement>(
      `[role="listbox"] [data-option-value="${gap}"]`
    );
    await act(async () => option?.click());
    expect(trigger?.getAttribute("data-select-value")).toBe(gap);
    const list = container.querySelector(
      'ul[aria-label="Sectors on the selected session"]'
    ) as HTMLElement;
    expect(list.textContent).toContain("No stored prices");
  });

  it("shows a status line when nothing is stored yet", async () => {
    const container = await render(
      gatewayOf(async () => {
        throw {
          code: "NOT_FOUND",
          message: "Sector breadth not yet collected",
        };
      })
    );
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toBe(SECTOR_BREADTH_NOT_COLLECTED_TEXT);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows a failure with a retry button that loads again", async () => {
    let fail = true;
    const gateway = gatewayOf(async () => {
      if (fail) throw new Error("Network down");
      return labSectorBreadthCalendar();
    });
    const container = await render(gateway);
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(
      "Sector breadth load failed: Network down"
    );
    fail = false;
    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(gateway.calendar).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(11);
  });

  it.each([
    ["a failure", false],
    ["an answer", true],
  ])(
    "ignores %s of a load that a newer load replaced",
    async (_name, succeed) => {
      const pending: {
        resolve: (value: SectorBreadthCalendar) => void;
        reject: (error: Error) => void;
      }[] = [];
      const gateway: SectorBreadthGateway = {
        calendar: () =>
          new Promise((resolve, reject) => {
            pending.push({ reject, resolve });
          }),
      };
      // Strict mode runs the load effect twice, so the first request is replaced.
      const container = await render(gateway, true);
      expect(pending).toHaveLength(2);
      await act(async () => {
        if (succeed) pending[0]?.resolve(labSectorBreadthCalendar());
        else pending[0]?.reject(new Error("old"));
      });
      expect(container.textContent).toContain("Loading sector breadth");
      await act(async () => {
        pending[1]?.resolve(labSectorBreadthCalendar());
      });
      expect(container.querySelectorAll("tbody tr")).toHaveLength(11);
    }
  );
});

describe("sector breadth client", () => {
  it("builds the API client on first use and calls sectorBreadth.calendar", async () => {
    const calendar = labSectorBreadthCalendar();
    const call = vi.fn(async () => calendar);
    runtime.client = {
      sectorBreadth: { calendar: call },
    } as unknown as ApiClient;
    const gateway = createBrowserSectorBreadthGateway();
    expect(runtime.origins).toEqual([]);
    expect(await gateway.calendar()).toBe(calendar);
    expect(await gateway.calendar()).toBe(calendar);
    expect(runtime.origins).toEqual([window.location.origin]);
    expect(call).toHaveBeenCalledWith({});
  });

  it("describes failures", () => {
    expect(
      describeSectorBreadthFailure({
        code: "FORBIDDEN",
        message: "Operator access required",
      })
    ).toBe("Operator access required.");
    expect(
      describeSectorBreadthFailure({
        code: "NOT_FOUND",
        message: "Sector breadth not yet collected",
      })
    ).toBe(SECTOR_BREADTH_NOT_COLLECTED_TEXT);
    expect(describeSectorBreadthFailure(new Error(" boom "))).toBe("boom");
    expect(describeSectorBreadthFailure({ message: " " })).toBe(
      "Request failed."
    );
    expect(describeSectorBreadthFailure(null)).toBe("Request failed.");
  });

  it("uses the browser gateway when the card gets none", async () => {
    runtime.client = {
      sectorBreadth: {
        calendar: vi.fn(async () => labSectorBreadthCalendar()),
      },
    } as unknown as ApiClient;
    const container = await render();
    expect(runtime.origins).toEqual([window.location.origin]);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(11);
  });
});
