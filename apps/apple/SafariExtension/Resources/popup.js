const $ = (id) => document.getElementById(id);
const title = $("title");
const message = $("message");
const signInButton = $("sign-in");
const retryButton = $("retry");
const signOutButton = $("sign-out");
const openTeakButton = $("open-teak");
const savedTitle = $("saved-title");
const pageTitle = $("page-title");
const pageHost = $("page-host");
const thumb = $("thumb");
const chips = $("chips");
const tagInput = $("tag-input");
const suggestionList = $("suggestions");
const note = $("note");
const noteSaved = $("note-saved");
const detailError = $("detail-error");
const detailRetry = $("detail-retry");

const SUGGESTION_COUNT = 5;
const MAX_TAGS = 50;
const MAX_TAG_LENGTH = 64;
const NOTE_SAVED_MS = 1000;

// The popup can't know the account's language before sign-in, so it follows the
// browser's: every label comes from `_locales` (generated from packages/i18n).
const t = (name) => browser.i18n.getMessage(name) || name;

/**
 * The saved card: what Teak has, and what the person has typed since.
 * `failed` holds the change that failed, so Retry sends it again.
 */
const emptyCard = () => ({
  failed: undefined,
  id: "",
  libraryTags: [],
  savedNotes: "",
  savedTags: [],
  tags: [],
});
let card = emptyCard();

const setState = (state, nextTitle, nextMessage) => {
  document.body.dataset.state = state;
  title.textContent = nextTitle;
  message.textContent = nextMessage;
};

const sendNative = async (payload) => {
  const response = await browser.runtime.sendNativeMessage(
    "com.praveenjuge.teak",
    { version: 1, ...payload }
  );
  if (!response || typeof response !== "object") {
    throw new Error(t("invalidResponse"));
  }
  return response;
};

const getActiveTab = async () => {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  return tabs[0] ?? {};
};

const isSaveableUrl = (url) => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** A native reply's text: Teak's own `code` in the popup's language, or the backend's `message`. */
const detail = (response, fallback) => {
  const known =
    typeof response.code === "string"
      ? browser.i18n.getMessage(response.code)
      : "";
  if (known) {
    return known;
  }
  return typeof response.message === "string" && response.message.trim()
    ? response.message
    : fallback;
};

const sameTags = (a, b) =>
  a.length === b.length && a.every((tag, index) => tag === b[index]);

const strings = (value) =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

// MARK: The toolbar icon

/** Marks the tab's toolbar icon with ✓ while it shows a page in Teak. */
const markTab = async (tabId, alreadySaved) => {
  if (tabId === undefined) {
    return;
  }
  await Promise.all([
    browser.action.setBadgeText({ tabId, text: "✓" }),
    browser.action.setTitle({
      tabId,
      title: t(alreadySaved ? "toolbarAlreadySaved" : "toolbarSaved"),
    }),
  ]).catch(() => undefined);
};

// MARK: The saved page

const showPage = (tab) => {
  const host = hostOf(tab.url);
  pageTitle.textContent = tab.title?.trim() || host;
  pageHost.textContent = host;
  thumb.textContent = "";
  thumb.dataset.letter = (host[0] || "").toUpperCase();
  if (typeof tab.favIconUrl === "string" && isSaveableUrl(tab.favIconUrl)) {
    const icon = document.createElement("img");
    icon.alt = "";
    icon.src = tab.favIconUrl;
    icon.addEventListener("error", () => icon.remove());
    thumb.append(icon);
  }
};

const renderTags = () => {
  for (const chip of chips.querySelectorAll(".chip")) {
    chip.remove();
  }
  for (const tag of card.tags) {
    const chip = document.createElement("span");
    chip.className = "chip";
    const name = document.createElement("span");
    name.dir = "auto";
    name.textContent = tag;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `${t("removeTag")} ${tag}`);
    remove.addEventListener("click", () => {
      card.tags = card.tags.filter((item) => item !== tag);
      renderTags();
      saveTags();
    });
    chip.append(name, remove);
    chips.insertBefore(chip, tagInput);
  }
  tagInput.placeholder = card.tags.length ? "" : t("addTags");
  renderSuggestions();
};

