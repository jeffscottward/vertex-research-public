import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
export declare const TrackKeyboardArgs: {
    open: Schema.Boolean;
    modal: Schema.Union<readonly [Schema.Boolean, Schema.Literal<"trap-focus">]>;
    popupId: Schema.String;
};
export type TrackKeyboardArgs = Schema.Struct<typeof TrackKeyboardArgs>["Type"];
export declare const popupAttribute = "data-drawer-popup";
export declare const insetProperty = "--drawer-keyboard-inset";
export declare const trackKeyboard: (node: HTMLElement, args: TrackKeyboardArgs, changes: Stream.Stream<TrackKeyboardArgs>) => Stream.Stream<never>;
//# sourceMappingURL=drawerKeyboard.d.ts.map