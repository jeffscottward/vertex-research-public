// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CALCULATORS } from "../../features/quant-lab/calculators.ts";
import { LSE_TOOLS } from "../../features/quant-lab/inventory.ts";
import { QUANT_ROADMAP_COVERAGE } from "../../features/quant-lab/roadmap-inventory.ts";
import { QuantLabWorkspace } from "./quant-lab-workspace.tsx";

const browserMacro = vi.fn(() =>
  Promise.resolve({ from: "2025-11-13", series: [] })
);
vi.mock("../../features/openbb/gateway.ts", () => ({
  createBrowserOpenbbGateway: () => ({ macro: browserMacro }),
}));

const fakeGateway = {
  macro: vi.fn(() => Promise.resolve({ from: "2025-11-13", series: [] })),
};

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/quant-lab");
});

const render = async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(<QuantLabWorkspace gateway={fakeGateway} />)
  );
  return container;
};

const selectView = async (container: HTMLElement, id: string) => {
  const button = container.querySelector<HTMLButtonElement>(
    `[data-calculator-nav="${id}"]`
  );
  if (button === null) throw new Error(`missing nav ${id}`);
  await act(async () => {
    button.click();
  });
};

const typeInto = async (
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string
) => {
  const prototype = Object.getPrototypeOf(element) as object;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  await act(async () => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const panel = (container: HTMLElement, section: string) => {
  const found = container.querySelector<HTMLElement>(
    `[data-section="${section}"]`
  );
  if (found === null) throw new Error(section);
  return found;
};

describe("QuantLabWorkspace", () => {
  it("renders a categorized sidebar and focused workbench for every calculator", async () => {
    const container = await render();
    expect(container.querySelector("h1")?.textContent).toBe("Quant lab");
    expect(
      container.querySelectorAll(
        'nav[aria-label="Quant lab calculators"] button'
      )
    ).toHaveLength(CALCULATORS.length + 3);

    // Default active calculator renders with SVG distribution chart and KPI tiles
    expect(
      container.querySelector('svg[aria-label*="distribution chart"]')
    ).not.toBeNull();

    for (const calculator of CALCULATORS) {
      await selectView(container, calculator.section);
      const section = panel(container, calculator.section);
      expect(section.querySelector("h2")?.textContent).toBe(calculator.title);
      expect(
        section.querySelector('[data-slot="quant-lab-results"]')
      ).not.toBeNull();
      for (const field of calculator.fields) {
        const input = section.querySelector(
          `#${calculator.section}-${field.key}`
        );
        expect(input).not.toBeNull();
        expect(
          section.querySelector(
            `label[for="${calculator.section}-${field.key}"]`
          )?.textContent
        ).toBe(field.label);
      }
    }

    await selectView(container, "yield-curve");
    expect(container.querySelector("#yield-curve h2")?.textContent).toBe(
      "US Treasury yield curve"
    );
    expect(fakeGateway.macro).toHaveBeenCalled();
    expect(browserMacro).not.toHaveBeenCalled();
  });

  it("recomputes as the user types, resets defaults, and handles hash deep-links", async () => {
    window.history.replaceState(null, "", "/quant-lab#sizing");
    const container = await render();
    const section = panel(container, "sizing");
    const win = section.querySelector<HTMLInputElement>("#sizing-win");
    if (win === null) throw new Error("missing field");
    await typeInto(win, "0.6");
    expect(win.value).toBe("0.6");
    expect(section.textContent).toContain("Full Kelly");
    expect(section.textContent).toContain("33.33%");
    expect(section.querySelector('[role="status"]')?.textContent).toBe("");
    await typeInto(win, "abc");
    expect(section.querySelector('[role="status"]')?.textContent).toBe(
      "Win rate must be a number."
    );
    const resetBtn = [...section.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Reset defaults"
    );
    await act(async () => {
      resetBtn?.click();
    });
    expect(section.querySelector('[role="status"]')?.textContent).toBe("");

    await selectView(container, "value-at-risk");
    const vaR = panel(container, "value-at-risk");
    const returns = vaR.querySelector<HTMLTextAreaElement>(
      "#value-at-risk-returns"
    );
    if (returns === null) throw new Error("missing series");
    await typeInto(returns, "1% -2% 0.5%");
    expect(vaR.textContent).toContain("Historical");
    const hint = vaR.querySelector("#value-at-risk-returns-hint");
    expect(returns.getAttribute("aria-describedby")).toBe(
      "value-at-risk-returns-hint"
    );
    expect(hint?.textContent).toContain("Space or comma separated");
    expect(
      vaR
        .querySelector("#value-at-risk-confidence")
        ?.hasAttribute("aria-describedby")
    ).toBe(false);
    // Too few numbers hides the distribution chart cleanly
    await typeInto(returns, "1%");
    expect(
      vaR.querySelector('svg[aria-label*="distribution chart"]')
    ).toBeNull();

    // Filter input narrows sidebar items and displays empty message on no matches
    const filter =
      container.querySelector<HTMLInputElement>("#quant-lab-filter");
    if (filter === null) throw new Error("missing filter input");
    await typeInto(filter, "binomial");
    expect(
      container.querySelectorAll(
        'nav[aria-label="Quant lab calculators"] button'
      )
    ).toHaveLength(1);
    await typeInto(filter, "zzz-no-match");
    expect(container.textContent).toContain("No calculators match");
    await typeInto(filter, "");
  });

  it("reads Treasury yields through the browser OpenBB gateway by default", async () => {
    window.history.replaceState(null, "", "/quant-lab#yield-curve");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<QuantLabWorkspace />));
    expect(browserMacro).toHaveBeenCalledTimes(1);
  });

  it("renders during SSR without reading window.location", () => {
    const originalWindow = globalThis.window;
    Reflect.deleteProperty(globalThis, "window");
    try {
      const html = renderToStaticMarkup(
        <QuantLabWorkspace gateway={fakeGateway} />
      );
      expect(html).toContain("Quant lab");
      expect(html).toContain(CALCULATORS[0]?.title ?? "");
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
        writable: true,
      });
    }
  });

  it("lists every LSE tool with its Vertex home and jumps to quant-lab calculators", async () => {
    const container = await render();
    await selectView(container, "coverage");
    const rows = container.querySelectorAll(
      '[aria-labelledby="quant-lab-coverage"] tbody tr'
    );
    expect(rows).toHaveLength(LSE_TOOLS.length);
    const text = container.textContent;
    expect(text).toContain("Data gap: Needs an AIS vessel-position feed");
    expect(text).toContain("Not rebuilt: A text glossary");
    const varLink = container.querySelector<HTMLAnchorElement>(
      'a[href="#value-at-risk"]'
    );
    expect(varLink).not.toBeNull();
    expect(
      container.querySelector('tbody a[href="/calendar"]')?.textContent
    ).toBe("/calendar");
    await act(async () => {
      varLink?.click();
    });
    expect(panel(container, "value-at-risk")).not.toBeNull();

    // Quant Roadmap coverage view maps every chapter and jumps to its tool
    await selectView(container, "roadmap-coverage");
    const roadmapRows = container.querySelectorAll(
      '[aria-labelledby="quant-lab-roadmap-coverage"] tbody tr'
    );
    expect(roadmapRows).toHaveLength(QUANT_ROADMAP_COVERAGE.length);
    const treeLink = container.querySelector<HTMLAnchorElement>(
      'a[href="#binomial-tree"]'
    );
    expect(treeLink).not.toBeNull();
    await act(async () => {
      treeLink?.click();
    });
    expect(panel(container, "binomial-tree")).not.toBeNull();
    expect(
      container.querySelector(
        'svg[aria-label*="binomial option pricing lattice"]'
      )
    ).not.toBeNull();
  });
});
