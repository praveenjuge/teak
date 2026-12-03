import { afterAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost:3000/settings" });

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { getFunctionName } = await import("convex/server");
const { appPagesKey, getQueryClient } = await import("../appQueryClient");
const { firstLoadQueries } = await import("../firstLoadQueries");
const { prefetchFirstQueries } = await import("../routePrefetch");

const FOLDER_ID = "folder_m";
const page = { page: [{ _id: "card_1" }], isDone: true, continueCursor: null };

beforeEach(() => {
  getQueryClient().clear();
  transport.reset();
  transport.seed("auth:getAuthUser", { _id: "teak_A" });
  transport.seed("auth:getCardCreationStatus", { canCreateCard: true });
  transport.seed("card/vaultSetup:getVaultSetup", null);
  transport.seed("cards:getPinnedCards", []);
  transport.seed("folders:getFolder", { _id: FOLDER_ID, kind: "manual" });
  transport.seed("cards:searchCardsPaginated", page);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const cardReadsFor = (folderId: string) =>
  transport.requests.filter(
    ({ path, args }) =>
      path === "cards:searchCardsPaginated" && args.folderId === folderId
  );

test("a manual folder's cards start once the folders say its kind", async () => {
  transport.seed("folders:listFolders", [
    { _id: FOLDER_ID, kind: "manual", name: "Moodboard" },
  ]);

  await prefetchFirstQueries(new URL(`http://localhost:3000/f/${FOLDER_ID}`));

  expect(cardReadsFor(FOLDER_ID)).toHaveLength(1);
});

test("a smart folder's cards wait for the folder screen", async () => {
  transport.seed("folders:listFolders", [
    { _id: FOLDER_ID, kind: "smart", name: "Unread" },
  ]);

  await prefetchFirstQueries(new URL(`http://localhost:3000/f/${FOLDER_ID}`));

  expect(cardReadsFor(FOLDER_ID)).toHaveLength(0);
});

test("a first page lands where the screen's paginated query reads it", async () => {
  transport.seed("folders:listFolders", []);
  const url = new URL("http://localhost:3000/");

  await prefetchFirstQueries(url);

  const cards = firstLoadQueries(url).find(
    ({ query }) => getFunctionName(query) === "cards:searchCardsPaginated"
  );
  if (!cards) {
    throw new Error("The library loads no cards first");
  }
  const { paginationOpts: _, ...rest } = cards.args as Record<string, unknown>;
  expect(
    getQueryClient().getQueryData<{ pages: unknown[] }>(
      appPagesKey("cards:searchCardsPaginated", rest)
    )?.pages
  ).toEqual([page]);
});
