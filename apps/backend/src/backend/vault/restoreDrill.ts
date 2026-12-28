import { Clock, Data, Effect, Schedule } from "effect";
import { Vaults, type VaultStub } from "../../services/vaults";
import type { Env } from "../env";
import { VaultDocs } from "../writes/store";
import { backupTables, deleteAccountBackups } from "./backup";
import { BackupBucket } from "./backupBucket";
import * as schema from "./schema";
import { asOwner, owner } from "./vaultPrograms";
import { VaultStorage } from "./vaultStorage";

// The weekly restore practice. A vault that belongs to nobody gets sample
// cards, is backed up, damaged and restored, both ways a person's vault can
// be (.agents/runbooks/operations.md): from its backup file and to a moment.
// Every row must come back. The sample cards queue no work, so nothing of the
// practice reaches the AI, search by meaning or anyone's library.

/** No Teak user can have this ID: theirs are lowercase alphanumerics. */
export const RESTORE_DRILL_VAULT = "__restore_drill__";

const SAMPLE_CARDS = 25;

/** `seed` puts the sample cards in, `damage` loses and changes some. */
export type DrillStep = "damage" | "read" | "seed";

/** Every row the vault holds, by table. */
export type VaultRows = Record<string, unknown[]>;

export class RestoreDrillFailed extends Data.TaggedError("RestoreDrillFailed")<{
  readonly message: string;
}> {}

const seed = Effect.fnUntraced(function* () {
  const storage = yield* VaultStorage;
  const now = yield* Clock.currentTimeMillis;
  for (const table of backupTables(storage.sql)) {
    if (table !== "vault_meta") {
      yield* storage.exec(`DELETE FROM "${table}"`);
    }
  }
  const docs = new VaultDocs(storage.stores().vault);
  const stamps = { createdAt: now, updatedAt: now };
  yield* docs.insert(schema.folders, {
    ...stamps,
    kind: "manual",
    name: "Restore practice",
    nameKey: "restore practice",
  });
  for (let index = 0; index < SAMPLE_CARDS; index += 1) {
    const text = `Sample card ${index}: naïve café, 日本語, "quotes" 🌳`;
    const cardId = yield* docs.insert(schema.cards, {
      ...stamps,
      content: text,
      metadata: { linkPreview: { source: "practice", status: "success" } },
      savedAt: now,
      tags: ["practice", `card-${index}`],
      type: "text",
    });
    yield* docs.insert(schema.cardTextContents, {
      cardId,
      charCount: text.length,
      kind: "document",
      text,
      truncated: false,
    });
  }
});

const damage = Effect.fnUntraced(function* () {
  const storage = yield* VaultStorage;
  yield* storage.exec("DELETE FROM folders");
  yield* storage.exec("DELETE FROM card_text_contents");
  yield* storage.exec(
    "DELETE FROM cards WHERE rowid IN (SELECT rowid FROM cards LIMIT 10)"
  );
  yield* storage.exec("UPDATE cards SET content = 'Damaged'");
});

const read = Effect.fnUntraced(function* () {
  const storage = yield* VaultStorage;
  const rows: VaultRows = {};
  for (const table of backupTables(storage.sql)) {
    if (table !== "vault_meta") {
      rows[table] = yield* storage.rows(`SELECT * FROM "${table}" ORDER BY 1`);
    }
  }
  return rows;
});

/** One step of the practice, in the vault, and the rows it then holds. */
export const practiseRestore = Effect.fn("UserVault.practiseRestore")(
  function* (step: DrillStep) {
    const storage = yield* VaultStorage;
    const [held] = yield* storage.rows<{ found: number }>(
      "SELECT EXISTS (SELECT 1 FROM cards) AS found"
    );
    const heldBy = yield* owner;
    if (heldBy ? heldBy !== RESTORE_DRILL_VAULT : held?.found === 1) {
      return yield* Effect.die(
        new Error("Only the practice vault can be practised on")
      );
    }
    return yield* asOwner(
      RESTORE_DRILL_VAULT,
      Effect.gen(function* () {
        if (step === "seed") {
          yield* seed();
        } else if (step === "damage") {
          yield* damage();
        }
        return yield* read();
      })
    );
  }
);

