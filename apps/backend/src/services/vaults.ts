import { Context, Data, Effect, Layer } from "effect";
import type { UserVault } from "../backend/vault/userVault";
import { tryCall } from "../boundary/call";
import { traceparentForVault } from "./clientTraces";

export type VaultStub = DurableObjectStub<UserVault>;

export class VaultCallFailed extends Data.TaggedError("VaultCallFailed")<{
  cause: unknown;
  userId: string;
}> {}

export interface VaultsShape {
  readonly call: <T>(
    userId: string,
    run: (vault: VaultStub, trace: string | undefined) => PromiseLike<T> | T
  ) => Effect.Effect<T, VaultCallFailed>;
  readonly stub: (userId: string) => VaultStub;
}

/** Each account's vault: one SQLite Durable Object, named by its user ID. */
export class Vaults extends Context.Service<Vaults, VaultsShape>()(
  "teak/Vaults"
) {
  static readonly make = (
    namespace: DurableObjectNamespace<UserVault>
  ): VaultsShape => {
    const stub = (userId: string) => namespace.getByName(userId);
    return {
      stub,
      call: (userId, run) =>
        Effect.flatMap(traceparentForVault, (trace) =>
          tryCall({
            try: () => run(stub(userId), trace),
            catch: (cause) => new VaultCallFailed({ cause, userId }),
          })
        ).pipe(
          Effect.withSpan("Vaults.call", {
            attributes: { "teak.user_id": userId },
          })
        ),
    };
  };

  static readonly layer = (namespace: DurableObjectNamespace<UserVault>) =>
    Layer.succeed(Vaults, Vaults.make(namespace));
}
