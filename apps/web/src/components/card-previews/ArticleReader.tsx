import "@/styles/typeset.css";
import { captureEvent } from "@teak/shared/analytics";
import { articleWordsBucket } from "@teak/shared/article";
import {
  HIGHLIGHT_NOTE_COUNTER_FROM,
  highlightLength,
  MAX_HIGHLIGHT_NOTE_CHARS,
  MAX_HIGHLIGHTS_PER_CARD,
} from "@teak/shared/highlights/constants";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { urlHostForDisplay } from "@teak/shared/utils/urlHost";
import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlSubscription from "effect/ui/html/HtmlSubscription";
import * as UiSchema from "effect/ui/UiSchema";
import { type RefObject, useRef, useState } from "react";
import { getFaviconUrl } from "@/components/media/faviconUrl";
import { EffectView } from "@/components/ui/EffectView";
import {
  type CardHighlight,
  findOpenHighlight,
  type NewHighlight,
} from "@/hooks/cardHighlights";
import type { CardHighlightsControl } from "@/hooks/useCardHighlights";
import { MOBILE_BREAKPOINT } from "@/hooks/useIsMobile";
import type { ClientCard } from "@/lib/cardTypes";
import { US_ENGLISH_LOCALE } from "@/lib/englishTranslators";
import { I18n } from "@/lib/i18n";
import { openCardLink, opensThroughLinkCheck } from "@/lib/openCardLink";
import { fire, resource, useScoped } from "@/lib/scoped";
import {
  HighlightButton,
  HighlightNote,
  NoteAction,
} from "./ArticleHighlightControls";
import {
  articleBody,
  articleFacts,
  articleFooter,
  articleMessage,
  articleSkeleton,
  articleTitle,
  READING_COLUMN,
} from "./ArticleReaderView";
import { articleReaderState } from "./articleReaderState";
import {
  LoadedText,
  LoadPreviewText,
  PreviewText,
  previewTextNow,
} from "./previewText";
import {
  ARTICLE_BODY_ATTRIBUTE,
  ARTICLE_READER_ATTRIBUTE,
  Box,
  Jump,
  Mark,
  ReaderMarks,
  Selected,
  Span,
} from "./readerMarks";

const ARTICLE_MAX_BYTES = 2.5 * 1024 * 1024;
const NO_IMAGES: readonly string[] = [];
const NO_HIGHLIGHTS: readonly CardHighlight[] = [];

const isObject = (value: unknown) =>
  typeof value === "object" && value !== null;
const Card = Schema.declare<ClientCard>((value): value is ClientCard =>
  isObject(value)
);
const Highlight = Schema.declare<CardHighlight>(
  (value): value is CardHighlight => isObject(value)
);
const Highlights = Schema.declare<readonly CardHighlight[]>(Array.isArray);
const Passage = Schema.declare<NewHighlight>((value): value is NewHighlight =>
  isObject(value)
);

/** What the modal's keys ask of the reader. A new `seq` asks again. */
const Request = Schema.Struct({
  kind: Schema.Literals(["dismiss", "highlight"]),
  seq: Schema.Number,
});

const Local = UiSchema.TaggedEnum({
  PropsChanged: {
    article: Schema.Boolean,
    asked: Schema.Boolean,
    url: Schema.Boolean,
  },
  ClickedRetry: {},
  ClickedHighlight: {},
  ClickedOriginal: {},
  Narrowed: { narrow: Schema.Boolean },
  Note: { action: NoteAction },
});
const Message = Schema.Union([LoadedText, Mark, Local]);

const Events = UiSchema.TaggedEnum({
  /** A passage is selected or a note is open, which Escape puts away first. */
  Busy: { busy: Schema.Boolean },
  Created: { input: Passage },
  Removed: { highlight: Highlight },
  Retried: {},
  SavedNote: { highlight: Highlight, note: Schema.String },
  /** A note being typed, not saved yet. */
  Typed: { highlight: Highlight, note: Schema.String },
});

const OpenOriginal = Command.make(
  "OpenOriginal",
  { args: { card: Card } },
  ({ card }) =>
    Effect.sync(() => {
      openCardLink(card);
      return Component.noop;
    })
);

const ClearSelection = Command.make("ClearSelection", {}, () =>
  Effect.sync(() => {
    window.getSelection()?.removeAllRanges();
    return Component.noop;
  })
);

const TrackOpened = Command.make(
  "TrackOpened",
  { args: { category: Schema.String, words: Schema.Number } },
  ({ category, words }) =>
    Effect.sync(() => {
      captureEvent("reader_opened", {
        category: category as never,
        surface: "modal",
        words_bucket: articleWordsBucket(words),
      });
      return Component.noop;
    })
);

