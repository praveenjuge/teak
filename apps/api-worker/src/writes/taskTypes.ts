import type { WriteContext } from "./context";

/** A vault task: a write the vault's alarm runs once it is due. */
// biome-ignore lint/suspicious/noExplicitAny: each task checks its own JSON arguments.
export type VaultTask = (ctx: WriteContext, args: any) => void;

export type VaultTasks = Record<string, VaultTask>;
