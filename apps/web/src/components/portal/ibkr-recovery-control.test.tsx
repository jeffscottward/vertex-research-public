// @vitest-environment jsdom
import type {
  IbkrRecoveryRequest,
  IbkrRecoveryStatusOutput,
} from "@darkfactory/api";
import { RECOVERY_CONFIRMATION } from "@darkfactory/shared/vertex";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AccountGlance } from "./account-glance.tsx";
import type { IbkrRecoveryGateway } from "./ibkr-recovery-client.ts";
import {
  createBrowserIbkrRecoveryGateway,
  createIbkrRecoveryGateway,
} from "./ibkr-recovery-client.ts";
import {
  loginStateNotReadText,
  pollIntervalMs,
  RECENT_RESULT_MS,
  recoveryView,
} from "./ibkr-recovery-model.ts";
import { fixtureSnapshot } from "./portfolio-monitor-fixture.ts";
import { clock, sinceClock } from "./portfolio-monitor-model.ts";

const testGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const previousAct = testGlobal.IS_REACT_ACT_ENVIRONMENT;
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  if (previousAct === undefined) delete testGlobal.IS_REACT_ACT_ENVIRONMENT;
  else testGlobal.IS_REACT_ACT_ENVIRONMENT = previousAct;
});

const memory = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: {
    clear: () => memory.clear(),
    getItem: (name: string) => memory.get(name) ?? null,
    key: (index: number) => [...memory.keys()][index] ?? null,
    removeItem: (name: string) => memory.delete(name),
    setItem: (name: string, value: string) => memory.set(name, String(value)),
  },
});

const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  memory.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const flush = async () => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
};

const mount = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(element);
    await flush();
  });
  return container;
};

const run = (action: () => void) =>
  act(async () => {
    action();
    await flush();
  });

const NOW = Date.parse("2026-10-28T15:00:00.000Z");

const request = (
  overrides: Partial<IbkrRecoveryRequest> = {}
): IbkrRecoveryRequest => ({
  detail: "",
  finishedAt: null,
  recheck: null,
  recheckAt: null,
  requestedAt: "2026-10-28T14:58:00Z",
  requestedByYou: true,
  requestId: "req-00000001",
  scriptRunning: true,
  state: "waiting-for-approval",
  updatedAt: "2026-10-28T14:58:30Z",
  ...overrides,
});

const status = (
  overrides: Partial<IbkrRecoveryStatusOutput> = {}
): IbkrRecoveryStatusOutput => ({
  canRequest: true,
  checkedAt: "2026-10-28T15:00:00.000Z",
  cooldownUntil: null,
  gateway: {
    feedsMissing: false,
    loginState: "logged-out",
    needsLogin: true,
    reason: "2fa-timeout",
    since: "2026-10-28T14:50:00Z",
  },
  request: null,
  ...overrides,
});

const loggedIn = status({
  canRequest: false,
  gateway: {
    feedsMissing: false,
    loginState: "logged-in",
    needsLogin: false,
    reason: "logged-in",
    since: "2026-10-28T14:00:00Z",
  },
});

type Result =
  | IbkrRecoveryStatusOutput
  | Readonly<{ code: string; message: string }>;

const gatewayOf = (...results: Result[]) => {
  let call = 0;
  const statusFn = vi.fn(async () => {
    const result = results[Math.min(call, results.length - 1)];
    call += 1;
    if (result === undefined || !("gateway" in result)) throw result;
    return result;
  });
  const requestFn = vi.fn(async () => ({
    outcome: "started" as const,
    request: request({ state: "requested" }),
  }));
  return {
    request: requestFn,
    status: statusFn,
  } satisfies IbkrRecoveryGateway;
};

const portfolio = () => ({ snapshot: vi.fn(async () => fixtureSnapshot()) });

const monitor = (gateway: IbkrRecoveryGateway, configured = true) => (
  <AccountGlance gateway={portfolio()} recovery={{ configured, gateway }} />
);

const sendButton = () =>
  document.querySelector<HTMLButtonElement>("[data-ibkr-recovery-button]");

const buttonNamed = (label: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === label
  );
  if (found === undefined) throw new Error(`Missing button ${label}`);
  return found;
};

const text = () => document.body.textContent ?? "";

