// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CALCULATORS } from "../../features/quant-lab/calculators.ts";
import { LSE_TOOLS } from "../../features/quant-lab/inventory.ts";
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

/** Types into a controlled React field the way a user would. */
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
  it("renders a labelled panel with results for every calculator", async () => {
    const container = await render();
    expect(container.querySelector("h1")?.textContent).toBe("Quant lab");
    for (const calculator of CALCULATORS) {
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
    expect(
      container.querySelectorAll('nav[aria-label="Quant lab calculators"] a')
    ).toHaveLength(CALCULATORS.length + 1);
    expect(container.querySelector("#yield-curve h2")?.textContent).toBe(
      "US Treasury yield curve"
    );
    expect(fakeGateway.macro).toHaveBeenCalled();
    expect(browserMacro).not.toHaveBeenCalled();
  });

  it("recomputes as the user types and shows an alert for bad input", async () => {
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
  });

  it("reads Treasury yields through the browser OpenBB gateway by default", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<QuantLabWorkspace />));
    expect(browserMacro).toHaveBeenCalledTimes(1);
  });

  it("lists every LSE tool with its Vertex home", async () => {
    const container = await render();
    const rows = container.querySelectorAll(
      '[aria-labelledby="quant-lab-coverage"] tbody tr'
    );
    expect(rows).toHaveLength(LSE_TOOLS.length);
    const text = container.textContent;
    expect(text).toContain("Data gap: Needs an AIS vessel-position feed");
    expect(text).toContain("Not rebuilt: A text glossary");
    expect(container.querySelector('a[href="#value-at-risk"]')).not.toBeNull();
    expect(
      container.querySelector('tbody a[href="/calendar"]')?.textContent
    ).toBe("/calendar");
  });
});
