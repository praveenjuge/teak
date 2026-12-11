import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Effect, type Layer, ManagedRuntime } from "effect";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  type PendingSave,
  PendingSaves,
  storePendingSave,
  waitingSaveIds,
} from "../../lib/pendingSaves";
import { installChromeStorage } from "../helpers/chromeStorage";

const save = (id: string): PendingSave => ({
  id,
  createdAt: 1,
  kind: "content",
  input: { content: `https://example.com/${id}`, source: "context-menu" },
});
const fileSave = (id: string): PendingSave => ({
  id,
  createdAt: 1,
  kind: "file",
  input: { bytes: new Blob(["x"]), fileName: "x.txt", source: "popup-file" },
});

/** A fresh runtime stands in for a woken worker or a reopened popup. */
const boot = (layer: Layer.Layer<PendingSaves, unknown>) => {
  const runtime = ManagedRuntime.make(layer);
  const run = <A, E>(effect: Effect.Effect<A, E, PendingSaves>) =>
    runtime.runPromise(effect);
  const store = <A, E>(
    use: (store: PendingSaves["Service"]) => Effect.Effect<A, E>
  ) => run(PendingSaves.use(use));
  return { run, store, dispose: () => runtime.dispose() };
};

describe("waitingSaveIds", () => {
  test("does not count a save that is still running as pending", () => {
    expect(waitingSaveIds(["in-flight"], new Set(["in-flight"]))).toEqual([]);
  });

  test("keeps saves that stopped without finishing", () => {
    expect(
      waitingSaveIds(["failed", "in-flight", "offline"], new Set(["in-flight"]))
    ).toEqual(["failed", "offline"]);
  });
});

describe("IndexedDB", () => {
  beforeEach(() => {
    installChromeStorage();
    globalThis.indexedDB = new IDBFactory();
    globalThis.IDBKeyRange = IDBKeyRange;
  });

  test("a save and its file outlive a restart of the background", async () => {
    const first = boot(PendingSaves.layerIndexedDb);
    await first.run(storePendingSave(save("a")));
    await first.run(storePendingSave(fileSave("f")));
    await first.store((store) =>
      store.put({ ...save("a"), firstAttemptAt: 5 })
    );
    await first.dispose();

    const woken = boot(PendingSaves.layerIndexedDb);
    expect(await woken.store((store) => store.ids)).toEqual(["a", "f"]);
    expect(await woken.store((store) => store.get("a"))).toMatchObject({
      firstAttemptAt: 5,
    });
    const file = await woken.store((store) => store.get("f"));
    expect(file?.kind === "file" && (await file.input.bytes.text())).toBe("x");
    await woken.store((store) => store.remove("a"));
    expect(await woken.store((store) => store.get("a"))).toBeUndefined();
    expect(await woken.store((store) => store.ids)).toEqual(["f"]);
    await woken.dispose();
  });

  test("reads the saves the extension stored before it moved to Effect", async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("teak-pending-saves", 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("saves", { keyPath: "id" });
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const tx = request.result.transaction("saves", "readwrite");
        tx.objectStore("saves").add({
          ...save("old"),
          ownerId: "user_1",
          firstAttemptAt: 2,
        });
        tx.oncomplete = () => {
          request.result.close();
          resolve();
        };
      };
    });
    const woken = boot(PendingSaves.layerIndexedDb);
    expect(await woken.store((store) => store.get("old"))).toEqual({
      ...save("old"),
      ownerId: "user_1",
      firstAttemptAt: 2,
    });
    await woken.dispose();
  });

  test("still stops at 20 waiting saves", async () => {
    const background = boot(PendingSaves.layerIndexedDb);
    for (let index = 0; index < 20; index += 1) {
      await background.run(storePendingSave(save(String(index))));
    }
    await expect(
      background.run(storePendingSave(save("one-more")))
    ).rejects.toThrow("Finish your pending saves before adding more.");
    expect(await background.store((store) => store.ids)).toHaveLength(20);
    await background.dispose();
  });

  test("tells the popup the queue changed", async () => {
    const items = installChromeStorage();
    const background = boot(PendingSaves.layerIndexedDb);
    await background.run(storePendingSave(save("a")));
    expect(items.get("teakPendingSaveChanged")).toBeNumber();
    await background.dispose();
  });
});

describe("a Firefox private session", () => {
  const originalBrowser = process.env.BROWSER;

  beforeEach(() => {
    process.env.BROWSER = "firefox";
    installChromeStorage({ extension: { inIncognitoContext: true } });
  });
  afterEach(() => {
    process.env.BROWSER = originalBrowser;
  });

  // IndexedDB can't open there: the layer must not touch it.
  test("picks the session store", async () => {
    const background = boot(PendingSaves.layer);
    expect(
      await background.store((store) => Effect.succeed(store.retainsFiles))
    ).toBe(false);
    await background.dispose();
  });

  test("text and asset saves outlive the background page", async () => {
    const first = boot(PendingSaves.layerSession);
    await first.run(storePendingSave(save("a")));
    await first.run(
      storePendingSave({
        ...save("b"),
        kind: "asset",
        assetUrl: "https://example.com/b.png",
      } as PendingSave)
    );
    await first.store((store) =>
      store.put({ ...save("a"), firstAttemptAt: 5 })
    );
    await first.dispose();
    // Firefox unloads an idle background page; a fresh runtime stands in for it.
    const restarted = boot(PendingSaves.layerSession);
    expect(await restarted.store((store) => store.ids)).toEqual(["a", "b"]);
    expect(await restarted.store((store) => store.get("a"))).toMatchObject({
      firstAttemptAt: 5,
    });
    await restarted.store((store) => store.remove("a"));
    expect(await restarted.store((store) => store.ids)).toEqual(["b"]);
    expect(await restarted.store((store) => store.get("a"))).toBeUndefined();
    await restarted.dispose();
  });

  test("a file waits in memory for its own upload only", async () => {
    const first = boot(PendingSaves.layerSession);
    const file = fileSave("file");
    await first.run(storePendingSave(file));
    expect(await first.store((store) => store.get("file"))).toBe(file);
    const restarted = boot(PendingSaves.layerSession);
    expect(await restarted.store((store) => store.ids)).toEqual([]);
    await first.dispose();
    await restarted.dispose();
  });

  test("still stops at 20 waiting saves", async () => {
    const background = boot(PendingSaves.layerSession);
    for (let index = 0; index < 20; index += 1) {
      await background.run(storePendingSave(save(String(index))));
    }
    await expect(
      background.run(storePendingSave(save("one-more")))
    ).rejects.toThrow("Finish your pending saves before adding more.");
    expect(await background.store((store) => store.ids)).toHaveLength(20);
    await background.dispose();
  });
});
