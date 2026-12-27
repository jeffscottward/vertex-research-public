const SCALE: Readonly<Record<string, number>> = {
  "": 1,
  B: 1e9,
  K: 1e3,
  M: 1e6,
  T: 1e12,
};

/**
 * A number as Finviz writes it: "1.10B", "-5.50%", "12.50". null when Finviz has none ("-").
 * undefined: the text is something else.
 */
export const finvizNumber = (value: string): number | null | undefined => {
  if (value === "-") return null;
  const match = /^(-?\d{1,12}(?:\.\d{1,6})?)([KMBT%]?)$/u.exec(value);
  if (match === null) return;
  const [, digits = "", unit = ""] = match;
  const scale = SCALE[unit] ?? 1;
  // Whole dollars and shares: 1.1 x 1e9 is not always exact in binary.
  return scale === 1 ? Number(digits) : Math.round(Number(digits) * scale);
};
