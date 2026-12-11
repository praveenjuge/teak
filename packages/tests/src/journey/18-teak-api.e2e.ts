import { Effect } from "effect";
import { as, TestAccount, V1, withAccount } from "../effect";
import { env } from "../helpers/env";
import { expect } from "../helpers/test";

// The Teak API's own edges: health, which credentials `/v1` takes, what a
// signed-out caller reaches, and the requests it refuses before a vault.

const suite = withAccount("teak-api");

/** Runs `effect` with no credential. */
const signedOut = as("");

// A JWT-shaped bearer AuthKit didn't sign is checked as a Connect token,
// which the local stack doesn't configure, so the forgery here is a real
// session token with its signature changed.
const forged = (session: string) => `${session.slice(0, -5)}AAAAA`;

suite.test(
  "healthz reports teak-api and each dependency healthy",
  Effect.gen(function* () {
    const v1 = yield* V1;
    // `/v1/healthz` checks the dependencies; the contract lists `/healthz`.
    const health = yield* v1.send("GET", "/v1/healthz", { offContract: true });
    expect(health.status).toBe(200);
    expect(health.headers["cache-control"]).toBe("private, no-store");
    const { checks } = health.body as {
      checks: { global: { migrations: number }; vault: { migrations: number } };
    };
    expect(health.body).toMatchObject({
      service: "teak-api",
      ok: true,
      checks: {
        global: { ok: true, migrations: expect.any(Number) },
        vault: { ok: true, migrations: expect.any(Number) },
        core: { ok: true },
      },
    });
    expect(checks.global.migrations).toBeGreaterThan(0);
    expect(checks.vault.migrations).toBeGreaterThan(0);

    const publicHealth = yield* v1.send("GET", "/healthz").pipe(signedOut);
    expect(publicHealth.status).toBe(200);
    expect(publicHealth.headers["access-control-allow-origin"]).toBe("*");
    expect(publicHealth.body).toEqual({
      status: "ok",
      service: "teak-api",
      version: "v1",
    });

    const unknown = yield* v1.send("GET", "/v1/nope", { offContract: true });
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({ code: "NOT_FOUND", error: "No such route" });
  })
);

suite.test(
  "/v1 answers only a genuine session token",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const { session } = yield* TestAccount;
    const me = yield* v1.send("GET", "/v1/me").pipe(as(session));
    expect(me.status).toBe(200);
    expect(me.headers["cache-control"]).toBe("private, no-store");
    expect(me.body).toMatchObject({
      data: { id: expect.any(String), email: expect.any(String) },
    });

    for (const credential of ["", forged(session)]) {
      const refused = yield* v1.send("GET", "/v1/me").pipe(as(credential));
      expect(refused.status).toBe(401);
      expect(refused.body).toMatchObject({ code: "UNAUTHORIZED" });
    }
  })
);

suite.test(
  "signed out, /v1 answers its public routes and refuses the rest",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const { session } = yield* TestAccount;
    yield* v1.call("getAuthConfig", {}).pipe(signedOut);
    for (const credential of ["", "not-a-credential", forged(session)]) {
      const write = yield* v1
        .send("POST", "/v1/cards", { body: { content: "x" } })
        .pipe(as(credential));
      expect(write.status, `bearer ${credential.slice(0, 16)}`).toBe(401);
    }
  })
);

suite.test(
  "/v1 refuses bad input, unknown routes and the wrong method",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const { session } = yield* TestAccount;
    const extraField = yield* v1
      .send("POST", "/v1/api-keys", { body: { name: "x", unexpected: true } })
      .pipe(as(session));
    expect(extraField.status).toBe(400);
    expect(extraField.body).toMatchObject({ code: "INVALID_INPUT" });

    const wrongMethod = yield* v1
      .send("POST", "/v1/trash/count", { offContract: true })
      .pipe(as(session));
    expect(wrongMethod.status).toBe(404);

    const preflight = yield* v1
      .send("OPTIONS", "/v1/cards", {
        headers: {
          Origin: env.appUrl,
          "Access-Control-Request-Method": "POST",
        },
        offContract: true,
      })
      .pipe(signedOut);
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("*");
  })
);

suite.test(
  "a card the session writes is readable with a key and counted in Trash once deleted",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const { session } = yield* TestAccount;
    const marker = `session-${Date.now().toString(36)}`;
    const trashCount = v1.call("getTrashCount", {}).pipe(
      as(session),
      Effect.map(({ count }) => count)
    );
    const inTrashBefore = yield* trashCount;
    const { cardId } = yield* v1
      .call("createCard", { payload: { content: `${marker} session note` } })
      .pipe(as(session));

    // The suite's own credential is the account's API key.
    const viaKey = yield* v1.call("getCard", { params: { cardId } });
    expect(viaKey).toMatchObject({
      id: cardId,
      content: `${marker} session note`,
    });

    yield* v1
      .call("deleteCard", { params: { cardId }, query: {} })
      .pipe(as(session));
    expect(yield* trashCount).toBe(inTrashBefore + 1);
    // /v1 reads only cards outside Trash.
    const afterTrash = yield* v1.send("GET", `/v1/cards/${cardId}`);
    expect(afterTrash.status).toBe(404);
  })
);
