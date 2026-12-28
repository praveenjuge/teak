import { Effect } from "effect";
import { runPage } from "../effect/page";
import { eventually } from "../effect/waits";
import { published } from "../helpers/env";
import {
  type Browser,
  expect,
  type Screen,
  type Surface,
  test,
} from "../helpers/test";

// What everyone does with Teak, on the live app after a deploy: sign in, save
// a note, find it, tick a task, delete it. Every card it makes starts with
// `Smoke check`, and a run first deletes those an earlier one left behind.

const MARKER = "Smoke check";
const APP = process.env.TEAK_SMOKE_URL || published.appUrl;

const secret = (name: string) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set`);
  }
  return value;
};

const open = Effect.fnUntraced(function* (browser: Browser, path: string) {
  yield* Effect.promise(() => browser.goto(`${APP}${path}`));
  yield* Effect.promise(() =>
    expect
      .poll(
        () =>
          browser.evaluate(() =>
            document.documentElement.hasAttribute("data-shortcuts-ready")
          ),
        { timeout: 45_000 }
      )
      .toBe(true)
  );
});

const signIn = Effect.fnUntraced(function* ({ browser, screen }: Surface) {
  yield* Effect.promise(() => browser.goto(`${APP}/sign-in`));
  const email = screen.getByLabel("Email");
  yield* Effect.promise(() => email.fill(secret("TEAK_SMOKE_EMAIL")));
  yield* Effect.promise(() => email.press("Enter"));
  const password = screen.getByLabel("Password");
  yield* Effect.promise(() => password.fill(secret("TEAK_SMOKE_PASSWORD")));
  yield* Effect.promise(() => password.press("Enter"));
  yield* Effect.promise(() =>
    expect(screen.getByRole("textbox", "Markdown content")).toBeVisible({
      timeout: 60_000,
    })
  );
});

const cards = (screen: Screen, text: string) =>
  screen.getByRole("main").getByRole("button", text, { exact: false });

/** Moves the newest card with this text to Trash, and deletes it forever. */
const deleteForever = Effect.fnUntraced(function* (
  { browser, screen }: Surface,
  text: string
) {
  const query = `?q=${encodeURIComponent(text)}`;
  yield* open(browser, `/${query}`);
  const card = cards(screen, `Text: ${text}`).first();
  yield* Effect.promise(() => card.secondaryTap());
  yield* Effect.promise(() =>
    screen.getByRole("menuitem", "Move to Trash").click()
  );
  yield* Effect.promise(() =>
    expect(screen.getByText(/Moved .*to Trash/).first()).toBeVisible()
  );
  yield* open(browser, `/trash${query}`);
  const inTrash = cards(screen, `Text: ${text}`);
  yield* Effect.promise(() => expect(card).toBeVisible());
  const before = yield* Effect.promise(() => inTrash.count());
  yield* Effect.promise(() => card.click());
  const dialog = screen.getByRole("dialog");
  yield* Effect.promise(() =>
    dialog.getByRole("button", "Delete forever").click()
  );
  yield* Effect.promise(() =>
    screen
      .getByRole("alertdialog")
      .getByRole("button", "Delete forever")
      .click()
  );
  yield* Effect.promise(() => expect(inTrash).toHaveCount(before - 1));
  yield* Effect.promise(() => expect(dialog).toBeHidden());
  // Closing the card goes Back, which would cut off the next page load.
  yield* Effect.promise(() => expect(browser).not.toHaveURL(/[?&]card=/));
});

const MOST_LEFTOVERS = 5;

const sweep = Effect.fnUntraced(function* (surface: Surface) {
  for (let left = 0; left < MOST_LEFTOVERS; left += 1) {
    yield* open(surface.browser, `/?q=${encodeURIComponent(MARKER)}`);
    const main = surface.screen.getByRole("main");
    const found = cards(surface.screen, `Text: ${MARKER}`);
    const none = main.getByText(/nothing found/i);
    yield* Effect.promise(() =>
      expect
        .poll(async () => (await found.count()) + (await none.count()))
        .toBeGreaterThan(0)
    );
    if ((yield* Effect.promise(() => found.count())) === 0) {
      return;
    }
    yield* deleteForever(surface, MARKER);
  }
});

test("a note is saved, found, ticked and deleted", ({ browser, screen }) =>
  runPage(
    Effect.gen(function* () {
      const surface = { browser, screen };
      const title = `${MARKER} ${Date.now().toString(36)}`;
      yield* signIn(surface);
      yield* sweep(surface);

      yield* open(browser, "/");
      const composer = screen.getByRole("textbox", "Markdown content");
      yield* Effect.promise(() => composer.click());
      yield* Effect.promise(() => browser.keyboard.type(title));
      yield* Effect.promise(() => browser.keyboard.press("Enter"));
      yield* Effect.promise(() => browser.keyboard.type("/task"));
      yield* Effect.promise(() =>
        screen.getByRole("option", "Task List").click()
      );
      yield* Effect.promise(() => browser.keyboard.type("Oat milk"));
      yield* Effect.promise(() =>
        browser.keyboard.press("ControlOrMeta+Enter")
      );
      const card = cards(screen, `Text: ${title}`);
      const task = screen.getByRole("main").getByRole("checkbox", "Oat milk");
      yield* Effect.promise(() => expect(card).toBeVisible());

      const ticked = browser.waitForResponse(
        ({ request, status }) =>
          request.method !== "GET" &&
          request.url.includes("/v1/cards/") &&
          (request.postData ?? "").includes("Oat milk") &&
          status < 300
      );
      yield* Effect.promise(() => task.click());
      yield* Effect.promise(() => ticked);

      // Search finds a new card once it's indexed.
      yield* eventually(
        "search finds the note, ticked",
        Effect.gen(function* () {
          yield* open(browser, `/?q=${encodeURIComponent(title)}`);
          yield* Effect.tryPromise(() =>
            expect(card).toBeVisible({ timeout: 5000 })
          );
          yield* Effect.tryPromise(() =>
            expect(task).toHaveAttribute("aria-checked", "true", {
              timeout: 5000,
            })
          );
        }),
        { timeout: "60 seconds" }
      );

      yield* deleteForever(surface, title);
      yield* open(browser, `/?q=${encodeURIComponent(title)}`);
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("main").getByText(/nothing found/i)
        ).toBeVisible()
      );
    })
  ));
