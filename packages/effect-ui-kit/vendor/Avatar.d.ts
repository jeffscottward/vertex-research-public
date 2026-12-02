/**
 * A user's picture with a fallback, such as initials or an icon, while the
 * picture loads or if it fails.
 *
 * `Avatar` is a headless component: it loads the image and waits out the
 * fallback delay, so it needs an instance.
 *
 * **Anatomy**
 *
 * | Part       | Element | Behavior                                         |
 * | :--------- | :------ | :----------------------------------------------- |
 * | `root`     | `<span>` | Holds the image and the fallback.                |
 * | `image`    | `<img>`  | Shown once the current source loads.             |
 * | `fallback` | `<span>` | Shown after the delay if the image isn't loaded. |
 *
 * Place the image and fallback inside the root. Each part takes an element
 * builder and returns it, or `undefined` if the part is hidden. Use
 * `fallback(h.span)?.children(...)` to supply the fallback content.
 * Give the image an `alt` and the fallback text or a label for its icon.
 *
 * **Loading behavior**
 *
 * Set the image source and `fallbackDelay` on the avatar. The avatar loads
 * the source through `HtmlImages.Images` before the image part is rendered, so
 * `loading="lazy"` on that part does not defer the request. The delay
 * defaults to zero.
 *
 * Use `imageLoadingStatus` in the view to style the parts. A source starts
 * as `"loading"` (including on the server), then becomes `"loaded"` or
 * `"error"`. A missing source is `"error"` immediately. The parts switch
 * without enter or exit transitions.
 *
 * **Data attributes**
 *
 * None.
 *
 * **Keyboard**
 *
 * None: an avatar isn't interactive.
 *
 * **Example** (A user's picture, with their initials until it loads)
 *
 * ```ts import.meta.vitest
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { Avatar } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const Profile = Html.component({
 *   name: "Profile",
 *   model: Schema.Null,
 *   message: Schema.Never
 * }).make({
 *   init: () => null,
 *   update: ($) => $.model,
 *   view: (h) =>
 *     Avatar(h, {
 *       props: { src: "/ada.png" },
 *       view: (avatar) =>
 *         avatar.root(h.span.class("avatar")).children(
 *           avatar.image(h.img.attr("alt", "Ada Lovelace")),
 *           avatar.fallback(h.span.class("initials"))?.children("AL")
 *         )
 *     })
 * })
 *
 * // The server can't load the image, so it draws the fallback.
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Profile, {}))
 * if (!html.includes(`<span class="initials">AL</span>`) || html.includes("<img")) {
 *   throw new Error("the server didn't draw the fallback in place of the image")
 * }
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Html from "@effect/ui/html/Html";
import * as Schema from "effect/Schema";
/**
 * The image source and fallback delay for an `Avatar`.
 *
 * **Details**
 *
 * - `src`, `srcSet`, `sizes`, `crossOrigin` and `referrerPolicy`: the
 *   image, as the `<img>` attributes of the same names. The avatar loads
 *   it, and the image part sets them. Without a `src` or a `srcSet`, the
 *   status is `"error"` immediately.
 * - `fallbackDelay`: how long, in milliseconds, the fallback waits before
 *   it shows, so a fast image doesn't flash it. `0` by default. Once it
 *   has passed, the fallback shows whenever the image isn't loaded.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const AvatarProps: Schema.Struct<{
    readonly src: Schema.optional<Schema.String>;
    readonly srcSet: Schema.optional<Schema.String>;
    readonly sizes: Schema.optional<Schema.String>;
    readonly crossOrigin: Schema.optional<Schema.Literals<readonly ["anonymous", "use-credentials"]>>;
    readonly referrerPolicy: Schema.optional<Schema.String>;
    readonly fallbackDelay: Schema.optional<Schema.Number>;
}>;
/**
 * The props of an `Avatar`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AvatarProps = typeof AvatarProps.Type;
/**
 * Where the avatar's image stands: `"loading"` until it settles, then
 * `"loaded"` or `"error"`. An image without a `src` or a `srcSet` is
 * `"error"`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AvatarImageLoadingStatus = "loading" | "loaded" | "error";
/**
 * A `<span>` the avatar's root and fallback accept, from the consumer's
 * `h.span`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AvatarSpan<Msg, R = never> = Html.Element<Msg, R, Html.EventsOf<"span">, HTMLSpanElement, "span">;
/**
 * An `<img>` the avatar's image accepts, from the consumer's `h.img`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AvatarImg<Msg, R = never> = Html.VoidElement<Msg, R, Html.EventsOf<"img">, HTMLImageElement, "img">;
/**
 * A headless avatar. Call it with the consumer's `h` and a `view` closure
 * that draws the root with `avatar.root(h.span)`, with the image,
 * `avatar.image(h.img)`, and the fallback, `avatar.fallback(h.span)?.children(...)`,
 * as its children.
 *
 * **Details**
 *
 * The avatar loads the image through `HtmlImages.Images`, and the image shows
 * once it has loaded. Until then, or when it fails, the fallback shows,
 * after `fallbackDelay`. On the server, and on a host without a loader,
 * the image never loads, so the fallback shows. A `TestHost` test settles
 * the load with `TestImages` from `@effect/ui/html/testing`.
 *
 * The image's own attributes win over the consumer's, set before the part
 * or chained after it: `src`, `srcset`, `sizes`, `crossorigin` and
 * `referrerpolicy`, including the ones the props leave out. The image
 * writes them when it's built, so the shown image is the one the avatar
 * loaded. They come after the consumer's attributes, with `src` last,
 * because a browser may start fetching as soon as `src` is set.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Avatar: import("@effect/ui/Component").Headless<{
    readonly src?: string | undefined;
    readonly srcSet?: string | undefined;
    readonly sizes?: string | undefined;
    readonly crossOrigin?: "anonymous" | "use-credentials" | undefined;
    readonly referrerPolicy?: string | undefined;
    readonly fallbackDelay?: number | undefined;
}, never, {
    imageLoadingStatus: AvatarImageLoadingStatus;
    root: <Msg, R = never>(element: AvatarSpan<Msg, R>) => AvatarSpan<Msg, R>;
    image: <Msg, R = never>(element: AvatarImg<Msg, R>) => AvatarImg<Msg, R> | undefined;
    fallback: <Msg, R = never>(element: AvatarSpan<Msg, R>) => AvatarSpan<Msg, R> | undefined;
}, never, never, never, never, never, never>;
//# sourceMappingURL=Avatar.d.ts.map