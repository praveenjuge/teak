import { vectorShardBinding } from "@teak/shared/files/embeddings";
import { Context, Layer } from "effect";

export interface VectorIndexesShape {
  /** The shard's Vectorize index (`CARD_VECTORS_<n>`), or undefined unbound. */
  readonly forShard: (shard: number) => Vectorize | undefined;
}

/** The card vector indexes, one Vectorize binding per shard. */
export class VectorIndexes extends Context.Service<
  VectorIndexes,
  VectorIndexesShape
>()("teak/VectorIndexes") {
  static readonly make = (env: object): VectorIndexesShape => ({
    forShard: (shard) =>
      (env as Record<string, Vectorize | undefined>)[vectorShardBinding(shard)],
  });

  /** Built per request, from that request's `env`. */
  static readonly layer = (env: object) =>
    Layer.succeed(VectorIndexes, VectorIndexes.make(env));
}
