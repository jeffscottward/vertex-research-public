import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { QuantLabChart } from "./quant-lab-charts.tsx";

describe("QuantLabChart", () => {
  it("renders right-edge callouts, neutral heatmap cells, and null gracefully", () => {
    expect(renderToStaticMarkup(<QuantLabChart model={null} />)).toBe("");

    const multi = renderToStaticMarkup(
      <QuantLabChart
        model={{
          ariaLabel: "Right-edge highlight test",
          highlights: [
            { label: "Left", token: "info", x: 0, y: 1 },
            { label: "Right", token: "success", x: 100, y: 10 },
          ],
          kind: "multi-line",
          references: [],
          series: [
            {
              label: "Line",
              points: [
                { x: 0, y: 1 },
                { x: 100, y: 10 },
              ],
              token: "chart-1",
            },
          ],
          subtitle: "edge labels",
          title: "Multi",
          xLabel: "X",
          yLabel: "Y",
        }}
      />
    );
    expect(multi).toContain('text-anchor="end"');
    expect(multi).toContain('text-anchor="start"');

    const scatter = renderToStaticMarkup(
      <QuantLabChart
        model={{
          ariaLabel: "Scatter edge highlight test",
          cloud: [
            { x: 0, y: 0 },
            { x: 100, y: 100 },
          ],
          curve: [
            { x: 0, y: 0 },
            { x: 100, y: 100 },
          ],
          curveLabel: "Fit",
          highlights: [
            { label: "Low", token: "info", x: 5, y: 5 },
            { label: "High", token: "success", x: 98, y: 98 },
          ],
          kind: "scatter",
          subtitle: "edges",
          title: "Scatter",
          xLabel: "X",
          yLabel: "Y",
        }}
      />
    );
    expect(scatter).toContain("High");
    expect(scatter).toContain("Low");

    const heat = renderToStaticMarkup(
      <QuantLabChart
        model={{
          ariaLabel: "Neutral heatmap",
          cells: [[{ display: "0.00", tone: "neutral", value: 0 }]],
          colLabels: ["A"],
          kind: "heatmap",
          rowLabels: ["A"],
          subtitle: "neutral",
          title: "Heat",
        }}
      />
    );
    expect(heat).toContain("0.00");
  });
});
