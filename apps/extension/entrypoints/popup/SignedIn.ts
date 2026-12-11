import { MAX_FILE_SIZE } from "@teak/shared/fileFormats";
import { SETTINGS_PATHS } from "@teak/shared/webRoutes";
import { Effect, Layer, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";
import { Menu } from "effect/ui/kit";
import { ArrowUpRight, Ellipsis, LogOut, Upload } from "vadivam";
import { APP_URL } from "../../lib/appUrl";
import { isValidUrl, TAB_READ_DELAY_MS } from "../../lib/autoSave";
import {
  getPopupStatus,
  type PopupStatus,
  previewItem,
  type SavedItem,
  uploadPromptStatus,
} from "../../lib/popupStatus";
import {
  type ContextMenuSaveState,
  RECENT_CONTEXT_MENU_SAVE_MS,
} from "../../types/contextMenu";
import { MESSAGE_TYPES } from "../../types/messages";
import { causeMessage, isErrorAnswer, User } from "./answers";
import { Extension } from "./Extension";
import { PendingSaves, PrivateSessionNotice } from "./PendingSaves";
import { DetailsPlaceholder, SaveDetails } from "./SaveDetails";
import {
  Button,
  buttonVariants,
  I18n,
  Icon,
  SavedItemCard,
  StatusLine,
  StatusView,
  translate,
  Wordmark,
} from "./view";

// ---------------------------------------------------------------------------
// Signed in: the save of the current page, file uploads and the account menu.

const AutoSaveState = Schema.Literals([
  "idle",
  "loading",
  "success",
  "error",
  "invalid-url",
  "duplicate",
]);

const FileUploadState = Schema.Literals([
  "duplicate",
  "error",
  "idle",
  "saving",
  "success",
]);

const ContextMenuSave = Schema.Struct({
  action: Schema.optional(
    Schema.Literals(["save-asset", "save-page", "save-text"])
  ),
  code: Schema.optional(Schema.String),
  content: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  status: Schema.Literals(["idle", "saving", "success", "duplicate", "error"]),
  timestamp: Schema.optional(Schema.Number),
});

const decodeContextMenuSave = Schema.decodeUnknownOption(ContextMenuSave);

const ChosenFile = Schema.Struct({
  kind: Schema.Literal("file"),
  mimeType: Schema.String,
  name: Schema.String,
  size: Schema.Number,
});

const UploadOutcome = Schema.Literals([
  "saved",
  "duplicate",
  "unauthenticated",
  "unreadable",
  "failed",
]);

export const SignedInMessage = UiSchema.TaggedEnum({
  ChangedContextMenu: { recent: Schema.Boolean, state: ContextMenuSave },
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  ClickedUploadFile: {},
  FailedAutoSave: {
    code: Schema.NullOr(Schema.String),
    error: Schema.String,
  },
  FailedSignOut: {},
  FinishedSignOut: {},
  FinishedUpload: {
    code: Schema.NullOr(Schema.String),
    message: Schema.NullOr(Schema.String),
    outcome: UploadOutcome,
  },
  KeptDetailsOpen: {},
  PickedMenuItem: { value: Schema.String },
  ReadTab: {
    favIconUrl: Schema.NullOr(Schema.String),
    tabId: Schema.NullOr(Schema.Number),
    title: Schema.NullOr(Schema.String),
    url: Schema.String,
  },
  SavedTab: { cardId: Schema.String, duplicate: Schema.Boolean },
  SkippedAutoSave: {},
  ToggledMenu: { open: Schema.Boolean },
});

const isRecent = (state: ContextMenuSaveState) =>
  state.timestamp !== undefined &&
  Date.now() - state.timestamp < RECENT_CONTEXT_MENU_SAVE_MS;

/** Reads the last context-menu save, which may still be showing. */
export class ReadContextMenu extends Command.Service<ReadContextMenu>()(
  "teak/extension/popup/ReadContextMenu",
  { success: SignedInMessage }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return () =>
        extension.readLocal("contextMenuSave").pipe(
          Effect.map((stored) => {
            const state = decodeContextMenuSave(stored);
            return state._tag === "Some"
              ? SignedInMessage.ChangedContextMenu({
                  recent: isRecent(state.value),
                  state: state.value,
                })
              : SignedInMessage.SkippedAutoSave();
          })
        );
    })
  );
}

