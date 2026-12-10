import type { AppApiFunctionName } from "@teak/shared/appApiContract";
import type { z } from "zod";
import type { WriteContext } from "./context";

// An app API mutation the backend runs inside the caller's vault: a strict zod
// schema for its arguments, and the handler, which runs in the vault's write
// transaction (src/backend/writes/run.ts). Each domain keeps its own map (cards,
// folders, tags, highlights, settings); src/backend/writes/app.ts joins them.

export interface AppWrite<A = unknown> {
  args: z.ZodType<A>;
  run: (ctx: WriteContext, args: A) => unknown;
  /**
   * What a signed-out call is answered with, where the write doesn't
   * refuse it.
   */
  signedOut?: { value: unknown };
}

/** A write with typed arguments. */
export const appWrite = <S extends z.ZodType>(
  args: S,
  run: (ctx: WriteContext, args: z.infer<S>) => unknown,
  options: { signedOut?: unknown } = {}
): AppWrite => ({
  args,
  run: run as AppWrite["run"],
  ...("signedOut" in options
    ? { signedOut: { value: options.signedOut } }
    : {}),
});

export type AppWrites = Partial<Record<AppApiFunctionName, AppWrite>>;
