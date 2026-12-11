import {
  Cause,
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  Stream,
} from "effect";
import { type Browser, browser } from "wxt/browser";
import { openActionPopup } from "../lib/actionPopup";
import { APP_URL } from "../lib/appUrl";
import { Auth } from "../lib/auth";
import { browserCall, postQuietly } from "../lib/browserCall";
import { makeBrowserStorage } from "../lib/browserStorage";
import { captureOwner, teakSite } from "../lib/captureOwner";
import {
  createDraftKeeper,
  loadSaveDetails,
  makePatchQueue,
  patchCard as patchCardNow,
} from "../lib/cardDetails";
import { assetSaveFor, pickSelectedText } from "../lib/contextMenuContent";
import { makeContextMenuBuilder } from "../lib/contextMenus";
import { makeEditJournal } from "../lib/editJournal";
import { getPostHogProjectToken } from "../lib/env";
import { inlineLabels } from "../lib/inlineLabels";
import { makeLibraryLive } from "../lib/libraryLive";
import {
  BackgroundLocale,
  type BackgroundStrings,
  ENGLISH_STRINGS,
} from "../lib/locale";
import {
  buildSuggestions,
  cardUrlFrom,
  createOmniboxSearch,
  defaultSuggestion,
  noticeRow,
  type OmniboxFlavor,
  type OmniboxOutcome,
  searchOmnibox,
  searchUrl,
  stillSignedOut,
} from "../lib/omnibox";
import { capturePageSnapshot, type PageSnapshot } from "../lib/pageSnapshot";
import { PendingSaves, storePendingSave } from "../lib/pendingSaves";
import { toContextMenuStatus } from "../lib/popupStatus";
import { isPrivateSession } from "../lib/privateSession";
import { clearRecentTags, rememberTags } from "../lib/recentTags";
import { apiRequestsInLastMinute } from "../lib/requestBudget";
import {
  isRestrictedUrl,
  parseUrl,
  restrictedUrlMessage,
} from "../lib/restrictedUrl";
import { decodeRuntimeRequest } from "../lib/runtimeRequest";
import { makeSavedPageCheck, type SavedPageCheck } from "../lib/savedPageCheck";
import {
  type NewSave,
  SaveHooks,
  SaveQueue,
  saveError,
} from "../lib/saveQueue";
import { makeSaveShortcut, SAVE_PAGE_COMMAND } from "../lib/saveShortcut";
import { captureExtensionEvent, reportUncaughtErrors } from "../lib/telemetry";
import { cardLimitTitle, repaintTitle, setTabBadge } from "../lib/toolbarBadge";
import { extensionTracing } from "../lib/tracing";
import type { ContextMenuAction } from "../types/contextMenu";
import {
  type AuthStateResponse,
  type CardPatchResponse,
  type InlineLabelsResponse,
  LIBRARY_LIVE_PORT,
  MESSAGE_TYPES,
  type PatchCardPayload,
  SAVE_DETAILS_PORT,
  type SaveDetailsResponse,
  type TeakRuntimeRequest,
  type TeakSaveResponse,
} from "../types/messages";
import {
  getInlineSavePlatformRule,
  isInlineSavePermalinkAllowed,
  isSupportedInlineSaveHost,
} from "../types/social";

/** The popup, or in Firefox its upload window (`popup.html#upload`). */
const isPopupPage = (url: string | undefined) =>
  url?.split("#")[0] === browser.runtime.getURL("/popup.html");

/** The page as the tab shows it, for a link save; none if the tab moved on. */
const snapshotTabPage = (tabId: number, url: string) =>
  browserCall("tabs.get", () => browser.tabs.get(tabId)).pipe(
    Effect.flatMap((tab) =>
      !tab.url || tab.url !== url || isRestrictedUrl(tab.url)
        ? Effect.succeed(null)
        : capturePageSnapshot(tabId, { expectedUrl: url })
    ),
    Effect.orElseSucceed((): PageSnapshot | null => null)
  );

