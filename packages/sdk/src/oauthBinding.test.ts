import { describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  isRefreshTokenDead,
  matchesBinding,
  refreshAndSave,
} from "./oauthSession";

const current = {
  origin: "https://teakvault.com/api",
  issuer: "https://auth.teakvault.com",
  clientId: "client_cli",
};

describe("matchesBinding", () => {
  test("matches only the deployment, issuer and client that issued it", () => {
    expect(matchesBinding({ ...current }, current)).toBe(true);
    expect(matchesBinding(undefined, current)).toBe(false);
    expect(
      matchesBinding({ ...current, origin: "https://other.example" }, current)
    ).toBe(false);
    expect(
      matchesBinding({ ...current, issuer: "https://other.example" }, current)
    ).toBe(false);
    expect(
      matchesBinding({ ...current, clientId: "client_beta" }, current)
    ).toBe(false);
  });
});

describe("isRefreshTokenDead", () => {
  test("is true only when the server proved the refresh token dead", () => {
    expect(
      isRefreshTokenDead({
        ok: false,
        reason: "refresh_token_rejected",
        status: 400,
      })
    ).toBe(true);
    for (const reason of [
      "client_rejected",
      "rejected",
      "failed",
      "invalid_response",
    ] as const) {
      expect(isRefreshTokenDead({ ok: false, reason, status: 400 })).toBe(
        false
      );
    }
    expect(
      isRefreshTokenDead({
        ok: true,
        tokens: {
          accessToken: "a",
          refreshToken: "r",
          expiresAt: 0,
          expiresIn: 1,
        },
      })
    ).toBe(false);
  });
});

describe("refreshAndSave", () => {
  it.live("saves rotated credentials before the caller continues", () =>
    Effect.gen(function* () {
      const events: string[] = [];
      const renewed = yield* Effect.promise(() =>
        refreshAndSave(
          () => {
            events.push("refresh");
            return Promise.resolve({ refreshToken: "rotated" });
          },
          (value) =>
            Effect.runPromise(
              Effect.gen(function* () {
                yield* Effect.promise(() => Promise.resolve());
                events.push(`save:${value.refreshToken}`);
              })
            )
        )
      );
      events.push("continue");
      expect(renewed).toEqual({ refreshToken: "rotated" });
      expect(events).toEqual(["refresh", "save:rotated", "continue"]);
    })
  );

  it.live("saves nothing when the refresh returns no credentials", () =>
    Effect.gen(function* () {
      let saved = false;
      expect(
        yield* Effect.promise(() =>
          refreshAndSave(
            () => Promise.resolve(null),
            () => {
              saved = true;
            }
          )
        )
      ).toBeNull();
      expect(saved).toBe(false);
    })
  );

  it.live(
    "propagates a failed save instead of returning unsaved credentials",
    () =>
      Effect.promise(() =>
        expect(
          refreshAndSave(
            () => Promise.resolve({ refreshToken: "rotated" }),
            () => {
              throw new Error("disk full");
            }
          )
        ).rejects.toThrow("disk full")
      )
  );
});
