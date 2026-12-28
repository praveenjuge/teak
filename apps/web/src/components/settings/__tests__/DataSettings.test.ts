import { afterAll, afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { V1Result } from "@teak/api/operations";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

const toast = {
  dismiss: mock(),
  error: mock(),
  loading: mock(() => "toast-id"),
  success: mock(),
};
mock.module("@/components/ui/toast", () => ({ toast }));

const { act, openPage, renderHtml, draw } = await import(
  "@/__tests__/helpers/page"
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { dataQueries } = await import("@/lib/queries/data");
const { DataSettings } = await import("../DataSettings");
const { CANCEL_AFTER_START_GUARD_MS } = await import("../ExportSection");

type Export = V1Result<"getLatestExport">;
type Import = V1Result<"getLatestImport">;

const noExport: Export = {
  canStartNew: true,
  job: null,
  nextAvailableAt: null,
};
const exportJob = {
  createdAt: 1,
  downloadUrl: null,
  id: "export_1",
  status: "running" as const,
  updatedAt: 1,
};
const importJob = {
  createdCount: 0,
  failedCount: 0,
  id: "import_1",
  mode: "bookmarks" as const,
  parsedCount: 0,
  phase: "Uploading",
  processedCount: 0,
  reportAvailable: false,
  skippedCount: 0,
  status: "uploading" as const,
  updatedAt: 0,
};

const realFetch = globalThis.fetch;
let root: Page | undefined;
let container: HTMLElement;
let finishUpload: () => void = () => undefined;

const show = Effect.fnUntraced(function* () {
  const view = draw(DataSettings, {});
  container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderHtml(view, transport.client);
  yield* act(() => {
    root = openPage(container, transport.client, view);
  });
  yield* act(transport.settle);
});
const hide = Effect.fnUntraced(function* () {
  yield* act(() => root?.close());
  root = undefined;
  container.remove();
});
const open = (
  latest: { export?: Export; import?: Import["import"] | object } = {}
) => {
  const exported = latest.export ?? noExport;
  const imported = { import: latest.import ?? null };
  transport.seed("getLatestExport", exported);
  transport.seed("getLatestImport", imported);
  transport.client.setQueryData(dataQueries.latestExport().queryKey, exported);
  transport.client.setQueryData(
    dataQueries.latestImport().queryKey,
    imported as never
  );
  return show();
};
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* hide();
      finishUpload();
      yield* Effect.sleep(20);
      transport.reset();
      globalThis.fetch = realFetch;
      for (const said of Object.values(toast)) {
        said.mockClear();
      }
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

const buttons = (label: string) =>
  [...container.querySelectorAll("button")].filter(
    ({ textContent }) => textContent === label
  );
const click = (label: string) =>
  act(() =>
    Effect.gen(function* () {
      const [button] = buttons(label);
      if (!button) {
        throw new Error(`No ${label} in ${container.textContent}`);
      }
      button.click();
      yield* transport.settle();
    })
  );
const wait = (ms: number) =>
  act(() =>
    Effect.gen(function* () {
      yield* Effect.sleep(ms);
      yield* transport.settle();
    })
  );
const choose = (file: File) =>
  act(() =>
    Effect.gen(function* () {
      const input =
        container.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input) {
        throw new Error("No file input");
      }
      Object.defineProperty(input, "files", {
        configurable: true,
        value: [file],
      });
      input.dispatchEvent(new Event("change", { bubbles: true }));
      yield* transport.settle();
    })
  );
const paths = () => transport.calls.map(({ path }) => path);
const bookmarks = () =>
  new File(["example"], "<example>.html", { type: "text/html" });

it.live(
  "the second click of a double-click doesn't cancel the export it started",
  () =>
    Effect.gen(function* () {
      yield* open();
      const running = { ...noExport, canStartNew: false, job: exportJob };
      transport.onCall(() => {
        transport.seed("getLatestExport", running);
        return Effect.succeed(null);
      });
      yield* click("Start export");
      yield* click("Cancel export");
      expect(paths()).toEqual(["startExport"]);
      expect(toast.success).toHaveBeenCalledWith(
        "Export started. We'll prepare your archive in the background.",
        { id: "toast-id" }
      );

      yield* wait(CANCEL_AFTER_START_GUARD_MS + 50);
      yield* click("Cancel export");
      expect(paths()).toEqual(["startExport", "cancelExport"]);
      expect(transport.calls[1]?.args).toEqual({
        params: { exportId: "export_1" },
      });
    })
);

it.live("an export that can't start says so, and can be started again", () =>
  Effect.gen(function* () {
    yield* open();
    transport.onCall(() => Effect.fail(new Error("Fixture outage")));
    yield* click("Start export");
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(buttons("Start export")[0]?.disabled).toBe(false);
  })
);

it.live("a ready export says when the next one can start, and downloads", () =>
  Effect.gen(function* () {
    yield* open({
      export: {
        canStartNew: false,
        job: {
          ...exportJob,
          cardCount: 3,
          downloadUrl: "https://files.example/export.zip",
          status: "ready",
        },
        nextAvailableAt: Date.now() + 3 * 24 * 60 * 60 * 1000,
      },
    });
    expect(container.textContent).toContain("Your export is ready");
    expect(container.textContent).toMatch(/Next export available \w{3}/);

    const followed: string[] = [];
    const follow = mock(function follow(this: HTMLAnchorElement) {
      followed.push(this.href);
    });
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = follow;
    yield* Effect.gen(function* () {
      transport.onCall(() =>
        Effect.succeed({ url: "https://files.example/signed.zip" })
      );
      yield* click("Download archive");
      yield* wait(20);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          HTMLAnchorElement.prototype.click = realClick;
        })
      )
    );
    expect(followed).toEqual(["https://files.example/signed.zip"]);
  })
);

