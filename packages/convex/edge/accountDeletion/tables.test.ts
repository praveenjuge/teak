/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { seedWorkosOwner } from "../../__tests__/helpers/workosOwner.test-utils";
import { internal } from "../../_generated/api";
import { accountDeletionStage } from "../../accountDeletion/stages";
import { newBackend } from "../helpers.testUtils";

const backend = () => newBackend();
type Backend = ReturnType<typeof backend>;

const seedUser = async (t: Backend, teakUserId: string) => {
  await t.run(async (ctx) => {
    await ctx.db.insert("userPreferences", {
      locale: "en",
      updatedAt: 1,
      userId: teakUserId,
    });
  });
};

const rowsOf = (t: Backend, teakUserId: string) =>
  t.run((ctx) =>
    ctx.db
      .query("userPreferences")
      .withIndex("by_userId", (q) => q.eq("userId", teakUserId))
      .collect()
  );

describe("account deletion's row sweep", () => {
  test("deletes the account's rows, and nobody else's", async () => {
    const t = backend();
    const workosUserId = await seedWorkosOwner(t, "owner");
    await seedUser(t, "owner");
    await seedUser(t, "kept");
    const stateId = await t.run((ctx) =>
      ctx.db.insert("accountDeletionStates", {
        generation: 1,
        stage: accountDeletionStage("accountData"),
        startedAt: Date.now(),
        userId: "owner",
        workosUserId,
      })
    );
    for (
      let pages = 0;
      pages < 10 &&
      (await t.mutation(internal.accountDeletionData.ancillaryPage, {
        generation: 1,
        stateId,
      }));
      pages += 1
    ) {
      // Each page deletes what it reads; the last one finds nothing.
    }

    expect(await rowsOf(t, "owner")).toEqual([]);
    expect(await rowsOf(t, "kept")).toHaveLength(1);
  });
});
