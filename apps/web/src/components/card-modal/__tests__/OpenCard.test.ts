import { afterEach, beforeEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it, TestClock } from "@teak/shared/testing/effectTest";
import { Clock, Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
URL.createObjectURL = () => "blob:preview";
URL.revokeObjectURL = () => undefined;

mock.module("../../text-editor/richEditorLater", () => ({
  loadedRichEditor: () => null,
  preloadMarkdownTextEditor: Effect.void,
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

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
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

let root: Page | undefined;
let props: Props;
const events: Event[] = [];
const writes: { args: unknown; path: string }[] = [];
/** What a write is answered with: a value or an Effect of one. */
let answer: (path: string, args: never) => unknown;

const settle = () => act(transport.settle);
/** Moves the card's clock on; no real time passes. */
const wait = (ms: number) => act(() => TestClock.adjust(ms));

/** Waits for work of several steps, such as a write behind a slower one. */
const until = Effect.fnUntraced(function* (done: () => boolean) {
  for (let turn = 0; turn < 200 && !done(); turn += 1) {
    yield* settle();
  }
  if (!done()) {
    throw new Error(`Still waiting for ${done}`);
  }
});

const show = Effect.fnUntraced(function* (next: Partial<Props> = {}) {
  props = { ...props, ...next };
  if (next.card) {
    props = { ...props, cardId: next.card.id };
  }
  root ??= openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client,
    undefined,
    yield* Clock.Clock
  );
  yield* act(() => {
    root?.show(draw(OpenCard, props, (event) => events.push(event)));
  });
  yield* settle();
});

beforeEach(() => {
  answer = () => null;
  transport.onCall((call) => {
    if (call.path === "recordCardOpened") {
      return null;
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
    overDeck: false,
    // Off, so the card given is the card shown.
    signedIn: false,
    steps: { next: true, previous: true },
  };
});

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      yield* settle();
      transport.reset();
      document.body.replaceChildren();
      events.length = 0;
      said.length = 0;
      writes.length = 0;
    })
  )
);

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
const type = Effect.fnUntraced(function* (
  into: HTMLTextAreaElement,
  value: string
) {
  yield* act(() => {
    into.value = value;
    into.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  yield* settle();
});
const press = Effect.fnUntraced(function* (
  key: string,
  target: Element | null = dialog()
) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key,
  });
  yield* act(() => {
    target?.dispatchEvent(event);
  });
  yield* settle();
  return event;
});
const dialog = () => document.getElementById("dialog");
const status = () => dialog()?.querySelector("[role=status]")?.textContent;
const tags = () => events.map(({ _tag }) => _tag);
/** Ctrl+Enter in the note. */
const saveKey = Effect.fnUntraced(function* () {
  yield* act(() => {
    field("Markdown content").dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        key: "Enter",
      })
    );
  });
  yield* settle();
});
const noteWrite = (cardId: string, value: string) => ({
  args: { body: { notes: value }, params: { cardId } },
  path: "updateCard",
});
const refuse = () => Effect.fail(new Error("offline"));
const quietly = Effect.fnUntraced(function* (
  run: () => Effect.Effect<unknown>
) {
  const { error } = console;
  console.error = () => undefined;
  yield* Effect.gen(function* () {
    yield* run();
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        console.error = error;
      })
    )
  );
});

it.effect("a note in Trash can be read but not edited", () =>
  Effect.gen(function* () {
    yield* show({ card: cardOf({ isDeleted: true }) });
    const editor = field("Markdown content");
    expect(editor.value).toBe("A note");
    expect(editor.disabled).toBe(true);
    expect(document.querySelector("button[aria-label='Focus']")).toBeNull();
  })
);

it.effect("a quote in Trash can be read but not edited", () =>
  Effect.gen(function* () {
    yield* show({
      card: cardOf({ content: "Be curious.", isDeleted: true, type: "quote" }),
    });
    const quote = Array.from(document.querySelectorAll("textarea")).find(
      ({ value }) => value === "Be curious."
    );
    expect(quote?.readOnly).toBe(true);
  })
);

