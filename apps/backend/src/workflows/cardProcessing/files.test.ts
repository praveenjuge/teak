import { inferFileFormat } from "@teak/shared/files/fileFormats";
import { sha256Hex } from "@teak/shared/files/hash";
import { filesCardKeyPrefix } from "@teak/shared/files/storage";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { freezeObject, gatedEnv } from "../../deletionGate/deletionGate";
import { documentTextObjectKey } from "../../storage/documentText";
import {
  createCardVault,
  createFakeOps,
  makeCard,
  runStep,
  testDeps,
  testEnv,
  testJob,
  USER_ID,
} from "../../test/cardProcessingKit";
import { failureText } from "../../test/effects";
import { FakeBucket, withObjectGates } from "../../test/testsupport";
import type { CardDoc } from "./context";
import { storeDocumentText } from "./files";

describe("document text", () => {
  const pdf = inferFileFormat({
    fileName: "report.pdf",
    mimeType: "application/pdf",
  });
  if (!pdf) {
    throw new Error("pdf format missing");
  }

  it.live(
    "a document's text is not written once account deletion has locked its key",
    () =>
      Effect.gen(function* () {
        const bucket = new FakeBucket();
        const env = gatedEnv(
          withObjectGates(testEnv({ BUCKET: bucket as never }))
        );
        const card = makeCard({});
        const backend = createCardVault(card);
        const job = testJob(
          env,
          testDeps(env, backend.binding, createFakeOps({}).ops)
        );
        const text = "Quarterly plan";
        const key = documentTextObjectKey(
          filesCardKeyPrefix("", USER_ID),
          card.id,
          yield* Effect.promise(() => sha256Hex(text))
        );
        expect(yield* Effect.promise(() => freezeObject(env, key))).toBe(true);

        expect(
          yield* failureText(
            Effect.promise(() =>
              runStep(
                storeDocumentText(
                  job,
                  { card: card as unknown as CardDoc, keyPrefix: "" },
                  { text }
                )
              )
            )
          )
        ).toContain("Object writes are blocked");
        expect(bucket.objects.has(key)).toBe(false);
      })
  );
});
