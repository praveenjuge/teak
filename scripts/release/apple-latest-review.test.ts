import {
  describe,
  expect,
  it,
  TestClock,
  test,
} from "@teak/shared/testing/effectTest";
import { Effect, Fiber, Layer, Result } from "effect";

import {
  Asc,
  type AscReply,
  applyLatestReviewVersion,
  planLatestReviewVersion,
} from "./apple-latest-review.ts";

const fakeAsc = (answer: (args: string[]) => AscReply) =>
  Layer.succeed(Asc, { run: (args) => Effect.sync(() => answer(args)) });

const response = (
  versions: Array<{ id: string; state: string; version: string }>
) => ({
  data: versions.map(({ id, state, version }) => ({
    attributes: { appVersionState: state, versionString: version },
    id,
  })),
});

describe("latest Apple review planning", () => {
  test("cancels and promotes the one older in-flight version", () => {
    expect(
      Result.getOrThrow(
        planLatestReviewVersion(
          response([
            { id: "live", state: "READY_FOR_SALE", version: "1.0.58" },
            { id: "old", state: "WAITING_FOR_REVIEW", version: "1.0.60" },
          ]),
          "1.0.61"
        )
      )
    ).toEqual({
      cancelSuperseded: true,
      promoteSuperseded: true,
      removeSuperseded: false,
      sourceVersion: "1.0.58",
      supersededId: "old",
      supersededState: "WAITING_FOR_REVIEW",
      supersededVersion: "1.0.60",
      targetId: "",
      targetState: "",
    });
  });

  test("cancels an older review without replacing an existing target", () => {
    const plan = Result.getOrThrow(
      planLatestReviewVersion(
        response([
          { id: "old", state: "IN_REVIEW", version: "1.0.60" },
          { id: "target", state: "PREPARE_FOR_SUBMISSION", version: "1.0.61" },
        ]),
        "1.0.61"
      )
    );
    expect(plan.cancelSuperseded).toBe(true);
    expect(plan.promoteSuperseded).toBe(false);
    expect(plan.targetId).toBe("target");
  });

  test("reuses the newest editable version when no review is active", () => {
    const plan = Result.getOrThrow(
      planLatestReviewVersion(
        response([
          { id: "older", state: "DEVELOPER_REJECTED", version: "1.0.59" },
          { id: "newer", state: "READY_FOR_REVIEW", version: "1.0.60" },
        ]),
        "1.0.61"
      )
    );
    expect(plan.cancelSuperseded).toBe(false);
    expect(plan.promoteSuperseded).toBe(true);
    expect(plan.supersededId).toBe("newer");
  });

  test("removes and promotes a pre-existing rejected version", () => {
    const plan = Result.getOrThrow(
      planLatestReviewVersion(
        response([
          { id: "rejected", state: "DEVELOPER_REJECTED", version: "1.0.60" },
        ]),
        "1.0.61"
      )
    );
    expect(plan.promoteSuperseded).toBe(true);
    expect(plan.removeSuperseded).toBe(true);
    expect(plan.supersededId).toBe("rejected");
  });

  it.effect(
    "fails closed when an already-removed review item is ambiguous",
    () =>
      Effect.gen(function* () {
        const error = yield* applyLatestReviewVersion({
          appId: "app-id",
          dryRun: false,
          platform: "IOS",
          response: response([
            { id: "rejected", state: "REJECTED", version: "1.0.61" },
          ]),
          targetVersion: "1.0.61",
        }).pipe(
          Effect.provide(
            fakeAsc((command) => {
              if (command[1] === "submissions-list") {
                return { data: [{ id: "one" }, { id: "two" }] };
              }
              if (command[1] === "items" && command[2] === "list") {
                return { data: [] };
              }
              return {};
            })
          ),
          Effect.flip
        );
        expect(error.message).toContain(
          "Expected exactly one rejected App Review item"
        );
      })
  );

  test("leaves the requested version alone when it is already in review", () => {
    const plan = Result.getOrThrow(
      planLatestReviewVersion(
        response([
          { id: "target", state: "WAITING_FOR_REVIEW", version: "1.0.61" },
        ]),
        "1.0.61"
      )
    );
    expect(plan.cancelSuperseded).toBe(false);
    expect(plan.promoteSuperseded).toBe(false);
    expect(plan.targetState).toBe("WAITING_FOR_REVIEW");
  });

  it.effect(
    "does not cancel another review when the exact target is active",
    () =>
      Effect.gen(function* () {
        for (const state of ["WAITING_FOR_REVIEW", "IN_REVIEW"]) {
          let called = false;
          const result = yield* applyLatestReviewVersion({
            appId: "app-id",
            dryRun: false,
            platform: "IOS",
            response: response([
              { id: "old", state: "IN_REVIEW", version: "1.0.60" },
              { id: "target", state, version: "1.0.61" },
            ]),
            targetVersion: "1.0.61",
          }).pipe(
            Effect.provide(
              fakeAsc(() => {
                called = true;
                return {};
              })
            )
          );
          expect(called).toBe(false);
          expect(result).toMatchObject({
            cancelSuperseded: false,
            mutate: false,
            supersededId: "",
            targetState: state,
          });
        }
      })
  );

  test("fails closed for ambiguous or non-latest requests", () => {
    expect(() =>
      Result.getOrThrow(
        planLatestReviewVersion(
          response([
            { id: "one", state: "WAITING_FOR_REVIEW", version: "1.0.59" },
            { id: "two", state: "IN_REVIEW", version: "1.0.60" },
          ]),
          "1.0.61"
        )
      )
    ).toThrow("Multiple older App Store versions");
    expect(() =>
      Result.getOrThrow(
        planLatestReviewVersion(
          response([
            { id: "newer", state: "READY_FOR_SALE", version: "1.0.62" },
          ]),
          "1.0.61"
        )
      )
    ).toThrow("newer than requested");
  });

  it.effect(
    "dry runs report replacement without calling App Store Connect",
    () =>
      Effect.gen(function* () {
        let called = false;
        const result = yield* applyLatestReviewVersion({
          appId: "app-id",
          dryRun: true,
          platform: "MAC_OS",
          response: response([
            { id: "old", state: "IN_REVIEW", version: "1.0.60" },
          ]),
          targetVersion: "1.0.61",
        }).pipe(
          Effect.provide(
            fakeAsc(() => {
              called = true;
              return {};
            })
          )
        );
        expect(called).toBe(false);
        expect(result).toMatchObject({
          cancelSuperseded: true,
          mutate: false,
          promoteSuperseded: true,
        });
      })
  );

  it.effect(
    "cancels the older review, waits for it every 15 seconds, then promotes it",
    () =>
      Effect.gen(function* () {
        const calls: string[] = [];
        let views = 0;
        const fiber = yield* applyLatestReviewVersion({
          appId: "app-id",
          dryRun: false,
          platform: "IOS",
          response: response([
            { id: "old", state: "IN_REVIEW", version: "1.0.60" },
          ]),
          targetVersion: "1.0.61",
        }).pipe(
          Effect.provide(
            fakeAsc((command) => {
              calls.push(command.slice(0, 2).join(" "));
              if (command[1] === "view") {
                views += 1;
                return {
                  state: views < 3 ? "IN_REVIEW" : "DEVELOPER_REJECTED",
                };
              }
              if (command[1] === "list") {
                return {
                  data: [
                    {
                      id: "old",
                      attributes: { appVersionState: "PREPARE_FOR_SUBMISSION" },
                    },
                  ],
                };
              }
              return {};
            })
          ),
          Effect.forkChild
        );
        yield* TestClock.adjust("29 seconds");
        expect(views).toBe(2);
        yield* TestClock.adjust("1 second");
        const result = yield* Fiber.join(fiber);
        expect(calls).toEqual([
          "submit cancel",
          "versions view",
          "versions view",
          "versions view",
          "versions update",
          "versions list",
        ]);
        expect(result).toMatchObject({ mutate: true, targetId: "old" });
      })
  );
});
