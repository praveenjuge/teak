import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { ProtocolError } from "@modelcontextprotocol/client";
import {
  type CreateCardResponse,
  createTeakClient,
  TeakApiError,
} from "teak-sdk";
import { createApiAccount } from "../helpers/app";
import { env } from "../helpers/env";
import { connectMcp } from "../helpers/mcp";
import { expect, test } from "../helpers/test";

// The card view the local Worker's build wrote into its assets.
const CARD_VIEW = new URL(
  "../../../../apps/core-worker/assets/mcp-app/index.html",
  import.meta.url
);

// The calls Raycast (apps/raycast/src/lib/api.ts) and Claude's connector make
// with an API key, beyond what 03-api, 05-mcp and 14-organize cover.

let apiKey = "";
test.beforeAll(async () => {
  apiKey = (await createApiAccount("raycast-claude")).apiKey;
});

const raycast = () =>
  createTeakClient({
    baseUrl: env.apiUrl,
    tokenProvider: { getAccessToken: async () => apiKey },
    userAgent: "teak-raycast",
  });

const refusal = async (call: Promise<unknown>) => {
  const error = await call.then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  expect(error instanceof TeakApiError).toBe(true);
  return error as TeakApiError;
};

test("Raycast shuffles, re-saves, marks done, hides and reorganizes cards", async () => {
  const api = raycast();
  const run = Date.now().toString(36);
  const url = `https://example.com/raycast-${run}`;
  const link = await api.cards.create({ content: url });
  const notes: CreateCardResponse[] = [];
  for (const word of ["alpha", "beta", "gamma", "delta"]) {
    notes.push(
      await api.cards.create({
        content: `Raycast ${word} ${run}`,
        tags: [`rc-${run}-a`],
      })
    );
  }
  const ids = [link.cardId, ...notes.map((note) => note.cardId)];

  // Shuffle: one seed always gives one order. New accounts start with
  // onboarding cards too, so only this test's cards are compared.
  const shuffled = async (shuffleSeed: number) =>
    (await api.cards.list({ limit: 50, sort: "shuffle", shuffleSeed })).items
      .map((card) => card.id)
      .filter((id) => ids.includes(id));
  const first = await shuffled(42);
  expect([...first].sort()).toEqual([...ids].sort());
  expect(await shuffled(42)).toEqual(first);

  // Re-saving an archived link brings it back to the top of the library.
  await api.cards.setArchived(link.cardId, true);
  const again = await api.cards.create({ content: url });
  expect(again).toMatchObject({
    cardId: link.cardId,
    resaved: true,
    status: "created",
    wasArchived: true,
  });
  const top = await api.cards.list({ limit: 1 });
  expect(top.items.map((card) => card.id)).toEqual([link.cardId]);
  expect(top.items[0]?.isArchived).toBe(false);

  // Done: Raycast's toggle on a link.
  const done = await api.cards.setDone(link.cardId, true);
  expect(done.completedAt).toEqual(expect.any(Number));
  expect(
    (await api.cards.list({ query: "is:done" })).items.map((card) => card.id)
  ).toEqual([link.cardId]);
  expect((await api.cards.setDone(link.cardId, false)).completedAt).toBeNull();

  // A `secret` tag hides a card from lists until a search names the tag,
  // which is how Raycast finds out the account has hidden cards.
  const secret = notes[0]?.cardId as string;
  await api.cards.update(secret, { tags: ["secret"] });
  expect((await api.cards.get(secret)).isHidden).toBe(true);
  expect(
    (await api.cards.list({ limit: 50 })).items.map((card) => card.id)
  ).not.toContain(secret);
  expect(
    (await api.cards.list({ limit: 1, tag: "secret" })).items.map(
      (card) => card.id
    )
  ).toEqual([secret]);

  // A smart folder fills itself: Raycast can't add a card to one.
  const smart = await api.folders.create({
    kind: "smart",
    name: `Raycast smart ${run}`,
    query: `#rc-${run}-a`,
  });
  const refused = await refusal(api.folders.addCards(smart.id, [link.cardId]));
  expect(refused.code).toBe("SMART_FOLDER");
  expect(refused.status).toBe(409);

  // Rename, merge and delete a tag across the library, as Raycast's Tags
  // command does, each finished in the background.
  const tagsOf = async (id: string) => (await api.cards.get(id)).tags;
  const finish = async (started: Parameters<typeof api.tags.waitFor>[0]) => {
    const operation = await api.tags.waitFor(started);
    expect(operation.status).toBe("completed");
    return operation;
  };
  const tagged = notes.slice(1).map((note) => note.cardId);
  await finish(await api.tags.rename(`rc-${run}-a`, `rc-${run}-b`));
  await api.cards.update(link.cardId, { tags: [`rc-${run}-c`] });
  const merged = await finish(
    await api.tags.merge(`rc-${run}-b`, `rc-${run}-c`)
  );
  expect(merged.total).toBe(tagged.length);
  for (const id of [...tagged, link.cardId]) {
    expect(await tagsOf(id)).toEqual([`rc-${run}-c`]);
  }
  await finish(await api.tags.delete(`rc-${run}-c`));
  for (const id of [...tagged, link.cardId]) {
    expect(await tagsOf(id)).toEqual([]);
  }
});

test("Claude's connector reads the card view with Claude's sandbox settings", async () => {
  // Claude names the view's sandbox after the MCP server's resource URL.
  const unauth = await fetch(env.mcpUrl, { method: "POST" });
  const metadataUrl = /resource_metadata="([^"]+)"/u.exec(
    unauth.headers.get("www-authenticate") ?? ""
  )?.[1];
  expect(metadataUrl).toBeDefined();
  // The URL the local MCP endpoint itself just named.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const { resource } = (await (await fetch(metadataUrl as string)).json()) as {
    resource: string;
  };
  const sandbox = `${createHash("sha256").update(resource).digest("hex").slice(0, 32)}.claudemcpcontent.com`;

  const client = await connectMcp(apiKey);
  try {
    const read = await client.readResource({ uri: "ui://teak/cards.html" });
    const [content] = read.contents as unknown as Array<{
      _meta: unknown;
      text: string;
    }>;
    expect(content?.text).toBe(readFileSync(CARD_VIEW, "utf8"));
    expect(content?._meta).toEqual({
      ui: {
        csp: { connectDomains: [], resourceDomains: [expect.any(String)] },
        domain: sandbox,
        prefersBorder: true,
      },
    });

    const missing = await client
      .readResource({ uri: "ui://teak/nope.html" })
      .then(
        () => undefined,
        (thrown: unknown) => thrown
      );
    // The MCP SDK answers an unknown resource as invalid params.
    expect(missing instanceof ProtocolError).toBe(true);
    expect((missing as ProtocolError).code).toBe(-32_602);
    expect((missing as ProtocolError).message).toContain("ui://teak/nope.html");
  } finally {
    await client.close();
  }
});