/** Exports a share of the background's spans, where telemetry is on. */
const tracingLayer = Layer.suspend(() =>
  extensionTracing({
    apiBase: teakSite(),
    enabled: getPostHogProjectToken() !== undefined,
    version: browser.runtime.getManifest().version,
  })
);

/**
 * The toolbar badge's moving parts: the saved-page check, the save
 * shortcut, the context menus and the edits queue, made once per wake.
 */
class Badges extends Context.Service<
  Badges,
  {
    readonly pages: SavedPageCheck;
    readonly shortcut: (
      tab: Browser.tabs.Tab | undefined
    ) => Effect.Effect<void>;
    readonly buildMenus: (strings: BackgroundStrings) => Effect.Effect<void>;
    readonly patchCard: (
      payload: PatchCardPayload
    ) => Effect.Effect<CardPatchResponse>;
    readonly refreshActiveTabs: Effect.Effect<void>;
  }
>()("teak/extension/Badges") {
  static readonly layer = Layer.effect(
    Badges,
    Effect.gen(function* () {
      const locale = yield* BackgroundLocale;
      const auth = yield* Auth;
      const queueService = yield* SaveQueue;
      const toolbar = Effect.map(locale.ready, (strings) => strings.toolbar);
      const pages = yield* makeSavedPageCheck({
        owner: captureOwner,
        paint: (tabId, saved) =>
          Effect.flatMap(toolbar, (t) =>
            setTabBadge(t, tabId, saved ? "saved" : "none")
          ),
        recentRequests: () => apiRequestsInLastMinute(),
        client: () => auth.client({ retries: 0 }),
        storage: browser.storage.session,
      });
      const refreshActiveTabs = browserCall("tabs.query", () =>
        browser.tabs.query({ active: true, lastFocusedWindow: true })
      ).pipe(
        Effect.flatMap((tabs) =>
          Effect.forEach(tabs, pages.check, { discard: true })
        ),
        Effect.ignore
      );
      const currentUrl = (tabId: number) =>
        browserCall("tabs.get", () => browser.tabs.get(tabId)).pipe(
          Effect.map((tab) => tab.url),
          Effect.orElseSucceed(() => undefined)
        );
      const shortcut = yield* makeSaveShortcut({
        cardLimitTitle: Effect.map(locale.current, (strings) =>
          cardLimitTitle(strings.popupStatus)
        ),
        currentUrl,
        hold: pages.hold,
        openPopup: openActionPopup(),
        paint: (tabId, state, title) =>
          Effect.flatMap(toolbar, (t) => setTabBadge(t, tabId, state, title)),
        refresh: pages.check,
        save: (url, tabId) =>
          Effect.gen(function* () {
            const queue = yield* SaveQueue;
            return yield* queue.enqueue(
              { kind: "content", input: { content: url, source: "shortcut" } },
              {
                interactive: false,
                pageSnapshot: yield* snapshotTabPage(tabId, url),
              }
            );
          }).pipe(Effect.provideService(SaveQueue, queueService)),
        toolbar: Effect.map(locale.current, (strings) => strings.toolbar),
      });
      const queuePatch = yield* makePatchQueue();
      // An edit that can't reach Teak waits in the edit journal instead.
      const sendPatch = (payload: PatchCardPayload) =>
        Effect.flatMap(queuePatch(payload), (result) => {
          const journal = editJournalRef.current;
          return result.status === "error" &&
            result.code === "NETWORK" &&
            journal
            ? Effect.map(journal.write(payload), (kept) =>
                kept ? ({ status: "updated" } as const) : result
              )
            : Effect.succeed(result);
        });
      const patchCard = (payload: PatchCardPayload) =>
        Effect.tap(sendPatch(payload), (result) =>
          Effect.gen(function* () {
            const owner = yield* captureOwner;
            if (result.status === "updated" && payload.addedTags && owner) {
              yield* rememberTags(owner, payload.addedTags).pipe(Effect.ignore);
            }
          })
        );
      return Badges.of({
        pages,
        shortcut,
        buildMenus: yield* makeContextMenuBuilder,
        patchCard,
        refreshActiveTabs,
      });
    })
  );
}

