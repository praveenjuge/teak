import { Effect } from "effect";
export interface JobContext {
  deadlineEpochMs: number;
  dir: string;
  input: string;
}

export const readOutput = Effect.fn("readOutput")(function* (
  path: string
): Effect.fn.Return<Uint8Array | null> {
  const file = Bun.file(path);
  if (!(yield* Effect.promise(() => file.exists())) || file.size === 0) {
    return null;
  }
  return yield* Effect.promise(() => file.bytes());
});
