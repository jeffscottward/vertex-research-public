/** @internal */
import * as scene from "../../internal/scene.js";
import * as Locator from "../../testing/Locator.js";
import * as HtmlLocator from "../testing/HtmlLocator.js";
import { cssProperty } from "./cssProperty.js";
import { nonTextInputTypes } from "./editable.js";
const lower = value => value?.toLowerCase();
const inputType = node => lower(typeof node.props?.type === "string" ? node.props.type : node.attrs?.type) ?? "text";
/** An attribute set, or a property set to `true`. */
const flag = (node, name) => node.props?.[name] === true || node.props?.[name] === undefined && node.attrs?.[name] !== undefined;
const isEditable = path => {
  const tag = path[0]?.tag;
  if (tag === "textarea" || tag === "select") return true;
  if (tag === "input") return !nonTextInputTypes.has(inputType(path[0]));
  for (const at of path) {
    const set = at.props?.contentEditable;
    const value = lower(typeof set === "string" ? set : at.attrs?.contenteditable);
    if (value === "" || value === "true" || value === "plaintext-only") {
      return true;
    }
    if (value === "false") return false;
  }
  return false;
};
const controls = /*#__PURE__*/new Set(["button", "input", "select", "textarea", "fieldset", "optgroup", "option"]);
/**
 * Whether `node`, with its ancestors innermost first in `path`, is disabled
 * as the browser sees it: a disabled control, or a control inside a disabled
 * `fieldset` other than in its first `legend`.
 *
 * @internal
 */
export const isDisabled = (node, path = []) => {
  if (node.tag !== undefined && controls.has(node.tag) && flag(node, "disabled")) return true;
  if (node.tag === undefined || !controls.has(node.tag) || node.tag === "fieldset") return false;
  let previous = node;
  for (const ancestor of path) {
    if (ancestor === node) continue;
    if (ancestor.tag === "fieldset" && flag(ancestor, "disabled")) {
      const legend = (ancestor.children ?? []).find(child => child.tag === "legend");
      if (legend === undefined || legend !== previous) return true;
    }
    previous = ancestor;
  }
  return false;
};
/** The button or input that submits its form when clicked, among `node` and its ancestors. */
const submitterIn = path => path.find(node => node.tag === "button" && (lower(node.attrs?.type) ?? "submit") === "submit" || node.tag === "input" && (inputType(node) === "submit" || inputType(node) === "image"));
const fieldValue = node => HtmlLocator.value(node) ?? "";
const selectValues = select => {
  const set = select.props?.value;
  const options = Locator.elements(select).filter(node => node.tag === "option" && !flag(node, "disabled"));
  const valueOf = option => option.attrs?.value ?? Locator.textOf(option).trim();
  if (typeof set === "string") {
    return options.some(option => valueOf(option) === set) ? [set] : [];
  }
  const selected = options.filter(option => flag(option, "selected"));
  if (selected.length > 0) {
    return (flag(select, "multiple") ? selected : selected.slice(-1)).map(valueOf);
  }
  return flag(select, "multiple") || options.length === 0 ? [] : [valueOf(options[0])];
};
/**
 * The form a control in `root` belongs to, with its ancestors innermost
 * first in `path`: the element its `form` attribute names by id when that
 * is a form, else none, and without one its nearest form ancestor.
 */
const ownerOf = (root, path) => {
  const id = path[0]?.attrs?.form;
  if (id === undefined) return path.slice(1).find(node => node.tag === "form");
  const named = Locator.elements(root).find(node => node.attrs?.id === id);
  return named?.tag === "form" ? named : undefined;
};
/**
 * The fields of `form` as `BrowserHost` reads them through `FormData`:
 * named, enabled fields whose form owner is `form`, in document order, a
 * checkbox or radio button only when checked, buttons only as the
 * submitter, and no files. A field outside the form that names it with its
 * `form` attribute is included, and one inside it that names another form
 * isn't.
 *
 * @internal
 */
export const formFields = (root, form, submitter) => {
  const fields = Object.create(null);
  const entries = [];
  const add = (name, value) => {
    entries.push([name, value]);
    if (!Object.hasOwn(fields, name)) fields[name] = value;
  };
  const walk = (node, path) => {
    const name = node.attrs?.name;
    if (node.tag !== undefined && name !== undefined && name !== "" && ownerOf(root, path) === form && !isDisabled(node, path)) {
      switch (node.tag) {
        case "button":
          if (node === submitter) add(name, fieldValue(node));
          break;
        case "input":
          {
            const type = inputType(node);
            if (type === "submit" || type === "image" || type === "button" || type === "reset") {
              if (node === submitter && type === "submit") {
                add(name, fieldValue(node));
              }
            } else if (type === "checkbox" || type === "radio") {
              if (HtmlLocator.checked(node) === true) {
                add(name, HtmlLocator.value(node) ?? "on");
              }
            } else if (type !== "file") {
              add(name, fieldValue(node));
            }
            break;
          }
        case "select":
          for (const value of selectValues(node)) add(name, value);
          break;
        case "textarea":
          add(name, typeof node.props?.value === "string" ? node.props.value : Locator.textOf(node));
          break;
      }
    }
    for (const child of node.children ?? []) walk(child, [child, ...path]);
  };
  walk(root, [root]);
  return {
    fields,
    entries
  };
};
/**
 * The payload of the `toggle` a `popovertarget` button sends its popover, or `undefined` when the
 * click leaves the popover as it is.
 */