it.effect("an edit saves itself once typing stops", () =>
  Effect.gen(function* () {
    yield* show({ card: cardOf() });
    yield* type(notes(), "New");
    yield* type(notes(), "New note");
    expect(writes).toEqual([]);
    yield* wait(900);
    yield* settle();
    expect(writes).toEqual([noteWrite("card_a", "New note")]);
  })
);

it.effect(
  "a note saved from its editor says so, and one that saves itself doesn't",
  () =>
    Effect.gen(function* () {
      yield* show({ card: cardOf() });
      yield* type(field("Markdown content"), "Saved by itself");
      yield* wait(900);
      yield* settle();
      expect(writes).toHaveLength(1);
      expect(said).toEqual([]);
      yield* type(field("Markdown content"), "Saved by hand");
      yield* saveKey();
      expect(writes).toHaveLength(2);
      expect(said.map(({ message }) => message)).toEqual(["Changes saved"]);
    })
);

it.effect("a refused note is sent again by the save key", () =>
  Effect.gen(function* () {
    answer = refuse;
    yield* show({ card: cardOf() });
    yield* type(field("Markdown content"), "Retried");
    yield* quietly(() => saveKey());
    expect(status()).toBe("Couldn't save");
    expect(field("Markdown content").value).toBe("Retried");
    answer = () => null;
    yield* saveKey();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    expect(status()).not.toBe("Couldn't save");
  })
);

it.effect("a saved text gives way to a later change from elsewhere", () =>
  Effect.gen(function* () {
    const finish = saveLater();
    yield* show({ card: cardOf() });
    yield* type(notes(), "New note");
    yield* wait(900);
    // The card has the edit before its save is answered.
    yield* show({ card: cardOf({ notes: "New note" }) });
    yield* finish();
    yield* show({ card: cardOf({ notes: "Changed elsewhere" }) });
    expect(notes().value).toBe("Changed elsewhere");
  })
);

it.effect(
  "a refused edit stays, and the card's other details don't send it again",
  () =>
    Effect.gen(function* () {
      answer = refuse;
      yield* show({ card: cardOf() });
      yield* quietly(() =>
        Effect.gen(function* () {
          yield* type(notes(), "New note");
          yield* wait(900);
          yield* settle();
          expect(writes).toHaveLength(1);
          yield* show({ card: cardOf({ aiTags: ["new"] }) });
          yield* wait(900);
        })
      );
      expect(writes).toHaveLength(1);
      expect(notes().value).toBe("New note");
      expect(status()).toBe("Couldn't save");
    })
);

it.effect("moving to another card sends each edit it hadn't saved yet", () =>
  Effect.gen(function* () {
    yield* show({ card: cardOf({ type: "quote" }) });
    const quote = Array.from(document.querySelectorAll("textarea")).find(
      ({ value }) => value === "A note"
    );
    yield* type(quote as HTMLTextAreaElement, "Refused");
    yield* type(notes(), "Kept note");
    answer = (_path, { body }: { body: { content?: string } }) =>
      body.content ? refuse() : null;
    yield* quietly(() => show({ card: cardOf({ id: "card_b" }) }));
    yield* settle();
    expect(writes).toContainEqual(noteWrite("card_a", "Kept note"));
    expect(notes().value).toBe("Old note");
    // The other card's failure isn't this one's.
    expect(status()).not.toBe("Couldn't save");
  })
);

it.effect("the dialog going with its page sends what is left", () =>
  Effect.gen(function* () {
    yield* show({ card: cardOf() });
    yield* type(notes(), "New note");
    yield* act(() => root?.close());
    root = undefined;
    yield* settle();
    expect(writes).toEqual([noteWrite("card_a", "New note")]);
  })
);

it.effect("closing the tab mid-edit asks first and sends the latest text", () =>
  Effect.gen(function* () {
    yield* show({ card: cardOf() });
    for (const text of ["N", "New", "New note"]) {
      yield* type(notes(), text);
    }
    const leaving = new window.Event("beforeunload", { cancelable: true });
    yield* act(() => {
      window.dispatchEvent(leaving);
    });
    yield* settle();
    expect(leaving.defaultPrevented).toBe(true);
    expect(writes).toEqual([noteWrite("card_a", "New note")]);
  })
);

