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
import type * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as Component from "../../Component.ts";
import type * as Case from "../../testing/Case.ts";
import * as Locator from "../../testing/Locator.ts";
import type * as Play from "../../testing/Play.ts";
import * as TestHost from "../../testing/TestHost.ts";
import type * as View from "../../View.ts";
import type * as Html from "../Html.ts";
import * as HtmlSubscription from "../HtmlSubscription.ts";
import type * as HtmlScene from "./HtmlScene.ts";
/**
 * The assertions `expect(locator)` offers in an `HtmlPlay`: the Play's,
 * plus checks on fields. The checks on fields want exactly one match.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Expect = HtmlScene.Expect<Effect.Effect<void, Play.StepError>>;
type KeyDetails = Partial<Omit<Html.KeyPayload, "key">>;
type DocumentKeyDetails = Partial<Omit<HtmlSubscription.GlobalPayload<Html.KeyPayload>, "key">>;
/**
 * A cursor over an HTML tree on `TestHost`: the Play's steps, plus a step
 * per user action the browser host turns into an event. Each one is an
 * interaction.
 *
 * Simulated user actions (`click`, `type`, `change`, `keydown` on an element,
 * `submit`, `focus` and `drop`) throw on inert targets, regardless of how
 * they were found. Raw events (`fire`, `fireElement`) and `blur` still reach
 * inert targets.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface HtmlPlay<Model, Msg, Events, Props = never> extends Play.Play<Model, Msg, Events, Props> {
    /**
     * Clicks the one element `target` matches, as a browser does: `pointerdown`
     * and `mousedown` run, the tree settles, then `pointerup`, `mouseup`,
     * `click` and the defaults run unless the press removed the element,
     * disabled it or made it inert. A `pointerdown` handler set with
     * `capturePointer: true` that sends a message takes the release, the click
     * and the defaults. Cancelling
     * `pointerdown` skips `mousedown` and `mouseup` (not `pointerup` or `click`); cancelling
     * `mousedown` or `mouseup` skips nothing; only a cancelled `click` skips the
     * defaults. A string means `Locator.text(target)`. Throws on a disabled
     * control or an inert element, and when nothing handles any event of the
     * click.
     */
    click(target: string | Locator.Locator): Effect.Effect<void, Play.StepError>;
    /**
     * Sets a field's value as typing does: writes `value` to the field, then
     * sends `input` with it. An `input` also sends its current `checked`.
     */
    type(locator: Locator.Locator, value: string): Effect.Effect<void, Play.StepError>;
    /**
     * Sends `change`, as a field does once its edit is committed. A string is
     * the new value; an object also sets `checked` on an `input`, and `files`
     * on a file input. `change(locator, { files })` chooses files in a file
     * input.
     */
    change(locator: Locator.Locator, value: string | Partial<Html.InputPayload>): Effect.Effect<void, Play.StepError>;
    /**
     * Presses `key`: sends `keydown` with `code`, the modifier keys, `composing`,
     * `repeat` and selection given, defaulting to `""`, `false` or `null`.
     * `editable` defaults from the matched element unless given.
     */
    keydown(locator: Locator.Locator, key: string, details?: KeyDetails): Effect.Effect<void, Play.StepError>;
    /**
     * Dispatches `keydown` on the document and settles the resulting UI work
     * without advancing `TestClock`. With `TestGlobalEvents` provided, the key
     * reaches every root sharing that source. Missing payload fields default
     * as for an element keydown, with `editable` and `defaultPrevented` false
     * and `timeStamp` `0`.
     * Fails if no document keydown listener is registered, but only the fake
     * created by `TestGlobalEvents.make` can report missing listeners.
     */
    keydown(target: "document", key: string, details?: DocumentKeyDetails): Effect.Effect<void, Play.StepError>;
    /**
     * Submits the form `locator` matches, or the one the matched element is
     * in, as pressing Enter in it would: `submit` goes to the form with the
     * fields read from the tree. No button counts as the submitter.
     */
    submit(locator: Locator.Locator): Effect.Effect<void, Play.StepError>;
    /** Sends `focus` to the element `locator` matches, which must handle it. */
    focus(locator: Locator.Locator): Effect.Effect<void, Play.StepError>;
    /** Sends `blur` to the element `locator` matches, which must handle it. */
    blur(locator: Locator.Locator): Effect.Effect<void, Play.StepError>;
    /**
     * Drops `payload` on the element `locator` matches, as `HtmlScene.drop`
     * does: to the innermost element, the matched one or an ancestor, whose
     * `dropTarget` accepts one of the drag's types. Throws when none does.
     */
    drop(locator: Locator.Locator, payload?: Partial<Html.DropPayload>): Effect.Effect<void, Play.StepError>;
    /**
     * Sends an event `element` declares, from the element `locator` matches,
     * with `detail` as the element would send it, to the innermost element
     * with a handler for it, as `HtmlScene.fireElement` does. Throws when
     * nothing handles `event` there or above.
     */
    fireElement<E extends {
        readonly [event: string]: Schema.Decoder<unknown>;
    }, K extends keyof E & string>(element: Html.CustomElementBinding<any, any, E>, locator: Locator.Locator, event: K, detail: E[K]["Encoded"]): Effect.Effect<void, Play.StepError>;
    /** Asserts on the elements `locator` matches, once the tree has settled. */
    expect(locator: Locator.Locator): Expect;
}
/**
 * Mounts `component` on `TestHost` with `props`, settles, and returns an
 * HTML cursor over it. It takes what `Play.make` takes, and runs the same
 * end check when the scope closes.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const make: <Name extends string, Props, Model, Msg, Events, R, V extends View.Elements, RP = never>(component: Component.Members<Name, Props, Model, Msg, Events, R, V, any>, props: Props | Effect.Effect<Props, never, RP>) => Effect.Effect<HtmlPlay<Model, Msg, Events, Props>, Play.StepError, R | RP | TestHost.TestHost | Scope.Scope>;
/**
 * Mounts a `Case` on `TestHost`, sends its messages, settles, and returns
 * an `HtmlPlay` cursor over it, as `Play.fromCase` does.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const fromCase: <C extends Case.AnyComponent, R>(c: Case.Case<C, R>) => Effect.Effect<HtmlPlay<Component.Model<C>, Component.Message<C>, Component.Events<C>>, Play.StepError, R | TestHost.TestHost | Scope.Scope>;
export {};
//# sourceMappingURL=HtmlPlay.d.ts.map