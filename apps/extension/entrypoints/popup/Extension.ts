import {
  DEFAULT_LOCALE,
  englishMessages,
  htmlLang,
  type Messages,
  type UiLocale,
} from "@teak/i18n";
import {
  Context,
  Data,
  Effect,
  Layer,
  Queue,
  type Scope,
  Stream,
} from "effect";
import { type Browser, browser } from "wxt/browser";
import {
  localeMessages,
  readUiLocale,
  setPseudoLocale,
} from "../../lib/locale";
import {
  pendingSaveStore,
  storePendingSaveFromPopup,
} from "../../lib/pendingSaves";
import { readRecentTags } from "../../lib/recentTags";
import {
  LIBRARY_LIVE_PORT,
  type LibraryLiveMessage,
  type PatchCardPayload,
  SAVE_DETAILS_PORT,
  type TeakRuntimeRequest,
} from "../../types/messages";

// Firefox closes the toolbar popup as its file picker opens, and the chosen
// file with it, so there "Upload file" opens this page in a window of its own.
export const UPLOAD_HASH = "#upload";

/** The language the popup draws in and its messages. */
export interface PopupLocale {
  readonly locale: UiLocale;
  readonly messages: Messages;
}

export interface ActiveTab {
  readonly favIconUrl?: string | undefined;
  readonly id?: number | undefined;
  readonly title?: string | undefined;
  readonly url?: string | undefined;
}

export interface StorageChange {
  readonly area: string;
  readonly changes: Readonly<Record<string, Browser.storage.StorageChange>>;
}

/** The background didn't answer: it threw, or the channel closed. */
export class ExtensionMessageFailed extends Data.TaggedError(
  "ExtensionMessageFailed"
)<{ readonly cause: unknown }> {}

/** The port that hands the popup's unsaved tag and note draft to the background. */
export interface DraftPort {
  readonly post: (draft: PatchCardPayload | null) => Effect.Effect<void>;
}

const MAX_PORT_RECONNECTS = 3;

/**
 * Opens the draft port, and reconnects it up to three times when the
 * background restarts, posting the last draft again each time.
 */
const openDraftPort = Effect.acquireRelease(
  Effect.sync(() => {
    let port: Browser.runtime.Port | undefined;
    let last: PatchCardPayload | null = null;
    let reconnectsLeft = MAX_PORT_RECONNECTS;
    const post = () => {
      try {
        port?.postMessage({ draft: last });
      } catch {
        // A closed port reconnects below and posts the draft again.
      }
    };
    const connect = () => {
      const connection = browser.runtime.connect({ name: SAVE_DETAILS_PORT });
      connection.onDisconnect.addListener(() => {
        if (port === connection && reconnectsLeft > 0) {
          reconnectsLeft -= 1;
          connect();
          post();
        }
      });
      port = connection;
    };
    connect();
    const draftPort: DraftPort = {
      post: (draft) =>
        Effect.sync(() => {
          last = draft;
          post();
        }),
    };
    return {
      close: () => {
        const connection = port;
        port = undefined;
        connection?.disconnect();
      },
      draftPort,
    };
  }),
  ({ close }) => Effect.sync(close)
).pipe(Effect.map(({ draftPort }) => draftPort));

const loadLocale = Effect.tryPromise(async (): Promise<PopupLocale> => {
  const locale = await readUiLocale();
  return { locale, messages: await localeMessages(locale) };
}).pipe(
  Effect.orElseSucceed(
    (): PopupLocale => ({ locale: DEFAULT_LOCALE, messages: englishMessages })
  ),
  Effect.tap((loaded) =>
    Effect.sync(() => {
      document.documentElement.lang = htmlLang(loaded.locale);
    })
  )
);

/**
 * Everything the popup reaches outside itself: the background, storage, the
 * current tab and its own window. Its components never touch `browser`, so
 * a test swaps this one service for a fake.
 */
