import * as View from "@effect/ui/View";
import type { Keyed } from "./attributes.ts";
export declare const keyed: <Tag extends string, Rest extends ReadonlyArray<unknown>, R, V extends string>(part: View.Part<Tag, [value: V, ...Rest], R>) => (<B extends View.PartTarget<Tag> & {
    readonly key: (key: string) => View.PartTarget<Tag>;
}>(element: B, value: V, ...rest: Rest) => ReturnType<B["attr"]>) & Pick<View.Part<Tag, [value: V, ...Rest], R>, "~R">;
export declare const valued: <Tag extends string, R, V extends string>(part: View.Part<Tag, [value: V], R>) => (<B extends Keyed<Tag>>({ element, value }: {
    readonly element: B;
    readonly value: V;
}) => ReturnType<B["attr"]>) & Pick<View.Part<Tag, [value: V], R>, "~R">;
export declare const grouped: <Tag extends string, R>(part: View.Part<Tag, [group: string], R>) => (<B extends View.PartTarget<Tag>>({ element, group }: {
    readonly element: B;
    readonly group: string;
}) => ReturnType<B["attr"]>) & Pick<View.Part<Tag, [group: string], R>, "~R">;
//# sourceMappingURL=list.d.ts.map