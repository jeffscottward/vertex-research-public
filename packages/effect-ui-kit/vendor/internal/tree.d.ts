import * as View from "@effect/ui/View";
export type Rewrite = (node: View.Node<any, any>) => View.Node<any, any> | undefined;
export declare const rewrite: <N extends View.Node<any, any>>(node: N, f: Rewrite) => N;
export declare const find: (node: View.Node<any, any>, f: (element: View.Element<any, any>) => boolean) => View.Element<any, any> | undefined;
export declare const buildOwn: <Msg, R>(node: View.ElementBuilder<Msg, R, any, any>) => {
    readonly layer: View.Owned;
    readonly built: View.Element<Msg, R>;
    readonly own: View.Element<any, any> | undefined;
};
export declare const carries: (element: View.Element<any, any>, layers: ReadonlySet<View.Owned>) => boolean;
export declare const setTokensOn: <N extends View.Node<any, any>>(node: N, layers: ReadonlyMap<View.Owned, string | undefined>, name: string, value: string | undefined) => N;
//# sourceMappingURL=tree.d.ts.map