// Bounded immutable undo/redo history for chart drawings (display only).

import type { Drawing } from "./workstation.ts";

export const MAX_DRAWING_HISTORY = 50;

export type DrawingHistory = Readonly<{
  past: readonly (readonly Drawing[])[];
  present: readonly Drawing[];
  future: readonly (readonly Drawing[])[];
}>;

const sameDrawings = (
  left: readonly Drawing[],
  right: readonly Drawing[]
): boolean => {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i] as Drawing;
    const b = right[i] as Drawing;
    if (
      a.id !== b.id ||
      a.tool !== b.tool ||
      a.text !== b.text ||
      a.points.length !== b.points.length
    )
      return false;
    for (let p = 0; p < a.points.length; p += 1) {
      const pa = a.points[p];
      const pb = b.points[p];
      if (pa?.timestamp !== pb?.timestamp || pa?.value !== pb?.value)
        return false;
    }
  }
  return true;
};

export const createDrawingHistory = (
  initial: readonly Drawing[]
): DrawingHistory => ({
  future: [],
  past: [],
  present: initial,
});

export const pushDrawingHistory = (
  history: DrawingHistory,
  next: readonly Drawing[]
): DrawingHistory => {
  if (sameDrawings(history.present, next)) return history;
  const past = [...history.past, history.present].slice(-MAX_DRAWING_HISTORY);
  return { future: [], past, present: next };
};

export const undoDrawingHistory = (history: DrawingHistory): DrawingHistory => {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return {
    future: [history.present, ...history.future].slice(0, MAX_DRAWING_HISTORY),
    past: history.past.slice(0, -1),
    present: previous,
  };
};

export const redoDrawingHistory = (history: DrawingHistory): DrawingHistory => {
  const next = history.future[0];
  if (next === undefined) return history;
  return {
    future: history.future.slice(1),
    past: [...history.past, history.present].slice(-MAX_DRAWING_HISTORY),
    present: next,
  };
};
