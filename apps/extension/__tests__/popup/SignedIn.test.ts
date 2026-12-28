import { describe, expect, test } from "bun:test";
import { englishMessages } from "@teak/shared/i18n";
import { MAX_FILE_SIZE } from "@teak/shared/files/fileFormats";
import { HtmlFiles } from "effect/ui/html";
import { Story } from "effect/ui/testing";
import {
  OpenUploadWindow,
  ReadActiveTab,
  ReadContextMenu,
  SaveTab,
  SignedIn,
  SignedInMessage,
  SignOut,
  UploadFile,
} from "../../entrypoints/popup/SignedIn";

const i18n = { locale: "en", messages: englishMessages } as const;
const t = englishMessages.extension.popup;
const props = {
  i18n,
  pendingCount: 0,
  privateSession: false,
  uploadWindow: false,
  uploadsInWindow: false,
  user: { email: "person@example.com", id: "u1" },
};

const names = (s: { pending: readonly { command: { name: string } }[] }) =>
  s.pending.map(({ command }) => command.name);

const opened = (overrides: Partial<typeof props> = {}) =>
  Story.start(SignedIn, { ...props, ...overrides }).resolve(
    ReadContextMenu,
    SignedInMessage.SkippedAutoSave()
  );

const tab = {
  favIconUrl: "https://example.com/icon.png",
  tabId: 7,
  title: "Example",
  url: "https://example.com/a",
};

describe("SignedIn", () => {
  test("opening saves the current page after reading the tab", () => {
    const s = opened();
    expect(names(s)).toEqual([ReadActiveTab.key]);
    s.resolve(ReadActiveTab, SignedInMessage.ReadTab(tab));
    expect(s.model.autoSave.state).toBe("loading");
    expect(s.model.autoSave.title).toBe("Example");
    expect(s.pending[0]?.command.args).toEqual({
      tabId: 7,
      url: "https://example.com/a",
    });
    s.resolve(
      SaveTab,
      SignedInMessage.SavedTab({ cardId: "c1", duplicate: false })
    );
    expect(s.model.autoSave).toMatchObject({ cardId: "c1", state: "success" });
  });

  test("keeps the id of the card already saved for the page", () => {
    const s = opened()
      .resolve(ReadActiveTab, SignedInMessage.ReadTab(tab))
      .resolve(
        SaveTab,
        SignedInMessage.SavedTab({ cardId: "c2", duplicate: true })
      );
    expect(s.model.autoSave).toMatchObject({
      cardId: "c2",
      state: "duplicate",
    });
  });

  test("a browser page isn't saved", () => {
    const s = opened().resolve(
      ReadActiveTab,
      SignedInMessage.ReadTab({ ...tab, url: "chrome://extensions" })
    );
    expect(s.model.autoSave.state).toBe("invalid-url");
    expect(s.pending).toEqual([]);
  });

  test("the upload window saves no page", () => {
    const s = opened({ uploadWindow: true });
    expect(s.pending).toEqual([]);
  });

  test("a context-menu save a moment ago shows instead", () => {
    const s = Story.start(SignedIn, props).resolve(
      ReadContextMenu,
      SignedInMessage.ChangedContextMenu({
        recent: true,
        state: { status: "saving" },
      })
    );
    expect(s.model.recentMenuSave).toBe(true);
    s.resolve(ReadActiveTab, SignedInMessage.SkippedAutoSave());
    expect(s.model.autoSave.state).toBe("idle");
  });

  test("an empty or too large file is refused before any upload", () => {
    const s = opened().keepPending(ReadActiveTab);
    const big = new File(["x"], "big.bin");
    Object.defineProperty(big, "size", { value: MAX_FILE_SIZE + 1 });
    s.send(SignedInMessage.ChoseFiles({ files: [big] }));
    expect(s.model.fileUpload).toMatchObject({
      error: t.fileInvalid,
      state: "error",
    });
    expect(names(s)).toEqual([ReadActiveTab.key]);
  });

  test("a chosen file uploads and shows how it went", () => {
    const s = opened().keepPending(ReadActiveTab);
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    s.send(SignedInMessage.PickedMenuItem({ value: "upload" })).resolve(
      HtmlFiles.Pick,
      { files: [file], opened: true }
    );
    expect(s.model.fileUpload).toMatchObject({
      fileName: "notes.txt",
      state: "saving",
    });
    expect(s.model.chosenFile).toMatchObject({ name: "notes.txt", size: 5 });
    s.resolve(
      UploadFile,
      SignedInMessage.FinishedUpload({
        code: null,
        message: null,
        outcome: "unauthenticated",
      })
    );
    expect(s.model.fileUpload.error).toBe(t.reconnectForUpload);
  });

  test("Firefox uploads from a window of its own", () => {
    const s = opened({ uploadsInWindow: true }).keepPending(ReadActiveTab);
    s.send(SignedInMessage.PickedMenuItem({ value: "upload" }));
    expect(names(s)).toContain(OpenUploadWindow.key);
    s.resolve(OpenUploadWindow, undefined as never);
  });

  test("a failed sign-out says so", () => {
    const s = opened()
      .keepPending(ReadActiveTab)
      .send(SignedInMessage.PickedMenuItem({ value: "sign-out" }))
      .resolve(SignOut, SignedInMessage.FailedSignOut());
    expect(s.model.signOutError).toBe(t.signOutFailed);
  });
});
