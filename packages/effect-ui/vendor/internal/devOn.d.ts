import type * as View from "../View.ts";
import type { Instance, Rec } from "./kernel.ts";
export declare const dev: boolean;
export declare const checkKeys: (path: string, views: ReadonlyArray<View.Node<any, any>>) => void;
export declare const checkPaths: (inst: Instance, tree: View.Node<any, any>) => Instance | undefined;
export declare const checkPlaced: (author: Instance) => void;
export declare const checkContent: (path: string, views: ReadonlyArray<View.Node<any, any>>) => void;
export declare const checkShown: (path: string, recs: ReadonlyArray<Rec>, content?: boolean) => void;
export declare const checkLayers: (inst: Instance, layers: ReadonlyArray<Pick<View.Element<any, any>, "eventOptions"> & {
    readonly owner?: View.Owner;
}>) => void;
export declare const checkFallback: (path: string, view: View.Child<any, any>) => void;
export declare const checkDeclarer: (inst: Instance, view: View.Outlet) => void;
//# sourceMappingURL=devOn.d.ts.map