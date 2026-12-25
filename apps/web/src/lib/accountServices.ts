import type { PublicApiOperationCall } from "@teak/api/contract";
import { Effect, type Scope, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { preloadOpenCard } from "@/components/card-modal/loadOpenCard";
import { runFileDropZone } from "@/components/providers/fileDropZone";
import { toast } from "@/components/ui/toast";
import { TOAST_IDS } from "@/constants/toast";
import { bulkUpdateCards } from "@/lib/cardMutations";
import { appAccessToken, appCall } from "./appApi";
import { sendV1Write, v1Write } from "./appQueries";
import {
  refreshLiveQueries,
  setLiveLibrary,
  writeState,
} from "./appQueryClient";
import type { AppStore } from "./appStore";
import { StoreService, writer } from "./appStore/ui";
import { followAccountLanguage } from "./followLanguage";
import { translationsAtom } from "./i18n";
import { idle } from "./idle";
import { localLibraryChanged, readsLocally } from "./localLibrary/reader";
import { onlineAtom } from "./network";
import { setOfflineJournal } from "./offlineSync";
import { appApiBase } from "./public-env";
import { Count, Flag, storedKey, Text } from "./storage";
import { runUploads } from "./upload/uploads";
import { dropWaitingNotes, waitingNotes } from "./waitingNotes";
import { getModelContext } from "./webmcpContext";

/**
 * What runs behind every signed-in page. The code of each loads on its own
 * after the page, so none of it is in the first load.
 */

/** Runs a module's work once its code is here, and stops it with the Scope. */
const running = <Module>(
  load: () => Promise<Module>,
  run: (module: Module) => Effect.Effect<unknown, unknown, Scope.Scope>
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.tryPromise(load).pipe(
    Effect.flatMap(run),
    Effect.ignore,
    Effect.forkScoped,
    Effect.asVoid
  );

/**
 * Follows the account's library over a WebSocket, so what changes elsewhere
 * (processing, the extension, another tab) shows at once.
 */
const liveLibrary = Effect.flatMap(StoreService, (store) => {
  const apiBase = appApiBase();
  return apiBase && typeof WebSocket !== "undefined"
    ? running(
        () => import("./liveLibrary"),
        ({ followLibrary }) =>
          followLibrary(store, {
            apiBase,
            onLive: (up) => setLiveLibrary(store, up),
            token: appAccessToken,
          })
      )
    : Effect.void;
});

const LIBRARY_KEY = ["app", "listLibraryCards"];

/**
 * Keeps the person's cards in this browser (`lib/localLibrary/`), so library
 * lists, filters, sorts and a search's first matches come from the browser.
 * Without IndexedDB, or until the copy is ready, the app reads from the
 * server.
 */
const localLibrary = (userId: string) =>
  Effect.flatMap(StoreService, (store) =>
    typeof indexedDB === "undefined"
      ? Effect.void
      : running(
          () => import("./localLibrary/library"),
          ({ followLocalLibrary }) =>
            followLocalLibrary({
              call: appCall as never,
              refresh: refreshLiveQueries(store, (query) =>
                readsLocally(query.queryKey)
              ),
              userId,
              writeEpoch: () => writeState(store, LIBRARY_KEY).epoch,
            })
        )
  );

/**
 * The journal is sent: the local copy reads what it saved, and each waiting
 * note gives way to its card. One whose card can't be told goes a while later.
 */
const notesSynced = (store: AppStore) =>
  Effect.gen(function* () {
    const synced = waitingNotes();
    localLibraryChanged();
    yield* store.refresh();
    if (synced.length > 0) {
      yield* Effect.sleep("20 seconds").pipe(
        Effect.andThen(
          Effect.suspend(() =>
            dropWaitingNotes(synced) ? store.refresh() : Effect.void
          )
        ),
        Effect.forkDetach
      );
    }
  });

/**
 * Opens the person's journal of offline saves and edits
 * (`lib/offlineJournal.ts`) and syncs it to their vault.
 */
const offlineJournal = (userId: string) =>
  Effect.flatMap(StoreService, (store) => {
    const apiBase = appApiBase();
    return apiBase &&
      typeof WebSocket !== "undefined" &&
      typeof indexedDB !== "undefined"
      ? running(
          () => import("./offlineJournal"),
          ({ followOfflineJournal }) =>
            followOfflineJournal({
              apiBase,
              identityKey: storedKey(
                "local",
                `teak.sync.identity.${userId}`,
                Text
              ),
              onSynced: notesSynced(store),
              open: setOfflineJournal,
              token: appAccessToken,
              unsentKey: storedKey("local", `teak.sync.unsent.${userId}`, Flag),
              userId,
              waitingKey: storedKey(
                "local",
                `teak.sync.waiting.${userId}`,
                Count
              ),
            })
        )
      : Effect.void;
  });

/**
 * Loads the toasts' code, which otherwise comes with the first toast: once
 * offline it can't, and nothing could say so or say why a note stayed.
 */
const toastsBeforeOffline = running(
  () => import("@/components/ui/ToastStack"),
  () => Effect.void
);

/**
 * Loads what the library shows next, once the page is idle: an open card, and
 * a view with no cards. A phone has no hover to load the card's code ahead, so
 * the first tap waited for it, and offline neither ever came.
 */
const nextViews = idle().pipe(
  Effect.andThen(
    Effect.all(
      [
        preloadOpenCard,
        Effect.ignore(
          Effect.tryPromise(() => import("@/components/library/EmptyLibrary"))
        ),
      ],
      { concurrency: "unbounded" }
    )
  ),
  Effect.forkScoped
);

/**
 * Says so while the browser is offline: changes made meanwhile show at once
 * and save on reconnecting, which a spinning "Saving…" alone doesn't tell.
 */
const offlineNotice = Atom.toStream(
  Atom.make((get) =>
    get(onlineAtom) ? null : get(translationsAtom).t("appShell")("offline")
  )
).pipe(
  Stream.changes,
  Stream.runForEach((offline) =>
    Effect.sync(() => {
      if (offline === null) {
        toast.dismiss(TOAST_IDS.offline);
        return;
      }
      toast.warning(offline, {
        duration: Number.POSITIVE_INFINITY,
        id: TOAST_IDS.offline,
      });
    })
  ),
  Effect.forkScoped
);

const v1InputOf = ({ body, params, query }: PublicApiOperationCall) =>
  ({
    ...(params ? { params } : {}),
    ...(query ? { query } : {}),
    ...(body === undefined ? {} : { body }),
  }) as never;

const webMcpWrite = v1Write("webmcp", (call: PublicApiOperationCall) =>
  sendV1Write(call.operationId, v1InputOf(call))
);

/** Teak's tools for a browser with WebMCP, which alone downloads them. */
const webMcpTools = Effect.gen(function* () {
  const modelContext = getModelContext();
  if (!modelContext) {
    return;
  }
  const write = yield* writer(webMcpWrite);
  const bulk = yield* writer(bulkUpdateCards);
  const controller = yield* Effect.acquireRelease(
    Effect.sync(() => new AbortController()),
    (aborted) => Effect.sync(() => aborted.abort())
  );
  yield* Effect.tryPromise(() => import("./webmcp")).pipe(
    Effect.flatMap(({ registerTeakWebMcpTools }) =>
      registerTeakWebMcpTools(
        modelContext,
        {
          read: (call) => appCall(call.operationId, v1InputOf(call)),
          write,
          editCardTags: ({ action, cardId, tags }) =>
            bulk({ action, cardIds: [cardId], tags }),
        },
        { signal: controller.signal }
      )
    ),
    Effect.catch(() => Effect.sync(() => controller.abort())),
    Effect.forkScoped
  );
});

export const accountServices = Effect.all(
  [
    followAccountLanguage,
    liveLibrary,
    offlineNotice,
    toastsBeforeOffline,
    nextViews,
    webMcpTools,
    runUploads,
    runFileDropZone,
  ],
  { discard: true }
);

/** What keeps one person's own copy in this browser. */
export const personServices = (userId: string) =>
  Effect.all([localLibrary(userId), offlineJournal(userId)], {
    discard: true,
  });