it.effect("a second save keeps 'Saved' up for its own full time", () =>
  Effect.gen(function* () {
    yield* show({ card: cardOf() });
    const save = Effect.fnUntraced(function* (text: string) {
      yield* act(() => notes().focus());
      yield* type(notes(), text);
      yield* act(() => notes().blur());
      yield* settle();
    });
    yield* save("One");
    expect(status()).toBe("Saved");
    yield* wait(1500);
    yield* save("Two");
    yield* wait(800);
    expect(status()).toBe("Saved");
    yield* wait(1400);
    expect(status()).toBeFalsy();
  })
);

it.effect("Escape saves first, and stays on a card that won't save, once", () =>
  Effect.gen(function* () {
    answer = refuse;
    yield* show({ card: cardOf() });
    yield* quietly(() =>
      Effect.gen(function* () {
        yield* type(notes(), "New note");
        yield* press("Escape");
        expect(events).toEqual([]);
        expect(writes).toHaveLength(1);
        // Writing on makes the next try save again.
        yield* type(notes(), "Newer note");
        yield* press("Escape");
        expect(events).toEqual([]);
        expect(writes).toHaveLength(2);
        yield* press("Escape");
      })
    );
    expect(tags()).toEqual(["Close"]);
  })
);

it.effect("Escape closes the card before its dialog is on the page", () =>
  Effect.gen(function* () {
    yield* show({ card: cardOf(), id: "elsewhere" });
    document.getElementById("elsewhere")?.removeAttribute("id");
    yield* press("Escape", document.body);
    expect(tags()).toEqual(["Close"]);
  })
);

const saveLater = () => {
  let finish: (saved: boolean) => void = () => undefined;
  answer = () =>
    new Promise((resolve, reject) => {
      finish = (saved) => (saved ? resolve(null) : reject(new Error("no")));
    });
  return Effect.fnUntraced(function* (saved = true) {
    // A write behind this one is answered at once.
    answer = () => null;
    yield* act(() => finish(saved));
    yield* settle();
  });
};
const steps = () =>
  events.flatMap((event) => (event._tag === "Step" ? [event.direction] : []));

it.effect("quick presses each move a card", () =>
  Effect.gen(function* () {
    yield* show({ card: cardOf() });
    yield* act(() => {
      for (const key of ["ArrowRight", "ArrowRight", "ArrowLeft"]) {
        dialog()?.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, key })
        );
      }
    });
    yield* settle();
    expect(steps()).toEqual([1, 1, -1]);
  })
);

it.effect("presses while the card saves add up, and go once it has", () =>
  Effect.gen(function* () {
    const finish = saveLater();
    yield* show({ card: cardOf() });
    yield* type(notes(), "New note");
    for (const key of [
      "ArrowRight",
      "ArrowRight",
      "ArrowRight",
      "ArrowLeft",
      "ArrowRight",
    ]) {
      yield* press(key);
    }
    expect(steps()).toEqual([]);
    yield* finish();
    expect(steps()).toEqual([1, 1, 1]);
    expect(writes).toHaveLength(1);
  })
);

it.effect("a save that fails keeps the card and drops the presses", () =>
  Effect.gen(function* () {
    const finish = saveLater();
    yield* show({ card: cardOf() });
    yield* type(notes(), "New note");
    yield* quietly(() =>
      Effect.gen(function* () {
        yield* press("ArrowRight");
        yield* finish(false);
      })
    );
    expect(steps()).toEqual([]);
  })
);

it.effect("a card closed while it saves doesn't step on", () =>
  Effect.gen(function* () {
    const finish = saveLater();
    yield* show({ card: cardOf() });
    yield* type(notes(), "New note");
    yield* press("ArrowRight");
    yield* show({ card: null, cardId: null, open: false });
    yield* finish();
    expect(steps()).toEqual([]);
  })
);

it.effect(
  "a card left while it saves doesn't stop the next one from stepping on",
  () =>
    Effect.gen(function* () {
      const finish = saveLater();
      yield* show({ card: cardOf() });
      yield* type(notes(), "New note");
      yield* press("ArrowRight");
      yield* show({ card: cardOf({ id: "card_b" }) });
      yield* type(notes(), "Other note");
      yield* press("ArrowRight");
      yield* finish();
      yield* until(() => events.length > 0);
      expect(steps()).toEqual([1]);
    })
);

