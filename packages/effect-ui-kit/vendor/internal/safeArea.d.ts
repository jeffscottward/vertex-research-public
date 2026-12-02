export interface Point {
    readonly x: number;
    readonly y: number;
}
export interface Box {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
}
export declare const inSafeArea: (point: Point, from: Point, popup: Box, buffer?: number) => boolean;
export declare const activationDirection: (from: Box, to: Box, tolerance?: number) => string;
//# sourceMappingURL=safeArea.d.ts.map