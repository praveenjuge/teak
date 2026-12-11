import { Effect, Layer, ManagedRuntime, Option } from "effect";
import { type Browser, browser } from "wxt/browser";
import { openActionPopup } from "../lib/actionPopup";
import { APP_URL } from "../lib/appUrl";
import { Auth } from "../lib/auth";
import { getCaptureOwner, teakSite } from "../lib/captureOwner";
import {
  createDraftKeeper,
  createPatchQueue,
  loadSaveDetails,
} from "../lib/cardDetails";
import { assetSaveFor, pickSelectedText } from "../lib/contextMenuContent";
import { createContextMenuBuilder } from "../lib/contextMenus";
import { getPostHogProjectToken } from "../lib/env";
import { inlineLabels } from "../lib/inlineLabels";
import { makeLibraryLive } from "../lib/libraryLive";
import { createBackgroundLocale } from "../lib/locale";
import {
  beginOAuthSignIn,
  currentAccessToken,
  getOAuthState,
  teakClient,
} from "../lib/oauthAuth";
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
import { isRestrictedUrl, restrictedUrlMessage } from "../lib/restrictedUrl";
import { decodeRuntimeRequest } from "../lib/runtimeRequest";
import {
  createSavedPageCheck,
  type SavedPageCheck,
} from "../lib/savedPageCheck";
import {
  type NewSave,
  SaveHooks,
  SaveQueue,
  saveError,
} from "../lib/saveQueue";
import { createSaveShortcut, SAVE_PAGE_COMMAND } from "../lib/saveShortcut";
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

const queuePatch = createPatchQueue();
// WXT imports this file at build time, outside a browser, so anything that
// reads `chrome` is made inside `defineBackground`.
let savedPages: SavedPageCheck | undefined;

async function patchCard(payload: PatchCardPayload) {
  const result = await queuePatch(payload);
  const owner = await getCaptureOwner();
  if (result.status === "updated" && payload.addedTags && owner) {
    await rememberTags(owner, payload.addedTags);
  }
  return result;
}