it.effect(
  "a card reopened while its last save runs waits for its own save to step on",
  () =>
    Effect.gen(function* () {
      const finish: (() => void)[] = [];
      answer = () => new Promise((resolve) => finish.push(() => resolve(null)));
      yield* show({ card: cardOf() });
      yield* type(notes(), "New note");
      yield* press("Escape");
      yield* show({ card: null, cardId: null, open: false });
      yield* show({ card: cardOf(), open: true });
      yield* type(notes(), "Newer note");
      yield* press("ArrowRight");
      yield* act(() => finish[0]?.());
      yield* until(() => finish.length > 1);
      yield* settle();
      expect(steps()).toEqual([]);
      // Leaving sent the first edit twice: on Escape, and as the card closed.
      for (let next = 1; next < finish.length; next += 1) {
        yield* act(() => finish[next]?.());
        yield* until(() => finish.length > next + 1 || steps().length > 0);
      }
      expect(steps()).toEqual([1]);
    })
);

it.effect(
  "a newer edit is never overtaken by one sent as the card was left",
  () =>
    Effect.gen(function* () {
      const finish: (() => void)[] = [];
      answer = () => new Promise((resolve) => finish.push(() => resolve(null)));
      yield* show({ card: cardOf() });
      yield* type(field("Markdown content"), "First content");
      yield* type(notes(), "Old visit");
      yield* show({ card: null, cardId: null, open: false });
      yield* show({ card: cardOf(), open: true });
      yield* type(notes(), "New visit");
      yield* wait(900);
      for (let next = 0; next < 3; next += 1) {
        yield* until(() => finish.length > next);
        yield* act(() => finish[next]?.());
        yield* settle();
      }
      const sent = writes.map(
        ({ args }) =>
          (args as { body: { content?: string; notes?: string } }).body
      );
      // Leaving sends the content and the note together, in either order.
      expect(sent.slice(0, 2)).toContainEqual({ content: "First content" });
      expect(sent.slice(0, 2)).toContainEqual({ notes: "Old visit" });
      expect(sent.slice(2)).toEqual([{ notes: "New visit" }]);
    })
);

it.effect("Linked from saves unsaved edits before switching cards", () =>
  Effect.gen(function* () {
    yield* transport.reply("getCard", cardOf());
    yield* transport.reply("listCardBacklinks", {
      hasMore: false,
      items: [{ id: "card_source", title: "Trip notes", type: "text" }],
    });
    yield* show({ card: cardOf(), signedIn: true });
    const backlink = () =>
      document.querySelector<HTMLElement>("[aria-label='Linked from'] button");
    yield* type(notes(), "New note");
    answer = refuse;
    yield* quietly(() =>
      Effect.gen(function* () {
        yield* act(() => backlink()?.click());
        yield* settle();
      })
    );
    expect(events).toEqual([]);
    answer = () => null;
    yield* type(notes(), "Newer note");
    yield* act(() => backlink()?.click());
    yield* settle();
    yield* until(() => events.length > 0);
    expect(events).toMatchObject([{ _tag: "OpenCard", cardId: "card_source" }]);
  })
);

it.effect("an address that names no card says so", () =>
  Effect.gen(function* () {
    yield* transport.reply("getCard", null);
    yield* show({ card: null, cardId: "card_gone" });
    // Not before someone is signed in, when nothing can be read.
    expect(events).toEqual([]);
    yield* show({ signedIn: true });
    expect(tags()).toEqual(["NoSuchCard"]);
  })
);

it.effect("archiving an emptied note says it keeps its last text", () =>
  Effect.gen(function* () {
    yield* show({ card: cardOf() });
    yield* type(field("Markdown content"), "");
    answer = () => ({ failedIds: [], results: [] });
    yield* press("e");
    expect(tags()).toEqual(["Close"]);
    expect(said.map(({ message }) => message)).toContain(
      "Empty notes aren't saved. The note keeps its last text."
    );
  })
);

const link = (extra: Partial<ClientCard> = {}) =>
  cardOf({ type: "link", url: "https://example.com", ...extra });

