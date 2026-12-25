import { API_IDEMPOTENCY_KEY_TTL_MS } from "@teak/shared/constants";
import { Clock, Context, Effect, Fiber, FiberMap, Layer, Option } from "effect";
import type { TeakSaveResponse } from "../types/messages";
import { Auth } from "./auth";
import { captureOwner } from "./captureOwner";
import { savesLinkInstead } from "./contextMenuContent";
import type { PageSnapshot } from "./pageSnapshot";
import {
  type PendingSave,
  PendingSaves,
  removePendingSave,
  storePendingSave,
  waitingSaveIds,
} from "./pendingSaves";
import { downloadAssetFile, saveFileToTeak } from "./saveFileToTeak";
import { type SaveToTeakInput, saveToTeak } from "./saveToTeak";
import { captureExtensionEvent } from "./telemetry";

/** An idempotency key lasts a day; a retry stops an hour before that. */
const RETRY_SAFE_WINDOW_MS = API_IDEMPOTENCY_KEY_TTL_MS - 60 * 60 * 1000;

/** Errors a retry can't fix: the save leaves the queue. */
const PERMANENT_CODES = new Set([
  "EMPTY_CONTENT",
  "UNSUPPORTED_HOST",
  "UNSAFE_ASSET_URL",
  "UNSUPPORTED_TYPE",
  "FILE_TOO_LARGE",
  "INVALID_FILE_NAME",
  "INVALID_INPUT",
  "CONTENT_TOO_LARGE",
]);

export const saveError = (
  message: string,
  code?: string
): TeakSaveResponse => ({ status: "error", message, code });

export type NewSave =
  | { kind: "content"; input: SaveToTeakInput }
  | { kind: "asset"; assetUrl: string; link?: true };

export class SaveHooks extends Context.Service<
  SaveHooks,
  {
    readonly onContentSaved: (
      save: Extract<PendingSave, { kind: "content" }>
    ) => Effect.Effect<void>;
  }
>()("teak/extension/SaveHooks") {
  static readonly none = Layer.succeed(
    SaveHooks,
    SaveHooks.of({ onContentSaved: () => Effect.void })
  );
}

/**
 * The background's save queue. Each save is written to `PendingSaves` before
 * it is sent, so a save the worker is shut down in the middle of is sent
 * again, under the same idempotency key, when the worker wakes.
 */
export class SaveQueue extends Context.Service<
  SaveQueue,
  {
    readonly enqueue: (
      save: NewSave,
      options?: { interactive?: boolean; pageSnapshot?: PageSnapshot | null }
    ) => Effect.Effect<TeakSaveResponse>;
    readonly run: (
      save: PendingSave,
      interactive: boolean,
      pageSnapshot?: PageSnapshot | null
    ) => Effect.Effect<TeakSaveResponse>;
    readonly resume: Effect.Effect<TeakSaveResponse | undefined>;
    readonly waitingIds: Effect.Effect<string[]>;
    readonly discardWaiting: Effect.Effect<void>;
  }
