import * as Mount from "@effect/ui/Mount";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
export declare const ViewportChange: Schema.Union<readonly [Schema.TaggedStruct<"Started", {
    readonly direction: Schema.NullOr<Schema.String>;
}>, Schema.TaggedStruct<"Advanced", {}>, Schema.TaggedStruct<"Ended", {}>]>;
export type ViewportChange = typeof ViewportChange.Type;
export declare const ViewportTransition: Schema.Struct<{
    readonly direction: Schema.NullOr<Schema.String>;
    readonly entered: Schema.Boolean;
}>;
export type ViewportTransition = typeof ViewportTransition.Type;
export declare const stepViewport: <M extends {
    readonly transition: ViewportTransition | null;
}>(model: M, change: ViewportChange, open: boolean) => M;
export declare const viewportContent: <Msg, R>(node: View.ElementBuilder<Msg, R, any, any>, key: string, transition: ViewportTransition | null) => View.Element<Msg, R>;
export declare const TrackViewport: Mount.Factory<{
    readonly open: boolean;
    readonly trigger: string;
    readonly side: string;
    readonly positionerId: string;
    readonly transitioning: boolean;
}, {
    readonly _tag: "Started";
    readonly direction: string | null;
} | {
    readonly _tag: "Advanced";
} | {
    readonly _tag: "Ended";
}, HTMLElement, never>;
//# sourceMappingURL=viewport.d.ts.map