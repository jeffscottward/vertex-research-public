// @vitest-environment jsdom
import type { SceneType } from "@darkfactory/academy";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AcademyLessonThumbnail } from "./academy-thumbnail.tsx";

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

const ALL_SCENES: readonly SceneType[] = [
  "compare",
  "distribution",
  "gex",
  "greeks",
  "ivrv",
  "payoff",
  "portfolio",
  "pricepath",
  "quant",
];

describe("AcademyLessonThumbnail", () => {
  it("renders a crisp inline SVG preview for every SceneType with zero <img> network requests", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () =>
      root.render(
        <div>
          {ALL_SCENES.map((sceneType) => (
            <AcademyLessonThumbnail
              key={sceneType}
              kind={sceneType === "payoff" ? "strategy" : "concept"}
              sceneType={sceneType}
              slug={`lesson-${sceneType}`}
            />
          ))}
        </div>
      )
    );
    expect(container.querySelector("img")).toBeNull();
    const svgs = container.querySelectorAll("svg[data-academy-preview]");
    expect(svgs).toHaveLength(ALL_SCENES.length);
    for (const sceneType of ALL_SCENES) {
      const svg = container.querySelector(
        `svg[data-academy-preview="${sceneType}"]`
      );
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute("role")).toBe("img");
      expect(svg?.querySelectorAll("path").length).toBeGreaterThanOrEqual(1);
    }
  });
});