>()("teak/extension/SaveQueue") {
  static readonly layer = Layer.effect(
    SaveQueue,
    Effect.gen(function* () {
      const store = yield* PendingSaves;
      const auth = yield* Auth;
      const hooks = yield* SaveHooks;
      const running = yield* FiberMap.make<string, TeakSaveResponse, never>();
      const owner = captureOwner;
      const quietly = <E>(effect: Effect.Effect<void, E>) =>
        Effect.ignore(effect, { log: "Warn" });

      const capture = Effect.fnUntraced(function* (
        pending: PendingSave,
        pageSnapshot: PageSnapshot | null
      ): Effect.fn.Return<[TeakSaveResponse, PendingSave]> {
        let save = pending;
        const now = yield* Clock.currentTimeMillis;
        if (
          save.firstAttemptAt &&
          now - save.firstAttemptAt >= RETRY_SAFE_WINDOW_MS
        ) {
          return [
            saveError(
              "This save is too old to retry safely. Check your library before discarding it and saving again.",
              "RETRY_EXPIRED"
            ),
            save,
          ];
        }
        const state = yield* Effect.result(auth.state);
        if (state._tag === "Failure") {
          // Teak couldn't be reached to say who is signed in; it stays queued.
          return [saveError(state.failure.message, "NETWORK_ERROR"), save];
        }
        const { success: account } = state;
        if (!(account.authenticated && account.user)) {
          return [{ status: "unauthenticated" }, save];
        }
        if (save.ownerId && save.ownerId !== account.user.id) {
          return [
            saveError(
              "Sign in to the original account to finish this pending save.",
              "ACCOUNT_MISMATCH"
            ),
            save,
          ];
        }
        if (!(save.ownerId && save.firstAttemptAt)) {
          save.ownerId ??= account.user.id;
          save.firstAttemptAt ??= now;
          yield* quietly(store.put(save));
          // Firefox can't read a stored file through a Blob read before its
          // record was rewritten, so read the record again.
          save =
            (yield* store
              .get(save.id)
              .pipe(Effect.orElseSucceed(() => undefined))) ?? save;
        }
        const client = auth.client({ ownerId: save.ownerId });
        if (save.kind === "content") {
          const contentSave = save;
          const result = yield* saveToTeak(
            { ...contentSave.input, idempotencyKey: contentSave.id },
            {
              onPageSnapshotUploaded: (pageSnapshotKey) =>
                Effect.suspend(() => {
                  contentSave.input.pageSnapshotKey = pageSnapshotKey;
                  return quietly(store.put(contentSave));
                }),
              pageSnapshot,
              client,
            }
          );
          return [result, save];
        }
        if (save.kind === "asset") {
          const assetUrl = save.assetUrl;
          const file = yield* downloadAssetFile(assetUrl);
          if (save.link && savesLinkInstead(file)) {
            const result = yield* saveToTeak(
              {
                content: assetUrl,
                idempotencyKey: save.id,
                source: "context-menu",
              },
              { client }
            );
            return [result, save];
          }
          if ("status" in file) {
            return [file, save];
          }
          save = {
            id: save.id,
            createdAt: save.createdAt,
            firstAttemptAt: save.firstAttemptAt,
            ownerId: save.ownerId,
            kind: "file",
            input: file,
          };
          if (store.retainsFiles) {
            yield* quietly(store.put(save));
          }
        }
        const fileSave = save;
        const result = yield* saveFileToTeak(
          { ...fileSave.input, idempotencyKey: fileSave.id },
          {
            client,
            onUploaded: (uploaded) =>
              Effect.suspend(() => {
                fileSave.input.uploaded = uploaded;
                return store.retainsFiles
                  ? quietly(store.put(fileSave))
                  : Effect.void;
              }),
          }
        );
        return [result, save];
      });

      const send = Effect.fn("SaveQueue.send")(function* (
        pending: PendingSave,
        interactive: boolean,
        pageSnapshot: PageSnapshot | null
      ) {
        // Read now: the attempt itself marks the save as tried.
        const firstTry = pending.firstAttemptAt === undefined;
        let [result, save] = yield* capture(pending, pageSnapshot);
        if (result.status === "unauthenticated" && interactive) {
          yield* auth.beginSignIn.pipe(Effect.ignore);
          [result, save] = yield* capture(save, null);
        }
        const via =
          save.kind === "content" && save.input.source === "shortcut"
            ? "shortcut"
            : save.kind;
        if (result.status === "saved") {
          yield* captureExtensionEvent("extension_card_saved", { via });
        } else if (
          result.status === "error" &&
          firstTry &&
          save.firstAttemptAt !== undefined
        ) {
          // Once per save, not on each retry of one that waits. One that never
          // got as far as an attempt, as when offline, still has its first.
          yield* captureExtensionEvent("extension_save_failed", {
            error_code: result.code ?? "unknown",
            via,
          });
        }
        const reached =
          result.status === "saved" || result.status === "duplicate";
        if (reached && save.kind === "content") {
          yield* hooks.onContentSaved(save);
        }
        if (
          reached ||
          (result.status === "error" &&
            PERMANENT_CODES.has(result.code ?? "")) ||
          (pending.kind === "file" && !store.retainsFiles)
        ) {
          yield* quietly(
            removePendingSave(save.id).pipe(
              Effect.provideService(PendingSaves, store)
            )
          );
        }
        return result;
      });

      const run = (
        save: PendingSave,
        interactive: boolean,
        pageSnapshot: PageSnapshot | null = null
      ) =>
        Effect.gen(function* () {
          const existing = FiberMap.getUnsafe(running, save.id);
          const fiber = Option.isSome(existing)
            ? existing.value
            : yield* FiberMap.run(
                running,
                save.id,
                send(save, interactive, pageSnapshot)
              );
          return yield* Fiber.join(fiber);
        });

      const enqueue = Effect.fn("SaveQueue.enqueue")(function* (
        input: NewSave,
        options: {
          interactive?: boolean;
          pageSnapshot?: PageSnapshot | null;
        } = {}
      ) {
        const save: PendingSave = {
          ...input,
          id: crypto.randomUUID(),
          createdAt: yield* Clock.currentTimeMillis,
          ownerId: yield* owner,
        };
        const stored = yield* storePendingSave(save).pipe(
          Effect.provideService(PendingSaves, store),
          Effect.as(undefined),
          Effect.catch((error) => Effect.succeed(saveError(error.message)))
        );
        return (
          stored ??
          (yield* run(save, options.interactive ?? true, options.pageSnapshot))
        );
      });

      const storedIds = store.ids.pipe(
        Effect.orElseSucceed((): string[] => [])
      );

      const resume = Effect.gen(function* () {
        let failure: TeakSaveResponse | undefined;
        for (const id of yield* storedIds) {
          const save = yield* store
            .get(id)
            .pipe(Effect.orElseSucceed(() => undefined));
          if (!save) {
            continue;
          }
          const result = yield* run(save, false);
          if (result.status === "saved" || result.status === "duplicate") {
            continue;
          }
          failure ??= result;
          if (result.status === "unauthenticated") {
            break;
          }
        }
        return failure;
      }).pipe(Effect.withSpan("SaveQueue.resume"));

      const waitingIds = Effect.map(storedIds, (ids) =>
        waitingSaveIds(ids, { has: (id) => FiberMap.hasUnsafe(running, id) })
      );

      const discardWaiting = Effect.flatMap(waitingIds, (ids) =>
        Effect.forEach(
          ids,
          (id) =>
            quietly(
              removePendingSave(id).pipe(
                Effect.provideService(PendingSaves, store)
              )
            ),
          { discard: true }
        )
      );

      return SaveQueue.of({ enqueue, run, resume, waitingIds, discardWaiting });
    })
  );
}
