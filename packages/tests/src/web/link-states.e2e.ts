import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { describe } from "../helpers/test";
import type { EditorLibrary } from "./editor-library";
import { expect, test } from "./fixtures";

// Link cards in states the local stack can't reach on its own, since it has no
// link-fetch or media Containers: the `page-archive-mix` and
// `link-transcripts` seed packs (apps/core-worker/src/backend/devSeed).

const seededCard = Effect.fnUntraced(function* (
  library: EditorLibrary,
  urlPrefix: string
) {
  const cards = (yield* Effect.promise(() =>
    library.client.cards.list({ limit: 100 })
  )).items;
  const card = cards.find((item) => item.url?.startsWith(urlPrefix));
  expect(card, `a seeded card at ${urlPrefix}`).toBeDefined();
  return card?.id ?? "";
});

describe("A link's Details", () => {
  test("shows every state of its archived copy", ({
    browser,
    library,
    screen,
    webAccount,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* seedScenario(webAccount, "page-archive-mix");
        const open = Effect.fnUntraced(function* (slug: string) {
          const id = yield* seededCard(
            library,
            `https://example.com/archives/${slug}#`
          );
          yield* gotoApp(browser, `/?card=${id}`);
          const dialog = screen.getByRole("dialog");
          yield* Effect.promise(() =>
            expect(
              dialog.getByText("Archived copy", { exact: true })
            ).toBeVisible({ timeout: 15_000 })
          );
          return dialog;
        });

        yield* open("full").pipe(
          Effect.flatMap((value) =>
            Effect.promise(() =>
              expect(value.getByText("40 KB", { exact: true })).toBeVisible()
            )
          )
        );
        yield* open("text-only").pipe(
          Effect.flatMap((value) =>
            Effect.promise(() =>
              expect(
                value.getByText("Text only", { exact: true })
              ).toBeVisible()
            )
          )
        );
        yield* open("saving").pipe(
          Effect.flatMap((value) =>
            Effect.promise(() =>
              expect(
                value.getByText("Saving a copy…", { exact: true })
              ).toBeVisible()
            )
          )
        );

        const failures = [
          ["blocked", "Teak can't open this page"],
          ["gone", "The page no longer exists"],
          [
            "refused",
            "The site turns away automated visitors. Save the page with the Teak browser extension to keep a copy.",
          ],
        ] as const;
        for (const [slug, reason] of failures) {
          const dialog = yield* open(slug);
          yield* Effect.promise(() =>
            expect(
              dialog.getByText("Couldn't save a copy", { exact: true })
            ).toBeVisible()
          );
          yield* Effect.promise(() =>
            expect(dialog.getByRole("button", reason)).toBeVisible()
          );
        }
      })
    ));
});

describe("Link transcripts", () => {
  test("a spoken phrase finds its episode or video, and a YouTube card shows its facts", ({
    browser,
    library,
    screen,
    webAccount,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* seedScenario(webAccount, "link-transcripts");
        const episode = screen.getByRole(
          "button",
          "Link: Episode 42: Tide pools"
        );
        const lecture = screen.getByRole(
          "button",
          "Link: A two-hour Vimeo lecture"
        );
        const spotify = screen.getByRole(
          "button",
          "Link: A Spotify episode (no public audio)"
        );

        yield* gotoApp(browser, "/");
        const search = screen.getByRole("combobox");
        const searchFor = Effect.fnUntraced(function* (phrase: string) {
          yield* Effect.promise(() =>
            screen.getByRole("button", "Clear all").click()
          );
          yield* Effect.promise(() => search.fill(phrase));
          yield* Effect.promise(() => search.press("Enter"));
        });

        yield* Effect.promise(() => search.fill("hermit crab"));
        yield* Effect.promise(() => search.press("Enter"));
        yield* Effect.promise(() =>
          expect(episode).toBeVisible({ timeout: 30_000 })
        );
        yield* Effect.promise(() => expect(lecture).toBeHidden());
        yield* Effect.promise(() => expect(spotify).toBeHidden());

        yield* searchFor("velvet harbor theorem");
        yield* Effect.promise(() =>
          expect(lecture).toBeVisible({ timeout: 30_000 })
        );
        yield* Effect.promise(() => expect(episode).toBeHidden());

        const youtube = yield* seededCard(
          library,
          "https://www.youtube.com/watch?v=teakseed01"
        );
        yield* gotoApp(browser, `/?card=${youtube}`);
        const dialog = screen.getByRole("dialog");
        for (const [label, value] of [
          ["Channel", "Example Channel"],
          ["Length", "1h 2m 3s"],
          ["Uploaded", "Sep 14, 2026"],
        ] as const) {
          yield* Effect.promise(() =>
            expect(dialog.getByText(label, { exact: true })).toBeVisible({
              timeout: 15_000,
            })
          );
          yield* Effect.promise(() =>
            expect(dialog.getByText(value, { exact: true })).toBeVisible()
          );
        }
      })
    ));
});
