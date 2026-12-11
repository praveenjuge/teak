import { describe, expect, test } from "bun:test";
import { documentTextObjectKey } from "@teak/shared/documentText";
import { inferFileFormat } from "@teak/shared/fileFormats";
import { sha256Hex } from "@teak/shared/files/hash";
import { filesCardKeyPrefix } from "@teak/shared/files/storage";
import { freezeObject, gatedEnv } from "../../deletionGate";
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

  test("a document's text is not written once account deletion has locked its key", async () => {
    const bucket = new FakeBucket();
    const env = gatedEnv(withObjectGates(testEnv({ BUCKET: bucket as never })));
    const card = makeCard({});
    const backend = createCardVault(card);
    const job = testJob(
      env,
      testDeps(env, backend.binding, createFakeOps({}).ops)
    );
    const text = "Quarterly plan";
    const key = documentTextObjectKey(
      filesCardKeyPrefix("", USER_ID),
      card._id,
      await sha256Hex(text)
    );
    expect(await freezeObject(env, key)).toBe(true);

    await expect(
      runStep(
        storeDocumentText(
          job,
          { card: card as unknown as CardDoc, keyPrefix: "" },
          { text }
        )
      )
    ).rejects.toThrow("Object writes are blocked");
    expect(bucket.objects.has(key)).toBe(false);
  });
});
