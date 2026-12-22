import type { Effect } from "effect";
import type { ReadError } from "../reads/appApi";
import type { WriteContext } from "./context";

export type VaultTask = (
  ctx: WriteContext,
  // biome-ignore lint/suspicious/noExplicitAny: each task checks its own JSON arguments.
  args: any
) => Effect.Effect<unknown, ReadError>;

export type VaultTasks = Record<string, VaultTask>;