const popoverToggle = (button, popover) => {
  const open = HtmlLocator.popoverState(popover) === "open";
  const action = lower(button.attrs?.popovertargetaction) ?? "toggle";
  const next = action === "show" ? true : action === "hide" ? false : !open;
  if (next === open) return undefined;
  return {
    open: next,
    newState: next ? "open" : "closed",
    oldState: open ? "open" : "closed"
  };
};
/**
 * The form `path[0]` submits: itself when it is a form, else its form owner.
 *
 * @internal
 */
export const formOf = (path, root) => path[0]?.tag === "form" ? path[0] : ownerOf(root, path);
const radioGroup = (root, radio, path) => {
  const name = radio.attrs?.name;
  if (name === undefined) return [];
  const form = ownerOf(root, path);
  return Locator.elements(root).filter(other => other !== radio && other.tag === "input" && inputType(other) === "radio" && other.attrs?.name === name && ownerOf(root, [...(pathIn(root, other) ?? [])].reverse()) === form);
};
/** @internal */
export const isClickDisabled = path =>
// A disabled fieldset disables the controls in it, not itself as a target.
path.some((at, index) => at.tag !== "fieldset" && isDisabled(at, path.slice(index)));
/** Host-delivered events can reach inert targets. */
const delivered = /*#__PURE__*/new Set(["fire", "fireElement", "blur"]);
/**
 * Rejects simulated user actions on inert targets. `path` lists the target
 * and its ancestors, innermost first.
 *
 * @internal
 */
export const refuseInert = (step, name, description, path) => {
  if (!delivered.has(step) && HtmlLocator.isInert(path)) {
    throw new Error(`${name}: ${description} is inert`);
  }
};
/** @internal */
export const planClickDefaults = (root, node, path, description) => {
  const events = [];
  const later = (other, description, event, payload) => events.push({
    node: other,
    description,
    event,
    payload
  });
  const type = node.tag === "input" ? inputType(node) : undefined;
  const submitter = submitterIn(path);
  if (type === "checkbox" || type === "radio" && HtmlLocator.checked(node) !== true) {
    const payload = {
      value: HtmlLocator.value(node) ?? "on",
      checked: type === "radio" ? true : HtmlLocator.checked(node) !== true,
      files: [],
      composing: false,
      inputType: "",
      selectionStart: null,
      selectionEnd: null
    };
    events.push({
      node,
      description,
      event: "input",
      payload: () => payload,
      checks: () => [...(type === "radio" ? radioGroup(root, node, path) : []).map(other => [other, false]), [node, payload.checked]]
    });
    later(node, description, "change", () => payload);
  } else if (submitter !== undefined) {
    const form = formOf(path.slice(path.indexOf(submitter)), root);
    if (form !== undefined) {
      const formDescription = `the form of ${description}`;
      later(form, formDescription, "submit", (root, at) => formFields(root, at(form, formDescription), at(submitter, description)));
    }
  }
  const invoker = path.find(at => at.attrs?.popovertarget !== undefined);
  if (invoker !== undefined) {
    const id = invoker.attrs.popovertarget;
    const popover = Locator.elements(root).find(at => at.attrs?.id === id && at.attrs?.popover !== undefined);
    const payload = popover === undefined ? undefined : popoverToggle(invoker, popover);
    if (payload !== undefined) {
      later(popover, `the popover #${id}`, "toggle", () => payload);
    }
  }
  return events;
};
/** The nodes from `root` down to `node`, both included. */
const pathIn = (root, node) => {
  if (root === node) return [root];
  for (const child of root.children ?? []) {
    const rest = pathIn(child, node);
    if (rest !== undefined) return [root, ...rest];
  }
  return undefined;
};
/** @internal */
export const inputPayload = (node, value, details = {}) => {
  const edit = {
    composing: details.composing ?? false,
    inputType: details.inputType ?? "insertText",
    selectionStart: details.selectionStart ?? null,
    selectionEnd: details.selectionEnd ?? null
  };
  return node.tag === "input" ? {
    value,
    checked: HtmlLocator.checked(node) === true,
    files: [],
    ...edit
  } : {
    value,
    ...edit
  };
};
/** @internal */
export const changePayload = (node, given) => {
  const input = typeof given === "string" ? {
    value: given
  } : given;
  const edit = {
    composing: input.composing ?? false,
    inputType: input.inputType ?? "",
    selectionStart: input.selectionStart ?? null,
    selectionEnd: input.selectionEnd ?? null
  };
  const value = input.value ?? HtmlLocator.value(node) ?? "";
  return node.tag === "input" ? {
    value,
    checked: input.checked ?? HtmlLocator.checked(node) === true,
    files: inputType(node) === "file" ? input.files ?? [] : [],
    ...edit
  } : {
    value,
    ...edit
  };
};
/** @internal */
export const keyPayload = (key, details, path = []) => ({
  key,
  code: details?.code ?? "",
  shift: details?.shift === true,
  ctrl: details?.ctrl === true,
  alt: details?.alt === true,
  meta: details?.meta === true,
  composing: details?.composing === true,
  repeat: details?.repeat === true,
  editable: details?.editable ?? isEditable(path),
  selectionStart: details?.selectionStart ?? null,
  selectionEnd: details?.selectionEnd ?? null
});
/** @internal */
export const drop = given => {
  const payload = {
    data: {},
    files: [],
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    ...given
  };
  const types = Object.keys(payload.data).concat(payload.files.length > 0 ? ["Files"] : []);
  const lowered = types.map(type => type.toLowerCase());
  return {
    payload,
    accepts: options => (options?.accepts ?? []).some(type => lowered.includes(type.toLowerCase())),
    noTarget: (step, description) => new Error(`${step}: nothing at ${description} accepts ${types.length === 0 ? "a drag with no types" : types.map(type => JSON.stringify(type)).join(", ")}`)
  };
};
const written = name => name.startsWith("--") ? name : name.toLowerCase();
const unquotedUrl = /(?<![\w-])url$/i;
/**
 * Only unescaped, top-level semicolons separate declarations. Strip comments
 * except in strings and unquoted `url(...)` values. For repeated properties,
 * the last `!important` value wins, or the last value if none is important.
 */
