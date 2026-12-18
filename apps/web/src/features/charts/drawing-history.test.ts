import { describe, expect, it } from "vitest";
import {
  createDrawingHistory,
  MAX_DRAWING_HISTORY,
  pushDrawingHistory,
  redoDrawingHistory,
  undoDrawingHistory,
} from "./drawing-history.ts";
import type { Drawing } from "./workstation.ts";

const makeLine = (id: string, value: number, text = ""): Drawing => ({
  id,
  points: [{ timestamp: 1000, value }],
  text,
  tool: "level",
});

describe("drawing history", () => {
  it("pushes, undoes, redoes, and truncates future on new edits", () => {
    const d1 = makeLine("a", 100);
    const d2 = makeLine("b", 110);
    const d3 = makeLine("c", 120);

    const h0 = createDrawingHistory([]);
    expect(undoDrawingHistory(h0)).toBe(h0);
    expect(redoDrawingHistory(h0)).toBe(h0);

    const h1 = pushDrawingHistory(h0, [d1]);
    const h2 = pushDrawingHistory(h1, [d1, d2]);
    expect(h2.present).toEqual([d1, d2]);
    expect(h2.past).toHaveLength(2);

    const u1 = undoDrawingHistory(h2);
    expect(u1.present).toEqual([d1]);
    expect(u1.future).toEqual([[d1, d2]]);

    const r1 = redoDrawingHistory(u1);
    expect(r1.present).toEqual([d1, d2]);
    expect(r1.future).toEqual([]);

    const branched = pushDrawingHistory(u1, [d1, d3]);
    expect(branched.present).toEqual([d1, d3]);
    expect(branched.future).toEqual([]);
  });

  it("skips structurally identical snapshots", () => {
    const d1 = makeLine("a", 100, "note");
    const h1 = createDrawingHistory([d1]);
    const clone: Drawing = {
      id: "a",
      points: [{ timestamp: 1000, value: 100 }],
      text: "note",
      tool: "level",
    };
    expect(pushDrawingHistory(h1, [clone])).toBe(h1);

    const moved = makeLine("a", 101, "note");
    expect(pushDrawingHistory(h1, [moved]).past).toHaveLength(1);

    const renamed = makeLine("a", 100, "edited");
    expect(pushDrawingHistory(h1, [renamed]).past).toHaveLength(1);
  });

  it("caps past history at MAX_DRAWING_HISTORY and resets cleanly", () => {
    let history = createDrawingHistory([]);
    for (let i = 1; i <= MAX_DRAWING_HISTORY + 10; i += 1) {
      history = pushDrawingHistory(history, [makeLine(`id-${i}`, i)]);
    }
    expect(history.past).toHaveLength(MAX_DRAWING_HISTORY);
    expect(history.present).toEqual([
      makeLine(`id-${MAX_DRAWING_HISTORY + 10}`, MAX_DRAWING_HISTORY + 10),
    ]);

    const reset = createDrawingHistory([makeLine("fresh", 42)]);
    expect(reset).toEqual({
      future: [],
      past: [],
      present: [makeLine("fresh", 42)],
    });
  });
});
