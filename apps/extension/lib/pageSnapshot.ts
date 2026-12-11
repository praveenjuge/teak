import { PAGE_SNAPSHOT_MAX_BYTES } from "@teak/shared/pageArchive";
import { Data, Effect } from "effect";
import type { TeakEffectClient } from "teak-sdk/effect";
import { browser } from "wxt/browser";
import { browserCall } from "./browserCall";

export interface PageSnapshot {
  gzip: Uint8Array<ArrayBuffer>;
  url: string;
}

export const PAGE_SNAPSHOT_TIMEOUT_MS = 3000;
export const PAGE_SNAPSHOT_UPLOAD_TIMEOUT_MS = 10_000;
const MAX_HTML_CHARACTERS = 60 * 1024 * 1024;

/**
 * Runs inside the page, so it must stand alone: no imports, no closures.
 * Clones the rendered document, copies each form control's live state into
 * the clone except for anything secret (passwords, hidden inputs, one-time
 * codes and payment cards), drops scripts, and names the page with
 * `<base href>` so its relative URLs still resolve.
 */
export function serializeRenderedPage(): { html: string; url: string } {
  const SECRET_AUTOCOMPLETE =
    /^(?:current-password|new-password|one-time-code|cc-.+)$/u;
  const isSecret = (control: Element): boolean => {
    const type = (control.getAttribute("type") ?? "").toLowerCase();
    if (
      control.tagName === "INPUT" &&
      (type === "password" || type === "hidden")
    ) {
      return true;
    }
    return (control.getAttribute("autocomplete") ?? "")
      .toLowerCase()
      .split(/\s+/u)
      .some((token) => SECRET_AUTOCOMPLETE.test(token));
  };

  const source = document.documentElement;
  const clone = source.cloneNode(true) as HTMLElement;
  const live = source.querySelectorAll("input, textarea, select");
  const copies = clone.querySelectorAll("input, textarea, select");
  live.forEach((control, index) => {
    const copy = copies[index];
    if (!copy || copy.tagName !== control.tagName) {
      return;
    }
    const secret = isSecret(control) || isSecret(copy);
    if (control instanceof HTMLInputElement) {
      const type = control.type.toLowerCase();
      if (type === "checkbox" || type === "radio") {
        if (control.checked) {
          copy.setAttribute("checked", "");
        } else {
          copy.removeAttribute("checked");
        }
      } else if (secret || type === "file") {
        copy.removeAttribute("value");
      } else {
        copy.setAttribute("value", control.value);
      }
      return;
    }
    if (control instanceof HTMLTextAreaElement) {
      copy.textContent = secret ? "" : control.value;
      return;
    }
    if (control instanceof HTMLSelectElement) {
      const options = copy.querySelectorAll("option");
      Array.from(control.options).forEach((option, optionIndex) => {
        const target = options[optionIndex];
        if (secret || !option.selected) {
          target?.removeAttribute("selected");
        } else {
          target?.setAttribute("selected", "");
        }
      });
    }
  });
  for (const node of Array.from(
    clone.querySelectorAll("script, noscript, template")
  )) {
    node.remove();
  }

  let head = clone.querySelector("head");
  if (!head) {
    head = document.createElement("head");
    clone.insertBefore(head, clone.firstChild);
  }
  const pageBase = document.querySelector(
    "base[href]"
  ) as HTMLBaseElement | null;
  const cloneBase = clone.querySelector("base[href]");
  if (pageBase && cloneBase) {
    cloneBase.setAttribute("href", pageBase.href);
  } else {
    const base = document.createElement("base");
    base.setAttribute("href", location.href);
    head.prepend(base);
  }

  const doctype = document.doctype ? `<!doctype ${document.doctype.name}>` : "";
  return { html: `${doctype}${clone.outerHTML}`, url: location.href };
}

/** The page could not be gzipped. */
class GzipFailed extends Data.TaggedError("GzipFailed")<{
  readonly cause: unknown;
}> {}

export const gzipText = (
  text: string
): Effect.Effect<Uint8Array<ArrayBuffer>, GzipFailed> =>
  Effect.tryPromise({
    try: () =>
      new Response(
        new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))
      ).arrayBuffer(),
    catch: (cause) => new GzipFailed({ cause }),
  }).pipe(Effect.map((buffer) => new Uint8Array(buffer)));

type ExecuteScript = (injection: {
  func: typeof serializeRenderedPage;
  target: { tabId: number };
}) => Promise<Array<{ result?: unknown }>>;

export interface CapturePageSnapshotDependencies {
  executeScript?: ExecuteScript;
  /**
   * The link being saved: a tab that moved on to another page before the
   * script ran gives no snapshot, so no card keeps another page's copy.
   */
  expectedUrl?: string;
  timeoutMs?: number;
}

const isSerializedPage = (
  value: unknown
): value is { html: string; url: string } =>
  Boolean(
    value &&
      typeof value === "object" &&
      typeof (value as { html?: unknown }).html === "string" &&
      typeof (value as { url?: unknown }).url === "string"
  );

/**
 * The page a tab shows, serialized and gzipped, for a link's saved copy;
 * null when it can't be read, is too big, or takes too long.
 */
export const capturePageSnapshot = (
  tabId: number,
  dependencies: CapturePageSnapshotDependencies = {}
): Effect.Effect<PageSnapshot | null> => {
  const executeScript: ExecuteScript =
    dependencies.executeScript ??
    ((injection) =>
      browser.scripting.executeScript(injection) as Promise<
        Array<{ result?: unknown }>
      >);
  return Effect.gen(function* () {
    const [first] = yield* browserCall("scripting.executeScript", () =>
      executeScript({ func: serializeRenderedPage, target: { tabId } })
    );
    const page = first?.result;
    if (
      !isSerializedPage(page) ||
      page.html.length > MAX_HTML_CHARACTERS ||
      (dependencies.expectedUrl !== undefined &&
        page.url !== dependencies.expectedUrl)
    ) {
      return null;
    }
    const gzip = yield* gzipText(page.html);
    return gzip.byteLength > PAGE_SNAPSHOT_MAX_BYTES
      ? null
      : { gzip, url: page.url };
  }).pipe(
    Effect.timeoutOrElse({
      duration: dependencies.timeoutMs ?? PAGE_SNAPSHOT_TIMEOUT_MS,
      orElse: () => Effect.succeed(null),
    }),
    Effect.orElseSucceed(() => null),
    Effect.withSpan("pageSnapshot.capture")
  );
};

export interface UploadPageSnapshotDependencies {
  client: TeakEffectClient;
  timeoutMs?: number;
}

/**
 * Uploads the page the browser showed, for a link's saved copy, and returns
 * its key; null when it can't be done in time. A save never waits on it:
 * the timeout interrupts the upload, which cancels its requests.
 */
export const uploadPageSnapshot = (
  snapshot: PageSnapshot,
  {
    client,
    timeoutMs = PAGE_SNAPSHOT_UPLOAD_TIMEOUT_MS,
  }: UploadPageSnapshotDependencies
): Effect.Effect<string | null> =>
  Effect.gen(function* () {
    const prepared = yield* client.pageSnapshots.createUpload({
      bytes: snapshot.gzip.byteLength,
    });
    yield* client.uploads.putFile(
      prepared.uploadUrl,
      snapshot.gzip,
      "application/gzip"
    );
    return prepared.fileKey;
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () => Effect.succeed(null),
    }),
    Effect.catch((error) =>
      Effect.as(
        Effect.logWarning("Teak: page snapshot upload failed", error),
        null
      )
    ),
    Effect.withSpan("pageSnapshot.upload")
  );
