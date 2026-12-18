// Shared keyboard-shortcut guard: returns true when focus is inside an editable element
// so global chart or palette shortcuts never hijack typing or form controls.

const EDITABLE_TAGS: Readonly<Record<string, true>> = Object.freeze({
  INPUT: true,
  SELECT: true,
  TEXTAREA: true,
});

export const isTypingTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.contentEditable === "true" ||
    EDITABLE_TAGS[target.tagName] === true
  );
};
