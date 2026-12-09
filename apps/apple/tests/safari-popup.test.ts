import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
// apps/apple has no package.json: @teak/scripts, which runs these tests, declares happy-dom.
// biome-ignore lint/correctness/noUndeclaredDependencies: declared by @teak/scripts
import { Window } from "happy-dom";

const resource = (name: string) =>
  readFileSync(
    new URL(`../SafariExtension/Resources/${name}`, import.meta.url),
    "utf8"
  );

const popupSource = resource("popup.js");
const backgroundSource = resource("background.js");
const popupBody =
  resource("popup.html").match(/<body[^>]*>([\s\S]*)<\/body>/)?.[1] ?? "";

const messages: Record<string, { message: string }> = JSON.parse(
  resource("_locales/en/messages.json")
);

type Reply = Record<string, unknown>;
type Replies = Record<string, Reply | ((payload: Reply) => Reply)>;

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

/** Fakes the parts of Safari's `browser` the extension uses, recording what it does. */
function fakeBrowser(replies: Replies, tab: Reply) {
  const sent: Reply[] = [];
  const opened: string[] = [];
  const badges: Record<number, { text?: string; title?: string }> = {};
  const listeners: Record<string, (...args: unknown[]) => unknown> = {};
  const menus: Reply[] = [];
  const listen = (name: string) => ({
    addListener: (fn: (...args: unknown[]) => unknown) => {
      listeners[name] = fn;
    },
  });
  const browser = {
    i18n: {
      getMessage: (name: string) => messages[name]?.message ?? "",
      getUILanguage: () => "en",
    },
    runtime: {
      onInstalled: listen("installed"),
      sendNativeMessage: (host: string, payload: Reply) => {
        expect(host).toBe("com.praveenjuge.teak");
        sent.push(payload);
        const reply = replies[payload.type as string];
        return Promise.resolve(
          typeof reply === "function" ? reply(payload) : (reply ?? {})
        );
      },
    },
    storage: { local: { set: () => Promise.resolve() } },
    tabs: {
      query: () => Promise.resolve([tab]),
      create: ({ url }: { url: string }) => {
        opened.push(url);
        return Promise.resolve({});
      },
      onUpdated: listen("updated"),
    },
    action: {
      setBadgeText: ({ tabId, text }: { tabId: number; text: string }) => {
        badges[tabId] = { ...badges[tabId], text };
        return Promise.resolve();
      },
      setTitle: ({ tabId, title }: { tabId: number; title: string }) => {
        badges[tabId] = { ...badges[tabId], title };
        return Promise.resolve();
      },
    },
    contextMenus: {
      removeAll: () => Promise.resolve(),
      create: (menu: Reply) => menus.push(menu),
      onClicked: listen("menu"),
    },
    commands: { onCommand: listen("command") },
  };
  return { browser, sent, opened, badges, listeners, menus };
}

const TAB = {
  id: 7,
  url: "https://example.com/post",
  title: "A post worth keeping",
};

async function popup(replies: Replies, tab: Reply = TAB) {
  const window = new Window();
  const document = window.document;
  document.body.innerHTML = popupBody;
  const fake = fakeBrowser(replies, tab);
  new Function("document", "window", "browser", popupSource)(
    document,
    window,
    fake.browser
  );
  await settle();
  const $ = (id: string) =>
    document.getElementById(id) as unknown as HTMLElement;
  const chips = () =>
    [...document.querySelectorAll(".chip > span")].map(
      (chip) => chip.textContent
    );
  return { ...fake, document, window, $, chips };
}

const signedIn = { getAuthState: { authenticated: true } };

test("asks a signed-out person to sign in, and opens Teak on iPhone", async () => {
  const view = await popup({
    getAuthState: { authenticated: false },
    startSignIn: { status: "open-url", url: "teak://connect" },
  });
  expect(view.document.body.dataset.state).toBe("signed-out");
  expect(view.$("title").textContent).toBe("Sign in to Teak");
  view.$("sign-in").click();
  await settle();
  expect(view.opened).toEqual(["teak://connect"]);
  expect(view.$("title").textContent).toBe("Finish sign in");
});