it.live("a spent week counts down to the next export", () =>
  Effect.gen(function* () {
    yield* open({
      export: {
        canStartNew: false,
        job: null,
        nextAvailableAt: Date.now() + 2 * 60 * 60 * 1000,
      },
    });
    const blocked = [...container.querySelectorAll("button")].find(
      ({ textContent }) => textContent?.startsWith("Available in")
    );
    expect(blocked?.disabled).toBe(true);
    expect(blocked?.textContent).toContain("2");
  })
);

it.live(
  "a chosen or dropped file waits for confirmation, and can be chosen again",
  () =>
    Effect.gen(function* () {
      yield* open();
      const file = bookmarks();
      for (let attempt = 0; attempt < 2; attempt++) {
        const input =
          container.querySelector<HTMLInputElement>('input[type="file"]');
        if (!input) {
          throw new Error("No file input");
        }
        const picker = mock(() => undefined);
        input.showPicker = picker;
        yield* click("Choose file");
        expect(picker).toHaveBeenCalledTimes(1);
        yield* choose(file);
        expect(container.textContent).toContain(file.name);
        yield* click("Cancel");
        expect(container.textContent).not.toContain(file.name);
      }
      const drop = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(drop, "dataTransfer", {
        value: { files: [file], types: ["Files"] },
      });
      yield* act(() => {
        buttons("Choose file")[0]?.dispatchEvent(drop);
      });
      expect(drop.defaultPrevented).toBe(true);
      expect(container.textContent).toContain(file.name);
      expect(paths()).toEqual([]);
    })
);

it.live("a file of the wrong kind is refused before anything is sent", () =>
  Effect.gen(function* () {
    yield* open();
    yield* choose(new File(["x"], "photo.png"));
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(buttons("Start import")).toHaveLength(0);
  })
);

