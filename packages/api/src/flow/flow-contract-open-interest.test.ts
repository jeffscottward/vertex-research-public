import { describe, expect, it } from "vitest";

import {
  contractOpenInterestRequest,
  parseContractOpenInterest,
} from "./flow-contract-open-interest.ts";

// The answer shape is the example of the Quant Data API reference, "Open Interest Over Time"
// (read 2027-01-02): https://quantdata.us/api/docs/endpoints/open-interest-over-time
const ANSWER = {
  "2026-05-09": { callOpenInterest: 162_034, putOpenInterest: 75_320 },
  "2026-05-10": { callOpenInterest: 168_120, putOpenInterest: 78_440 },
};

describe("contractOpenInterestRequest", () => {
  it("narrows the request to one strike and expiration", () => {
    expect(
      contractOpenInterestRequest({
        expiry: "2026-05-16",
        right: "call",
        strike: 212.5,
        ticker: "SPX",
      })
    ).toEqual({
      filter: {
        expirationDate: "2026-05-16",
        strikePrice: 212.5,
        ticker: "SPX",
      },
    });
  });
});

describe("parseContractOpenInterest", () => {
  it("reads the counts of one right per session", () => {
    expect(parseContractOpenInterest(ANSWER, "call")).toEqual({
      history: new Map([
        ["2026-05-09", 162_034],
        ["2026-05-10", 168_120],
      ]),
      ok: true,
    });
    expect(parseContractOpenInterest(ANSWER, "put")).toMatchObject({
      history: new Map([
        ["2026-05-09", 75_320],
        ["2026-05-10", 78_440],
      ]),
    });
  });

  it("leaves out a session without a count for the right, and keeps 0", () => {
    expect(
      parseContractOpenInterest(
        {
          "2026-05-09": { callOpenInterest: null, putOpenInterest: 3 },
          "2026-05-10": { putOpenInterest: 3 },
          "2026-05-11": { callOpenInterest: 0, putOpenInterest: 3 },
        },
        "call"
      )
    ).toEqual({ history: new Map([["2026-05-11", 0]]), ok: true });
  });

  it.each([
    ["a list", []],
    ["no object", null],
    ["a key that is no date", { "215.0": ANSWER["2026-05-09"] }],
    ["a negative count", { "2026-05-09": { callOpenInterest: -1 } }],
    ["a text count", { "2026-05-09": { callOpenInterest: "12" } }],
  ])("refuses %s without repeating it", (_what, data) => {
    expect(parseContractOpenInterest(data, "call")).toEqual({
      message: "open-interest-over-time answer has an unexpected shape",
      ok: false,
    });
  });
});
