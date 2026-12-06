import { describe, expect, test } from "bun:test";
import { filesCardKeyPrefix, sha256Hex } from "@teak/files-protocol";
import { documentTextObjectKey } from "@teak/shared/documentText";
import { inferFileFormat } from "@teak/shared/fileFormats";
import { freezeObject, gatedEnv } from "../../deletionGate";
import {
  createCardGateway,
  createFakeOps,
  makeCard,
  testDeps,
  testEnv,
  testJob,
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
    const gateway = createCardGateway(card);
    const job = testJob(
      env,
      testDeps(env, gateway.binding, createFakeOps({}).ops)
    );
    const text = "Quarterly plan";
    const key = documentTextObjectKey(
      filesCardKeyPrefix("", card.userId),
      card._id,
      await sha256Hex(text)
    );
    expect(await freezeObject(env, key)).toBe(true);

    await expect(
      storeDocumentText(
        job,
        { card: card as unknown as CardDoc, keyPrefix: "" },
        { text }
      )
    ).rejects.toThrow("Object writes are blocked");
    expect(bucket.objects.has(key)).toBe(false);
  });
});
