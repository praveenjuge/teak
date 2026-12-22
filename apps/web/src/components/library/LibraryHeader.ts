import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import {
  pageHeader,
  pageTitle,
  Scrolled,
} from "@/components/app-shell/effectPageHeader";
import { EmptyTrashButton } from "@/components/cards/TrashControls";
import { FolderTitle, TitleFolder } from "@/components/folders/FolderTitle";
import { NewButton } from "@/components/forms/NewButton";
import { SearchActions } from "@/components/search/SearchActions";
import {
  SearchField,
  SearchFieldProps,
  searchFieldEvents,
} from "@/components/search/SearchField";
import { ViewMenuProps } from "@/components/search/ViewMenu";
import { SidebarToggleButton } from "@/components/sidebar/SidebarToggle";
import { I18n } from "@/lib/i18n";

const { id: _id, opened: _opened, ...field } = SearchFieldProps.fields;

/** What a library page's header shows. `lib/libraryPage` works it out. */
export const LibraryHeaderProps = Schema.Struct({
  /** Set on a folder's page: null when it's gone, undefined until known. */
  folder: Schema.optional(TitleFolder),
  /** The view's name, or null on a folder's page. */
  title: Schema.NullOr(Schema.String),
  trash: Schema.Boolean,
  /** Null where there is nothing to search: a folder that is gone. */
  search: Schema.NullOr(
    Schema.Struct({
      field: Schema.Struct(field),
      reshuffle: Schema.NullOr(Schema.String),
      view: ViewMenuProps,
    })
  ),
});

const events = {
  ...searchFieldEvents,
  EditedFolder: {},
  PickedNew: {
    value: Schema.Literals(["newNote", "uploadFiles", "recordAudio"]),
  },
  PickedView: { value: Schema.String },
  Reshuffled: {},
};
export const LibraryHeaderEvent = UiSchema.TaggedEnum(events);
const Message = UiSchema.TaggedEnum({
  ...events,
  Opened: {},
  Cancelled: {},
});

/**
 * A library page's bar: its title, the search box with its filters, and what
 * the page can do. On a phone the box opens over the title and the buttons.
 */
export const LibraryHeader = Html.component({
  name: "LibraryHeader",
  props: LibraryHeaderProps,
  /** Whether a phone opened the search. */
  model: Schema.Struct({ opened: Schema.Boolean }),
  message: Message,
  events: LibraryHeaderEvent,
  reads: { i18n: I18n, scrolled: Scrolled },
}).make({
  init: () => ({ opened: false }),
  update: ($, message) => {
    switch (message._tag) {
      case "Opened":
        return $.evolve({ opened: true });
      case "Cancelled":
        return $.evolve({ opened: false }).emit(
          LibraryHeaderEvent.Query({ value: "" })
        );
      default:
        return $.emit(message);
    }
  },
  view: (h, { opened }) => {
    const { folder, search, title, trash } = h.props;
    const { i18n, scrolled } = h.reads;
    const t = i18n.t("search");
    const shown = opened || (search !== null && search.field.clear !== null);
    const aside = opened ? "contents max-sm:hidden" : "contents";
    return pageHeader(h, {
      actions: search && [
        SearchActions(h, {
          key: "search",
          props: {
            cancel: opened ? i18n.t("common")("cancel") : null,
            open: shown ? null : t("bar.open"),
            reshuffle: search.reshuffle,
            view: search.view,
          },
          onEmit: {
            Cancel: () => Message.Cancelled(),
            Open: () => Message.Opened(),
            Pick: ({ value }) => Message.PickedView({ value }),
            Reshuffle: () => Message.Reshuffled(),
          },
        }),
        h.div
          .key("own")
          .class(aside)
          .children(
            trash
              ? EmptyTrashButton(h, { key: "trash", props: {} })
              : NewButton(h, {
                  key: "new",
                  props: {},
                  onEmit: {
                    Picked: ({ value }) => Message.PickedNew({ value }),
                  },
                })
          ),
      ],
      leading: h.div
        .class(aside)
        .children(
          SidebarToggleButton(h, { key: "sidebar", props: { class: "-ml-2" } })
        ),
      scrolled,
      search:
        search &&
        h.div
          .class("relative min-h-9 min-w-0 flex-1", !shown && "max-sm:hidden")
          .children(
            SearchField(h, {
              key: "field",
              props: { ...search.field, id: h.id("search"), opened },
              onEmit: (event) => event,
            })
          ),
      title: h.div.class("contents", shown && "max-sm:hidden").children(
        title === null
          ? FolderTitle(h, {
              key: "folder",
              props: { folder },
              onEmit: () => Message.EditedFolder(),
            })
          : pageTitle(h, title)
      ),
    });
  },
});