/**
 * Waits for the tab, then reads it. A save from the context menu a moment
 * ago is showing instead, so the popup saves nothing itself.
 */
export class ReadActiveTab extends Command.Service<ReadActiveTab>()(
  "teak/extension/popup/ReadActiveTab",
  { success: SignedInMessage }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return () =>
        Effect.gen(function* () {
          yield* Effect.sleep(TAB_READ_DELAY_MS);
          const menuSave = decodeContextMenuSave(
            yield* extension.readLocal("contextMenuSave")
          );
          if (menuSave._tag === "Some" && isRecent(menuSave.value)) {
            return SignedInMessage.SkippedAutoSave();
          }
          const tab = yield* extension.activeTab;
          if (!tab?.url) {
            return SignedInMessage.FailedAutoSave({
              code: null,
              error: "No active tab found",
            });
          }
          return SignedInMessage.ReadTab({
            favIconUrl: tab.favIconUrl ?? null,
            tabId: tab.id ?? null,
            title: tab.title ?? null,
            url: tab.url,
          });
        });
    })
  );
}

/** Saves the current page's address as a link card. */
export class SaveTab extends Command.Service<SaveTab>()(
  "teak/extension/popup/SaveTab",
  {
    args: { tabId: Schema.NullOr(Schema.Number), url: Schema.String },
    success: SignedInMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return ({ tabId, url }) =>
        extension
          .send({
            payload: {
              content: url,
              source: "popup-auto-save",
              ...(tabId === null ? {} : { tabId }),
            },
            type: MESSAGE_TYPES.SAVE_CONTENT,
          })
          .pipe(
            Effect.match({
              onFailure: ({ cause }) =>
                SignedInMessage.FailedAutoSave({
                  code: null,
                  error: causeMessage(cause) ?? "Failed to get current tab",
                }),
              onSuccess: (answer) => saveTabAnswer(answer),
            })
          );
    })
  );
}

const SaveAnswer = Schema.Union([
  Schema.Struct({
    cardId: Schema.String,
    status: Schema.Literals(["saved", "duplicate"]),
  }),
  Schema.Struct({ status: Schema.Literal("unauthenticated") }),
  Schema.Struct({
    code: Schema.optional(Schema.String),
    message: Schema.String,
    status: Schema.Literal("error"),
  }),
]);
const decodeSaveAnswer = Schema.decodeUnknownOption(SaveAnswer);

const saveTabAnswer = (answer: unknown) => {
  const decoded = decodeSaveAnswer(answer);
  if (decoded._tag === "None") {
    return SignedInMessage.FailedAutoSave({
      code: null,
      error: "Failed to get current tab",
    });
  }
  const result = decoded.value;
  switch (result.status) {
    case "saved":
    case "duplicate":
      return SignedInMessage.SavedTab({
        cardId: result.cardId,
        duplicate: result.status === "duplicate",
      });
    case "unauthenticated":
      return SignedInMessage.FailedAutoSave({
        code: null,
        error: "Please log in to Teak to save links.",
      });
    default:
      return SignedInMessage.FailedAutoSave({
        code: result.code ?? null,
        error: result.message,
      });
  }
};

/**
 * Keeps the chosen file in IndexedDB, so it survives the popup closing, and
 * asks the background to upload it.
 */
