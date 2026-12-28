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
import { readLinkImageText } from "./linkText";

const OG_IMAGE = "users/user_1/cards/c/link-image/og.jpg";
const linkCard = (
  linkPreview: Record<string, unknown>,
  fields: Partial<FakeCard> = {}
) =>
  makeCard({
    metadata: { linkPreview: { status: "success", ...linkPreview } },
    type: "link",
    url: "https://example.com/talk",
    ...fields,
  });

const setup = (
  card: FakeCard,
  answers: Partial<
    Record<FilesOp, OpAnswer | ((params: Record<string, unknown>) => OpAnswer)>
  >,
  envFields: Parameters<typeof testEnv>[0] = {}
) => {
  const backend = createCardVault(card);
  const fakes = createFakeOps(answers);
  const env = testEnv(envFields);
  const job = testJob(env, testDeps(env, backend.binding, fakes.ops));
  const saved = () => backend.callsTo("updateCardAI").at(-1);
  return { fakes, read: () => runStep(readLinkImageText(job)), saved };
};

describe("link image text", () => {
  it.live("AI paused: no image is sent and the card stays unread", () =>
    Effect.gen(function* () {
      const { fakes, read, saved } = setup(
        linkCard({ imageStorageKey: OG_IMAGE }),
        {},
        { AI_PAUSED: "true" }
      );
      expect(yield* Effect.promise(() => read())).toEqual({
        status: "skipped",
      });
      expect(fakes.calls).toEqual([]);
      expect(saved()).toBeUndefined();
    })
  );
});
