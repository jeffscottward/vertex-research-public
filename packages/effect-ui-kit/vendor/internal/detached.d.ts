import type * as Subscription from "@effect/ui/Subscription";
export interface DetachedChannel<M> {
    readonly send: (document: Document, popupId: string, message: M) => void;
    readonly subscription: (popupId: string) => Subscription.Subscription<M>;
}
export declare const detachedChannel: <M>(name: string) => DetachedChannel<M>;
//# sourceMappingURL=detached.d.ts.map