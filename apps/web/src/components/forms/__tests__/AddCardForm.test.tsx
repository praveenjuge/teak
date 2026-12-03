import { beforeEach, describe, expect, mock, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TestRouter } from "@/__tests__/helpers/router";

const realCardUi = await import("@/components/ui/card");
// The real hooks, over a fake app API. A server render reads nothing, so
// what it shows comes from the page's seeds.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
mock.module("@/components/ui/button", () => ({
  Button: ({ children, type, onClick, disabled, variant, size }: any) =>
    React.createElement(
      "button",
      {
        type: type || "button",
        onClick,
        disabled,
        "data-variant": variant,
        "data-size": size,
      },
      children
    ),
}));

mock.module("@/components/ui/textarea", () => ({
  Textarea: ({ value, onChange, onKeyDown, disabled, placeholder }: any) =>
    React.createElement("textarea", {
      value,
      onChange,
      onKeyDown,
      disabled,
      placeholder,
      "data-testid": "content-textarea",
    }),
}));

mock.module("@/components/text-editor", () => ({
  MarkdownTextEditor: ({ ariaLabel, onChange, value, variant }: any) =>
    React.createElement("textarea", {
      "aria-label": ariaLabel,
      "data-editor-variant": variant,
      onChange,
      value,
    }),
}));

mock.module("@/components/ui/card", () => ({
  ...realCardUi,
  Card: ({ children, className }: any) =>
    React.createElement("div", { className, "data-card": "" }, children),
  CardContent: ({ children }: any) =>
    React.createElement("div", { className: "card-content" }, children),
}));

mock.module("@/components/ui/dialog", () => ({
  Dialog: ({ children }: any) =>
    React.createElement("div", { "data-dialog": "" }, children),
  DialogContent: ({ children }: any) =>
    React.createElement("div", { "data-dialog-content": "" }, children),
  DialogDescription: ({ children }: any) =>
    React.createElement("p", { "data-dialog-description": "" }, children),
  DialogTitle: ({ children }: any) =>
    React.createElement("h3", { "data-dialog-title": "" }, children),
}));

mock.module("@/hooks/useFileUploadCore", () => ({
  useFileUploadCore: () => ({
    uploadFile: mock(() => ({
      success: true,
    })),
  }),
}));

mock.module("sonner", () => ({
  toast: {
    loading: mock(() => "toast-id"),
    success: mock(),
    error: mock(),
  },
}));

const realShared = await import("@teak/convex/shared");
mock.module("@teak/convex/shared", () => ({
  ...realShared,
  CARD_ERROR_CODES: {
    CARD_LIMIT_REACHED: "CARD_LIMIT_REACHED",
    RATE_LIMITED: "RATE_LIMITED",
  },
  MAX_FILE_SIZE: 100 * 1024 * 1024,
  MAX_FILES_PER_UPLOAD: 5,
  CARD_ERROR_MESSAGES: {
    TOO_MANY_FILES: "Too many files",
  },
  resolveTextCardInput: mock((input) => ({
    type: "text",
    content: input.content,
    url: input.url,
  })),
}));

const { QuerySeedsProvider } = await import("@/lib/queryHooks");
const { AddCardForm } = await import("../AddCardForm");
const { ComposerProvider } = await import("../ComposerProvider");

const composer = (cardCreationStatus?: { canCreateCard: boolean }) => (
  <TestRouter>
    <transport.Provider>
      <QuerySeedsProvider
        seeds={
          cardCreationStatus
            ? [
                {
                  name: "auth:getCardCreationStatus",
                  args: {},
                  value: cardCreationStatus,
                },
              ]
            : []
        }
      >
        <ComposerProvider>
          <AddCardForm />
        </ComposerProvider>
      </QuerySeedsProvider>
    </transport.Provider>
  </TestRouter>
);

describe("AddCardForm", () => {
  beforeEach(() => {
    global.crypto = {
      ...global.crypto,
      randomUUID: mock(() => "mock-uuid" as ReturnType<Crypto["randomUUID"]>),
    };
  });

  test("exposes loading and ready card-creation states", () => {
    const loadingMarkup = renderToStaticMarkup(composer());
    expect(loadingMarkup).toContain('data-card-creation-status="loading"');

    expect(renderToStaticMarkup(composer({ canCreateCard: true }))).toContain(
      'data-card-creation-status="ready"'
    );
  });
});