it.effect(
  "the title folds pasted lines and saves on Enter outside composition",
  () =>
    Effect.gen(function* () {
      yield* show({ card: link() });
      yield* act(() => field("Title").focus());
      yield* type(field("Title"), "One \n two");
      yield* act(() => {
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
      const enter = yield* press("Enter", field("Title"));
      expect(enter.defaultPrevented).toBe(true);
      // Its dialog has the focus, so it goes on hearing the card's keys.
      expect(document.activeElement?.getAttribute("role")).toBe("dialog");
      expect(writes).toEqual([
        {
          args: {
            body: { metadataTitle: "One two" },
            params: { cardId: "card_a" },
          },
          path: "updateCard",
        },
      ]);
    })
);

it.effect("leaving a blank title brings back the page's own", () =>
  Effect.gen(function* () {
    yield* show({
      card: link({
        linkPreviewStatus: "success",
        linkPreviewTitle: "Reading list",
        metadataTitle: null,
      }),
    });
    expect(field("Title").value).toBe("Reading list");
    yield* act(() => field("Title").focus());
    yield* type(field("Title"), "  ");
    yield* act(() => field("Title").blur());
    yield* settle();
    expect(field("Title").value).toBe("Reading list");
    expect(writes).toEqual([]);
  })
);

const menuItem = Effect.fnUntraced(function* (name: string) {
  yield* act(() =>
    document
      .querySelector<HTMLElement>("button[aria-label='More actions']")
      ?.click()
  );
  yield* settle();
  const item = Array.from(
    document.querySelectorAll<HTMLElement>("[role=menuitem]")
  ).find((found) => found.textContent?.trim().startsWith(name));
  yield* act(() => item?.click());
  yield* settle();
});

it.effect("two links save their PDFs at once, each asked for once", () =>
  Effect.gen(function* () {
    const finish = new Map<string, (value: unknown) => void>();
    const opened: string[] = [];
    answer = (_path, { params }: { params: { cardId: string } }) =>
      new Promise((resolve) => finish.set(params.cardId, resolve));
    const pdf = { linkPdfUrl: "https://example.com/a.pdf" } as never;
    yield* show({
      card: link(pdf),
      onOpenCard: (id) => opened.push(id),
    });
    yield* menuItem("Save PDF");
    yield* menuItem("Saving");
    yield* press("Escape", document.querySelector("[role=menu]"));
    yield* show({ card: link({ ...(pdf as object), id: "card_b" }) });
    yield* menuItem("Save PDF");
    yield* until(() => writes.length > 1);
    expect(writes.map(({ path }) => path)).toEqual([
      "saveCardPdf",
      "saveCardPdf",
    ]);
    yield* act(() =>
      finish.get("card_b")?.({ cardId: "doc_b", created: true })
    );
    yield* settle();
    yield* until(() => said.length > 0);
    said.at(-1)?.press?.();
    expect(opened).toEqual(["doc_b"]);
    yield* act(() =>
      finish.get("card_a")?.({ cardId: "doc_a", created: true })
    );
    yield* settle();
  })
);

it.effect("a PDF saved after its page was left still says so", () =>
  Effect.gen(function* () {
    let finish: (value: unknown) => void = () => undefined;
    answer = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    yield* show({
      card: link({ linkPdfUrl: "https://example.com/a.pdf" } as never),
    });
    yield* menuItem("Save PDF");
    yield* until(() => writes.length > 0);
    yield* act(() => root?.close());
    root = undefined;
    yield* act(() => finish({ cardId: "doc_a", created: true }));
    yield* until(() => said.length > 0);
    expect(said.map(({ message }) => message)).toEqual(["PDF saved"]);
  })
);

for (const [notesAre, saves] of [
  ["saved", true],
  ["refused too", false],
] as const) {
  it.effect(
    `a refused text is gone from the card once closed, its notes ${notesAre}`,
    () =>
      Effect.gen(function* () {
        const card = cardOf();
        yield* transport.reply("getCard", card);
        // Either write can go first, and a refused one reads the card again:
        // that read has to know the notes that were saved.
        const saved = { ...card, notes: "New note" };
        answer = (_path, { body }: { body: { content?: string } }) =>
          body.content || !saves
            ? refuse()
            : transport.reply("getCard", saved).pipe(Effect.as(saved));
        yield* quietly(() =>
          Effect.gen(function* () {
            yield* show({ card: null, cardId: card.id, signedIn: true });
            yield* type(field("Markdown content"), "Refused");
            yield* type(notes(), "New note");
            yield* show({ cardId: null, open: false });
            yield* until(() => writes.length > 1);
            yield* settle();
          })
        );
        yield* show({ cardId: card.id, open: true });
        const kept = saves ? "New note" : "Old note";
        yield* until(() => notes().value === kept);
        expect(field("Markdown content").value).toBe("A note");
        expect(notes().value).toBe(kept);
      })
  );
}

it.effect("a picture copied after its page was left still says so", () =>
  Effect.gen(function* () {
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
    yield* Effect.gen(function* () {
      yield* show({ card: cardOf({ fileName: "lamp.png", type: "image" }) });
      yield* press("c");
      expect(said.map(({ message }) => message)).toEqual(["Copying image…"]);
      yield* act(() => root?.close());
      root = undefined;
      yield* act(() => finish());
      yield* until(() => said.length > 1);
      expect(said.at(-1)?.message).toBe("Image copied to clipboard");
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: clipboard,
          });
          globalThis.ClipboardItem = realItem;
        })
      )
    );
  })
);

