// What: small statistics helpers shared by the Quant lab calculators (mean, deviation, quantile, normal distribution, seeded random numbers, list parsing).
// Used by: apps/web/src/features/quant-lab/*.ts.
// See: docs/vertex-rebuild/londonstrategicedge-tools.md.

/** Reads `xs[i]`; throws when the index is outside the list, so callers never see `undefined`. */
export const at = (xs: readonly number[], i: number): number => {
  const value = xs[i];
  if (value === undefined) throw new RangeError(`index ${i} is out of range`);
  return value;
};

/** Reads row `i` of a matrix with the same guarantee as {@link at}. */
export const row = (
  matrix: readonly (readonly number[])[],
  i: number
): readonly number[] => {
  const value = matrix[i];
  if (value === undefined) throw new RangeError(`row ${i} is out of range`);
  return value;
};

export const sum = (xs: readonly number[]): number =>
  xs.reduce((total, x) => total + x, 0);

export const mean = (xs: readonly number[]): number => {
  if (xs.length === 0) throw new RangeError("mean needs at least one value");
  return sum(xs) / xs.length;
};

/** Sample standard deviation (n - 1); 0 for a single value. */
export const stdev = (xs: readonly number[]): number => {
  const m = mean(xs);
  if (xs.length < 2) return 0;
  return Math.sqrt(
    xs.reduce((total, x) => total + (x - m) ** 2, 0) / (xs.length - 1)
  );
};

/** Sample covariance (n - 1) of two series of the same length. */
export const covariance = (
  xs: readonly number[],
  ys: readonly number[]
): number => {
  if (xs.length !== ys.length || xs.length < 2) {
    throw new RangeError("covariance needs two series of the same length ≥ 2");
  }
  const mx = mean(xs);
  const my = mean(ys);
  return (
    xs.reduce((total, x, i) => total + (x - mx) * (at(ys, i) - my), 0) /
    (xs.length - 1)
  );
};

/** Linear-interpolated quantile (type 7, as in NumPy's default) for p in [0, 1]. */
export const quantile = (xs: readonly number[], p: number): number => {
  if (xs.length === 0) throw new RangeError("quantile needs values");
  const sorted = [...xs].sort((a, b) => a - b);
  const position = Math.min(Math.max(p, 0), 1) * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const weight = position - lower;
  return at(sorted, lower) * (1 - weight) + at(sorted, upper) * weight;
};

/** Standard normal density. */
export const normalPdf = (x: number): number =>
  Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);

/** Standard normal CDF (Abramowitz and Stegun 7.1.26 erf, error < 1.5e-7). */
export const normalCdf = (x: number): number => {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.327_591_1 * z);
  const poly =
    t *
    (0.254_829_592 +
      t *
        (-0.284_496_736 +
          t * (1.421_413_741 + t * (-1.453_152_027 + t * 1.061_405_429))));
  const erf = 1 - poly * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
};

/** Inverse standard normal CDF (Acklam's rational approximation, relative error < 1.2e-9). */
export const normalInv = (p: number): number => {
  if (!(p > 0 && p < 1)) throw new RangeError("normalInv needs 0 < p < 1");
  const a = [
    -39.696_830_286_653_76, 220.946_098_424_520_5, -275.928_510_446_968_7,
    138.357_751_867_269, -30.664_798_066_147_16, 2.506_628_277_459_239,
  ] as const;
  const b = [
    -54.476_098_798_224_06, 161.585_836_858_040_9, -155.698_979_859_886_6,
    66.801_311_887_719_72, -13.280_681_552_885_72,
  ] as const;
  const c = [
    -0.007_784_894_002_430_293, -0.322_396_458_041_136_5,
    -2.400_758_277_161_838, -2.549_732_539_343_734, 4.374_664_141_464_968,
    2.938_163_982_698_783,
  ] as const;
  const d = [
    0.007_784_695_709_041_462, 0.322_467_129_070_039_8, 2.445_134_137_142_996,
    3.754_408_661_907_416,
  ] as const;
  const tail = (s: number) =>
    (((((c[0] * s + c[1]) * s + c[2]) * s + c[3]) * s + c[4]) * s + c[5]) /
    ((((d[0] * s + d[1]) * s + d[2]) * s + d[3]) * s + 1);
  const low = 0.024_25;
  if (p < low) return tail(Math.sqrt(-2 * Math.log(p)));
  if (p > 1 - low) return -tail(Math.sqrt(-2 * Math.log(1 - p)));
  const q = p - 0.5;
  const r = q * q;
  return (
    ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) *
      q) /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
  );
};

/** Seeded uniform random numbers in (0, 1) (Park-Miller minimal standard generator), so every simulation is repeatable. */
export const seededRandom = (seed: number): (() => number) => {
  const modulus = 2_147_483_647;
  let state = Math.abs(Math.trunc(seed)) % modulus || 1;
  return () => {
    state = (state * 48_271) % modulus;
    return state / modulus;
  };
};

/** Standard normal draws from a uniform source (Box-Muller). */
export const gaussian =
  (random: () => number): (() => number) =>
  () => {
    const u = 1 - random();
    const v = random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };

/** Parses "0.01, -0.02 0.5%" style text into numbers; percent signs divide by 100. Returns null on any bad token. */
export const parseNumberList = (text: string): number[] | null => {
  const tokens = text.split(/[\s,;]+/).filter((token) => token !== "");
  const values: number[] = [];
  for (const token of tokens) {
    const percent = token.endsWith("%");
    const value = Number(percent ? token.slice(0, -1) : token);
    if (!Number.isFinite(value)) return null;
    values.push(percent ? value / 100 : value);
  }
  return values;
};
