import { describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The real hooks, over a fake app API that answers no reads.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const render = (node: ReactNode) =>
  renderToStaticMarkup(<transport.Provider>{node}</transport.Provider>);

mock.module("sonner", () => ({
  toast: { error: mock(), loading: mock(() => "toast-id"), success: mock() },
}));

const { ExportPanel } = await import("../ExportPanel");

const noopHandlers = {
  onCancelExport: mock(() => Promise.resolve()),
  onDownloadExport: mock(() => Promise.resolve()),
  onStartExport: mock(() => Promise.resolve()),
};

const readyState = {
  job: {
    id: "job_ready",
    status: "ready" as const,
    cardCount: 42,
    filesIncluded: 40,
    filesOmitted: 2,
    artifactBytes: 5 * 1024 * 1024,
    createdAt: 100,
    updatedAt: 200,
    completedAt: 200,
    expiresAt: 1_900_000_000_000,
    downloadAvailable: true,
  },
  canStartNew: false,
  quotaResetMs: 3 * 24 * 60 * 60 * 1000,
};

const activeState = {
  job: {
    id: "job_active",
    status: "running" as const,
    createdAt: 100,
    updatedAt: 150,
    downloadAvailable: false,
  },
  canStartNew: false,
  quotaResetMs: 0,
};

const idleState = {
  job: null,
  canStartNew: true,
  quotaResetMs: 0,
};

describe("ExportPanel", () => {
  test("renders the start state with a Start export button", () => {
    const markup = render(
      <ExportPanel
        exportState={idleState}
        isLoading={false}
        {...noopHandlers}
      />
    );
    expect(markup).toContain("Start export");
    expect(markup).not.toContain("Download archive");
  });

  test("renders a quota-blocked countdown when a new export is not allowed", () => {
    const markup = render(
      <ExportPanel
        exportState={{
          job: null,
          canStartNew: false,
          quotaResetMs: 2 * 24 * 60 * 60 * 1000,
        }}
        isLoading={false}
        {...noopHandlers}
      />
    );
    expect(markup).toContain("Available in");
    expect(markup).not.toContain(">Start export");
  });

  test("renders the active state with a Cancel button and spinner", () => {
    const markup = render(
      <ExportPanel
        exportState={activeState}
        isLoading={false}
        {...noopHandlers}
      />
    );
    expect(markup).toContain("Preparing your export");
    expect(markup).toContain("Cancel export");
    expect(markup).toContain('aria-label="Loading"');
  });

  test("shows a live snapshot count while snapshotting", () => {
    const markup = render(
      <ExportPanel
        exportState={{
          job: {
            id: "job_snap",
            status: "running" as const,
            stage: "snapshotting" as const,
            processedCount: 240,
            createdAt: 100,
            updatedAt: 150,
            downloadAvailable: false,
          },
          canStartNew: false,
          quotaResetMs: 0,
        }}
        isLoading={false}
        {...noopHandlers}
      />
    );
    expect(markup).toContain("Snapshotting");
    expect(markup).toContain("240 cards");
  });

  test("renders the ready state with download and counts", () => {
    const markup = render(
      <ExportPanel
        exportState={readyState}
        isLoading={false}
        {...noopHandlers}
      />
    );
    expect(markup).toContain("Your export is ready");
    expect(markup).toContain("Download archive");
    expect(markup).toContain("42 cards");
    expect(markup).toContain("2 files unavailable");
  });

  test("renders a failed state and offers a retry", () => {
    const failedState = {
      job: {
        id: "job_failed",
        status: "failed" as const,
        failureClass: "archive_failed",
        createdAt: 100,
        updatedAt: 200,
        downloadAvailable: false,
      },
      canStartNew: true,
      quotaResetMs: 0,
    };
    const markup = render(
      <ExportPanel
        exportState={failedState}
        isLoading={false}
        {...noopHandlers}
      />
    );
    expect(markup).toContain("You can try again");
    expect(markup).toContain("Start export");
  });

  test("shows a spinner while loading", () => {
    const markup = render(
      <ExportPanel exportState={undefined} isLoading={true} {...noopHandlers} />
    );
    expect(markup).toContain('aria-label="Loading"');
    expect(markup).not.toContain("Start export");
  });
});
