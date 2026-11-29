export interface Outside {
    readonly open: () => boolean;
    readonly anyButton?: (() => boolean) | undefined;
    readonly inside: (target: Node) => boolean;
    readonly pressed: (pointerType: string) => void;
    readonly focused?: (() => void) | undefined;
    readonly left?: (() => void) | undefined;
}
export declare const listenOutside: (node: Element, signal: AbortSignal, outside: Outside) => void;
export declare const releasedOutside: (event: MouseEvent, inside: (target: Node) => boolean, anchor: Element | null) => boolean;
//# sourceMappingURL=outside.d.ts.map