describe("recoveryView", () => {
  it("shows the button only for logged-out and stopped gateways", () => {
    for (const loginState of [
      "logged-in",
      "awaiting-2fa",
      "starting",
    ] as const) {
      const view = recoveryView(
        status({
          canRequest: false,
          gateway: {
            feedsMissing: false,
            loginState,
            needsLogin: false,
            reason: "x",
            since: null,
          },
        }),
        NOW
      );
      expect(view.button).toBeNull();
      expect(view.badge === null).toBe(loginState !== "awaiting-2fa");
    }
    expect(recoveryView(status(), NOW)).toMatchObject({
      badge: { label: "IBKR login: logged out", tone: "destructive" },
      button: { enabled: true, hint: null },
      progress: null,
    });
    const stopped = (reason: string) =>
      recoveryView(
        status({
          gateway: {
            feedsMissing: false,
            loginState: "stopped",
            needsLogin: true,
            reason,
            since: null,
          },
        }),
        NOW
      );
    expect(stopped("container-not-running")).toMatchObject({
      badge: { label: "IBKR login: gateway stopped", tone: "destructive" },
      button: { enabled: true, hint: null },
    });
    // No gateway container at all (card vertex-recovery-stopped-vs-missing): other words, same gate.
    return expect(stopped("container-missing")).toMatchObject({
      badge: {
        label: "IBKR login: gateway container missing",
        tone: "destructive",
      },
      button: { enabled: true, hint: null },
    });
  });

  it("names the two undecided login states with since, last known and the next step", () => {
    const undecided = (gateway: Partial<IbkrRecoveryStatusOutput["gateway"]>) =>
      recoveryView(
        status({
          canRequest: false,
          gateway: {
            feedsMissing: false,
            loginState: "gateway-unreadable",
            needsLogin: false,
            reason: "docker-error",
            since: "2026-10-28T14:45:00Z",
            ...gateway,
          },
        }),
        NOW
      );
    const unreadable = undecided({
      lastKnown: {
        at: "2026-10-28T14:40:00Z",
        since: "2026-10-28T14:00:00Z",
        state: "logged-in",
      },
    });
    expect(unreadable.button).toBeNull();
    expect(unreadable.badge).toEqual({
      label: `IBKR login state not readable since ${clock("2026-10-28T14:45:00Z")} (docker error) · last known: logged in at ${clock("2026-10-28T14:40:00Z")} · checking again`,
      tone: "warning",
    });
    expect(
      undecided({ lastKnown: null, reason: "ambiguous-container" }).badge?.label
    ).toBe(
      `IBKR login state not readable since ${clock("2026-10-28T14:45:00Z")} (more than one gateway container) · no earlier state since the recovery service started · checking again`
    );
    const noEvidence = (
      lastKnown: IbkrRecoveryStatusOutput["gateway"]["lastKnown"]
    ) =>
      undecided({
        lastKnown,
        loginState: "no-login-evidence",
        reason: "no-login-event",
        since: "2026-10-28T08:00:00Z",
      }).badge?.label;
    expect(noEvidence(undefined)).toBe(
      `IBKR login: no login line in the gateway log (gateway running since ${clock("2026-10-28T08:00:00Z")}) · no login seen since the recovery service started · checking again`
    );
    expect(
      noEvidence({
        at: "2026-10-28T07:59:00Z",
        since: "2026-10-28T07:30:00Z",
        state: "logged-in",
      })
    ).toBe(
      `IBKR login: no login line in the gateway log (gateway running since ${clock("2026-10-28T08:00:00Z")}) · last confirmed login ${clock("2026-10-28T07:30:00Z")} · checking again`
    );
    expect(
      undecided({
        lastKnown: null,
        loginState: "no-login-evidence",
        reason: "log-window",
        since: "2026-10-26T15:00:00Z",
      }).badge?.label
    ).toBe(
      `IBKR login: no login line in the gateway log read from ${clock("2026-10-26T15:00:00Z")} · no login seen since the recovery service started · checking again`
    );
    expect(undecided({ lastKnown: null, since: null }).badge?.label).toBe(
      "IBKR login state not readable since a time not reported (docker error) · no earlier state since the recovery service started · checking again"
    );
    return expect(
      noEvidence({
        at: "2026-10-28T07:59:00Z",
        since: null,
        state: "logged-in",
      })
    ).toContain(`last confirmed login ${clock("2026-10-28T07:59:00Z")}`);
  });

  it("shows the button for a logged-in gateway with missing account feeds", () => {
    const feeds = (loginState: "logged-in" | "awaiting-2fa") =>
      recoveryView(
        status({
          gateway: {
            feedsMissing: true,
            loginState,
            needsLogin: false,
            reason: "x",
            since: null,
          },
        }),
        NOW
      );
    expect(feeds("logged-in")).toMatchObject({
      badge: { label: "IBKR account feeds missing", tone: "destructive" },
      button: { enabled: true, hint: null },
    });
    return expect(feeds("awaiting-2fa").button).toBeNull();
  });

  it("shows the scheduled re-check and keeps a failed re-check visible", () => {
    expect(
      recoveryView(
        status({ request: request({ recheckAt: "2026-10-28T15:13:00Z" }) }),
        NOW
      ).progress?.recheck
    ).toMatch(/^Auth re-check at \d\d:\d\d:\d\d$/);
    const failed = request({
      finishedAt: "2026-10-28T14:00:00Z",
      recheck: {
        at: "2026-10-28T14:13:00Z",
        detail: "not authenticated (login logged-out, account feeds missing)",
        ok: false,
      },
      recheckAt: "2026-10-28T14:13:00Z",
      scriptRunning: false,
      state: "timed-out",
    });
    const late = Date.parse("2026-10-28T14:00:00Z") + RECENT_RESULT_MS + 1;
    expect(
      recoveryView(status({ request: failed }), late).progress?.recheck
    ).toMatch(
      /^Re-check at .+: not authenticated \(login logged-out, account feeds missing\)$/
    );
    return expect(
      recoveryView(
        status({
          request: {
            ...failed,
            recheck: { at: "2026-10-28T14:13:00Z", detail: "ok", ok: true },
          },
        }),
        late
      ).progress
    ).toBeNull();
  });

  it("explains a disabled button", () => {
    expect(
      recoveryView(
        status({ canRequest: false, cooldownUntil: "2026-10-28T15:10:00Z" }),
        NOW
      ).button?.hint
    ).toMatch(/^Next request possible at \d\d:\d\d:\d\d\.$/);
    expect(
      recoveryView(status({ canRequest: false, request: request() }), NOW)
        .button?.hint
    ).toBe("A 2FA request is in progress.");
    return expect(
      recoveryView(status({ canRequest: false }), NOW).button?.hint
    ).toBeNull();
  });

  it("describes each request state and hides old results", () => {
    const labels = (
      [
        ["requested", "2FA request sent to the VPS"],
        ["waiting-for-approval", "Waiting for approval on your phone"],
        ["verifying", "Login completed; checking the account snapshot"],
        ["logged-in", "Logged in; account snapshot OK"],
        ["timed-out", "Timed out; no approval was received"],
        ["failed", "Failed"],
      ] as const
    ).map(([state, label]) => {
      const view = recoveryView(
        status({ request: request({ detail: "detail text", state }) }),
        NOW
      );
      expect(view.progress?.label).toBe(label);
      return view.progress?.detail;
    });
    expect(labels).toEqual([
      null,
      "detail text",
      "detail text",
      null,
      "detail text",
      "detail text",
    ]);
    const finished = request({
      detail: " ",
      finishedAt: "2026-10-28T14:59:00Z",
      requestedByYou: false,
      scriptRunning: false,
      state: "failed",
    });
    const recent = recoveryView(status({ request: finished }), NOW).progress;
    expect(recent?.detail).toBeNull();
    expect(recent?.active).toBe(false);
    expect(recent?.meta).toMatch(
      /^Requested by another operator at .+ · finished .+$/
    );
    return expect(
      recoveryView(
        status({ request: finished }),
        Date.parse("2026-10-28T14:59:00Z") + RECENT_RESULT_MS + 1
      ).progress
    ).toBeNull();
  });

  it("polls faster while a request moves", () => {
    expect(pollIntervalMs(null)).toBe(15_000);
    expect(pollIntervalMs(status({ request: request() }))).toBe(3000);
    return expect(
      pollIntervalMs(
        status({
          request: request({
            finishedAt: "2026-10-28T14:59:00Z",
            scriptRunning: false,
            state: "logged-in",
          }),
        })
      )
    ).toBe(15_000);
  });
});

