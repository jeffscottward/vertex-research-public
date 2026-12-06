import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Sector breadth is a research display. This test reads source text and checks direct imports in
// both directions: (1) the strategy DSL, the sector quadrant series, price and signal alerts and
// every Autopilot module import no sector-breadth module, so no order, filter or alert can depend
// on a breadth cell; (2) the sector-breadth modules import no module of the order side. Like
// market-notes.boundaries.test.ts, it checks direct imports only (server modules import the app
// contract aggregate, which also holds the order contracts).
const BREADTH_IMPORT = /sector-breadth/u;
const ORDER_SIDE_IMPORT =
  /order|broker|arming|nautilus-arm|autopilot|execution|ibkr-recovery|risk-allocator|vertex-policy|golive-/u;

const repository = join(import.meta.dirname, "..", "..", "..", "..");
const api = "packages/api/src";
const autopilotModules = [api, `${api}/server`, `${api}/contracts`].flatMap(
  (folder) =>
    readdirSync(join(repository, folder))
      .filter(
        (name) =>
          name.startsWith("autopilot") &&
          name.endsWith(".ts") &&
          !name.includes(".test")
      )
      .map((name) => `${folder}/${name}`)
);
const strategyDslCompileModules = readdirSync(
  join(repository, `${api}/strategy-dsl-compile`)
)
  .filter((name) => name.endsWith(".ts") && !name.includes(".test"))
  .map((name) => `${api}/strategy-dsl-compile/${name}`);
const consumers = [
  `${api}/strategy-dsl.ts`,
  `${api}/strategy-dsl-compile.ts`,
  ...strategyDslCompileModules,
  `${api}/server/sector-quadrant-series.ts`,
  `${api}/signal-alerts.ts`,
  `${api}/server/signal-alerts.ts`,
  `${api}/price-alerts.ts`,
  `${api}/server/price-alerts.ts`,
  `${api}/server/price-alerts-ntfy.ts`,
  ...autopilotModules,
];
const breadthModules = [
  `${api}/sector-breadth.ts`,
  `${api}/contracts/sector-breadth.ts`,
  `${api}/server/sector-breadth.ts`,
  "packages/db/src/server/sector-breadth.ts",
  "packages/db/src/schema/sector-breadth.ts",
];
// `from "x"`, `from 'x'`, bare side-effect imports such as `import "x";` and `import("x")`.
const SPECIFIER =
  /(?:\bfrom\s+|^\s*import\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']/gmu;

const importsMatching = (source: string, pattern: RegExp): string[] =>
  [...source.matchAll(SPECIFIER)]
    .map((match) => match[1] as string)
    .filter((specifier) => pattern.test(specifier));

const read = (name: string): string =>
  readFileSync(join(repository, name), "utf8");

describe("sector breadth boundaries", () => {
  it("finds the Autopilot modules it guards", () => {
    expect(autopilotModules).toContain(`${api}/server/autopilot.ts`);
  });

  it.each(consumers)("%s imports no sector-breadth module", (name) => {
    const source = read(name);
    expect([...source.matchAll(SPECIFIER)].length).toBeGreaterThan(0);
    expect(importsMatching(source, BREADTH_IMPORT)).toEqual([]);
  });

  it.each(breadthModules)("%s imports no order-side module", (name) => {
    const source = read(name);
    expect([...source.matchAll(SPECIFIER)].length).toBeGreaterThan(0);
    expect(importsMatching(source, ORDER_SIDE_IMPORT)).toEqual([]);
  });

  it("detects both kinds of forbidden import in every form", () => {
    const sample = [
      'import { cells } from "./sector-breadth.ts";',
      "import { x } from '../server/sector-breadth.ts';",
      'const breadth = await import("./contracts/sector-breadth.ts");',
      'import { place } from "./vertex-orders.ts";',
      'import "./autopilot.ts";',
      'import { z } from "zod";',
    ].join("\n");
    expect(importsMatching(sample, BREADTH_IMPORT)).toEqual([
      "./sector-breadth.ts",
      "../server/sector-breadth.ts",
      "./contracts/sector-breadth.ts",
    ]);
    expect(importsMatching(sample, ORDER_SIDE_IMPORT)).toEqual([
      "./vertex-orders.ts",
      "./autopilot.ts",
    ]);
  });
});
