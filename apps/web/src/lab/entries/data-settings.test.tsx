// @vitest-environment jsdom
import {
  AccountProfileSchema,
  AddressSchema,
  AdminUsersListOutputSchema,
  PreferencesSchema,
  SystemStatusOverviewOutputSchema,
} from "@darkfactory/api";
import {
  BrokerRecoveryStatusSchema,
  ExecutionProjectionSchema,
  VertexGatewayBindingSchema,
} from "@darkfactory/api/vertex";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ThemeController } from "../../components/theme-controller.tsx";
import {
  LAB_ADDRESSES,
  LAB_GATEWAYS,
  LAB_PREFERENCES,
  LAB_PROFILE,
  LAB_SYSTEM_STATUS,
  LAB_USERS,
  labAuditProjections,
  labGatewayStatus,
} from "../fixtures/data-settings.ts";
import { findLabEntry } from "../registry.ts";
import { mountLab, unmountLab } from "../test-support.tsx";
import {
  DATA_SETTINGS_LAB_ENTRIES,
  labAdminUsersGateway,
  labAppearanceSelection,
} from "./data-settings.tsx";

afterEach(async () => {
  await unmountLab();
});

const themed = (node: ReactNode) => (
  <ThemeController
    initialPreference={{
      density: "default",
      fontSize: "default",
      radius: "small",
      theme: "default-dark",
    }}
    themeAuthority="trusted"
  >
    {node}
  </ThemeController>
);

/** Visible text plus form state, since account forms show fixture values in fields. */
const content = (host: HTMLElement): string =>
  [
    host.textContent ?? "",
    ...Array.from(
      host.querySelectorAll<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
      >("input, textarea, select"),
      (field) =>
        field instanceof HTMLInputElement &&
        (field.type === "radio" || field.type === "checkbox")
          ? field.checked
            ? `checked:${field.value}`
            : ""
          : `value:${field.value}`
    ),
    ...Array.from(
      host.querySelectorAll("[data-select-value]"),
      (el) => `value:${el.getAttribute("data-select-value") ?? ""}`
    ),
  ].join("\n");

const CASES: ReadonlyArray<readonly [string, string, string]> = [
  ["status", "System status", "Demo options feed"],
  ["audit", "Audit", "demo-intent-spy-call-spread"],
  ["modules", "Modules", "demo-momentum-scanner"],
  ["connections", "Connections", "demo-gateway-paper"],
  ["settings-profile", "Settings", "value:Demo Analyst"],
  ["settings-address", "Settings", "100 Example Avenue"],
  ["settings-preferences", "Settings", "value:members"],
  ["settings-security", "Settings", "DemoBrowser"],
  ["settings-administration", "Settings", "Demo Trader"],
  ["settings-appearance", "Settings", "Theme"],
  ["settings-workspace", "Settings", "Session privacy and temporary data"],
];

