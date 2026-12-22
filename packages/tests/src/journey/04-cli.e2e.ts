import { Effect } from "effect";
import { effectTest, runSpec } from "../effect/suite";
import { apiFetch } from "../helpers/api";
import { createApiAccount } from "../helpers/app";
import { runCli } from "../helpers/cli";
import { seedScenario } from "../helpers/seed";
import { expect, retry, test } from "../helpers/test";

let apiKey = "";
test.beforeAll(() =>
  runSpec(
    Effect.gen(function* () {
      ({ apiKey } = yield* createApiAccount("service-cli"));
    })
  )
);

effectTest(
  "CLI covers auth, cards, tags, and aliases",
  Effect.gen(function* () {
    expect(
      JSON.parse(yield* runCli(["--json", "auth", "status"], apiKey)).status
    ).toBe("ok");
    const content = `cli-${Date.now()}`;
    const created = JSON.parse(
      yield* runCli(["--json", "cards", "create", content], apiKey)
    );
    expect(yield* runCli(["content", created.cardId], apiKey)).toBe(content);
    for (const args of [
      ["--json", "cards", "list", "--limit", "5"],
      ["--json", "cards", "search", "cli"],
      ["--json", "cards", "favorites"],
      ["--json", "cards", "get", created.cardId],
      ["--json", "tags"],
      ["--json", "ls", "--limit", "1"],
      ["--json", "search", "cli"],
    ]) {
      expect(yield* runCli(args, apiKey)).toBeTruthy();
    }
  })
);

effectTest(
  "CLI favorites, unfavorites, searches, deletes, and lists tags",
  Effect.gen(function* () {
    const marker = `cli-lifecycle-${Date.now()}`;
    const created = JSON.parse(
      yield* runCli(
        ["--json", "cards", "create", marker, "--tags", "e2e,cli-lifecycle"],
        apiKey
      )
    );
    expect(created.cardId).toBeTruthy();

    yield* runCli(["--json", "cards", "favorite", created.cardId], apiKey);
    const favorites = JSON.parse(
      yield* runCli(["--json", "cards", "favorites"], apiKey)
    );
    expect(
      (favorites.items ?? []).some(
        (card: { id?: string }) => card.id === created.cardId
      )
    ).toBe(true);

    const searched = JSON.parse(
      yield* runCli(["--json", "cards", "search", marker], apiKey)
    );
    expect(
      (searched.items ?? []).some(
        (card: { id?: string; content?: string }) =>
          card.id === created.cardId || card.content?.includes(marker)
      )
    ).toBe(true);

    const tags = JSON.parse(yield* runCli(["--json", "tags"], apiKey));
    expect(
      (tags.items ?? []).some(
        (tag: { name?: string }) => tag.name === "cli-lifecycle"
      )
    ).toBe(true);

    yield* runCli(["--json", "cards", "unfavorite", created.cardId], apiKey);
    yield* runCli(["--json", "cards", "delete", created.cardId], apiKey);
  })
);

effectTest(
  "CLI pins cards, lists them in order, reorders and unpins",
  Effect.gen(function* () {
    const marker = `cli-pins-${Date.now()}`;
    const make = (suffix: string) =>
      runCli(["--json", "cards", "create", `${marker}-${suffix}`], apiKey).pipe(
        Effect.map((value) => JSON.parse(value).cardId as string)
      );
    const first = yield* make("first");
    const second = yield* make("second");

    yield* runCli(["--json", "pin", first], apiKey);
    yield* runCli(["--json", "cards", "pin", second], apiKey);
    const listed = JSON.parse(
      yield* runCli(["--json", "cards", "pins"], apiKey)
    );
    expect(listed.items.map((card: { id: string }) => card.id)).toEqual([
      second,
      first,
    ]);

    const reordered = JSON.parse(
      yield* runCli(["--json", "cards", "pins", "order", first, second], apiKey)
    );
    expect(reordered.map((card: { id: string }) => card.id)).toEqual([
      first,
      second,
    ]);

    const unpinned = JSON.parse(
      yield* runCli(["--json", "unpin", first], apiKey)
    );
    expect(unpinned.isPinned).toBe(false);
    const searched = JSON.parse(
      yield* runCli(["--json", "ls", "-q", `is:pinned ${marker}`], apiKey)
    );
    expect(searched.items.map((card: { id: string }) => card.id)).toEqual([
      second,
    ]);
  })
);

