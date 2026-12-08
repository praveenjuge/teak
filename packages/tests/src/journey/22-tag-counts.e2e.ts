import { apiFetch } from "../helpers/api";
import { createApiAccount } from "../helpers/app";
import { expect, test } from "../helpers/test";

// Tag counts come from the cards as they are now: an edit, Archive or a
// rename moves them in the same request, with no summary to wait for.

const tags = async (apiKey: string) => {
  const body = await (await apiFetch("/v1/tags", apiKey)).json();
  return Object.fromEntries(
    (body.items as { count: number; name: string }[])
      .filter((item) => item.name.startsWith("tc-"))
      .map((item) => [item.name, item.count])
  );
};

const send = (apiKey: string, path: string, method: string, body: unknown) =>
  apiFetch(path, apiKey, { method, body: JSON.stringify(body) });

test("tag counts follow every card change and a rename", {
  timeout: 120_000,
}, async () => {
  const { apiKey } = await createApiAccount("tag-counts");
  const ids: string[] = [];
  for (const [content, cardTags] of [
    ["tc first", ["TC-Travel", "tc-food"]],
    ["tc second", ["tc-travel"]],
    ["tc third", ["tc-food"]],
  ] as const) {
    const created = await send(apiKey, "/v1/cards", "POST", {
      content,
      tags: cardTags,
    });
    ids.push((await created.json()).cardId);
  }
  expect(await tags(apiKey)).toEqual({ "tc-travel": 2, "tc-food": 2 });

  const [first = "", second = "", third = ""] = ids;
  await send(apiKey, `/v1/cards/${first}`, "PATCH", { tags: ["tc-food"] });
  expect(await tags(apiKey)).toEqual({ "tc-food": 2, "tc-travel": 1 });

  await send(apiKey, `/v1/cards/${third}`, "PATCH", { isArchived: true });
  expect(await tags(apiKey)).toEqual({ "tc-food": 1, "tc-travel": 1 });
  expect(
    (await (await apiFetch("/v1/cards?tag=tc-food", apiKey)).json()).items.map(
      (card: { id: string }) => card.id
    )
  ).toEqual([first]);

  await apiFetch(`/v1/cards/${second}`, apiKey, { method: "DELETE" });
  expect(await tags(apiKey)).toEqual({ "tc-food": 1 });
  await apiFetch(`/v1/cards/${second}/restore`, apiKey, { method: "POST" });
  expect(await tags(apiKey)).toEqual({ "tc-food": 1, "tc-travel": 1 });

  const started = await send(apiKey, "/v1/tags/rename", "POST", {
    from: "tc-food",
    to: "tc-meals",
  });
  expect(started.status).toBe(202);
  const { operationId } = await started.json();
  await expect
    .poll(
      async () =>
        (
          await (
            await apiFetch(`/v1/tags/operations/${operationId}`, apiKey)
          ).json()
        ).status,
      { timeout: 30_000 }
    )
    .toBe("completed");
  expect(await tags(apiKey)).toEqual({ "tc-meals": 1, "tc-travel": 1 });
  const renamed = await (await apiFetch(`/v1/cards/${third}`, apiKey)).json();
  expect(renamed.tags).toEqual(["tc-meals"]);
});
