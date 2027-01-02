import { randomOf } from "@teak/shared/testing/random";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, newNote, noteWindow, reloadApp } from "../helpers/app";
import { shakyConnection } from "../helpers/connection";
import { expectProblem } from "../helpers/page-watch";
import { editNote, goToEnd, NOTE_EDITOR, openCard } from "./editor-library";
import { seeds } from "../helpers/seeds";
import { expect, test } from "./fixtures";

/**
 * Someone writing and editing notes in a hurry on a connection that comes and
 * goes, closing them every way there is. Whatever they did, the page and the
 * server must end up with each note once, as last written. It finds what no
 * spec was written for: a note lost or saved twice, an edit that never went.
 *
 * A failure names its seed: put it alone in SEEDS to repeat it.
 */
const SEEDS = seeds([5, 17, 29]);
const ROUNDS = 5;
const NOTES_A_ROUND = 3;

const CLOSINGS = ["Escape", "ControlOrMeta+Enter", "button"] as const;
const SAVED_NOTES = 3;
/** Every note starts with this, unlike the cards an account begins with. */
const MARK = "Random note";

for (const seed of SEEDS) {
  test(`notes written at random are each kept once, as last written, seed ${seed}`, ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const { chance, pick } = randomOf(seed);
        // Each save reads the lists again, and nobody writes this quickly.
        expectProblem(browser, "storm", /\/v1\/(?:cards|folders|me)\b/);
        // What the dropped connection stops is said, and logged.
        expectProblem(browser, "error", /logged Failed to /);

        const notes: string[] = [];
        const done: string[] = [];
        const write = () => {
          const text = `${MARK} ${seed} ${notes.length}`;
          notes.push(text);
          return text;
        };
        yield* library.createMany(
          Array.from({ length: SAVED_NOTES }, () => ({
            cardType: "text" as const,
            content: write(),
          }))
        );
        const connect = yield* shakyConnection(browser);
        yield* gotoApp(browser, "/");

        const kept = async () => {
          const { items } = await library.client.cards.list({
            include: "content",
            limit: 100,
          });
          return items.flatMap(({ content, id }) =>
            content?.startsWith(MARK) ? [{ content, id }] : []
          );
        };
        const shown = () =>
          browser.evaluate((mark) => {
            const tiles =
              document.querySelectorAll<HTMLElement>("[data-card-shell]");
            return Array.from(tiles, ({ innerText }) =>
              innerText.trim().replace(/\s+/g, " ")
            ).filter((text) => text.startsWith(mark));
          }, MARK);
        const onTiles = () =>
          notes.map((text) => text.replace(/\s+/g, " ")).sort();
        /** How many of these cards the page can open: a note being saved can't. */
        const openable = (ids: string[]) =>
          browser.evaluate(
            (wanted) =>
              wanted.filter((id) =>
                document.querySelector(`[data-card-id="${id}"]`)
              ).length,
            ids
          );
        const compared = Effect.gen(function* () {
          const server = yield* Effect.promise(kept);
          const ids = server.map(({ id }) => id);
          return {
            openable: yield* Effect.promise(() => openable(ids)),
            page: (yield* Effect.promise(shown)).sort(),
            server: server.map(({ content }) => content).sort(),
          };
        });
        const agree = (when: string) =>
          Effect.promise(() =>
            expect
              .poll(() => Effect.runPromise(compared), {
                message: `${when}, after ${done.join(", ")}`,
                timeout: 30_000,
              })
              .toEqual({
                openable: notes.length,
                page: onTiles(),
                server: [...notes].sort(),
              })
          );
        /** What was just written shows at once, saved or not. */
        const shows = Effect.promise(() =>
          expect
            .poll(async () => (await shown()).sort(), {
              message: `after ${done.join(", ")}`,
            })
            .toEqual(onTiles())
        );
        const press = (key: string) =>
          Effect.promise(() => browser.keyboard.press(key));
        const close = Effect.fnUntraced(function* (finish: string) {
          const how = pick(CLOSINGS);
          done.push(how);
          yield* how === "button"
            ? Effect.promise(() =>
                noteWindow(browser).getByRole("button", finish).click()
              )
            : press(how);
          yield* Effect.promise(() =>
            expect(noteWindow(browser)).toHaveCount(0)
          );
        });
        const type = (text: string) =>
          Effect.promise(() => browser.keyboard.type(text));

        /** Types `text`, with a new paragraph now and then; its Markdown. */
        const typeNote = Effect.fnUntraced(function* (text: string) {
          yield* type(text);
          if (!chance(0.3)) {
            return text;
          }
          yield* press("Enter");
          yield* type("Another thought");
          return `${text}\n\nAnother thought`;
        });
        const add = Effect.fnUntraced(function* (online: boolean) {
          const at = notes.length;
          done.push(`new ${at}`);
          const editor = yield* newNote({ browser, screen });
          notes[at] = yield* typeNote(write());
          if (online && chance(0.25)) {
            done.push("reload");
            yield* reloadApp(browser);
            yield* newNote({ browser, screen });
            yield* goToEnd(browser, NOTE_EDITOR);
            yield* type(" kept");
            notes[at] += " kept";
          }
          if (chance(0.25)) {
            done.push("discard");
            yield* Effect.promise(() =>
              noteWindow(browser).getByRole("button", "Discard").click()
            );
            if (chance(0.5)) {
              notes.splice(at, 1);
              yield* Effect.promise(() =>
                expect(noteWindow(browser)).toHaveCount(0)
              );
              return;
            }
            done.push("undo");
            yield* Effect.promise(() =>
              browser
                .locator('[data-slot="toast"]')
                .filter({ hasText: "Note discarded" })
                .first()
                .getByRole("button", "Undo")
                .click()
            );
            yield* Effect.promise(() => expect(editor).toBeFocused());
          }
          yield* close("Save");
        });
        const open = Effect.fnUntraced(function* (id: string) {
          const tile = browser.locator(`[data-card-id="${id}"]`);
          yield* Effect.promise(() =>
            expect(tile, `${id} to open, after ${done.join(", ")}`).toHaveCount(
              1
            )
          );
          yield* Effect.promise(() => tile.focus());
          yield* press("Enter");
          yield* editNote(browser, openCard(browser));
          yield* goToEnd(browser, NOTE_EDITOR);
        });
        const leave = Effect.gen(function* () {
          yield* press("Escape");
          yield* Effect.promise(() => expect(openCard(browser)).toHaveCount(0));
        });
        const edit = Effect.fnUntraced(function* (id: string, at: number) {
          done.push(`edit ${at}`);
          yield* open(id);
          yield* type(` and ${done.length}`);
          notes[at] += ` and ${done.length}`;
          yield* close("Done");
          yield* leave;
        });
        for (let round = 0; round < ROUNDS; round += 1) {
          const saved = yield* Effect.promise(kept);
          const dropsAt = chance(0.6) ? pick([0, 1, 2]) : NOTES_A_ROUND;
          for (let at = 0; at < NOTES_A_ROUND; at += 1) {
            if (at === dropsAt) {
              done.push("offline");
              yield* connect(false);
            }
            if (chance(0.5)) {
              yield* add(at < dropsAt);
            } else {
              const { content, id } = pick(saved);
              const which = notes.findIndex(
                (text) => text === content || text.startsWith(`${content} and`)
              );
              yield* edit(id, which);
            }
            yield* shows;
          }
          if (dropsAt < NOTES_A_ROUND) {
            done.push("online");
            yield* connect(true);
          }
          yield* agree(`round ${round}`);
        }
        yield* reloadApp(browser);
        yield* agree("reloaded");
      })
    ));
}
