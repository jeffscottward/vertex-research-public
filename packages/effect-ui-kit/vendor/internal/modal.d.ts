export declare const modalOf: (props: {
    readonly modal?: boolean | "trap-focus" | undefined;
    readonly topLayer?: boolean | undefined;
}) => boolean | "trap-focus";
export declare const nextLayerOrder: () => number;
export declare const hideOthers: (inside: Element, order: number, also?: ReadonlyArray<Element>) => () => void;
export declare const holdScroll: (node: HTMLElement, touch: boolean) => () => void;
export declare const holdLayer: (node: HTMLElement, order: number, options: {
    readonly scroll: boolean;
    readonly touch: boolean;
    readonly hide: ReadonlyArray<Element> | undefined;
}) => () => void;
export declare const lockScroll: (document: Document) => () => void;
//# sourceMappingURL=modal.d.ts.map