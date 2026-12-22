import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
URL.createObjectURL = () => "blob:preview";
URL.revokeObjectURL = () => undefined;

mock.module("../../text-editor/richEditorLater", () => ({
  loadedRichEditor: () => null,
  preloadMarkdownTextEditor: () => Promise.resolve(),
  richEditor: Effect.never,
}));

interface Said {
  message: string;
  press?: () => void;
}
const said: Said[] = [];
const say = (
  message: string,
  options?: { action?: { onClick: () => void } }
) => {
  said.push({ message, press: options?.action?.onClick });
};
const realToast = await import("@/components/ui/toast");
mock.module("@/components/ui/toast", () => ({
  ...realToast,
  toast: Object.assign(say, { error: say, loading: say, success: say }),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { EffectView } = await import("@/components/ui/EffectView");
const { OpenCard } = await import("../OpenCard");

type Props = typeof OpenCard.Props.Type;
type Event = import("../OpenCard").OpenCardEvent;

const cardOf = (extra: Partial<ClientCard> = {}) =>
  ({
    aiTags: [],
    content: "A note",
    createdAt: 0,
    id: "card_a",
    notes: "Old note",
    tags: [],
    type: "text",
    updatedAt: 0,
    ...extra,
  }) as unknown as ClientCard;

let root: Root | undefined;
let props: Props;
const events: Event[] = [];
const writes: { args: unknown; path: string }[] = [];
let answer: (path: string, args: never) => Promise<unknown>;

const settle = () => act(transport.settle);
const wait = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** Waits for work of several steps, such as a write behind a slower one. */
const until = async (done: () => boolean) => {
  for (let turn = 0; turn < 50 && !done(); turn += 1) {
    await wait(10);
  }
};

const show = async (next: Partial<Props> = {}) => {
  props = { ...props, ...next };
  if (next.card) {
    props = { ...props, cardId: next.card.id };
  }
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  await act(() => {
    root?.render(
      <transport.Provider>
        <EffectView
          component={OpenCard}
          onEmit={(event) => events.push(event)}
          props={props}
        />
      </transport.Provider>
    );
  });
  await settle();
};

beforeEach(() => {
  answer = async () => null;
  transport.onCall((call) => {
    if (call.path === "recordCardOpened") {
      return Promise.resolve(null);
    }
    writes.push({ args: call.args, path: call.path });
    return answer(call.path, call.args as never);
  });
  props = {
    canFindSimilar: true,
    canPickType: true,
    card: null,
    cardId: null,
    id: "dialog",
    onOpenCard: () => undefined,
    open: true,
    // Off, so the card given is the card shown.
    signedIn: false,
    steps: { next: true, previous: true },
  };
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  await settle();
  transport.reset();
  document.body.replaceChildren();
  events.length = 0;
  said.length = 0;
  writes.length = 0;
});

const field = (name: string) => {
  const found = document.querySelector<HTMLTextAreaElement>(
    `textarea[aria-label="${name}"]`
  );
  if (!found) {
    throw new Error(`No ${name} field`);
  }
  return found;
};
const notes = () => {
  const found = document.querySelector<HTMLTextAreaElement>(
    "[data-panel-field=notes]"
  );
  if (!found) {
    throw new Error("No notes field");
  }
  return found;
};
const type = async (into: HTMLTextAreaElement, value: string) => {
  await act(() => {
    into.value = value;
    into.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await settle();
};
const press = async (key: string, target: Element | null = dialog()) => {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key,
  });
  await act(() => {
    target?.dispatchEvent(event);
  });
  await settle();
  return event;
};
const dialog = () => document.getElementById("dialog");
const status = () => dialog()?.querySelector("[role=status]")?.textContent;
const tags = () => events.map(({ _tag }) => _tag);
const noteWrite = (cardId: string, value: string) => ({
  args: { body: { notes: value }, params: { cardId } },
  path: "updateCard",
});
const refuse = () => Promise.reject(new Error("offline"));
const quietly = async (run: () => Promise<unknown>) => {
  const { error } = console;
  console.error = () => undefined;
  try {
    await run();
  } finally {
    console.error = error;
  }
};

test("a note in Trash can be read but not edited", async () => {
  await show({ card: cardOf({ isDeleted: true }) });
  const editor = field("Markdown content");
  expect(editor.value).toBe("A note");
  expect(editor.disabled).toBe(true);
  expect(document.querySelector("button[aria-label='Focus']")).toBeNull();
});

test("a quote in Trash can be read but not edited", async () => {
  await show({
    card: cardOf({ content: "Be curious.", isDeleted: true, type: "quote" }),
  });
  const quote = Array.from(document.querySelectorAll("textarea")).find(
    ({ value }) => value === "Be curious."
  );
  expect(quote?.readOnly).toBe(true);
});

test("an edit saves itself once typing stops", async () => {
  await show({ card: cardOf() });
  await type(notes(), "New");
  await type(notes(), "New note");
  expect(writes).toEqual([]);
  await wait(900);
  await settle();
  expect(writes).toEqual([noteWrite("card_a", "New note")]);
});

test("a note saved from its editor says so, and one that saves itself doesn't", async () => {
  await show({ card: cardOf() });
  await type(field("Markdown content"), "Saved by itself");
  await wait(900);
  await settle();
  expect(writes).toHaveLength(1);
  expect(said).toEqual([]);
  await type(field("Markdown content"), "Saved by hand");
  await act(() => {
    field("Markdown content").dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        key: "Enter",
      })
    );
  });
  await settle();
  expect(writes).toHaveLength(2);
  expect(said.map(({ message }) => message)).toEqual(["Changes saved"]);
});