/** The page as the tab shows it, for a link save; none if the tab moved on. */
const snapshotTabPage = (tabId: number, url: string) =>
  Effect.tryPromise(() => browser.tabs.get(tabId)).pipe(
    Effect.flatMap((tab) =>
      !tab.url || tab.url !== url || isRestrictedUrl(tab.url)
        ? Effect.succeed(null)
        : Effect.tryPromise(() =>
            capturePageSnapshot(tabId, { expectedUrl: url })
          )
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

/** Everything the background's Effect code runs on, built once per wake. */
const makeRuntime = () =>
  ManagedRuntime.make(Layer.mergeAll(tracingLayer, backgroundServices));

const backgroundServices = Layer.suspend(() =>
  Layer.provideMerge(
    SaveQueue.layer,
    Layer.mergeAll(
      PendingSaves.layer,
      Auth.layer,
      Layer.succeed(
        SaveHooks,
        SaveHooks.of({
          onContentSaved: (save) =>
            Effect.gen(function* () {
              const pages = savedPages;
              if (pages) {
                yield* Effect.tryPromise(() =>
                  pages.markSaved(save.input.content, save.ownerId)
                ).pipe(Effect.ignore);
              }
              // The shortcut paints its own "Saved to Teak".
              if (save.input.source !== "shortcut") {
                refreshActiveTabs();
              }
            }),
        })
      )
    )
  )
);
type BackgroundRuntime = ReturnType<typeof makeRuntime>;
function refreshActiveTabs() {
  const check = savedPages?.check;
  if (!check) {
    return;
  }
  void browser.tabs
    .query({ active: true, lastFocusedWindow: true })
    .then((tabs) => Promise.all(tabs.map((tab) => check(tab))))
    .catch(() => undefined);
}

const getNormalizedHost = (urlString: string): string | null => {
  try {
    return new URL(urlString).hostname.toLowerCase();
  } catch {
    return null;
  }
};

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

async function extractContextMenuContent(
  action: ContextMenuAction,
  info: Browser.contextMenus.OnClickData,
  tab: Browser.tabs.Tab
): Promise<string> {
  switch (action) {
    case "save-page": {
      if (!tab.url) {
        throw new Error("Could not access page URL");
      }
      return tab.url;
    }
    case "save-text": {
      if (!tab.id) {
        throw new Error("Could not access page content");
      }

      const results = await browser.scripting
        .executeScript({
          target:
            info.frameId === undefined
              ? { tabId: tab.id }
              : { tabId: tab.id, frameIds: [info.frameId] },
          func: () => window.getSelection()?.toString() ?? "",
        })
        .catch(() => []);
      const content = pickSelectedText(results[0]?.result, info.selectionText);
      if (content) {
        return content;
      }

      if (tab.title?.trim()) {
        return tab.title.trim();
      }

      throw new Error(
        "Could not access page content. Please select text and try again."
      );
    }
    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

export default defineBackground(() => {
  reportUncaughtErrors(self, "background");
  const buildContextMenus = createContextMenuBuilder();
  const locale = createBackgroundLocale({
    onChange: (strings) => {
      void buildContextMenus(strings);
      // The tooltips repaint in the new language.
      void browser.tabs
        .query({ active: true })
        .then((tabs) =>
          Promise.all(
            tabs.map((tab) =>
              tab.id === undefined
                ? undefined
                : repaintTitle(
                    strings.toolbar,
                    tab.id,
                    (tabId) => !savedPages?.isHeld(tabId)
                  )
            )
          )
        )
        .catch(() => undefined);
    },
  });
  const runtime: BackgroundRuntime = makeRuntime();
  const queueSave = (
    save: NewSave,
    options?: { interactive?: boolean; pageSnapshot?: PageSnapshot | null }
  ) =>
    runtime.runPromise(SaveQueue.use((queue) => queue.enqueue(save, options)));
  // A woken worker sends the saves it was shut down in the middle of.
  runtime.runFork(
    Effect.gen(function* () {
      yield* (yield* Auth).initialize;
      yield* (yield* SaveQueue).resume;
    }).pipe(
      Effect.ignore({ log: "Warn" }),
      Effect.withSpan("background.resume")
    )
  );
  browser.runtime.onStartup.addListener(createContextMenus);
  browser.runtime.onInstalled.addListener(createContextMenus);

  browser.contextMenus.onClicked.addListener(handleContextMenuClick);
  browser.runtime.onMessage.addListener(handleRuntimeMessage);
  browser.runtime.onConnect.addListener(handlePort);
  listenToOmnibox();
  listenToTabs();

  function listenToTabs() {
    const checks = createSavedPageCheck({
      owner: getCaptureOwner,
      paint: async (tabId, saved) =>
        setTabBadge(
          (await locale.ready()).toolbar,
          tabId,
          saved ? "saved" : "none"
        ),
      recentRequests: () => apiRequestsInLastMinute(),
      client: () => teakClient({ retries: 0 }),
      storage: browser.storage.session,
    });
    savedPages = checks;
    const saveFromShortcut = createSaveShortcut({
      cardLimitTitle: () => cardLimitTitle(locale.current.popupStatus),
      currentUrl: (tabId) =>
        browser.tabs.get(tabId).then(
          (tab) => tab.url,
          () => undefined
        ),
      hold: checks.hold,
      openPopup: () => openActionPopup(),
      paint: async (tabId, state, title) =>
        setTabBadge((await locale.ready()).toolbar, tabId, state, title),
      refresh: checks.check,
      save: async (url, tabId) =>
        queueSave(
          { kind: "content", input: { content: url, source: "shortcut" } },
          {
            interactive: false,
            pageSnapshot: await Effect.runPromise(snapshotTabPage(tabId, url)),
          }
        ),
      toolbar: () => locale.current.toolbar,
    });
    browser.commands.onCommand.addListener((command, tab) => {
      if (command !== SAVE_PAGE_COMMAND) {
        return;
      }
      void (async () => {
        const target =
          tab ??
          (await browser.tabs.query({ active: true, currentWindow: true }))[0];
        // A woken service worker answers in the account's language.
        await locale.ready();
        await saveFromShortcut(target);
      })().catch(() => undefined);
    });
    browser.tabs.onActivated.addListener(({ tabId }) => {
      void browser.tabs
        .get(tabId)
        .then((tab) => checks.check(tab))
        .catch(() => undefined);
    });
    browser.tabs.onUpdated.addListener((_tabId, change, tab) => {
      if (!(tab.active && (change.status === "complete" || change.url))) {
        return;
      }
      void browser.windows
        .getLastFocused()
        .then((window) =>
          window.id === tab.windowId ? checks.check(tab) : undefined
        )
        .catch(() => undefined);
    });
    browser.tabs.onRemoved.addListener((tabId) => checks.forget(tabId));
    browser.windows.onFocusChanged.addListener((windowId) => {
      if (windowId === browser.windows.WINDOW_ID_NONE) {
        return;
      }
      void browser.tabs
        .query({ active: true, windowId })
        .then((tabs) => Promise.all(tabs.map((tab) => checks.check(tab))))
        .catch(() => undefined);
    });
    refreshActiveTabs();
  }

  function listenToOmnibox() {
    const flavor: OmniboxFlavor =
      import.meta.env.BROWSER === "firefox" ? "firefox" : "chromium";
    let suggest:
      | ((suggestions: Browser.omnibox.SuggestResult[]) => void)
      | undefined;
    let signedOut = false;
    const showDefault = (outcome: OmniboxOutcome) =>
      browser.omnibox.setDefaultSuggestion({
        description: defaultSuggestion(
          signedOut ? { kind: "signedOut" } : outcome,
          flavor,
          locale.current.omnibox
        ),
      });
    const search = createOmniboxSearch({
      search: (text, signal) =>
        searchOmnibox(text, signal, teakClient({ retries: 0 })),
      show: (text, outcome) => {
        signedOut = stillSignedOut(signedOut, outcome);
        showDefault(outcome);
        if (outcome.kind === "results") {
          suggest?.(
            buildSuggestions(outcome.cards, flavor, locale.current.omnibox)
          );
          return;
        }
        const notice = noticeRow(
          signedOut ? { kind: "signedOut" } : outcome,
          text,
          flavor,
          locale.current.omnibox
        );
        suggest?.(notice ? [notice] : []);
      },
    });

    browser.omnibox.onInputStarted.addListener(() => {
      search.reset();
      signedOut = false;
      showDefault({ kind: "short" });
      void locale.ready().then(() => showDefault({ kind: "short" }));
      void getOAuthState()
        .then((state) => {
          if (!state.authenticated) {
            signedOut = true;
            showDefault({ kind: "signedOut" });
          }
        })
        .catch(() => undefined);
    });
    browser.omnibox.onInputChanged.addListener((text, callback) => {
      suggest = callback;
      search.input(text);
    });
    browser.omnibox.onInputCancelled.addListener(() => search.reset());
    browser.omnibox.onInputEntered.addListener((text, disposition) => {
      search.reset();
      suggest = undefined;
      void (async () => {
        const state = await getOAuthState().catch(() => undefined);
        if (state && !state.authenticated) {
          await beginOAuthSignIn().catch(() => undefined);
          return;
        }
        const card = cardUrlFrom(text, APP_URL);
        const url = card ?? searchUrl(APP_URL, text);
        if (disposition === "currentTab") {
          await browser.tabs.update({ url });
        } else {
          await browser.tabs.create({
            url,
            active: disposition === "newForegroundTab",
          });
        }
        await captureExtensionEvent("extension_omnibox_used", {
          result: card ? "card" : "search",
        });
      })();
    });
  }

  // The live socket stays open only while a popup holds a port for it.
  const libraryLive = makeLibraryLive({
    apiBase: teakSite,
    onChange: (change) =>
      Effect.promise(async () => {
        if (change.resync || change.cardIds.length > 0) {
          // A card saved or trashed elsewhere changes what the badge says.
          await savedPages?.dropAnswers().catch(() => undefined);
          refreshActiveTabs();
        }
      }),
    runFork: (effect) => runtime.runFork(effect),
    token: Effect.promise(currentAccessToken),
  });

  function handlePort(port: Browser.runtime.Port) {
    if (
      port.sender?.id !== browser.runtime.id ||
      !isPopupPage(port.sender?.url)
    ) {
      port.disconnect();
      return;
    }
    if (port.name === SAVE_DETAILS_PORT) {
      handleSaveDetailsPort(port);
    } else if (port.name === LIBRARY_LIVE_PORT) {
      const leave = libraryLive.add({
        post: (change) => {
          try {
            port.postMessage(change);
          } catch {
            // The popup closed; its disconnect removes it.
          }
        },
      });
      port.onDisconnect.addListener(leave);
    } else {
      port.disconnect();
    }
  }

  function handleSaveDetailsPort(port: Browser.runtime.Port) {
    const keeper = createDraftKeeper(patchCard);
    port.onMessage.addListener((message) => keeper.update(message));
    port.onDisconnect.addListener(() => {
      void keeper.flush().catch(() => undefined);
    });
  }

  function createContextMenus() {
    return locale.ready().then(buildContextMenus);
  }

  async function handleContextMenuClick(
    info: Browser.contextMenus.OnClickData,
    tab?: Browser.tabs.Tab
  ) {
    if (!tab?.id) {
      return;
    }

    const action = info.menuItemId as ContextMenuAction;
    let errorCode: string | undefined;
    // Firefox opens the popup only while the click is being handled, so it
    // opens now and follows the save through storage. The record is queued
    // first, so the popup reads it instead of saving the page itself.
    void browser.storage.local.set({
      contextMenuSave: { action, timestamp: Date.now(), status: "saving" },
    });
    void openActionPopup();

    try {
      if (isRestrictedUrl(tab.url)) {
        throw new Error(
          restrictedUrlMessage((await locale.ready()).toolbar, tab.url)
        );
      }

      const asset = action === "save-asset" ? assetSaveFor(info) : null;
      let content = asset?.assetUrl ?? "";
      if (action !== "save-asset") {
        content = await extractContextMenuContent(action, info, tab);
      }
      if (!content) {
        throw new Error("Could not access the selected asset URL");
      }

      const saveResult = asset
        ? await queueSave({ kind: "asset", ...asset })
        : await queueSave(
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
                  ? await Effect.runPromise(snapshotTabPage(tab.id, content))
                  : null,
            }
          );
      if (saveResult.status === "unauthenticated") {
        await browser.storage.local.remove("contextMenuSave");
        return;
      }

      const status = toContextMenuStatus(saveResult);
      if (status === "error") {
        errorCode = saveResult.status === "error" ? saveResult.code : undefined;
        throw new Error(buildContextMenuErrorMessage(saveResult));
      }
      await browser.storage.local.set({
        contextMenuSave: { action, timestamp: Date.now(), status },
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Failed to save content";

      await browser.storage.local.set({
        contextMenuSave: {
          action,
          timestamp: Date.now(),
          status: "error",
          error: errorMessage,
          ...(errorCode ? { code: errorCode } : {}),
        },
      });
    }
  }

  type RuntimeResponse =
    | AuthStateResponse
    | CardPatchResponse
    | InlineLabelsResponse
    | SaveDetailsResponse
    | TeakSaveResponse;

  function handleRuntimeMessage(
    message: unknown,
    sender: Browser.runtime.MessageSender,
    sendResponse: (response?: RuntimeResponse) => void
  ): boolean | undefined {
    const request = decodeRuntimeRequest(message);
    if (Option.isNone(request)) {
      return;
    }
    void runtime
      .runPromise(
        answer(request.value, sender).pipe(
          Effect.catchCause((cause) =>
            Effect.succeed(
              saveError(
                Option.match(
                  Option.fromNullishOr(
                    [...cause.reasons].flatMap((reason) =>
                      reason._tag === "Fail" || reason._tag === "Die"
                        ? [
                            reason._tag === "Fail"
                              ? reason.error
                              : reason.defect,
                          ]
                        : []
                    )[0]
                  ),
                  {
                    onNone: () => "Unexpected save failure",
                    onSome: (error) =>
                      error instanceof Error
                        ? error.message
                        : "Unexpected save failure",
                  }
                )
              )
            )
          ),
          Effect.withSpan("background.message", {
            attributes: { "teak.message_type": request.value.type },
          })
        )
      )
      .catch(() => saveError("Unexpected save failure"))
      .then(sendResponse);
    return true;
  }

  /** The background's answer to a popup's or a page's message. */
  function answer(
    message: TeakRuntimeRequest,
    sender: Browser.runtime.MessageSender
  ): Effect.Effect<RuntimeResponse, unknown, SaveQueue | PendingSaves | Auth> {
    return Effect.gen(function* () {
      const trustedPopup =
        sender.id === browser.runtime.id && isPopupPage(sender.url);
      const ownPage =
        sender.id === browser.runtime.id &&
        Boolean(sender.tab?.id) &&
        Boolean(
          sender.url?.startsWith("https://") ||
            sender.url?.startsWith("http://")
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
        const strings = yield* Effect.promise(() => locale.ready());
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
                ? Effect.sync(() => void openActionPopup())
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
                createdAt: Date.now(),
                ownerId: yield* Effect.promise(getCaptureOwner),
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
              save.ownerId = yield* Effect.promise(getCaptureOwner);
              yield* store.put(save);
            }
            return yield* queue.run(save, true);
          }
          if (message.type === MESSAGE_TYPES.SIGN_OUT) {
            yield* auth.signOut;
            yield* Effect.promise(clearRecentTags);
            const tabs = yield* Effect.promise(() => browser.tabs.query({}));
            const pages = savedPages;
            if (pages) {
              yield* Effect.promise(() =>
                pages.clear(
                  tabs.flatMap((tab) => (tab.id === undefined ? [] : [tab.id]))
                )
              );
            }
          } else {
            yield* auth.beginSignIn;
            yield* queue.resume;
            refreshActiveTabs();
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
          return yield* Effect.promise(() => patchCard(payload));
        }
        case MESSAGE_TYPES.LOAD_SAVE_DETAILS: {
          const { payload } = message;
          return yield* Effect.promise(() => loadSaveDetails(payload));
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

  void createContextMenus();
});
