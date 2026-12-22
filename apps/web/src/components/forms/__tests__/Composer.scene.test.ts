import { test } from "bun:test";
import { Effect } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { english } from "@/__tests__/helpers/scene";
import { MarkdownEditor } from "@/components/text-editor/MarkdownEditor";
import { I18n } from "@/lib/i18n";
import {
  Account,
  Composer,
  Draft,
  Show,
  ShowUpgrade,
  State,
  SubmitDraft,
  TellShown,
  WatchRoom,
} from "../Composer";
import { DraftLinks } from "../composerCardLinks";
import { EMPTY_COMPOSER } from "../composerState";

const save = HtmlLocator.role("button", { name: /^Save/ });

const { message } = Composer;
const room = (full: boolean, pasting = false) =>
  message.CheckedRoom({ full, pasteReachedLimit: false, pasting });
type Scene = Effect.Success<ReturnType<typeof make>>;
const make = (draft: string) =>
  Effect.map(HtmlScene.make(Composer, { autoFocus: false }), (s) =>
    s
      .shared(I18n, english)
      .shared(Account, AsyncResult.initial())
      .shared(Draft, draft)
      .shared(State, { ...EMPTY_COMPOSER, content: draft })
      .shared(DraftLinks, { search: () => Effect.succeed([]) })
      .mounted(Show, message.Shown())
      .expectExact(TellShown.make())
      .resolve(TellShown)
      .mounted(WatchRoom, room(false))
  );
/** The composer holding `draft`; every command it starts must be named. */
const scene = (draft: string, steps: (s: Scene) => unknown) =>
  make(draft).pipe(Effect.map(steps), Effect.scoped, Effect.runSync);

test("an empty box offers nothing to save, and a typed one does", () => {
  scene("", (s) =>
    s
      .expect(save)
      .toBeAbsent()
      .childEmit(
        MarkdownEditor,
        MarkdownEditor.events.Changed({ markdown: "Hi" })
      )
      .expectExact(Draft.set("Hi"))
      .resolve(Draft.set("Hi"))
  );
});

test("Save sends the draft once per press, by button or shortcut", () => {
  scene("A thought", (s) =>
    s
      .click(save)
      .expectExact(SubmitDraft.make({ onOpenCard: undefined }))
      .resolve(SubmitDraft)
      .childEmit(MarkdownEditor, MarkdownEditor.events.Save())
      .expectExact(SubmitDraft.make({ onOpenCard: undefined }))
      .resolve(SubmitDraft)
  );
});

test("a full free plan is said once, until there's room again", () => {
  scene("", (s) =>
    s
      .mounted(WatchRoom, room(true))
      .expectExact(ShowUpgrade.make())
      .resolve(ShowUpgrade)
      .mounted(WatchRoom, room(true))
      .expectNone()
      .mounted(WatchRoom, room(false))
      .mounted(WatchRoom, room(true))
      .expectExact(ShowUpgrade.make())
      .resolve(ShowUpgrade)
  );
});

test("a full plan waits while pasted links are still being saved", () => {
  scene("", (s) => s.mounted(WatchRoom, room(true, true)).expectNone());
});
