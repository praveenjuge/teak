import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const saves: unknown[] = [];
let finishSave: (() => void) | undefined;
const { TestRouter } = await import("@/__tests__/helpers/router");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
transport.onCall((call) => {
  saves.push(call.args);
  return new Promise((resolve) => {
    finishSave = () => resolve({ cardId: "card-1", status: "created" });
  });
});

mock.module("@/components/ui/toast", () => ({
  toast: Object.assign(() => undefined, {
    error: () => undefined,
    info: () => undefined,
    loading: () => "toast",
    success: () => undefined,
  }),
}));

// A save waits for these; loaded here so a slow import can't outlast settle().
const { markdownTools } = await import("@/lib/markdownLater");
await Effect.runPromise(markdownTools);
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useSaveSearchAsNote } = await import("../useSaveNote");

let root: Root | undefined;
let note = {} as ReturnType<typeof useSaveSearchAsNote>;

function Harness({ noteText }: { noteText: string | null }) {
  note = useSaveSearchAsNote({ noteText });
  return null;
}

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  saves.length = 0;
  finishSave = undefined;
});

async function render(noteText: string | null) {
  root = createRoot(document.createElement("div"));
  await act(() =>
    root?.render(
      <TestRouter>
        <transport.Provider>
          <Harness noteText={noteText} />
        </transport.Provider>
      </TestRouter>
    )
  );
}

test("a second tap while the first save is in flight saves nothing more", async () => {
  await render("call the dentist");
  await act(async () => {
    note.save?.();
    note.save?.();
    await transport.settle();
  });
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({ body: { content: "call the dentist" } });
  expect(note.saving).toBe(true);

  await act(async () => {
    finishSave?.();
    await transport.settle();
  });
  expect(note.saving).toBe(false);
  await act(async () => {
    note.save?.();
    await transport.settle();
  });
  expect(saves).toHaveLength(2);
});

test("offers nothing to save without words", async () => {
  await render(null);
  expect(note.save).toBeUndefined();
});
