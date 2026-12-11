import { describe, expect, mock, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

let importQueryResult: unknown = null;
// The real hooks, over a fake app API. A server render reads nothing, so
// the last import and its failures come from the page's seeds.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
mock.module("../../ui/button", () => ({
  Button: ({ children, ...props }: any) =>
    React.createElement("button", { type: "button", ...props }, children),
  buttonVariants: () => "",
}));
// Radix renders a closed Select's options in a portal; list them inline so
// the picker's choices and their order show in the markup.
mock.module("../../ui/select", () => ({
  Select: ({ children }: any) => React.createElement("div", null, children),
  SelectContent: ({ children }: any) =>
    React.createElement("ul", { "data-select-options": "" }, children),
  SelectItem: ({ children, value }: any) =>
    React.createElement("li", { "data-value": value }, children),
  SelectTrigger: ({ children }: any) =>
    React.createElement("button", { type: "button" }, children),
  SelectValue: () => null,
}));
mock.module("../../ui/spinner", () => ({
  Spinner: () => React.createElement("span", { "data-spinner": "" }),
}));
mock.module("@/components/ui/toast", () => ({
  toast: { error: mock(), loading: mock(() => "id"), success: mock() },
}));

const { ImportPanel, importPanelState } = await import("../ImportPanel");
const { sendImportParts } = await import("../importUpload");
const { runUpload } = await import("@/lib/upload/pipeline");
const { Effect } = await import("effect");

/** The upload as the panel runs it, for Promise assertions. */
const putParts = (
  file: File,
  plan: Parameters<typeof sendImportParts>[1],
  onProgress: (percent: number) => void,
  signal: AbortSignal,
  recordPart: (part: unknown) => Promise<unknown>
) =>
  runUpload(
    sendImportParts(file, plan, onProgress, (part) =>
      Effect.tryPromise({ try: () => recordPart(part), catch: (e) => e })
    ),
    signal
  );
const { dataQueries } = await import("@/lib/queries/data");
const { isAbortError } = await import("../../../lib/upload/pipeline");

function renderImportPanel() {
  transport.client.setQueryData(dataQueries.latestImport().queryKey, {
    import: importQueryResult,
  } as never);
  return renderToStaticMarkup(
    <transport.Provider>
      <ImportPanel />
    </transport.Provider>
  );
}

describe("ImportPanel", () => {
  test("offers a resume prompt when a persisted upload was interrupted", () => {
    importQueryResult = {
      id: "job",
      mode: "bookmarks",
      status: "uploading",
      createdCount: 0,
      failedCount: 0,
      reportAvailable: false,
      parsedCount: 0,
      phase: "Uploading",
      processedCount: 0,
      skippedCount: 0,
      updatedAt: 0,
    };
    try {
      const markup = renderImportPanel();
      expect(markup).toContain("Upload interrupted");
      expect(markup).toContain("Resume upload");
      expect(markup).toContain("Cancel import");
      expect(markup).not.toContain("No imports yet.");
    } finally {
      importQueryResult = null;
    }
  });

  test("aborts and drains sibling uploads after the first failure", async () => {
    const originalFetch = globalThis.fetch;
    const siblings: AbortSignal[] = [];
    const uploadFetch = mock(
      (_url: string | URL | Request, init?: RequestInit) => {
        if (String(_url).endsWith("/1")) {
          return Promise.resolve(new Response(null, { status: 500 }));
        }
        if (init?.signal) {
          siblings.push(init.signal);
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
    );
    globalThis.fetch = uploadFetch as typeof fetch;

    try {
      await expect(
        putParts(
          new File([new Uint8Array([1, 2, 3])], "bookmarks.html"),
          {
            jobId: "job",
            partSize: 1,
            parts: [1, 2, 3].map((partNumber) => ({
              partNumber,
              url: `https://uploads.example/${partNumber}`,
            })),
            uploadedParts: [],
          },
          mock(),
          new AbortController().signal,
          mock()
        )
      ).rejects.toThrow("Upload failed with status 500");
      expect(uploadFetch).toHaveBeenCalledTimes(5);
      expect(siblings).toHaveLength(2);
      expect(siblings.every((signal) => signal.aborted)).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("cancelling stops every part in flight and reads as a cancel", async () => {
    const originalFetch = globalThis.fetch;
    const inFlight: AbortSignal[] = [];
    globalThis.fetch = mock(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          if (init?.signal) {
            inFlight.push(init.signal);
          }
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        })
    ) as unknown as typeof fetch;
    const upload = new AbortController();
    const recordPart = mock(() => Promise.resolve(null));

    try {
      const sending = putParts(
        new File([new Uint8Array([1, 2])], "bookmarks.html"),
        {
          jobId: "job",
          partSize: 1,
          parts: [1, 2].map((partNumber) => ({
            partNumber,
            url: `https://uploads.example/${partNumber}`,
          })),
          uploadedParts: [],
        },
        mock(),
        upload.signal,
        recordPart
      );
      await Promise.resolve();
      upload.abort();
      const error = await sending.then(
        () => null,
        (caught: unknown) => caught
      );
      expect(isAbortError(error)).toBe(true);
      expect(inFlight).toHaveLength(2);
      expect(inFlight.every((signal) => signal.aborted)).toBe(true);
      expect(recordPart).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("retries transient multipart upload failures", async () => {
    const originalFetch = globalThis.fetch;
    const uploadFetch = mock()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        new Response(null, { status: 200, headers: { ETag: '"part-1"' } })
      );
    globalThis.fetch = uploadFetch as typeof fetch;
    const onProgress = mock();
    const recordPart = mock(() => Promise.resolve(null));

    try {
      await putParts(
        new File([new Uint8Array([1])], "bookmarks.html"),
        {
          jobId: "job",
          partSize: 1,
          parts: [{ partNumber: 1, url: "https://uploads.example/1" }],
          uploadedParts: [],
        },
        onProgress,
        new AbortController().signal,
        recordPart
      );
      expect(uploadFetch).toHaveBeenCalledTimes(2);
      expect(recordPart).toHaveBeenCalledWith({
        etag: '"part-1"',
        partNumber: 1,
        size: 1,
      });
      expect(onProgress).toHaveBeenCalledWith(0);
      expect(onProgress).toHaveBeenCalledWith(100);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("refuses an uploaded part whose ETag is unreadable, so it is never recorded", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(null, { status: 204 }))
    ) as unknown as typeof fetch;
    const recordPart = mock(() => Promise.resolve(null));

    try {
      await expect(
        putParts(
          new File([new Uint8Array([1])], "bookmarks.html"),
          {
            jobId: "job",
            partSize: 1,
            parts: [{ partNumber: 1, url: "https://uploads.example/1" }],
            uploadedParts: [],
          },
          mock(),
          new AbortController().signal,
          recordPart
        )
      ).rejects.toThrow("Upload part 1 returned no ETag");
      expect(recordPart).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("a resumed upload counts recorded parts and only counts a new part once it is recorded", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock(() =>
      Promise.resolve(
        new Response(null, { status: 200, headers: { ETag: '"part-2"' } })
      )
    ) as unknown as typeof fetch;
    const onProgress = mock();
    const recordPart = mock(() => Promise.reject(new Error("offline")));

    try {
      await expect(
        putParts(
          new File([new Uint8Array([1, 2])], "bookmarks.html"),
          {
            jobId: "job",
            partSize: 1,
            parts: [{ partNumber: 2, url: "https://uploads.example/2" }],
            uploadedParts: [1],
          },
          onProgress,
          new AbortController().signal,
          recordPart
        )
      ).rejects.toThrow("offline");
      expect(onProgress.mock.calls).toEqual([[50]]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("importPanelState", () => {
  const job = (status: string) =>
    ({
      createdCount: 0,
      failedCount: 0,
      id: "job",
      mode: "pocket",
      parsedCount: 0,
      phase: status,
      processedCount: 0,
      reportAvailable: false,
      skippedCount: 0,
      status,
      updatedAt: 0,
    }) as Parameters<typeof importPanelState>[0];
  const pending = {
    file: new File(["x"], "export.csv"),
    mode: "pocket" as const,
  };

  test("rests with no import and nothing chosen", () => {
    expect(importPanelState(null, false, null).kind).toBe("idle");
    expect(importPanelState(job("completed"), false, null).kind).toBe("idle");
  });

  test("an uploading job with no transfer running was interrupted", () => {
    expect(importPanelState(job("uploading"), false, null)).toEqual({
      job: job("uploading"),
      kind: "interrupted",
    });
  });

  test("a chosen file for an interrupted upload resumes it", () => {
    expect(importPanelState(job("uploading"), false, pending)).toEqual({
      kind: "confirming",
      pending,
      resume: true,
    });
    expect(importPanelState(job("failed"), false, pending)).toEqual({
      kind: "confirming",
      pending,
      resume: false,
    });
  });

  test("server phases run whether or not this client is uploading", () => {
    expect(importPanelState(job("parsing"), false, null)).toEqual({
      job: job("parsing"),
      kind: "running",
    });
  });

  test("a new upload shows Uploading, not the last import's failure", () => {
    const state = importPanelState(job("failed"), true, null);
    expect(state.kind).toBe("running");
    expect(state.kind === "running" && state.job.phase).toBe("Uploading");
  });
});
