import { api } from "@teak/shared/appApi";
import type { Id } from "@teak/shared/model";
import { gotoApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { describe } from "../helpers/test";
import type { EditorLibrary } from "./editor-library";
import { expect, test } from "./fixtures";

// Link cards in states the local stack can't reach on its own, since it has no
// link-fetch or media Containers: the `page-archive-mix` and
// `link-transcripts` seed packs (apps/core-worker/src/backend/devSeed).

interface SeededCard {
  _id: Id<"cards">;
  url?: string;
}

const seededCard = async (library: EditorLibrary, urlPrefix: string) => {
  const cards = (await library.client.query(api.cards.getCards, {
    limit: 100,
  })) as SeededCard[];
  const card = cards.find((item) => item.url?.startsWith(urlPrefix));
  expect(card, `a seeded card at ${urlPrefix}`).toBeDefined();
  return card?._id as Id<"cards">;
};

describe("A link's Details", () => {
  test("shows every state of its archived copy", async ({
    browser,
    library,
    screen,
    webAccount,
  }) => {
    await seedScenario(webAccount, "page-archive-mix");
    const open = async (slug: string) => {
      const id = await seededCard(
        library,
        `https://example.com/archives/${slug}#`
      );
      await gotoApp(browser, `/?card=${id}`);
      const dialog = screen.getByRole("dialog");
      await expect(
        dialog.getByText("Archived copy", { exact: true })
      ).toBeVisible({ timeout: 15_000 });
      return dialog;
    };

    await expect(
      (await open("full")).getByText("40 KB", { exact: true })
    ).toBeVisible();
    await expect(
      (await open("text-only")).getByText("Text only", { exact: true })
    ).toBeVisible();
    await expect(
      (await open("saving")).getByText("Saving a copy…", { exact: true })
    ).toBeVisible();

    const failures = [
      ["blocked", "Teak can't open this page"],
      ["gone", "The page no longer exists"],
      [
        "refused",
        "The site turns away automated visitors. Save the page with the Teak browser extension to keep a copy.",
      ],
    ] as const;
    for (const [slug, reason] of failures) {
      const dialog = await open(slug);
      await expect(
        dialog.getByText("Couldn't save a copy", { exact: true })
      ).toBeVisible();
      await expect(dialog.getByRole("button", reason)).toBeVisible();
    }
  });
});

describe("Link transcripts", () => {
  test("a spoken phrase finds its episode or video, and a YouTube card shows its facts", async ({
    browser,
    library,
    screen,
    webAccount,
  }) => {
    await seedScenario(webAccount, "link-transcripts");
    const episode = screen.getByRole("button", "Link: Episode 42: Tide pools");
    const lecture = screen.getByRole(
      "button",
      "Link: A two-hour Vimeo lecture"
    );
    const spotify = screen.getByRole(
      "button",
      "Link: A Spotify episode (no public audio)"
    );

    await gotoApp(browser, "/");
    const search = screen.getByRole("combobox");
    const matches = screen.getByRole("status");
    const searchFor = async (phrase: string) => {
      await screen.getByRole("button", "Clear all").click();
      await search.fill(phrase);
      await search.press("Enter");
    };

    await search.fill("hermit crab");
    await search.press("Enter");
    await expect(matches).toHaveText("1 card matches", { timeout: 30_000 });
    await expect(episode).toBeVisible();
    await expect(lecture).toBeHidden();
    await expect(spotify).toBeHidden();

    await searchFor("velvet harbor theorem");
    await expect(matches).toHaveText("1 card matches", { timeout: 30_000 });
    await expect(lecture).toBeVisible();
    await expect(episode).toBeHidden();

    const youtube = await seededCard(
      library,
      "https://www.youtube.com/watch?v=teakseed01"
    );
    await gotoApp(browser, `/?card=${youtube}`);
    const dialog = screen.getByRole("dialog");
    for (const [label, value] of [
      ["Channel", "Example Channel"],
      ["Length", "1h 2m 3s"],
      ["Uploaded", "Sep 14, 2026"],
    ] as const) {
      await expect(dialog.getByText(label, { exact: true })).toBeVisible({
        timeout: 15_000,
      });
      await expect(dialog.getByText(value, { exact: true })).toBeVisible();
    }
  });
});
