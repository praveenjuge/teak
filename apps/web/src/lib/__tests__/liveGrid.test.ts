import { expect, test } from "bun:test";
import { LibraryChange } from "@teak/api/live";
import { Effect } from "effect";
import { createAppTransport } from "@/__tests__/helpers/appTransport";

const change = new LibraryChange({ cardIds: ["a"], tables: [], resync: false });
const row = {
  id: "a",
  content: "Before",
  savedAt: 1,
  updatedAt: 1,
  type: "text",
  isPinned: false,
};
const setup = async () => {
  const transport = await createAppTransport();
  const { patchLiveGrid } = await import("../liveGrid");
  const { client } = transport;
  const key = [
    "app",
    "listLibraryCards",
    { query: { gridPreview: true, excludePinned: true } },
  ];
  const other = { ...row, id: "b" };
  const data = { pages: [{ items: [row, other] }], pageParams: [] };
  client.setQueryData(key, data);
  const stop = client.observe(client.entry(key));
  return {
    transport,
    stop,
    other,
    key,
    data,
    read: () => client.getQueryData<typeof data>(key),
    patch: () => Effect.runPromise(patchLiveGrid(client, change)),
  };
};

test("an edit replaces only its tile without adding detail fields", async () => {
  const { transport, stop, other, key, read, patch } = await setup();
  transport.seed("getCard", { ...row, content: "After", notes: "detail only" });
  expect(await patch()).toBe(key);
  expect(read()?.pages[0].items[0]).toEqual({ ...row, content: "After" });
  expect(read()?.pages[0].items[1]).toBe(other);
  stop();
});

test("a move, a hidden card or a failed read leaves the page for a full refresh", async () => {
  const { transport, stop, data, read, patch } = await setup();
  for (const result of [
    { ...row, savedAt: 2 },
    { ...row, isHidden: true },
    { ...row, isArchived: true },
    { ...row, isDeleted: true },
    { ...row, isPinned: true },
    new Error("offline"),
  ]) {
    transport.seed("getCard", result);
    expect(await patch()).toBeUndefined();
    expect(read()).toBe(data);
  }
  stop();
});

test("a late card answer cannot overwrite an optimistic change", async () => {
  const { transport, stop, key, data, read, patch } = await setup();
  const pending = patch();
  await transport.settle();
  const newer = { ...data, pages: [{ items: [{ ...row, content: "Local" }] }] };
  transport.client.setQueryData(key, newer);
  await transport.reply("getCard", { ...row, content: "Remote" });
  expect(await pending).toBeUndefined();
  expect(read()).toBe(newer);
  stop();
});
