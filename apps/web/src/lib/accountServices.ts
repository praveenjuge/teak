import type { PublicApiOperationCall } from "@teak/api/contract";
import { Effect, type Scope, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { runFileDropZone } from "@/components/providers/fileDropZone";
import { toast } from "@/components/ui/toast";
import { TOAST_IDS } from "@/constants/toast";
import { bulkUpdateCards } from "@/hooks/useCardMutations";
import { appAccessToken, appCall } from "./appApi";
import { sendV1Write, v1Write } from "./appQueries";
import {
  refreshLiveQueries,
  setLiveLibrary,
  writeState,
} from "./appQueryClient";
import { StoreService, writer } from "./appStore/ui";
import { followAccountLanguage } from "./followLanguage";
import { translationsAtom } from "./i18n";
import { readsLocally } from "./localLibrary/reader";
import { onlineAtom } from "./network";
import { setOfflineJournal } from "./offlineSync";
import { appApiBase } from "./public-env";
import { Flag, storedKey, Text } from "./storage";
import { runUploads } from "./upload/uploads";
import { getModelContext } from "./webmcpContext";

/**
 * What runs behind every signed-in page. The code of each loads on its own
 * after the page, so none of it is in the first load.
 */

/** Starts a module's work once its code is here, and stops it with the Scope. */
const running = <Module>(
  load: () => Promise<Module>,
  start: (module: Module) => () => void
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.tryPromise(load).pipe(
    Effect.flatMap((module) =>
      Effect.acquireRelease(
        Effect.sync(() => start(module)),
        (stop) => Effect.sync(stop)
      )
    ),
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
        ({ startLiveLibrary }) =>
          startLiveLibrary(store, {
            apiBase,
            onLive: setLiveLibrary,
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
          ({ startLocalLibrary }) =>
            startLocalLibrary({
              call: appCall as never,
              refresh: () =>
                refreshLiveQueries(store, (query) =>
                  readsLocally(query.queryKey)
                ),
              userId,
              writeEpoch: () => writeState(LIBRARY_KEY).epoch,
            })
        )
  );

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
          ({ startOfflineJournal }) =>
            startOfflineJournal({
              apiBase,
              identityKey: storedKey(
                "local",
                `teak.sync.identity.${userId}`,
                Text
              ),
              onSynced: () => Effect.runFork(store.invalidateQueries()),
              open: setOfflineJournal,
              token: appAccessToken,
              unsentKey: storedKey("local", `teak.sync.unsent.${userId}`, Flag),
              userId,
            })
        )
      : Effect.void;
  });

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
