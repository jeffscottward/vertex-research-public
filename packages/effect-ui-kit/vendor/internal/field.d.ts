import * as View from "@effect/ui/View";
interface FieldProps {
    readonly checked: boolean;
    readonly disabled?: boolean | undefined;
    readonly name?: string | undefined;
    readonly value?: string | undefined;
    readonly uncheckedValue?: string | undefined;
    readonly form?: string | undefined;
}
export declare const field: (props: FieldProps) => View.Node<never> | undefined;
export declare const withoutField: <Msg, R>(control: View.Element<Msg, R>) => View.Element<Msg, R>;
export {};
//# sourceMappingURL=field.d.ts.map