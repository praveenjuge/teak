import { filesCardKeyPrefix } from "@teak/shared/files/storage";
import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { filesSuccessEnvelope } from "../../protocol";
import { setUpNewAccount } from "../account/signup";
import { accountStorageObjects } from "../global/schema";
import { selectRows } from "../test/storage";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { vaultSetupStartedAt } from "../vault/setup";
import { type BackgroundEnv, backgroundContext } from "./context";
import { dispatchSpecFor } from "./dispatch";
import { ONBOARDING_CARDS, ONBOARDING_TAG } from "./onboardingCards";
import "./kinds";
import { bucketServing, coreOps } from "../test/coreOps";

// The `addOnboardingCards` outbox kind in a test vault: a new account's
// getting-started cards, with the Core Worker faked behind `CORE` (its
// signed ops, and the upload route the document's text is stored through).

let world: Scenario;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);

const STORED = `${filesCardKeyPrefix("", TEAK_USER)}/stored/`;
const PDF_TEXT = "Search by color, type, tag and site.";

const fakeCore = ({ declines = false } = {}) => {
  const ops: { op: string; params: any }[] = [];
  const storage = bucketServing();
  const respond = (_url: string, init: RequestInit): Response => {
    const { op, params } = JSON.parse(String(init.body));
    ops.push({ op, params });
    if (op === "store-onboarding-files") {
      return declines
        ? Response.json(
            { ok: false, error: { code: "not_found", message: "no" } },
            { status: 404 }
          )
        : Response.json(
            filesSuccessEnvelope("test", {
              cards: params.cards.map((card: any) => ({
                onboarding: card.onboarding,
                stored: true,
                files: card.files.map((file: any) => ({
                  key: file.key,
                  size: 4096,
                })),
              })),
            })
          );
    }
    if (op === "inspect") {
      return Response.json(
        filesSuccessEnvelope("test", {
          text: PDF_TEXT,
          facts: { pageCount: 1 },
        })
      );
    }
    return Response.json(filesSuccessEnvelope("test", {}));
  };
  const fetcher = coreOps({
    fetch: (url: string, init: RequestInit) =>
      Promise.resolve(respond(url, init)),
  });
  return { bucket: storage.bucket, fetcher, ops, puts: storage.written };
};

const bg = (env: Partial<BackgroundEnv> = {}) =>
  backgroundContext(world.writeStores, { ...world.env, ...env }, TEAK_USER);

const signUpAndRun = Effect.fnUntraced(function* (env: Partial<BackgroundEnv>) {
  const context = bg(env);
  yield* context.writing((ctx) =>
    setUpNewAccount(ctx, {
      email: "reader@example.com",
      teakUserId: TEAK_USER,
    })
  );
  const [row] = documents(world, vault.workflowDispatches).filter(
    (dispatch) => dispatch.kind === "addOnboardingCards"
  );
  const spec = dispatchSpecFor("addOnboardingCards");
  if (spec?.delivery !== "call" || !row) {
    throw new Error("addOnboardingCards isn't a registered call");
  }
  yield* runDispatchCall(spec.run(context, row as never));
  return { context, row, spec };
});

const cardsBy = () =>
  new Map(documents(world, vault.cards).map((card) => [card.onboarding, card]));

const runDispatchCall = (ran: Promise<void> | Effect.Effect<void, unknown>) =>
  Effect.isEffect(ran) ? ran : Effect.promise(() => ran);

describe("addOnboardingCards", () => {
  it.live("stores the files and adds every card, finished, in Start here", () =>
    Effect.gen(function* () {
      const core = fakeCore();
      yield* signUpAndRun({ BUCKET: core.bucket, CORE: core.fetcher });

      const stored = core.ops.find((op) => op.op === "store-onboarding-files");
      const keys = stored?.params.cards.flatMap((card: any) =>
        card.files.map((file: any) => file.key)
      );
      expect(keys.every((key: string) => key.startsWith(STORED))).toBe(true);
      const owned = yield* selectRows<{ key: string }>(
        world.stores.global,
        accountStorageObjects
      );
      expect(owned.map((row) => row.key).sort()).toEqual([...keys].sort());

      const folders = documents(world, vault.folders);
      expect(folders.map((folder) => [folder.name, folder.kind])).toEqual([
        ["Start here", "manual"],
        ["Moodboard", "smart"],
      ]);
      const cards = cardsBy();
      expect([...cards.keys()].sort()).toEqual(
        ONBOARDING_CARDS.map((card) => card.onboarding).sort()
      );
      for (const card of cards.values()) {
        expect(card.tags).toEqual([ONBOARDING_TAG]);
        expect(card.folderIds).toEqual([folders[0]?.id]);
        expect(card.metadataStatus).toBe("completed");
      }
      const image = cards.get("image");
      expect(image?.fileKey).toStartWith(`${STORED}file/`);
      expect(image?.fileMetadata.fileSize).toBe(4096);
      expect(cards.get("audio")?.aiTranscriptCharCount).toBeGreaterThan(0);
      expect(
        cards.get("link")?.metadata.linkPreview.screenshotStorageKey
      ).toStartWith(`${STORED}screenshot/`);
      const document = cards.get("document");
      expect(document?.hasExtractedText).toBe(true);
      expect(core.puts).toHaveLength(1);
      expect(
        documents(world, vault.cardTextContents).find(
          (row) => row.kind === "document"
        )?.text
      ).toBe(PDF_TEXT);
      expect(yield* vaultSetupStartedAt(world.stores.vault)).toBeNull();
    })
  );

  it.live("a second run adds nothing and deletes what it stored", () =>
    Effect.gen(function* () {
      const core = fakeCore();
      const { context, row, spec } = yield* signUpAndRun({
        BUCKET: core.bucket,
        CORE: core.fetcher,
      });
      if (spec.delivery !== "call") {
        throw new Error("not a call");
      }
      yield* runDispatchCall(spec.run(context, row as never));
      expect(documents(world, vault.cards)).toHaveLength(
        ONBOARDING_CARDS.length
      );
      expect(core.ops.at(-1)?.op).toBe("delete-objects");
    })
  );

  it.live("without stored files, adds the cards that need none", () =>
    Effect.gen(function* () {
      const core = fakeCore({ declines: true });
      yield* signUpAndRun({ BUCKET: core.bucket, CORE: core.fetcher });
      const cards = cardsBy();
      expect([...cards.keys()].sort()).toEqual([
        "link",
        "palette",
        "quote",
        "welcome",
      ]);
      // The link is processed instead of shown finished.
      expect(cards.get("link")?.metadataStatus).toBe("pending");
      expect(cards.get("link")?.metadata).toBeUndefined();
      expect(
        documents(world, vault.workflowDispatches).some(
          (dispatch) => dispatch.kind === "cardProcessing"
        )
      ).toBe(true);
    })
  );
});
