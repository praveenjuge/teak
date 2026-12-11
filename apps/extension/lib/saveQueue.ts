import { API_IDEMPOTENCY_KEY_TTL_MS } from "@teak/shared/constants";
import { Clock, Context, Effect, Fiber, FiberMap, Layer, Option } from "effect";
import type { TeakSaveResponse } from "../types/messages";
import { Auth } from "./auth";
import { getCaptureOwner } from "./captureOwner";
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

/** What the background does once a link or text reaches Teak. */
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
    /** Stores a new save and sends it. */
    readonly enqueue: (
      save: NewSave,
      options?: { interactive?: boolean; pageSnapshot?: PageSnapshot | null }
    ) => Effect.Effect<TeakSaveResponse>;
    /** Sends a stored save, or joins the send already running for it. */
    readonly run: (
      save: PendingSave,
      interactive: boolean,
      pageSnapshot?: PageSnapshot | null
    ) => Effect.Effect<TeakSaveResponse>;
    /** Sends every stored save; the first that didn't finish, if any. */
    readonly resume: Effect.Effect<TeakSaveResponse | undefined>;
    /** Saves waiting in the queue that aren't being sent right now. */
    readonly waitingIds: Effect.Effect<string[]>;
    /** Drops every waiting save. */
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
      const owner = Effect.promise(getCaptureOwner);
      // A store that fails leaves the save where it was; the send still answers.
      const quietly = <E>(effect: Effect.Effect<void, E>) =>
        Effect.ignore(effect, { log: "Warn" });

      const capture = Effect.fnUntraced(function* (
        pending: PendingSave,
        pageSnapshot: PageSnapshot | null
      ): Effect.fn.Return<[TeakSaveResponse, PendingSave]> {
        let save = pending;
        // The SDK's upload callbacks are Promises; they write the progress back
        // through this fiber's services.
        const runPromise = Effect.runPromiseWith(
          yield* Effect.context<never>()
        );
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
        const state = yield* auth.state;
        if (!(state.authenticated && state.user)) {
          return [{ status: "unauthenticated" }, save];
        }
        if (save.ownerId && save.ownerId !== state.user.id) {
          return [
            saveError(
              "Sign in to the original account to finish this pending save.",
              "ACCOUNT_MISMATCH"
            ),
            save,
          ];
        }
        if (!(save.ownerId && save.firstAttemptAt)) {
          save.ownerId ??= state.user.id;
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
          const result = yield* Effect.promise(() =>
            saveToTeak(
              { ...contentSave.input, idempotencyKey: contentSave.id },
              {
                onPageSnapshotUploaded: async (pageSnapshotKey) => {
                  contentSave.input.pageSnapshotKey = pageSnapshotKey;
                  await runPromise(quietly(store.put(contentSave)));
                },
                pageSnapshot,
                client,
              }
            )
          );
          return [result, save];
        }
        if (save.kind === "asset") {
          const assetUrl = save.assetUrl;
          const file = yield* Effect.promise(() => downloadAssetFile(assetUrl));
          if (save.link && savesLinkInstead(file)) {
            const result = yield* Effect.promise(() =>
              saveToTeak(
                {
                  content: assetUrl,
                  idempotencyKey: save.id,
                  source: "context-menu",
                },
                { client }
              )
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
        const result = yield* Effect.promise(() =>
          saveFileToTeak(
            { ...fileSave.input, idempotencyKey: fileSave.id },
            {
              client,
              onUploaded: async (uploaded) => {
                fileSave.input.uploaded = uploaded;
                if (store.retainsFiles) {
                  await runPromise(quietly(store.put(fileSave)));
                }
              },
            }
          )
        );
        return [result, save];
      });

      const send = Effect.fn("SaveQueue.send")(function* (
        pending: PendingSave,
        interactive: boolean,
        pageSnapshot: PageSnapshot | null
      ) {
        let [result, save] = yield* capture(pending, pageSnapshot);
        if (result.status === "unauthenticated" && interactive) {
          yield* auth.beginSignIn;
          [result, save] = yield* capture(save, null);
        }
        if (result.status === "saved") {
          yield* Effect.promise(() =>
            captureExtensionEvent("extension_card_saved", {
              via:
                save.kind === "content" && save.input.source === "shortcut"
                  ? "shortcut"
                  : save.kind,
            })
          );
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