const onDrill = <T>(run: (vault: VaultStub) => PromiseLike<T> | T) =>
  Vaults.use((vaults) =>
    vaults.call<T>(RESTORE_DRILL_VAULT, (vault) => run(vault))
  );

const step = (name: DrillStep) =>
  onDrill<VaultRows>((vault) => vault.practiseRestore(name));

const fail = (message: string) =>
  Effect.fail(new RestoreDrillFailed({ message }));

/** Fails unless the vault holds `expected` again and can search it. */
const expectRestored = Effect.fnUntraced(function* (
  how: string,
  expected: VaultRows
) {
  const now = yield* step("read");
  for (const [table, rows] of Object.entries(expected)) {
    const back = now[table] ?? [];
    if (back.length !== rows.length) {
      return yield* fail(
        `${how}: ${table} has ${back.length} of ${rows.length} rows`
      );
    }
    if (JSON.stringify(back) !== JSON.stringify(rows)) {
      return yield* fail(`${how}: ${table} came back changed`);
    }
  }
  const broken = yield* onDrill<string | null>((vault) =>
    vault.checkSearchIndexes()
  );
  if (broken) {
    return yield* fail(`${how}: ${broken}`);
  }
});

/** The local stack's placeholder: it has no point-in-time recovery. */
const NO_RECOVERY = /^[0-]+$/;

const toBookmark = Effect.fnUntraced(function* (expected: VaultRows) {
  const bookmark = yield* onDrill<string>((vault) => vault.bookmark());
  if (NO_RECOVERY.test(bookmark)) {
    return false;
  }
  yield* step("damage");
  yield* onDrill<{ undo: string }>((vault) =>
    vault.restoreToBookmark(bookmark)
  );
  // The restart ends the call that asks for it.
  yield* onDrill<void>((vault) => vault.restart()).pipe(Effect.ignore);
  const { applied } = yield* onDrill<{ applied: boolean }>((vault) =>
    vault.reconcileAfterRecovery([])
  );
  if (!applied) {
    return yield* fail("To a moment: the vault didn't restart into it");
  }
  yield* expectRestored("To a moment", expected);
  return true;
});

const drill = Effect.gen(function* () {
  const expected = yield* step("seed");
  const backup = yield* onDrill<{ key: string } | null>((vault) =>
    vault.backUp(RESTORE_DRILL_VAULT, { always: true })
  );
  if (!backup) {
    return yield* fail("From a backup: none was taken");
  }
  yield* step("damage");
  const restored = yield* onDrill<object | { refused: string }>((vault) =>
    vault.restoreFromBackup(RESTORE_DRILL_VAULT, backup.key)
  );
  if ("refused" in restored) {
    return yield* fail(`From a backup: ${restored.refused}`);
  }
  yield* expectRestored("From a backup", expected);
  return {
    cards: expected.cards?.length ?? 0,
    toMoment: yield* toBookmark(expected),
  };
});

/** The weekly job. A second try covers a deploy landing in the middle. */
export const runRestoreDrill = (env: Pick<Env, "VAULT_BACKUPS">) =>
  drill.pipe(
    Effect.retry({ schedule: Schedule.spaced("20 seconds"), times: 1 }),
    Effect.tap((result) =>
      Effect.log("[restore practice] every row came back").pipe(
        Effect.annotateLogs(result)
      )
    ),
    Effect.ensuring(
      deleteAccountBackups(RESTORE_DRILL_VAULT).pipe(
        Effect.catch((error) =>
          Effect.logWarning("[restore practice] backups not deleted", {
            error: error.message,
          })
        ),
        Effect.provide(BackupBucket.layer(env.VAULT_BACKUPS))
      )
    ),
    Effect.withSpan("restore practice")
  );