test("saves the page, shows it with empty tags and note, and marks the toolbar", async () => {
  const view = await popup({
    ...signedIn,
    saveCurrentPage: {
      status: "saved",
      cardId: "c1",
      tags: [],
      notes: "",
      libraryTags: ["design", "books"],
    },
  });
  expect(view.sent).toContainEqual({
    version: 1,
    type: "saveCurrentPage",
    url: "https://example.com/post",
  });
  expect(view.document.body.dataset.state).toBe("saved");
  expect(view.$("saved-title").textContent).toBe("Saved to Teak");
  expect(view.$("page-title").textContent).toBe("A post worth keeping");
  expect(view.$("page-host").textContent).toBe("example.com");
  expect((view.$("tag-input") as HTMLInputElement).placeholder).toBe(
    "Add tags"
  );
  expect(view.badges[7]).toEqual({ text: "✓", title: "Saved to Teak" });
});

test("loads an already saved page's tags and note instead of saving it again", async () => {
  const view = await popup({
    ...signedIn,
    saveCurrentPage: {
      status: "duplicate",
      cardId: "c9",
      tags: ["design"],
      notes: "Read chapter 3",
      libraryTags: [],
    },
  });
  expect(view.document.body.dataset.state).toBe("duplicate");
  expect(view.$("saved-title").textContent).toBe("Already in your Teak");
  expect(view.chips()).toEqual(["design"]);
  expect((view.$("note") as HTMLTextAreaElement).value).toBe("Read chapter 3");
  expect(view.badges[7]).toEqual({ text: "✓", title: "Already in Teak" });
});

test("adds tags with Return, ignores a repeat, and saves the whole list", async () => {
  const view = await popup({
    ...signedIn,
    saveCurrentPage: {
      status: "duplicate",
      cardId: "c9",
      tags: ["Design"],
      notes: "",
    },
    updateCard: { status: "updated" },
  });
  const input = view.$("tag-input") as HTMLInputElement;
  input.focus();
  const press = (value: string) => {
    input.value = value;
    input.dispatchEvent(
      new view.window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
      }) as unknown as Event
    );
  };
  press("  books ");
  press("design");
  await settle();
  expect(view.chips()).toEqual(["Design", "books"]);
  const updates = view.sent.filter((payload) => payload.type === "updateCard");
  expect(updates).toEqual([
    { version: 1, type: "updateCard", cardId: "c9", tags: ["Design", "books"] },
  ]);
});

test("suggests library tags that match what's typed, leaving out ones on the card", async () => {
  const view = await popup({
    ...signedIn,
    saveCurrentPage: {
      status: "saved",
      cardId: "c1",
      tags: ["reading"],
      notes: "",
      libraryTags: ["reading", "design", "books", "web design", "typography"],
    },
    updateCard: { status: "updated" },
  });
  const input = view.$("tag-input") as HTMLInputElement;
  input.focus();
  input.value = "des";
  input.dispatchEvent(new view.window.Event("input") as unknown as Event);
  const options = () =>
    [...view.document.querySelectorAll("#suggestions button")].map(
      (b) => b.textContent
    );
  expect(options()).toEqual(["design", "web design"]);
  (
    view.document.querySelector("#suggestions button") as unknown as HTMLElement
  ).click();
  await settle();
  expect(view.chips()).toEqual(["reading", "design"]);
  expect(view.sent.at(-1)).toEqual({
    version: 1,
    type: "updateCard",
    cardId: "c1",
    tags: ["reading", "design"],
  });
});

test("saves the note when it loses focus, and only when it changed", async () => {
  const view = await popup({
    ...signedIn,
    saveCurrentPage: {
      status: "duplicate",
      cardId: "c9",
      tags: [],
      notes: "Old",
    },
    updateCard: { status: "updated" },
  });
  const note = view.$("note") as HTMLTextAreaElement;
  note.dispatchEvent(new view.window.Event("blur") as unknown as Event);
  note.value = "New thought";
  note.dispatchEvent(new view.window.Event("blur") as unknown as Event);
  await settle();
  const updates = view.sent.filter((payload) => payload.type === "updateCard");
  expect(updates).toEqual([
    { version: 1, type: "updateCard", cardId: "c9", notes: "New thought" },
  ]);
  expect(view.$("note-saved").textContent).toBe("✓ Saved");
});

