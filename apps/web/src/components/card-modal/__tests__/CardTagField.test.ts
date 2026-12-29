import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Deferred, Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const notices: string[] = [];
let undo: (() => void) | undefined;
mock.module("@/components/ui/toast", () => ({
  toast: Object.assign(
    (message: string, options?: { action?: { onClick: () => void } }) => {
      notices.push(message);
      undo = options?.action?.onClick;
    },
    {
      error: (message: string) => notices.push(message),
      success: () => undefined,
    }
  ),
}));

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { cardQueries } = await import("@/lib/queries/cards");
const { CardTagField } = await import("../CardTagField");

let root: Page | undefined;

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      undo = undefined;
      notices.length = 0;
      transport.reset();
      document.body.replaceChildren();
    })
  )
);

const step = (action: () => void) =>
  act(() =>
    Effect.gen(function* () {
      action();
      yield* transport.settle();
    })
  );

const show = Effect.fnUntraced(function* (
  tags: string[],
  { aiTags = [], id = "card_a", readOnly = false } = {} as {
    aiTags?: string[];
    id?: string;
    readOnly?: boolean;
  }
) {
  if (!root) {
    root = openPage(
      document.body.appendChild(document.createElement("div")),
      transport.client
    );
  }
  yield* step(() =>
    root?.show(
      draw(CardTagField, {
        card: { aiTags, id, isHidden: false, tags },
        readOnly,
      })
    )
  );
});
const field = () => {
  const input = document.querySelector("input");
  if (!input) {
    throw new Error("No tag field");
  }
  return input;
};
const press = Effect.fnUntraced(function* (key: string, isComposing = false) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    isComposing,
    key,
  });
  yield* step(() => field().dispatchEvent(event));
  return event.defaultPrevented;
});
const type = (value: string) =>
  step(() => {
    field().value = value;
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
const add = Effect.fnUntraced(function* (value: string) {
  yield* type(value);
  yield* press("Enter");
});
const sent = () =>
  transport.calls.map(
    ({ args }) => (args as { body: { tags?: string[] } }).body.tags
  );

it.live("a card with 100 tags says it is full", () =>
  Effect.gen(function* () {
    yield* show(Array.from({ length: 100 }, (_, index) => `tag${index}`));
    yield* add("one more");
    expect(sent()).toEqual([]);
    expect(document.querySelector("[role='alert']")?.textContent).toBe(
      "A card can have at most 100 tags"
    );
  })
);

it.live(
  "Undo removes only the tag that hid the card, keeping a later edit",
  () =>
    Effect.gen(function* () {
      yield* show(["work"]);
      yield* add("secret");
      expect(undo).toBeDefined();
      transport.client.setQueryData(
        cardQueries.card({ id: "card_a" }).queryKey,
        {
          id: "card_a",
          tags: ["work", "secret", "later"],
        } as never
      );
      yield* step(() => undo?.());
      expect(sent().at(-1)).toEqual(["work", "later"]);
    })
);

it.live(
  "Undo after moving to another card restores the hidden card's own tags",
  () =>
    Effect.gen(function* () {
      yield* show(["work"]);
      yield* add("secret");
      yield* show(["other"], { id: "card_b" });
      yield* step(() => undo?.());
      expect(transport.calls.at(-1)?.args).toMatchObject({
        body: { tags: ["work"] },
        params: { cardId: "card_a" },
      });
    })
);

it.live("a tag just added stays when a read brings the old tags back", () =>
  Effect.gen(function* () {
    // Edits are sent one at a time, so the second waits for this answer.
    const answered = yield* Deferred.make<null>();
    transport.onCall(() => Deferred.await(answered));
    yield* show(["manual"]);
    yield* add("draft");
    yield* show(["manual", "draft"]);
    // A read that began before the edit.
    yield* show(["manual"]);
    yield* add("later");
    yield* step(() => Deferred.doneUnsafe(answered, Effect.succeed(null)));
    expect(sent()).toEqual([
      ["manual", "draft"],
      ["manual", "draft", "later"],
    ]);
  })
);
