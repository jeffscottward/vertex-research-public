import { clamp } from "./range.js";
export const cached = (store, key, make) => {
  const id = JSON.stringify(key);
  let value = store.get(id);
  if (value === undefined) {
    value = make();
    store.set(id, value);
  }
  return value;
};
const formatters = /*#__PURE__*/new Map();
const formatterOf = (locale, format) => cached(formatters, {
  locale,
  format
}, () => new Intl.NumberFormat(locale, format));
export const formatNumber = (value, locale, format) => value === null ? "" : formatterOf(locale, format).format(value);
const charClass = (characters, flags) => new RegExp("[" + characters + "]", flags);
const hanNumerals = "零〇一二三四五六七八九";
const minusSigns = "-−－‒–—﹣";
const plusSigns = "+＋﹢";
const percentSigns = "%٪％﹪";
const permilleSigns = "‰؉";
const apostropheSigns = "'’";
const strayMarks = "，٬" + percentSigns + permilleSigns;
const nonAsciiDigit = /[٠-٩۰-۹０-９]/;
const anyNumeral = /*#__PURE__*/charClass("0-9٠-٩۰-۹０-９" + hanNumerals);
const arabicOrPersian = /[٠-٩۰-۹]/;
const han = /*#__PURE__*/charClass(hanNumerals);
const anyDigit = /*#__PURE__*/charClass("\\p{Nd}" + hanNumerals, "gu");
const percent = /*#__PURE__*/charClass(percentSigns);
const permille = /*#__PURE__*/charClass(permilleSigns);
const strayDot = /*#__PURE__*/new RegExp("\\.(?!" + /*#__PURE__*/charClass(strayMarks).source + "*\\d)", "g");
const strayMark = /*#__PURE__*/charClass(strayMarks, "g");
const baseSymbols = [".", ",", "．", "，", "٫", "٬"];
const spaceSeparator = /\p{Zs}/u;
const apostrophe = /*#__PURE__*/charClass(apostropheSigns);
const apostrophes = /*#__PURE__*/charClass(apostropheSigns, "g");
const formatControl = /\p{Cf}/u;
export const formatControls = /\p{Cf}/gu;
const anyMinus = /*#__PURE__*/charClass(minusSigns);
const anyPlus = /*#__PURE__*/charClass(plusSigns);
const anySign = /*#__PURE__*/charClass(minusSigns + plusSigns);
const minuses = /*#__PURE__*/charClass(minusSigns, "gu");
const pluses = /*#__PURE__*/charClass(plusSigns, "gu");
const isNumeral = character => anyNumeral.test(character);
// Some locales group from six digits and compact notation abbreviates seven,
// so both sizes are needed to see every separator.
const sampleNumbers = [1111111.1, 11111.1];
const pluralNumbers = [0, 1, 2, 3, 5, 6, 7, 11, 21, 100, 0.02, 1.01, 1.5, 1.49, 1e6];
const partsCache = /*#__PURE__*/new Map();
const partsOf = (all, locale, format) => cached(partsCache, {
  all,
  locale,
  format
}, () => {
  const formatter = formatterOf(locale, format);
  return (all ? [...sampleNumbers, ...pluralNumbers] : sampleNumbers).flatMap(value => formatter.formatToParts(value));
});
const decimalOf = (locale, numberingSystem) => formatterOf(locale, {
  numberingSystem,
  useGrouping: false
}).formatToParts(0.1).find(part => part.type === "decimal")?.value ?? ".";
const localeDetails = (locale, format) => {
  const details = {};
  for (const part of partsOf(false, locale, format)) {
    details[part.type] = part.value;
  }
  return {
    ...details,
    decimal: decimalOf(locale, format?.numberingSystem)
  };
};
const digitsOf = (locale, format) => Array.from(formatterOf(locale, {
  numberingSystem: format?.numberingSystem,
  useGrouping: false
}).format(9876543210)).reverse();
const toAscii = (value, digits) => value.replace(anyDigit, character => {
  const localeDigit = digits.indexOf(character);
  if (localeDigit !== -1) return String(localeDigit);
  const hanDigit = hanNumerals.indexOf(character);
  // Both zeros come first, so the digit is one less than the index.
  if (hanDigit !== -1) return String(Math.max(hanDigit - 1, 0));
  // The bases of these digit ranges are multiples of 16.
  return nonAsciiDigit.test(character) ? String(character.charCodeAt(0) % 16) : character;
});
const digitSets = /*#__PURE__*/new Map();
export const toAsciiDigits = (text, locale) => toAscii(text, cached(digitSets, locale, () => digitsOf(locale)));
const readers = /*#__PURE__*/new Map();
const readerOf = (locale, format) => cached(readers, {
  locale,
  format
}, () => {
  const {
    decimal,
    exponentSeparator,
    group
  } = localeDetails(locale, format);
  const digits = digitsOf(locale, format);
  return {
    decimal,
    localeDecimal: decimalOf(locale),
    group: group === "" ? undefined : group,
    exponent: exponentSeparator === undefined || exponentSeparator === "" ? undefined : toAscii(exponentSeparator, digits),
    digits,
    // The formatter's own labels go first, while they still match, so a dot
    // inside one isn't read as a separator.
    labels: partsOf(true, locale, format).filter(part => part.type === "currency" || part.type === "unit").map(part => part.value.replace(formatControls, "")).sort((a, b) => b.length - a.length)
  };
});
const shiftDecimal = (value, by) => {
  const [coefficient, exponent = "0"] = String(value).split("e");
  return Number(coefficient + "e" + (Number(exponent) + by));
};
export const parseNumber = (text, locale, format) => {
  let input = text.replace(formatControls, "").trim();
  let from = locale;
  if (from === undefined) {
    if (arabicOrPersian.test(input)) from = "ar";else if (han.test(input)) from = "zh";
  }
  const {
    decimal,
    digits,
    exponent,
    group,
    labels,
    localeDecimal
  } = readerOf(from, format);
  input = input.replace(minuses, "-").replace(pluses, "+");
  let negative = false;
  const takeSign = (_match, sign) => {
    if (sign !== "+") negative = true;
    return "";
  };
  input = input.replace(/^\s*([+-])/, takeSign);
  for (const label of labels) input = input.replaceAll(label, "");
  input = toAscii(input, digits);
  if (exponent !== undefined) input = input.replaceAll(exponent, "e");
  input = input.replace(/(?<![\p{L}\p{M}])([+-])\s*$/u, takeSign);
  if (format?.currencySign === "accounting") {
    input = input.replace(/^\s*(\()/, takeSign);
  }
  if (group !== undefined) {
    input = input.replaceAll(spaceSeparator.test(group) ? /\p{Zs}/gu : apostrophe.test(group) ? apostrophes : group, "");
  }
  input = input.replace(strayDot, "");
  const plain = input.replaceAll(decimal, ".").replaceAll(localeDecimal, ".").replace(/[．٫]/g, ".").replace(strayMark, "").trim().replace(/\.(?=[^.]*\.)/g, "");
  if (/^[-+]?Infinity$/i.test(input) || input.includes("∞")) return null;
  let parsed = parseFloat((negative ? "-" : "") + plain);
  if (permille.test(input)) parsed = shiftDecimal(parsed, -3);else if (!(format?.style === "unit" && format.unit === "percent") && (percent.test(input) || format?.style === "percent")) {
    parsed = shiftDecimal(parsed, -2);
  }
  return Number.isFinite(parsed) ? parsed : null;
};
const typingCache = /*#__PURE__*/new Map();
export const typingOf = (locale, format, negative) => cached(typingCache, {
  locale,
  format,
  negative
}, () => {
  const parts = partsOf(true, locale, format);
  const details = localeDetails(locale, format);
  const allowed = new Set(baseSymbols);
  const add = characters => {
    for (const character of characters) allowed.add(character);
  };
  allowed.add(parts.find(part => part.type === "decimal")?.value ?? details.decimal);
  for (const part of parts) {
    if (["integer", "fraction", "exponentInteger", "compact"].includes(part.type)) continue;
    add(Array.from(part.value));
    if (spaceSeparator.test(part.value)) allowed.add(" ");
  }
  // Either apostrophe is read as the group, so either can be typed.
  if (details.group !== undefined && apostrophe.test(details.group)) {
    add(apostropheSigns);
  }
  add(digitsOf(locale, format));
  const style = format?.style;
  if (style === "percent" || style === "unit" && format?.unit === "percent") add(percentSigns);
  if (style === "percent" || style === "unit" && format?.unit === "permille") add(permilleSigns);
  add(plusSigns);
  if (negative) {
    add(minusSigns);
    if (format?.currencySign === "accounting") add(["(", ")"]);
  }
  return {
    allowed: Array.from(allowed).join(""),
    single: [details.decimal, details.currency, details.percentSign].filter(symbol => symbol !== undefined)
  };
});
const allowsCharacter = (character, typing) => isNumeral(character) || anyMinus.test(character) || typing.allowed.includes(character) || formatControl.test(character);
export const allowsText = (text, typing) => Array.from(text).every(character => allowsCharacter(character, typing));
export const allowedIn = (text, typing) => Array.from(text).filter(character => allowsCharacter(character, typing)).join("");
const navigationKeys = /*#__PURE__*/new Set(["Backspace", "Delete", "ArrowLeft", "ArrowRight", "Tab", "Enter", "Escape"]);
export const allowsKey = ({
  end,
  key,
  modified,
  start,
  text
}, typing) => {
  if (modified || navigationKeys.has(key) || isNumeral(key)) return true;
  const all = start === 0 && end === text.length;
  const selects = index => start !== null && end !== null && index >= start && index < end;
  let allowed = typing.allowed.includes(key);
  for (const detect of [anyMinus, anyPlus]) {
    if (detect.test(key) && detect.test(typing.allowed)) {
      const at = text.search(anySign);
      allowed = at === -1 || all || selects(at);
    }
  }
  for (const symbol of typing.single) {
    if (key === symbol) {
      const at = text.indexOf(symbol);
      allowed = at === -1 || all || selects(at);
    }
  }
  return allowed || key.length > 1;
};
const hasRounding = format => format?.maximumFractionDigits != null || format?.minimumFractionDigits != null || format?.maximumSignificantDigits != null || format?.minimumSignificantDigits != null || format?.roundingIncrement != null || format?.roundingMode != null || format?.roundingPriority != null;
const withoutFloatNoise = value => {
  if (!Number.isFinite(value)) return value;
  const precise = parseFloat(value.toPrecision(15));
  // Capped, so large values keep their real fraction digits.
  return Math.abs(precise - value) <= Math.min(Number.EPSILON * Math.max(1, Math.abs(value)), 1e-10) ? precise : value;
};
const roundedTo = (value, format) => {
  if (!Number.isFinite(value)) return value;
  const formatter = formatterOf("en-US", {
    ...format,
    signDisplay: "auto",
    currencySign: "standard",
    notation: format.notation === "compact" ? "standard" : format.notation,
    useGrouping: false
  });
  const text = formatter.format(value);
  const parsed = parseNumber(text, "en-US", format);
  return parsed !== null && formatter.format(parsed) === text ? parsed : value;
};
export const rounded = (value, format) => hasRounding(format) ? roundedTo(value, format) : value;
const snapped = (value, base, step, nearest) => {
  const size = Math.abs(step);
  const direction = Math.sign(step);
  const steps = value - base + size * 1e-10 * direction;
  if (nearest) return base + Math.round(steps / step) * step;
  return base + (direction > 0 ? Math.floor(steps / size) : Math.ceil(steps / size)) * size;
};
export const lowest = range => range.min ?? Number.MIN_SAFE_INTEGER;
export const highest = range => range.max ?? Number.MAX_SAFE_INTEGER;
export const validated = (value, range, options) => {
  const {
    step
  } = options;
  const min = lowest(range);
  const max = highest(range);
  let next = value;
  if (step !== undefined && step !== 0 && range.snapOnStep) {
    next = snapped(next, range.min ?? 0, step, options.small === true);
  }
  // Clamped before rounding and again after it, as rounding can push a value
  // back out of a fractional bound.
  if (options.clamp) next = clamp(next, min, max);
  const rounds = hasRounding(range.format);
  if (step === undefined && !rounds) return next;
  const clean = rounds ? roundedTo(next, range.format) : withoutFloatNoise(next);
  return options.clamp ? clamp(clean, min, max) : clean;
};
