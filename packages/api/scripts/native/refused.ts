import { Data, Result } from "effect";

/** A `/v1` schema the Swift and Kotlin generators can't write. */
export class NativeModelRefused extends Data.TaggedError("NativeModelRefused")<{
  readonly message: string;
}> {}

export const refused = (message: string) =>
  Result.fail(new NativeModelRefused({ message }));
