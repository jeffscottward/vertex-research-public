// @vitest-environment jsdom
import type { VertexViewerGrantsListOutput } from "@darkfactory/api";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ViewerGrantsGateway } from "./viewer-grants-client.ts";
import { AgentViewerGrantsPageClient } from "./viewer-grants-page-client.tsx";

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

const render = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  return container;
};

const setInputValue = async (
  element: HTMLInputElement | HTMLSelectElement,
  value: string
) => {
  const proto =
    element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  await act(async () => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

const sampleData: VertexViewerGrantsListOutput = {
  viewers: [
    {
      email: "viewer@example.test",
      userId: "viewer-1",
      eligible: true,
      reason: "ok",
    },
    {
      email: "inactive@example.test",
      userId: "viewer-2",
      eligible: false,
      reason: "inactive",
    },
  ],
  knownScopes: [
    { accountAlias: "ibkr-paper", environment: "paper" },
    { accountAlias: "ibkr-live", environment: "live" },
  ],
  grants: [
    {
      granteeActorId: "viewer-1",
      granteeEmail: "viewer@example.test",
      orphaned: false,
      accountAlias: "ibkr-paper",
      environment: "paper",
      state: "active",
      validFrom: "2026-12-01T14:00:00.000Z",
      expiresAt: "2026-12-02T14:00:00.000Z",
      recordedAt: "2026-12-01T14:00:00.000Z",
      recordedByActorId: "owner-1",
      resources: [
        {
          resourceId: "account-scope",
          grantId: `av-grant:${"a".repeat(48)}`,
          status: "granted",
          active: true,
          version: "1.0.0",
          revision: "1",
          validFrom: "2026-12-01T14:00:00.000Z",
          expiresAt: "2026-12-02T14:00:00.000Z",
          recordedAt: "2026-12-01T14:00:00.000Z",
          recordedByActorId: "owner-1",
        },
        {
          resourceId: "portfolio",
          grantId: `av-grant:${"b".repeat(48)}`,
          status: "granted",
          active: true,
          version: "1.0.0",
          revision: "1",
          validFrom: "2026-12-01T14:00:00.000Z",
          expiresAt: "2026-12-02T14:00:00.000Z",
          recordedAt: "2026-12-01T14:00:00.000Z",
          recordedByActorId: "owner-1",
        },
      ],
    },
    {
      granteeActorId: "deleted-viewer",
      granteeEmail: null,
      orphaned: true,
      accountAlias: "ibkr-live",
      environment: "live",
      state: "revoked",
      validFrom: "2026-11-01T00:00:00.000Z",
      expiresAt: "2026-11-02T00:00:00.000Z",
      recordedAt: "2026-11-01T01:00:00.000Z",
      recordedByActorId: "owner-1",
      resources: [
        {
          resourceId: "account-scope",
          grantId: `av-grant:${"c".repeat(48)}`,
          status: "revoked",
          active: false,
          version: "2.0.0",
          revision: "2",
          validFrom: "2026-11-01T00:00:00.000Z",
          expiresAt: "2026-11-02T00:00:00.000Z",
          recordedAt: "2026-11-01T01:00:00.000Z",
          recordedByActorId: "owner-1",
        },
      ],
    },
  ],
};

describe("AgentViewerGrantsPageClient", () => {
  it("loads data, grants a scope with presets/suggestion, clears password, and revokes via two-step confirmation", async () => {
    const gateway: ViewerGrantsGateway = {
      list: vi.fn(async () => sampleData),
      grant: vi.fn(async (input) => ({
        status: "granted" as const,
        granteeEmail: input.granteeEmail,
        granteeActorId: "viewer-1",
        accountAlias: input.accountAlias,
        environment: input.environment,
        validFrom: "2026-12-01T14:00:00.000Z",
        expiresAt: "2026-12-08T14:00:00.000Z",
        grants: [
          {
            resourceId: "portfolio" as const,
            grantId: `av-grant:${"b".repeat(48)}`,
            version: "2.0.0",
            writeStatus: "recorded" as const,
          },
          {
            resourceId: "account-scope" as const,
            grantId: `av-grant:${"a".repeat(48)}`,
            version: "2.0.0",
            writeStatus: "recorded" as const,
          },
        ],
      })),
      revoke: vi.fn(async (input) => ({
        status: "revoked" as const,
        granteeActorId: input.granteeActorId,
        granteeEmail: "viewer@example.test",
        accountAlias: input.accountAlias,
        environment: input.environment,
        revokedAt: "2026-12-01T15:00:00.000Z",
        grants: [
          {
            resourceId: "account-scope" as const,
            grantId: `av-grant:${"a".repeat(48)}`,
            version: "2.0.0",
            writeStatus: "recorded" as const,
          },
        ],
      })),
    };

    const container = await render(
      <AgentViewerGrantsPageClient gateway={gateway} />
    );

    expect(container.textContent).toContain("viewer@example.test");
    expect(container.textContent).toContain("Account inactive");
    expect(container.textContent).toContain("Orphaned viewer");
    expect(container.textContent).toContain("deleted-viewer");

    // Verify 44px touch targets on interactive controls
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((btn) => btn.className.includes("min-h-11"))).toBe(
      true
    );

    // Click live suggestion button and 7d TTL preset
    const liveSuggestion = buttons.find((b) =>
      b.textContent?.includes("ibkr-live (live)")
    );
    await act(async () => liveSuggestion?.click());
    const sevenDayBtn = buttons.find((b) => b.textContent?.trim() === "7d");
    await act(async () => sevenDayBtn?.click());

    // Exercise select & input handlers
    const emailSelect = container.querySelector<HTMLSelectElement>(
      "#viewer-grant-email"
    );
    const envSelect =
      container.querySelector<HTMLSelectElement>("#viewer-grant-env");
    const aliasInput = container.querySelector<HTMLInputElement>(
      "#viewer-grant-alias"
    );
    const ttlInput =
      container.querySelector<HTMLInputElement>("#viewer-grant-ttl");
    const reasonInput = container.querySelector<HTMLInputElement>(
      "#viewer-grant-reason"
    );
    const passwordInput = container.querySelector<HTMLInputElement>(
      "#viewer-grant-password"
    );
    if (
      !(
        emailSelect &&
        envSelect &&
        aliasInput &&
        ttlInput &&
        reasonInput &&
        passwordInput
      )
    ) {
      throw new Error("Expected grant form controls");
    }

    await setInputValue(emailSelect, "viewer@example.test");
    await setInputValue(envSelect, "live");
    await setInputValue(aliasInput, "ibkr-live");
    await setInputValue(ttlInput, "48");
    await setInputValue(reasonInput, "Verify live portfolio source states");
    await setInputValue(passwordInput, "owner-secret");

    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Grant read-only agent viewer scope"]'
    );
    await act(async () => {
      form?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });

    expect(gateway.grant).toHaveBeenCalledWith({
      granteeEmail: "viewer@example.test",
      accountAlias: "ibkr-live",
      environment: "live",
      ttlHours: 48,
      reason: "Verify live portfolio source states",
      password: "owner-secret",
    });
    expect(passwordInput.value).toBe("");
    expect(reasonInput.value).toBe("");
    expect(container.textContent).toContain("Granted read-only live scope");

    // Two-step revoke: open, cancel, reopen, submit
    const openRevoke = () =>
      [...container.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === "Revoke"
      );
    await act(async () => openRevoke()?.click());
    const cancelBtn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Cancel"
    );
    await act(async () => cancelBtn?.click());
    await act(async () => openRevoke()?.click());

    const revokeReason = container.querySelector<HTMLInputElement>(
      'input[placeholder="Reason for revoking access"]'
    );
    if (!revokeReason) throw new Error("Expected revoke reason input");
    expect(revokeReason.minLength).toBe(5);
    expect(revokeReason.maxLength).toBe(280);
    await setInputValue(revokeReason, "Verification completed");
    const revokeForm = revokeReason.closest("form");
    await act(async () => {
      revokeForm?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(gateway.revoke).toHaveBeenCalledWith({
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
      reason: "Verification completed",
    });
    expect(container.textContent).toContain(
      "Revoked paper scope for ibkr-paper"
    );
  });

  it("clears password on grant failure, keeps revoke form open on revoke failure, and handles retryable/forbidden list errors and empty states", async () => {
    let listCall = 0;
    const gateway: ViewerGrantsGateway = {
      list: vi.fn(async () => {
        listCall += 1;
        if (listCall === 1) throw { code: "SERVICE_UNAVAILABLE" };
        if (listCall === 2) throw { code: "FORBIDDEN", message: "Owner only" };
        return { viewers: [], knownScopes: [], grants: [] };
      }),
      grant: vi.fn(async () => {
        throw { code: "FORBIDDEN", message: "Wrong password (4 tries left)" };
      }),
      revoke: vi.fn(async () => {
        throw { code: "CONFLICT" };
      }),
    };

    const container = await render(
      <AgentViewerGrantsPageClient gateway={gateway} />
    );
    expect(container.textContent).toContain("temporarily unavailable");
    const retryBtn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Try again")
    );
    expect(retryBtn).toBeDefined();

    // Retry hits non-retryable FORBIDDEN (no Try again button)
    await act(async () => retryBtn?.click());
    expect(container.textContent).toContain("Owner only");
    expect(
      [...container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Try again")
      )
    ).toBeUndefined();

    // Empty state + error feedback on grant & revoke
    const emptyContainer = await render(
      <AgentViewerGrantsPageClient
        gateway={{
          list: async () => ({ viewers: [], knownScopes: [], grants: [] }),
          grant: gateway.grant,
          revoke: gateway.revoke,
        }}
      />
    );
    expect(emptyContainer.textContent).toContain(
      "No emails are configured in VERTEX_AGENT_VIEWER_EMAILS"
    );
    expect(emptyContainer.textContent).toContain(
      "No eligible agent viewer accounts"
    );
    expect(emptyContainer.textContent).toContain(
      "No managed paper or live agent viewer scope grants"
    );

    // Failed grant clears password & keeps reason; failed revoke shows conflict alert
    const failContainer = await render(
      <AgentViewerGrantsPageClient
        gateway={{
          list: async () => ({
            ...sampleData,
            knownScopes: [],
          }),
          grant: gateway.grant,
          revoke: gateway.revoke,
        }}
      />
    );
    const aliasInput = failContainer.querySelector<HTMLInputElement>(
      "#viewer-grant-alias"
    );
    const reasonInput = failContainer.querySelector<HTMLInputElement>(
      "#viewer-grant-reason"
    );
    const passwordInput = failContainer.querySelector<HTMLInputElement>(
      "#viewer-grant-password"
    );
    if (!(aliasInput && reasonInput && passwordInput)) {
      throw new Error("Expected inputs");
    }
    await setInputValue(aliasInput, "custom-alias");
    await setInputValue(reasonInput, "Check state");
    await setInputValue(passwordInput, "wrong-pw");
    const form = failContainer.querySelector<HTMLFormElement>(
      'form[aria-label="Grant read-only agent viewer scope"]'
    );
    await act(async () => {
      form?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(passwordInput.value).toBe("");
    expect(reasonInput.value).toBe("Check state");
    expect(failContainer.textContent).toContain(
      "Wrong password (4 tries left)"
    );

    const revokeBtn = [...failContainer.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Revoke"
    );
    await act(async () => revokeBtn?.click());
    const revokeReason = failContainer.querySelector<HTMLInputElement>(
      'input[placeholder="Reason for revoking access"]'
    );
    if (!revokeReason) throw new Error("Expected revoke reason");
    await setInputValue(revokeReason, "Done checking");
    await act(async () => {
      revokeReason
        .closest("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(failContainer.textContent).toContain(
      "changed or was already revoked"
    );

    // Cover BAD_REQUEST, UNAUTHORIZED, and NOT_FOUND feedback inside the panel
    for (const [code, expectedText] of [
      ["BAD_REQUEST", "Check the viewer email, account alias"],
      ["UNAUTHORIZED", "Your session ended"],
      ["NOT_FOUND", "No managed agent viewer grant exists"],
    ] as const) {
      const errContainer = await render(
        <AgentViewerGrantsPageClient
          gateway={{
            list: async () => sampleData,
            grant: async () => {
              throw { code };
            },
            revoke: async () => {
              throw { code };
            },
          }}
        />
      );
      const errReason = errContainer.querySelector<HTMLInputElement>(
        "#viewer-grant-reason"
      );
      const errPw = errContainer.querySelector<HTMLInputElement>(
        "#viewer-grant-password"
      );
      if (!(errReason && errPw)) throw new Error("Expected inputs");
      await setInputValue(errReason, "Check error state");
      await setInputValue(errPw, "owner-pw");
      const errForm = errContainer.querySelector<HTMLFormElement>(
        'form[aria-label="Grant read-only agent viewer scope"]'
      );
      await act(async () => {
        errForm?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
      });
      expect(errContainer.textContent).toContain(expectedText);
    }
  });

  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  it("ignores stale list responses and handles default browser gateway construction", async () => {
    const slow1 = deferred<VertexViewerGrantsListOutput>();
    const slow2 = deferred<VertexViewerGrantsListOutput>();
    let seq = 0;
    const c2 = await render(
      <AgentViewerGrantsPageClient
        gateway={{
          list: () => {
            seq += 1;
            if (seq === 1) return Promise.resolve(sampleData);
            if (seq === 2) return slow1.promise;
            return slow2.promise;
          },
          grant: async () => ({
            status: "granted" as const,
            granteeEmail: "viewer@example.test",
            granteeActorId: "viewer-1",
            accountAlias: "ibkr-paper",
            environment: "paper" as const,
            validFrom: "2026-12-01T14:00:00.000Z",
            expiresAt: "2026-12-02T14:00:00.000Z",
            grants: [],
          }),
          revoke: vi.fn(),
        }}
      />
    );
    const form2 = c2.querySelector<HTMLFormElement>(
      'form[aria-label="Grant read-only agent viewer scope"]'
    );
    await act(async () => {
      form2?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      form2?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    await act(async () => {
      slow1.resolve(sampleData);
      slow2.resolve(sampleData);
    });

    const failSlow1 = deferred<VertexViewerGrantsListOutput>();
    const failSlow2 = deferred<VertexViewerGrantsListOutput>();
    let seqFail = 0;
    const c3 = await render(
      <AgentViewerGrantsPageClient
        gateway={{
          list: () => {
            seqFail += 1;
            if (seqFail === 1) return Promise.resolve(sampleData);
            if (seqFail === 2) return failSlow1.promise;
            return failSlow2.promise;
          },
          grant: async () => ({
            status: "granted" as const,
            granteeEmail: "viewer@example.test",
            granteeActorId: "viewer-1",
            accountAlias: "ibkr-paper",
            environment: "paper" as const,
            validFrom: "2026-12-01T14:00:00.000Z",
            expiresAt: "2026-12-02T14:00:00.000Z",
            grants: [],
          }),
          revoke: vi.fn(),
        }}
      />
    );
    const form3 = c3.querySelector<HTMLFormElement>(
      'form[aria-label="Grant read-only agent viewer scope"]'
    );
    await act(async () => {
      form3?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      form3?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    await act(async () => {
      failSlow1.reject({ code: "SERVICE_UNAVAILABLE" });
      failSlow2.resolve(sampleData);
    });
    expect(c3.textContent).toContain("viewer@example.test");
    // Default gateway branch (no injected gateway)
    const prevFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ json: sampleData }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
    ) as typeof fetch;
    try {
      const c3 = await render(<AgentViewerGrantsPageClient />);
      expect(c3.textContent).toContain("viewer@example.test");
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
