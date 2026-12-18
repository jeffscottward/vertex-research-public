"use client";

import {
  BAR_REPLAY_IDLE,
  type BarReplayAction,
  type BarReplayState,
  barReplayReducer,
  REPLAY_SPEEDS,
  type ReplaySpeed,
} from "@darkfactory/api";
import { type Dispatch, useEffect, useId, useMemo, useReducer } from "react";

import { TerminalSelect } from "../../components/portal/terminal-controls.tsx";
import { isTypingTarget } from "../../lib/editable-target.ts";
import { CHART_BUTTON } from "./chart-ui.ts";
import type { ChartMarker, DisplayCandle } from "./types.ts";

// Bar-by-bar replay for the charts page: hides bars after the cursor and reveals them one by one.
// One tick per second at 1x; speed multiplies the rate.
const BASE_TICK_MS = 1000;

const useBarReplay = (
  total: number
): readonly [BarReplayState, Dispatch<BarReplayAction>] => {
  const [state, dispatch] = useReducer(barReplayReducer, BAR_REPLAY_IDLE);
  useEffect(() => dispatch({ total, type: "resize" }), [total]);
  useEffect(() => {
    if (!state.playing) return;
    const timer = setInterval(
      () => dispatch({ type: "tick" }),
      BASE_TICK_MS / state.speed
    );
    return () => clearInterval(timer);
  }, [state.playing, state.speed]);
  return [state, dispatch];
};

const NO_CANDLES: readonly DisplayCandle[] = [];

// The candles and markers the chart shows: all of them, or those up to the replay cursor.
export const useBarReplayView = (
  display: Readonly<{ candles: readonly DisplayCandle[] }> | null,
  markers: readonly ChartMarker[]
) => {
  const candles = display?.candles ?? NO_CANDLES;
  const [state, dispatch] = useBarReplay(candles.length);
  const shown = useMemo(
    () => (state.active ? candles.slice(0, state.index + 1) : candles),
    [candles, state.active, state.index]
  );
  const end = shown.at(-1)?.timestamp;
  const shownMarkers = useMemo(
    () =>
      state.active && end !== undefined
        ? markers.filter((marker) => marker.timestamp <= end)
        : markers,
    [markers, state.active, end]
  );
  const label =
    end === undefined ? "" : new Date(end).toISOString().replace(".000Z", "Z");
  return { candles: shown, dispatch, label, markers: shownMarkers, state };
};

export const BarReplayControls = ({
  dispatch,
  label,
  state,
  total,
}: Readonly<{
  dispatch: Dispatch<BarReplayAction>;
  label: string;
  state: BarReplayState;
  total: number;
}>) => {
  const sliderId = useId();
  const speedId = useId();

  // Non-colliding [ / ] stepping shortcuts while replay is active (preserves KLineCharts Shift+Arrow scroll).
  useEffect(() => {
    if (!state.active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        isTypingTarget(event.target)
      )
        return;
      if (event.key === "[" && state.index > 0) {
        event.preventDefault();
        if (state.playing) dispatch({ type: "pause" });
        dispatch({ by: -1, type: "step" });
      } else if (event.key === "]" && state.index < state.total - 1) {
        event.preventDefault();
        if (state.playing) dispatch({ type: "pause" });
        dispatch({ by: 1, type: "step" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dispatch, state.active, state.index, state.playing, state.total]);

  if (!state.active)
    return (
      <section aria-label="Bar replay" className="flex items-center gap-3">
        <button
          className={CHART_BUTTON}
          disabled={total < 2}
          onClick={() => dispatch({ total, type: "start" })}
          type="button"
        >
          Start bar replay
        </button>
      </section>
    );
  return (
    <section
      aria-label="Bar replay"
      className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-muted/30 p-1.5"
    >
      <button
        className={CHART_BUTTON}
        disabled={state.index <= 0}
        onClick={() => dispatch({ by: -1, type: "step" })}
        type="button"
      >
        Step back
      </button>
      {state.playing ? (
        <button
          className={CHART_BUTTON}
          onClick={() => dispatch({ type: "pause" })}
          type="button"
        >
          Pause
        </button>
      ) : (
        <button
          className={CHART_BUTTON}
          disabled={state.index >= state.total - 1}
          onClick={() => dispatch({ type: "play" })}
          type="button"
        >
          Play
        </button>
      )}
      <button
        className={CHART_BUTTON}
        disabled={state.index >= state.total - 1}
        onClick={() => dispatch({ by: 1, type: "step" })}
        type="button"
      >
        Step forward
      </button>
      <label className="sr-only" htmlFor={sliderId}>
        Replay position
      </label>
      <input
        className="min-h-11 min-w-36 flex-1 accent-[var(--vx-viz-gold-accent)] focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-1"
        id={sliderId}
        max={state.total - 1}
        min={0}
        onChange={(event) =>
          dispatch({ index: Number(event.target.value), type: "seek" })
        }
        type="range"
        value={state.index}
      />
      <div className="flex items-center gap-1.5 text-xs">
        <label className="text-muted-foreground" htmlFor={speedId}>
          Speed
        </label>
        <TerminalSelect
          ariaLabel="Speed"
          className="min-w-20"
          id={speedId}
          onChange={(value) =>
            dispatch({
              speed: Number(value) as ReplaySpeed,
              type: "speed",
            })
          }
          options={REPLAY_SPEEDS.map((speed) => ({
            label: `${speed}x`,
            value: String(speed),
          }))}
          size="compact"
          value={String(state.speed)}
        />
      </div>
      <button
        className={CHART_BUTTON}
        onClick={() => dispatch({ type: "stop" })}
        type="button"
      >
        Exit replay
      </button>
      <span aria-live="polite" className="text-muted-foreground text-sm">
        Bar {state.index + 1} of {state.total}: {label}
      </span>
      <span className="font-mono text-muted-foreground text-xs">
        [ / ] to step
      </span>
    </section>
  );
};
