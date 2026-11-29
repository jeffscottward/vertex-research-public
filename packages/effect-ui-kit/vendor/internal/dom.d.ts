export declare const isElement: (node: unknown) => node is Element;
export declare const rootOf: (node: Element) => Document | ShadowRoot;
export declare const focusedOf: (node: Element) => Element | null;
export declare const listenTrees: <K extends keyof DocumentEventMap>(node: Element, type: K, handler: (event: DocumentEventMap[K]) => void, options: AddEventListenerOptions) => void;
export declare const isHTMLElement: (node: unknown) => node is HTMLElement;
export declare const elementOf: (target: EventTarget | null) => Element | null;
export declare const perDocument: <A>(make: (document: Document) => A) => (document: Document) => A;
export declare const focusVisible: (element: Element) => boolean;
export declare const activeOf: (root: Document | ShadowRoot) => Element | null;
export declare const radioGroup: (element: HTMLElement) => Array<HTMLInputElement>;
export declare const onRange: (event: Event) => boolean;
export declare const focusable: (element: HTMLElement) => boolean;
export declare const tabbablesIn: (root: Element) => Array<HTMLElement>;
export declare const tabStopsIn: (root: Element) => Array<HTMLElement>;
export declare const trapTab: (event: KeyboardEvent, root: HTMLElement) => void;
export declare const byAttribute: (root: Document | ShadowRoot, name: string, value: string) => HTMLElement | null;
export declare const focusFinal: (root: Document | ShadowRoot, popupId: string, fallback: HTMLElement | null, lost: boolean, keyboard: boolean) => void;
type StyleName = Exclude<{
    [K in keyof CSSStyleDeclaration]: CSSStyleDeclaration[K] extends string ? K : never;
}[keyof CSSStyleDeclaration], number>;
export declare const saved: (element: HTMLElement, names: ReadonlyArray<StyleName>) => () => void;
export declare const override: (element: HTMLElement, styles: Readonly<Record<string, string>>, priority?: string) => () => void;
export declare const followPointer: (node: HTMLElement, pointer: number, onMove: (event: PointerEvent) => void, onEnd: (event: Event) => void) => () => void;
export {};
//# sourceMappingURL=dom.d.ts.map