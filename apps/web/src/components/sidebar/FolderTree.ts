import { captureClientException } from "@teak/shared/clientTelemetry";
import { FOLDER_COLORS } from "@teak/shared/folders";
import { APP_BASE_PATH } from "@teak/shared/webRoutes";
import { Effect, Layer, Schema } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { Ellipsis, Folder, FolderPlus, FolderSearch, Plus } from "vadivam";
import { Icon } from "@/components/ui/Icon";
import {
  sidebarGroup,
  sidebarGroupLabel,
  sidebarMenu,
  sidebarMenuItem,
  sidebarMenuSkeleton,
} from "@/components/ui/sidebarParts";
import {
  sidebarMenuActionClass,
  sidebarMenuButtonVariants,
} from "@/components/ui/sidebarStyles";
import { dataOf, errorOf } from "@/lib/appStore/store";
import {
  DeleteFolder,
  DropCardInFolder,
  Folders,
  folderCommands,
  SetFolderColor,
} from "@/lib/folderCommands";
import {
  CARD_DRAG_TYPE,
  FOLDER_ICON_CLASSES,
  type FolderSummary,
  folderPath,
} from "@/lib/folders";
import { I18n, type Translations } from "@/lib/i18n";
import { Navigate, navigationCommands, Preload } from "@/lib/navigation";
import { CloseSidebarDrawer, Sidebar, sidebarCommands } from "@/lib/sidebar";
import { NewFolder } from "./NewFolder";

const Leaving = Schema.Struct({ id: Schema.String, name: Schema.String });
const Message = UiSchema.TaggedEnum({
  Followed: { href: Schema.String },
  /** The pointer or keyboard is on a row: load its page, and name its icon. */
  Approached: {
    href: Schema.NullOr(Schema.String),
    label: Schema.String,
    note: Schema.optional(Schema.String),
    row: Schema.String,
    show: Schema.Boolean,
  },
  ClickedNew: {},
  FinishedNew: { focused: Schema.Boolean },
  Refocused: {},
  ToggledMenu: { id: Schema.String, open: Schema.Boolean },
  PickedEdit: { focusQuery: Schema.Boolean, id: Schema.String },
  PickedColor: {
    color: Schema.NullOr(Schema.Literals(FOLDER_COLORS)),
    id: Schema.String,
  },
  PickedDelete: { id: Schema.String, name: Schema.String },
  ChangedPage: {},
  DraggedOver: { id: Schema.String },
  DraggedOut: { id: Schema.String },
  Dropped: { cardId: Schema.String, id: Schema.String, name: Schema.String },
  Left: {},
  ClickedRetry: {},
});

export const FolderTreeEvent = UiSchema.TaggedEnum({
  /** Open the folder dialog: for a new folder when `id` is null. */
  RequestedDialog: {
    focusQuery: Schema.Boolean,
    id: Schema.NullOr(Schema.String),
  },
});

// The server's answer can't be read again from the cache, so ask for the page.
const Reload = Command.make("folders/Reload", {}, () =>
  Effect.sync(() => {
    window.location.reload();
    return Component.noop;
  })
);

const report = Mount.make(
  "ReportFoldersFailure",
  { args: { error: Schema.Unknown } },
  (_element: HTMLElement, { error }) =>
    Effect.sync(() => {
      captureClientException(error, { "ui.boundary": "sidebar-folders" });
      return Component.noop;
    })
);

const FolderMenu = Component.lazy("FolderMenu", () =>
  Effect.runPromise(
    Effect.map(
      Effect.tryPromise(() => import("./FolderMenu")),
      (module) => module.FolderMenu
    )
  )
);

const Tip = Component.lazy("SidebarTip", () =>
  Effect.runPromise(
    Effect.map(
      Effect.tryPromise(() => import("../shortcuts/shortcutTipView")),
      (module) => module.ShortcutTipView
    )
  )
);

const newButton = Html.ref("NewFolderButton", "button");
const rowId = (id: string) => `sidebar-folder-${id}`;

type H = Html.H<typeof Message.Type>;

const SKELETON_WIDTHS = ["62%", "48%", "70%"];

const skeletonRows = <M>(h: Html.H<M>) =>
  SKELETON_WIDTHS.map((width) => sidebarMenuSkeleton(h, width).key(width));

