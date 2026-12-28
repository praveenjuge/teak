import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import {
  Archive,
  Folder,
  FolderSearch,
  FolderX,
  Heart,
  Pencil,
  Plus,
  Trash,
} from "vadivam";
import { ComposerProps, FirstNote } from "@/components/forms/Composer";
import {
  NoResultsEvent,
  NoSearchResults,
} from "@/components/search/NoSearchResults";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { I18n } from "@/lib/i18n";
import { EmptySchema } from "./emptyState";

const viewIcons = { archive: Archive, favorites: Heart, trash: Trash };
const viewCopy = {
  archive: "emptyArchive",
  favorites: "emptyFavorites",
  trash: "emptyTrash",
} as const;

type IconData = Parameters<typeof Icon>[1];

const Action = UiSchema.TaggedEnum({
  AddedCards: { folderId: Schema.String },
  EditedSmartFolder: {},
  /** Reads again the cards that couldn't be read. */
  Reread: {},
  /** Asks again for a search by meaning that got no answer. */
  Retried: {},
  WentToEverything: {},
});
export const EmptyLibraryEvent = Schema.Union([Action, NoResultsEvent]);
type Event = typeof EmptyLibraryEvent.Type;
type H = Html.H<Event>;

const notice = (
  h: H,
  {
    action,
    hint,
    icon,
    message,
    quiet = true,
  }: {
    action?: { icon?: IconData; label: string; send: Event };
    hint?: string | false;
    icon: IconData;
    message: string;
    /** The message is small, and only it is muted. */
    quiet?: boolean;
  }
) =>
  h.div.class("library-notice", quiet && "muted").children(
    h.span
      .class("library-notice-icon")
      .children(Icon(h, icon, { class: "icon-md" })),
    h.p.class(!quiet && "note").children(message),
    hint && h.p.class("fine-print").children(hint),
    action &&
      h.button
        .attrs({ "data-slot": "button", type: "button" })
        .class(buttonVariants({ variant: "outline" }))
        .on("click", action.send)
        .children(action.icon && Icon(h, action.icon), action.label)
  );

/** The library's page when it has no cards to show. */
export const EmptyLibrary = Html.component({
  name: "EmptyLibrary",
  props: Schema.Struct({
    empty: EmptySchema,
    onOpenCard: ComposerProps.fields.onOpenCard,
  }),
  model: Schema.Null,
  message: EmptyLibraryEvent,
  events: EmptyLibraryEvent,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  view: (h) => {
    const { empty, onOpenCard } = h.props;
    const t = h.reads.i18n.t("screens.cards");
    const hint = "hidden" in empty && empty.hidden && t("hiddenCardsHint");
    switch (empty._tag) {
      case "Failed":
        return h.div
          .attr("role", "alert")
          .class("empty-state")
          .children(
            h.p.class("muted").children(t("loadFailed")),
            h.button
              .attrs({ "data-slot": "button", type: "button" })
              .class(buttonVariants({ variant: "outline" }))
              .on("click", Action.Reread())
              .children(h.reads.i18n.t("common")("tryAgain"))
          );
      case "MissingFolder":
        return notice(h, {
          action: {
            label: t("goToEverything"),
            send: Action.WentToEverything(),
          },
          icon: FolderX,
          message: t("folderMayBeDeleted"),
          quiet: false,
        });
      case "SmartFolder":
        return notice(h, {
          action: {
            icon: Pencil,
            label: t("editSearch"),
            send: Action.EditedSmartFolder(),
          },
          icon: FolderSearch,
          message: t(empty.todo ? "nothingLeftToDo" : "noSmartFolderMatches"),
        });
      case "Folder":
        return notice(h, {
          action: {
            icon: Plus,
            label: t("addCards"),
            send: Action.AddedCards({ folderId: empty.folderId }),
          },
          hint,
          icon: Folder,
          message: t("noCardsInFolder"),
        });
      case "View":
        return notice(h, {
          hint,
          icon: viewIcons[empty.view],
          message: t(viewCopy[empty.view]),
        });
      case "Library":
        return h.div
          .class("no-box")
          .children(
            FirstNote(h, { props: { autoFocus: true, onOpenCard } }),
            hint && h.p.class("library-notice-hint").children(hint)
          );
      case "Similar": {
        let message = t(empty.like ? "nothingSimilar" : "noMoodMatches");
        if (empty.outcome === "pending") {
          message = t("stillLearning");
        } else if (empty.outcome === "rate_limited") {
          message = t("tooManySearches");
        } else if (empty.outcome === "unavailable") {
          message = t("semanticUnavailable");
        }
        return h.div.class("library-empty").children(
          h.p.class("muted").children(message),
          (empty.outcome === "pending" || empty.outcome === "unavailable") &&
            h.button
              .attrs({ "data-slot": "button", type: "button" })
              .class(buttonVariants({ variant: "ghost" }))
              .on("click", Action.Retried())
              .children(h.reads.i18n.t("common")("tryAgain"))
        );
      }
      case "NoResults":
        return NoSearchResults(h, {
          props: { onOpenCard, results: empty.results },
          onEmit: (event) => event,
        });
      default:
        return h.div.class("no-box");
    }
  },
});