const declarations = (style = "") => {
  const out = Object.create(null);
  const important = new Set();
  // The current declaration without comments, and where its first top-level
  // `:` and last top-level `!` are in it.
  let text = "";
  let colon = -1;
  let bang = -1;
  let depth = 0;
  let quote = "";
  const add = () => {
    if (colon !== -1) {
      const property = written(text.slice(0, colon).trim());
      const priority = bang > colon && text.slice(bang + 1).trim().toLowerCase() === "important";
      if (!important.has(property) || priority) {
        out[property] = text.slice(colon + 1).trim();
        if (priority) important.add(property);
      }
    }
    text = "";
    colon = bang = -1;
  };
  for (let i = 0; i < style.length; i++) {
    const char = style[i];
    if (char === "\\") {
      text += style.slice(i, i + 2);
      i++;
      continue;
    }
    if (quote !== "") {
      if (char === quote) quote = "";
    } else if (char === "/" && style[i + 1] === "*") {
      const close = style.indexOf("*/", i + 2);
      i = close === -1 ? style.length : close + 1;
      continue;
    } else if (char === "\"" || char === "'") quote = char;else if (char === "(" && unquotedUrl.test(text) && !/^\s*["']/.test(style.slice(i + 1))) {
      let end = i + 1;
      while (end < style.length && style[end] !== ")") {
        end += style[end] === "\\" ? 2 : 1;
      }
      text += style.slice(i, end + 1);
      i = end;
      continue;
    } else if ("([{".includes(char)) depth++;else if (")]}".includes(char)) depth--;else if (depth <= 0) {
      if (char === ";") {
        add();
        continue;
      }
      if (char === ":" && colon === -1) colon = text.length;else if (char === "!") bang = text.length;
    }
    text += char;
  }
  add();
  return out;
};
/** Custom properties keep their case; other dashed names ignore case. */
const styleProperty = name => name.includes("-") ? written(name) : cssProperty(name);
/** @internal */
export const matchers = {
  ...scene.matchers,
  toHaveValue: expected => scene.single(node => {
    const value = HtmlLocator.value(node);
    return value === expected ? undefined : `its value is ${JSON.stringify(value)}`;
  }),
  toBeChecked: (expected = true) => scene.single(node => {
    const checked = HtmlLocator.checked(node);
    return checked === expected ? undefined : `it is ${checked === undefined ? "not checkable" : checked ? "checked" : "unchecked"}`;
  }),
  toBeDisabled: (expected = true) => scene.single((node, root) => {
    const disabled = isDisabled(node, [...(pathIn(root, node) ?? [])].reverse());
    return disabled === expected ? undefined : `it is ${disabled ? "disabled" : "enabled"}`;
  }),
  toHaveAccessibleName: expected => scene.single((node, root) => {
    const name = HtmlLocator.nameOf(root, node);
    const pass = typeof expected === "string" ? name === expected : expected.test(name);
    return pass ? undefined : `its accessible name is ${JSON.stringify(name)}`;
  }),
  toHaveStyle: expected => scene.record(expected, "declaration", ({
    attrs
  }) => declarations(attrs?.style), styleProperty)
};
