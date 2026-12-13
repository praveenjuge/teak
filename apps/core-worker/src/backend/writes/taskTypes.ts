import type { WriteContext } from "./context";

// biome-ignore lint/suspicious/noExplicitAny: each task checks its own JSON arguments.
export type VaultTask = (ctx: WriteContext, args: any) => void;

export type VaultTasks = Record<string, VaultTask>;
