import * as Cause from "effect/Cause";
import type * as Command from "../Command.ts";
import * as Kernel from "./kernel.ts";
type CleanupFailed = (path: string, command: string, cause: Cause.Cause<unknown>) => unknown;
export declare const issue: (inst: Kernel.Instance, command: Command.Command<any, any>, issued: Kernel.Issued, message: string | undefined, cleanupFailed: CleanupFailed) => void;
export {};
//# sourceMappingURL=commandRun.d.ts.map