export class UploadFile extends Command.Service<UploadFile>()(
  "teak/extension/popup/UploadFile",
  {
    args: { file: Schema.instanceOf(File), ownerId: Schema.String },
    mode: "switch",
    success: SignedInMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return ({ file, ownerId }) =>
        Effect.gen(function* () {
          const id = crypto.randomUUID();
          const kept = yield* extension.keepFile({ file, id, ownerId });
          return yield* extension.send({
            payload: kept ? { id } : { file, id },
            type: MESSAGE_TYPES.SAVE_FILE,
          });
        }).pipe(
          Effect.match({
            onFailure: () =>
              SignedInMessage.FinishedUpload({
                code: null,
                message: null,
                outcome: "unreadable",
              }),
            onSuccess: (answer) => {
              const decoded = decodeSaveAnswer(answer);
              if (decoded._tag === "None") {
                return SignedInMessage.FinishedUpload({
                  code: null,
                  message: null,
                  outcome: "unreadable",
                });
              }
              const result = decoded.value;
              return result.status === "error"
                ? SignedInMessage.FinishedUpload({
                    code: result.code ?? null,
                    message: result.message,
                    outcome: "failed",
                  })
                : SignedInMessage.FinishedUpload({
                    code: null,
                    message: null,
                    outcome: result.status,
                  });
            },
          })
        );
    })
  );
}

/** Firefox: "Upload file" opens the popup in a window of its own. */
export class OpenUploadWindow extends Command.Service<OpenUploadWindow>()(
  "teak/extension/popup/OpenUploadWindow",
  {}
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return () => extension.openUploadWindow;
    })
  );
}

export class SignOut extends Command.Service<SignOut>()(
  "teak/extension/popup/SignOut",
  { success: SignedInMessage }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const extension = yield* Extension;
      return () =>
        extension.send({ type: MESSAGE_TYPES.SIGN_OUT }).pipe(
          Effect.map((answer) =>
            isErrorAnswer(answer)
              ? SignedInMessage.FailedSignOut()
              : SignedInMessage.FinishedSignOut()
          ),
          Effect.orElseSucceed(() => SignedInMessage.FailedSignOut())
        );
    })
  );
}

const SignedInDef = Html.component({
  message: SignedInMessage,
  model: Schema.Struct({
    autoSave: Schema.Struct({
      cardId: Schema.NullOr(Schema.String),
      code: Schema.NullOr(Schema.String),
      error: Schema.NullOr(Schema.String),
      favIconUrl: Schema.NullOr(Schema.String),
      state: AutoSaveState,
      title: Schema.NullOr(Schema.String),
      url: Schema.NullOr(Schema.String),
    }),
    chosenFile: Schema.NullOr(ChosenFile),
    contextMenu: ContextMenuSave,
    detailsTouched: Schema.Boolean,
    fileUpload: Schema.Struct({
      code: Schema.NullOr(Schema.String),
      error: Schema.NullOr(Schema.String),
      fileName: Schema.NullOr(Schema.String),
      state: FileUploadState,
    }),
    menuOpen: Schema.Boolean,
    /** A context-menu save a moment ago shows instead of the page. */
    recentMenuSave: Schema.Boolean,
    signOutError: Schema.NullOr(Schema.String),
  }),
  name: "SignedIn",
  props: Schema.Struct({
    i18n: I18n,
    pendingCount: Schema.Number,
    privateSession: Schema.Boolean,
    uploadWindow: Schema.Boolean,
    uploadsInWindow: Schema.Boolean,
    user: User,
  }),
});

type SignedInModel = typeof SignedInDef.model.Type;
type SignedInProps = typeof SignedInDef.props.Type;

const orUndefined = <A>(value: A | null): A | undefined => value ?? undefined;

/** Where the save stands, what to preview, and which card's details to show. */
const screenOf = (model: SignedInModel, props: SignedInProps) => {
  const statusStrings = translate(props.i18n, "extension.popup.status");
  const isRecentSave = model.recentMenuSave && !props.uploadWindow;
  const { autoSave, fileUpload } = model;
  const status: PopupStatus | null =
    getPopupStatus(
      {
        autoSave: {
          code: orUndefined(autoSave.code),
          error: orUndefined(autoSave.error),
          state: autoSave.state,
          url: orUndefined(autoSave.url),
        },
        contextMenu: isRecentSave ? model.contextMenu : undefined,
        detailsTouched: model.detailsTouched,
        fileUpload: {
          code: orUndefined(fileUpload.code),
          error: orUndefined(fileUpload.error),
          fileName: orUndefined(fileUpload.fileName),
          state: fileUpload.state,
        },
      },
      statusStrings
    ) ?? (props.uploadWindow ? uploadPromptStatus(statusStrings) : null);
  const detailsCardId =
    !isRecentSave &&
    fileUpload.state === "idle" &&
    (autoSave.state === "success" || autoSave.state === "duplicate")
      ? autoSave.cardId
      : null;
  const item: SavedItem | undefined = previewItem({
    autoSave: {
      state: autoSave.state,
      tab: {
        favIconUrl: orUndefined(autoSave.favIconUrl),
        title: orUndefined(autoSave.title),
      },
      url: orUndefined(autoSave.url),
    },
    chosenFile: model.chosenFile ?? undefined,
    fileState: fileUpload.state,
    isRecentSave,
    status,
  });
  return { detailsCardId, item, status };
};