test("a saved text gives way to a later change from elsewhere", async () => {
  const finish = saveLater();
  await show({ card: cardOf() });
  await type(notes(), "New note");
  await wait(900);
  // The card has the edit before its save is answered.
  await show({ card: cardOf({ notes: "New note" }) });
  await finish();
  await show({ card: cardOf({ notes: "Changed elsewhere" }) });
  expect(notes().value).toBe("Changed elsewhere");
});

test("a refused edit stays, and the card's other details don't send it again", async () => {
  answer = refuse;
  await show({ card: cardOf() });
  await quietly(async () => {
    await type(notes(), "New note");
    await wait(900);
    await settle();
    expect(writes).toHaveLength(1);
    await show({ card: cardOf({ aiTags: ["new"] }) });
    await wait(900);
  });
  expect(writes).toHaveLength(1);
  expect(notes().value).toBe("New note");
  expect(status()).toBe("Couldn't save");
});

test("moving to another card sends each edit it hadn't saved yet", async () => {
  await show({ card: cardOf({ type: "quote" }) });
  const quote = Array.from(document.querySelectorAll("textarea")).find(
    ({ value }) => value === "A note"
  );
  await type(quote as HTMLTextAreaElement, "Refused");
  await type(notes(), "Kept note");
  answer = (_path, { body }: { body: { content?: string } }) =>
    body.content ? refuse() : Promise.resolve(null);
  await quietly(() => show({ card: cardOf({ id: "card_b" }) }));
  await settle();
  expect(writes).toContainEqual(noteWrite("card_a", "Kept note"));
  expect(notes().value).toBe("Old note");
  // The other card's failure isn't this one's.
  expect(status()).not.toBe("Couldn't save");
});

test("the dialog going with its page sends what is left", async () => {
  await show({ card: cardOf() });
  await type(notes(), "New note");
  await act(() => root?.unmount());
  root = undefined;
  await settle();
  expect(writes).toEqual([noteWrite("card_a", "New note")]);
});

test("closing the tab mid-edit asks first and sends the latest text", async () => {
  await show({ card: cardOf() });
  for (const text of ["N", "New", "New note"]) {
    await type(notes(), text);
  }
  const leaving = new window.Event("beforeunload", { cancelable: true });
  await act(() => {
    window.dispatchEvent(leaving);
  });
  await settle();
  expect(leaving.defaultPrevented).toBe(true);
  expect(writes).toEqual([noteWrite("card_a", "New note")]);
});

test("a second save keeps 'Saved' up for its own full time", async () => {
  await show({ card: cardOf() });
  const save = async (text: string) => {
    await act(() => notes().focus());
    await type(notes(), text);
    await act(() => notes().blur());
    await settle();
  };
  await save("One");
  expect(status()).toBe("Saved");
  await wait(1500);
  await save("Two");
  await wait(800);
  expect(status()).toBe("Saved");
  await wait(1400);
  expect(status()).toBeFalsy();
}, 10_000);