const textNow = ({ article }: ClientCard): PreviewText =>
  article?.key
    ? previewTextNow(article.key, true)
    : { _tag: article ? "Failed" : "Loading" };

/** What has to run for `text`: load it, or count the article as opened. */
const commandsFor = (card: ClientCard, text: PreviewText) => {
  const { article } = card;
  if (text._tag === "Loading" && article?.key && article.textUrl) {
    return [
      LoadPreviewText.make({
        cacheKey: article.key,
        fileUrl: article.textUrl,
        markdown: true,
        maxBytes: ARTICLE_MAX_BYTES,
      }),
    ];
  }
  return text._tag === "Markdown" && article?.wordCount !== undefined
    ? [
        TrackOpened.make({
          category: card.linkCategory ?? "none",
          words: article.wordCount,
        }),
      ]
    : [];
};

const Opened = Schema.Struct({ box: Box, span: Span });

const openRow = (
  highlights: readonly CardHighlight[] | null,
  opened: typeof Opened.Type | null
) =>
  opened
    ? findOpenHighlight([...(highlights ?? NO_HIGHLIGHTS)], opened.span)
    : undefined;

/**
 * The Read tab: a link's article in one typographic default, the highlights
 * in it, and their notes.
 */
const Reader = Html.component({
  name: "ArticleReader",
  props: Schema.Struct({
    canRetry: Schema.Boolean,
    card: Card,
    full: Schema.Boolean,
    /** `null` when the article can't be highlighted. */
    highlights: Schema.NullOr(Highlights),
    jump: Schema.NullOr(Jump),
    request: Schema.NullOr(Request),
    retrying: Schema.Boolean,
    title: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    /** The open note's text once it is typed in. */
    draft: Schema.NullOr(Schema.String),
    narrow: Schema.Boolean,
    opened: Schema.NullOr(Opened),
    selected: Schema.NullOr(Selected),
    text: PreviewText,
    touch: Schema.Boolean,
  }),
  message: Message,
  events: Events,
  reads: { i18n: I18n },
}).make({
  init: ($) => {
    const text = textNow($.props.card);
    return $.set({
      draft: null,
      narrow: false,
      opened: null,
      selected: null,
      text,
      touch: false,
    }).run(...commandsFor($.props.card, text));
  },
  onPropsChange: (props, previous) => {
    const { article } = props.card;
    const last = previous.card.article;
    return Local.PropsChanged({
      article: article?.key !== last?.key,
      asked:
        props.request !== null && props.request.seq !== previous.request?.seq,
      url: article?.textUrl !== last?.textUrl,
    });
  },
  update: ($, message) => {
    const { card, full, highlights, request } = $.props;
    const { draft, opened, selected } = $.model;
    const row = openRow(highlights, opened);
    const saved = (note: string | null) =>
      row && note !== null ? [Events.SavedNote({ highlight: row, note })] : [];
    const closeNote = () =>
      $.evolve({ draft: null, opened: null }).emit(
        ...saved(draft),
        Events.Busy({ busy: selected !== null })
      );
    const highlight = () => {
      const articleKey = card.article?.key;
      if (!(selected && articleKey) || full || highlights === null) {
        return $.model;
      }
      const { left: _left, top: _top, ...passage } = selected;
      return $.evolve({ selected: null })
        .emit(
          Events.Created({ input: { articleKey, ...passage } }),
          Events.Busy({ busy: opened !== null })
        )
        .run(ClearSelection.make());
    };
    switch (message._tag) {
      case "LoadedText":
        return message.cacheKey === card.article?.key
          ? $.evolve({ text: message.text }).run(
              ...commandsFor(card, message.text)
            )
          : $.model;
      case "PropsChanged": {
        if (message.article) {
          const text = textNow(card);
          return $.evolve({ draft: null, opened: null, selected: null, text })
            .emit(Events.Busy({ busy: false }))
            .run(...commandsFor(card, text));
        }
        // A fresh URL for an article already shown changes nothing.
        if (message.url && $.model.text._tag !== "Markdown") {
          const text = textNow(card);
          return $.evolve({ text }).run(...commandsFor(card, text));
        }
        if (message.asked) {
          if (request?.kind === "highlight") {
            return highlight();
          }
          return opened
            ? closeNote()
            : $.evolve({ selected: null })
                .emit(Events.Busy({ busy: false }))
                .run(ClearSelection.make());
        }
        // The highlight is gone, so its note is too.
        return opened && !row
          ? $.evolve({ draft: null, opened: null }).emit(
              Events.Busy({ busy: selected !== null })
            )
          : $.model;
      }
      case "ClickedRetry": {
        if (!card.article) {
          return $.emit(Events.Retried());
        }
        const text = textNow(card);
        return $.evolve({ text }).run(...commandsFor(card, text));
      }
      case "ClickedOriginal":
        return $.run(OpenOriginal.make({ card }));
      case "ClickedHighlight":
        return highlight();
      case "Narrowed":
        return $.evolve({ narrow: message.narrow });
      case "SelectedText":
        return $.evolve({ selected: message.selected }).emit(
          Events.Busy({ busy: message.selected !== null || opened !== null })
        );
      case "Moved":
        return opened
          ? $.evolve({ opened: { box: message.box, span: opened.span } })
          : $.model;
      case "Pressed": {
        const { hit, touch } = message;
        if (!hit) {
          return $.evolve({ touch });
        }
        const same = hit.span.id === row?.id;
        return $.evolve({
          draft: same ? draft : null,
          opened: hit,
          touch,
        }).emit(...(same ? [] : saved(draft)), Events.Busy({ busy: true }));
      }
      default:
        switch (message.action._tag) {
          case "Input":
            return row
              ? $.evolve({ draft: message.action.value }).emit(
                  Events.Typed({ highlight: row, note: message.action.value })
                )
              : $.model;
          case "Save":
            return $.emit(...saved(draft ?? row?.note ?? ""));
          case "Remove":
            return row
              ? $.evolve({ draft: null, opened: null }).emit(
                  Events.Removed({ highlight: row }),
                  Events.Busy({ busy: selected !== null })
                )
              : $.model;
          case "Closed":
            return closeNote();
          default:
            return $.model;
        }
    }
  },
  view: (h, model) => {
    const { canRetry, card, full, highlights, jump, retrying } = h.props;
    const { i18n } = h.reads;
    const t = i18n.t("cardPreviews.reader");
    const state = articleReaderState(card);
    const article = card.article ?? undefined;
    if (state.kind === "none") {
      return h.div.class("contents");
    }
    if (
      state.kind === "preparing" ||
      (state.kind === "ready" && model.text._tag === "Loading")
    ) {
      const note = state.kind === "preparing" ? t("preparing") : null;
      return articleSkeleton(h, { label: note ?? t("loading"), note });
    }
    if (state.kind === "failed" || model.text._tag !== "Markdown" || !article) {
      const failed = state.kind === "failed";
      return articleMessage(h, {
        message: t(failed ? "failed" : "loadFailed"),
        retry:
          failed && !canRetry
            ? null
            : {
                click: Local.ClickedRetry(),
                disabled: failed && retrying,
                label: i18n.t("common")("tryAgain"),
              },
      });
    }

    const title = article.title ?? h.props.title;
    const imageUrls = article.imageUrls ?? NO_IMAGES;
    const host = urlHostForDisplay(card.url);
    const savedAt = card.archive?.capturedAt ?? card.savedAt ?? card.createdAt;
    const date = new Date(savedAt).toLocaleDateString(
      i18n.intl ?? US_ENGLISH_LOCALE,
      { day: "numeric", month: "short", year: "numeric" }
    );
    const facts = [
      host,
      article.byline,
      t("minutes", { minutes: Math.max(1, article.readingMinutes) }),
    ].filter((fact): fact is string => Boolean(fact));

    const th = i18n.t("cardPreviews.highlights");
    const sheet = model.touch || model.narrow;
    const { opened, selected } = model;
    const row = openRow(highlights, opened);
    const anchor = h.id("highlight");
    const note = () => {
      if (!(opened && row)) {
        return null;
      }
      const draft = model.draft ?? row.note ?? "";
      const used = highlightLength(draft);
      const { height, left, top, width } = opened.box;
      return [
        // A real anchor follows the article on scroll, without putting
        // anything in the text.
        !sheet &&
          h.span
            .attrs({
              "aria-hidden": "true",
              id: anchor,
              style: `left:${left}px;top:${top}px;width:${width}px;height:${height}px`,
            })
            .class("pointer-events-none absolute"),
        HighlightNote(h, {
          key: `${opened.span.start}-${opened.span.end}`,
          props: {
            anchor,
            autoFocus: !row.note,
            close: i18n.t("ui")("close"),
            count:
              used > HIGHLIGHT_NOTE_COUNTER_FROM
                ? th("noteCount", {
                    count: used,
                    max: MAX_HIGHLIGHT_NOTE_CHARS,
                  })
                : "",
            draft,
            label: th("noteLabel"),
            placeholder: th("notePlaceholder"),
            quote: row.quote,
            remove: th("remove"),
            sheet,
            title: th("highlight"),
          },
          onEmit: (action) => Local.Note({ action }),
        }),
      ];
    };

    return (
      h.article
        // The title and the body each take their own text's direction: the
        // header's site name is Latin, so one `dir="auto"` on the whole
        // article would read an Arabic article left to right.
        .class(READING_COLUMN, "relative")
        .attrs({
          [ARTICLE_READER_ATTRIBUTE]: card.id,
          lang: article.lang ?? undefined,
        })
        .onMount(
          ReaderMarks({
            activeId: row?.id ?? null,
            highlights: highlights ?? NO_HIGHLIGHTS,
            jump,
            unsupported: th("unsupported"),
            version: `${article.key}:${imageUrls.length}:${title ?? ""}`,
          })
        )
        .children(
          articleFacts(h, {
            facts,
            host: host ?? null,
            icon: getFaviconUrl(host) ?? null,
          }),
          title && articleTitle(h, title),
          h.div
            .class("typeset typeset-reader mt-6")
            .attrs({ [ARTICLE_BODY_ATTRIBUTE]: "", dir: "auto" })
            .children(
              h.lazy(articleBody, model.text.tokens, card.id, imageUrls, title)
            ),
          highlights &&
            selected &&
            HighlightButton(h, {
              props: {
                disabled: full,
                label: th("highlight"),
                left: selected.left,
                limit: th("limitReached", { max: MAX_HIGHLIGHTS_PER_CARD }),
                sheet,
                top: selected.top,
              },
              onEmit: () => Local.ClickedHighlight(),
            }),
          note(),
          articleFooter(h, {
            href: sanitizeExternalUrl(card.url) ?? null,
            open: opensThroughLinkCheck(card) ? Local.ClickedOriginal() : null,
            savedFrom: t.markup("savedFrom", {
              date,
              host: host ?? "",
              link: (chunks) => `{link}${chunks}{link}`,
            }),
            shortened: article.truncated ? t("shortened") : null,
          })
        )
    );
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery(
      `(max-width: ${MOBILE_BREAKPOINT - 1}px)`,
      (narrow) => Local.Narrowed({ narrow })
    ),
  ],
});

