import { Effect, Queue, Schema, Stream } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import { DialogDismissReason } from "effect/ui/kit/Dialog";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { highlightLayer } from "@/components/card-previews/highlightCommands";
import { I18n, type Translations } from "@/lib/i18n";
import { LINK_THUMBNAIL_ACCEPT } from "@/lib/linkThumbnail";
import { listen } from "@/lib/scoped";
import { ActionButton } from "./CardActionButton";
import { CardActionsMenu } from "./CardActionsMenu";
import { CardSidebar, sidebarEvents, sidebarProps } from "./CardSidebar";
import { CardStage, stageEvents, stageProps } from "./CardStage";
import {
  actionLabel,
  type CardControl,
  closeButton,
  HEADER_ICON_CLASS,
  primaryButton,
  stepButton,
} from "./cardControls";
import { cardFrame, sidebarSkeleton, stageSkeleton } from "./cardFrame";
import { describeCard } from "./cardHeading";
import { CARD_MODAL_SURFACE_CLASS } from "./cardModalFrame";
import { cardModalKeyAction, DialogKey } from "./cardModalKeys";
import { saveStateLabel } from "./cardModalText";

const imageInput = Html.ref("LinkImage", "input");

const Shown = Schema.Struct({
  ...sidebarProps,
  stage: Schema.Struct(stageProps),
  /** Whether there is a card on either side to go to. */
  steps: Schema.Struct({ next: Schema.Boolean, previous: Schema.Boolean }),
});
type Shown = typeof Shown.Type;

const { ClickedReplaceImage, ...passedOn } = sidebarEvents;
export const cardDialogEvents = {
  ...passedOn,
  ...stageEvents,
  /** A key that does something to the card was pressed. */
  Keyed: { action: DialogKey, repeat: Schema.Boolean },
  PickedImage: { file: Schema.instanceOf(File) },
  RequestedClose: { reason: DialogDismissReason },
};
const Events = UiSchema.TaggedEnum(cardDialogEvents);
const Message = UiSchema.TaggedEnum({
  ...cardDialogEvents,
  ClickedReplaceImage,
  OpenedPicker: {},
});
type H = Html.H<typeof Message.Type>;

/**
 * Hears the card's keys on the dialog, after what is in it: a menu or a field
 * that uses a key itself keeps it.
 */
const HearKeys = Mount.makeStream(
  "HearCardKeys",
  { args: { ready: Schema.Boolean } },
  (surface: HTMLElement, first, changes) =>
    Stream.callback<typeof Message.cases.Keyed.Type>((queue) =>
      Effect.gen(function* () {
        let { ready } = first;
        yield* listen<Element, KeyboardEvent>(
          surface.closest("[data-card-frame]") ?? surface,
          "keydown",
          (event) => {
            const action =
              ready && !event.defaultPrevented
                ? cardModalKeyAction(event)
                : null;
            if (action) {
              event.preventDefault();
              Queue.offerUnsafe(
                queue,
                Message.Keyed({ action, repeat: event.repeat })
              );
            }
          }
        );
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            ({ ready } = next);
          })
        );
      })
    )
);

const press = (control: CardControl) => Message.Pressed({ control });

const phoneHeader = (h: H, i18n: Translations, { saveStatus }: Shown) =>
  h.header
    .class("flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4")
    .children(
      h.span
        .attr("role", "status")
        .class(
          "min-w-0 flex-1 truncate text-xs",
          saveStatus === "error" ? "text-destructive" : "text-muted-foreground"
        )
        .children(
          saveStatus
            ? saveStateLabel(saveStatus, i18n.t("cardModal"), i18n.t("common"))
            : ""
        ),
      closeButton(h, { i18n }, press, false)
    );

const stepButtons = (
  h: H,
  i18n: Translations,
  { next, previous }: Shown["steps"],
  gutter: boolean
) =>
  next || previous
    ? [
        stepButton(h, { i18n }, press, {
          direction: "previous",
          enabled: previous,
          gutter,
        }),
        stepButton(h, { i18n }, press, {
          direction: "next",
          enabled: next,
          gutter,
        }),
      ]
    : [];

