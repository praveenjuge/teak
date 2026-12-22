import { tagKey } from "@teak/shared/tags";
import { Cause, Effect, Schema, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as Subscription from "effect/ui/Subscription";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import {
  pageHeader,
  pageTitle,
  Scrolled,
} from "@/components/app-shell/effectPageHeader";
import { failedRead, LoadFailed } from "@/components/feedback/LoadFailed";
import { SidebarToggleButton } from "@/components/sidebar/SidebarToggle";
import { TagManager, TagManagerMode } from "@/components/tags/TagManager";
import { dataOf } from "@/lib/appStore/store";
import { I18n, type Translations } from "@/lib/i18n";
import { LIBRARY_VIEW_PATHS } from "@/lib/libraryViews";
import { Navigate, navigationCommands } from "@/lib/navigation";
import { locationAtom } from "@/lib/routerAtom";
import { librarySearchHref } from "@/lib/searchUrlState";
import {
  firstSummary,
  TagItems,
  TagSummary,
  tagOperationNews,
} from "@/lib/tagOperations";
import {
  TAGS_QUERY_PARAM,
  type TagSummaryItem,
  tagDisplayName,
  tagsPageHref,
} from "@/lib/tags";
import { findTagInput, findTags, SortTags, TagList, TagSort } from "./TagsView";

const TAG_PAGE_SIZE = 150;

const urlQueryAtom = Atom.map(locationAtom, ({ search }) => {
  const query = search[TAGS_QUERY_PARAM];
  return typeof query === "string" ? query : "";
});
const UrlQuery = UiAtom.share(urlQueryAtom, { name: "TagsUrlQuery" });

const Message = UiSchema.TaggedEnum({
  ClickedClear: {},
  ClickedManage: { mode: TagManagerMode, name: Schema.String },
  ClickedMore: {},
  ClickedRetry: {},
  ClosedDialog: {},
  Focused: {},
  LostSummary: {},
  PickedMergeTarget: { target: Schema.String },
  PickedSort: { value: TagSort },
  Typed: { value: Schema.String },
  UrlChanged: { query: Schema.String },
});

const Model = Schema.Struct({
  /** Kept while it closes, so its text doesn't vanish first. */
  dialog: Schema.NullOr(
    Schema.Struct({
      mode: TagManagerMode,
      open: Schema.Boolean,
      tag: Schema.Struct({
        count: Schema.Number,
        label: Schema.optional(Schema.String),
        name: Schema.String,
      }),
      target: Schema.NullOr(Schema.String),
    })
  ),
  limit: Schema.Number,
  /** The server never brought the first count of the tags. */
  lost: Schema.Boolean,
  /** What was typed; null shows the URL's. */
  query: Schema.NullOr(Schema.String),
  /** How many times Try again was pressed. */
  retries: Schema.Number,
  sort: TagSort,
  /** Queries sent to the URL that it hasn't shown yet. */
  written: Schema.Array(Schema.String),
});

const listFrom = (
  items: readonly TagSummaryItem[] | undefined,
  query: string,
  { limit, sort }: typeof Model.Type
) => {
  const needle = tagKey(query);
  const sorted =
    items && sort === "name"
      ? [...items].sort((left, right) => left.name.localeCompare(right.name))
      : items;
  const matches = needle
    ? sorted?.filter(({ name }) => name.includes(needle))
    : sorted;
  return {
    filtered: Boolean(needle),
    matches,
    shown: matches?.slice(0, limit),
  };
};

const countOf = (
  {
    complete,
    filtered,
    matches,
    total,
  }: { complete: boolean; filtered: boolean; matches: number; total: number },
  { intl, t: translations }: Translations
) => {
  const t = translations("screens.tags");
  if (filtered) {
    return t("matchCount", { matches, total });
  }
  if (total === 0) {
    return null;
  }
  return complete ? total.toLocaleString(intl) : t("topCount", { total });
};

// The first value is the one the page opened with.
const urlQueryChanges = Subscription.make(
  "url-query",
  Stream.unwrap(
    Effect.map(AtomRegistry.AtomRegistry, (registry) =>
      AtomRegistry.toStream(registry, urlQueryAtom).pipe(
        Stream.changes,
        Stream.drop(1),
        Stream.map((query) => Message.UrlChanged({ query }))
      )
    )
  )
);

const typed = (query: string) => (query.trim() ? query : "");

/** Every tag, with its cards a click away, and a way to change each. */
export const TagsScreen = Html.component({
  name: "TagsScreen",
  model: Model,
  message: Message,
  reads: {
    i18n: I18n,
    items: TagItems,
    scrolled: Scrolled,
    summary: TagSummary,
    urlQuery: UrlQuery,
  },
})
  .make({
    init: () => ({
      dialog: null,
      limit: TAG_PAGE_SIZE,
      lost: false,
      query: null,
      retries: 0,
      sort: "count" as const,
      written: [],
    }),
    update: {
      ClickedClear: ($) =>
        $.evolve({
          limit: TAG_PAGE_SIZE,
          query: "",
          written: [...$.model.written, ""],
        })
          .run(keepQuery(""))
          .run(HtmlCommand.focus(findTagInput, () => Message.Focused())),
      ClickedManage: ($, { mode, name }) => {
        const tag = $.reads.items?.find((item) => item.name === name);
        return tag
          ? $.evolve({ dialog: { mode, open: true, tag, target: null } })
          : $.model;
      },
      ClickedMore: ($) => $.evolve({ limit: $.model.limit + TAG_PAGE_SIZE }),
      ClickedRetry: ($) =>
        $.evolve({ lost: false, retries: $.model.retries + 1 }),
      ClosedDialog: ($) =>
        $.evolve({
          dialog: $.model.dialog && { ...$.model.dialog, open: false },
        }),
      Focused: ($) => $.model,
      LostSummary: ($) => $.evolve({ lost: true }),
      PickedMergeTarget: ($, { target }) =>
        $.evolve({
          dialog: $.model.dialog && {
            ...$.model.dialog,
            mode: "merge",
            target,
          },
        }),
      PickedSort: ($, { value }) =>
        $.evolve({ limit: TAG_PAGE_SIZE, sort: value }),
      Typed: ($, { value }) =>
        $.evolve({
          limit: TAG_PAGE_SIZE,
          query: value,
          written: [...$.model.written, typed(value)],
        }).run(keepQuery(value)),
      // The URL follows the field a moment behind; only Back or a link to
      // another search changes the field.
      UrlChanged: ($, { query }) => {
        const echoed = $.model.written.indexOf(query);
        return echoed === -1
          ? $.evolve({ limit: TAG_PAGE_SIZE, query: null, written: [] })
          : $.evolve({ written: $.model.written.slice(echoed + 1) });
      },
    },
    view: (h, model) => {
      const { i18n, items, scrolled, summary, urlQuery } = h.reads;
      const failed = failedRead(summary);
      if (failed) {
        return LoadFailed(h, {
          props: { boundary: "tags", error: Cause.squash(failed.cause) },
        });
      }
      const t = i18n.t("screens.tags");
      const { dialog, sort } = model;
      const query = model.query ?? urlQuery;
      const { filtered, matches, shown = [] } = listFrom(items, query, model);
      const remaining = (matches?.length ?? 0) - shown.length;
      const lost = model.lost && dataOf(summary) === null;
      const count =
        items &&
        countOf(
          {
            complete: dataOf(summary)?.isComplete ?? true,
            filtered,
            matches: matches?.length ?? 0,
            total: items.length,
          },
          i18n
        );
      const sorts = { count: t("sortMostUsed"), name: t("sortName") };
      return h.div.class("w-full pb-16").children(
        pageHeader(h, {
          actions: SortTags(h, {
            props: {
              ...sorts,
              by: t("sortBy"),
              label: t("sortLabel", { sort: sorts[sort] }),
              sort,
            },
            onEmit: ({ value }) => Message.PickedSort({ value }),
          }),
          leading: SidebarToggleButton(h, { props: { class: "-ml-2" } }),
          scrolled,
          search: findTags(h, t("findTag"), query, (value) =>
            Message.Typed({ value })
          ),
          title: pageTitle(
            h,
            t("title"),
            count && [count, h.span.class("sr-only").children(t("tagsSuffix"))]
          ),
        }),
        TagList(h, {
          props: {
            clear: i18n.t("screens.cards")("clearSearch"),
            delete: t("delete"),
            empty: items?.length === 0,
            failed: lost,
            list: t("list"),
            loadFailed: t("loadFailed"),
            loading: matches === undefined && !lost,
            loadingLabel: t("loading"),
            merge: t("mergeInto"),
            more:
              remaining > 0
                ? t("showMore", { count: Math.min(remaining, TAG_PAGE_SIZE) })
                : null,
            noMatches: t("noMatches", { query: query.trim() }),
            noTags: t("noTags"),
            noTagsDescription: t("noTagsDescription"),
            rename: t("rename"),
            retry: i18n.t("common")("tryAgain"),
            rows: shown.map((item) => {
              const display = tagDisplayName(item);
              return {
                count: item.count.toLocaleString(i18n.intl),
                display,
                id: `tag-${encodeURIComponent(item.name)}`,
                label: t("rowLabel", { tag: display, count: item.count }),
                more: t("moreFor", { tag: display }),
                name: item.name,
                to: librarySearchHref(LIBRARY_VIEW_PATHS.all, {
                  tag: item.name,
                }),
              };
            }),
          },
          onEmit: {
            Clear: () => Message.ClickedClear(),
            Manage: ({ mode, name }) => Message.ClickedManage({ mode, name }),
            More: () => Message.ClickedMore(),
            Retry: () => Message.ClickedRetry(),
          },
        }),
        dialog &&
          TagManager(h, {
            key: `${dialog.mode}:${dialog.tag.name}:${dialog.target ?? ""}`,
            props: dialog,
            onEmit: {
              Close: () => Message.ClosedDialog(),
              MergeInto: ({ target }) => Message.PickedMergeTarget({ target }),
            },
          })
      );
    },
    subscriptions: ({ model }) => [
      tagOperationNews,
      urlQueryChanges,
      // Tries once more on its own; after Try again, only that once.
      Subscription.make("first-summary", model.retries, (retries) =>
        firstSummary(retries === 0 ? 2 : 1, Message.LostSummary())
      ),
    ],
  })
  .pipe(Component.provide(navigationCommands));

function keepQuery(query: string) {
  return Navigate.make({
    replace: true,
    resetScroll: false,
    to: tagsPageHref(query),
  });
}
