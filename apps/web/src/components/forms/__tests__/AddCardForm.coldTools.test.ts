import { afterAll, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Deferred, Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

const { act } = await import("@/__tests__/helpers/page");
const { keepPlainEditor, mountComposer, pressSave } = await import(
  "./composerHarness"
);
keepPlainEditor();
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
transport.seed("getMe", {
  data: { id: "user_a", email: "a@example.com", canCreateCard: true },
});
const saves: unknown[] = [];
transport.onCall((call) => {
  saves.push((call.args.body as { content: string }).content);
  return Effect.succeed({ cardId: "card_new", status: "created" });
});

// The tools' chunk is slow to arrive, as on a first visit's connection.
const realLater = await import("@/lib/markdownLater");
const tools = await Effect.runPromise(realLater.markdownTools);
const arrived = Deferred.makeUnsafe<void>();
mock.module("@/lib/markdownLater", () => ({
  ...realLater,
  loadedMarkdownTools: () => null,
  markdownTools: Deferred.await(arrived).pipe(Effect.as(tools)),
}));
const { storeComposerDraft } = await import("@/lib/composerDraft");

let root: Page | undefined;
afterAll(() => Effect.runPromise(act(() => root?.close())));

it.live("saving twice before the Markdown tools arrive saves one note", () =>
  Effect.gen(function* () {
    storeComposerDraft("user_a", "only once");
    root = yield* mountComposer(transport);
    yield* pressSave(transport, 2);
    expect(saves).toEqual([]);

    yield* act(() =>
      Effect.gen(function* () {
        Effect.runSync(Deferred.succeed(arrived, undefined));
        yield* transport.settle();
      })
    );
    expect(saves).toEqual(["only once"]);
  })
);
