import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Doc, Id } from "@teak/convex/_generated/dataModel";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const React = await import("react");
const { act } = React;

let saveResult: unknown;
const createCard = mock(async (_args: { content: string }) => saveResult);
let pasteResult: () => Promise<unknown>;
const startLinkPaste = mock((_args: { urls: string[] }) => pasteResult());

// The real hooks, over a fake app API: `startLinkPaste` answers the paste,
// `createCard` every other write, and a test replies with the paste's
// progress and whether the account can save more cards.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { appPagesKey } = await import("@/lib/appQueryClient");
const LINK_PASTE = "card/pasteLinks:getLinkPaste";
const CARD_STATUS = "auth:getCardCreationStatus";
const showProgress = (progress: unknown) =>
  act(() => transport.reply(LINK_PASTE, progress));
const setCanCreateCard = (canCreateCard: boolean) =>
  act(() => transport.reply(CARD_STATUS, { canCreateCard }));

const toast = {
  dismiss: mock(),
  error: mock(),
  loading: mock(() => "toast-id"),
  success: mock(),
};
mock.module("sonner", () => ({ toast }));
const realTextEditor = await import("@/components/text-editor");
mock.module("@/components/text-editor", () => ({
  ...realTextEditor,
  MarkdownTextEditor: ({
    ariaLabel,
    disabled,
    onChange,
    onSaveShortcut,
    value,
  }: {
    ariaLabel?: string;
    disabled?: boolean;
    onChange: (value: string) => void;
    onSaveShortcut?: () => void;
    value: string;
  }) =>
    React.createElement(
      "div",
      null,
      React.createElement("textarea", {
        "aria-label": ariaLabel,
        disabled,
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
          onChange(event.target.value),
        value,
      }),
      React.createElement(
        "button",
        { onClick: () => onSaveShortcut?.(), type: "button" },
        "save shortcut"
      )
    ),
}));

const { createRoot } = await import("react-dom/client");
const { AddCardForm } = await import("../AddCardForm");
const { ComposerProvider } = await import("../ComposerProvider");
const { TestRouter, testRouter } = await import("@/__tests__/helpers/router");

const KNOWN = "https://www.example.com/post/";
const links = (count: number) =>
  Array.from({ length: count }, (_, index) => `https://example.com/${index}`);

let root: Root | undefined;
let router: ReturnType<typeof testRouter>;

beforeEach(() => {
  transport.seed(CARD_STATUS, { canCreateCard: true });
  transport.onCall((call) =>
    call.path === "card/pasteLinks:startLinkPaste"
      ? startLinkPaste(call.args as { urls: string[] })
      : createCard(call.args as { content: string })
  );
  saveResult = { cardId: "card-1", outcome: "created" };
  pasteResult = () => Promise.resolve({ jobId: "job-1" });
  for (const fn of Object.values(toast)) {
    fn.mockClear();
  }
  createCard.mockClear();
  startLinkPaste.mockClear();
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  transport.reset();
});

async function render(props: Record<string, unknown> = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  router = testRouter();
  await act(() =>
    root?.render(
      <TestRouter router={router}>
        <transport.Provider>
          <ComposerProvider>
            <AddCardForm {...props} />
          </ComposerProvider>
        </transport.Provider>
      </TestRouter>
    )
  );
  await act(transport.settle);
}

const nextTick = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

async function rerender(props: Record<string, unknown> = {}) {
  await act(() =>
    root?.render(
      <TestRouter router={router}>
        <transport.Provider>
          <ComposerProvider>
            <AddCardForm {...props} />
          </ComposerProvider>
        </transport.Provider>
      </TestRouter>
    )
  );
}

const limitToasts = () =>
  toast.error.mock.calls.filter(
    ([message]) => (message as string) === "Free card limit reached"
  );

const textarea = () =>
  document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Markdown content"]'
  );

