// @vitest-environment jsdom

import { BAR_REPLAY_IDLE, type BarReplayState } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BarReplayControls } from "./bar-replay.tsx";

describe("BarReplayControls", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders a 44px-compliant start button when idle", () => {
    const dispatch = vi.fn();
    act(() => {
      root.render(
        <BarReplayControls
          dispatch={dispatch}
          label=""
          state={BAR_REPLAY_IDLE}
          total={10}
        />
      );
    });
    const start = container.querySelector<HTMLButtonElement>("button");
    expect(start?.textContent).toBe("Start bar replay");
    expect(start?.className).toContain("min-h-11");
    act(() => start?.click());
    expect(dispatch).toHaveBeenCalledWith({ total: 10, type: "start" });
  });

  it("steps back and forward with [ and ] keys, pauses playback, and ignores editable inputs", () => {
    const dispatch = vi.fn();
    const activePlaying: BarReplayState = {
      active: true,
      index: 3,
      playing: true,
      speed: 1,
      total: 10,
    };
    act(() => {
      root.render(
        <BarReplayControls
          dispatch={dispatch}
          label="2026-08-14T14:30:00Z"
          state={activePlaying}
          total={10}
        />
      );
    });

    expect(container.textContent).toContain("[ / ] to step");

    // [ pauses playback and steps back.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "[" }));
    });
    expect(dispatch).toHaveBeenNthCalledWith(1, { type: "pause" });
    expect(dispatch).toHaveBeenNthCalledWith(2, { by: -1, type: "step" });

    // ] pauses playback and steps forward.
    dispatch.mockClear();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "]" }));
    });
    expect(dispatch).toHaveBeenNthCalledWith(1, { type: "pause" });
    expect(dispatch).toHaveBeenNthCalledWith(2, { by: 1, type: "step" });

    // Modifier keys or typing inside an input are ignored.
    dispatch.mockClear();
    const input = document.createElement("input");
    container.append(input);
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "]" })
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { ctrlKey: true, key: "]" })
      );
    });
    expect(dispatch).not.toHaveBeenCalled();

    // Boundary checks: at index 0 "[" does not dispatch; at total-1 "]" does not dispatch.
    act(() => {
      root.render(
        <BarReplayControls
          dispatch={dispatch}
          label="2026-08-14T14:30:00Z"
          state={{ active: true, index: 0, playing: false, speed: 1, total: 2 }}
          total={2}
        />
      );
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "[" }));
    });
    expect(dispatch).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "]" }));
    });
    expect(dispatch).toHaveBeenCalledWith({ by: 1, type: "step" });

    // Stepping back when paused does not emit a redundant pause action.
    dispatch.mockClear();
    act(() => {
      root.render(
        <BarReplayControls
          dispatch={dispatch}
          label="2026-08-14T14:30:00Z"
          state={{ active: true, index: 1, playing: false, speed: 1, total: 2 }}
          total={2}
        />
      );
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "[" }));
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ by: -1, type: "step" });
  });
});