test("a failed change shows why, and Retry sends the same change again", async () => {
  let attempts = 0;
  const view = await popup({
    ...signedIn,
    saveCurrentPage: { status: "saved", cardId: "c1", tags: [], notes: "" },
    updateCard: () => {
      attempts += 1;
      return attempts === 1 ? { status: "error" } : { status: "updated" };
    },
  });
  const note = view.$("note") as HTMLTextAreaElement;
  note.value = "Keep this";
  note.dispatchEvent(new view.window.Event("blur") as unknown as Event);
  await settle();
  expect(view.document.body.classList.contains("has-detail-error")).toBe(true);
  expect(view.$("detail-error").textContent).toBe("Couldn't save the note.");
  view.$("detail-retry").click();
  await settle();
  expect(view.document.body.classList.contains("has-detail-error")).toBe(false);
  expect(view.sent.filter((p) => p.type === "updateCard")).toHaveLength(2);
});

test("refuses pages that aren't regular websites", async () => {
  const view = await popup(signedIn, { id: 7, url: "about:blank" });
  expect(view.document.body.dataset.state).toBe("invalid");
  expect(view.sent.some((payload) => payload.type === "saveCurrentPage")).toBe(
    false
  );
});

test("shows native errors as plain text", async () => {
  const notice = "Couldn't save. <img src=x onerror=alert(1)>";
  const view = await popup({
    ...signedIn,
    saveCurrentPage: { status: "error", message: notice },
  });
  expect(view.$("title").textContent).toBe("Save failed");
  expect(view.$("message").textContent).toBe(notice);
  expect(view.document.querySelector("img[src=x]")).toBeNull();
});

// MARK: Right-click items and the shortcut

function background(replies: Replies, tab: Reply = TAB) {
  const fake = fakeBrowser(replies, tab);
  new Function("browser", backgroundSource)(fake.browser);
  return fake;
}

test("adds Save Page, Save Link and Save Text in the browser's language", async () => {
  const fake = background({});
  fake.listeners.installed();
  await settle();
  expect(fake.menus).toEqual([
    { id: "save-page", title: "Save Page to Teak", contexts: ["page"] },
    { id: "save-link", title: "Save Link to Teak", contexts: ["link"] },
    { id: "save-text", title: "Save Text to Teak", contexts: ["selection"] },
  ]);
});

test("Save Link saves the link, not the page it's on", async () => {
  const fake = background({
    saveCurrentPage: { status: "saved", cardId: "c2" },
  });
  fake.listeners.menu(
    { menuItemId: "save-link", linkUrl: "https://other.example/a" },
    TAB
  );
  await settle();
  expect(fake.sent).toEqual([
    { version: 1, type: "saveCurrentPage", url: "https://other.example/a" },
  ]);
});

test("Save Text sends the selection with the page it came from", async () => {
  const fake = background({ saveText: { status: "saved", cardId: "c3" } });
  fake.listeners.menu(
    { menuItemId: "save-text", selectionText: "A good line" },
    TAB
  );
  await settle();
  expect(fake.sent).toEqual([
    {
      version: 1,
      type: "saveText",
      text: "A good line",
      url: TAB.url,
      title: TAB.title,
    },
  ]);
  expect(fake.badges[7]).toEqual({ text: "✓", title: "Saved to Teak" });
});

test("the shortcut saves the page and leaves ✓ on the toolbar icon", async () => {
  const fake = background({
    saveCurrentPage: { status: "duplicate", cardId: "c9" },
  });
  await fake.listeners.command("save-page", TAB);
  expect(fake.sent).toEqual([
    { version: 1, type: "saveCurrentPage", url: TAB.url },
  ]);
  expect(fake.badges[7]).toEqual({ text: "✓", title: "Already in Teak" });
});

test("a signed-out shortcut shows ! and asks to sign in", async () => {
  const fake = background({ saveCurrentPage: { status: "unauthenticated" } });
  void fake.listeners.command("save-page", TAB);
  await settle();
  expect(fake.badges[7]).toEqual({
    text: "!",
    title: "Sign in to Teak to save this page.",
  });
});

test("a new page in the tab clears the ✓", async () => {
  const fake = background({});
  fake.badges[7] = { text: "✓", title: "Saved to Teak" };
  fake.listeners.updated(7, { status: "loading" });
  await settle();
  expect(fake.badges[7]).toEqual({ text: "", title: "Save to Teak" });
});
