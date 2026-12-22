import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";
import type { ClientCard } from "@/lib/cardTypes";
import { englishTranslator } from "@/lib/englishTranslators";
import type { GetCurrentValue } from "../types";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const realPanel = await import("../CardMetadataPanel");
mock.module("../CardMetadataPanel", () => ({
  ...realPanel,
  CardMetadataPanel: () => null,
}));
mock.module("../../text-editor/richEditorLater", () => ({
  loadedRichEditor: () => null,
  preloadMarkdownTextEditor: () => Promise.resolve(),
  richEditor: Effect.never,
}));
mock.module("../../folders/CardFoldersDialog", () => ({
  CardFoldersDialog: () => null,
}));

const toasts: string[] = [];
const realSonner = await import("@/components/ui/toast");
mock.module("@/components/ui/toast", () => ({
  ...realSonner,
  toast: Object.assign((message: string) => {
    toasts.push(message);
  }, realSonner.toast),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { CardModal } = await import("../CardModal");
const { emptiedContentNotice } = await import("../cardModalText");

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const card = (extra: Partial<ClientCard> = {}) =>
  ({
    aiTags: [],
    id: "card_1",
    content: "A note",
    createdAt: 0,
    tags: [],
    type: "text",
    updatedAt: 0,
    ...extra,
  }) as unknown as ClientCard;

async function render(
  shown: ClientCard,
  updateContent: (value: string) => void = () => undefined,
  extra: Partial<Parameters<typeof CardModal>[0]> = {}
) {
  const container = document.body.appendChild(document.createElement("div"));
  const { Provider } = await createAppTransport();
  root = createRoot(container);
  await act(() =>
    root?.render(
      <Provider>
        <CardModal
          card={shown}
          cardId={shown.id}
          downloadFile={() => undefined}
          getCurrentValue={(field) =>
            shown[field as keyof ClientCard] as string | undefined
          }
          hasUnsavedChanges={false}
          open
          openLink={() => undefined}
          runAction={() => Effect.succeed(true)}
          saveChanges={async () => true}
          saveState="idle"
          tags={{
            addTag: () => undefined,
            removeAiTag: () => undefined,
            removeTag: () => undefined,
            setInput: () => undefined,
            input: "",
          }}
          updateContent={updateContent}
          updateNotes={() => undefined}
          updateTitle={() => undefined}
          {...extra}
        />
      </Provider>
    )
  );
}

test("a note in Trash can be read but not edited", async () => {
  const updateContent = mock();
  await render(card({ isDeleted: true }), updateContent);
  const editor = document.querySelector<HTMLTextAreaElement>(
    "textarea[aria-label='Markdown content']"
  );
  expect(editor?.value).toBe("A note");
  expect(editor?.disabled).toBe(true);
  expect(document.querySelector("button[aria-label='Focus']")).toBeNull();
});

test("a quote in Trash can be read but not edited", async () => {
  await render(
    card({ content: "Be curious.", isDeleted: true, type: "quote" })
  );
  const quote = Array.from(document.querySelectorAll("textarea")).find(
    (textarea) => textarea.value === "Be curious."
  );
  expect(quote?.readOnly).toBe(true);
});

test("archiving an emptied note says it keeps its last text", async () => {
  toasts.length = 0;
  const onCancel = mock();
  const runAction = mock((_action: string) => Effect.succeed(true));
  await render(card(), () => undefined, {
    getCurrentValue: (field) => (field === "content" ? "" : undefined),
    onCancel,
    runAction,
  });
  const trigger = document.querySelector<HTMLButtonElement>(
    "button[aria-label='More actions']"
  );
  await act(() => trigger?.click());
  const item = Array.from(document.querySelectorAll("[role='menuitem']")).find(
    (element) => element.textContent?.trim().startsWith("Archive")
  ) as HTMLElement | undefined;
  await act(async () => {
    item?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(runAction.mock.calls).toEqual([["archive"]]);
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(toasts).toContain(
    "Empty notes aren't saved. The note keeps its last text."
  );
});

const contentOf =
  (content: string | undefined): GetCurrentValue =>
  (field) =>
    field === "content" ? content : undefined;

test.each([
  ["text", "Empty notes aren't saved. The note keeps its last text."],
  ["quote", "Empty quotes aren't saved. The quote keeps its last text."],
] as const)("leaving an emptied %s says it isn't saved", (type, notice) => {
  expect(
    emptiedContentNotice(
      card({ type }),
      contentOf("  \n"),
      englishTranslator("cardModal")
    )
  ).toBe(notice);
});

test("Enter that confirms IME composition in the title keeps editing", async () => {
  await render(card({ type: "link", url: "https://example.com" }));
  const title = document.querySelector<HTMLTextAreaElement>(
    "textarea[aria-label='Title']"
  );
  await act(() => title?.focus());
  expect(document.activeElement).toBe(title);
  await act(() => {
    title?.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        isComposing: true,
        key: "Enter",
        keyCode: 229,
      })
    );
  });
  expect(document.activeElement).toBe(title);
  await act(() => {
    title?.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })
    );
  });
  expect(document.activeElement).not.toBe(title);
});

test("the title folds pasted lines and commits on Enter outside composition", async () => {
  const updateTitle = mock();
  const saveChanges = mock(async () => true);
  await render(card({ type: "link", url: "https://example.com" }), undefined, {
    updateTitle,
    hasUnsavedChanges: true,
    saveChanges,
  });
  const title = document.querySelector<HTMLTextAreaElement>(
    "textarea[aria-label='Title']"
  );
  if (!title) {
    throw new Error("Missing title field");
  }
  const input = (value: string) =>
    act(() => {
      title.value = value;
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await act(() => title.focus());
  await input("One \n two");
  expect(updateTitle).toHaveBeenLastCalledWith("One two");
  const press = async (key: string, isComposing = false) => {
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key,
      isComposing,
    });
    await act(() => {
      title.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  expect(await press("a")).toBe(false);
  expect(await press("Enter", true)).toBe(false);
  expect(await press("Enter")).toBe(true);
  expect(saveChanges).toHaveBeenCalledTimes(1);
});

test("leaving a blank title clears the override", async () => {
  const updateTitle = mock();
  await render(card({ type: "link", url: "https://example.com" }), undefined, {
    updateTitle,
    getCurrentValue: (field) => (field === "metadataTitle" ? "  " : undefined),
  });
  const title = document.querySelector<HTMLTextAreaElement>(
    "textarea[aria-label='Title']"
  );
  await act(() => title?.focus());
  await act(() => title?.blur());
  expect(updateTitle).toHaveBeenLastCalledWith(undefined);
});

test("a null metadata title still shows the link preview title", async () => {
  await render(
    card({
      type: "link",
      url: "https://example.com",
      metadataTitle: null,
      linkPreviewStatus: "success",
      linkPreviewTitle: "Reading list",
    }),
    undefined,
    { getCurrentValue: () => undefined }
  );
  expect(
    document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Title"]')
      ?.value
  ).toBe("Reading list");
});
