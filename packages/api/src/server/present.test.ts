import { describe, expect, it } from "vitest";
import { present } from "./present.ts";

describe("present", () => {
  it("returns defined non-null values including falsy primitives", () => {
    expect(present("ok")).toBe("ok");
    expect(present(0)).toBe(0);
    expect(present("")).toBe("");
    expect(present(false)).toBe(false);
  });

  it("throws TypeError for null and undefined", () => {
    expect(() => present(null)).toThrow(TypeError);
    expect(() => present(undefined)).toThrow("Expected value is absent");
  });
});
