import { beforeAll, describe, expect, test } from "bun:test";
import { fakeAuthKit } from "../../test/authKit";
import {
  doc,
  OTHER_USER,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import type { SessionCaller } from "../context";
import { serveRead } from "../serve";

// The card reads outside search, through the app API envelope, on a vault
// seeded with Convex documents.

const authKit = await fakeAuthKit();
let world: Scenario;
let session: SessionCaller;

const card = (savedAt: number, fields: Record<string, unknown> = {}) =>
  doc("cards", {
    userId: TEAK_USER,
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
  // The newest favorite, hidden by its tag.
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
  // Another account's card. Archived, as the list reads trust the vault to
  // hold one account's cards.
  theirs: card(50, {
    userId: OTHER_USER,
    isArchived: true,
    archivedAt: 50,
  }),
};

beforeAll(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  await world.put("cards", Object.values(seeded));
  const claims = JSON.parse(atob((await authKit.sign()).split(".")[1] ?? ""));
  session = {
    claims,
    emailVerified: true,
    owner: { status: "ok", teakUserId: TEAK_USER },
    sessionId: claims.sid,
    workosUserId: claims.sub,
  };
});

const read = async (
  name: string,
  args: unknown = {},
  caller: SessionCaller | null = session
) => {
  const response = await serveRead(world.stores, world.env, {
    kind: "app",
    name: name as never,
    body: JSON.stringify(args),
    requestUrl: "https://teak-api.test/app",
    session: caller,
  });
  return { status: response.status, body: JSON.parse(response.body) };
};

const contents = (body: { content: string }[]) => body.map((c) => c.content);

describe("cards:getCards", () => {
  test("newest saved first, without trashed, archived or hidden cards", async () => {
    const { body } = await read("cards:getCards");
    expect(contents(body)).toEqual([
      "card 800",
      "Stay curious.",
      "card 200",
      "card 100",
    ]);
  });
});

describe("cards:getCard and getCardByUrlId", () => {
  test("a card's detail, hidden or not, and null for another's or a bad ID", async () => {
    expect(
      (await read("cards:getCard", { id: seeded.taggedHidden._id })).body
        .content
    ).toBe("card 500");
    expect(
      (await read("cards:getCardByUrlId", { id: ` ${seeded.plain._id} ` })).body
        ._id
    ).toBe(seeded.plain._id);
    expect(
      (await read("cards:getCardByUrlId", { id: "nope" })).body
    ).toBeNull();
    expect(
      (await read("cards:getCard", { id: seeded.theirs._id })).body
    ).toBeNull();
    expect(
      (await read("cards:getCardByUrlId", { id: seeded.theirs._id })).body
    ).toBeNull();
  });
});
