import * as HtmlSubscription from "@effect/ui/html/HtmlSubscription";
import * as Predicate from "effect/Predicate";
export const detachedChannel = name => {
  const tag = Symbol(name);
  const typeOf = popupId => `effect-ui-kit:${name}:${popupId}`;
  return {
    send: (document, popupId, message) => {
      document.dispatchEvent(new CustomEvent(typeOf(popupId), {
        detail: {
          [tag]: message
        }
      }));
    },
    subscription: popupId => HtmlSubscription.onCustomEvent(typeOf(popupId), ({
      detail
    }) => Predicate.hasProperty(detail, tag) ? detail[tag] : undefined)
  };
};
