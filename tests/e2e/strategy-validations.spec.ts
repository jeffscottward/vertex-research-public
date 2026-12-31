import { fileURLToPath } from "node:url";
import {
  createMarketBarsRepository,
  createNodeDatabase,
  type MarketBarRow,
} from "@darkfactory/db/server";
import type { Page } from "@playwright/test";

import { validationReport } from "../../packages/api/src/strategy-validation-report.test-support.ts";
import {
  type RunCommand,
  runCommand,
  runNautilusWorker,
} from "../../scripts/backtest-worker/nautilus-worker.ts";
import { e2eEnvironment } from "./env.ts";
import { E2E_IDENTITIES, expect, signInAs, test } from "./fixtures.ts";
import { resetDatabase } from "./helpers/database.ts";
import {
  captureMockEvidence,
  findLayoutProblems,
  useDarkEvidence,
} from "./helpers/evidence.ts";

// Sealed validation: an operator starts a run on the Optimizations page, the research worker code
// takes it from the API and the page shows the report. With VERTEX_NAUTILUS_PYTHON the worker runs
// the real validation command; without it the command answers with a stored report. Synthetic,
// clearly fictional bars; research only, no order path.

const DAY_MS = 86_400_000;
const python = process.env["VERTEX_NAUTILUS_PYTHON"]?.trim() ?? "";

const syntheticBars = (size: number): MarketBarRow[] =>
  Array.from({ length: size }, (_, index) => {
    const close = 100 + index * 0.05 + 10 * Math.sin(index / 20);
    return {
      c: close,
      h: close + 1,
      l: close - 1,
      o: close,
      t: index * DAY_MS,
      v: null,
    };
  });

/** The validation command without Nautilus: a stored report with the identity of the request. */
const storedCommand: RunCommand = async (_command, _args, options) => {
  const request = JSON.parse(options.input) as {
    cases: { id: string }[];
    family: string;
    name: string;
    settings: Record<string, number>;
  };
  const [item] = validationReport.cases;
  return {
    code: 0,
    stderr: "",
    stdout: JSON.stringify({
      ...validationReport,
      cases: request.cases.map(({ id }) => ({ ...item, id })),
      gate: { ...validationReport.gate, family: request.family },
      name: request.name,
      settings: request.settings,
    }),
    stopped: false,
    timedOut: false,
  };
};

/** One cycle of the research worker, with the operator session of the page as its access. */
const runWorkerOnce = (page: Page, log: string[]): Promise<number> =>
  runNautilusWorker(["--once"], {
    canExecute: () => true,
    env: {
      VERTEX_AGENT_API_KEY: "not-used",
      VERTEX_NAUTILUS_PYTHON: python === "" ? "python" : python,
      VERTEX_ORIGIN: e2eEnvironment().appUrl,
      VERTEX_WORKER_PAUSE_FILE: "/nonexistent/pause",
      VERTEX_WORKER_RESTART_LOCK: "/nonexistent/lock",
    },
    fileAgeMs: () => null,
    hostname: "e2e",
    post: async (url, init) => {
      const { origin } = new URL(url);
      const answer = await page.request.post(url, {
        data: init.body as string,
        headers: { "content-type": "application/json", origin },
      });
      return new Response(await answer.text(), { status: answer.status() });
    },
    researchDir: fileURLToPath(
      new URL("../../services/research/", import.meta.url)
    ),
    restartLock: async () => "free",
    runCommand: python === "" ? storedCommand : runCommand,
    signal: new AbortController().signal,
    sleep: async () => undefined,
    stderr: { write: (text) => log.push(text) },
    stdout: { write: (text) => log.push(text) },
  });

test.beforeAll(async () => {
  await resetDatabase();
  const resource = createNodeDatabase({
    connectionString: e2eEnvironment().databaseUrl,
    maxConnections: 1,
  });
  try {
    await createMarketBarsRepository(resource.db).replaceSeries(
      {
        source: "Synthetic E2E bars (fictional)",
        sourceSha256: "f".repeat(64),
        symbol: "TEST",
        timeframe: "1d",
      },
      syntheticBars(1500)
    );
  } finally {
    await resource.close();
  }
});

test("an operator starts a sealed validation and reads its report", async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  await useDarkEvidence(page);
  await signInAs(page, E2E_IDENTITIES.alice);
  await page.goto("/optimizations");
  const section = page.getByRole("region", { name: "Sealed validation" });
  await expect(section.getByText("No validations.")).toBeVisible();
  await section.getByRole("button", { name: "New validation" }).click();
  const form = page.getByRole("form", { name: "New sealed validation" });
  await form.getByLabel("Name", { exact: true }).fill("TEST average cross");
  await form.getByLabel("Fast averages (bars)").fill("5, 10");
  await form.getByLabel("Slow averages (bars)").fill("40, 60");
  await form.getByLabel("Variants tried before").fill("0");
  await form.getByLabel("Train window (bars)").fill("504");
  await form.getByLabel("Test window (bars)").fill("126");
  await form.getByLabel("Warm-up (bars)").fill("300");
  await expect(form.getByText("4 cases")).toBeVisible();
  await captureMockEvidence(
    page,
    testInfo.outputPath("strategy-validation-form.png")
  );
  await form.getByRole("button", { name: "Start validation" }).click();

  const open = page.getByRole("region", {
    name: "Validation TEST average cross",
  });
  await expect(open.getByText(/^Queued\./u)).toBeVisible();
  expect(new URL(page.url()).searchParams.get("validation")).not.toBeNull();

  const log: string[] = [];
  expect(await runWorkerOnce(page, log)).toBe(0);
  expect(log.join("")).toContain(": stored");

  // The link of the run opens its report.
  await page.reload();
  await expect(open.getByText("Gate: Fail")).toBeVisible();
  await expect(
    open.getByRole("img", { name: /^Growth of 1 from / })
  ).toBeVisible();
  await expect(
    open.getByRole("row", { name: /^fast 5, slow 40 .* None$/u })
  ).toBeVisible();
  for (const [name, width] of [
    ["desktop", 1440],
    ["phone", 375],
  ] as const) {
    await page.setViewportSize({ height: 900, width });
    expect(await findLayoutProblems(page)).toEqual([]);
    await captureMockEvidence(
      page,
      testInfo.outputPath(`strategy-validation-report-${name}.png`)
    );
  }
});
