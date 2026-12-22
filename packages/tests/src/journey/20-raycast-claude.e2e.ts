import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { ProtocolError } from "@modelcontextprotocol/client";
import { Effect } from "effect";
import {
  type CreateCardResponse,
  createTeakClient,
  TeakApiError,
} from "teak-sdk";
import { effectTest, runSpec } from "../effect/suite";
import { createApiAccount } from "../helpers/app";
import { env } from "../helpers/env";
import { connectMcp } from "../helpers/mcp";
import { expect, test } from "../helpers/test";

const CARD_VIEW = new URL(
  "../../../../apps/core-worker/assets/mcp-app/index.html",
  import.meta.url
);

// The calls Raycast (apps/raycast/src/lib/api.ts) and Claude's connector make
// with an API key, beyond what 03-api, 05-mcp and 14-organize cover.

let apiKey = "";
test.beforeAll(() =>
  runSpec(
    Effect.gen(function* () {
      apiKey = (yield* createApiAccount("raycast-claude")).apiKey;
    })
  )
);

const raycast = () =>
  createTeakClient({
    baseUrl: env.apiUrl,
    tokenProvider: { getAccessToken: () => Promise.resolve(apiKey) },
    userAgent: "teak-raycast",
  });

/** What `call` rejects with, or undefined when it resolves. */
const thrownBy = (call: () => Promise<unknown>) =>
  Effect.tryPromise({ try: call, catch: (thrown) => thrown }).pipe(
    Effect.match({ onFailure: (thrown) => thrown, onSuccess: () => undefined })
  );

const refusal = Effect.fnUntraced(function* (call: Promise<unknown>) {
  const error = yield* thrownBy(() => call);
  expect(error instanceof TeakApiError).toBe(true);
  return error as TeakApiError;
});

