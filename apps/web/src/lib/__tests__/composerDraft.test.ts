import { afterEach, describe, expect, test } from "bun:test";
import {
  composerDraftKey,
  readComposerDraft,
  storeComposerDraft,
} from "../composerDraft";

const memoryStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    values,
  };
};

const brokenStorage = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  removeItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
};

// The draft reads `window.localStorage`; each test puts its own there.
const useStorage = (storage: unknown) => {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: storage === null ? undefined : { localStorage: storage },
  });
};

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
});

describe("composer draft", () => {
  test("keeps a draft per account and reads it back", () => {
    const storage = memoryStorage();
    useStorage(storage);
    expect(storeComposerDraft("user_a", "Half a thought")).toBe(true);
    expect(storeComposerDraft("user_b", "Another account")).toBe(true);
    expect(readComposerDraft("user_a")).toBe("Half a thought");
    expect(readComposerDraft("user_b")).toBe("Another account");
    expect(storage.values.get(composerDraftKey("user_a"))).toBe(
      "Half a thought"
    );
  });

  test("an emptied draft is cleared, not kept as blank text", () => {
    const storage = memoryStorage();
    useStorage(storage);
    storeComposerDraft("user_a", "Saved soon");
    expect(storeComposerDraft("user_a", "  \n")).toBe(true);
    expect(storage.values.has(composerDraftKey("user_a"))).toBe(false);
    expect(readComposerDraft("user_a")).toBe("");
  });

  test("blocked or full storage reads empty and says the draft wasn't kept", () => {
    useStorage(brokenStorage);
    expect(readComposerDraft("user_a")).toBe("");
    expect(storeComposerDraft("user_a", "Too big to keep")).toBe(false);
    useStorage(null);
    expect(storeComposerDraft("user_a", "No storage")).toBe(false);
    expect(readComposerDraft("user_a")).toBe("");
  });
});
