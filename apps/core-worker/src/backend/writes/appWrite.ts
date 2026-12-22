import type { AppApiFunctionName } from "@teak/api/appApi/contract";
import type { Effect } from "effect";
import type { AppArgs } from "../reads/appApi";
import type { WriteContext } from "./context";

// An app API mutation the backend runs inside the caller's vault: a strict
// schema for its arguments, and the handler, which runs in the vault's write
// transaction (src/backend/writes/run.ts). Each domain keeps its own map (cards,
// folders, tags, highlights, settings); src/backend/writes/app.ts joins them.

export interface AppWrite<A = unknown> {
  args: AppArgs<A>;
  run: (ctx: WriteContext, args: A) => Effect.Effect<unknown, unknown>;
  /**
   * What a signed-out call is answered with, where the write doesn't
   * refuse it.
   */
  signedOut?: { value: unknown };
}

export const appWrite = <S extends AppArgs<unknown>>(
  args: S,
  run: (ctx: WriteContext, args: S["Type"]) => Effect.Effect<unknown, unknown>,
  options: { signedOut?: unknown } = {}
): AppWrite => ({
  args,
  run: run as AppWrite["run"],
  ...("signedOut" in options
    ? { signedOut: { value: options.signedOut } }
    : {}),
});

export type AppWrites = Partial<Record<AppApiFunctionName, AppWrite>>;