test("Escape saves first, and stays on a card that won't save, once", async () => {
  answer = refuse;
  await show({ card: cardOf() });
  await quietly(async () => {
    await type(notes(), "New note");
    await press("Escape");
    expect(events).toEqual([]);
    expect(writes).toHaveLength(1);
    // Writing on makes the next try save again.
    await type(notes(), "Newer note");
    await press("Escape");
    expect(events).toEqual([]);
    expect(writes).toHaveLength(2);
    await press("Escape");
  });
  expect(tags()).toEqual(["Close"]);
});

test("Escape closes the card before its dialog is on the page", async () => {
  await show({ card: cardOf(), id: "elsewhere" });
  document.getElementById("elsewhere")?.removeAttribute("id");
  await press("Escape", document.body);
  expect(tags()).toEqual(["Close"]);
});

const saveLater = () => {
  let finish: (saved: boolean) => void = () => undefined;
  answer = () =>
    new Promise((resolve, reject) => {
      finish = (saved) => (saved ? resolve(null) : reject(new Error("no")));
    });
  return async (saved = true) => {
    // A write behind this one is answered at once.
    answer = async () => null;
    await act(() => finish(saved));
    await settle();
  };
};
const steps = () =>
  events.flatMap((event) => (event._tag === "Step" ? [event.direction] : []));

test("quick presses each move a card", async () => {
  await show({ card: cardOf() });
  await act(() => {
    for (const key of ["ArrowRight", "ArrowRight", "ArrowLeft"]) {
      dialog()?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key })
      );
    }
  });
  await settle();
  expect(steps()).toEqual([1, 1, -1]);
});

test("presses while the card saves add up, and go once it has", async () => {
  const finish = saveLater();
  await show({ card: cardOf() });
  await type(notes(), "New note");
  for (const key of [
    "ArrowRight",
    "ArrowRight",
    "ArrowRight",
    "ArrowLeft",
    "ArrowRight",
  ]) {
    await press(key);
  }
  expect(steps()).toEqual([]);
  await finish();
  expect(steps()).toEqual([1, 1, 1]);
  expect(writes).toHaveLength(1);
});

test("a save that fails keeps the card and drops the presses", async () => {
  const finish = saveLater();
  await show({ card: cardOf() });
  await type(notes(), "New note");
  await quietly(async () => {
    await press("ArrowRight");
    await finish(false);
  });
  expect(steps()).toEqual([]);
});

test("a card closed while it saves doesn't step on", async () => {
  const finish = saveLater();
  await show({ card: cardOf() });
  await type(notes(), "New note");
  await press("ArrowRight");
  await show({ card: null, cardId: null, open: false });
  await finish();
  expect(steps()).toEqual([]);
});

test("a card left while it saves doesn't stop the next one from stepping on", async () => {
  const finish = saveLater();
  await show({ card: cardOf() });
  await type(notes(), "New note");
  await press("ArrowRight");
  await show({ card: cardOf({ id: "card_b" }) });
  await type(notes(), "Other note");
  await press("ArrowRight");
  await finish();
  await until(() => events.length > 0);
  expect(steps()).toEqual([1]);
});

test("a card reopened while its last save runs waits for its own save to step on", async () => {
  const finish: (() => void)[] = [];
  answer = () => new Promise((resolve) => finish.push(() => resolve(null)));
  await show({ card: cardOf() });
  await type(notes(), "New note");
  await press("Escape");
  await show({ card: null, cardId: null, open: false });
  await show({ card: cardOf(), open: true });
  await type(notes(), "Newer note");
  await press("ArrowRight");
  await act(() => finish[0]?.());
  await until(() => finish.length > 1);
  await settle();
  expect(steps()).toEqual([]);
  // Leaving sent the first edit twice: on Escape, and as the card closed.
  for (let next = 1; next < finish.length; next += 1) {
    await act(() => finish[next]?.());
    await until(() => finish.length > next + 1 || steps().length > 0);
  }
  expect(steps()).toEqual([1]);
});

