// @vitest-environment jsdom
import { title as headTitle } from "@effect/ui/Head";
import { component } from "@effect/ui/html/Html";
import { TaggedEnum } from "@effect/ui/UiSchema";
import { Button } from "@effect/ui-kit";
import { String as SchemaString, Struct } from "effect/Schema";
import { act, type ReactNode, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createBrowserIslandMounter } from "./browser-mounter.ts";
import {
  EffectUiIsland,
  type EffectUiIslandMounter,
  type EffectUiMountedRoot,
} from "./react-island.tsx";

const CounterPropsSchema = Struct({
  label: SchemaString,
});
type CounterProps = typeof CounterPropsSchema.Type;

const CounterMessage = TaggedEnum({
  Pressed: {},
});

const CounterEvents = TaggedEnum({
  Activated: { label: SchemaString },
});
type CounterEvent = typeof CounterEvents.Type;

const CounterProbe = component({
  events: CounterEvents,
  message: CounterMessage,
  model: Struct({}),
  name: "CounterProbe",
  props: CounterPropsSchema,
}).make({
  head: ({ props }) => [headTitle(`Probe: ${props.label}`)],
  init: () => ({}),
  update: {
    Pressed: ($) => $.emit(CounterEvents.Activated({ label: $.props.label })),
  },
  view: (h) =>
    Button(h, { onPress: CounterMessage.Pressed() })
      .attr("data-probe-btn", "")
      .children(h.props.label),
});

const mountCounterProbe = createBrowserIslandMounter(CounterProbe);

const flushMicrotasks = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

const renderNode = async (node: ReactNode): Promise<HTMLDivElement> => {
  if (host === null) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => {
    root?.render(node);
  });
  await flushMicrotasks();
  return host;
};

afterEach(async () => {
  if (root !== null) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
});

describe("EffectUiIsland + createBrowserIslandMounter", () => {
  it("mounts a real @effect/ui component with head:false, syncs setProps, forwards onEmit, and disposes on unmount", async () => {
    document.title = "Host Page Title";
    const emitted: CounterEvent[] = [];
    const load = vi.fn(async () => mountCounterProbe);

    const container = await renderNode(
      <EffectUiIsland
        className="island-wrap"
        fallback={<div data-fallback="">Loading probe</div>}
        load={load}
        name="counter-probe"
        onEmit={(event) => {
          emitted.push(event);
        }}
        props={{ label: "Initial" }}
      />
    );

    expect(
      container
        .querySelector('[data-effect-ui-island="counter-probe"]')
        ?.getAttribute("data-effect-ui-state")
    ).toBe("mounted");
    expect(container.querySelector("[data-fallback]")).toBeNull();
    expect(document.title).toBe("Host Page Title");

    const button =
      container.querySelector<HTMLButtonElement>("[data-probe-btn]");
    expect(button?.textContent).toBe("Initial");

    await act(async () => {
      button?.click();
    });
    await flushMicrotasks();
    expect(emitted).toEqual([{ _tag: "Activated", label: "Initial" }]);

    // Update props in-place without remounting (same DOM button reference).
    await renderNode(
      <EffectUiIsland
        className="island-wrap"
        fallback={<div data-fallback="">Loading probe</div>}
        load={load}
        name="counter-probe"
        onEmit={(event) => {
          emitted.push(event);
        }}
        props={{ label: "Updated" }}
      />
    );

    expect(load).toHaveBeenCalledTimes(1);
    expect(button?.isConnected).toBe(true);
    expect(button?.textContent).toBe("Updated");

    await act(async () => {
      button?.click();
    });
    await flushMicrotasks();
    expect(emitted).toEqual([
      { _tag: "Activated", label: "Initial" },
      { _tag: "Activated", label: "Updated" },
    ]);
  });

  it("isolates mounts cleanly under React 19 StrictMode double-effect execution", async () => {
    const load = vi.fn(async () => mountCounterProbe);
    const container = await renderNode(
      <StrictMode>
        <EffectUiIsland
          fallback={<div data-fallback="">Loading</div>}
          load={load}
          name="strict-probe"
          onEmit={() => undefined}
          props={{ label: "Strict" }}
        />
      </StrictMode>
    );

    const buttons = container.querySelectorAll("[data-probe-btn]");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toBe("Strict");
  });

  it("cancels cleanly if unmounted while load() is still pending", async () => {
    let resolveLoad:
      | ((mounter: EffectUiIslandMounter<CounterProps, CounterEvent>) => void)
      | undefined;
    const mounterSpy =
      vi.fn<EffectUiIslandMounter<CounterProps, CounterEvent>>();
    const load = () =>
      new Promise<EffectUiIslandMounter<CounterProps, CounterEvent>>(
        (resolve) => {
          resolveLoad = resolve;
        }
      );

    const container = await renderNode(
      <EffectUiIsland
        fallback={<div data-fallback="">Loading</div>}
        load={load}
        name="cancel-load"
        onEmit={() => undefined}
        props={{ label: "Pending" }}
      />
    );

    expect(container.querySelector("[data-fallback]")).not.toBeNull();

    await act(async () => {
      root?.unmount();
    });
    root = null;

    resolveLoad?.(mounterSpy);
    await flushMicrotasks();
    expect(mounterSpy).not.toHaveBeenCalled();
  });

  it("disposes immediately if unmounted while mounter() is in flight", async () => {
    const dispose = vi.fn();
    const setProps = vi.fn();
    let resolveMount:
      | ((mounted: EffectUiMountedRoot<CounterProps>) => void)
      | undefined;

    const load =
      async (): Promise<EffectUiIslandMounter<CounterProps, CounterEvent>> =>
      () =>
        new Promise<EffectUiMountedRoot<CounterProps>>((resolve) => {
          resolveMount = resolve;
        });

    await renderNode(
      <EffectUiIsland
        fallback={<div data-fallback="">Loading</div>}
        load={load}
        name="cancel-mount"
        onEmit={() => undefined}
        props={{ label: "Mounting" }}
      />
    );

    await act(async () => {
      root?.unmount();
    });
    root = null;

    resolveMount?.({ dispose, setProps });
    await flushMicrotasks();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(setProps).not.toHaveBeenCalled();
  });

  it("reconciles in-flight prop changes immediately when mounter() resolves", async () => {
    const dispose = vi.fn();
    const setProps = vi.fn();
    let resolveMount:
      | ((mounted: EffectUiMountedRoot<CounterProps>) => void)
      | undefined;

    const load = vi.fn(
      async (): Promise<EffectUiIslandMounter<CounterProps, CounterEvent>> =>
        () =>
          new Promise<EffectUiMountedRoot<CounterProps>>((resolve) => {
            resolveMount = resolve;
          })
    );

    await renderNode(
      <EffectUiIsland
        fallback={<div data-fallback="">Loading</div>}
        load={load}
        name="reconcile-props"
        onEmit={() => undefined}
        props={{ label: "First" }}
      />
    );

    await renderNode(
      <EffectUiIsland
        fallback={<div data-fallback="">Loading</div>}
        load={load}
        name="reconcile-props"
        onEmit={() => undefined}
        props={{ label: "Second" }}
      />
    );

    resolveMount?.({ dispose, setProps });
    await flushMicrotasks();

    expect(setProps).toHaveBeenCalledWith({ label: "Second" });
  });
});