/** The library's tags that start with what's typed (or contain it), minus ones on the card. */
const suggestions = () => {
  const query = tagInput.value.trim().toLowerCase();
  const taken = new Set(card.tags.map((tag) => tag.toLowerCase()));
  const open = card.libraryTags.filter((tag) => !taken.has(tag.toLowerCase()));
  if (!query) {
    return open.slice(0, SUGGESTION_COUNT);
  }
  const starts = open.filter((tag) => tag.toLowerCase().startsWith(query));
  const contains = open.filter(
    (tag) =>
      !tag.toLowerCase().startsWith(query) && tag.toLowerCase().includes(query)
  );
  return [...starts, ...contains].slice(0, SUGGESTION_COUNT);
};

const renderSuggestions = () => {
  suggestionList.textContent = "";
  if (document.activeElement !== tagInput) {
    return;
  }
  for (const tag of suggestions()) {
    const option = document.createElement("button");
    option.type = "button";
    option.tabIndex = -1;
    option.dir = "auto";
    option.textContent = tag;
    // Keeps focus in the field, so it doesn't blur and save first.
    option.addEventListener("mousedown", (event) => event.preventDefault());
    option.addEventListener("click", () => {
      addTag(tag);
      saveTags();
      tagInput.focus();
    });
    suggestionList.append(option);
  }
};

const addTag = (raw) => {
  const name = raw.trim().slice(0, MAX_TAG_LENGTH);
  tagInput.value = "";
  if (
    !name ||
    card.tags.length >= MAX_TAGS ||
    card.tags.some((tag) => tag.toLowerCase() === name.toLowerCase())
  ) {
    renderSuggestions();
    return;
  }
  card.tags = [...card.tags, name];
  renderTags();
};

const showError = (text) => {
  detailError.textContent = text;
  document.body.classList.toggle("has-detail-error", Boolean(text));
};

/** Sends one change to Teak, keeping it for Retry when it fails. */
const sendChange = async (change) => {
  showError("");
  // Counted as sent right away, so a second Return or blur doesn't send it twice.
  if (change.tags) {
    card.savedTags = change.tags;
  }
  if (change.notes !== undefined) {
    card.savedNotes = change.notes;
  }
  let response;
  try {
    response = await sendNative({
      type: "updateCard",
      cardId: card.id,
      ...change,
    });
  } catch {
    response = { status: "error" };
  }
  if (response.status === "updated") {
    card.failed = undefined;
    if (change.notes !== undefined) {
      noteSaved.textContent = `✓ ${t("noteSaved")}`;
      setTimeout(() => {
        noteSaved.textContent = "";
      }, NOTE_SAVED_MS);
    }
    return;
  }
  card.failed = change;
  if (response.status === "unauthenticated") {
    showError(t("signInMessage"));
    return;
  }
  showError(detail(response, t(change.tags ? "tagsFailed" : "noteFailed")));
};

const saveTags = () => {
  if (card.id && !sameTags(card.tags, card.savedTags)) {
    return sendChange({ tags: card.tags });
  }
};

const saveNote = () => {
  if (card.id && note.value !== card.savedNotes) {
    return sendChange({ notes: note.value });
  }
};

const showSaved = (reply, tab) => {
  const alreadySaved = reply.status === "duplicate";
  const tags = strings(reply.tags);
  card = {
    ...emptyCard(),
    id: typeof reply.cardId === "string" ? reply.cardId : "",
    libraryTags: strings(reply.libraryTags),
    savedNotes: typeof reply.notes === "string" ? reply.notes : "",
    savedTags: tags,
    tags,
  };
  note.value = card.savedNotes;
  showPage(tab);
  renderTags();
  savedTitle.textContent = t(alreadySaved ? "alreadySavedTitle" : "savedTitle");
  setState(alreadySaved ? "duplicate" : "saved", "", "");
  return markTab(tab.id, alreadySaved);
};

// MARK: Flow