effectTest(
  "CLI marks a link done, finds it with is:done, and undoes it",
  Effect.gen(function* () {
    const url = `https://example.com/cli-done-${Date.now()}`;
    const created = JSON.parse(
      yield* runCli(["--json", "cards", "create", url], apiKey)
    );
    const done = JSON.parse(
      yield* runCli(["--json", "done", created.cardId], apiKey)
    );
    expect(done.completedAt).toEqual(expect.any(Number));

    const listsDone = () =>
      runCli(["--json", "cards", "search", "is:done"], apiKey).pipe(
        Effect.map((value) =>
          (JSON.parse(value).items ?? []).some(
            (card: { id?: string }) => card.id === created.cardId
          )
        )
      );
    expect(yield* listsDone()).toBe(true);

    const undone = JSON.parse(
      yield* runCli(["--json", "cards", "todo", created.cardId], apiKey)
    );
    expect(undone.completedAt).toBeNull();
    expect(yield* listsDone()).toBe(false);
  })
);

effectTest(
  "CLI save-pdf refuses a note",
  Effect.gen(function* () {
    const note = JSON.parse(
      yield* runCli(
        ["--json", "cards", "create", `cli save pdf ${Date.now()}`],
        apiKey
      )
    );
    const refused = yield* runCli(
      ["cards", "save-pdf", note.cardId],
      apiKey
    ).pipe(
      Effect.match({ onFailure: (error) => error.message, onSuccess: () => "" })
    );
    expect(refused).toContain("This card has no PDF to save.");
  })
);

effectTest(
  "teak links lists a card's links and the notes that link to it",
  Effect.gen(function* () {
    const stamp = Date.now();
    const target = JSON.parse(
      yield* runCli(
        ["--json", "cards", "create", `cli-link-target-${stamp}`],
        apiKey
      )
    );
    const note = JSON.parse(
      yield* runCli(
        [
          "--json",
          "cards",
          "create",
          `See [[Target|teak:${target.cardId}]] ${stamp}`,
        ],
        apiKey
      )
    );
    yield* retry(
      Effect.gen(function* () {
        expect(yield* runCli(["links", note.cardId], apiKey)).toContain(
          `${target.cardId}  text      cli-link-target-${stamp}`
        );
        expect(yield* runCli(["links", target.cardId], apiKey)).toContain(
          `Linked from\n${note.cardId}  text`
        );
      }),
      { timeout: 30_000 }
    );

    yield* runCli(
      [
        "cards",
        "update",
        target.cardId,
        "--content",
        `cli-link-renamed-${stamp}`,
      ],
      apiKey
    );
    expect(yield* runCli(["links", target.cardId], apiKey)).toContain(
      `${note.cardId}  text      See cli-link-renamed-${stamp} ${stamp}`
    );
  })
);

effectTest(
  "teak highlights adds a passage by its quote, lists, notes and removes it",
  Effect.gen(function* () {
    const { apiKey: readerKey, email } =
      yield* createApiAccount("cli-highlights");
    yield* seedScenario(email, "reader-mix");
    let cardId = "";
    yield* retry(
      Effect.gen(function* () {
        const response = yield* apiFetch(
          "/v1/cards?q=%23scenario-reader&include=metadata&limit=50",
          readerKey
        );
        const { items } = (yield* Effect.promise(() => response.json())) as {
          items: Array<{ article: unknown; id: string; url: string | null }>;
        };
        const research = items.find((item) =>
          item.url?.startsWith("https://example.com/reader/research")
        );
        expect(research?.article).toBeTruthy();
        cardId = research?.id ?? "";
      }),
      { timeout: 60_000 }
    );

    const added = JSON.parse(
      yield* runCli(
        [
          "--json",
          "highlights",
          "add",
          cardId,
          "kept 31% more moisture in July",
          "--note",
          "Worth trying",
        ],
        readerKey
      )
    );
    expect(added).toMatchObject({
      anchored: true,
      note: "Worth trying",
      quote: "kept 31% more moisture in July",
    });

    expect(yield* runCli(["highlights", "list", cardId], readerKey)).toBe(
      `${added.id}  kept 31% more moisture in July\n    Worth trying`
    );
    yield* runCli(["highlights", "note", added.id, "--clear"], readerKey);
    expect(
      JSON.parse(
        yield* runCli(["--json", "highlights", "list", cardId], readerKey)
      ).items[0].note
    ).toBeNull();
    expect(
      yield* runCli(["highlights", "rm", added.id, "--yes"], readerKey)
    ).toBe(`Removed highlight ${added.id}`);
  })
);
