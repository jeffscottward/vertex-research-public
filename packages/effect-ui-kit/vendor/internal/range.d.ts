import * as View from "@effect/ui/View";
export declare const clamp: (value: number, min: number, max: number) => number;
export declare const placeInRange: (value: number, min: number, max: number) => {
    readonly value: number;
    readonly percentage: number;
};
export declare const percentText: (percentage: number) => string;
export declare const cssPercent: (percentage: number) => string;
export declare const indicatorSize: (percentage: number) => string;
export declare const fillValue: <Msg, R, Handlers, HostNode, Tag extends string>(node: View.ContainerBuilder<Msg, R, Handlers, HostNode, Tag>, text: string | undefined) => View.ContainerBuilder<Msg, R, Handlers, HostNode, Tag>;
export declare const nvdaLabel: View.Node<never, never>;
//# sourceMappingURL=range.d.ts.map