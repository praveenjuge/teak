import { signUp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { expect, test } from "../helpers/test";

// The account `e2e explore --session explorer` starts in: signed in, with
// the dev sample pack's cards, so there is a library to explore.
test.setup(
  "a signed-in explorer with a sample library",
  {
    sessions: ["explorer"],
  },
  async ({ browser, screen, session }) => {
    const email = await signUp({ browser, screen }, "explorer");
    await seedScenario(email, "sample");
    await browser.reload();
    await expect(screen.getByRole("main")).toBeVisible({ timeout: 30_000 });
    await session.save("explorer");
  }
);