async function type(text: string) {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value"
  )?.set;
  await act(() => {
    setValue?.call(textarea(), text);
    textarea()?.dispatchEvent(new Event("input", { bubbles: true }));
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
  // A paste's progress is read once the save has answered.
  await act(transport.settle);
}

const submitButton = () =>
  document.querySelector<HTMLButtonElement>('button[type="submit"]');

const card = (overrides: Partial<Doc<"cards">>): Doc<"cards"> =>
  ({
    _creationTime: 1,
    _id: "card-1" as Id<"cards">,
    content: "note",
    createdAt: 1,
    type: "text",
    updatedAt: 1,
    userId: "user-1",
    ...overrides,
  }) as Doc<"cards">;

describe("saving a link that's already in Teak", () => {
  test("says it moved to the top, opens the card, and leaves no second tile", async () => {
    saveResult = { cardId: "card-1", outcome: "resaved" };
    const onOpenCard = mock((_cardId: string) => undefined);
    await render({ onOpenCard });
    // The library's first page, which the save's optimistic update edits.
    const saved = card({
      _id: "card-1" as Id<"cards">,
      content: "http://example.com/post",
      type: "link",
      url: "http://example.com/post",
    });
    const other = card({ _id: "card-2" as Id<"cards"> });
    const library = appPagesKey("cards:searchCardsPaginated", {});
    transport.client.setQueryData(library, {
      pageParams: [{ cursor: null, numItems: 20 }],
      pages: [{ continueCursor: "", isDone: true, page: [other, saved] }],
    });
    await type(KNOWN);
    await pressSaveShortcut();

    expect(createCard).toHaveBeenCalledWith({
      content: KNOWN,
      source: "web",
      trashedDuplicate: "report",
    });
    const [message, options] = toast.success.mock.calls.at(-1) as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(message).toBe("Already in Teak · Moved to the top");
    expect(options.action.label).toBe("Open");
    options.action.onClick();
    expect(onOpenCard).toHaveBeenCalledWith("card-1");

    const page =
      (
        transport.client.getQueryData(library) as {
          pages: { page: Doc<"cards">[] }[];
        }
      ).pages[0]?.page ?? [];
    expect(page.map((entry) => entry._id)).toEqual(["card-1", "card-2"]);
  });

  test("says it came back from Archive", async () => {
    saveResult = { cardId: "card-1", outcome: "resaved", wasArchived: true };
    await render();
    await type(KNOWN);
    await pressSaveShortcut();

    expect(toast.success.mock.calls.at(-1)?.[0]).toBe(
      "Already in Teak · Moved back from Archive"
    );
  });

  test("still says Link saved for a new link", async () => {
    await render();
    await type("https://example.com/new");
    await pressSaveShortcut();

    expect(toast.success.mock.calls.at(-1)?.[0]).toBe("Link saved");
  });
});

describe("the Save button", () => {
  test.each([
    ["a note", "Plain text", "Save"],
    ["one link", "https://example.com/a", "Save"],
    ["two links", links(2).join("\n"), "Save 2 links"],
    [
      "three lines with one link twice",
      [...links(2), links(1)[0]].join("\n"),
      "Save 2 links",
    ],
    ["101 links", links(101).join("\n"), "Save first 100 links"],
  ])("reads its label for %s", async (_name, text, label) => {
    await render();
    await type(text);
    expect(submitButton()?.textContent).toStartWith(label);
  });

  test("shows no button for an empty draft", async () => {
    await render();
    expect(submitButton()).toBeNull();
  });
});

describe("pasting a list of links", () => {
  test("leaves repeated links out of the job and its count", async () => {
    await render();
    await type([...links(2), links(1)[0]].join("\n"));
    await pressSaveShortcut();

    expect(startLinkPaste).toHaveBeenCalledWith({ urls: links(2) });
    expect(toast.loading).toHaveBeenCalledWith("Saving links · 0 of 2");
  });

  test("starts one job with every link, clears the draft and shows progress", async () => {
    await render();
    await type(links(12).join("\n"));
    await pressSaveShortcut();
    await pressSaveShortcut();

    expect(startLinkPaste).toHaveBeenCalledTimes(1);
    expect(startLinkPaste).toHaveBeenCalledWith({ urls: links(12) });
    expect(createCard).not.toHaveBeenCalled();
    expect(textarea()?.value).toBe("");
    expect(toast.loading).toHaveBeenCalledWith("Saving links · 0 of 12");

    await showProgress({
      status: "running",
      total: 12,
      processed: 8,
      created: 8,
      resaved: 0,
      failed: 0,
      omittedOverLimit: 0,
      omittedRepeats: 0,
    });
    await type("a new draft");
    expect(toast.loading).toHaveBeenLastCalledWith("Saving links · 8 of 12", {
      id: "toast-id",
    });

    await showProgress({
      status: "done",
      total: 12,
      processed: 12,
      created: 9,
      resaved: 3,
      failed: 0,
      omittedOverLimit: 0,
      omittedRepeats: 0,
    });
    await type("a newer draft");
    expect(toast.success).toHaveBeenLastCalledWith(
      "Saved 9 links · 3 already in Teak, moved to the top",
      { id: "toast-id" }
    );
  });

  test("ends at the card limit with Upgrade, which opens the plan page in the app", async () => {
    transport.seed(LINK_PASTE, {
      status: "stopped_at_limit",
      total: 12,
      processed: 7,
      created: 4,
      resaved: 0,
      failed: 0,
      omittedOverLimit: 0,
      omittedRepeats: 0,
    });
    await render();
    await type(links(12).join("\n"));
    await pressSaveShortcut();

    const [message, options] = toast.error.mock.calls.at(-1) as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(message).toBe("Saved 4 of 12 links · You've reached 200 cards");
    expect(options.action.label).toBe("Upgrade");
    options.action.onClick();
    expect(router.history.location.href).toBe("/settings/plan");
  });

  test("keeps the draft when the last paste is still saving", async () => {
    pasteResult = () =>
      Promise.reject(
        Object.assign(new Error("busy"), { data: { code: "PASTE_ACTIVE" } })
      );
    await render();
    const draft = links(3).join("\n");
    await type(draft);
    await pressSaveShortcut();

    expect(textarea()?.value).toBe(draft);
    expect(toast.error).toHaveBeenLastCalledWith(
      "Still saving your last links. Try again in a moment.",
      { id: "toast-id" }
    );
  });

  test("stays savable at the card limit, where a note offers the upgrade", async () => {
    transport.seed(CARD_STATUS, { canCreateCard: false });
    await render();
    expect(textarea()?.disabled).toBeFalsy();
    await type("A note");
    expect(submitButton()?.disabled).toBe(false);
    const toastsBefore = limitToasts().length;
    await pressSaveShortcut();
    expect(createCard).not.toHaveBeenCalled();
    expect(limitToasts()).toHaveLength(toastsBefore + 1);
    expect(textarea()?.value).toBe("A note");

    await type(links(2).join("\n"));
    await pressSaveShortcut();
    expect(startLinkPaste).toHaveBeenCalledTimes(1);
    expect(createCard).not.toHaveBeenCalled();
  });

  test("keeps tracking a paste after the composer is replaced", async () => {
    await render();
    await type(links(3).join("\n"));
    await pressSaveShortcut();
    expect(toast.loading).toHaveBeenCalledWith("Saving links · 0 of 3");

    // The empty library's composer gives way to the grid's.
    await act(() =>
      root?.render(
        <TestRouter router={router}>
          <transport.Provider>
            <ComposerProvider>
              <AddCardForm key="grid" />
            </ComposerProvider>
          </transport.Provider>
        </TestRouter>
      )
    );
    await nextTick();
    expect(toast.dismiss).not.toHaveBeenCalled();
    await showProgress({
      status: "done",
      total: 3,
      processed: 3,
      created: 3,
      resaved: 0,
      failed: 0,
      omittedOverLimit: 0,
      omittedRepeats: 0,
    });
    await act(() =>
      root?.render(
        <TestRouter router={router}>
          <transport.Provider>
            <ComposerProvider>
              <AddCardForm key="grid" />
            </ComposerProvider>
          </transport.Provider>
        </TestRouter>
      )
    );

    expect(toast.success).toHaveBeenLastCalledWith("Saved 3 links", {
      id: "toast-id",
    });
  });

  test("keeps the paste's toast when React mounts the composer twice", async () => {
    // Development's double effect unmounts and remounts everything. Sonner
    // drops the next message shown under a toast id just dismissed, so the
    // toast must stay live across the remount.
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(() =>
      root?.render(
        <TestRouter router={router}>
          <transport.Provider>
            <React.StrictMode>
              <ComposerProvider>
                <AddCardForm />
              </ComposerProvider>
            </React.StrictMode>
          </transport.Provider>
        </TestRouter>
      )
    );
    await type(links(3).join("\n"));
    await pressSaveShortcut();
    await nextTick();
    expect(toast.dismiss).not.toHaveBeenCalled();

    await showProgress({
      status: "done",
      total: 3,
      processed: 3,
      created: 3,
      resaved: 0,
      failed: 0,
      omittedOverLimit: 0,
      omittedRepeats: 0,
    });
    await act(() =>
      root?.render(
        <TestRouter router={router}>
          <transport.Provider>
            <React.StrictMode>
              <ComposerProvider>
                <AddCardForm />
              </ComposerProvider>
            </React.StrictMode>
          </transport.Provider>
        </TestRouter>
      )
    );
    await nextTick();
    expect(toast.success).toHaveBeenLastCalledWith("Saved 3 links", {
      id: "toast-id",
    });
    expect(toast.dismiss).not.toHaveBeenCalled();
  });

  test("leaves the limit to the paste's own toast", async () => {
    await render();
    await type(links(12).join("\n"));
    await pressSaveShortcut();

    await setCanCreateCard(false);
    await rerender();
    expect(limitToasts()).toHaveLength(0);

    await showProgress({
      status: "stopped_at_limit",
      total: 12,
      processed: 7,
      created: 4,
      resaved: 0,
      failed: 0,
      omittedOverLimit: 0,
      omittedRepeats: 0,
    });
    await rerender();
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error.mock.calls[0]?.[0]).toBe(
      "Saved 4 of 12 links · You've reached 200 cards"
    );

    await rerender();
    expect(limitToasts()).toHaveLength(0);
  });

  test("offers the upgrade once a paste that saved every link lands on the limit", async () => {
    await render();
    await type(links(10).join("\n"));
    await pressSaveShortcut();

    await setCanCreateCard(false);
    await rerender();
    expect(limitToasts()).toHaveLength(0);

    await showProgress({
      status: "done",
      total: 10,
      processed: 10,
      created: 10,
      resaved: 0,
      failed: 0,
      omittedOverLimit: 0,
      omittedRepeats: 0,
    });
    await rerender();
    expect(toast.success).toHaveBeenLastCalledWith("Saved 10 links", {
      id: "toast-id",
    });
    expect(limitToasts()).toHaveLength(1);

    await rerender();
    expect(limitToasts()).toHaveLength(1);
  });

  test("offers the upgrade when the limit arrives without a paste", async () => {
    await render();
    await setCanCreateCard(false);
    await rerender();
    expect(limitToasts()).toHaveLength(1);
  });
});