const MENU_POPUP_ID = "teak-account-menu";

const menuItemClass =
  "flex h-8 w-full cursor-default items-center gap-2 rounded-lg px-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent data-highlighted:bg-accent disabled:opacity-50 aria-disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground";

export const SignedInNoDeps = SignedInDef.make({
  init: ($) => {
    const model: SignedInModel = {
      autoSave: {
        cardId: null,
        code: null,
        error: null,
        favIconUrl: null,
        state: "idle",
        title: null,
        url: null,
      },
      chosenFile: null,
      contextMenu: { status: "idle" },
      detailsTouched: false,
      fileUpload: { code: null, error: null, fileName: null, state: "idle" },
      menuOpen: false,
      recentMenuSave: false,
      signOutError: null,
    };
    const step = $.set(model).run(ReadContextMenu.make());
    return $.props.uploadWindow ? step : step.run(ReadActiveTab.make());
  },
  update: ($, message) => {
    const model = $.model;
    const props = $.props;
    const t = translate(props.i18n, "extension.popup");
    const chooseFile = () => {
      if (model.fileUpload.state === "saving") {
        return $.set({ ...model, menuOpen: false });
      }
      const closed = $.set({ ...model, menuOpen: false });
      return props.uploadsInWindow && !props.uploadWindow
        ? closed.run(OpenUploadWindow.make())
        : closed.run(
            HtmlFiles.pick(({ files }) => SignedInMessage.ChoseFiles({ files }))
          );
    };
    const uploadFailed = (error: string, code: string | null = null) =>
      $.set({
        ...model,
        fileUpload: {
          code,
          error,
          fileName: model.fileUpload.fileName,
          state: "error",
        },
      });

    return SignedInMessage.match(message, {
      ChangedContextMenu: ({ recent, state }) =>
        $.set({
          ...model,
          contextMenu: state,
          recentMenuSave: model.recentMenuSave || recent,
        }),
      ChoseFiles: ({ files: [file] }) => {
        if (!file) {
          return model;
        }
        const chosen: SignedInModel = {
          ...model,
          chosenFile: {
            kind: "file",
            mimeType: file.type,
            name: file.name,
            size: file.size,
          },
          fileUpload: {
            code: null,
            error: null,
            fileName: file.name,
            state: "saving",
          },
        };
        if (file.size <= 0 || file.size > MAX_FILE_SIZE) {
          return $.set({
            ...chosen,
            fileUpload: {
              ...chosen.fileUpload,
              error: t("fileInvalid"),
              state: "error",
            },
          });
        }
        return $.set(chosen).run(
          UploadFile.make({ file, ownerId: props.user.id })
        );
      },
      ClickedUploadFile: chooseFile,
      FailedAutoSave: ({ code, error }) =>
        $.set({
          ...model,
          autoSave: { ...model.autoSave, code, error, state: "error" },
        }),
      FailedSignOut: () =>
        $.set({ ...model, signOutError: t("signOutFailed") }),
      FinishedSignOut: () => model,
      FinishedUpload: ({ code, message: text, outcome }) => {
        switch (outcome) {
          case "saved":
          case "duplicate":
            return $.set({
              ...model,
              fileUpload: {
                code: null,
                error: null,
                fileName: model.fileUpload.fileName,
                state: outcome === "saved" ? "success" : "duplicate",
              },
            });
          case "unauthenticated":
            return uploadFailed(t("reconnectForUpload"));
          case "unreadable":
            return uploadFailed(t("fileSaveFailed"));
          default:
            return uploadFailed(text ?? t("fileSaveFailed"), code);
        }
      },
      KeptDetailsOpen: () =>
        model.detailsTouched
          ? model
          : $.set({ ...model, detailsTouched: true }),
      PickedMenuItem: ({ value }) => {
        if (value === "upload") {
          return chooseFile();
        }
        if (value === "sign-out") {
          return $.set({ ...model, menuOpen: false, signOutError: null }).run(
            SignOut.make()
          );
        }
        return $.set({ ...model, menuOpen: false });
      },
      ReadTab: ({ favIconUrl, tabId, title, url }) => {
        const read = {
          ...model.autoSave,
          favIconUrl,
          title,
          url,
        };
        return isValidUrl(url)
          ? $.set({ ...model, autoSave: { ...read, state: "loading" } }).run(
              SaveTab.make({ tabId, url })
            )
          : $.set({ ...model, autoSave: { ...read, state: "invalid-url" } });
      },
      SavedTab: ({ cardId, duplicate }) =>
        $.set({
          ...model,
          autoSave: {
            ...model.autoSave,
            cardId,
            state: duplicate ? "duplicate" : "success",
          },
        }),
      SkippedAutoSave: () => model,
      ToggledMenu: ({ open }) =>
        model.menuOpen === open ? model : $.set({ ...model, menuOpen: open }),
    });
  },
  subscriptions: ({ model, props }) => [
    Subscription.make(
      "contextMenu",
      Stream.unwrap(
        Effect.map(Extension, (extension) => extension.storageChanges)
      ).pipe(
        Stream.map(({ changes }) =>
          decodeContextMenuSave(changes.contextMenuSave?.newValue)
        ),
        Stream.filter((state) => state._tag === "Some"),
        Stream.map(({ value }) =>
          SignedInMessage.ChangedContextMenu({
            recent: isRecent(value),
            state: value,
          })
        )
      )
    ),
    screenOf(model, props).status?.autoClose &&
      Subscription.make(
        "autoClose",
        Stream.fromEffect(
          Effect.sleep("2 seconds").pipe(
            Effect.andThen(
              Effect.flatMap(Extension, (extension) => extension.closeWindow)
            )
          )
        ).pipe(Stream.drain)
      ),
  ],
  view: (h, model) => {
    const props = h.props;
    const t = translate(props.i18n, "extension.popup");
    const { detailsCardId, item, status } = screenOf(model, props);
    const isUploading = model.fileUpload.state === "saving";
    const signingOut = h.isRunning(SignOut);
    const showPlaceholder = item?.kind === "page" && status?.tone === "loading";
    const details = detailsCardId
      ? SaveDetails(h, {
          key: detailsCardId,
          onEmit: { KeptOpen: () => SignedInMessage.KeptDetailsOpen() },
          props: {
            alreadySaved: model.autoSave.state === "duplicate",
            cardId: detailsCardId,
            i18n: props.i18n,
            userId: props.user.id,
          },
        })
      : showPlaceholder && DetailsPlaceholder(h, props.i18n);
    return h.div.class("flex min-h-80 flex-col").children(
      h.header
        .class("flex items-center justify-between py-2.5 pr-2.5 pl-4")
        .children(
          h.a
            .attrs({
              href: APP_URL,
              rel: "noopener noreferrer",
              target: "_blank",
            })
            .children(Wordmark(h, "h-5 w-auto")),
          Menu(h, {
            onEmit: {
              Highlighted: () => undefined,
              Picked: ({ value }) => SignedInMessage.PickedMenuItem({ value }),
              RequestedClose: () =>
                SignedInMessage.ToggledMenu({ open: false }),
              RequestedOpen: () => SignedInMessage.ToggledMenu({ open: true }),
              RequestedQuery: () => undefined,
              Settled: () => undefined,
            },
            props: {
              align: "end",
              id: MENU_POPUP_ID,
              items: [
                { label: t("openTeak"), value: "open" },
                {
                  disabled: isUploading,
                  label: t("uploadFile"),
                  value: "upload",
                },
                {
                  disabled: signingOut,
                  label: t("signOut"),
                  value: "sign-out",
                },
              ],
              modal: false,
              open: model.menuOpen,
              side: "bottom",
              sideOffset: 6,
            },
            view: (menu) =>
              h.div.class("relative").children(
                menu
                  .trigger({
                    element: h.button
                      .attr("aria-label", t("menu"))
                      .class(
                        "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 aria-expanded:bg-accent aria-expanded:text-foreground flex size-8 items-center justify-center rounded-full transition-colors outline-none focus-visible:ring-[3px]"
                      ),
                  })
                  .children(Icon(h, Ellipsis, { class: "size-4" })),
                menu.positioner(h.div.class("z-20")).children(
                  menu
                    .popup(
                      h.div
                        .attr("aria-label", t("menu"))
                        .class(
                          "bg-popover text-popover-foreground w-60 origin-top-right rounded-xl border p-1 shadow-lg shadow-black/5 outline-none transition-[opacity,scale] duration-150 starting:scale-95 starting:opacity-0"
                        )
                    )
                    .children(
                      h.p
                        .attr("title", props.user.email)
                        .class(
                          "text-muted-foreground truncate px-2 pt-1.5 pb-2 text-xs"
                        )
                        .children(props.user.email),
                      menu
                        .linkItem({
                          element: h.a
                            .attrs({
                              href: APP_URL,
                              rel: "noopener noreferrer",
                              target: "_blank",
                            })
                            .class(menuItemClass),
                          value: "open",
                        })
                        .children(Icon(h, ArrowUpRight), t("openTeak")),
                      menu
                        .item({
                          element: h.div.class(menuItemClass),
                          value: "upload",
                        })
                        .children(Icon(h, Upload), t("uploadFile")),
                      menu.separator(h.div.class("bg-border -mx-1 my-1 h-px")),
                      menu
                        .item({
                          element: h.div.class(menuItemClass),
                          value: "sign-out",
                        })
                        .children(Icon(h, LogOut), t("signOut"))
                    )
                )
              ),
          })
        ),
      props.pendingCount > 0
        ? h.div.class("px-4").children(
            PendingSaves(h, {
              props: { count: props.pendingCount, i18n: props.i18n },
            })
          )
        : null,
      h.main
        .class(
          item
            ? "flex flex-1 flex-col justify-center gap-3 px-4 pt-1 pb-5"
            : "flex flex-1 flex-col items-center justify-center gap-5 px-8 py-8"
        )
        .children(
          item && status ? StatusLine(h, status) : null,
          item && status
            ? SavedItemCard(h, {
                busy: status.tone === "loading",
                i18n: props.i18n,
                item,
              }).children(
                details ? h.div.class("border-t").children(details) : null
              )
            : null,
          status && !item
            ? StatusView(h, status).children(
                status.tone === "upgrade"
                  ? h.a
                      .attrs({
                        "data-slot": "button",
                        href: `${APP_URL}${SETTINGS_PATHS.plan}`,
                        rel: "noopener noreferrer",
                        target: "_blank",
                      })
                      .class(buttonVariants({ size: "sm" }))
                      .children(t("upgrade"), Icon(h, ArrowUpRight))
                  : null,
                props.uploadWindow && model.fileUpload.state === "idle"
                  ? Button(h, { size: "sm" })
                      .on("click", SignedInMessage.ClickedUploadFile())
                      .children(Icon(h, Upload), t("uploadFile"))
                  : null
              )
            : null
        ),
      model.signOutError
        ? h.p
            .attr("role", "alert")
            .class("text-destructive px-4 pb-2 text-xs")
            .children(model.signOutError)
        : null,
      props.privateSession
        ? PrivateSessionNotice(h, props.i18n, "px-6 pb-3")
        : null
    );
  },
});

export const SignedIn = SignedInNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      ReadContextMenu.layer,
      ReadActiveTab.layer,
      SaveTab.layer,
      UploadFile.layer,
      OpenUploadWindow.layer,
      SignOut.layer
    )
  )
);