describe("loginStateNotReadText", () => {
  const nowMs = Date.parse("2026-10-28T15:01:00.000Z");
  const failure = {
    code: "UNAVAILABLE",
    message: "no answer",
    sinceMs: nowMs - 30_000,
  };
  const lead = `IBKR login state not read since ${sinceClock(nowMs - 30_000, nowMs)} (UNAVAILABLE: no answer)`;
  const checked = sinceClock("2026-10-28T15:00:00.000Z", nowMs);
  const withLogin = (
    loginState: IbkrRecoveryStatusOutput["gateway"]["loginState"],
    feedsMissing = false
  ) =>
    status({
      gateway: {
        feedsMissing,
        loginState,
        needsLogin: false,
        reason: "x",
        since: null,
      },
    });

  it("names the failure, since when and the next try when no state was read", () =>
    expect(loginStateNotReadText({ failure, nowMs, status: null })).toBe(
      `${lead} · no login state read yet · retrying every 15 s`
    ));

  it("names the last known state and when the server checked it", () =>
    expect(loginStateNotReadText({ failure, nowMs, status: status() })).toBe(
      `${lead} · last known: logged out, checked ${checked} · retrying every 15 s`
    ));

  it("names missing account feeds only for a logged-in gateway", () => {
    expect(
      loginStateNotReadText({
        failure,
        nowMs,
        status: withLogin("logged-in", true),
      })
    ).toContain(
      `last known: logged in, account feeds missing, checked ${checked}`
    );
    return expect(
      loginStateNotReadText({
        failure,
        nowMs,
        status: withLogin("stopped", true),
      })
    ).toContain(`last known: gateway stopped, checked ${checked}`);
  });

  it("leaves out the check time when it is not a time", () =>
    expect(
      loginStateNotReadText({
        failure,
        nowMs,
        status: status({ checkedAt: "not a time" }),
      })
    ).toBe(`${lead} · last known: logged out · retrying every 15 s`));

  it("names every other login state", () => {
    for (const [loginState, name] of [
      ["awaiting-2fa", "waiting for 2FA approval"],
      ["logged-in", "logged in"],
      ["starting", "gateway starting"],
    ] as const)
      expect(
        loginStateNotReadText({ failure, nowMs, status: withLogin(loginState) })
      ).toContain(`last known: ${name}, checked ${checked}`);
  });

  // Card vertex-recovery-stopped-vs-missing: no gateway container at all.
  it("names a missing gateway container", () =>
    expect(
      loginStateNotReadText({
        failure,
        nowMs,
        status: status({
          gateway: {
            feedsMissing: false,
            loginState: "stopped",
            needsLogin: true,
            reason: "container-missing",
            since: null,
          },
        }),
      })
    ).toContain(`last known: gateway container missing, checked ${checked}`));
});