it.effect("a refused picture upload says so and frees the controls", () =>
  Effect.gen(function* () {
    const realFetch = globalThis.fetch;
    let puts = 0;
    globalThis.fetch = (() => {
      puts += 1;
      return Promise.resolve(new Response(null, { status: 400 }));
    }) as unknown as typeof fetch;
    answer = () => ({
      fileKey: "thumb",
      uploadUrl: "https://r2.test/put",
    });
    yield* Effect.gen(function* () {
      yield* show({ card: link() });
      const input = document.querySelector<HTMLInputElement>(
        "[data-testid=link-image-input]"
      );
      const file = new File([new Uint8Array(8)], "lamp.png", {
        type: "image/png",
      });
      const pick = Effect.fnUntraced(function* () {
        Object.defineProperty(input, "files", {
          configurable: true,
          value: [file],
        });
        const before = said.length;
        yield* act(() => {
          input?.dispatchEvent(new window.Event("change", { bubbles: true }));
        });
        yield* until(() => said.length > before);
      });
      yield* quietly(pick);
      expect(puts).toBe(1);
      expect(said).toHaveLength(1);
      yield* quietly(pick);
      expect(puts).toBe(2);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          globalThis.fetch = realFetch;
        })
      )
    );
  })
);

it.effect(
  "a card opens beside the library, and over a Revisit deck it waits",
  () =>
    Effect.gen(function* () {
      const layout = () => dialog()?.dataset.cardLayout;
      const overlay = () =>
        document.querySelector("[data-slot='dialog-overlay']") !== null;
      yield* show({ card: cardOf() });
      expect(layout()).toBe("panel");
      expect(overlay()).toBe(false);
      expect(dialog()?.contains(document.activeElement)).toBe(true);

      yield* show({ open: false });
      yield* show({ open: true, overDeck: true });
      expect(layout()).toBe("panel");
      expect(overlay()).toBe(true);
    })
);

it.effect("a PDF in the panel has no tools of the browser's", () =>
  Effect.gen(function* () {
    const fileUrl = "https://files.test/plan.pdf";
    yield* show({
      card: cardOf({
        fileName: "plan.pdf",
        fileUrl,
        mimeType: "application/pdf",
        type: "document",
      }),
    });
    expect(dialog()?.querySelector("iframe")?.getAttribute("src")).toBe(
      `${fileUrl}#toolbar=0`
    );
  })
);

it.effect(
  "the Focus shortcut reaches an open note while nothing has the focus",
  () =>
    Effect.gen(function* () {
      yield* show({ card: cardOf() });
      yield* act(() => (document.activeElement as HTMLElement).blur());
      const press = new window.KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        key: "e",
      });
      yield* act(() => document.body.dispatchEvent(press));
      expect(press.defaultPrevented).toBe(true);
    })
);
