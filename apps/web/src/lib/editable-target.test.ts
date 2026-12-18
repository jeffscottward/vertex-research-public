// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { isTypingTarget } from "./editable-target.ts";

describe("isTypingTarget", () => {
  it("returns false for null and non-HTMLElement targets", () => {
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(window)).toBe(false);
  });

  it("detects input, textarea, select, and contentEditable elements", () => {
    expect(isTypingTarget(document.createElement("input"))).toBe(true);
    expect(isTypingTarget(document.createElement("textarea"))).toBe(true);
    expect(isTypingTarget(document.createElement("select"))).toBe(true);
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    expect(isTypingTarget(editable)).toBe(true);
    const nativeEditable = document.createElement("div");
    Object.defineProperty(nativeEditable, "isContentEditable", { value: true });
    expect(isTypingTarget(nativeEditable)).toBe(true);
  });

  it("returns false for ordinary non-editable elements", () => {
    expect(isTypingTarget(document.createElement("button"))).toBe(false);
    expect(isTypingTarget(document.createElement("div"))).toBe(false);
  });
});