/** Fills in once the badge services exist, so saves can repaint them. */
const badgesRef: { current?: Badges["Service"] } = {};

/** The popup's offline edits (`lib/editJournal.ts`), once the worker starts. */
const editJournalRef: { current?: ReturnType<typeof makeEditJournal> } = {};

const saveHooks = Layer.succeed(
  SaveHooks,
  SaveHooks.of({
    onContentSaved: (save) =>
      Effect.gen(function* () {
        const badges = badgesRef.current;
        if (!badges) {
          return;
        }
        yield* badges.pages.markSaved(save.input.content, save.ownerId);
        // The shortcut paints its own "Saved to Teak".
        if (save.input.source !== "shortcut") {
          yield* Effect.forkDetach(badges.refreshActiveTabs);
        }
      }),
  })
);

const saveServices = Layer.provideMerge(
  SaveQueue.layer,
  Layer.mergeAll(PendingSaves.layer, Auth.layer, saveHooks)
);

const backgroundServices = Layer.suspend(() =>
  Layer.provideMerge(
    Layer.effectDiscard(
      Effect.flatMap(Badges, (badges) =>
        Effect.sync(() => {
          badgesRef.current = badges;
        })
      )
    ).pipe(Layer.provideMerge(Badges.layer)),
    Layer.mergeAll(saveServices, BackgroundLocale.layer())
  )
);

type BackgroundServices =
  | Auth
  | Badges
  | BackgroundLocale
  | PendingSaves
  | SaveQueue;

/** Everything the background's Effect code runs on, built once per wake. */
const makeRuntime = () =>
  ManagedRuntime.make(Layer.mergeAll(tracingLayer, backgroundServices));

const getNormalizedHost = (urlString: string): string | null =>
  Option.getOrNull(
    Option.map(parseUrl(urlString), (url) => url.hostname.toLowerCase())
  );

const isInlineSaveHostAllowed = (urlString: string): boolean => {
  const host = getNormalizedHost(urlString);
  if (!host) {
    return false;
  }
  return isSupportedInlineSaveHost(host);
};

const buildContextMenuErrorMessage = (result: TeakSaveResponse): string => {
  if (result.status === "unauthenticated") {
    return "Please log in to Teak to save content.";
  }

  if (result.status === "error") {
    return result.message;
  }

  return "Failed to save content";
};

/** The text or URL a context-menu click saves. */
const extractContextMenuContent = (
  action: ContextMenuAction,
  info: Browser.contextMenus.OnClickData,
  tab: Browser.tabs.Tab
): Effect.Effect<string, ContextMenuFailed> =>
  Effect.gen(function* () {
    switch (action) {
      case "save-page": {
        if (!tab.url) {
          return yield* new ContextMenuFailed({
            message: "Could not access page URL",
          });
        }
        return tab.url;
      }
      case "save-text": {
        const tabId = tab.id;
        if (!tabId) {
          return yield* new ContextMenuFailed({
            message: "Could not access page content",
          });
        }
        const results = yield* browserCall("scripting.executeScript", () =>
          browser.scripting.executeScript({
            target:
              info.frameId === undefined
                ? { tabId }
                : { tabId, frameIds: [info.frameId] },
            func: () => window.getSelection()?.toString() ?? "",
          })
        ).pipe(Effect.orElseSucceed(() => []));
        const content = pickSelectedText(
          results[0]?.result,
          info.selectionText
        );
        if (content) {
          return content;
        }
        if (tab.title?.trim()) {
          return tab.title.trim();
        }
        return yield* new ContextMenuFailed({
          message:
            "Could not access page content. Please select text and try again.",
        });
      }
      default:
        return yield* new ContextMenuFailed({
          message: `Unknown action: ${action}`,
        });
    }
  });

/** A context-menu save that could not go ahead; `message` says why. */
class ContextMenuFailed extends Data.TaggedError("ContextMenuFailed")<{
  readonly message: string;
  readonly code?: string;
}> {}

