import * as Mount from "@effect/ui/Mount";
import * as Schema from "effect/Schema";
import { type Attributed } from "./attributes.ts";
export declare const itemAttribute = "data-navigation-item";
export declare const ArrowKeys: Schema.Struct<{
    readonly scope: Schema.String;
    readonly vertical: Schema.Boolean;
    readonly rtl: Schema.NullOr<Schema.Boolean>;
}>;
export type ArrowKeys = typeof ArrowKeys.Type;
export declare const linkAttrs: <B extends Attributed<B>>(builder: B, scope: string, active: boolean) => B;
export declare const moveFocus: (list: HTMLElement, event: KeyboardEvent, keys: ArrowKeys) => void;
export declare const opensPanel: (list: HTMLElement, event: KeyboardEvent, keys: ArrowKeys) => boolean;
export declare const makeTrackArrowKeys: <M = never>(name: string, onKey?: (list: HTMLElement, event: KeyboardEvent, keys: ArrowKeys) => M | undefined) => Mount.Factory<{
    readonly scope: string;
    readonly vertical: boolean;
    readonly rtl: boolean | null;
}, M, HTMLElement, never>;
//# sourceMappingURL=navigation.d.ts.map