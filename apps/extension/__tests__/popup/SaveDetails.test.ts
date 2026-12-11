import { describe, expect, test } from "bun:test";
import { englishMessages } from "@teak/i18n";
import { Story } from "effect/ui/testing";
import {
  LoadDetails,
  LoadRecentTags,
  PatchCard,
  PostDraft,
  SaveDetails,
  SaveDetailsEvents,
  SaveDetailsMessage,
} from "../../entrypoints/popup/SaveDetails";

const i18n = { locale: "en", messages: englishMessages } as const;
const props = { alreadySaved: false, cardId: "card_1", i18n, userId: "u1" };
const { details, status } = englishMessages.extension.popup;

type Cursor = ReturnType<typeof start>;

const start = (overrides: Partial<typeof props> = {}) =>
  Story.start(SaveDetails, { ...props, ...overrides }).resolve(
    LoadRecentTags,
    SaveDetailsMessage.LoadedRecentTags({ tags: ["reading"] })
  );

const ready = () =>
  start().resolve(
    LoadDetails,
    SaveDetailsMessage.LoadedDetails({ card: null, libraryTags: ["design"] })
  );

/** Settles the drafts handed to the background, and returns the last one. */
const lastDraft = (s: Cursor) => {
  let draft: unknown;
  while (true) {
    const posted = s.pending.find(
      ({ command }) => command.name === PostDraft.key
    );
    if (!posted) {
      return draft;
    }
    draft = (posted.command.args as { draft: unknown }).draft;
    s.resolve(PostDraft, undefined as never);
  }
};

const patchArgs = (s: Cursor) =>
  s.pending.find(({ command }) => command.name === PatchCard.key)?.command.args;

const focus = (s: Cursor) =>
  s
    .send(SaveDetailsMessage.FocusedTags())
    .emitted(SaveDetailsEvents.KeptOpen());

