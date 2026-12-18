// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadCsv, saveCsvFile } from "./download-csv.ts";

describe("downloadCsv", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("creates a Blob link, triggers click, and revokes the URL after the delay", () => {
    vi.useFakeTimers();
    const createUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:test-csv");
    const revokeUrl = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    downloadCsv({ csv: "a,b\n1,2\n", filename: "test.csv" });

    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeUrl).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(revokeUrl).toHaveBeenCalledWith("blob:test-csv");
  });

  it("revokes immediately when revokeAfterMs is 0", () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:immediate");
    const revokeUrl = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      () => undefined
    );

    downloadCsv({ csv: "a\n1\n", filename: "fast.csv" }, document, 0);

    expect(revokeUrl).toHaveBeenCalledWith("blob:immediate");
  });

  it("returns saved true on success and a definite message on Blob URL failure", () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:ok");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      () => undefined
    );
    expect(
      saveCsvFile({ csv: "a\n1\n", filename: "ok.csv" }, document, 0)
    ).toEqual({ saved: true });

    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(saveCsvFile({ csv: "a\n1\n", filename: "bad.csv" })).toEqual({
      message: "CSV export failed: this browser blocked Blob download.",
      saved: false,
    });
  });
});
