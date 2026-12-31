import type * as Component from "effect/ui/Component";
import { afterEach, beforeEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it, TestClock } from "@teak/shared/testing/effectTest";
import { Clock, Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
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
const { refusedEditsAtom } = await import("../refusedEdits");

type Props = Component.Props<typeof OpenCard>;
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
      yield* act(() => {
        root?.run(Atom.set(refusedEditsAtom, new Map()));
        root?.close();
      });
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
const written = () =>
  document.querySelector<HTMLTextAreaElement>("[data-note-window] textarea");
/** The note's box in the window it is written in. */
const editor = Effect.fnUntraced(function* () {
  yield* until(() => written() !== null);
  return written() as HTMLTextAreaElement;
});
/** Opens the note's window with its button. */
const edit = Effect.fnUntraced(function* () {
  yield* act(() => {
    dialog()?.querySelector<HTMLElement>("[aria-keyshortcuts$='+E']")?.click();
  });
  yield* settle();
});
/** Ctrl+Enter in the note's window. */
const saveKey = Effect.fnUntraced(function* () {
  yield* act(() => {
    written()?.dispatchEvent(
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

it.effect("a note is read in the card and written in a window over it", () =>
  Effect.gen(function* () {
    yield* show({ card: cardOf() });
    expect(field("Markdown content").disabled).toBe(true);
    expect(written()).toBeNull();
    yield* edit();
    yield* type(yield* editor(), "Saved by itself");
    // The card under the window waits, and shows the text once it closes.
    expect(field("Markdown content").value).toBe("A note");
    yield* wait(900);
    yield* settle();
    expect(writes).toHaveLength(1);
    yield* type(yield* editor(), "Saved by hand");
    yield* saveKey();
    expect(writes).toHaveLength(2);
    yield* until(() => written() === null);
    expect(field("Markdown content").value).toBe("Saved by hand");
    expect(tags()).toEqual([]);
  })
);

it.effect("a note emptied in its window keeps the text it last saved", () =>
  Effect.gen(function* () {
    yield* show({ card: cardOf() });
    yield* edit();
    yield* type(yield* editor(), "");
    yield* saveKey();
    yield* until(() => written() === null);
    expect(writes).toEqual([]);
    expect(field("Markdown content").value).toBe("A note");
    expect(said.map(({ message }) => message)).toEqual([
      "Empty notes aren't saved. The note keeps its last text.",
    ]);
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

const link = (extra: Partial<ClientCard> = {}) =>
  cardOf({ type: "link", url: "https://example.com", ...extra });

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
    `a refused text is back when its card opens again, its notes ${notesAre}`,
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
            yield* type(notes(), "New note");
            yield* edit();
            yield* type(yield* editor(), "Refused");
            yield* show({ cardId: null, open: false });
            yield* until(() => writes.length > 1);
            yield* settle();
          })
        );
        // The notification leads back to the card, now that it has closed.
        expect(said.at(-1)?.press).toBeDefined();
        yield* show({ cardId: card.id, open: true });
        yield* until(() => notes().value === "New note");
        expect(field("Markdown content").value).toBe("Refused");
        expect(status()).toBe("Couldn't save");
        // It is tried again, and once saved it isn't kept any longer.
        writes.length = 0;
        answer = () => null;
        yield* wait(900);
        yield* until(() => writes.length === (saves ? 1 : 2));
        yield* until(() => status() === "Saved");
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
      `${fileUrl}#toolbar=0&view=FitH`
    );
  })
);