const failedView = (h: H, i18n: Translations, error: unknown) =>
  sidebarGroup(h, "pt-3 group-data-[collapsible=icon]:hidden").children(
    sidebarGroupLabel(h, i18n.t("sidebar.folders")("title")),
    h.div
      .attr("role", "alert")
      .class("px-2 pt-0.5")
      .onMount(report({ error }))
      .children(
        h.p
          .class(
            "text-sidebar-foreground/55 text-[12px] leading-snug text-balance"
          )
          .children(i18n.t("sidebar.folders")("loadFailed")),
        h.button
          .attr("type", "button")
          .class(
            "bg-sidebar-accent text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-border mt-2 inline-flex h-7 items-center rounded-md px-2.5 text-[12px] font-medium outline-hidden transition-colors focus-visible:ring-2"
          )
          .on("click", Message.ClickedRetry())
          .children(i18n.t("common")("tryAgain"))
      )
  );

/** The folders in the sidebar: open one, drop a card on it, or change it. */
export const FolderTree = Html.component({
  name: "FolderTree",
  props: Schema.Struct({ activeFolderId: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({
    creating: Schema.Boolean,
    drop: Schema.NullOr(Schema.String),
    /** The open folder, deleted once the page has left it. */
    leaving: Schema.NullOr(Leaving),
    menu: Schema.NullOr(Schema.String),
    menuLoaded: Schema.Boolean,
    /** What the icon last pointed at is, while the sidebar shows only icons. */
    tip: Schema.NullOr(
      Schema.Struct({
        label: Schema.String,
        note: Schema.optional(Schema.String),
        open: Schema.Boolean,
        row: Schema.String,
      })
    ),
  }),
  message: Message,
  events: FolderTreeEvent,
  reads: { folders: Folders, i18n: I18n, sidebar: Sidebar },
})
  .make({
    init: () => ({
      creating: false,
      drop: null,
      leaving: null,
      menu: null,
      menuLoaded: false,
      tip: null,
    }),
    onPropsChange: () => Message.ChangedPage(),
    update: {
      Followed: ($, event) => {
        const { tip } = $.model;
        const next = $.evolve({
          menu: null,
          tip: tip && { ...tip, open: false },
        }).run(Navigate.make({ to: event.href }));
        return $.reads.sidebar?.isMobile
          ? next.run(CloseSidebarDrawer.make({}))
          : next;
      },
      Approached: ($, { href, label, note, row, show }) => {
        const { sidebar } = $.reads;
        const next =
          show && sidebar && !(sidebar.open || sidebar.isMobile)
            ? $.evolve({ tip: { label, note, open: true, row } })
            : $.evolve({});
        return href === null ? next : next.run(Preload.make({ to: href }));
      },
      Left: ($) => {
        const { tip } = $.model;
        return tip?.open ? $.evolve({ tip: { ...tip, open: false } }) : $.model;
      },
      ClickedNew: ($) => {
        const { sidebar } = $.reads;
        return sidebar && !(sidebar.open || sidebar.isMobile)
          ? $.emit(
              FolderTreeEvent.RequestedDialog({ focusQuery: false, id: null })
            )
          : $.evolve({ creating: true });
      },
      FinishedNew: ($, { focused }) => {
        const next = $.evolve({ creating: false });
        return focused
          ? next.run(HtmlCommand.focus(newButton, () => Message.Refocused()))
          : next;
      },
      Refocused: ($) => $.model,
      ToggledMenu: ($, { id, open }) => {
        if (open) {
          return $.evolve({ menu: id, menuLoaded: true });
        }
        return $.model.menu === id ? $.evolve({ menu: null }) : $.model;
      },
      PickedEdit: ($, event) => $.emit(FolderTreeEvent.RequestedDialog(event)),
      PickedColor: ($, { color, id }) =>
        $.run(SetFolderColor.make({ color, folderId: id })),
      PickedDelete: ($, { id, name }) =>
        // The folder open on screen is deleted only once the page has left
        // it, so it never shows "Folder not found" on the way out.
        id === $.props.activeFolderId
          ? $.evolve({ leaving: { id, name } }).run(Navigate.make({ to: "/" }))
          : $.run(DeleteFolder.make({ folderId: id, name })),
      ChangedPage: ($) => {
        const { leaving } = $.model;
        return leaving && leaving.id !== $.props.activeFolderId
          ? $.evolve({ leaving: null }).run(
              DeleteFolder.make({ folderId: leaving.id, name: leaving.name })
            )
          : $.model;
      },
      DraggedOver: ($, { id }) => $.evolve({ drop: id }),
      DraggedOut: ($, { id }) =>
        $.model.drop === id ? $.evolve({ drop: null }) : $.model,
      Dropped: ($, { cardId, id, name }) =>
        $.evolve({ drop: null }).run(
          DropCardInFolder.make({ cardId, folderId: id, name })
        ),
      ClickedRetry: ($) => $.run(Reload.make()),
    },
    view: (h, model) => {
      const { i18n, sidebar } = h.reads;
      const t = i18n.t("sidebar.folders");
      const result = h.reads.folders;
      const folders = dataOf(result) as readonly FolderSummary[] | undefined;
      const title = t("title");
      if (
        !folders &&
        AsyncResult.isFailure(result) &&
        !AsyncResult.isWaiting(result)
      ) {
        return failedView(h, i18n, errorOf(result));
      }
      const mobile = sidebar?.isMobile ?? false;
      const collapsed = !(mobile || (sidebar?.open ?? true));
      const newFolder = t("newFolder");

      const folderRow = (folder: FolderSummary) => {
        const { color, id, name } = folder;
        const active = id === h.props.activeFolderId;
        const smart = folder.kind === "smart";
        const count = smart ? 0 : (folder.cardCount ?? 0);
        const href = folderPath(id);
        const approached = (show: boolean) =>
          Message.Approached({
            href,
            label: name,
            note: count > 0 ? count.toLocaleString(i18n.intl) : undefined,
            row: rowId(id),
            show,
          });
        const label = t("moreFor", { name });
        const open = model.menu === id;
        const menuTrigger = () =>
          h.button
            .attrs({
              "aria-expanded": open ? "true" : "false",
              "aria-haspopup": "menu",
              "aria-label": label,
              "data-sidebar": "menu-action",
              "data-slot": "sidebar-menu-action",
              type: "button",
            })
            .class(sidebarMenuActionClass(true))
            .on("click", Message.ToggledMenu({ id, open: true }))
            .on(
              "keydown",
              ({ key }) =>
                key === "ArrowDown" || key === "ArrowUp"
                  ? Message.ToggledMenu({ id, open: true })
                  : undefined,
              { preventDefault: true }
            )
            .children(Icon(h, Ellipsis));
        const item = sidebarMenuItem(h).on(
          "contextmenu",
          Message.ToggledMenu({ id, open: true }),
          { preventDefault: true }
        );
        return (
          smart
            ? item
            : item
                .dropTarget({ accepts: [CARD_DRAG_TYPE], dropEffect: "copy" })
                .on("dragenter", Message.DraggedOver({ id }))
                .on("dragleave", Message.DraggedOut({ id }))
                .on("drop", ({ data }) => {
                  const cardId = data[CARD_DRAG_TYPE];
                  return cardId
                    ? Message.Dropped({ cardId, id, name })
                    : undefined;
                })
        )
          .key(id)
          .children(
            h.a
              .attrs({
                id: rowId(id),
                "aria-current": active ? "page" : undefined,
                "data-active": active ? "true" : "false",
                "data-sidebar": "menu-button",
                "data-size": "default",
                "data-slot": "sidebar-menu-button",
                href: APP_BASE_PATH + href,
              })
              .class(
                sidebarMenuButtonVariants({}),
                model.drop === id &&
                  "bg-sidebar-accent text-sidebar-accent-foreground ring-sidebar-ring ring-1"
              )
              .on("focus", ({ focusVisible }) => approached(focusVisible))
              .on("pointerenter", ({ pointerType }) =>
                approached(pointerType !== "touch")
              )
              .on("pointerleave", Message.Left())
              .on("blur", Message.Left())
              .on(
                "click",
                ({ alt, button, ctrl, meta, shift }) =>
                  button !== 0 || ctrl || shift || alt || meta
                    ? undefined
                    : Message.Followed({ href }),
                { preventDefault: true }
              )
              .children(
                // Wrapped, so the folder's color wins over the menu's icon style.
                h.span
                  .attr("aria-hidden", "true")
                  .class("flex size-3.5 shrink-0 items-center justify-center")
                  .children(
                    Icon(h, smart ? FolderSearch : Folder, {
                      class: `size-3.5 ${
                        color
                          ? FOLDER_ICON_CLASSES[color]
                          : "text-sidebar-foreground opacity-55"
                      }`,
                    })
                  ),
                h.span.attrs({ dir: "auto", title: name }).children(name)
              ),
            count > 0 &&
              h.div
                .attrs({
                  "data-sidebar": "menu-badge",
                  "data-slot": "sidebar-menu-badge",
                })
                .class(
                  "text-sidebar-foreground/45 peer-data-[active=true]/menu-button:text-sidebar-accent-foreground/70 pointer-events-none absolute top-1 right-1 flex h-5 min-w-5 items-center justify-center rounded-md px-1 text-[11px] tabular-nums transition-opacity select-none group-data-[collapsible=icon]:hidden not-pointer-fine:right-8 group-has-data-popup-open/menu-item:opacity-0 max-md:right-8 md:group-focus-within/menu-item:opacity-0 md:group-hover/menu-item:opacity-0"
                )
                .children(String(count)),
            model.menuLoaded
              ? FolderMenu(h, {
                  key: `menu-${id}`,
                  props: { color: color ?? null, label, mobile, open, smart },
                  onEmit: {
                    PickedColor: (event) =>
                      Message.PickedColor({ color: event.color, id }),
                    PickedDelete: () => Message.PickedDelete({ id, name }),
                    PickedEdit: ({ focusQuery }) =>
                      Message.PickedEdit({ focusQuery, id }),
                    Toggled: (event) =>
                      Message.ToggledMenu({ id, open: event.open }),
                  },
                  fallback: menuTrigger,
                })
              : menuTrigger()
          );
      };

      const namesNew = (show: boolean) =>
        Message.Approached({
          href: null,
          label: newFolder,
          row: rowId("new"),
          show,
        });
      const emptyRow = () =>
        sidebarMenuItem(h)
          .key("empty")
          .children(
            h.button
              .attrs({
                id: rowId("new"),
                "aria-label": newFolder,
                "data-active": "false",
                "data-sidebar": "menu-button",
                "data-size": "default",
                "data-slot": "sidebar-menu-button",
                type: "button",
              })
              .class(
                sidebarMenuButtonVariants({
                  className: "hidden group-data-[collapsible=icon]:flex",
                })
              )
              .on("click", Message.ClickedNew())
              .on("focus", ({ focusVisible }) => namesNew(focusVisible))
              .on("pointerenter", ({ pointerType }) =>
                namesNew(pointerType !== "touch")
              )
              .on("pointerleave", Message.Left())
              .on("blur", Message.Left())
              .children(Icon(h, FolderPlus)),
            h.div
              .class(
                "border-sidebar-border mt-0.5 rounded-lg border border-dashed px-3 pt-2.5 pb-3 group-data-[collapsible=icon]:hidden"
              )
              .children(
                h.p
                  .class(
                    "text-sidebar-foreground/55 text-[12px] leading-snug text-balance"
                  )
                  .children(t("emptyHint")),
                h.button
                  .attr("type", "button")
                  .ref(newButton)
                  .class(
                    "bg-sidebar-accent text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-border mt-2.5 inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium outline-hidden transition-colors focus-visible:ring-2 [&>svg]:size-3.5"
                  )
                  .on("click", Message.ClickedNew())
                  .children(Icon(h, FolderPlus), newFolder)
              )
          );

      return sidebarGroup(h, "pt-3").children(
        sidebarGroupLabel(h, title),
        folders?.length !== 0 &&
          h.button
            .attrs({
              "aria-label": newFolder,
              "data-sidebar": "group-action",
              "data-slot": "sidebar-group-action",
              title: newFolder,
              type: "button",
            })
            .ref(newButton)
            .class(
              "text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground absolute top-3.5 right-3 flex aspect-square w-5 items-center justify-center rounded-md p-0 outline-hidden transition-colors group-data-[collapsible=icon]:hidden after:absolute after:-inset-2 focus-visible:ring-2 md:after:hidden [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:opacity-50 [&>svg]:transition-opacity hover:[&>svg]:opacity-100"
            )
            .on("click", Message.ClickedNew())
            .children(Icon(h, Plus)),
        sidebarMenu(h).children(
          folders ? null : skeletonRows(h),
          folders?.length === 0 && !model.creating && emptyRow(),
          folders?.map(folderRow),
          model.creating &&
            NewFolder(h, {
              key: "new-folder",
              props: {},
              onEmit: {
                Done: ({ focused }) => Message.FinishedNew({ focused }),
              },
            })
        ),
        model.tip &&
          Tip(h, {
            key: "tip",
            props: {
              anchor: model.tip.row,
              keys: [],
              label: model.tip.label,
              note: model.tip.note,
              open: model.tip.open && collapsed,
              side: "right",
            },
            onEmit: { Close: () => Message.Left() },
          })
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(navigationCommands, folderCommands, sidebarCommands)
    )
  );

/** The folders' place while the app itself is loading. */
export const FolderTreeSkeleton = Html.component({
  name: "FolderTreeSkeleton",
  model: Schema.Null,
  message: Schema.Never,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    sidebarGroup(h, "pt-3").children(
      sidebarGroupLabel(h, h.reads.i18n.t("sidebar.folders")("title")),
      sidebarMenu(h).children(skeletonRows(h))
    ),
});
