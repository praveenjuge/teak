import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import { apiFetch } from "../helpers/api";
import { createApiAccount } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { expect, test } from "../helpers/test";

// The free plan's 200 cards, counted from the cards themselves: past the
// cap nothing new saves or comes back from Trash, and trashing cards frees
// room at once.

const me = async (apiKey: string) =>
  (await (await apiFetch("/v1/me", apiKey)).json()).data as {
    canCreateCard: boolean;
    cardCount: number;
    setupStartedAt: number | null;
  };

const save = (apiKey: string, content: string) =>
  apiFetch("/v1/cards", apiKey, {
    method: "POST",
    body: JSON.stringify({ content }),
  });

test("the free plan stops at its card limit and counts Trash out", {
  timeout: 180_000,
}, async () => {
  const { apiKey, email } = await createApiAccount("free-plan");
  await expect
    .poll(async () => (await me(apiKey)).setupStartedAt, { timeout: 60_000 })
    .toBeNull();
  const onboarding = (await me(apiKey)).cardCount;
  // 200 cards saved over ten years, 4 of them in Trash, past the cap.
  await seedScenario(email, "ordering");
  const full = await me(apiKey);
  expect(full.cardCount).toBe(onboarding + 196);
  expect(full.cardCount).toBeGreaterThan(FREE_TIER_LIMIT);
  expect(full.canCreateCard).toBe(false);

  const refused = await save(apiKey, "one past the cap");
  expect(refused.status).toBe(400);
  expect((await refused.json()).code).toBe("CARD_LIMIT_REACHED");

  const library = await (
    await apiFetch("/v1/cards?tag=scenario-ordering&limit=50", apiKey)
  ).json();
  const over = full.cardCount - FREE_TIER_LIMIT + 1;
  const trashed = (library.items as { id: string }[])
    .slice(0, over)
    .map((card) => card.id);
  const bulk = await apiFetch("/v1/cards/bulk", apiKey, {
    method: "POST",
    body: JSON.stringify({
      operation: "delete",
      items: trashed.map((cardId) => ({ cardId })),
    }),
  });
  expect(bulk.status).toBe(200);
  expect((await bulk.json()).summary).toMatchObject({ failed: 0 });
  expect(await me(apiKey)).toMatchObject({
    cardCount: FREE_TIER_LIMIT - 1,
    canCreateCard: true,
  });

  expect((await save(apiKey, "the last card that fits")).ok).toBe(true);
  expect(await me(apiKey)).toMatchObject({
    cardCount: FREE_TIER_LIMIT,
    canCreateCard: false,
  });
  const restore = await apiFetch(`/v1/cards/${trashed[0]}/restore`, apiKey, {
    method: "POST",
  });
  expect(restore.status).toBe(400);
  expect((await restore.json()).code).toBe("CARD_LIMIT_REACHED");
  expect((await save(apiKey, "one more")).status).toBe(400);
});