/** A context-menu click: saves, and tells the popup through storage. */
const handleContextMenuClick = (
  info: Browser.contextMenus.OnClickData,
  tab: Browser.tabs.Tab | undefined
) =>
  Effect.gen(function* () {
    const tabId = tab?.id;
    if (!(tab && tabId)) {
      return;
    }
    const action = info.menuItemId as ContextMenuAction;
    const record = (fields: Record<string, unknown>) =>
      Effect.flatMap(Clock.currentTimeMillis, (timestamp) =>
        browserCall("storage.set", () =>
          browser.storage.local.set({
            contextMenuSave: { action, timestamp, ...fields },
          })
        )
      ).pipe(Effect.ignore);
    // Firefox opens the popup only while the click is being handled, so it
    // opens now and follows the save through storage. The record is queued
    // first, so the popup reads it instead of saving the page itself.
    yield* Effect.forkDetach(record({ status: "saving" }));
    yield* Effect.forkDetach(openActionPopup());

    const save = Effect.gen(function* () {
      if (isRestrictedUrl(tab.url)) {
        const { toolbar } = yield* (yield* BackgroundLocale).ready;
        return yield* new ContextMenuFailed({
          message: restrictedUrlMessage(toolbar, tab.url),
        });
      }
      const asset = action === "save-asset" ? assetSaveFor(info) : null;
      const content =
        action === "save-asset"
          ? (asset?.assetUrl ?? "")
          : yield* extractContextMenuContent(action, info, tab);
      if (!content) {
        return yield* new ContextMenuFailed({
          message: "Could not access the selected asset URL",
        });
      }
      const queue = yield* SaveQueue;
      const saveResult = asset
        ? yield* queue.enqueue({ kind: "asset", ...asset })
        : yield* queue.enqueue(
            {
              kind: "content",
              input: {
                content,
                source: "context-menu",
                ...(action === "save-text"
                  ? { sourceTitle: tab.title, sourceUrl: tab.url }
                  : {}),
              },
            },
            {
              pageSnapshot:
                action === "save-page"
                  ? yield* snapshotTabPage(tabId, content)
                  : null,
            }
          );
      if (saveResult.status === "unauthenticated") {
        yield* browserCall("storage.remove", () =>
          browser.storage.local.remove("contextMenuSave")
        ).pipe(Effect.ignore);
        return;
      }
      const status = toContextMenuStatus(saveResult);
      if (status === "error") {
        return yield* new ContextMenuFailed({
          message: buildContextMenuErrorMessage(saveResult),
          ...(saveResult.status === "error" && saveResult.code
            ? { code: saveResult.code }
            : {}),
        });
      }
      yield* record({ status });
    });
    yield* save.pipe(
      Effect.catchCause((cause) => {
        const error = Cause.squash(cause);
        return record({
          status: "error",
          error:
            error instanceof Error ? error.message : "Failed to save content",
          ...(error instanceof ContextMenuFailed && error.code
            ? { code: error.code }
            : {}),
        });
      })
    );
  }).pipe(Effect.withSpan("background.contextMenu"));

type RuntimeResponse =
  | AuthStateResponse
  | CardPatchResponse
  | InlineLabelsResponse
  | SaveDetailsResponse
  | TeakSaveResponse;

/** The first failure in a cause, as the message a save shows. */
const failureMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : "Unexpected save failure";
};

