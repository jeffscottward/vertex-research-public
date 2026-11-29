export type Claim = "escape-key" | "outside-press" | "focus-out" | "close-watcher" | "focus";
type CloseWatcher = EventTarget & {
    readonly destroy: () => void;
};
export interface Layer {
    readonly node: HTMLElement;
    readonly open: () => boolean;
    readonly takes: (claim: Claim) => boolean;
    readonly cancelled: () => void;
}
export interface Stack {
    readonly document: Document;
    readonly layers: Array<Layer>;
    watched: {
        readonly layer: Layer;
        readonly watcher: CloseWatcher;
    } | undefined;
    pressed: PointerEvent | undefined;
}
export declare const stackOf: (document: Document) => Stack;
export declare const claimPress: (stack: Stack, press: PointerEvent, clicked?: (click: MouseEvent) => void) => void;
export declare const handOff: (element: HTMLElement | null | undefined, visible?: boolean) => void;
export declare const topFor: (stack: Stack, claim: Claim, event?: Event) => Layer | undefined;
export declare const rewatch: (stack: Stack) => void;
export declare const join: (stack: Stack, layer: Layer, signal: AbortSignal) => void;
export {};
//# sourceMappingURL=layers.d.ts.map