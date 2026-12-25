// @vitest-environment jsdom
import type {
  ApiClient,
  IbkrScannerItem,
  IbkrScannerOutput,
  PickListImportInput,
  PickListOutput,
  ValuationScanSectorsOutput,
} from "@darkfactory/api";
import { act, type ReactElement } from "react";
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

import type { IbkrScannerGateway } from "./ibkr-scanner-client.ts";
import { IbkrScannerPanel } from "./ibkr-scanner-panel.tsx";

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
  runtime.origins.length = 0;
});

const settle = async () =>
  act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
const mount = async (element: ReactElement) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(element));
  return host;
};
const button = (host: ParentNode, text: string) => {
  const found = [...host.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes(text)
  );
  if (found === undefined) throw new Error(`No button "${text}"`);
  return found;
};
const click = async (host: ParentNode, text: string) => {
  await act(async () => button(host, text).click());
  await settle();
};
const alertText = (host: ParentNode) =>
  host.querySelector('[role="alert"]')?.textContent ?? null;
const rowTexts = (host: ParentNode) =>
  [...host.querySelectorAll("tbody tr")].map((row) =>
    [...row.children].map((cell) => cell.textContent)
  );
const themes = (host: ParentNode) =>
  [...host.querySelectorAll('[aria-label="Themes"] li')].map(
    (item) => item.textContent
  );

const item = (
  rank: number,
  symbol: string,
  overrides: Partial<IbkrScannerItem> = {}
): IbkrScannerItem => ({
  exchange: "NASDAQ",
  industry: null,
  rank,
  sector: null,
  symbol,
  ...overrides,
});

// Synthetic fixtures: fictional symbols and values.
const scan = (
  overrides: Partial<IbkrScannerOutput> = {}
): IbkrScannerOutput => ({
  asOf: "2026-12-22T19:30:00.000Z",
  error: null,
  filters: { minPrice: 10, minVolume: 500_000, rows: 50 },
  items: [item(1, "AAA"), item(2, "BBB"), item(3, "FND", { exchange: null })],
  preset: "top-momentum",
  receivedAt: "2026-12-22T19:30:01.000Z",
  scanCode: "TOP_PERC_GAIN",
  ...overrides,
});

const SECTORS: ValuationScanSectorsOutput = {
  asOf: "2026-12-21",
  items: [
    { industry: "Chips", sector: "Technology", symbol: "AAA" },
    { industry: "Software", sector: "Technology", symbol: "BBB" },
  ],
};

const gateway = (
  overrides: Partial<IbkrScannerGateway> = {}
): IbkrScannerGateway => ({
  scan: vi.fn(async () => scan()),
  sectors: vi.fn(async () => SECTORS),
  ...overrides,
});

const stored = (input: PickListImportInput): PickListOutput => ({
  bucketSymbol: null,
  id: "list-1",
  latest: {
    asOf: input.asOf,
    id: "snapshot-1",
    importedAt: "2026-12-22T19:31:00.000Z",
    members: input.members.map((member) => ({
      addedOn: null,
      rank: member.rank ?? null,
      rating: null,
      sector: member.sector ?? null,
      symbol: member.symbol,
      targetPrice: null,
      thesis: member.thesis ?? null,
      weight: null,
    })),
    method: input.method,
  },
  name: input.list.name,
  slug: input.list.slug,
  snapshotCount: 1,
  source: input.source,
  sourceLabel: input.sourceLabel,
});

