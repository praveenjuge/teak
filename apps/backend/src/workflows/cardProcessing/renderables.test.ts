import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { FilesOp } from "../../ops/ops";
import {
  createCardVault,
  createFakeOps,
  type FakeCard,
  makeCard,
  type OpAnswer,
  runStep,
  testDeps,
  testEnv,
  testJob,
} from "../../test/cardProcessingKit";
import { extractPaletteFromImage, generateRenderables } from "./renderables";

const setup = (
  fields: Partial<FakeCard> | null,
  answers: Partial<Record<FilesOp, OpAnswer>> = {},
  handlers: Parameters<typeof createCardVault>[1] = {}
) => {
  const card = fields
    ? makeCard({
        processingStatus: { renderables: { status: "pending" } },
        ...fields,
      })
    : null;
  const backend = createCardVault(card, handlers);
  const fakes = createFakeOps(answers);
  const env = testEnv();
  const job = testJob(env, testDeps(env, backend.binding, fakes.ops));
  const lastCall = (name: string) =>
    backend.callsTo(`workflows/steps/renderables/mutations:${name}`).at(-1)
      ?.args;
  return {
    card,
    colors: () =>
      backend.callsTo("updateCardColors").map((call) => call.args.colors),
    backend,
    fakes,
    lastCall,
    run: (cardType: string) => runStep(generateRenderables(job, cardType)),
    runPalette: () => runStep(extractPaletteFromImage(job)),
  };
};

describe("renderables", () => {
  describe("the stage", () => {
    it.live("is sent alone, so a parallel metadata write survives", () =>
      Effect.gen(function* () {
        const { backend, run } = setup({ type: "text" });
        yield* Effect.promise(() => run("text"));
        const sent = backend.callsTo("updateCardProcessing").at(-1)
          ?.args.processingStatus;
        expect(Object.keys(sent as object)).toEqual(["renderables"]);
      })
    );
  });
});
