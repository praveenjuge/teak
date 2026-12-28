import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { ArrowUpRight, Check, Ellipsis, Heart } from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { onApple } from "@/lib/applePlatform";
import {
  CARD_ACTIONS,
  type CardActionId,
  cardActionAvailable,
  cardActionKeyName,
  cardActionLabel,
  cardActionShortcut,
  cardAriaKeyShortcuts,
} from "@/lib/cardActions";
import { CARD_DRAG_TYPE } from "@/lib/folders";
import { I18n } from "@/lib/i18n";
import { loadPart } from "@/lib/loadPart";
import { MarkdownReader } from "@/lib/markdownReader";
import { UploadReader } from "@/lib/upload/uploadReader";
import { CardTile, TileCard, tileTasks } from "./CardTile";
import { getCardAccessibleLabel } from "./cardAccessibleLabel";
import { cardActionIconClass } from "./cardActionIcons";
import {
  cardCommands,
  RemoveUpload,
  RetryUpload,
  TickTask,
  WarmCard,
} from "./cardCommands";
import { isCardProcessing, tileColor } from "./cardDisplay";
import { CARD_ID_ATTRIBUTE } from "./cardElement";
import { longPress, openIntent } from "./cardGestures";
import { CopyCard, OpenCardLink, RefreshCard } from "./cardItemCommands";
import { type CardMenuPick, cardMenuEntries } from "./cardMenuEntries";
import { pendingMark, uploadFailure } from "./pendingUpload";
import { isOptimisticCard } from "./types";

const CardMenu = Component.lazy("GridCardActions", () =>
  loadPart(
    () => import("./CardMenu"),
    (module) => module.CardMenu
  )
);
const CardTip = Component.lazy("ShortcutTip", () =>
  loadPart(
    () => import("../shortcuts/shortcutTipView"),
    (module) => module.ShortcutTipView
  )
);

const TIP_DELAY_MS = 300;

const Point = Schema.Struct({ x: Schema.Number, y: Schema.Number });
const Action = Schema.Literals(Object.keys(CARD_ACTIONS) as CardActionId[]);
const Tipped = Schema.Literals(["select", "favorite"]);
const Method = Schema.Literals(["keyboard", "mouse", "touch"]);

export const GridCardEvent = UiSchema.TaggedEnum({
  /** Pressed: to open it, or to pick it while selecting. */
  Pressed: {},
  Acted: { action: Action },
  EditedFolders: {},
  EditedLink: {},
  RemovedFromFolder: {},
});

const Message = UiSchema.TaggedEnum({
  OnApple: {},
  Intended: { detail: Schema.Boolean },
  Pressed: {},
  Acted: { action: Action },
  ClickedLink: {},
  Copied: {},
  /** `at` is the pointer; without it the menu hangs from the card. */
  OpenedMenu: { at: Schema.NullOr(Point), method: Method },
  PressedMore: { open: Schema.Boolean },
  ToggledMore: { method: Method, open: Schema.Boolean },
  Picked: { value: Schema.String },
  ClosedMenu: { restore: Schema.Boolean },
  Refreshed: {},
  PointedAt: { tip: Tipped },
  LeftTip: {},
  TipDue: { tip: Tipped },
  Retried: {},
  Removed: {},
  /** `checked` is what the press asks for. */
  Ticked: {
    checked: Schema.Boolean,
    line: Schema.Number,
    text: Schema.String,
  },
  Settled: {},
});

const cardRef = Html.ref("Card", "div");
const moreRef = Html.ref("CardMore", "button");

/** Loads the tooltip while the pointer rests on its button. */
const WaitForTip = Command.make(
  "WaitForTip",
  { args: { tip: Tipped } },
  ({ tip }) =>
    Effect.all(
      [
        Effect.sleep(TIP_DELAY_MS),
        Effect.ignore(Effect.tryPromise(() => CardTip.preload())),
      ],
      { concurrency: "unbounded", discard: true }
    ).pipe(Effect.as(Message.TipDue({ tip })))
);

const collapsedSelection = () => window.getSelection()?.isCollapsed ?? true;

