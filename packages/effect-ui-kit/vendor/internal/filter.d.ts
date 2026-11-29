export interface TextFilter {
    readonly contains: (text: string, query: string) => boolean;
    readonly startsWith: (text: string, query: string) => boolean;
    readonly endsWith: (text: string, query: string) => boolean;
}
type Locale = string | ReadonlyArray<string> | undefined;
export declare const textFilter: (locale?: Locale, options?: Intl.CollatorOptions) => TextFilter;
export {};
//# sourceMappingURL=filter.d.ts.map