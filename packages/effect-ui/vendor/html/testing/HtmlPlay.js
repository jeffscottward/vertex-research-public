/**
 * `Play` with the HTML vocabulary: steps that send what the browser host
 * sends for each user action, and assertions on fields.
 *
 * `HtmlPlay.HtmlPlay` extends `Play.Play`, so every Play step works here.
 * Each step is the `HtmlScene` step of the same name, sent to the tree on
 * `TestHost`. `click` sends `pointerdown`, `mousedown`, `pointerup`, `mouseup` and `click`,
 * then runs the browser's defaults as `HtmlScene.click` does: it throws on a
 * disabled control, a submit button submits its form with the fields read from
 * the tree, a checkbox or radio button fires `input` and `change`, and a
 * `popovertarget` button toggles its popover.
 *
 * Some things differ from a Scene, as they do in a browser. `type` and
 * `change` write the field's `value`, and a click on a checkbox or radio
 * button its `checked`, unchecking the rest of a radio group, before the
 * event, so an uncontrolled field keeps what the user entered. A controlled
 * field goes back to what the view set once the step settles, unless the
 * Model took the edit. A `popovertarget` click opens or closes the popover,
 * so the next click sees it. `click` settles between the press (`pointerdown`,
 * `mousedown`) and the release (`pointerup`, `mouseup`, `click`, defaults), while the
 * release events run with no render between them, so a submit reads the fields
 * as they were before the click's own message. And `focus`, `blur` and the
 * browser's other events that don't bubble go to the matched element only.
 *
 * **Example** (Signing in)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html } from "@effect/ui/html"
 * import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
 * import { Locator, TestHost } from "@effect/ui/testing"
 * import { Effect, Schema } from "effect"
 *
 * const Message = UiSchema.TaggedEnum({
 *   ChangedEmail: { value: Schema.String },
 *   SubmittedForm: {}
 * })
 *
 * const SignIn = Html.component({
 *   name: "SignIn",
 *   model: Schema.Struct({ email: Schema.String, signedIn: Schema.Boolean }),
 *   message: Message
 * }).make({
 *   init: () => ({ email: "", signedIn: false }),
 *   update: ($, message) =>
 *     Message.match(message, {
 *       ChangedEmail: ({ value }) => $.evolve({ email: value }),
 *       SubmittedForm: () => $.evolve({ signedIn: true })
 *     }),
 *   view: (h, model) =>
 *     model.signedIn
 *       ? h.p(`Welcome, ${model.email}`)
 *       : h.form.on("submit", Message.SubmittedForm()).children(
 *         h.label.attr("for", "email").children("Email"),
 *         h.input.attr("id", "email").value(model.email).on("input", ({ value }) => Message.ChangedEmail({ value })),
 *         h.button.children("Sign In")
 *       )
 * })
 *
 * Effect.gen(function*() {
 *   const play = yield* HtmlPlay.make(SignIn, {})
 *   yield* play.type(HtmlLocator.label("Email"), "alice@example.com")
 *   yield* play.click(HtmlLocator.role("button", { name: "Sign In" }))
 *   yield* play.expect(Locator.text("Welcome, alice@example.com")).toExist()
 * }).pipe(Effect.scoped, Effect.provide(TestHost.layer()), Effect.runPromise)
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as controlled from "../../internal/controlled.js";
import * as internal from "../../internal/play.js";
import * as scene from "../../internal/scene.js";
import { atSite, callSite } from "../../internal/steps.js";
import * as Renderer from "../../Renderer.js";
import * as Locator from "../../testing/Locator.js";
import * as TestHost from "../../testing/TestHost.js";
import * as HtmlSubscription from "../HtmlSubscription.js";
import * as defaults from "../internal/defaults.js";
import { isCustomTag } from "../internal/elements.js";
import * as globalEvents from "../internal/globalEvents.js";
import { ownEvents } from "../internal/ownEvents.js";
import * as HtmlLocator from "./HtmlLocator.js";
import * as TestGlobalEvents from "./TestGlobalEvents.js";
class HtmlPlayCursor extends internal.PlayCursor {
  documentKeys;
  bubbles(event) {
    return !ownEvents.has(event);
  }
  findOne(locator, step) {
    const node = super.findOne(locator, step);
    defaults.refuseInert(step, this.name(step), locator.description, internal.ancestors(node));
    return node;
  }
  click(target) {
    const locator = typeof target === "string" ? Locator.text(target) : target;
    const site = callSite(this.click);
    const name = this.name("click");
    return Effect.gen({
      self: this
    }, function* () {
      let reached = false;
      let handled = false;
      let captured;
      const send = (node, event, payload = () => scene.pointer) => {
        const fired = this.dispatchEvent(node, event, payload);
        if (fired === undefined) return false;
        reached = true;
        handled ||= fired.handled;
        captured ??= fired.captured;
        return fired.prevented;
      };
      yield* this.settle;
      const [node, skipMouse] = yield* Effect.sync(() => atSite(site, () => {
        this.checkReady(name);
        const found = this.findOne(locator, "click");
        if (defaults.isClickDisabled(internal.ancestors(found))) {
          throw new Error(`${name}: ${locator.description} is disabled`);
        }
        const skipMouse = send(found, "pointerdown");
        if (!skipMouse) send(found, "mousedown", () => scene.mouse);
        return [captured ?? found, skipMouse];
      }));
      if (handled) yield* this.settle;
      yield* Effect.sync(() => atSite(site, () => {
        const container = this.root.container;
        const path = internal.ancestors(node);
        if (path.includes(container) && !defaults.isClickDisabled(path) && !HtmlLocator.isInert(path)) {
          const plan = defaults.planClickDefaults(container, node, path, locator.description);
          send(node, "pointerup");
          if (!skipMouse) send(node, "mouseup", () => scene.mouse);
          if (!send(node, "click")) {
            for (const {
              checks,
              event,
              node,
              payload
            } of plan) {
              const element = node;
              const sent = () => payload(container, node => node);
              if (checks !== undefined) {
                for (const [other, checked] of checks()) {
                  const control = other;
                  control.props.checked = checked;
                }
              } else if (event === "toggle") {
                element.props.popoverOpen = sent().open;
              }
              send(element, event, sent);
            }
          }
        }
        if (!reached) {
          throw new Error(`${name}: nothing handles "click" at ${locator.description}`);
        }
        this.recordInteraction("click", handled);
      }));
      yield* this.settle;
    });
  }
  type(locator, value) {
    return this.one("type", locator, "input", node => defaults.inputPayload(node, value), node => {
      node.props.value = value;
    });
  }
  change(locator, value) {
    return this.one("change", locator, "change", node => defaults.changePayload(node, value), (node, payload) => {
      node.props.value = payload.value;
      if ("checked" in payload) node.props.checked = payload.checked;
    });
  }
  keydown(target, key, details) {
    if (target === "document") {
      const site = callSite(this.keydown);
      const name = this.name("keydown");
      return Effect.gen({
        self: this
      }, function* () {
        yield* this.settle;
        yield* Effect.sync(() => atSite(site, () => {
          this.checkReady(name);
          const handled = this.documentKeys.down({
            ...details,
            key
          });
          if (handled === undefined) {
            throw new Error(`${name}: nothing listens for "keydown" on the document`);
          }
          this.recordInteraction("keydown", handled);
        }));
        yield* this.settle;
      });
    }
    return this.one("keydown", target, "keydown", node => defaults.keyPayload(key, details, internal.ancestors(node)));
  }
  submit(locator) {
    return this.interact("submit", () => {
      const node = this.findOne(locator, "submit");
      const container = this.root.container;
      const form = defaults.formOf(internal.ancestors(node), container);
      if (form === undefined) {
        throw new Error(`${this.name("submit")}: ${locator.description} isn't in a form`);
      }
      return [{
        node: form,
        description: `the form of ${locator.description}`,
        event: "submit",
        payload: () => defaults.formFields(container, form, undefined)
      }];
    });
  }
  focus(locator) {
    return this.one("focus", locator, "focus", () => ({}));
  }
  blur(locator) {
    return this.one("blur", locator, "blur", () => ({}));
  }
  fireElement(_element, locator, event, detail) {
    return this.one("fireElement", locator, event, () => ({
      detail
    }));
  }
  drop(locator, payload) {
    const drop = defaults.drop(payload);
    return this.interact("drop", () => {
      const target = internal.ancestors(this.findOne(locator, "drop")).find(at => Object.hasOwn(at.handlers, "drop") && drop.accepts(at.eventOptions.drop));
      if (target === undefined) {
        throw drop.noTarget(this.name("drop"), locator.description);
      }
      return [{
        node: target,
        description: `the drop target at ${locator.description}`,
        event: "drop",
        payload: () => drop.payload
      }];
    });
  }
  expect(locator) {
    return this.expectation(locator, defaults.matchers);
  }
}
// A listener is added to `upstream` too, so the events a test fires there still arrive.
const documentKeys = (upstream, shared) => {
  const own = TestGlobalEvents.make();
  const document = shared ?? own;
  return {
    source: {
      listen: (target, event, options, listener) => {
        const offUpstream = upstream.listen(target, event, options, listener);
        const offOwn = own.listen(target, event, options, listener);
        return () => {
          offOwn();
          offUpstream();
        };
      }
    },
    down: payload => {
      const result = globalEvents.observe(() => {
        document.fire("document", "keydown", payload);
      });
      return result.heard === false ? undefined : result.handled;
    }
  };
};
const htmlHost = base => {
  const plain = new WeakMap();
  return {
    ...base,
    setProp(node, name, value) {
      const element = node;
      if (base.controlled.has(name) && name !== "popoverOpen" && isCustomTag(element.tag)) {
        let values = plain.get(element);
        if (values === undefined) plain.set(element, values = new Map());
        if (values.has(name) && values.get(name) === value) return;
        values.set(name, value);
        base.setProp(node, name, value);
        controlled.want(element, name, undefined);
        return;
      }
      base.setProp(node, name, value);
    }
  };
};
/**
 * Mounts `component` on `TestHost` with `props`, settles, and returns an
 * HTML cursor over it. It takes what `Play.make` takes, and runs the same
 * end check when the scope closes.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const make = (component, props) => start(internal.begin(HtmlPlayCursor, "HtmlPlay", make, {
  component,
  props
}));
/**
 * Mounts a `Case` on `TestHost`, sends its messages, settles, and returns
 * an `HtmlPlay` cursor over it, as `Play.fromCase` does.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const fromCase = c => start(internal.begin(HtmlPlayCursor, "HtmlPlay", fromCase, c));
const start = /*#__PURE__*/Effect.fnUntraced(function* (started) {
  const {
    host
  } = yield* TestHost.TestHost;
  const keys = documentKeys(yield* HtmlSubscription.GlobalEvents, Option.getOrUndefined(yield* Effect.serviceOption(TestGlobalEvents.TestGlobalEvents)));
  const play = yield* started.pipe(Effect.provideService(Renderer.Renderer, {
    host: htmlHost(host)
  }), Effect.provideService(HtmlSubscription.GlobalEvents, keys.source));
  play.documentKeys = keys;
  return play;
});