const saveCurrentPage = async () => {
  setState("checking", "Teak", t("checkingSession"));

  const authState = await sendNative({ type: "getAuthState" });
  if (authState.status === "error") {
    setState(
      "error",
      t("unableToConnect"),
      detail(authState, t("pleaseTryAgain"))
    );
    return;
  }
  if (authState.authenticated !== true) {
    setState("signed-out", t("signInTitle"), t("signInMessage"));
    return;
  }

  const tab = await getActiveTab();
  const url = tab.url || "";
  if (!isSaveableUrl(url)) {
    setState("invalid", t("cannotSaveTitle"), t("openRegularWebsite"));
    return;
  }

  setState("saving", t("savingTitle"), t("savingMessage"));
  const saveResult = await sendNative({ type: "saveCurrentPage", url });
  if (saveResult.status === "saved" || saveResult.status === "duplicate") {
    await showSaved(saveResult, tab);
  } else if (saveResult.status === "unauthenticated") {
    setState(
      "signed-out",
      t("signInTitle"),
      detail(saveResult, t("signInMessage"))
    );
  } else {
    setState(
      "error",
      t("saveFailedTitle"),
      detail(saveResult, t("saveFailedMessage"))
    );
  }
};

const openLink = async (response) => {
  if (response.status === "open-url" && typeof response.url === "string") {
    // iPhone and iPad: Safari opens Teak from a tab.
    await browser.tabs.create({ url: response.url });
  }
};

const startSignIn = async () => {
  setState("checking", t("openingTeak"), t("completeSignIn"));
  const response = await sendNative({ type: "startSignIn" });
  await openLink(response);
  if (response.status === "opening-app" || response.status === "open-url") {
    setState("checking", t("finishSignInTitle"), t("returnAfterSignIn"));
    return;
  }
  setState(
    "error",
    t("signInFailedTitle"),
    detail(response, t("signInFailedMessage"))
  );
};

const openTeak = async () => {
  const response = await sendNative({ type: "openCard", cardId: card.id });
  await openLink(response);
  window.close();
};

const signOut = async () => {
  setState("checking", t("signingOutTitle"), t("oneMoment"));
  const response = await sendNative({ type: "signOut" });
  if (response.status !== "signed-out") {
    throw new Error(detail(response, t("signOutFailedMessage")));
  }
  setState("signed-out", t("signedOutTitle"), t("signInMessage"));
};

const run = async () => {
  try {
    await saveCurrentPage();
  } catch (error) {
    setState(
      "error",
      t("needsAccessTitle"),
      error instanceof Error ? error.message : t("needsAccessMessage")
    );
  }
};

// MARK: Wiring

if (document.documentElement) {
  document.documentElement.lang = browser.i18n.getUILanguage();
}
message.textContent = t("checkingSafari");
signInButton.textContent = t("signIn");
retryButton.textContent = t("tryAgain");
signOutButton.textContent = t("signOut");
openTeakButton.textContent = t("openTeak");
detailRetry.textContent = t("retry");
tagInput.setAttribute("aria-label", t("tags"));
tagInput.placeholder = t("addTags");
note.setAttribute("aria-label", t("note"));
note.placeholder = t("addNote");

tagInput.addEventListener("focus", renderSuggestions);
tagInput.addEventListener("input", renderSuggestions);
tagInput.addEventListener("blur", () => {
  addTag(tagInput.value);
  renderSuggestions();
  saveTags();
});
tagInput.addEventListener("keydown", (event) => {
  if (event.isComposing) {
    return;
  }
  if (event.key === "Enter" || (event.key === "," && tagInput.value.trim())) {
    event.preventDefault();
    addTag(tagInput.value);
    if (event.key === "Enter") {
      saveTags();
    }
  } else if (event.key === "Backspace" && !tagInput.value && card.tags.length) {
    event.preventDefault();
    card.tags = card.tags.slice(0, -1);
    renderTags();
  }
});
note.addEventListener("blur", () => {
  saveNote();
});
// Retry shows only while a change has failed.
detailRetry.addEventListener("click", () => {
  sendChange(card.failed);
});

signInButton.addEventListener("click", () => {
  startSignIn().catch((error) => {
    setState(
      "error",
      t("signInFailedTitle"),
      error instanceof Error ? error.message : t("tryAgainShort")
    );
  });
});

retryButton.addEventListener("click", () => {
  run();
});

openTeakButton.addEventListener("click", () => {
  openTeak().catch(() => undefined);
});

signOutButton.addEventListener("click", () => {
  signOut().catch((error) => {
    setState(
      "error",
      t("signOutFailedTitle"),
      error instanceof Error ? error.message : t("tryAgainShort")
    );
  });
});

// Safari closes the popup without a blur, so what's typed is sent as it goes.
window.addEventListener("pagehide", () => {
  addTag(tagInput.value);
  saveTags();
  saveNote();
});

run();
