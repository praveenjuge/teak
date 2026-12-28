import { vectorShardBinding } from "@teak/shared/files/embeddings";
import { Context, Layer } from "effect";

export interface VectorIndexesShape {
  readonly forShard: (shard: number) => Vectorize | undefined;
}

export class VectorIndexes extends Context.Service<
  VectorIndexes,
  VectorIndexesShape
>()("teak/VectorIndexes") {
  static readonly make = (env: object): VectorIndexesShape => ({
    forShard: (shard) =>
      (env as Record<string, Vectorize | undefined>)[vectorShardBinding(shard)],
  });

  static readonly layer = (env: object) =>
    Layer.succeed(VectorIndexes, VectorIndexes.make(env));
}
