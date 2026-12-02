import * as Mount from "@effect/ui/Mount";
export interface PresenceMessages<M> {
    readonly showed: () => M;
    readonly started: () => M;
    readonly finished: (open: boolean) => M;
}
export declare const returningFocus: () => boolean;
export declare const makeTrackPresence: <M>(name: string, messages: PresenceMessages<M>) => Mount.Factory<{
    readonly open: boolean;
    readonly mounted: boolean;
    readonly started: boolean;
    readonly holdExit: boolean;
    readonly popupId: string;
    readonly trigger: string;
    readonly restore: boolean;
}, M, HTMLElement, never>;
//# sourceMappingURL=presence.d.ts.map