/** The background's answer to a popup's or a page's message. */
function answer(
  message: TeakRuntimeRequest,
  sender: Browser.runtime.MessageSender
): Effect.Effect<RuntimeResponse, unknown, BackgroundServices> {
  return Effect.gen(function* () {
    const trustedPopup =
      sender.id === browser.runtime.id && isPopupPage(sender.url);
    const ownPage =
      sender.id === browser.runtime.id &&
      Boolean(sender.tab?.id) &&
      Boolean(
        sender.url?.startsWith("https://") || sender.url?.startsWith("http://")
      );
    const popupOnly = saveError(
      "This action is only available in the Teak popup."
    );
    if (
      !(
        trustedPopup ||
        (ownPage &&
          (message.type === MESSAGE_TYPES.SAVE_POST ||
            message.type === MESSAGE_TYPES.GET_AUTH_STATE ||
            message.type === MESSAGE_TYPES.GET_INLINE_LABELS))
      )
    ) {
      return popupOnly;
    }
    if (message.type === MESSAGE_TYPES.GET_INLINE_LABELS) {
      const strings = yield* (yield* BackgroundLocale).ready;
      return { labels: inlineLabels(strings.inline) };
    }

    const auth = yield* Auth;
    const queue = yield* SaveQueue;
    yield* auth.initialize;
    const accountState = Effect.gen(function* () {
      return {
        ...(yield* auth.state),
        pendingCount: (yield* queue.waitingIds).length,
      };
    });
    /** A save the popup or page asked for; signed out, the popup opens. */
    const enqueue = (
      save: NewSave,
      options?: { pageSnapshot?: PageSnapshot | null }
    ) =>
      queue
        .enqueue(save, options)
        .pipe(
          Effect.tap((result) =>
            result.status === "unauthenticated"
              ? Effect.forkDetach(openActionPopup())
              : Effect.void
          )
        );

    switch (message.type) {
      case MESSAGE_TYPES.RETRY_PENDING: {
        if (!(yield* auth.state).authenticated) {
          yield* auth.beginSignIn;
        }
        const failure = yield* queue.resume;
        if (failure) {
          return failure.status === "error"
            ? failure
            : saveError("Sign in to finish your pending saves.");
        }
        return yield* accountState;
      }
      case MESSAGE_TYPES.DISCARD_PENDING: {
        yield* queue.discardWaiting;
        return yield* accountState;
      }
      case MESSAGE_TYPES.SIGN_IN:
      case MESSAGE_TYPES.SIGN_OUT:
      case MESSAGE_TYPES.SAVE_FILE: {
        if (!trustedPopup) {
          return popupOnly;
        }
        if (message.type === MESSAGE_TYPES.SAVE_FILE) {
          const { payload } = message;
          const store = yield* PendingSaves;
          if ("file" in payload) {
            yield* storePendingSave({
              id: payload.id,
              createdAt: yield* Clock.currentTimeMillis,
              ownerId: yield* captureOwner,
              kind: "file",
              input: {
                bytes: payload.file,
                fileName: payload.file.name,
                mimeType: payload.file.type,
                source: "popup-file",
              },
            });
          }
          const save = yield* store.get(payload.id);
          if (save?.kind !== "file") {
            return saveError("Pending file not found.");
          }
          if (!save.ownerId) {
            save.ownerId = yield* captureOwner;
            yield* store.put(save);
          }
          return yield* queue.run(save, true);
        }
        if (message.type === MESSAGE_TYPES.SIGN_OUT) {
          yield* auth.signOut;
          yield* clearRecentTags.pipe(Effect.ignore);
          const tabs = yield* browserCall("tabs.query", () =>
            browser.tabs.query({})
          );
          yield* (yield* Badges).pages.clear(
            tabs.flatMap((tab) => (tab.id === undefined ? [] : [tab.id]))
          );
        } else {
          yield* auth.beginSignIn;
          yield* queue.resume;
          yield* (yield* Badges).refreshActiveTabs;
        }
        return yield* accountState;
      }
      case MESSAGE_TYPES.GET_AUTH_STATE: {
        if (!trustedPopup) {
          return { authenticated: (yield* auth.state).authenticated };
        }
        return {
          ...(yield* accountState),
          ...(isPrivateSession() ? { privateSession: true } : {}),
        };
      }
      case MESSAGE_TYPES.PATCH_CARD: {
        const { payload } = message;
        return yield* (yield* Badges).patchCard(payload);
      }
      case MESSAGE_TYPES.LOAD_SAVE_DETAILS: {
        const { payload } = message;
        return yield* loadSaveDetails(payload);
      }
      case MESSAGE_TYPES.SAVE_CONTENT: {
        const { content, source, tabId } = message.payload;
        return yield* enqueue(
          { kind: "content", input: { content, source } },
          {
            pageSnapshot:
              source === "popup-auto-save" && tabId !== undefined
                ? yield* snapshotTabPage(tabId, content)
                : null,
          }
        );
      }
      case MESSAGE_TYPES.SAVE_ASSET:
        return yield* enqueue({
          kind: "asset",
          assetUrl: message.payload.assetUrl,
        });
      case MESSAGE_TYPES.SAVE_POST: {
        const { payload } = message;
        const senderUrl = sender.tab?.url;
        const platformRule = getInlineSavePlatformRule(payload.platform);
        if (!(senderUrl && isInlineSaveHostAllowed(senderUrl))) {
          return saveError(
            "Inline save is only supported on supported feed pages.",
            "UNSUPPORTED_HOST"
          );
        }
        if (
          !isInlineSavePermalinkAllowed(
            payload.platform,
            senderUrl,
            payload.permalink
          )
        ) {
          return saveError(
            "Invalid inline save permalink.",
            "UNSUPPORTED_HOST"
          );
        }
        const senderHost = getNormalizedHost(senderUrl);
        const permalinkHost = getNormalizedHost(payload.permalink);
        if (
          platformRule.permalinkPolicy === "same-host" &&
          (!(senderHost && permalinkHost) || senderHost !== permalinkHost)
        ) {
          return saveError(
            "Post host does not match current page host.",
            "UNSUPPORTED_HOST"
          );
        }
        return yield* enqueue({
          kind: "content",
          input: {
            content: payload.permalink,
            enforceAllowedHosts: platformRule.permalinkPolicy === "same-host",
            source: "inline-post",
          },
        });
      }
      default:
        return saveError("Unknown request.");
    }
  });
}

