import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Layer } from "effect";
import { GlobalDatabase } from "../services/globalDatabase";
import { Vaults } from "../services/vaults";
import type { Env } from "./env";
import { GLOBAL_MIGRATIONS, health } from "./health";
import { fakeD1, migratedGlobalDb } from "./test/storage";
import { VAULT_MIGRATIONS } from "./vault/userVault";

// The backend's health probe: D1 and a vault answer with every migration
// applied, and the Core Worker answers in time where it's bound.

const d1WithMigrations = (applied: number) => {
  const db = migratedGlobalDb();
  db.exec("CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER)");
  db.exec("DELETE FROM d1_migrations");
  for (let index = 0; index < applied; index += 1) {
    db.exec(`INSERT INTO d1_migrations (id) VALUES (${index})`);
  }
  return fakeD1(db);
};

const envWith = (fields: {
  applied?: number;
  core?: Env["CORE"];
  vault?: () => Promise<number>;
}) => {
  const names: string[] = [];
  return {
    names,
    env: {
      CORE: fields.core,
      GLOBAL_DB: d1WithMigrations(fields.applied ?? GLOBAL_MIGRATIONS),
      USER_VAULT: {
        getByName: (name: string) => {
          names.push(name);
          return {
            appliedMigrations:
              fields.vault ?? (() => Promise.resolve(VAULT_MIGRATIONS)),
          };
        },
      },
    } as unknown as Env,
  };
};

const probe = (env: Env) =>
  health(env.CORE).pipe(
    Effect.provide(
      Layer.merge(
        GlobalDatabase.layer(env.GLOBAL_DB),
        Vaults.layer(env.USER_VAULT)
      )
    )
  );

describe("health", () => {
  it.live("is ok when D1 and the probe vault are migrated", () =>
    Effect.gen(function* () {
      const { env, names } = envWith({});
      expect(yield* probe(env)).toEqual({
        ok: true,
        checks: {
          global: { ok: true, migrations: GLOBAL_MIGRATIONS },
          vault: { ok: true, migrations: VAULT_MIGRATIONS },
          core: { ok: null, reason: "not bound" },
        },
      });
      expect(names).toEqual(["__healthz__"]);
    })
  );

  it.live("names a database behind on its migrations", () =>
    Effect.gen(function* () {
      const { env } = envWith({ applied: GLOBAL_MIGRATIONS - 1 });
      const answer = yield* probe(env);
      expect(answer.ok).toBe(false);
      expect(answer.checks.global).toEqual({
        ok: false,
        error: `applied ${GLOBAL_MIGRATIONS - 1} of ${GLOBAL_MIGRATIONS} migrations`,
      });
    })
  );

  it.live(
    "answers a fixed label when the vault or the core can't be reached",
    () =>
      Effect.gen(function* () {
        const { env } = envWith({
          core: {
            capabilities: () => Promise.reject(new Error("no core")),
          } as unknown as Env["CORE"],
          vault: () => Promise.reject(new Error("vault reset")),
        });
        const answer = yield* probe(env);
        expect(answer.ok).toBe(false);
        expect(answer.checks.vault).toEqual({
          ok: false,
          error: "unreachable",
        });
        expect(answer.checks.core).toEqual({ ok: false, error: "unreachable" });
        expect(answer.checks.global.ok).toBe(true);
      })
  );

  it.live("passes a core that answers", () =>
    Effect.gen(function* () {
      const { env } = envWith({
        core: {
          capabilities: () => Promise.resolve({}),
        } as unknown as Env["CORE"],
      });
      expect((yield* probe(env)).checks.core).toEqual({ ok: true });
    })
  );
});
