import { describe, expect, test } from "@teak/shared/testing/effectTest";
import { CoreOps } from "./entrypoint";
import { RPC_OPS } from "./rpcOps";

const coreOps = (env: object) =>
  Reflect.construct(CoreOps, [{ waitUntil: () => undefined }, env]) as CoreOps &
    Record<string, (params: unknown) => Promise<unknown>>;

describe("CoreOps", () => {
  test("has one method per op on its prototype, where RPC looks", () => {
    const methods = Object.getOwnPropertyNames(CoreOps.prototype).filter(
      (name) => name !== "constructor" && name !== "runCard"
    );
    expect(methods.sort()).toEqual([
      "abortMultipart",
      "capabilities",
      "checkLink",
      "completeMultipart",
      "createMultipart",
      "deleteObject",
      "deleteObjects",
      "embedUpsert",
      "extractImageText",
      "finalizeImageUpload",
      "finalizeUpload",
      "inspect",
      "scoreRelevance",
      "storeLinkedPdf",
      "storeOnboardingFiles",
      "vectorDelete",
      "vectorQuery",
      "vectorSimilar",
    ]);
    expect(methods).toHaveLength(Object.keys(RPC_OPS).length);
  });

  test("a method runs its own op with the Worker's bindings", async () => {
    const core = coreOps({ ASSETS: {}, BUCKET: {} });
    expect(await core.capabilities({})).toMatchObject({
      browser: false,
      onboardingFiles: true,
    });
    expect(
      await core.deleteObject({ key: "" }).catch((error) => error)
    ).toMatchObject({ code: "INVALID_INPUT" });
  });
});
