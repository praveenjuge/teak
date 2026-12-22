import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { TestRouter } = await import("@/__tests__/helpers/router");
const React = await import("react");
const { act } = React;

interface PendingSave {
  content: string;
  resolve: () => void;
}
const pendingSaves: PendingSave[] = [];
const createCard = mock(
  (args: { content: string }) =>
    new Promise<void>((resolve) => {
      pendingSaves.push({ content: args.content, resolve });
    })
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const answerCalls = () => {
  transport.seed("getMe", {
    data: { id: "user_a", email: "a@example.com", canCreateCard: true },
  });
  transport.onCall((call) =>
    call.kind === "mutation"
      ? createCard(call.args.body as { content: string })
      : Promise.resolve(null)
  );
};
answerCalls();
mock.module("@/components/ui/toast", () => ({
  toast: {
    error: mock(),
    loading: mock(() => "toast-id"),
    success: mock(),
  },
}));
const realTextEditor = await import("@/components/text-editor");
mock.module("@/components/text-editor", () => ({
  ...realTextEditor,
  MarkdownTextEditor: ({ ariaLabel, onChange, onSaveShortcut, value }: any) =>
    React.createElement(
      "div",
      null,
      React.createElement("textarea", {
        "aria-label": ariaLabel,
        onChange: (event: any) => onChange(event.target.value),
        value,
      }),
      React.createElement(
        "button",
        { onClick: () => onSaveShortcut?.(), type: "button" },
        "save shortcut"
      )
    ),
}));

// A save waits for these; loaded here so a slow import can't outlast settle().
const { markdownTools } = await import("@/lib/markdownLater");
await Effect.runPromise(markdownTools);
const { createRoot } = await import("react-dom/client");
const { AddCardForm } = await import("../AddCardForm");
const { ComposerProvider } = await import("../ComposerProvider");

let root: Root | undefined;

afterEach(async () => {
  // A save left waiting would hold the next test's writes behind it.
  for (const save of pendingSaves) {
    save.resolve();
  }
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  pendingSaves.length = 0;
  createCard.mockClear();
  transport.reset();
  answerCalls();
});

async function type(text: string) {
  const textarea = document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Markdown content"]'
  );
  expect(textarea).not.toBeNull();
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value"
  )?.set;
  await act(() => {
    setValue?.call(textarea, text);
    textarea?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pressSaveShortcut() {
  const button = [...document.querySelectorAll("button")].find(
    (element) => element.textContent === "save shortcut"
  );
  await act(async () => {
    button?.click();
    await transport.settle();
  });
}

test("saves a second note with the shortcut while the first is still saving", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() =>
    root?.render(
      <TestRouter>
        <transport.Provider>
          <ComposerProvider>
            <AddCardForm />
          </ComposerProvider>
        </transport.Provider>
      </TestRouter>
    )
  );
  await act(transport.settle);

  await type("first note");
  await pressSaveShortcut();
  expect(pendingSaves.map((save) => save.content)).toEqual(["first note"]);

  await type("second note");
  await pressSaveShortcut();
  expect(pendingSaves.map((save) => save.content)).toEqual(["first note"]);
  await act(async () => {
    pendingSaves[0]?.resolve();
    await transport.settle();
  });
  expect(pendingSaves.map((save) => save.content)).toEqual([
    "first note",
    "second note",
  ]);

  await act(async () => {
    pendingSaves[1]?.resolve();
    await transport.settle();
  });
});

test("never submits the same note twice", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() =>
    root?.render(
      <TestRouter>
        <transport.Provider>
          <ComposerProvider>
            <AddCardForm />
          </ComposerProvider>
        </transport.Provider>
      </TestRouter>
    )
  );
  await act(transport.settle);

  await type("only once");
  await pressSaveShortcut();
  await pressSaveShortcut();
  expect(createCard).toHaveBeenCalledTimes(1);
});