export class Extension extends Context.Service<
  Extension,
  {
    /** Sends the background a message and returns its answer. */
    readonly send: (
      request: TeakRuntimeRequest
    ) => Effect.Effect<unknown, ExtensionMessageFailed>;
    /**
     * Keeps a chosen file in IndexedDB before the background uploads it.
     * False when this session keeps no files (a private window), so the
     * file goes in the message itself.
     */
    readonly keepFile: (save: {
      readonly file: File;
      readonly id: string;
      readonly ownerId: string;
    }) => Effect.Effect<boolean, ExtensionMessageFailed>;
    readonly readLocal: (key: string) => Effect.Effect<unknown>;
    readonly storageChanges: Stream.Stream<StorageChange>;
    /** Cards changed elsewhere, from the background's live socket. */
    readonly libraryChanges: Stream.Stream<LibraryLiveMessage>;
    readonly activeTab: Effect.Effect<ActiveTab | undefined>;
    readonly recentTags: (userId: string) => Effect.Effect<readonly string[]>;
    readonly openDraftPort: Effect.Effect<DraftPort, never, Scope.Scope>;
    readonly closeWindow: Effect.Effect<void>;
    readonly openUploadWindow: Effect.Effect<void>;
    readonly loadLocale: Effect.Effect<PopupLocale>;
    readonly setPseudoLocale: (on: boolean) => Effect.Effect<void>;
  }
>()("teak/extension/popup/Extension") {
  static readonly layer = Layer.succeed(
    Extension,
    Extension.of({
      send: (request) =>
        Effect.tryPromise({
          catch: (cause) => new ExtensionMessageFailed({ cause }),
          try: (): Promise<unknown> => browser.runtime.sendMessage(request),
        }),
      keepFile: ({ file, id, ownerId }) =>
        pendingSaveStore().retainsFiles
          ? Effect.tryPromise({
              catch: (cause) => new ExtensionMessageFailed({ cause }),
              try: () =>
                storePendingSaveFromPopup({
                  createdAt: Date.now(),
                  id,
                  input: {
                    bytes: file,
                    fileName: file.name,
                    mimeType: file.type,
                    source: "popup-file",
                  },
                  kind: "file",
                  ownerId,
                }),
            }).pipe(Effect.as(true))
          : Effect.succeed(false),
      readLocal: (key) =>
        Effect.tryPromise(() => browser.storage.local.get(key)).pipe(
          Effect.map((items) => items[key]),
          Effect.orElseSucceed(() => undefined)
        ),
      storageChanges: Stream.callback<StorageChange>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const listener = (
              changes: Record<string, Browser.storage.StorageChange>,
              area: string
            ) => {
              Queue.offerUnsafe(queue, { area, changes });
            };
            browser.storage.onChanged.addListener(listener);
            return listener;
          }),
          (listener) =>
            Effect.sync(() =>
              browser.storage.onChanged.removeListener(listener)
            )
        )
      ),
      libraryChanges: Stream.callback<LibraryLiveMessage>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const port = browser.runtime.connect({ name: LIBRARY_LIVE_PORT });
            port.onMessage.addListener((message: LibraryLiveMessage) => {
              Queue.offerUnsafe(queue, message);
            });
            return port;
          }),
          (port) => Effect.sync(() => port.disconnect())
        )
      ),
      activeTab: Effect.tryPromise(() =>
        browser.tabs.query({ active: true, currentWindow: true })
      ).pipe(
        Effect.map((tabs) => tabs[0]),
        Effect.orElseSucceed(() => undefined)
      ),
      recentTags: (userId) =>
        Effect.tryPromise(() => readRecentTags(userId)).pipe(
          Effect.orElseSucceed((): readonly string[] => [])
        ),
      openDraftPort,
      closeWindow: Effect.sync(() => window.close()),
      openUploadWindow: Effect.tryPromise(() =>
        browser.windows.create({
          height: 400,
          type: "popup",
          url: browser.runtime.getURL(`/popup.html${UPLOAD_HASH}`),
          width: 400,
        })
      ).pipe(Effect.ignore, Effect.andThen(Effect.sync(() => window.close()))),
      loadLocale,
      setPseudoLocale: (on) =>
        Effect.tryPromise(() => setPseudoLocale(on)).pipe(Effect.ignore),
    })
  );
}