describe("IbkrRecoveryControl in the Mission control account card", () => {
  it("sends nothing and shows nothing when not configured", async () => {
    const gateway = gatewayOf(status());
    await mount(monitor(gateway, false));
    expect(gateway.status).not.toHaveBeenCalled();
    return expect(sendButton()).toBeNull();
  });

  it("renders the auth re-check line", async () => {
    await mount(
      monitor(
        gatewayOf(
          status({
            canRequest: false,
            request: request({ recheckAt: "2026-10-28T15:13:00Z" }),
          })
        )
      )
    );
    return expect(
      document.querySelector("[data-ibkr-recovery-recheck]")?.textContent
    ).toMatch(/^Auth re-check at /);
  });

  it("hides the button while the gateway is logged in", async () => {
    const gateway = gatewayOf(loggedIn);
    await mount(monitor(gateway));
    expect(gateway.status).toHaveBeenCalledOnce();
    expect(sendButton()).toBeNull();
    return expect(text()).not.toContain("IBKR login:");
  });

  it("warns that a feeds-missing request restarts a logged-in gateway", async () => {
    const feeds = status({
      gateway: {
        feedsMissing: true,
        loginState: "logged-in",
        needsLogin: false,
        reason: "logged-in",
        since: null,
      },
    });
    await mount(monitor(gatewayOf(feeds)));
    await run(() => sendButton()?.click());
    return expect(
      document.querySelector("[data-ibkr-recovery-feeds-warning]")?.textContent
    ).toContain("ends the current session");
  });

  it("asks for the recovery statement before it sends one request", async () => {
    const gateway = gatewayOf(
      status(),
      status({ canRequest: false, request: request({ state: "requested" }) })
    );
    await mount(monitor(gateway));
    expect(text()).toContain("IBKR login: logged out");
    const send = sendButton();
    expect(send?.textContent).toContain("Send IBKR 2FA request");
    await run(() => send?.click());
    const dialog = document.querySelector("[role=alertdialog]");
    expect(dialog?.textContent).toContain(RECOVERY_CONFIRMATION);
    expect(
      document.querySelector("[data-ibkr-recovery-feeds-warning]")
    ).toBeNull();
    expect(
      document.querySelector("[data-recovery-statement]")?.textContent
    ).toBe(RECOVERY_CONFIRMATION);
    expect(document.activeElement?.textContent).toBe("Confirm and send");
    expect(gateway.request).not.toHaveBeenCalled();
    await run(() => buttonNamed("Confirm and send").click());
    expect(gateway.request).toHaveBeenCalledOnce();
    expect(document.querySelector("[role=alertdialog]")).toBeNull();
    expect(document.activeElement?.getAttribute("role")).toBe("status");
    expect(
      document.querySelector("[data-ibkr-recovery-state]")?.textContent
    ).toContain("2FA request sent to the VPS");
    return expect(sendButton()?.disabled).toBe(true);
  });

  it("closes the dialog with Cancel or Escape and returns focus", async () => {
    const gateway = gatewayOf(status());
    await mount(monitor(gateway));
    await run(() => sendButton()?.click());
    await run(() => buttonNamed("Cancel").click());
    expect(document.querySelector("[role=alertdialog]")).toBeNull();
    expect(document.activeElement).toBe(sendButton());
    await run(() => sendButton()?.click());
    const dialog = document.querySelector("[role=alertdialog]");
    await run(() =>
      dialog?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })
      )
    );
    expect(document.querySelector("[role=alertdialog]")).not.toBeNull();
    await run(() =>
      dialog?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
      )
    );
    expect(document.querySelector("[role=alertdialog]")).toBeNull();
    return expect(gateway.request).not.toHaveBeenCalled();
  });

  it("keeps the dialog open and shows the reason when the server refuses", async () => {
    const gateway = gatewayOf(status());
    gateway.request.mockRejectedValueOnce({
      code: "RATE_LIMITED",
      message: "IBKR 2FA requests are limited to one per 15 minutes",
    });
    await mount(monitor(gateway));
    await run(() => sendButton()?.click());
    await run(() => buttonNamed("Confirm and send").click());
    expect(
      document.querySelector("[role=alertdialog] [role=alert]")?.textContent
    ).toBe(
      "The request was not sent (RATE_LIMITED: IBKR 2FA requests are limited to one per 15 minutes)."
    );
    return expect(document.querySelector("[role=alertdialog]")).not.toBeNull();
  });

  it("says the outcome is unknown when the VPS did not answer", async () => {
    const gateway = gatewayOf(status());
    gateway.request.mockRejectedValueOnce({
      code: "UNAVAILABLE",
      message: "IBKR recovery request timed out",
    });
    await mount(monitor(gateway));
    await run(() => sendButton()?.click());
    await run(() => buttonNamed("Confirm and send").click());
    return expect(
      document.querySelector("[role=alertdialog] [role=alert]")?.textContent
    ).toBe(
      "No answer from the VPS (UNAVAILABLE: IBKR recovery request timed out). The request may have been sent; check the progress below."
    );
  });

  it("disables the button during the cooldown and explains why", async () => {
    const gateway = gatewayOf(
      status({ canRequest: false, cooldownUntil: "2026-10-28T15:10:00Z" })
    );
    await mount(monitor(gateway));
    expect(sendButton()?.disabled).toBe(true);
    expect(sendButton()?.getAttribute("aria-describedby")).toBe(
      "ibkr-recovery-hint"
    );
    return expect(
      document.getElementById("ibkr-recovery-hint")?.textContent
    ).toMatch(/^Next request possible at /);
  });

  it("hides itself for operators-only failures and stops polling", async () => {
    vi.useFakeTimers();
    const gateway = gatewayOf({ code: "FORBIDDEN", message: "Forbidden" });
    await mount(monitor(gateway));
    expect(document.querySelector("[data-ibkr-recovery]")).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await flush();
    });
    return expect(gateway.status).toHaveBeenCalledOnce();
  });

  it("reports a login state that was never read and polls again", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T15:00:35.000Z"));
    const gateway = gatewayOf(
      { code: "UNAVAILABLE", message: "IBKR recovery service unavailable" },
      status({ canRequest: false, request: request() }),
      status({
        canRequest: false,
        request: request({ detail: "IBC reported login", state: "verifying" }),
      })
    );
    await mount(monitor(gateway));
    expect(
      document.querySelector("[data-ibkr-recovery-failure]")?.textContent
    ).toBe(
      `IBKR login state not read since ${sinceClock(Date.now(), Date.now())} (UNAVAILABLE: IBKR recovery service unavailable) · no login state read yet · retrying every 15 s`
    );
    // On first-poll failure, the operator still sees an unavailable badge and a Retry button.
    expect(
      document.querySelector('[data-ibkr-login="not-read"]')?.textContent
    ).toContain("IBKR 2FA status not read");
    expect(
      document.querySelector('[data-ibkr-recovery-retry="true"]')
    ).not.toBeNull();
    expect(document.querySelector("[data-ibkr-recovery]")).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(15_000);
      await flush();
    });
    expect(document.querySelector("[data-ibkr-recovery-failure]")).toBeNull();
    expect(
      document.querySelector("[data-ibkr-recovery-state]")?.textContent
    ).toContain("Waiting for approval on your phone");
    await act(async () => {
      vi.advanceTimersByTime(3000);
      await flush();
    });
    expect(
      document.querySelector("[data-ibkr-recovery-state]")?.textContent
    ).toContain("Login completed; checking the account snapshot");
    expect(text()).toContain("IBC reported login");
    return expect(gateway.status).toHaveBeenCalledTimes(3);
  });

  it("keeps the first failure time and marks the old state as last known", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T15:00:35.000Z"));
    const waiting = status({ canRequest: false, request: request() });
    const gateway = gatewayOf(
      waiting,
      { code: "UNAVAILABLE", message: "no answer" },
      { code: "UPSTREAM_ERROR", message: "slow" },
      waiting
    );
    const badge = () =>
      document.querySelector("[data-ibkr-login]")?.textContent;
    const progress = () =>
      document.querySelector("[data-ibkr-recovery-state] p")?.textContent;
    const line = () => document.querySelector("[data-ibkr-recovery-failure]");
    await mount(monitor(gateway));
    expect(badge()).toBe("Status:IBKR login: logged out");
    expect(progress()).toBe("Waiting for approval on your phone");
    expect(line()).toBeNull();
    // The request is active, so the second poll runs after 3 s; it fails.
    await act(async () => {
      vi.advanceTimersByTime(3000);
      await flush();
    });
    const firstFailMs = Date.parse("2026-10-28T15:00:38.000Z");
    const checked = sinceClock("2026-10-28T15:00:00.000Z", Date.now());
    expect(line()?.textContent).toBe(
      `IBKR login state not read since ${sinceClock(firstFailMs, Date.now())} (UNAVAILABLE: no answer) · last known: logged out, checked ${checked} · retrying every 15 s`
    );
    expect(
      document.querySelector("[data-ibkr-recovery]")?.firstElementChild
    ).toBe(line());
    expect(badge()).toBe("Status:IBKR login: logged out (last known)");
    expect(progress()).toBe("Waiting for approval on your phone (last known)");
    // The next failed poll runs in a later minute: the since time stays at the first failure.
    vi.setSystemTime(new Date("2026-10-28T15:02:00.000Z"));
    await act(async () => {
      vi.advanceTimersByTime(15_000);
      await flush();
    });
    expect(sinceClock(firstFailMs, Date.now())).not.toBe(
      sinceClock(Date.now(), Date.now())
    );
    expect(line()?.textContent).toBe(
      `IBKR login state not read since ${sinceClock(firstFailMs, Date.now())} (UPSTREAM_ERROR: slow) · last known: logged out, checked ${checked} · retrying every 15 s`
    );
    // A successful poll ends the run: the line and the marks go away.
    await act(async () => {
      vi.advanceTimersByTime(15_000);
      await flush();
    });
    expect(line()).toBeNull();
    expect(badge()).toBe("Status:IBKR login: logged out");
    expect(progress()).toBe("Waiting for approval on your phone");
    return expect(gateway.status).toHaveBeenCalledTimes(4);
  });

  it("keeps the first failure time and the button state when a sent request restarts the polling", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T15:00:35.000Z"));
    const gateway = gatewayOf(status(), {
      code: "UNAVAILABLE",
      message: "no answer",
    });
    await mount(monitor(gateway));
    expect(sendButton()?.disabled).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(15_000);
      await flush();
    });
    const firstFailMs = Date.parse("2026-10-28T15:00:50.000Z");
    const line = () =>
      document.querySelector("[data-ibkr-recovery-failure]")?.textContent;
    expect(line()).toContain(
      `not read since ${sinceClock(firstFailMs, Date.now())} (UNAVAILABLE: no answer)`
    );
    // The old state is marked, and the button stays as the last read state set it.
    expect(document.querySelector("[data-ibkr-login]")?.textContent).toBe(
      "Status:IBKR login: logged out (last known)"
    );
    expect(sendButton()?.disabled).toBe(false);
    // Sending a request restarts the polling in a later minute; the next poll fails again.
    vi.setSystemTime(new Date("2026-10-28T15:02:00.000Z"));
    await run(() => sendButton()?.click());
    await run(() => buttonNamed("Confirm and send").click());
    expect(gateway.request).toHaveBeenCalledOnce();
    expect(gateway.status).toHaveBeenCalledTimes(3);
    expect(sinceClock(firstFailMs, Date.now())).not.toBe(
      sinceClock(Date.now(), Date.now())
    );
    return expect(line()).toContain(
      `not read since ${sinceClock(firstFailMs, Date.now())} (UNAVAILABLE: no answer)`
    );
  });

  it("uses the browser client by default and sends nothing while not configured", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await mount(
      <AccountGlance gateway={portfolio()} recovery={{ configured: false }} />
    );
    expect(sendButton()).toBeNull();
    return expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("ignores answers that arrive after unmount", async () => {
    let answer: ((value: IbkrRecoveryStatusOutput) => void) | undefined;
    let refuse: ((reason: unknown) => void) | undefined;
    const pending = {
      request: vi.fn(),
      status: vi
        .fn<() => Promise<IbkrRecoveryStatusOutput>>()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answer = resolve;
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              refuse = reject;
            })
        ),
    };
    await mount(monitor(pending));
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    await act(async () => {
      answer?.(status());
      await flush();
    });
    await mount(monitor(pending));
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    await act(async () => {
      refuse?.({ code: "UNAVAILABLE", message: "down" });
      await flush();
    });
    return expect(pending.status).toHaveBeenCalledTimes(2);
  });

  it("shows nothing before the first status arrives", async () => {
    const gateway = {
      request: vi.fn(),
      status: vi.fn(
        () => new Promise<IbkrRecoveryStatusOutput>(() => undefined)
      ),
    };
    await mount(monitor(gateway));
    expect(document.querySelector("[data-ibkr-recovery]")).toBeNull();
    return expect(sendButton()).toBeNull();
  });
});

describe("ibkr recovery client", () => {
  it("sends the exact statement through the oRPC client", async () => {
    const statusFn = vi.fn(async () => status());
    const requestFn = vi.fn(async () => ({
      outcome: "started" as const,
      request: request(),
    }));
    const gateway = createIbkrRecoveryGateway({
      ibkrRecovery: { request: requestFn, status: statusFn },
    } as unknown as Parameters<typeof createIbkrRecoveryGateway>[0]);
    await gateway.status();
    await gateway.request();
    expect(statusFn).toHaveBeenCalledWith({});
    return expect(requestFn).toHaveBeenCalledWith({
      confirmation: RECOVERY_CONFIRMATION,
    });
  });

  it("creates the browser client lazily on the page origin", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ json: status() }));
    const gateway = createBrowserIbkrRecoveryGateway();
    expect(fetchSpy).not.toHaveBeenCalled();
    await gateway.status().catch(() => undefined);
    await gateway.request().catch(() => undefined);
    return expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
