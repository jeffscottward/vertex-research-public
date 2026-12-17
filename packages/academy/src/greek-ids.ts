// What: Formula ids of the higher-order option Greeks (second and third order, epsilon and the
// dual Greeks). Pure constants: schema.ts imports this file.
export const GREEK_FORMULA_IDS = [
  "epsilon",
  "vanna",
  "charm",
  "vomma",
  "veta",
  "vera",
  "speed",
  "zomma",
  "color",
  "ultima",
  "dualDelta",
  "dualGamma",
] as const;
export type GreekFormulaId = (typeof GREEK_FORMULA_IDS)[number];