describe("SaveDetails", () => {
  test("Enter in the tag input saves the tags at once", () => {
    const s = focus(ready()).send(
      SaveDetailsMessage.ChangedTagInput({ value: "Ideas" })
    );
    s.send(SaveDetailsMessage.PressedEnter());
    expect(s.model.current.tags).toEqual(["Ideas"]);
    expect(s.model.tagInput).toBe("");
    const change = { addedTags: ["Ideas"], cardId: "card_1", tags: ["Ideas"] };
    expect(patchArgs(s)).toEqual({ change });
    lastDraft(s);
    s.resolve(
      PatchCard,
      SaveDetailsMessage.FinishedPatch({ change, outcome: "updated" })
    );
    expect(lastDraft(s)).toBeNull();
  });

  test("Enter picks the highlighted suggestion, recent tags first", () => {
    const s = focus(ready())
      .send(SaveDetailsMessage.MovedHighlight({ down: true }))
      .send(SaveDetailsMessage.MovedHighlight({ down: true }))
      .send(SaveDetailsMessage.PressedEnter());
    expect(s.model.current.tags).toEqual(["design"]);
    lastDraft(s);
    s.keepPending(PatchCard);
  });

  test("a note saves when it loses focus, then shows Saved for a moment", () => {
    const s = ready().send(SaveDetailsMessage.ChangedNotes({ notes: "Later" }));
    // The background holds the draft before anything is saved.
    expect(lastDraft(s)).toEqual({ cardId: "card_1", notes: "Later" });
    s.send(SaveDetailsMessage.BlurredNotes());
    const change = { cardId: "card_1", notes: "Later" };
    expect(patchArgs(s)).toEqual({ change });
    lastDraft(s);
    s.resolve(
      PatchCard,
      SaveDetailsMessage.FinishedPatch({ change, outcome: "updated" })
    );
    expect(lastDraft(s)).toBeNull();
    expect(s.model.noteSaved).toBe(true);
    expect(s.subscriptions).toContain("noteSaved:1");
    s.subscription("noteSaved:1", SaveDetailsMessage.HidNoteSaved());
    expect(s.model.noteSaved).toBe(false);
  });

  test("a failed save keeps what was typed, says why and offers Retry", () => {
    const change = { cardId: "card_1", notes: "Offline note" };
    const s = ready().send(
      SaveDetailsMessage.ChangedNotes({ notes: "Offline note" })
    );
    lastDraft(s);
    s.send(SaveDetailsMessage.BlurredNotes());
    lastDraft(s);
    s.resolve(
      PatchCard,
      SaveDetailsMessage.FinishedPatch({ change, outcome: "unreachable" })
    );
    expect(s.model.current.notes).toBe("Offline note");
    expect(s.model.saveError).toBe(status.unreachable);
    // The failed change goes back to the background's draft.
    expect(lastDraft(s)).toEqual(change);
    s.send(SaveDetailsMessage.ClickedRetrySave());
    expect(patchArgs(s)).toEqual({ change });
    lastDraft(s);
    s.keepPending(PatchCard);
  });

  test("a rate limit and a lost sign-in say so in the popup's words", () => {
    const s = ready().send(SaveDetailsMessage.ChangedNotes({ notes: "n" }));
    lastDraft(s);
    const change = { cardId: "card_1", notes: "n" };
    s.send(SaveDetailsMessage.BlurredNotes());
    lastDraft(s);
    s.resolve(
      PatchCard,
      SaveDetailsMessage.FinishedPatch({ change, outcome: "rateLimited" })
    );
    expect(s.model.saveError).toBe(status.rateLimited);
    lastDraft(s);
    s.send(SaveDetailsMessage.ClickedRetrySave());
    lastDraft(s);
    s.resolve(
      PatchCard,
      SaveDetailsMessage.FinishedPatch({ change, outcome: "unauthenticated" })
    );
    expect(s.model.saveError).toBe(details.signInAgain);
    lastDraft(s);
  });

  test("a tag over the limit is refused before any request", () => {
    const s = ready()
      .send(SaveDetailsMessage.ChangedTagInput({ value: "x".repeat(65) }))
      .send(SaveDetailsMessage.PressedEnter());
    expect(s.model.current.tags).toEqual([]);
    expect(s.model.tagError).toContain("64");
    expect(patchArgs(s)).toBeUndefined();
  });

  test("a page already saved fills in its own tags and note", () => {
    const s = start({ alreadySaved: true });
    expect(s.model.load).toBe("loading");
    s.resolve(
      LoadDetails,
      SaveDetailsMessage.LoadedDetails({
        card: { notes: "Mine", tags: ["kept"] },
        libraryTags: [],
      })
    );
    expect(s.model.load).toBe("ready");
    expect(s.model.current).toEqual({ notes: "Mine", tags: ["kept"] });
    // Nothing changed, so leaving the note saves nothing.
    s.send(SaveDetailsMessage.BlurredNotes());
    expect(lastDraft(s)).toBeNull();
    expect(patchArgs(s)).toBeUndefined();
  });

  test("a page already saved shows no fields when its tags can't load", () => {
    const s = start({ alreadySaved: true }).resolve(
      LoadDetails,
      SaveDetailsMessage.FailedLoadDetails()
    );
    expect(s.model.load).toBe("error");
    s.send(SaveDetailsMessage.ClickedRetryLoad());
    expect(s.model.load).toBe("loading");
    s.keepPending(LoadDetails).keepPending(LoadRecentTags);
  });

  test("a card changed elsewhere is read again, while nothing is unsaved", () => {
    const s = ready();
    expect(s.subscriptions).toEqual(['changedElsewhere:"card_1"']);
    s.subscription(
      'changedElsewhere:"card_1"',
      SaveDetailsMessage.ChangedElsewhere()
    );
    expect(s.pending[0]?.command.args).toEqual({
      alreadySaved: true,
      cardId: "card_1",
    });
    s.resolve(
      LoadDetails,
      SaveDetailsMessage.LoadedDetails({
        card: { notes: "From the app", tags: ["ai-tag"] },
        libraryTags: ["design"],
      })
    );
    expect(s.model.current).toEqual({
      notes: "From the app",
      tags: ["ai-tag"],
    });
    expect(s.model.confirmed).toEqual(s.model.current);
  });

  test("a change elsewhere never overwrites what the popup is typing", () => {
    const s = ready().send(SaveDetailsMessage.ChangedNotes({ notes: "Mine" }));
    lastDraft(s);
    s.subscription(
      'changedElsewhere:"card_1"',
      SaveDetailsMessage.ChangedElsewhere()
    );
    expect(s.pending).toEqual([]);
    expect(s.model.current.notes).toBe("Mine");
  });

  test("a change skipped while typing is read in once the edit saves", () => {
    const s = start({ alreadySaved: true }).resolve(
      LoadDetails,
      SaveDetailsMessage.LoadedDetails({
        card: { notes: "", tags: ["to read", "gone"] },
        libraryTags: [],
      })
    );
    s.send(SaveDetailsMessage.ChangedNotes({ notes: "Mine" }));
    lastDraft(s);
    // "gone" is removed in another app while the note is being typed.
    s.subscription(
      'changedElsewhere:"card_1"',
      SaveDetailsMessage.ChangedElsewhere()
    );
    expect(s.pending).toEqual([]);
    s.send(SaveDetailsMessage.BlurredNotes());
    const change = { cardId: "card_1", notes: "Mine" };
    expect(patchArgs(s)).toEqual({ change });
    lastDraft(s);
    s.resolve(
      PatchCard,
      SaveDetailsMessage.FinishedPatch({ change, outcome: "updated" })
    );
    lastDraft(s);
    expect(
      s.pending.find(({ command }) => command.name === LoadDetails.key)?.command
        .args
    ).toEqual({ alreadySaved: true, cardId: "card_1" });
    s.resolve(
      LoadDetails,
      SaveDetailsMessage.LoadedDetails({
        card: { notes: "Mine", tags: ["to read"] },
        libraryTags: [],
      })
    );
    expect(s.model.current.tags).toEqual(["to read"]);
    expect(s.model.staleElsewhere).toBe(false);
    // The next tag edit sends the list without the removed tag.
    s.send(SaveDetailsMessage.ClickedRemoveTag({ tag: "to read" }));
    expect(patchArgs(s)).toEqual({ change: { cardId: "card_1", tags: [] } });
    lastDraft(s);
    s.keepPending(PatchCard);
  });
});
