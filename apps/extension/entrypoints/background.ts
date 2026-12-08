import { API_IDEMPOTENCY_KEY_TTL_MS } from "@teak/shared/constants";
import { type Browser, browser } from "wxt/browser";
import { openActionPopup } from "../lib/actionPopup";
import { APP_URL } from "../lib/appUrl";
import { getCaptureOwner } from "../lib/captureOwner";
import {
  createDraftKeeper,
  createPatchQueue,
  loadSaveDetails,
} from "../lib/cardDetails";
import { isCardId, isPatchCardPayload } from "../lib/cardPatch";
import {
  assetSaveFor,
  pickSelectedText,
  savesLinkInstead,
} from "../lib/contextMenuContent";
import { createContextMenuBuilder } from "../lib/contextMenus";
import { inlineLabels } from "../lib/inlineLabels";
import { createBackgroundLocale } from "../lib/locale";
import {
  beginOAuthSignIn,
  getOAuthState,
  initializeAuth,
  signOutOAuth,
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
import {
  getPendingSave,
  listPendingSaveIds,
  type PendingSave,
  pendingSaveStore,
  removePendingSave,
  storePendingSave,
  updatePendingSave,
  waitingSaveIds,
} from "../lib/pendingSaves";
import { toContextMenuStatus } from "../lib/popupStatus";
import { isPrivateSession } from "../lib/privateSession";
import { clearRecentTags, rememberTags } from "../lib/recentTags";
import { apiRequestsInLastMinute } from "../lib/requestBudget";
import { isRestrictedUrl, restrictedUrlMessage } from "../lib/restrictedUrl";
import {
  createSavedPageCheck,
  type SavedPageCheck,
} from "../lib/savedPageCheck";
import { downloadAssetFile, saveFileToTeak } from "../lib/saveFileToTeak";
import { createSaveShortcut, SAVE_PAGE_COMMAND } from "../lib/saveShortcut";
import { saveToTeak } from "../lib/saveToTeak";
import { captureExtensionEvent, reportUncaughtErrors } from "../lib/telemetry";
import { cardLimitTitle, repaintTitle, setTabBadge } from "../lib/toolbarBadge";
import type { ContextMenuAction } from "../types/contextMenu";
import {
  type AuthStateResponse,
  type CardPatchResponse,
  type InlineLabelsResponse,
  MESSAGE_TYPES,
  type PatchCardPayload,
  SAVE_DETAILS_PORT,
  type SaveAssetRequest,
  type SaveContentRequest,
  type SaveDetailsResponse,
  type SavePostRequest,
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

const runningSaves = new Map<string, Promise<TeakSaveResponse>>();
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
const RETRY_SAFE_WINDOW_MS = API_IDEMPOTENCY_KEY_TTL_MS - 60 * 60 * 1000;

function runPendingSave(
  pending: PendingSave,
  interactive: boolean,
  /** Only the first run of a save has the page; it isn't stored with it. */
  pageSnapshot: PageSnapshot | null = null
): Promise<TeakSaveResponse> {
  let save = pending;
  const existing = runningSaves.get(save.id);
  if (existing) {
    return existing;
  }
  const operation = (async () => {
    const capture = async (): Promise<TeakSaveResponse> => {
      if (
        save.firstAttemptAt &&
        Date.now() - save.firstAttemptAt >= RETRY_SAFE_WINDOW_MS
      ) {
        return buildSaveError(
          "This save is too old to retry safely. Check your library before discarding it and saving again.",
          "RETRY_EXPIRED"
        );
      }
      const state = await getOAuthState();
      if (!(state.authenticated && state.user)) {
        return { status: "unauthenticated" };
      }
      if (save.ownerId && save.ownerId !== state.user.id) {
        return buildSaveError(
          "Sign in to the original account to finish this pending save.",
          "ACCOUNT_MISMATCH"
        );
      }
      if (!(save.ownerId && save.firstAttemptAt)) {
        save.ownerId ??= state.user.id;
        save.firstAttemptAt ??= Date.now();
        await updatePendingSave(save);
        // Firefox can't read a stored file through a Blob read before its
        // record was rewritten, so read the record again.
        save = (await getPendingSave(save.id)) ?? save;
      }
      const ownerId = save.ownerId;
      const client = teakClient({ ownerId });
      if (save.kind === "content") {
        const contentSave = save;
        return saveToTeak(
          { ...contentSave.input, idempotencyKey: contentSave.id },
          {
            onPageSnapshotUploaded: async (pageSnapshotKey) => {
              contentSave.input.pageSnapshotKey = pageSnapshotKey;
              await updatePendingSave(contentSave);
            },
            pageSnapshot,
            client,
          }
        );
      }
      const keepsFile = pendingSaveStore().retainsFiles;
      if (save.kind === "asset") {
        const file = await downloadAssetFile(save.assetUrl);
        if (save.link && savesLinkInstead(file)) {
          return saveToTeak(
            {
              content: save.assetUrl,
              idempotencyKey: save.id,
              source: "context-menu",
            },
            { client }
          );
        }
        if ("status" in file) {
          return file;
        }
        save = {
          id: save.id,
          createdAt: save.createdAt,
          firstAttemptAt: save.firstAttemptAt,
          ownerId: save.ownerId,
          kind: "file",
          input: file,
        };
        if (keepsFile) {
          await updatePendingSave(save);
        }
      }
      const fileSave = save;
      return saveFileToTeak(
        { ...fileSave.input, idempotencyKey: fileSave.id },
        {
          client,
          onUploaded: async (uploaded) => {
            fileSave.input.uploaded = uploaded;
            if (keepsFile) {
              await updatePendingSave(fileSave);
            }
          },
        }
      );
    };
    let result = await capture();
    if (result.status === "unauthenticated" && interactive) {
      await beginOAuthSignIn();
      result = await capture();
    }
    const permanentCodes = [
      "EMPTY_CONTENT",
      "UNSUPPORTED_HOST",
      "UNSAFE_ASSET_URL",
      "UNSUPPORTED_TYPE",
      "FILE_TOO_LARGE",
      "INVALID_FILE_NAME",
      "INVALID_INPUT",
      "CONTENT_TOO_LARGE",
    ];
    if (result.status === "saved") {
      await captureExtensionEvent("extension_card_saved", {
        via:
          save.kind === "content" && save.input.source === "shortcut"
            ? "shortcut"
            : save.kind,
      });
    }
    if (
      (result.status === "saved" || result.status === "duplicate") &&
      save.kind === "content"
    ) {
      await savedPages
        ?.markSaved(save.input.content, save.ownerId)
        .catch(() => undefined);
      // The shortcut paints its own "Saved to Teak".
      if (save.input.source !== "shortcut") {
        refreshActiveTabs();
      }
    }
    if (
      result.status === "saved" ||
      result.status === "duplicate" ||
      (result.status === "error" &&
        permanentCodes.includes(result.code ?? "")) ||
      (pending.kind === "file" && !pendingSaveStore().retainsFiles)
    ) {
      await removePendingSave(save.id);
    }
    return result;
  })().finally(() => runningSaves.delete(save.id));
  runningSaves.set(save.id, operation);
  return operation;
}

async function queueSave(
  input:
    | { kind: "content"; input: Parameters<typeof saveToTeak>[0] }
    | { kind: "asset"; assetUrl: string; link?: true },
  {
    interactive = true,
    pageSnapshot = null,
  }: { interactive?: boolean; pageSnapshot?: PageSnapshot | null } = {}
) {
  const save: PendingSave = {
    ...input,
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    ownerId: await getCaptureOwner(),
  };
  await storePendingSave(save);
  return runPendingSave(save, interactive, pageSnapshot);
}

async function snapshotTabPage(
  tabId: number,
  url: string
): Promise<PageSnapshot | null> {
  try {
    const tab = await browser.tabs.get(tabId);
    if (!tab.url || tab.url !== url || isRestrictedUrl(tab.url)) {
      return null;
    }
    return await capturePageSnapshot(tabId, { expectedUrl: url });
  } catch {
    return null;
  }
}

async function resumePendingSaves(): Promise<TeakSaveResponse | undefined> {
  let failure: TeakSaveResponse | undefined;
  for (const id of await listPendingSaveIds()) {
    const save = await getPendingSave(id);
    if (!save) {
      continue;
    }
    const result = await runPendingSave(save, false);
    if (result.status === "saved" || result.status === "duplicate") {
      continue;
    }
    failure ??= result;
    if (result.status === "unauthenticated") {
      break;
    }
  }
  return failure;
}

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

const listWaitingSaveIds = async () =>
  waitingSaveIds(await listPendingSaveIds(), runningSaves);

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

const buildSaveError = (message: string, code?: string): TeakSaveResponse => ({
  status: "error",
  message,
  code,
});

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

const isRuntimeRequest = (message: unknown): message is TeakRuntimeRequest => {
  if (!message || typeof message !== "object") {
    return false;
  }
  const { type, payload } = message as { type?: unknown; payload?: unknown };
  if (
    [
      MESSAGE_TYPES.GET_AUTH_STATE,
      MESSAGE_TYPES.GET_INLINE_LABELS,
      MESSAGE_TYPES.SIGN_IN,
      MESSAGE_TYPES.SIGN_OUT,
      MESSAGE_TYPES.RETRY_PENDING,
      MESSAGE_TYPES.DISCARD_PENDING,
    ].some((value) => value === type)
  ) {
    return true;
  }
  if (!payload || typeof payload !== "object") {
    return false;
  }
  const value = payload as Record<string, unknown>;
  const boundedString = (
    candidate: unknown,
    limit: number
  ): candidate is string =>
    typeof candidate === "string" &&
    candidate.length > 0 &&
    candidate.length <= limit;
  switch (type) {
    case MESSAGE_TYPES.SAVE_FILE:
      return (
        boundedString(value.id, 128) &&
        (!("file" in value) || value.file instanceof File)
      );
    case MESSAGE_TYPES.SAVE_CONTENT:
      return (
        boundedString(value.content, 512 * 1024) &&
        ["popup-auto-save", "context-menu"].includes(String(value.source)) &&
        (value.tabId === undefined ||
          (Number.isSafeInteger(value.tabId) && Number(value.tabId) >= 0))
      );
    case MESSAGE_TYPES.SAVE_ASSET:
      return boundedString(value.assetUrl, 8192);
    case MESSAGE_TYPES.SAVE_POST:
      return (
        boundedString(value.permalink, 8192) &&
        boundedString(value.platform, 64) &&
        boundedString(value.postKey, 8192)
      );
    case MESSAGE_TYPES.PATCH_CARD:
      return isPatchCardPayload(value);
    case MESSAGE_TYPES.LOAD_SAVE_DETAILS:
      return isCardId(value.cardId) && typeof value.alreadySaved === "boolean";
    default:
      return false;
  }
};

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
  void initializeAuth()
    .then(resumePendingSaves)
    .catch(() => undefined);
  browser.runtime.onStartup.addListener(createContextMenus);
  browser.runtime.onInstalled.addListener(createContextMenus);

  browser.contextMenus.onClicked.addListener(handleContextMenuClick);
  browser.runtime.onMessage.addListener(handleRuntimeMessage);
  browser.runtime.onConnect.addListener(handleSaveDetailsPort);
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
            pageSnapshot: await snapshotTabPage(tabId, url),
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

  function handleSaveDetailsPort(port: Browser.runtime.Port) {
    if (
      port.name !== SAVE_DETAILS_PORT ||
      port.sender?.id !== browser.runtime.id ||
      !isPopupPage(port.sender?.url)
    ) {
      port.disconnect();
      return;
    }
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
                  ? await snapshotTabPage(tab.id, content)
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

  function handleRuntimeMessage(
    message: unknown,
    sender: Browser.runtime.MessageSender,
    sendResponse: (
      response?:
        | AuthStateResponse
        | CardPatchResponse
        | InlineLabelsResponse
        | SaveDetailsResponse
        | TeakSaveResponse
    ) => void
  ): boolean | undefined {
    if (!isRuntimeRequest(message)) {
      return;
    }
    const trustedPopup =
      sender.id === browser.runtime.id && isPopupPage(sender.url);
    const ownPage =
      sender.id === browser.runtime.id &&
      Boolean(sender.tab?.id) &&
      Boolean(
        sender.url?.startsWith("https://") || sender.url?.startsWith("http://")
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
      sendResponse(
        buildSaveError("This action is only available in the Teak popup.")
      );
      return;
    }

    if (message.type === MESSAGE_TYPES.GET_INLINE_LABELS) {
      void locale
        .ready()
        .then((strings) =>
          sendResponse({ labels: inlineLabels(strings.inline) })
        );
      return true;
    }

    void (async () => {
      try {
        await initializeAuth();
        if (
          message.type === MESSAGE_TYPES.RETRY_PENDING ||
          message.type === MESSAGE_TYPES.DISCARD_PENDING
        ) {
          if (message.type === MESSAGE_TYPES.RETRY_PENDING) {
            if (!(await getOAuthState()).authenticated) {
              await beginOAuthSignIn();
            }
            const failure = await resumePendingSaves();
            if (failure) {
              sendResponse(
                failure.status === "error"
                  ? failure
                  : buildSaveError("Sign in to finish your pending saves.")
              );
              return;
            }
          } else {
            for (const id of await listWaitingSaveIds()) {
              await removePendingSave(id);
            }
          }
          sendResponse({
            ...(await getOAuthState()),
            pendingCount: (await listWaitingSaveIds()).length,
          });
          return;
        }
        if (
          message.type === MESSAGE_TYPES.SIGN_IN ||
          message.type === MESSAGE_TYPES.SIGN_OUT ||
          message.type === MESSAGE_TYPES.SAVE_FILE
        ) {
          if (!trustedPopup) {
            sendResponse(
              buildSaveError("This action is only available in the Teak popup.")
            );
            return;
          }
          if (message.type === MESSAGE_TYPES.SAVE_FILE) {
            const { id } = message.payload;
            if ("file" in message.payload) {
              const { file } = message.payload;
              await storePendingSave({
                id,
                createdAt: Date.now(),
                ownerId: await getCaptureOwner(),
                kind: "file",
                input: {
                  bytes: file,
                  fileName: file.name,
                  mimeType: file.type,
                  source: "popup-file",
                },
              });
            }
            const save = await getPendingSave(id);
            if (save?.kind !== "file") {
              throw new Error("Pending file not found.");
            }
            if (!save.ownerId) {
              save.ownerId = await getCaptureOwner();
              await updatePendingSave(save);
            }
            sendResponse(await runPendingSave(save, true));
            return;
          }
          if (message.type === MESSAGE_TYPES.SIGN_OUT) {
            await signOutOAuth();
            await clearRecentTags();
            const tabs = await browser.tabs.query({});
            await savedPages?.clear(
              tabs.flatMap((tab) => (tab.id === undefined ? [] : [tab.id]))
            );
          } else {
            await beginOAuthSignIn();
            await resumePendingSaves();
            refreshActiveTabs();
          }
          sendResponse({
            ...(await getOAuthState()),
            pendingCount: (await listWaitingSaveIds()).length,
          });
          return;
        }
        if (message.type === MESSAGE_TYPES.GET_AUTH_STATE) {
          const state = await getOAuthState();
          sendResponse(
            trustedPopup
              ? {
                  ...state,
                  pendingCount: (await listWaitingSaveIds()).length,
                  ...(isPrivateSession() ? { privateSession: true } : {}),
                }
              : { authenticated: state.authenticated }
          );
          return;
        }

        if (message.type === MESSAGE_TYPES.PATCH_CARD) {
          sendResponse(await patchCard(message.payload));
          return;
        }

        if (message.type === MESSAGE_TYPES.LOAD_SAVE_DETAILS) {
          sendResponse(await loadSaveDetails(message.payload));
          return;
        }

        if (message.type === MESSAGE_TYPES.SAVE_CONTENT) {
          const saveRequest = message as SaveContentRequest;
          const { content, source, tabId } = saveRequest.payload;
          const result = await queueSave(
            { kind: "content", input: { content, source } },
            {
              pageSnapshot:
                source === "popup-auto-save" && tabId !== undefined
                  ? await snapshotTabPage(tabId, content)
                  : null,
            }
          );
          if (result.status === "unauthenticated") {
            void openActionPopup();
          }
          sendResponse(result);
          return;
        }

        if (message.type === MESSAGE_TYPES.SAVE_ASSET) {
          const saveRequest = message as SaveAssetRequest;
          const result = await queueSave({
            kind: "asset",
            assetUrl: saveRequest.payload.assetUrl,
          });
          if (result.status === "unauthenticated") {
            void openActionPopup();
          }
          sendResponse(result);
          return;
        }

        if (message.type === MESSAGE_TYPES.SAVE_POST) {
          const postRequest = message as SavePostRequest;
          const senderUrl = sender.tab?.url;
          const platformRule = getInlineSavePlatformRule(
            postRequest.payload.platform
          );

          if (!(senderUrl && isInlineSaveHostAllowed(senderUrl))) {
            sendResponse(
              buildSaveError(
                "Inline save is only supported on supported feed pages.",
                "UNSUPPORTED_HOST"
              )
            );
            return;
          }

          if (
            !(
              senderUrl &&
              isInlineSavePermalinkAllowed(
                postRequest.payload.platform,
                senderUrl,
                postRequest.payload.permalink
              )
            )
          ) {
            sendResponse(
              buildSaveError(
                "Invalid inline save permalink.",
                "UNSUPPORTED_HOST"
              )
            );
            return;
          }

          const senderHost = getNormalizedHost(senderUrl);
          const permalinkHost = getNormalizedHost(
            postRequest.payload.permalink
          );
          if (
            platformRule.permalinkPolicy === "same-host" &&
            (!(senderHost && permalinkHost) || senderHost !== permalinkHost)
          ) {
            sendResponse(
              buildSaveError(
                "Post host does not match current page host.",
                "UNSUPPORTED_HOST"
              )
            );
            return;
          }

          const result = await queueSave({
            kind: "content",
            input: {
              content: postRequest.payload.permalink,
              enforceAllowedHosts: platformRule.permalinkPolicy === "same-host",
              source: "inline-post",
            },
          });
          if (result.status === "unauthenticated") {
            void openActionPopup();
          }
          sendResponse(result);
        }
      } catch (error) {
        const messageText =
          error instanceof Error ? error.message : "Unexpected save failure";
        sendResponse(buildSaveError(messageText));
      }
    })();

    return true;
  }

  void createContextMenus();
});
