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
  const gateway = createCardGateway(card);
  const fakes = createFakeOps(answers);
  const env = testEnv(envFields);
  const job = testJob(env, testDeps(env, gateway.binding, fakes.ops));
  const saved = () =>
    gateway.callsTo("workflows/aiMetadata/mutations:updateCardAI").at(-1);
  return { fakes, read: () => readLinkImageText(job), saved };
};

describe("link image text", () => {
  test("AI paused: no image is sent and the card stays unread", async () => {
    const { fakes, read, saved } = setup(
      linkCard({ imageStorageKey: OG_IMAGE }),
      {},
      { AI_PAUSED: "true" }
    );
    expect(await read()).toEqual({ status: "skipped" });
    expect(fakes.calls).toEqual([]);
    expect(saved()).toBeUndefined();
  });
});
