export declare const keepOnTop: (element: HTMLElement) => () => void;
export declare const inKept: (target: Node) => boolean;
export declare const raiseAbove: (shown: Element) => void;
export declare const raiseAboveShown: (shown: Element, signal: AbortSignal) => void;
export declare const portalBox: string;
export declare const atDocumentOrigin = "position:absolute;inset:0 auto auto 0";
export declare const layered: <B extends {
    readonly attr: (name: string, value: string | undefined) => B;
    readonly popover: (mode: "manual", open: boolean) => B;
}>(builder: B, topLayer: boolean, shown: boolean) => B;
export declare const inPlaceBox: string;
export declare const portalStyle: (topLayer: boolean, positionMethod: string | undefined) => string;
//# sourceMappingURL=topLayer.d.ts.map