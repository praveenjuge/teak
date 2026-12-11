import { Context, Data, Effect, Layer } from "effect";
import type { UserVault } from "../backend/vault/userVault";

export type VaultStub = DurableObjectStub<UserVault>;

/** A call to an account's vault Durable Object threw or rejected. */
export class VaultCallFailed extends Data.TaggedError("VaultCallFailed")<{
  cause: unknown;
  userId: string;
}> {}

export interface VaultsShape {
  /** `run` against the account's vault, failing with `VaultCallFailed`. */
  readonly call: <T>(
    userId: string,
    run: (vault: VaultStub) => PromiseLike<T> | T
  ) => Effect.Effect<T, VaultCallFailed>;
  /** The vault's stub, for code that isn't on Effect yet (`vaultFor`). */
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
        Effect.tryPromise({
          try: () => Promise.resolve().then(() => run(stub(userId))),
          catch: (cause) => new VaultCallFailed({ cause, userId }),
        }).pipe(
          Effect.withSpan("Vaults.call", {
            attributes: { "teak.user_id": userId },
          })
        ),
    };
  };

  /** Built per request, from that request's `env.USER_VAULT`. */
  static readonly layer = (namespace: DurableObjectNamespace<UserVault>) =>
    Layer.succeed(Vaults, Vaults.make(namespace));
}
