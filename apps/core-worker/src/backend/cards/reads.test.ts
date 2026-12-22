import { beforeAll, describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import type { SessionCaller } from "../reads/context";
import { serveRead } from "../reads/serve";
import { fakeAuthKit } from "../test/authKit";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";

const authKit = await Effect.runPromise(fakeAuthKit());
let world: Scenario;
let session: SessionCaller;

const card = (savedAt: number, fields: Record<string, unknown> = {}) =>
  doc("cards", {
    content: `card ${savedAt}`,
    type: "text",
    savedAt,
    createdAt: savedAt,
    updatedAt: savedAt,
    ...fields,
  });

const KEY_ROOT = "users/teak_reader/cards";
const seeded = {
  plain: card(100),
  favorite: card(200, { isFavorited: true, pinPosition: 2 }),
  hiddenFavorite: card(250, { isFavorited: true, tags: ["secret"] }),
  quote: card(300, { type: "quote", content: "“Stay curious.”" }),
  flaggedHidden: card(400, { isHidden: true }),
  taggedHidden: card(500, { tags: ["secret"], pinPosition: 1 }),
  trashed: card(600, { isDeleted: true, deletedAt: 600 }),
  archived: card(700, { isArchived: true, archivedAt: 700 }),
  image: card(800, {
    type: "image",
    fileKey: `${KEY_ROOT}/image/file.jpg`,
    fileMetadata: {
      fileName: "file.jpg",
      fileSize: 10,
      mimeType: "image/jpeg",
    },
  }),
};

beforeAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      yield* world.put("cards", Object.values(seeded));
      const claims = JSON.parse(
        atob((yield* Effect.promise(() => authKit.sign())).split(".")[1] ?? "")
      );
      session = {
        claims,
        emailVerified: true,
        owner: { status: "ok", teakUserId: TEAK_USER },
        sessionId: claims.sid,
        workosUserId: claims.sub,
      };
    })
  )
);

const read = Effect.fnUntraced(function* (
  name: string,
  args: unknown = {},
  caller: SessionCaller | null = session
) {
  const response = yield* Effect.promise(() =>
    serveRead(world.stores, world.env, {
      kind: "app",
      name: name as never,
      body: JSON.stringify(args),
      requestUrl: "https://teak-api.test/app",
      session: caller,
    })
  );
  return { status: response.status, body: JSON.parse(response.body) };
});

const contents = (body: { content: string }[]) => body.map((c) => c.content);

describe("cards:getCards", () => {
  it.live("newest saved first, without trashed, archived or hidden cards", () =>
    Effect.gen(function* () {
      const { body } = yield* read("cards:getCards");
      expect(contents(body)).toEqual([
        "card 800",
        "Stay curious.",
        "card 200",
        "card 100",
      ]);
    })
  );
});

describe("cards:getCard and getCardByUrlId", () => {
  it.live(
    "a card's detail, hidden or not, and null for another's or a bad ID",
    () =>
      Effect.gen(function* () {
        expect(
          (yield* read("cards:getCard", { id: seeded.taggedHidden._id })).body
            .content
        ).toBe("card 500");
        expect(
          (yield* read("cards:getCardByUrlId", { id: ` ${seeded.plain._id} ` }))
            .body._id
        ).toBe(seeded.plain._id);
        expect(
          (yield* read("cards:getCardByUrlId", { id: "nope" })).body
        ).toBeNull();
      })
  );
});