export type HighlightJump = typeof Jump.Type;

/** The reader's part of the modal's keys. */
export interface ReaderHighlightControls {
  /** Puts away an open note or the selection. False when there is neither. */
  dismiss: () => boolean;
  highlightSelection: () => void;
}

interface ArticleReaderProps {
  card: ClientCard;
  highlightControlsRef?: RefObject<ReaderHighlightControls | null>;
  highlightJump?: HighlightJump | null;
  highlights?: CardHighlightsControl;
  onRetry?: () => void;
  retrying?: boolean;
  title?: string;
}

export function ArticleReader({
  card,
  highlightControlsRef,
  highlightJump,
  highlights,
  onRetry,
  retrying,
  title,
}: ArticleReaderProps) {
  const [request, setRequest] = useState<typeof Request.Type | null>(null);
  const busy = useRef<boolean>(false);
  const typed = useRef<{ highlight: CardHighlight; note: string } | null>(null);
  const control = useRef(highlights);
  control.current = highlights;

  useScoped(
    () =>
      resource(() => {
        if (!highlightControlsRef) {
          return;
        }
        const ask = (kind: (typeof Request.Type)["kind"]) =>
          setRequest((last) => ({ kind, seq: (last?.seq ?? 0) + 1 }));
        highlightControlsRef.current = {
          dismiss: () => {
            if (!busy.current) {
              return false;
            }
            ask("dismiss");
            return true;
          },
          highlightSelection: () => ask("highlight"),
        };
        return () => {
          highlightControlsRef.current = null;
        };
      }),
    [highlightControlsRef]
  );
  // A note still being typed when the reader closes is saved.
  useScoped(
    () =>
      resource(() => () => {
        if (typed.current && control.current) {
          fire(
            control.current.updateNote(
              typed.current.highlight,
              typed.current.note
            )
          );
        }
      }),
    []
  );

  const handle = (event: typeof Events.Type) => {
    switch (event._tag) {
      case "Busy":
        busy.current = event.busy;
        break;
      case "Retried":
        onRetry?.();
        break;
      case "Typed":
        typed.current = event;
        break;
      case "Created":
        if (highlights) {
          fire(highlights.create(event.input));
        }
        break;
      case "SavedNote":
        typed.current = null;
        if (highlights) {
          fire(highlights.updateNote(event.highlight, event.note));
        }
        break;
      default:
        typed.current = null;
        if (highlights) {
          fire(highlights.remove(event.highlight));
        }
        break;
    }
  };

  return (
    <EffectView
      component={Reader}
      onEmit={handle}
      props={{
        canRetry: onRetry !== undefined,
        card,
        full: highlights?.isFull ?? false,
        highlights: highlights
          ? (highlights.highlights ?? NO_HIGHLIGHTS)
          : null,
        jump: highlightJump ?? null,
        request,
        retrying: retrying ?? false,
        title: title ?? null,
      }}
    />
  );
}
