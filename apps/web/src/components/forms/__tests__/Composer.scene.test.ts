import { test } from "bun:test";
import { Effect } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { english } from "@/__tests__/helpers/scene";
import { I18n } from "@/lib/i18n";
import {
  Account,
  Composer,
  Draft,
  OpenNote,
  Show,
  ShowUpgrade,
  State,
  TellShown,
  WatchRoom,
} from "../Composer";
import { EMPTY_COMPOSER } from "../composerState";

const card = HtmlLocator.role("button", { name: "New note" });

const { message } = Composer;
const room = (full: boolean, pasting = false) =>
  message.CheckedRoom({ full, pasteReachedLimit: false, pasting });
type Scene = Effect.Success<ReturnType<typeof make>>;
const make = (draft: string) =>
  Effect.map(HtmlScene.make(Composer, {}), (s) =>
    s
      .shared(I18n, english)
      .shared(Account, AsyncResult.initial())
      .shared(Draft, draft)
      .shared(State, { ...EMPTY_COMPOSER, content: draft })
  );
/** The first card holding `draft`; every command it starts must be named. */
const scene = (draft: string, steps: (s: Scene) => unknown) =>
  make(draft).pipe(Effect.map(steps), Effect.scoped, Effect.runSync);
const live = (s: Scene) =>
  s
    .mounted(Show, message.Shown({ writing: false }))
    .expectExact(TellShown.make())
    .resolve(TellShown)
    .mounted(WatchRoom, room(false));

test("a press on the card opens the note's window", () => {
  scene("", (s) =>
    live(s).click(card).expectExact(OpenNote.make()).resolve(OpenNote)
  );
});

test("someone writing before the page is live goes on in the window", () => {
  scene("Early", (s) =>
    s
      .expect(card)
      .toBeAbsent()
      .mounted(Show, message.Shown({ writing: true }))
      .expectExact(TellShown.make(), OpenNote.make())
      .resolve(TellShown)
      .resolve(OpenNote)
      .mounted(WatchRoom, room(false))
  );
});

test("a full free plan is said once, until there's room again", () => {
  scene("", (s) =>
    live(s)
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
  scene("", (s) => live(s).mounted(WatchRoom, room(true, true)).expectNone());
});
