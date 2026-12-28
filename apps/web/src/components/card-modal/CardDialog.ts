import "./open-card.css";
import { Effect, Queue, Schedule, Schema, Stream } from "effect";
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
  sidebarActions,
  stepButton,
} from "./cardControls";
import { cardFrame, sidebarSkeleton, stageSkeleton } from "./cardFrame";
import { describeCard } from "./cardHeading";
import {
  CARD_SCROLLER_CLASS,
  CardLayout,
  cardSurfaceClass,
} from "./cardModalFrame";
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

/**
 * Beside the library the card takes the focus itself, as it opens and as
 * another card comes: its keys work at once, and a button that went away or
 * can't be pressed any more doesn't keep them.
 */
const TakeFocus = Mount.make(
  "TakeCardFocus",
  {
    args: { beside: Schema.Boolean, cardId: Schema.NullOr(Schema.String) },
  },
  (surface: HTMLElement, first, changes) =>
    Stream.concat(Stream.succeed(first), changes).pipe(
      Stream.map(({ beside, cardId }) => (beside ? cardId : null)),
      Stream.changes,
      Stream.filter((cardId) => cardId !== null),
      Stream.switchMap(() =>
        Stream.fromEffectDrain(
          Effect.sync(() => {
            const frame = surface.closest<HTMLElement>("[data-card-frame]");
            const { activeElement } = surface.ownerDocument;
            if (
              frame &&
              (!frame.contains(activeElement) ||
                activeElement?.matches(":disabled"))
            ) {
              frame.focus({ preventScroll: true });
            }
            return frame?.contains(surface.ownerDocument.activeElement) ?? true;
          }).pipe(
            // The dialog may not show yet, and can't take the focus till then.
            Effect.repeat({
              schedule: Schedule.spaced("16 millis"),
              times: 60,
              until: (taken) => taken,
            })
          )
        )
      ),
      Stream.runDrain,
      Effect.andThen(Effect.never)
    )
);

const press = (control: CardControl) => Message.Pressed({ control });

const phoneHeader = (h: H, i18n: Translations, { saveStatus }: Shown) =>
  h.header.class("card-phone-header").children(
    h.span
      .attr("role", "status")
      .class("card-phone-title", saveStatus === "error" ? "danger" : "muted")
      .children(
        saveStatus
          ? saveStateLabel(saveStatus, i18n.t("cardModal"), i18n.t("common"))
          : ""
      ),
    closeButton(h, { i18n }, press)
  );

const stepButtons = (
  h: H,
  i18n: Translations,
  { next, previous }: Shown["steps"]
) =>
  next || previous
    ? [
        stepButton(h, { i18n }, press, {
          direction: "previous",
          enabled: previous,
        }),
        stepButton(h, { i18n }, press, {
          direction: "next",
          enabled: next,
        }),
      ]
    : [];

const phoneBar = (h: H, i18n: Translations, shown: Shown) => {
  const { card, controls, steps } = shown;
  return h.nav
    .attr("aria-label", i18n.t("cardModal.header")("actionsLabel"))
    .class("card-phone-bar")
    .children(
      ...stepButtons(h, i18n, steps),
      h.span.class("fill"),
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
        props: { card, controls },
      }),
      primaryButton(h, { card, controls, i18n }, press)
    );
};

/** The bar over a card beside the library, before and after it loads. */
const panelBar = (h: H, i18n: Translations, shown: Shown | null) =>
  h.header.class("card-panel-bar").children(
    closeButton(h, { i18n }, press),
    ...(shown ? stepButtons(h, i18n, shown.steps) : []),
    h.span.class("fill"),
    ...(shown && !shown.card.isDeleted
      ? [
          ...sidebarActions(h, { ...shown, i18n }, press),
          CardActionsMenu(h, {
            key: "more",
            onEmit: ({ control }) => press(control),
            props: {
              card: shown.card,
              controls: shown.controls,
            },
          }),
          primaryButton(h, { ...shown, i18n }, press),
        ]
      : [])
  );

/** The dialog a card opens in, with everything in it. */
export const CardDialog = Html.component({
  name: "CardDialog",
  props: Schema.Struct({
    class: Schema.String,
    id: Schema.String,
    layout: CardLayout,
    open: Schema.Boolean,
    overDeck: Schema.Boolean,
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
      const { class: className, id, layout, open, overDeck, shown } = h.props;
      const { i18n } = h.reads;
      const t = i18n.t("cardModal.header");
      const about = shown && describeCard(shown.card, shown.title, i18n);
      const sheet = layout === "sheet";
      const reading = shown?.stage.view === "read";
      const surface = h.div
        .key("surface")
        .class(cardSurfaceClass(layout))
        .onMount(HearKeys({ ready: shown !== null }))
        .children(
          shown && sheet && phoneHeader(h, i18n, shown),
          layout === "panel" && panelBar(h, i18n, shown),
          h.div
            .key("scroller")
            .attr("data-card-scroller", "")
            .class(CARD_SCROLLER_CLASS)
            .onMount(
              TakeFocus({
                beside: open && layout === "panel" && !overDeck,
                cardId: shown?.card.id ?? null,
              })
            )
            .children(
              shown
                ? CardStage(h, {
                    key: "stage",
                    onEmit: (event) => event,
                    props: { ...shown.stage, layout },
                  })
                : h.div
                    .key("loading")
                    .class("column")
                    .children(...stageSkeleton(h, i18n.t("ui")("loading"))),
              shown
                ? CardSidebar(h, {
                    key: "sidebar",
                    onEmit: (event) => event,
                    props: {
                      canPickType: shown.canPickType,
                      card: shown.card,
                      content: shown.stage.content,
                      controls: shown.controls,
                      layout,
                      panel: shown.panel,
                      reading,
                      saveStatus: sheet ? null : shown.saveStatus,
                      title: shown.title,
                    },
                  })
                : sidebarSkeleton(h)
            ),
          shown && sheet && phoneBar(h, i18n, shown)
        );
      return cardFrame(
        h,
        {
          class: className,
          description: about ? about.added : t("loadingDescription"),
          id,
          layout,
          open,
          overDeck,
          titleShows: about?.showTitle,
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
              .class("visually-hidden")
              .value("")
              .on("change", ({ files: [file] }) =>
                file ? Message.PickedImage({ file }) : undefined
              ),
          surface,
        ]
      );
    },
  })
  .pipe(Component.provide(highlightLayer));