test("a newer edit is never overtaken by one sent as the card was left", async () => {
  const finish: (() => void)[] = [];
  answer = () => new Promise((resolve) => finish.push(() => resolve(null)));
  await show({ card: cardOf() });
  await type(field("Markdown content"), "First content");
  await type(notes(), "Old visit");
  await show({ card: null, cardId: null, open: false });
  await show({ card: cardOf(), open: true });
  await type(notes(), "New visit");
  await wait(900);
  for (let next = 0; next < 3; next += 1) {
    await until(() => finish.length > next);
    await act(() => finish[next]?.());
    await settle();
  }
  expect(
    writes.map(({ args }) => (args as { body: { notes?: string } }).body.notes)
  ).toEqual([undefined, "Old visit", "New visit"]);
});

test("Linked from saves unsaved edits before switching cards", async () => {
  await transport.reply("getCard", cardOf());
  await transport.reply("listCardBacklinks", {
    hasMore: false,
    items: [{ id: "card_source", title: "Trip notes", type: "text" }],
  });
  await show({ card: cardOf(), signedIn: true });
  const backlink = () =>
    document.querySelector<HTMLElement>("[aria-label='Linked from'] button");
  await type(notes(), "New note");
  answer = refuse;
  await quietly(async () => {
    await act(() => backlink()?.click());
    await settle();
  });
  expect(events).toEqual([]);
  answer = async () => null;
  await type(notes(), "Newer note");
  await act(() => backlink()?.click());
  await settle();
  await until(() => events.length > 0);
  expect(events).toMatchObject([{ _tag: "OpenCard", cardId: "card_source" }]);
});

test("an address that names no card says so", async () => {
  await transport.reply("getCard", null);
  await show({ card: null, cardId: "card_gone" });
  // Not before someone is signed in, when nothing can be read.
  expect(events).toEqual([]);
  await show({ signedIn: true });
  expect(tags()).toEqual(["NoSuchCard"]);
});

test("archiving an emptied note says it keeps its last text", async () => {
  await show({ card: cardOf() });
  await type(field("Markdown content"), "");
  answer = async () => ({ failedIds: [], results: [] });
  await press("e");
  expect(tags()).toEqual(["Close"]);
  expect(said.map(({ message }) => message)).toContain(
    "Empty notes aren't saved. The note keeps its last text."
  );
});

const link = (extra: Partial<ClientCard> = {}) =>
  cardOf({ type: "link", url: "https://example.com", ...extra });

test("the title folds pasted lines and saves on Enter outside composition", async () => {
  await show({ card: link() });
  await act(() => field("Title").focus());
  await type(field("Title"), "One \n two");
  await act(() => {
    field("Title").dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        isComposing: true,
        key: "Enter",
        keyCode: 229,
      })
    );
  });
  expect(document.activeElement).toBe(field("Title"));
  const enter = await press("Enter", field("Title"));
  expect(enter.defaultPrevented).toBe(true);
  expect(document.activeElement).not.toBe(field("Title"));
  expect(writes).toEqual([
    {
      args: {
        body: { metadataTitle: "One two" },
        params: { cardId: "card_a" },
      },
      path: "updateCard",
    },
  ]);
});

test("leaving a blank title brings back the page's own", async () => {
  await show({
    card: link({
      linkPreviewStatus: "success",
      linkPreviewTitle: "Reading list",
      metadataTitle: null,
    }),
  });
  expect(field("Title").value).toBe("Reading list");
  await act(() => field("Title").focus());
  await type(field("Title"), "  ");
  await act(() => field("Title").blur());
  await settle();
  expect(field("Title").value).toBe("Reading list");
  expect(writes).toEqual([]);
});

const menuItem = async (name: string) => {
  await act(() =>
    document
      .querySelector<HTMLElement>("button[aria-label='More actions']")
      ?.click()
  );
  await settle();
  const item = Array.from(
    document.querySelectorAll<HTMLElement>("[role=menuitem]")
  ).find((found) => found.textContent?.trim().startsWith(name));
  await act(() => item?.click());
  await settle();
};