effectTest(
  "Raycast shuffles, re-saves, marks done, hides and reorganizes cards",
  Effect.gen(function* () {
    const api = raycast();
    const run = Date.now().toString(36);
    const url = `https://example.com/raycast-${run}`;
    const link = yield* Effect.promise(() =>
      api.cards.create({ content: url })
    );
    const notes: CreateCardResponse[] = [];
    for (const word of ["alpha", "beta", "gamma", "delta"]) {
      notes.push(
        yield* Effect.promise(() =>
          api.cards.create({
            content: `Raycast ${word} ${run}`,
            tags: [`rc-${run}-a`],
          })
        )
      );
    }
    const ids = [link.cardId, ...notes.map((note) => note.cardId)];

    const shuffled = (shuffleSeed: number) =>
      Effect.promise(() =>
        api.cards.list({ limit: 50, sort: "shuffle", shuffleSeed })
      ).pipe(
        Effect.map((value) =>
          value.items.map((card) => card.id).filter((id) => ids.includes(id))
        )
      );
    const first = yield* shuffled(42);
    expect([...first].sort()).toEqual([...ids].sort());
    expect(yield* shuffled(42)).toEqual(first);

    yield* Effect.promise(() => api.cards.setArchived(link.cardId, true));
    const again = yield* Effect.promise(() =>
      api.cards.create({ content: url })
    );
    expect(again).toMatchObject({
      cardId: link.cardId,
      resaved: true,
      status: "created",
      wasArchived: true,
    });
    const top = yield* Effect.promise(() => api.cards.list({ limit: 1 }));
    expect(top.items.map((card) => card.id)).toEqual([link.cardId]);
    expect(top.items[0]?.isArchived).toBe(false);

    // Done: Raycast's toggle on a link.
    const done = yield* Effect.promise(() =>
      api.cards.setDone(link.cardId, true)
    );
    expect(done.completedAt).toEqual(expect.any(Number));
    expect(
      (yield* Effect.promise(() =>
        api.cards.list({ query: "is:done" })
      )).items.map((card) => card.id)
    ).toEqual([link.cardId]);
    expect(
      (yield* Effect.promise(() => api.cards.setDone(link.cardId, false)))
        .completedAt
    ).toBeNull();

    // A `secret` tag hides a card from lists until a search names the tag,
    // which is how Raycast finds out the account has hidden cards.
    const secret = notes[0]?.cardId as string;
    yield* Effect.promise(() => api.cards.update(secret, { tags: ["secret"] }));
    expect((yield* Effect.promise(() => api.cards.get(secret))).isHidden).toBe(
      true
    );
    expect(
      (yield* Effect.promise(() => api.cards.list({ limit: 50 }))).items.map(
        (card) => card.id
      )
    ).not.toContain(secret);
    expect(
      (yield* Effect.promise(() =>
        api.cards.list({ limit: 1, tag: "secret" })
      )).items.map((card) => card.id)
    ).toEqual([secret]);

    // A smart folder fills itself: Raycast can't add a card to one.
    const smart = yield* Effect.promise(() =>
      api.folders.create({
        kind: "smart",
        name: `Raycast smart ${run}`,
        query: `#rc-${run}-a`,
      })
    );
    const refused = yield* refusal(
      api.folders.addCards(smart.id, [link.cardId])
    );
    expect(refused.code).toBe("SMART_FOLDER");
    expect(refused.status).toBe(409);

    // Rename, merge and delete a tag across the library, as Raycast's Tags
    // command does, each finished in the background.
    const tagsOf = (id: string) =>
      Effect.promise(() => api.cards.get(id)).pipe(
        Effect.map((value) => value.tags)
      );
    const finish = Effect.fnUntraced(function* (
      started: Parameters<typeof api.tags.waitFor>[0]
    ) {
      const operation = yield* Effect.promise(() => api.tags.waitFor(started));
      expect(operation.status).toBe("completed");
      return operation;
    });
    const tagged = notes.slice(1).map((note) => note.cardId);
    yield* Effect.promise(() =>
      api.tags.rename(`rc-${run}-a`, `rc-${run}-b`)
    ).pipe(Effect.flatMap((value) => finish(value)));
    yield* Effect.promise(() =>
      api.cards.update(link.cardId, { tags: [`rc-${run}-c`] })
    );
    const merged = yield* Effect.promise(() =>
      api.tags.merge(`rc-${run}-b`, `rc-${run}-c`)
    ).pipe(Effect.flatMap((value) => finish(value)));
    expect(merged.total).toBe(tagged.length);
    for (const id of [...tagged, link.cardId]) {
      expect(yield* tagsOf(id)).toEqual([`rc-${run}-c`]);
    }
    yield* Effect.promise(() => api.tags.delete(`rc-${run}-c`)).pipe(
      Effect.flatMap((value) => finish(value))
    );
    for (const id of [...tagged, link.cardId]) {
      expect(yield* tagsOf(id)).toEqual([]);
    }
  })
);

effectTest(
  "Claude's connector reads the card view with Claude's sandbox settings",
  Effect.gen(function* () {
    // Claude names the view's sandbox after the MCP server's resource URL.
    const unauth = yield* Effect.promise(() =>
      fetch(env.mcpUrl, { method: "POST" })
    );
    const metadataUrl = /resource_metadata="([^"]+)"/u.exec(
      unauth.headers.get("www-authenticate") ?? ""
    )?.[1];
    expect(metadataUrl).toBeDefined();
    // The URL the local MCP endpoint itself just named.
    // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
    const { resource } = (yield* Effect.promise(() =>
      fetch(metadataUrl as string)
    ).pipe(Effect.flatMap((value) => Effect.promise(() => value.json())))) as {
      resource: string;
    };
    const sandbox = `${createHash("sha256").update(resource).digest("hex").slice(0, 32)}.claudemcpcontent.com`;

    const client = yield* connectMcp(apiKey);
    yield* Effect.gen(function* () {
      const read = yield* Effect.promise(() =>
        client.readResource({ uri: "ui://teak/cards.html" })
      );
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

      const missing = yield* thrownBy(() =>
        client.readResource({ uri: "ui://teak/nope.html" })
      );
      // The MCP SDK answers an unknown resource as invalid params.
      expect(missing instanceof ProtocolError).toBe(true);
      expect((missing as ProtocolError).code).toBe(-32_602);
      expect((missing as ProtocolError).message).toContain(
        "ui://teak/nope.html"
      );
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Effect.promise(() => client.close());
        })
      )
    );
  })
);
