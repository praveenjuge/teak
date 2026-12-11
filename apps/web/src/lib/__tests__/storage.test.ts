import { afterEach, describe, expect, test } from "bun:test";
import { Option } from "effect";
import {
  Flag,
  readNow,
  removeNow,
  storedKey,
  Text,
  writeNow,
} from "../storage";

const memoryStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    removeItem: (key: string) => values.delete(key),
    setItem: (key: string, value: string) => values.set(key, value),
    values,
  };
};

const useWindow = (value: unknown) =>
  Object.defineProperty(globalThis, "window", { configurable: true, value });

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
});

describe("browser storage keys", () => {
  test("a flag is kept as 1 or 0 and read back", () => {
    const storage = memoryStorage();
    useWindow({ localStorage: storage });
    const flag = storedKey("local", "teak:flag", Flag);
    expect(readNow(flag)).toEqual(Option.none());
    expect(writeNow(flag, true)).toBe(true);
    expect(storage.values.get("teak:flag")).toBe("1");
    expect(readNow(flag)).toEqual(Option.some(true));
    storage.values.set("teak:flag", "anything else");
    expect(readNow(flag)).toEqual(Option.some(false));
  });

  test("session keys live in sessionStorage and can be removed", () => {
    const storage = memoryStorage();
    useWindow({ sessionStorage: storage });
    const key = storedKey("session", "teak:pending", Text);
    writeNow(key, "share-1");
    expect(storage.values.get("teak:pending")).toBe("share-1");
    expect(removeNow(key)).toBe(true);
    expect(readNow(key)).toEqual(Option.none());
  });

  test("storage that throws on access reads empty and refuses writes", () => {
    useWindow(
      Object.defineProperty({}, "localStorage", {
        get: () => {
          throw new Error("SecurityError");
        },
      })
    );
    const key = storedKey("local", "teak:blocked", Text);
    expect(readNow(key)).toEqual(Option.none());
    expect(writeNow(key, "lost")).toBe(false);
  });

  test("no window (the server's render) reads empty", () => {
    expect(readNow(storedKey("local", "teak:none", Text))).toEqual(
      Option.none()
    );
  });
});
