import { sha256Hex } from "@teak/shared/files/hash";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Result } from "effect";
import { createMemoryBucket, runStep } from "../../test/cardProcessingKit";
import { failureText } from "../../test/effects";
import { hydrateArchivedMetadata, rawMetadataKey } from "./rawMetadata";

const CARD = { id: "k57card1", userId: "user_1" };

const archived = Effect.fnUntraced(function* (raw: unknown, keyPrefix = "") {
  const json = JSON.stringify(raw);
  const digest = yield* Effect.promise(() => sha256Hex(json));
  const key = Result.getOrThrow(
    rawMetadataKey(keyPrefix, CARD, "linkPreview", digest)
  );
  const memory = createMemoryBucket();
  memory.objects.set(key, json);
  return { digest, env: { BUCKET: memory.bucket }, json, key, memory };
});

describe("hydrateArchivedMetadata", () => {
  it.live("refuses an object whose content does not match its digest", () =>
    Effect.gen(function* () {
      const { digest, env, key, memory } = yield* archived({ title: "real" });
      memory.objects.set(key, JSON.stringify({ title: "tampered" }));
      expect(
        yield* failureText(
          Effect.promise(() =>
            runStep(
              hydrateArchivedMetadata(
                env,
                { keyPrefix: "", userId: CARD.userId },
                {
                  ...CARD,
                  metadata: {
                    linkPreview: { rawSha256: digest, rawStorageKey: key },
                  },
                }
              )
            )
          )
        )
      ).toContain("raw_metadata_hash_mismatch");
    })
  );

  it.live("refuses a key outside the card's own namespace", () =>
    Effect.gen(function* () {
      const { digest, env } = yield* archived({ title: "x" });
      expect(
        yield* failureText(
          Effect.promise(() =>
            runStep(
              hydrateArchivedMetadata(
                env,
                { keyPrefix: "", userId: CARD.userId },
                {
                  ...CARD,
                  metadata: {
                    linkPreview: {
                      rawSha256: digest,
                      rawStorageKey: `users/other/cards/k57card1/raw-linkPreview/${digest}.json`,
                    },
                  },
                }
              )
            )
          )
        )
      ).toContain("raw_metadata_card_namespace_mismatch");
    })
  );
});