describe("IbkrScannerPanel", () => {
  it("scans only after a click, then shows ranks, sectors and themes", async () => {
    const port = gateway();
    const host = await mount(<IbkrScannerPanel gateway={port} />);
    expect(port.scan).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Momentum. Largest percent gain today.");
    expect(host.textContent).not.toContain("Save as pick list");
    await click(host, "Run scan");
    expect(port.scan).toHaveBeenCalledWith("top-momentum");
    expect(port.sectors).toHaveBeenCalledWith(["AAA", "BBB", "FND"]);
    expect(host.textContent).toContain(
      "Largest gains: 3 names at Dec 22, 14:30 ET (19:30 UTC). Price above 10 USD, volume above 500,000."
    );
    expect(themes(host)).toEqual([
      "Technology 2AAA BBB",
      "No stored sector 1FND",
    ]);
    expect(rowTexts(host)).toEqual([
      ["1", "AAA", "Technology", "Chips", "NASDAQ"],
      ["2", "BBB", "Technology", "Software", "NASDAQ"],
      [
        "3",
        "FND",
        "No stored sector",
        "No stored industry",
        "Not sent by IBKR",
      ],
    ]);
  });

  it("scans the chosen factor", async () => {
    const port = gateway();
    const host = await mount(<IbkrScannerPanel gateway={port} />);
    await click(host, "Option volume");
    expect(host.textContent).toContain("Option activity.");
    await click(host, "Run scan");
    expect(port.scan).toHaveBeenCalledWith("options-volume-leaders");
  });

  it("shows the research-screen row of each name when the page has rows", async () => {
    const host = await mount(
      <IbkrScannerPanel
        gateway={gateway()}
        reports={
          new Map([["BBB", { label: "Watch", score: "71", tone: "info" }]])
        }
      />
    );
    await click(host, "Run scan");
    expect(rowTexts(host).map((row) => row[2])).toEqual([
      "No report",
      expect.stringContaining("WatchScore 71"),
      "No report",
    ]);
  });

  it("states why a scan did not run, and does not call it an empty result", async () => {
    const port = gateway({
      scan: async () =>
        scan({ error: "IBKR bridge is disconnected", items: [] }),
    });
    const host = await mount(
      <IbkrScannerPanel gateway={port} save={vi.fn()} />
    );
    await click(host, "Run scan");
    expect(alertText(host)).toBe(
      "The scan did not run: IBKR bridge is disconnected"
    );
    expect(host.textContent).not.toContain("ranked no name");
    expect(port.sectors).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("Save as pick list");
  });

  it("states an empty scan and a failed request", async () => {
    const read = vi
      .fn<IbkrScannerGateway["scan"]>()
      .mockResolvedValueOnce(scan({ items: [] }))
      .mockRejectedValueOnce({
        code: "UNAVAILABLE",
        message: "ibkr-monitor returned HTTP 503",
      })
      .mockRejectedValueOnce({ code: "FORBIDDEN", status: 403 });
    const host = await mount(
      <IbkrScannerPanel gateway={gateway({ scan: read })} />
    );
    await click(host, "Run scan");
    expect(host.textContent).toContain("IBKR ranked no name for this scan.");
    await click(host, "Run scan");
    expect(alertText(host)).toBe(
      "The scan was not read. UNAVAILABLE: ibkr-monitor returned HTTP 503"
    );
    await click(host, "Run scan");
    expect(alertText(host)).toBe(
      "The scan was not read. Operator access required."
    );
  });

  it("keeps the scan when the stored sectors cannot be read", async () => {
    const host = await mount(
      <IbkrScannerPanel
        gateway={gateway({
          sectors: () =>
            Promise.reject({ code: "STORAGE_ERROR", message: "no database" }),
        })}
      />
    );
    await click(host, "Run scan");
    expect(host.textContent).toContain(
      "Stored sectors were not read (STORAGE_ERROR: no database)."
    );
    expect(rowTexts(host)[0]?.slice(2, 4)).toEqual([
      "Stored sector not read",
      "Stored industry not read",
    ]);
    expect(rowTexts(host)).toHaveLength(3);
  });

  it("drops the sectors of an older scan", async () => {
    const answers: ((value: ValuationScanSectorsOutput) => void)[] = [];
    const host = await mount(
      <IbkrScannerPanel
        gateway={gateway({
          sectors: () => new Promise((resolve) => answers.push(resolve)),
        })}
        save={vi.fn()}
      />
    );
    await click(host, "Run scan");
    expect(host.textContent).toContain("Reading stored sectors.");
    expect(button(host, "Save as pick list").disabled).toBe(true);
    await click(host, "Run scan");
    await act(async () => answers[0]?.(SECTORS));
    expect(themes(host)).toEqual(["Reading sector 3AAA BBB FND"]);
    await act(async () => answers[1]?.(SECTORS));
    expect(themes(host)).toEqual([
      "Technology 2AAA BBB",
      "No stored sector 1FND",
    ]);
  });

  it("saves the scan with its sectors and names what a pick list cannot hold", async () => {
    const save = vi.fn(async (input: PickListImportInput) => stored(input));
    const onSaved = vi.fn();
    const host = await mount(
      <IbkrScannerPanel
        gateway={gateway({
          scan: async () =>
            scan({ items: [item(1, "AAA"), item(2, "ABCDEFGHIJK")] }),
        })}
        onSaved={onSaved}
        save={save}
      />
    );
    expect(host.textContent).not.toContain("Save as pick list");
    await click(host, "Run scan");
    // Another factor on the control does not change what is saved.
    await click(host, "Dividend yield");
    await click(host, "Save as pick list");
    expect(save.mock.calls[0]?.[0]).toMatchObject({
      asOf: "2026-12-22",
      list: { name: "IBKR scan: Largest gains", slug: "top-momentum" },
      members: [{ rank: 1, sector: "Technology", symbol: "AAA" }],
      method: "adapter",
      source: "ibkr-scanner",
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain(
      'Saved 1 name to "IBKR scan: Largest gains" as of 2026-12-22. Not saved, the symbol is too long for a pick list: ABCDEFGHIJK.'
    );
  });

  it("starts no scan while a save runs", async () => {
    let finish: (list: PickListOutput) => void = () => undefined;
    const save = (input: PickListImportInput) =>
      new Promise<PickListOutput>((resolve) => {
        finish = () => resolve(stored(input));
      });
    const host = await mount(
      <IbkrScannerPanel gateway={gateway()} save={save} />
    );
    await click(host, "Run scan");
    await click(host, "Save as pick list");
    expect(button(host, "Run scan").disabled).toBe(true);
    await act(async () => finish({} as PickListOutput));
    expect(button(host, "Run scan").disabled).toBe(false);
    expect(host.textContent).toContain("Saved 3 names");
  });

  it("saves without a listener and shows a refused save", async () => {
    const save = vi
      .fn(async (input: PickListImportInput) => stored(input))
      .mockRejectedValueOnce({ code: "FORBIDDEN" });
    const host = await mount(
      <IbkrScannerPanel gateway={gateway()} save={save} />
    );
    await click(host, "Run scan");
    await click(host, "Save as pick list");
    expect(alertText(host)).toBe("Operator access required.");
    await click(host, "Save as pick list");
    expect(alertText(host)).toBeNull();
    expect(host.textContent).toContain("Saved 3 names");
    expect(host.textContent).not.toContain("Not saved");
  });

  it("reads through one browser client by default", async () => {
    const scanner = vi.fn(async () => scan());
    const sectors = vi.fn(async () => SECTORS);
    runtime.client = {
      ibkrMonitor: { scanner },
      valuationScan: { sectors },
    } as unknown as ApiClient;
    const host = await mount(<IbkrScannerPanel />);
    expect(runtime.origins).toEqual([]);
    await click(host, "Run scan");
    expect(scanner).toHaveBeenCalledWith({ preset: "top-momentum" });
    expect(sectors).toHaveBeenCalledWith({ symbols: ["AAA", "BBB", "FND"] });
    expect(runtime.origins).toEqual([window.location.origin]);
  });
});
