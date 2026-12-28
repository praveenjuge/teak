import type { Effect } from "effect";
import type { AppArgs } from "../reads/appApi";
import type { WriteContext } from "./context";

// A write the backend runs inside the caller's vault: a strict schema for
// its arguments, and the handler, which runs in the vault's write
// transaction (src/backend/writes/run.ts).

export interface AppWrite<A = unknown> {
  args: AppArgs<A>;
  run: (ctx: WriteContext, args: A) => Effect.Effect<unknown, unknown>;
}

export const appWrite = <S extends AppArgs<unknown>>(
  args: S,
  run: (ctx: WriteContext, args: S["Type"]) => Effect.Effect<unknown, unknown>
): AppWrite => ({ args, run: run as AppWrite["run"] });
