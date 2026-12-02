import * as Html from "@effect/ui/html/Html";
import * as View from "@effect/ui/View";
export declare const blockers: (attribute: string) => {
    open: View.Node<never, never>;
    closed: View.Node<never, never>;
    is: (target: EventTarget | null) => target is Element;
    owns: (layer: Node, target: EventTarget | null) => boolean;
};
export declare const backdropStyle: (topLayer: boolean, pressable: boolean) => string;
export declare const dismissAttrs: (label: string | undefined, open: boolean) => {
    role: string;
    "aria-label": string;
    hidden: string | undefined;
    style: string;
};
export declare const dismissSpan: () => Html.Element<never, never, Html.Events, HTMLSpanElement, "span">;
export declare const cutPath: (holes: ReadonlyArray<DOMRect>) => string;
//# sourceMappingURL=blocker.d.ts.map