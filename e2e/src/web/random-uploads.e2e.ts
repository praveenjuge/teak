import { randomOf } from "@teak/shared/testing/random";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { until } from "../effect/waits";
import { gotoApp, reloadApp } from "../helpers/app";
import { shakyConnection } from "../helpers/connection";
import { expectProblem } from "../helpers/page-watch";
import { seeds } from "../helpers/seeds";
import type { Browser } from "../helpers/test";
import { expect, test } from "./fixtures";

/**
 * Files dropped on the library a few at a time, some of a kind Teak doesn't
 * take, on a connection that comes and goes. Every good file must end up as
 * one card, once what failed is sent again. It finds what no spec was written
 * for: a file lost, a second card from a second try, a tile that stays.
 *
 * A failure names its seed: put it alone in SEEDS to repeat it.
 */
const SEEDS = seeds([3, 8, 21]);
const ROUNDS = 4;
const DROPS_A_ROUND = 3;

const KINDS = {
  "image/png": "png",
  "text/plain": "txt",
  "text/markdown": "md",
  "application/x-unknown": "nope",
} as const;
type Kind = keyof typeof KINDS;
const REFUSED: Kind = "application/x-unknown";

/** Drops a file of each kind on the page, each with a picture or text of its own. */
const dropFiles = (
  browser: Browser,
  files: readonly { kind: string; name: string }[]
) =>
  Effect.promise(() =>
    browser.evaluate(
      async (wanted) => {
        const dataTransfer = new DataTransfer();
        for (const { kind, name } of wanted) {
          let content: BlobPart = `The text of ${name}`;
          if (kind === "image/png") {
            const canvas = new OffscreenCanvas(40, 30);
            const context = canvas.getContext("2d");
            context?.fillText(name, 0, 20);
            content = await canvas.convertToBlob();
          }
          dataTransfer.items.add(new File([content], name, { type: kind }));
        }
        document.querySelector("main")?.dispatchEvent(
          new DragEvent("drop", {
            bubbles: true,
            cancelable: true,
            dataTransfer,
          })
        );
        return null;
      },
      files as { kind: string; name: string }[]
    )
  );

for (const seed of SEEDS) {
  test(`files dropped at random each become one card, seed ${seed}`, ({
    browser,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const { chance, pick } = randomOf(seed);
        // Each card made reads the lists again, and nobody drops this quickly.
        expectProblem(browser, "storm", /\/v1\/(?:cards|folders|me)\b/);
        const connect = yield* shakyConnection(browser);
        yield* gotoApp(browser, "/");

        const good: string[] = [];
        /** Those of this round that Teak doesn't take. */
        let refused: string[] = [];
        const done: string[] = [];
        let dropped = 0;
        const mark = `random-${seed}-`;

        /** The files the page shows, and how many of them failed. */
        const shown = () =>
          browser.evaluate((prefix) => {
            const shells = [...document.querySelectorAll("[data-card-shell]")];
            const nameIn = (shell: Element) =>
              new RegExp(`${prefix}\\d+\\.\\w+`).exec(shell.innerHTML)?.[0];
            return {
              failed: shells.flatMap((shell) =>
                shell.querySelector(".upload-failure")
                  ? [nameIn(shell) ?? "?"]
                  : []
              ),
              files: shells.flatMap((shell) => nameIn(shell) ?? []).sort(),
              saved: shells.flatMap((shell) =>
                shell.querySelector("[data-card-id]")
                  ? [nameIn(shell) ?? "?"]
                  : []
              ),
            };
          }, mark);
        const kept = async () => {
          const { items } = await library.client.cards.list({
            include: "metadata",
            limit: 100,
          });
          return items
            .flatMap(({ fileName }) =>
              fileName?.startsWith(mark) ? [fileName] : []
            )
            .sort();
        };
        const uploaded = Effect.promise(() =>
          expect(
            browser
              .locator('[data-slot="toast"]')
              .filter({ hasText: "Uploading" })
          ).toHaveCount(0, { timeout: 30_000 })
        );
        /** Every file dropped is a card, or says that it failed. */
        const settled = until(
          "every file to be saved or refused",
          Effect.promise(shown),
          ({ failed, saved }) =>
            [...good, ...refused].every(
              (name) => saved.includes(name) || failed.includes(name)
            ),
          { timeout: "30 seconds" }
        );
        const press = (name: string, which: "Remove" | "Retry") =>
          Effect.promise(() =>
            browser
              .locator("[data-card-shell]")
              .filter({ has: browser.locator(`[aria-label*="${name}"]`) })
              .getByRole("button", which)
              .click()
          );
        const agree = (when: string) =>
          Effect.promise(() =>
            expect
              .poll(
                async () => {
                  const [{ files }, server] = await Promise.all([
                    shown(),
                    kept(),
                  ]);
                  return { files, server };
                },
                {
                  message: `${when}, after ${done.join(", ")}`,
                  timeout: 30_000,
                }
              )
              .toEqual({ files: [...good].sort(), server: [...good].sort() })
          );

        for (let round = 0; round < ROUNDS; round += 1) {
          refused = [];
          const dropsAt = chance(0.7) ? pick([1, 2, 3]) : 0;
          for (let at = 1; at <= DROPS_A_ROUND; at += 1) {
            const files = Array.from({ length: pick([1, 2, 4]) }, () => {
              const kind = pick(Object.keys(KINDS) as Kind[]);
              dropped += 1;
              return { kind, name: `${mark}${dropped}.${KINDS[kind]}` };
            });
            refused.push(
              ...files.flatMap(({ kind, name }) =>
                kind === REFUSED ? [name] : []
              )
            );
            good.push(
              ...files.flatMap(({ kind, name }) =>
                kind === REFUSED ? [] : [name]
              )
            );
            done.push(files.map(({ name }) => name).join("+"));
            yield* dropFiles(browser, files);
            if (at === dropsAt) {
              done.push("offline");
              yield* connect(false);
              yield* uploaded;
              done.push("online");
              yield* connect(true);
            }
          }
          const { failed } = yield* settled;
          for (const name of failed) {
            const which = good.includes(name) ? "Retry" : "Remove";
            done.push(`${which} ${name}`);
            yield* press(name, which);
          }
          yield* uploaded;
          yield* agree(`round ${round}`);
        }
        yield* reloadApp(browser);
        yield* agree("reloaded");
      })
    ));
}