const ROUND_CHECK =
  "absolute -top-2 -left-2 flex size-6 items-center justify-center rounded-full border shadow-sm ring-2 ring-background";
const QUICK_ACTION =
  "bg-background/85 text-foreground hover:bg-background data-popup-open:bg-background flex size-7 items-center justify-center rounded-full shadow-sm ring-1 ring-black/5 backdrop-blur-md transition-colors dark:ring-white/10 [&_svg]:size-3.5 [&_svg]:opacity-80 [&_svg]:transition-opacity hover:[&_svg]:opacity-100";

/**
 * A card in the grid or the pinned strip: its tile, what shows over it on
 * hover, its menu, and how it's opened, picked, dragged and copied.
 */
export const GridCard = Html.component({
  name: "GridCard",
  props: Schema.Struct({
    /** What this list lets a card do; each shows when the card can take it. */
    actions: Schema.Array(Action),
    card: TileCard,
    draggable: Schema.Boolean,
    /** The page is a folder the card is in, so it can leave it. */
    inFolder: Schema.Boolean,
    isPriority: Schema.Boolean,
    /** The card is open beside the library. */
    open: Schema.Boolean,
    selected: Schema.Boolean,
    selecting: Schema.Boolean,
    sizes: Schema.String,
    tabStop: Schema.Boolean,
  }),
  model: Schema.Struct({
    apple: Schema.Boolean,
    menu: Schema.NullOr(
      Schema.Struct({
        at: Schema.NullOr(Point),
        /** From a right click, a long press or a key, not from More. */
        context: Schema.Boolean,
        method: Method,
      })
    ),
    /** More was pressed while its menu was open, so its click closes it. */
    closing: Schema.Boolean,
    refreshing: Schema.Boolean,
    tip: Schema.NullOr(Schema.Struct({ id: Tipped, open: Schema.Boolean })),
  }),
  message: Message,
  events: GridCardEvent,
  reads: {
    i18n: I18n,
    markdown: {
      provider: MarkdownReader,
      select: (_model, { card }) => !card.tileText,
    },
    upload: {
      provider: UploadReader,
      select: (_model, { card }) => card.id,
    },
  },
})
  .make({
    init: () => ({
      apple: false,
      closing: false,
      menu: null,
      refreshing: false,
      tip: null,
    }),
    update: ($, message) => {
      const { card, selecting } = $.props;
      const { closing, menu, refreshing, tip } = $.model;
      const saved = !isOptimisticCard(card.id);
      const act = (action: CardActionId) =>
        $.emit(GridCardEvent.Acted({ action }));
      const copy = () => $.run(CopyCard.make({ card }).pipe(Command.asNoop));
      const openLink = () =>
        $.run(OpenCardLink.make({ card }).pipe(Command.asNoop));
      return Message.match(message, {
        OnApple: () => $.evolve({ apple: true }),
        Intended: ({ detail }) =>
          saved
            ? $.run(
                WarmCard.make({ card, detail: detail && !selecting }).pipe(
                  Command.asNoop
                )
              )
            : $.model,
        // Lifting the finger that opened the menu is a click too.
        Pressed: () =>
          saved && !menu?.context ? $.emit(GridCardEvent.Pressed()) : $.model,
        Acted: ({ action }) => act(action),
        ClickedLink: openLink,
        Copied: copy,
        OpenedMenu: ({ at, method }) =>
          saved
            ? $.evolve({ menu: { at, context: true, method }, tip: null })
            : $.model,
        PressedMore: ({ open }) => $.evolve({ closing: open }),
        ToggledMore: ({ method, open }) =>
          $.evolve({
            closing: false,
            menu: open || closing ? null : { at: null, context: false, method },
          }),
        ClosedMenu: ({ restore }) => {
          const closed = $.evolve({ menu: null });
          if (!(restore && menu)) {
            return closed;
          }
          const options = { preventScroll: true };
          const settled = () => Message.Settled();
          return menu.context
            ? closed.run(HtmlCommand.focus(cardRef, settled, options))
            : closed.run(HtmlCommand.focus(moreRef, settled, options));
        },
        Picked: ({ value }) => {
          const pick = value as CardMenuPick;
          switch (pick) {
            case "openLink":
              return openLink();
            case "copy":
              return copy();
            case "folders":
              return $.emit(GridCardEvent.EditedFolders());
            case "editLink":
              return $.emit(GridCardEvent.EditedLink());
            case "removeFromFolder":
              return $.emit(GridCardEvent.RemovedFromFolder());
            case "refreshDetails":
              return refreshing
                ? $.model
                : $.evolve({ refreshing: true }).run(
                    RefreshCard.make({ cardId: card.id }).pipe(
                      Command.map(() => Message.Refreshed())
                    )
                  );
            default:
              return act(pick);
          }
        },
        Refreshed: () => $.evolve({ refreshing: false }),
        PointedAt: ({ tip: id }) =>
          $.evolve({ tip: { id, open: false } }).run(
            WaitForTip.make({ tip: id })
          ),
        TipDue: ({ tip: id }) =>
          tip?.id === id ? $.evolve({ tip: { id, open: true } }) : $.model,
        LeftTip: () => (tip ? $.evolve({ tip: null }) : $.model),
        Retried: () =>
          $.run(RetryUpload.make({ cardId: card.id }).pipe(Command.asNoop)),
        Removed: () =>
          $.run(RemoveUpload.make({ cardId: card.id }).pipe(Command.asNoop)),
        // As with a press on the card, not the end of a long press.
        Ticked: ({ checked, line, text }) =>
          menu?.context
            ? $.model
            : $.run(
                TickTask.make({
                  cardId: card.id,
                  task: { checked, line, text },
                }).pipe(Command.asNoop)
              ),
        Settled: () => $.model,
      });
    },
    view: (h, { apple, menu, refreshing, tip }) => {
      const {
        actions,
        card,
        draggable,
        inFolder,
        isPriority,
        open,
        selected,
        selecting,
        sizes,
        tabStop,
      } = h.props;
      const { t: translations } = h.reads.i18n;
      const t = translations("cards");
      const { upload } = h.reads;
      const pending = isOptimisticCard(card.id);
      const failed = upload?.failed;
      const offers = (action: CardActionId) =>
        actions.includes(action) && cardActionAvailable(action, card);
      const moreOpen = Boolean(menu && !menu.context);
      const cardId = h.id("card");
      const moreId = h.id("more");
      const menuId = h.id("menu");
      const label = (action: "favorite" | "select") =>
        t(`menu.${cardActionLabel(action, card) ?? action}`);
      const menuKey = ({ key, shift }: Html.KeyPayload) =>
        key === "ContextMenu" || (shift && key === "F10")
          ? Message.OpenedMenu({ at: null, method: "keyboard" })
          : undefined;

      const tickable = !(pending || selecting || card.isDeleted);
      const tasks = tickable
        ? tileTasks(card, h.reads.markdown).slice(0, 9)
        : [];
      const tile = CardTile(h, {
        onEmit: ({ checked, line, text }) =>
          Message.Ticked({ checked, line, text }),
        props: {
          card,
          isPriority,
          marked: !pending,
          sizes,
          tickable,
        },
      });
      let button = h.div
        .ref(cardRef)
        .attrs({
          "aria-current": open ? "true" : undefined,
          "aria-disabled": pending ? "true" : undefined,
          "aria-keyshortcuts": pending
            ? undefined
            : [
                cardAriaKeyShortcuts(card, new Set(actions), {
                  apple,
                  selecting,
                }),
                ...tasks.map((_, index) => index + 1),
              ].join(" "),
          "aria-description":
            tasks
              .map(
                ({ checked, text }, index) =>
                  `${index + 1} ${text}${checked ? " ✓" : ""}`
              )
              .join(", ") || undefined,
          "aria-label": getCardAccessibleLabel(
            card,
            translations("cards.accessibleLabel"),
            translations("lib.linkTitle")
          ),
          "aria-pressed": selecting ? `${selected}` : undefined,
          "data-slot": "card",
          [CARD_ID_ATTRIBUTE]: pending ? undefined : card.id,
          draggable: "false",
          id: cardId,
          role: "button",
          tabindex: pending || !tabStop ? "-1" : "0",
        })
        .class(
          "text-card-foreground relative flex scroll-my-20 flex-col gap-6 rounded-2xl border-0 bg-transparent p-0 contain-layout contain-style outline-none",
          pending ? "cursor-default" : "cursor-pointer",
          !card.isDeleted && pending && !failed && "opacity-70",
          card.isDeleted && "opacity-60"
        )
        .on("click", Message.Pressed())
        .on(
          "keydown",
          (event) => {
            const { alt, ctrl, key, meta, repeat, shift } = event;
            if (key === "Enter" || key === " ") {
              return Message.Pressed();
            }
            const task =
              alt || ctrl || meta || repeat
                ? undefined
                : tasks[Number(key) - 1];
            if (task) {
              return Message.Ticked({
                checked: !task.checked,
                line: task.line,
                text: task.name ?? task.text,
              });
            }
            const copies =
              offers("copy") &&
              key.toLowerCase() === "c" &&
              (apple ? meta && !ctrl : ctrl && !meta) &&
              !(alt || shift || repeat) &&
              collapsedSelection();
            return copies ? Message.Copied() : menuKey(event);
          },
          { preventDefault: true }
        )
        .onMount(
          openIntent().pipe(
            Mount.map((intent) =>
              Message.Intended({ detail: intent === "meant" })
            )
          )
        );
      if (draggable && !(pending || selecting || card.isDeleted)) {
        button = button.draggable(
          { [CARD_DRAG_TYPE]: card.id },
          { effectAllowed: "copy" }
        );
      }

      const quickAction = (name: string) =>
        h.button
          .attrs({ "aria-label": name, tabindex: "-1", type: "button" })
          .class(QUICK_ACTION);
      const tipped = <B extends ReturnType<typeof quickAction>>(
        id: typeof Tipped.Type,
        element: B
      ) =>
        element
          .id(h.id(id))
          .attr("aria-keyshortcuts", cardActionShortcut(id, apple)?.keys)
          .on("pointerenter", ({ pointerType }) =>
            pointerType === "touch" ? undefined : Message.PointedAt({ tip: id })
          )
          .on("pointerleave", Message.LeftTip())
          .on("pointerdown", Message.LeftTip())
          .on("click", Message.Acted({ action: id }));

      const quickActions = h.div
        .class(
          "pointer-events-none absolute top-2.5 right-2.5 z-20 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/card:pointer-events-auto group-hover/card:opacity-100 group-has-[[data-slot=card]:focus-visible]/card:opacity-100 has-data-popup-open:pointer-events-auto has-data-popup-open:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100"
        )
        .children(
          // Without hover, only More shows: it holds every action.
          card.url &&
            !card.isDeleted &&
            quickAction(t("menu.openLink"))
              .attr("title", t("menu.openLink"))
              .class("pointer-coarse:hidden")
              .on("click", Message.ClickedLink())
              .children(Icon(h, ArrowUpRight)),
          offers("favorite") &&
            tipped(
              "favorite",
              quickAction(label("favorite"))
                .attr("aria-pressed", `${Boolean(card.isFavorited)}`)
                .class("pointer-coarse:hidden")
            ).children(
              Icon(h, Heart, { class: cardActionIconClass("favorite", card) })
            ),
          quickAction(t("menu.moreActions"))
            .ref(moreRef)
            .attrs({
              "aria-controls": moreOpen ? menuId : undefined,
              "aria-expanded": `${moreOpen}`,
              "aria-haspopup": "menu",
              "data-popup-open": moreOpen ? "" : undefined,
              id: moreId,
              title: t("menu.moreActions"),
            })
            // The press dismisses an open menu before the click arrives.
            .on("pointerdown", Message.PressedMore({ open: moreOpen }))
            .on("pointercancel", Message.PressedMore({ open: false }))
            .on("click", ({ pointerType }) =>
              Message.ToggledMore({
                method: pointerType === "" ? "keyboard" : "mouse",
                open: moreOpen,
              })
            )
            .on(
              "keydown",
              (event) =>
                event.key === "ArrowDown" || event.key === "ArrowUp"
                  ? Message.ToggledMore({ method: "keyboard", open: false })
                  : menuKey(event),
              { preventDefault: true }
            )
            .children(Icon(h, Ellipsis))
        );

      let shell = h.div
        .attrs({
          "data-card-shell": "",
          "data-selected": selected || open ? "true" : undefined,
        })
        .class("group/card relative isolate")
        .style({ "--tile-color": tileColor(card) });
      if (!pending) {
        shell = shell
          .on(
            "contextmenu",
            ({ x, y }) => Message.OpenedMenu({ at: { x, y }, method: "mouse" }),
            { preventDefault: true }
          )
          .on("keydown", menuKey, { preventDefault: true })
          .onMount(
            longPress().pipe(
              Mount.map((at) => Message.OpenedMenu({ at, method: "touch" }))
            )
          );
      }

      return h.div.class("contents").children(
        shell.children(
          button.children(
            pending &&
              !failed &&
              pendingMark(h, translations("cards.pendingUpload"), upload),
            h.div.attr("data-slot", "card-content").class("p-0").children(tile),
            !(pending || card.isDeleted) &&
              isCardProcessing(card) &&
              h.div
                .attr("aria-hidden", "true")
                .class(
                  "pointer-events-none absolute inset-x-4 bottom-0 h-0.5 overflow-hidden rounded-full"
                )
                .children(
                  h.div.class(
                    "animate-progress-slide bg-foreground/30 h-full w-1/3 rounded-full motion-reduce:animate-none"
                  )
                )
          ),
          failed &&
            uploadFailure(h, translations("cards.pendingUpload"), failed, {
              remove: Message.Removed(),
              retry: Message.Retried(),
            }),
          selecting &&
            !pending &&
            h.span
              .attr("aria-hidden", "true")
              .class(
                ROUND_CHECK,
                "pointer-events-none z-10",
                selected
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-foreground/25 bg-background"
              )
              .children(selected && Icon(h, Check, { class: "size-3.5" })),
          !(pending || selecting) &&
            offers("select") &&
            tipped(
              "select",
              h.button
                .attrs({
                  "aria-label": t("menu.select"),
                  tabindex: "-1",
                  type: "button",
                })
                .class(
                  ROUND_CHECK,
                  "border-foreground/25 bg-background text-muted-foreground hover:text-foreground z-20 opacity-0 transition-opacity duration-150 group-hover/card:opacity-100 group-has-[[data-slot=card]:focus-visible]/card:opacity-100 focus-visible:opacity-100"
                )
            ).children(Icon(h, Check, { class: "size-3.5", strokeWidth: 2.5 })),
          !(pending || selecting) && quickActions
        ),
        tip?.open &&
          CardTip(h, {
            key: tip.id,
            props: {
              anchor: h.id(tip.id),
              keys: [cardActionKeyName(tip.id) ?? ""],
              label: label(tip.id),
              open: true,
              side: tip.id === "select" ? "top" : "bottom",
            },
            onEmit: { Close: () => Message.LeftTip() },
          }),
        menu &&
          !pending &&
          CardMenu(h, {
            props: {
              anchor: menu.at
                ? { ...menu.at, height: 0, width: 0 }
                : (menu.context && cardId) || moreId,
              context: menu.context,
              entries: cardMenuEntries({
                actions,
                apple,
                card,
                inFolder,
                refreshing,
                selected,
                selecting,
                t,
              }),
              id: menuId,
              label: t("menu.moreActions"),
              method: menu.method,
            },
            onEmit: {
              Close: ({ restore }) => Message.ClosedMenu({ restore }),
              Pick: ({ value }) => Message.Picked({ value }),
            },
          })
      );
    },
    subscriptions: () => [onApple(Message.OnApple())],
  })
  .pipe(Component.provide(cardCommands));
