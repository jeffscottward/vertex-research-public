import { describe, expect, it } from "vitest";

import { parsePositionOptionContract } from "./position-option-contract.ts";

const row = (
  overrides: Partial<Parameters<typeof parsePositionOptionContract>[0]> = {}
) => ({
  secType: "OPT",
  symbol: "MOCKA",
  description: "MOCKA 20261218 50 C",
  ...overrides,
});

describe("parsePositionOptionContract", () => {
  it("reads the Vertex feed form", () => {
    expect(parsePositionOptionContract(row())).toEqual({
      symbol: "MOCKA",
      expiry: "20261218",
      strike: 50,
      right: "C",
    });
    expect(
      parsePositionOptionContract(
        row({ description: "MOCKA 20261218 52.5 PUT" })
      )
    ).toMatchObject({ strike: 52.5, right: "P" });
  });

  it("reads OCC symbols and takes the root when the symbol is blank", () => {
    expect(
      parsePositionOptionContract(
        row({ symbol: " ", description: "MOCKO 270115C00012500" })
      )
    ).toEqual({
      symbol: "MOCKO",
      expiry: "20270115",
      strike: 12.5,
      right: "C",
    });
    expect(
      parsePositionOptionContract(row({ description: "MOCKO 270115P00012500" }))
    ).toMatchObject({ symbol: "MOCKA", right: "P" });
  });

  it("prefers valid structured IBKR fields and falls back to the text", () => {
    expect(
      parsePositionOptionContract(
        row({
          description: "unreadable",
          option: { expiry: "20261120", strike: 240, right: "put" },
        })
      )
    ).toEqual({ symbol: "MOCKA", expiry: "20261120", strike: 240, right: "P" });
    expect(
      parsePositionOptionContract(
        row({ option: { expiry: "", strike: 240, right: "P" } })
      )
    ).toMatchObject({ expiry: "20261218", strike: 50 });
  });

  it("refuses other security types and unrecognized text", () => {
    expect(parsePositionOptionContract(row({ secType: "STK" }))).toBeNull();
    expect(
      parsePositionOptionContract(row({ description: "unreadable" }))
    ).toBeNull();
  });
});