describe("data and settings lab entries", () => {
  it.each(CASES)("renders %s with fake data", async (id, title, fake) => {
    const entry = findLabEntry(DATA_SETTINGS_LAB_ENTRIES, id);
    const host = await mountLab(themed(entry?.render(new URLSearchParams())));
    // The audit ledger verifies its hash chain asynchronously; wait for it under load.
    await vi.waitFor(() => expect(content(host)).toContain(fake));
    expect(host.querySelector("h1")?.textContent).toBe(title);
  });

  it("serves valid contract fixtures", async () => {
    for (const value of await labAuditProjections())
      expect(ExecutionProjectionSchema.parse(value)).toEqual(value);
    for (const gateway of LAB_GATEWAYS) {
      VertexGatewayBindingSchema.parse(gateway);
      BrokerRecoveryStatusSchema.parse(labGatewayStatus(gateway));
    }
    AccountProfileSchema.parse(LAB_PROFILE);
    for (const address of LAB_ADDRESSES) AddressSchema.parse(address);
    PreferencesSchema.parse(LAB_PREFERENCES);
    AdminUsersListOutputSchema.parse(LAB_USERS);
    SystemStatusOverviewOutputSchema.parse(LAB_SYSTEM_STATUS);
  });

  it("shows a system status that the status rules can produce, with every evidence state", async () => {
    const { entities, overall, services } = LAB_SYSTEM_STATUS;
    const servicesIn = (state: (typeof services)[number]["state"]): number =>
      services.filter((service) => service.state === state).length;
    expect(overall.counts).toEqual({
      degraded: servicesIn("degraded"),
      idle: servicesIn("idle"),
      notProbed: servicesIn("not_probed"),
      operational: servicesIn("operational"),
      outage: servicesIn("outage"),
      total: services.length,
      unconfigured: servicesIn("unconfigured"),
    });
    // Outage 0 and degraded 2: rule 2 of the overall state, with the names in the headline.
    expect(overall.state).toBe("degraded");
    expect(overall.headline).toBe(
      `2 services degraded: ${services
        .filter((service) => service.state === "degraded")
        .map((service) => service.name)
        .join(", ")}`
    );
    // The record sums cover the record types that were read.
    const sum = (key: "active" | "attention" | "failed" | "total"): number =>
      entities.reduce((total, entity) => total + (entity[key] ?? 0), 0);
    expect(overall.entityTotals).toEqual({
      active: sum("active"),
      attention: sum("attention"),
      failed: sum("failed"),
      totalRecords: sum("total"),
      trackedTypes: entities.length,
      unreadTypes: entities.filter((entity) => entity.state === "unread")
        .length,
    });
    for (const entity of entities) {
      const read = entity.state !== "unread" && entity.state !== "unconfigured";
      expect([entity.id, entity.total !== null]).toEqual([entity.id, read]);
      expect([entity.id, entity.active !== null]).toEqual([entity.id, read]);
    }
    // As the evaluator writes it: no breakdown line with count 0, and no `since`, because no
    // fixture item has a time that is the start of its state (a running container names its
    // start in the detail).
    for (const entity of entities) {
      expect(entity.breakdown.filter((line) => line.count === 0)).toEqual([]);
    }
    expect(services.filter((service) => service.since !== null)).toEqual([]);
    expect(
      services.flatMap((service) =>
        service.subItems
          .filter((sub) => sub.since !== null)
          .map((sub) => sub.id)
      )
    ).toEqual([]);
    // No real service name or id: the lab shows fictional data only.
    for (const item of [...services, ...entities]) {
      expect(item.id).toMatch(/^demo-/u);
      expect(item.name).toMatch(/^Demo /u);
    }

    const entry = findLabEntry(DATA_SETTINGS_LAB_ENTRIES, "status");
    const host = await mountLab(themed(entry?.render(new URLSearchParams())));
    await vi.waitFor(() =>
      expect(host.querySelectorAll("[data-service-id]")).toHaveLength(7)
    );
    const text = (selector: string): string =>
      host.querySelector(selector)?.textContent ?? "";
    // One example of each state that says what was not checked or not read.
    expect(text('[data-service-id="demo-broker-snapshot"]')).toContain(
      "Status:Not probed"
    );
    expect(
      host.querySelector('[data-service-id="demo-ledger-store"] a')
    ).toBeNull();
    expect(text('[data-entity-id="demo-research-papers"]')).toContain(
      "Status:Not read"
    );
    expect(
      text('[data-entity-id="demo-research-papers"] [data-entity-total]')
    ).toBe("Not read");
    expect(
      text('[data-entity-id="demo-backtest-runs"] [data-entity-total]')
    ).toBe("1240");
    expect(
      text('[data-entity-id="demo-order-drafts"] [data-entity-total]')
    ).toBe("Not read");
    // The read record type prints "Read" and an exact count, with no row limit line.
    expect(text('[data-entity-id="demo-backtest-runs"]')).toContain(
      "Status:Read"
    );
    expect(text('[data-entity-id="demo-backtest-runs"]')).not.toContain(
      "Row limit"
    );
    // Times that are not the start of a state print as metrics, with no "Since".
    expect(text('[data-service-id="demo-execution-host"]')).toMatch(
      /Snapshot time:\d{4}-\d{2}-\d{2} 14:30 UTC/u
    );
    expect(text('[data-service-id="demo-options-feed"]')).toMatch(
      /Last failure:\d{4}-\d{2}-\d{2} 14:20 UTC/u
    );
    expect(text('[data-service-id="demo-options-feed"]')).not.toContain(
      "Since"
    );
    // The lab has no refresh timer, so the fixed fixture time never reads as a stale status.
    expect(host.querySelector("[data-status-warning]")).toBeNull();
    expect(host.textContent).not.toContain("Auto-refresh");
  });

  it("filters the fictional directory and ignores appearance choices", async () => {
    const found = await labAdminUsersGateway.list({
      limit: 20,
      query: "Reviewer",
    });
    expect(found.items.map((user) => user.name)).toEqual(["Demo Reviewer"]);
    expect(
      labAppearanceSelection.select({
        density: "compact",
        fontSize: "large",
        radius: "none",
        theme: "default-light",
      })
    ).toBeUndefined();
  });
});
