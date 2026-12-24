// Fits of one expiry's implied-volatility smile. Pure math, no I/O. Used by option-model-gap.ts.
// Each fit answers one question: the volatility at log-moneyness x, from points that never include
// the strike being judged. A residual counts in units of the point's own error (half of its
// bid-ask spread in volatility), so a wide quote pulls less.

export const SMILE_FITS = ["quadratic", "svi", "local"] as const;
export type SmileFit = (typeof SMILE_FITS)[number];

export type SmilePoint = Readonly<{
  // ln(strike / forward).
  x: number;
  strike: number;
  right: "call" | "put";
  volatility: number;
  // Uncertainty of the volatility; above 0.
  error: number;
}>;

/** Fewest points per fit: at least two more than the numbers it has to find. */
export const MIN_SMILE_POINTS: Readonly<Record<SmileFit, number>> = {
  local: 6,
  quadratic: 5,
  svi: 8,
};
// Points nearest to x in the local fit.
const LOCAL_POINTS = 6;
// SVI search: rounds of a grid over the position and the width of the minimum.
const SVI_ROUNDS = 3;
const SVI_GRID = [-1, -0.5, 0, 0.5, 1] as const;

type Row = Readonly<{
  terms: readonly [number, number, number];
  value: number;
  weight: number;
}>;
type Vector = readonly [number, number, number];

const determinant = ([a, b, c]: readonly [Vector, Vector, Vector]): number =>
  a[0] * (b[1] * c[2] - b[2] * c[1]) -
  a[1] * (b[0] * c[2] - b[2] * c[0]) +
  a[2] * (b[0] * c[1] - b[1] * c[0]);

// Weighted least squares with three terms (Cramer's rule); null when the terms are not independent.
const leastSquares = (rows: readonly Row[]): Vector | null => {
  const sum = (of: (row: Row) => number): number =>
    rows.reduce((total, row) => total + row.weight * of(row), 0);
  const moment = (i: 0 | 1 | 2, j: 0 | 1 | 2): number =>
    sum(({ terms }) => terms[i] * terms[j]);
  const target = (i: 0 | 1 | 2): number =>
    sum(({ terms, value }) => terms[i] * value);
  const a: Vector = [moment(0, 0), moment(0, 1), moment(0, 2)];
  const b: Vector = [a[1], moment(1, 1), moment(1, 2)];
  const c: Vector = [a[2], b[2], moment(2, 2)];
  const y: Vector = [target(0), target(1), target(2)];
  const base = determinant([a, b, c]);
  // Relative to the product of the diagonal: 0 for dependent terms at any scale.
  if (!(base > 1e-12 * a[0] * b[1] * c[2])) return null;
  const replaced = (at: 0 | 1 | 2): number => {
    const swap = (row: Vector, value: number): Vector => [
      at === 0 ? value : row[0],
      at === 1 ? value : row[1],
      at === 2 ? value : row[2],
    ];
    return determinant([swap(a, y[0]), swap(b, y[1]), swap(c, y[2])]) / base;
  };
  return [replaced(0), replaced(1), replaced(2)];
};

type Fit = (points: readonly SmilePoint[], x: number) => number | null;

// Quadratic in the distance to x, so the first coefficient is the volatility at x.
const quadraticAt = (
  points: readonly SmilePoint[],
  x: number,
  extraWeight: (point: SmilePoint) => number
): number | null =>
  leastSquares(
    points.map((point) => {
      const d = point.x - x;
      return {
        terms: [1, d, d * d],
        value: point.volatility,
        weight: extraWeight(point) / point.error ** 2,
      };
    })
  )?.[0] ?? null;

const quadratic: Fit = (points, x) => quadraticAt(points, x, () => 1);

const local: Fit = (points, x) => {
  const nearest = [...points]
    .sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))
    .slice(0, LOCAL_POINTS);
  const reach = Math.max(...nearest.map((point) => Math.abs(point.x - x)));
  // Tricube weights that reach zero a little past the furthest point.
  return quadraticAt(
    nearest,
    x,
    (point) => (1 - (Math.abs(point.x - x) / (1.1 * reach)) ** 3) ** 3
  );
};

// SVI: variance = a + d (x - m) + c sqrt((x - m)^2 + s^2). For one m and s the other three are a
// least-squares problem; m and s come from a grid that narrows around the best cell. c >= |d| keeps
// both wings from turning down. The search starts from the flat line (c = d = 0), which stays the
// answer for points that no such curve fits better.
const svi: Fit = (points, x) => {
  const xs = points.map((point) => point.x);
  // Error of the variance: 2 x volatility x error of the volatility.
  const rows = points.map((point) => ({
    value: point.volatility ** 2,
    weight: 1 / (2 * point.volatility * point.error) ** 2,
    x: point.x,
  }));
  const missOf = (variance: (at: number) => number): number =>
    rows.reduce(
      (sum, row) => sum + row.weight * (variance(row.x) - row.value) ** 2,
      0
    );
  const flat =
    rows.reduce((sum, row) => sum + row.weight * row.value, 0) /
    rows.reduce((sum, row) => sum + row.weight, 0);
  let best = { miss: missOf(() => flat), own: flat };
  let center = 0;
  let width = Math.max(...xs) - Math.min(...xs);
  let size = width / 2;
  for (let round = 0; round < SVI_ROUNDS; round += 1) {
    const [aroundCenter, aroundSize] = [center, size];
    for (const i of SVI_GRID)
      for (const j of SVI_GRID) {
        const m = aroundCenter + i * width;
        const s = aroundSize * 4 ** (j / 2 ** round);
        const [a, d, c] = leastSquares(
          rows.map((row) => ({
            ...row,
            terms: [1, row.x - m, Math.hypot(row.x - m, s)],
          }))
        ) ?? [0, 0, -1];
        if (!(c >= Math.abs(d))) continue;
        const variance = (at: number): number =>
          a + d * (at - m) + c * Math.hypot(at - m, s);
        const miss = missOf(variance);
        if (miss >= best.miss || !(variance(x) > 0)) continue;
        best = { miss, own: variance(x) };
        center = m;
        size = s;
      }
    width /= 2;
  }
  return Math.sqrt(best.own);
};

const FITS: Readonly<Record<SmileFit, Fit>> = { local, quadratic, svi };

/**
 * Volatility at log-moneyness `x`, or null: too few points, or `x` outside them (a smile is never
 * extended past its last strike).
 */
export const fitSmile = (
  fit: SmileFit,
  points: readonly SmilePoint[],
  x: number
): number | null => {
  const xs = points.map((point) => point.x);
  return points.length < MIN_SMILE_POINTS[fit] ||
    x <= Math.min(...xs) ||
    x >= Math.max(...xs)
    ? null
    : FITS[fit](points, x);
};