/** Answers the import's writes; the part stays unsent until `finishUpload`. */
const uploads = () => {
  const aborted = mock();
  transport.onCall(({ path }) => {
    if (path === "createImport" || path === "resumeImport") {
      transport.seed("getLatestImport", { import: importJob });
      return Effect.succeed({
        id: "import_1",
        partSize: 1024,
        parts: [{ partNumber: 1, url: "https://uploads.example/1" }],
        uploadedParts: [],
      });
    }
    if (path === "completeImport") {
      transport.seed("getLatestImport", {
        import: { ...importJob, phase: "Importing cards", status: "importing" },
      });
    }
    if (path === "cancelImport") {
      transport.seed("getLatestImport", {
        import: { ...importJob, status: "canceled" },
      });
    }
    return Effect.succeed(null);
  });
  globalThis.fetch = mock(
    (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        finishUpload = () =>
          resolve(new Response(null, { headers: { ETag: '"1"' } }));
        init?.signal?.addEventListener("abort", () => {
          aborted();
          reject(new DOMException("Aborted", "AbortError"));
        });
      })
  ) as unknown as typeof fetch;
  return aborted;
};

it.live(
  "an upload carries on while its page is away, then the import runs",
  () =>
    Effect.gen(function* () {
      yield* open();
      uploads();
      yield* choose(bookmarks());
      yield* click("Start import");
      yield* wait(20);
      expect(container.textContent).toContain("0%");
      expect(transport.calls[0]).toMatchObject({
        args: { body: { fileName: "<example>.html", mode: "bookmarks" } },
        path: "createImport",
      });

      yield* hide();
      yield* show();
      expect(container.textContent).toContain("0%");
      expect(container.textContent).not.toContain("Upload interrupted");

      yield* act(() =>
        Effect.gen(function* () {
          finishUpload();
          yield* transport.settle();
        })
      );
      yield* wait(20);
      expect(paths()).toEqual([
        "createImport",
        "recordImportPart",
        "completeImport",
      ]);
      expect(container.textContent).toContain("Importing cards");
      expect(toast.error).not.toHaveBeenCalled();
    })
);

it.live("cancelling stops the upload, then the import", () =>
  Effect.gen(function* () {
    yield* open();
    const aborted = uploads();
    yield* choose(bookmarks());
    yield* click("Start import");
    yield* wait(20);
    yield* click("Cancel import");
    yield* wait(20);
    expect(aborted).toHaveBeenCalledTimes(1);
    expect(paths()).toEqual(["createImport", "cancelImport"]);
    expect(buttons("Choose file")).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
  })
);

it.live("an interrupted upload resumes with the same file", () =>
  Effect.gen(function* () {
    yield* open({ import: importJob });
    expect(container.textContent).toContain("Upload interrupted");
    expect(container.textContent).not.toContain("No imports yet.");
    expect(buttons("Cancel import")).toHaveLength(1);
    uploads();
    yield* choose(bookmarks());
    yield* click("Resume upload");
    yield* wait(20);
    expect(paths()).toEqual(["resumeImport"]);
    yield* act(() =>
      Effect.gen(function* () {
        finishUpload();
        yield* transport.settle();
      })
    );
  })
);

it.live("an import that failed says why and lists what it couldn't save", () =>
  Effect.gen(function* () {
    transport.seed("listImportFailures", {
      items: [{ item: "https://a.example", reason: "Not a web address" }],
    });
    yield* open({
      import: {
        ...importJob,
        failedCount: 1,
        failureClass: "too_many_items",
        phase: "Import failed",
        reportAvailable: true,
        status: "failed",
      },
    });
    expect(container.textContent).toContain("https://a.example");
    expect(container.textContent).toContain("Not a web address");
    expect(buttons("Copy error report")).toHaveLength(1);
  })
);

it.live("a page whose data can't be read offers to try again", () =>
  Effect.gen(function* () {
    transport.seed("getLatestExport", noExport);
    transport.seed("getLatestImport", new Error("Fixture outage"));
    yield* show();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(buttons("Try again")).toHaveLength(1);
  })
);
