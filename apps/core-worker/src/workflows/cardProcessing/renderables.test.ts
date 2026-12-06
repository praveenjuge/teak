import { describe, expect, test } from "bun:test";
import type { FilesOp } from "../../opSpecs";
import {
  createCardGateway,
  createFakeOps,
  type FakeCard,
  makeCard,
  type OpAnswer,
  testDeps,
  testEnv,
  testJob,
} from "../../test/cardProcessingKit";
import { extractPaletteFromImage, generateRenderables } from "./renderables";

const setup = (
  fields: Partial<FakeCard> | null,
  answers: Partial<Record<FilesOp, OpAnswer>> = {},
  handlers: Parameters<typeof createCardGateway>[1] = {}
) => {
  const card = fields
    ? makeCard({
        processingStatus: { renderables: { status: "pending" } },
        ...fields,
      })
    : null;
  const gateway = createCardGateway(card, handlers);
  const fakes = createFakeOps(answers);
  const env = testEnv();
  const job = testJob(env, testDeps(env, gateway.binding, fakes.ops));
  const lastCall = (name: string) =>
    gateway.callsTo(`workflows/steps/renderables/mutations:${name}`).at(-1)
      ?.args;
  return {
    card,
    colors: () =>
      gateway
        .callsTo("workflows/aiMetadata/mutations:updateCardColors")
        .map((call) => call.args.colors),
    gateway,
    fakes,
    lastCall,
    run: (cardType: string) => generateRenderables(job, cardType),
    runPalette: () => extractPaletteFromImage(job),
  };
};

describe("renderables", () => {
  describe("the stage", () => {
    test("is sent alone, so a parallel metadata write survives", async () => {
      const { gateway, run } = setup({ type: "text" });
      await run("text");
      const sent = gateway.callsTo("ai/mutations:updateCardProcessing").at(-1)
        ?.args.processingStatus;
      expect(Object.keys(sent as object)).toEqual(["renderables"]);
    });
  });
});
