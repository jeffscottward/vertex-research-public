import * as talib from "ta-lib";
import { describe, expect, it } from "vitest";
import {
  atr,
  ema,
  highest,
  lowest,
  mfi,
  movingAverage,
  rma,
  rsi,
  sma,
  supertrend,
  trueRange,
  wma,
} from "./index.ts";

// An independent check against TA-Lib (a test dependency only) for the Trend Trio building blocks.
// Pine's ATR starts one bar earlier than TA-Lib's, Pine's SuperTrend starts down where TA-Lib's starts
// up, and T3 seeds its chained averages differently, so those checks start once the seeds are forgotten.
const BARS = 1000;
const SEED_FORGOTTEN = 300;

let state = 20_261_212;
const next = (): number => {
  state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
  return state / 2_147_483_648;
};
const cents = (x: number): number => Math.round(x * 100) / 100;
const high: number[] = [];
const low: number[] = [];
const close: number[] = [];
const volume: number[] = [];
let last = 100;
for (let i = 0; i < BARS; i += 1) {
  const o = cents(last + (next() - 0.5) * 0.4);
  last = cents(Math.max(1, o + (next() - 0.5) * 3));
  close.push(last);
  high.push(cents(Math.max(o, last) + next() * 1.5));
  low.push(cents(Math.min(o, last) - next() * 1.5));
  volume.push(Math.round(1000 + next() * 9000));
}
const hlc = { high, low, close };
const typical = close.map((c, i) => (Number(high[i]) + Number(low[i]) + c) / 3);

type Reference = Readonly<{ begIdx: number }>;
const series = (
  result: Reference,
  values: ArrayLike<number>
): (number | null)[] =>
  Array.from({ length: BARS }, (_, i) => {
    const k = i - result.begIdx;
    return k >= 0 && k < values.length ? Number(values[k]) : null;
  });
const single = (result: Reference & { values: ArrayLike<number> }) =>
  series(result, result.values);

// Without `from`, TA-Lib's warmup must match too: NaN exactly where TA-Lib has no value.
const expectSame = (
  actual: Float64Array,
  reference: (number | null)[],
  from?: number
) => {
  expect(actual).toHaveLength(BARS);
  let compared = 0;
  for (const [index, want] of reference.entries()) {
    const got = Number(actual[index]);
    if (from === undefined && want === null) {
      expect(got, `bar ${index}`).toBeNaN();
    } else if (want !== null && index >= (from ?? 0)) {
      expect(Math.abs(got - want), `bar ${index}`).toBeLessThanOrEqual(1e-9);
      compared += 1;
    }
  }
  expect(compared).toBeGreaterThan(BARS - (from ?? 0) - 50);
};

const trend = supertrend(high, low, close, 10, 3);
const trendReference = talib.supertrend(hlc, { timePeriod: 10, multiplier: 3 });

type Case = Readonly<{
  name: string;
  ours: () => Float64Array;
  reference: () => (number | null)[];
  from?: number;
}>;
const cases: readonly Case[] = [
  {
    name: "sma equals TA-Lib SMA",
    ours: () => sma(close, 10),
    reference: () => single(talib.sma(close, { timePeriod: 10 })),
  },
  {
    name: "wma equals TA-Lib WMA",
    ours: () => wma(close, 10),
    reference: () => single(talib.wma(close, { timePeriod: 10 })),
  },
  {
    name: "ema equals TA-Lib EMA",
    ours: () => ema(close, 10),
    reference: () => single(talib.ema(close, { timePeriod: 10 })),
  },
  {
    name: "rma equals TA-Lib RMA",
    ours: () => rma(close, 14),
    reference: () => single(talib.rma(close, { timePeriod: 14 })),
  },
  {
    // TA-Lib truncates the square root of the period where the CM script rounds it; at 20 both give 4.
    name: "the hull average equals TA-Lib HMA",
    ours: () => movingAverage(close, null, "hull", 20),
    reference: () => single(talib.hma(close, { timePeriod: 20 })),
  },
  {
    name: "the vwma average equals TA-Lib VWMA",
    ours: () => movingAverage(close, volume, "vwma", 20),
    reference: () => single(talib.vwma(close, { volume }, { timePeriod: 20 })),
  },
  {
    name: "the tema average equals TA-Lib TEMA",
    ours: () => movingAverage(close, null, "tema", 10),
    reference: () => single(talib.tema(close, { timePeriod: 10 })),
  },
  {
    name: "the t3 average equals TA-Lib T3 once the seeds are forgotten",
    ours: () => movingAverage(close, null, "t3", 7, 0.6),
    reference: () => single(talib.t3(close, { timePeriod: 7, vFactor: 0.6 })),
    from: SEED_FORGOTTEN,
  },
  {
    name: "rsi equals TA-Lib RSI",
    ours: () => rsi(close, 9),
    reference: () => single(talib.rsi(close, { timePeriod: 9 })),
  },
  {
    name: "mfi of the typical price equals TA-Lib MFI",
    ours: () => mfi(typical, volume, 9),
    reference: () => single(talib.mfi({ ...hlc, volume }, { timePeriod: 9 })),
  },
  {
    name: "highest equals TA-Lib MAX",
    ours: () => highest(high, 20),
    reference: () => single(talib.max(high, { timePeriod: 20 })),
  },
  {
    name: "lowest equals TA-Lib MIN",
    ours: () => lowest(low, 20),
    reference: () => single(talib.min(low, { timePeriod: 20 })),
  },
  {
    name: "the true range equals TA-Lib TRANGE",
    ours: () => trueRange(high, low, close, false),
    reference: () => single(talib.trange(hlc)),
  },
  {
    name: "atr equals TA-Lib ATR once the seed is forgotten",
    ours: () => atr(high, low, close, 10),
    reference: () => single(talib.atr(hlc, { timePeriod: 10 })),
    from: SEED_FORGOTTEN,
  },
  {
    name: "the supertrend line equals TA-Lib SUPERTREND once the seeds are forgotten",
    ours: () => trend.line,
    reference: () => series(trendReference, trendReference.outSupertrend),
    from: SEED_FORGOTTEN,
  },
  {
    name: "the supertrend direction equals TA-Lib's trend once the seeds are forgotten",
    ours: () => trend.direction,
    reference: () => series(trendReference, trendReference.outTrend),
    from: SEED_FORGOTTEN,
  },
];

describe("Trend Trio building blocks against TA-Lib", () => {
  it.each(cases)("$name", ({ ours, reference, from }) => {
    expectSame(ours(), reference(), from);
  });

  it("notices a different period, in the warmup and in the values", () => {
    const ours = movingAverage(close, null, "hull", 15);
    const reference = single(talib.hma(close, { timePeriod: 16 }));
    expect(() => expectSame(ours, reference)).toThrow();
    expect(() => expectSame(ours, reference, SEED_FORGOTTEN)).toThrow();
  });
});