export default defineBackground(() => {
  reportUncaughtErrors(self, "background");
  const runtime = makeRuntime();
  /** Runs a listener's work; an MV3 worker registers listeners up front. */
  const run = (effect: Effect.Effect<unknown, unknown, BackgroundServices>) =>
    runtime.runFork(effect.pipe(Effect.ignore({ log: "Debug" })));

  // A woken worker sends the saves it was shut down in the middle of, builds
  // its menus, and follows the account's language.
  run(
    Effect.gen(function* () {
      yield* (yield* Auth).initialize;
      yield* (yield* SaveQueue).resume;
    }).pipe(Effect.withSpan("background.resume"))
  );
  const createContextMenus = () =>
    run(
      Effect.gen(function* () {
        const strings = yield* (yield* BackgroundLocale).ready;
        yield* (yield* Badges).buildMenus(strings);
      })
    );
  run(
    Effect.gen(function* () {
      const locale = yield* BackgroundLocale;
      const badges = yield* Badges;
      yield* locale.changes.pipe(
        Stream.runForEach((strings) =>
          Effect.gen(function* () {
            yield* badges.buildMenus(strings);
            // The tooltips repaint in the new language.
            const tabs = yield* browserCall("tabs.query", () =>
              browser.tabs.query({ active: true })
            );
            yield* Effect.forEach(
              tabs,
              (tab) =>
                tab.id === undefined
                  ? Effect.void
                  : repaintTitle(
                      strings.toolbar,
                      tab.id,
                      (tabId) => !badges.pages.isHeld(tabId)
                    ),
              { discard: true }
            );
          }).pipe(Effect.ignore)
        )
      );
    })
  );
  browser.runtime.onStartup.addListener(createContextMenus);
  browser.runtime.onInstalled.addListener(createContextMenus);
  browser.contextMenus.onClicked.addListener((info, tab) =>
    run(handleContextMenuClick(info, tab))
  );
  browser.runtime.onMessage.addListener(handleRuntimeMessage);
  browser.runtime.onConnect.addListener((port) => run(handlePort(port)));
  listenToOmnibox();
  listenToTabs();
  createContextMenus();

  function listenToTabs() {
    const withPages = (
      use: (
        badges: Badges["Service"]
      ) => Effect.Effect<unknown, unknown, BackgroundServices>
    ) => run(Effect.flatMap(Badges, use));
    browser.commands.onCommand.addListener((command, tab) => {
      if (command !== SAVE_PAGE_COMMAND) {
        return;
      }
      withPages((badges) =>
        Effect.gen(function* () {
          const target =
            tab ??
            (yield* browserCall("tabs.query", () =>
              browser.tabs.query({ active: true, currentWindow: true })
            ))[0];
          // A woken service worker answers in the account's language.
          yield* (yield* BackgroundLocale).ready;
          yield* badges.shortcut(target);
        })
      );
    });
    browser.tabs.onActivated.addListener(({ tabId }) =>
      withPages((badges) =>
        Effect.flatMap(
          browserCall("tabs.get", () => browser.tabs.get(tabId)),
          badges.pages.check
        )
      )
    );
    browser.tabs.onUpdated.addListener((_tabId, change, tab) => {
      if (!(tab.active && (change.status === "complete" || change.url))) {
        return;
      }
      withPages((badges) =>
        Effect.flatMap(
          browserCall("windows.getLastFocused", () =>
            browser.windows.getLastFocused()
          ),
          (window) =>
            window.id === tab.windowId ? badges.pages.check(tab) : Effect.void
        )
      );
    });
    browser.tabs.onRemoved.addListener((tabId) =>
      withPages((badges) => badges.pages.forget(tabId))
    );
    browser.windows.onFocusChanged.addListener((windowId) => {
      if (windowId === browser.windows.WINDOW_ID_NONE) {
        return;
      }
      withPages((badges) =>
        Effect.flatMap(
          browserCall("tabs.query", () =>
            browser.tabs.query({ active: true, windowId })
          ),
          (tabs) => Effect.forEach(tabs, badges.pages.check, { discard: true })
        )
      );
    });
    withPages((badges) => badges.refreshActiveTabs);
  }

  function listenToOmnibox() {
    const flavor: OmniboxFlavor =
      import.meta.env.BROWSER === "firefox" ? "firefox" : "chromium";
    let suggest:
      | ((suggestions: Browser.omnibox.SuggestResult[]) => void)
      | undefined;
    let signedOut = false;
    let strings = ENGLISH_STRINGS;
    const showDefault = (outcome: OmniboxOutcome) =>
      browser.omnibox.setDefaultSuggestion({
        description: defaultSuggestion(
          signedOut ? { kind: "signedOut" } : outcome,
          flavor,
          strings.omnibox
        ),
      });
    const search = createOmniboxSearch({
      runFork: (effect) => Effect.runFork(effect),
      search: (text) =>
        Effect.flatMap(Auth, (auth) =>
          searchOmnibox(text, auth.client({ retries: 0 }))
        ).pipe(Effect.provide(Auth.layer)),
      show: (text, outcome) => {
        signedOut = stillSignedOut(signedOut, outcome);
        showDefault(outcome);
        if (outcome.kind === "results") {
          suggest?.(buildSuggestions(outcome.cards, flavor, strings.omnibox));
          return;
        }
        const notice = noticeRow(
          signedOut ? { kind: "signedOut" } : outcome,
          text,
          flavor,
          strings.omnibox
        );
        suggest?.(notice ? [notice] : []);
      },
    });

    browser.omnibox.onInputStarted.addListener(() => {
      search.reset();
      signedOut = false;
      showDefault({ kind: "short" });
      run(
        Effect.gen(function* () {
          strings = yield* (yield* BackgroundLocale).ready;
          showDefault({ kind: "short" });
          const state = yield* (yield* Auth).state;
          if (!state.authenticated) {
            signedOut = true;
            showDefault({ kind: "signedOut" });
          }
        })
      );
    });
    browser.omnibox.onInputChanged.addListener((text, callback) => {
      suggest = callback;
      search.input(text);
    });
    browser.omnibox.onInputCancelled.addListener(() => search.reset());
    browser.omnibox.onInputEntered.addListener((text, disposition) => {
      search.reset();
      suggest = undefined;
      run(
        Effect.gen(function* () {
          const auth = yield* Auth;
          const state = yield* Effect.option(auth.state);
          if (state._tag === "Some" && !state.value.authenticated) {
            yield* auth.beginSignIn.pipe(Effect.ignore);
            return;
          }
          const card = cardUrlFrom(text, APP_URL);
          const url = card ?? searchUrl(APP_URL, text);
          yield* disposition === "currentTab"
            ? browserCall("tabs.update", () => browser.tabs.update({ url }))
            : browserCall("tabs.create", () =>
                browser.tabs.create({
                  url,
                  active: disposition === "newForegroundTab",
                })
              );
          yield* captureExtensionEvent("extension_omnibox_used", {
            result: card ? "card" : "search",
          });
        })
      );
    });
  }

  // The live socket stays open only while a popup holds a port for it.
  const libraryLive = makeLibraryLive({
    apiBase: teakSite,
    onChange: (change) =>
      change.resync || change.cardIds.length > 0
        ? // A card saved or trashed elsewhere changes what the badge says.
          Effect.suspend(() => {
            const badges = badgesRef.current;
            return badges
              ? Effect.andThen(
                  badges.pages.dropAnswers,
                  badges.refreshActiveTabs
                )
              : Effect.void;
          })
        : Effect.void,
    runFork: (effect) => runtime.runFork(effect),
    token: Effect.flatMap(Auth, (auth) => auth.token).pipe(
      Effect.provide(Auth.layer)
    ),
  });

  // Edits kept offline sync when the worker wakes, when the browser is
  // back online, and when a popup opens its save details.
  editJournalRef.current = makeEditJournal({
    apiBase: teakSite,
    owner: captureOwner,
    runFork: (effect) => runtime.runFork(effect),
    store: makeBrowserStorage(() => browser.storage.local),
    token: Effect.flatMap(Auth, (auth) => auth.token).pipe(
      Effect.provide(Auth.layer)
    ),
  });
  runtime.runFork(editJournalRef.current.kick);
  self.addEventListener("online", () => {
    const journal = editJournalRef.current;
    if (journal) {
      runtime.runFork(journal.kick);
    }
  });

  function handlePort(port: Browser.runtime.Port) {
    return Effect.sync(() => {
      if (
        port.sender?.id !== browser.runtime.id ||
        !isPopupPage(port.sender?.url)
      ) {
        port.disconnect();
        return;
      }
      if (port.name === SAVE_DETAILS_PORT) {
        const journal = editJournalRef.current;
        if (journal) {
          runtime.runFork(journal.kick);
        }
        // The popup's unsaved edits are sent when it closes.
        const keeper = createDraftKeeper((payload) =>
          Effect.suspend(
            () => badgesRef.current?.patchCard(payload) ?? patchCardNow(payload)
          )
        );
        port.onMessage.addListener((message) => keeper.update(message));
        port.onDisconnect.addListener(() => run(keeper.flush));
      } else if (port.name === LIBRARY_LIVE_PORT) {
        const leave = libraryLive.add({
          // The popup may have closed; its disconnect removes it.
          post: (change) => postQuietly(port, change),
        });
        port.onDisconnect.addListener(leave);
      } else {
        port.disconnect();
      }
    });
  }

  function handleRuntimeMessage(
    message: unknown,
    sender: Browser.runtime.MessageSender,
    sendResponse: (response?: RuntimeResponse) => void
  ): boolean | undefined {
    const request = decodeRuntimeRequest(message);
    if (Option.isNone(request)) {
      return;
    }
    runtime.runFork(
      answer(request.value, sender).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(saveError(failureMessage(cause)))
        ),
        Effect.withSpan("background.message", {
          attributes: { "teak.message_type": request.value.type },
        }),
        Effect.flatMap((response) => Effect.sync(() => sendResponse(response)))
      )
    );
    return true;
  }
});