const phoneBar = (h: H, i18n: Translations, shown: Shown) => {
  const { card, controls, steps } = shown;
  return h.nav
    .attr("aria-label", i18n.t("cardModal.header")("actionsLabel"))
    .class(
      "bg-background flex shrink-0 items-center gap-1 border-t px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
    )
    .children(
      ...stepButtons(h, i18n, steps, false),
      h.span.class("flex-1"),
      !card.isDeleted &&
        ActionButton(h, {
          key: "favorite",
          onEmit: () => press("favorite"),
          props: {
            className: HEADER_ICON_CLASS,
            id: "favorite",
            label: actionLabel("favorite", { card, i18n }),
            pressed: Boolean(card.isFavorited),
          },
        }),
      CardActionsMenu(h, {
        key: "more",
        onEmit: ({ control }) => press(control),
        props: { card, controls, trigger: "icon" },
      }),
      primaryButton(h, { card, controls, i18n }, press, "compact")
    );
};

/** The dialog a card opens in, with everything in it. */
export const CardDialog = Html.component({
  name: "CardDialog",
  props: Schema.Struct({
    class: Schema.String,
    id: Schema.String,
    open: Schema.Boolean,
    origin: Schema.optional(Schema.String),
    /** Null while the card loads. */
    shown: Schema.NullOr(Shown),
  }),
  model: Schema.Struct({}),
  message: Message,
  events: Events,
  reads: { i18n: I18n },
})
  .make({
    init: () => ({}),
    update: ($, event) => {
      switch (event._tag) {
        case "ClickedReplaceImage":
          return $.run(
            HtmlCommand.showPicker(imageInput, () => Message.OpenedPicker())
          );
        case "OpenedPicker":
          return $.model;
        default:
          return $.emit(event);
      }
    },
    view: (h) => {
      const { class: className, id, open, origin, shown } = h.props;
      const { i18n } = h.reads;
      const t = i18n.t("cardModal.header");
      const about = shown && describeCard(shown.card, shown.title, i18n);
      // A note's header has no title, only when it was added.
      const shows = about && (about.showTitle ? "title" : "description");
      const mobile = shown?.controls.mobile;
      const surface = h.div
        .key("surface")
        .class(CARD_MODAL_SURFACE_CLASS)
        .onMount(HearKeys({ ready: shown !== null }))
        .children(
          shown && mobile && phoneHeader(h, i18n, shown),
          h.div
            .key("scroller")
            .attr("data-card-scroller", "")
            .class(
              "flex min-h-0 flex-1 flex-col max-md:overflow-y-auto md:flex-row"
            )
            .children(
              shown
                ? CardStage(h, {
                    key: "stage",
                    onEmit: (event) => event,
                    props: shown.stage,
                  })
                : h.div
                    .key("loading")
                    .class("flex min-w-0 flex-1 flex-col")
                    .children(...stageSkeleton(h, i18n.t("ui")("loading"))),
              shown
                ? CardSidebar(h, {
                    key: "sidebar",
                    onEmit: (event) => event,
                    props: {
                      canPickType: shown.canPickType,
                      card: shown.card,
                      controls: shown.controls,
                      panel: shown.panel,
                      saveStatus: mobile ? null : shown.saveStatus,
                      title: shown.title,
                    },
                  })
                : sidebarSkeleton(h)
            ),
          shown && mobile && phoneBar(h, i18n, shown)
        );
      return cardFrame(
        h,
        {
          class: className,
          description: about ? about.added : t("loadingDescription"),
          id,
          open,
          origin,
          shows: shows ?? undefined,
          title: about ? about.title : t("loadingTitle"),
        },
        (reason) => Message.RequestedClose({ reason }),
        [
          shown?.panel.image &&
            h.input
              .key("image")
              .ref(imageInput)
              .attrs({
                accept: LINK_THUMBNAIL_ACCEPT,
                "aria-hidden": "true",
                "data-testid": "link-image-input",
                tabindex: "-1",
                type: "file",
              })
              .class("sr-only")
              .value("")
              .on("change", ({ files: [file] }) =>
                file ? Message.PickedImage({ file }) : undefined
              ),
          surface,
          // After the card, so Tab reaches the card's own controls first.
          ...(shown && !mobile
            ? [
                ...stepButtons(h, i18n, shown.steps, true),
                closeButton(h, { i18n }, press, true),
              ]
            : []),
        ]
      );
    },
  })
  .pipe(Component.provide(highlightLayer));