test("two links save their PDFs at once, each asked for once", async () => {
  const finish = new Map<string, (value: unknown) => void>();
  const opened: string[] = [];
  answer = (_path, { params }: { params: { cardId: string } }) =>
    new Promise((resolve) => finish.set(params.cardId, resolve));
  const pdf = { linkPdfUrl: "https://example.com/a.pdf" } as never;
  await show({
    card: link(pdf),
    onOpenCard: (id) => opened.push(id),
  });
  await menuItem("Save PDF");
  await menuItem("Saving");
  await press("Escape", document.querySelector("[role=menu]"));
  await show({ card: link({ ...(pdf as object), id: "card_b" }) });
  await menuItem("Save PDF");
  await until(() => writes.length > 1);
  expect(writes.map(({ path }) => path)).toEqual([
    "saveCardPdf",
    "saveCardPdf",
  ]);
  await act(() => finish.get("card_b")?.({ cardId: "doc_b", created: true }));
  await settle();
  await until(() => said.length > 0);
  said.at(-1)?.press?.();
  expect(opened).toEqual(["doc_b"]);
  await act(() => finish.get("card_a")?.({ cardId: "doc_a", created: true }));
  await settle();
});

test("a PDF saved after its page was left still says so", async () => {
  let finish: (value: unknown) => void = () => undefined;
  answer = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  await show({
    card: link({ linkPdfUrl: "https://example.com/a.pdf" } as never),
  });
  await menuItem("Save PDF");
  await until(() => writes.length > 0);
  await act(() => root?.unmount());
  root = undefined;
  await act(() => finish({ cardId: "doc_a", created: true }));
  await until(() => said.length > 0);
  expect(said.map(({ message }) => message)).toEqual(["PDF saved"]);
});

for (const [notesAre, saves] of [
  ["saved", true],
  ["refused too", false],
] as const) {
  test(`a refused text is gone from the card once closed, its notes ${notesAre}`, async () => {
    const card = cardOf();
    await transport.reply("getCard", card);
    answer = (_path, { body }: { body: { content?: string } }) =>
      body.content || !saves
        ? refuse()
        : Promise.resolve({ ...card, notes: "New note" });
    await quietly(async () => {
      await show({ card: null, cardId: card.id, signedIn: true });
      await type(field("Markdown content"), "Refused");
      await type(notes(), "New note");
      await show({ cardId: null, open: false });
      await until(() => writes.length > 1);
      await settle();
    });
    await show({ cardId: card.id, open: true });
    expect(field("Markdown content").value).toBe("A note");
    expect(notes().value).toBe(saves ? "New note" : "Old note");
  });
}

test("a picture copied after its page was left still says so", async () => {
  const { clipboard } = navigator;
  const { ClipboardItem: realItem } = globalThis;
  let finish: () => void = () => undefined;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      write: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    },
  });
  globalThis.ClipboardItem = class {} as unknown as typeof ClipboardItem;
  answer = () => new Promise(() => undefined);
  try {
    await show({ card: cardOf({ fileName: "lamp.png", type: "image" }) });
    await press("c");
    expect(said.map(({ message }) => message)).toEqual(["Copying image…"]);
    await act(() => root?.unmount());
    root = undefined;
    await act(() => finish());
    await until(() => said.length > 1);
    expect(said.at(-1)?.message).toBe("Image copied to clipboard");
  } finally {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
    globalThis.ClipboardItem = realItem;
  }
});

test("a refused picture upload says so and frees the controls", async () => {
  const realFetch = globalThis.fetch;
  let puts = 0;
  globalThis.fetch = (() => {
    puts += 1;
    return Promise.resolve(new Response(null, { status: 400 }));
  }) as unknown as typeof fetch;
  answer = async () => ({
    fileKey: "thumb",
    uploadUrl: "https://r2.test/put",
  });
  try {
    await show({ card: link() });
    const input = document.querySelector<HTMLInputElement>(
      "[data-testid=link-image-input]"
    );
    const file = new File([new Uint8Array(8)], "lamp.png", {
      type: "image/png",
    });
    const pick = async () => {
      Object.defineProperty(input, "files", {
        configurable: true,
        value: [file],
      });
      await act(() => {
        input?.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      const before = said.length;
      await until(() => said.length > before);
    };
    await quietly(pick);
    expect(puts).toBe(1);
    expect(said).toHaveLength(1);
    await quietly(pick);
    expect(puts).toBe(2);
  } finally {
    globalThis.fetch = realFetch;
  }
});
