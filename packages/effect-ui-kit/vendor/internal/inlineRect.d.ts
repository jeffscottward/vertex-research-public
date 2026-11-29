import type { Box, Point } from "./safeArea.ts";
export interface Lines {
    readonly lines: ReadonlyArray<Box>;
    readonly bounds: Box;
}
export declare const linesOf: (rects: ArrayLike<Box>) => Lines;
export declare const lineAt: (lines: ReadonlyArray<Box>, point: Point) => number | null;
export declare const lineUnder: (rects: ArrayLike<Box>, point: Point) => number | null;
export declare const inlineEdges: ({ bounds, lines }: Lines, side: "top" | "right" | "bottom" | "left", hit: number | null, pointed: boolean) => Box;
//# sourceMappingURL=inlineRect.d.ts.map