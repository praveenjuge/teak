import { expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { fakeVaults, TEST_VAULT } from "../test/fakeVault";
import { createBackend } from "./backend";
import type { Steps } from "./runtime";
import { effectSteps, runInWorkflow } from "./step";

// A run that started on the release before keeps its stored step results and
// may still reach a vault on it: both say `_id` and `_creationTime`.

const before = { cards: [{ _creationTime: 1, _id: "card", title: "Soup" }] };
const now = { cards: [{ creationTime: 1, id: "card", title: "Soup" }] };

it.live("a replayed step answers with the current names", () =>
  Effect.gen(function* () {
    const replay = { do: () => Promise.resolve(before) } as unknown as Steps;
    const answer: unknown = yield* Effect.promise(() =>
      runInWorkflow(
        {},
        effectSteps(replay).run("read", {}, () => Effect.succeed(now))
      )
    );
    expect(answer).toEqual(now);
  })
);

it.live("a vault on the release before answers with the current names", () =>
  Effect.gen(function* () {
    const backend = createBackend(
      {
        USER_VAULT: fakeVaults({ call: () => Promise.resolve(before) }),
      },
      { vault: TEST_VAULT }
    );
    const answer: unknown = yield* Effect.promise(() =>
      backend.exports().isCancelRequested({ jobId: "job" })
    );
    expect(answer).toEqual(now);
  })
);
