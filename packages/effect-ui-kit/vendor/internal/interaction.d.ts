import type * as Html from "@effect/ui/html/Html";
import type * as Subscription from "@effect/ui/Subscription";
import * as Schema from "effect/Schema";
export declare const Point: Schema.Struct<{
    readonly x: Schema.Number;
    readonly y: Schema.Number;
}>;
export type Point = typeof Point.Type;
export declare const pointOf: ({ x, y }: Partial<Html.HoverPayload>) => Point | null;
export declare const methodOf: (pointerType: string) => "mouse" | "touch" | "pen" | "keyboard";
export declare const onEscape: <M>(message: M) => Subscription.Subscription<M>;
/**
 * Tracks input-method composition until `signal` aborts. Treats keyCode 229
 * and keydowns within 20 ms of compositionend as composing too, covering
 * browsers that clear isComposing before the final keydown.
 */
export declare const trackComposing: (document: Document, signal: AbortSignal) => (event: KeyboardEvent) => boolean;
export declare const onScrollbar: (target: EventTarget | null, event: MouseEvent) => boolean;
export declare const onPressClick: (document: Document, press: PointerEvent, clicked: (click: MouseEvent, end: () => void) => void, ended?: () => void) => void;
//# sourceMappingURL=interaction.d.ts.map