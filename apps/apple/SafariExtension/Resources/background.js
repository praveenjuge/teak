// Right-click items and the keyboard shortcut save without opening the popup, and
// show how it went on the toolbar icon: … while saving, ✓ once the page is in
// Teak, ! for a few seconds when it failed. Safari on iPhone and iPad has no
// extension context menus, so there `browser.contextMenus` is missing and only
// the popup and, on iPad with a keyboard, the shortcut save.

const SAVE_PAGE_COMMAND = "save-page";
const ERROR_BADGE_MS = 4000;
const MENUS = [
  { id: "save-page", title: "savePage", contexts: ["page"] },
  { id: "save-link", title: "saveLink", contexts: ["link"] },
  { id: "save-text", title: "saveText", contexts: ["selection"] },
];

const t = (name) => browser.i18n.getMessage(name) || name;

const sendNative = async (payload) => {
  try {
    const response = await browser.runtime.sendNativeMessage(
      "com.praveenjuge.teak",
      { version: 1, ...payload }
    );
    return response && typeof response === "object"
      ? response
      : { status: "error" };
  } catch {
    return { status: "error" };
  }
};

const paint = (tabId, text, title) =>
  Promise.all([
    browser.action.setBadgeText({ tabId, text }),
    browser.action.setTitle({ tabId, title }),
  ]).catch(() => undefined);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs one save for a tab, painting its toolbar icon as it goes. */
const saveFromTab = async (tab, payload) => {
  const tabId = tab?.id;
  if (tabId === undefined) {
    return;
  }
  await paint(tabId, "…", t("toolbarSaving"));
  const result = await sendNative(payload);
  if (result.status === "saved" || result.status === "duplicate") {
    // Selected text is a card of its own; only a page or link save marks the page.
    const marksPage =
      payload.type === "saveCurrentPage" && payload.url === tab.url;
    if (marksPage) {
      await paint(
        tabId,
        "✓",
        t(
          result.status === "duplicate" ? "toolbarAlreadySaved" : "toolbarSaved"
        )
      );
      return;
    }
    await paint(tabId, "✓", t("toolbarSaved"));
    await wait(ERROR_BADGE_MS);
    await paint(tabId, "", t("actionTitle"));
    return;
  }
  await paint(
    tabId,
    "!",
    result.status === "unauthenticated"
      ? t("toolbarSignIn")
      : t("toolbarSaveFailed")
  );
  await wait(ERROR_BADGE_MS);
  await paint(tabId, "", t("actionTitle"));
};

const isWebUrl = (url) => typeof url === "string" && /^https?:\/\//i.test(url);

const savePage = (tab, url = tab?.url) =>
  isWebUrl(url)
    ? saveFromTab(tab, { type: "saveCurrentPage", url })
    : paint(tab?.id, "!", t("openRegularWebsite")).then(async () => {
        await wait(ERROR_BADGE_MS);
        await paint(tab?.id, "", t("actionTitle"));
      });

const handleMenuClick = (info, tab) => {
  switch (info.menuItemId) {
    case "save-page":
      return savePage(tab, info.pageUrl || tab?.url);
    case "save-link":
      return savePage(tab, info.linkUrl);
    case "save-text":
      return saveFromTab(tab, {
        type: "saveText",
        text: info.selectionText ?? "",
        url: tab?.url,
        title: tab?.title,
      });
    default:
      return;
  }
};

const buildMenus = async () => {
  if (!browser.contextMenus) {
    return;
  }
  await browser.contextMenus.removeAll();
  for (const menu of MENUS) {
    browser.contextMenus.create({
      id: menu.id,
      title: t(menu.title),
      contexts: menu.contexts,
    });
  }
};

browser.runtime.onInstalled.addListener(() => {
  browser.storage.local.set({ installedAt: Date.now() });
  buildMenus().catch(() => undefined);
});

browser.contextMenus?.onClicked.addListener((info, tab) => {
  handleMenuClick(info, tab);
});

browser.commands?.onCommand.addListener(async (command, tab) => {
  if (command !== SAVE_PAGE_COMMAND) {
    return;
  }
  const active =
    tab ?? (await browser.tabs.query({ active: true, currentWindow: true }))[0];
  await savePage(active);
});

// The ✓ belongs to the page that was saved: a new page in the tab clears it.
browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") {
    paint(tabId, "", t("actionTitle"));
  }
});
