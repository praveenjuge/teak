import { describe, expect, test } from "bun:test";
import { sha256Hex } from "@teak/shared/files/hash";
import { createMemoryBucket, runStep } from "../../test/cardProcessingKit";
import { hydrateArchivedMetadata, rawMetadataKey } from "./rawMetadata";

const CARD = { _id: "k57card1", userId: "user_1" };

const archived = async (raw: unknown, keyPrefix = "") => {
  const json = JSON.stringify(raw);
  const digest = await sha256Hex(json);
  const key = rawMetadataKey(keyPrefix, CARD, "linkPreview", digest);
  const memory = createMemoryBucket();
  memory.objects.set(key, json);
  return { digest, env: { BUCKET: memory.bucket }, json, key, memory };
};

describe("hydrateArchivedMetadata", () => {
  test("refuses an object whose content does not match its digest", async () => {
    const { digest, env, key, memory } = await archived({ title: "real" });
    memory.objects.set(key, JSON.stringify({ title: "tampered" }));
    await expect(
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
    ).rejects.toThrow("raw_metadata_hash_mismatch");
  });

  test("refuses a key outside the card's own namespace", async () => {
    const { digest, env } = await archived({ title: "x" });
    await expect(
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
    ).rejects.toThrow("raw_metadata_card_namespace_mismatch");
  });
});
