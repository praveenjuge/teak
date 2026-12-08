import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface Write {
  body?: { tags?: string[] };
  params?: { cardId: string };
}
const writes: Write[] = [];
const settles: Array<() => void> = [];
const write = (args: unknown) => {
  writes.push(args as Write);
  return new Promise<null>((resolve) => settles.push(() => resolve(null)));
};
// The real hooks, over a fake app API: every write goes to `write`.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
transport.onCall((call) => write(call.args));
// Writes go out one at a time, each once the one before has landed: lands
// them all, so every write made has gone out.
const landAll = () =>
  act(async () => {
    await transport.settle();
    while (settles.length > 0) {
      settles.shift()?.();
      await transport.settle();
    }
  });

const notices: string[] = [];
mock.module("@/components/ui/toast", () => ({
  toast: Object.assign((message: string) => notices.push(message), {
    error: (message: string) => notices.push(message),
    success: () => undefined,
  }),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useCardTagEditor } = await import("../useCardTagEditor");

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  await landAll();
  writes.length = 0;
  settles.length = 0;
  notices.length = 0;
});

const baseCard = {
  id: "card_a",
  content: "Hello",
  createdAt: 1,
  type: "text",
  updatedAt: 1,
  userId: "user_a",
};

async function renderHook(card: Record<string, unknown>) {
  let hook = {} as ReturnType<typeof useCardTagEditor>;
  function Harness() {
    hook = useCardTagEditor(card as never);
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(() =>
    root?.render(
      <transport.Provider>
        <Harness />
      </transport.Provider>
    )
  );
  return () => hook;
}

test("removing two tags before the card catches up removes both", async () => {
  const hook = await renderHook({ ...baseCard, tags: ["a", "b", "c"] });
  await act(() => hook().removeTag("c"));
  await act(() => hook().removeTag("b"));
  await landAll();
  expect(writes.map((entry) => entry.body?.tags)).toEqual([["a", "b"], ["a"]]);
});

test("adding two tags before the card catches up keeps both", async () => {
  const hook = await renderHook({ ...baseCard, tags: [] });
  await act(() => hook().setInput("first"));
  await act(() => hook().addTag());
  await act(() => hook().setInput("second"));
  await act(() => hook().addTag());
  await landAll();
  expect(writes.map((entry) => entry.body?.tags)).toEqual([
    ["first"],
    ["first", "second"],
  ]);
});

test("a tag the card already has, in any case, clears the field and says so", async () => {
  const hook = await renderHook({ ...baseCard, tags: ["Design"] });
  await act(() => hook().setInput("  design "));
  await act(() => hook().addTag());
  await landAll();
  expect(writes).toEqual([]);
  expect(hook().input).toBe("");
  expect(notices).toEqual(["Already tagged #Design"]);
});

test("keeping a suggested tag adds it to the card's own tags", async () => {
  const hook = await renderHook({
    ...baseCard,
    aiTags: ["botany", "macro"],
    tags: ["flowers"],
  });
  await act(async () => {
    hook().acceptAiTag("macro");
    await Promise.resolve();
  });
  await landAll();
  expect(writes[0]).toMatchObject({
    body: { tags: ["flowers", "macro"] },
    params: { cardId: "card_a" },
  });
});

test("keeping a tag the card already has writes nothing", async () => {
  const hook = await renderHook({
    ...baseCard,
    aiTags: ["macro"],
    tags: ["macro"],
  });
  await act(async () => {
    hook().acceptAiTag("macro");
    await Promise.resolve();
  });
  await landAll();
  expect(writes).toEqual([]);
});
