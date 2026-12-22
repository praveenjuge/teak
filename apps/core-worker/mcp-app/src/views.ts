import * as Schema from "effect/Schema";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import {
  type AppTranslator,
  createAppTranslator,
  LocaleSchema,
  MessagesSchema,
} from "./i18n";
import { CardView, type ListSource, type TeakCard } from "./model";

const Message = UiSchema.TaggedEnum({
  FailedImage: { src: Schema.String },
  PressedLink: { url: Schema.String },
});

export const TeakViewEvents = UiSchema.TaggedEnum({
  Opened: { url: Schema.String },
});

type H = Html.H<typeof Message.Type>;

interface Shown {
  /** Images the sandbox refused; the text preview stays in their place. */
  readonly failed: readonly string[];
  readonly t: AppTranslator;
}

const MAX_EXCERPT = 280;
const MARKDOWN_PREFIX = /^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?)/u;

const isTextCard = (card: TeakCard) =>
  card.type === "text" || card.type === "quote";

const excerpt = (card: TeakCard, withoutTitle = false): string | null => {
  if (!isTextCard(card)) {
    return null;
  }
  const lines = card.content
    .split("\n")
    .map((line) => line.replace(MARKDOWN_PREFIX, "").trimEnd());
  const first = lines.findIndex((line) => line.trim());
  if (withoutTitle && first >= 0 && lines[first]?.trim() === card.title) {
    lines.splice(first, 1);
  }
  const body = lines.join("\n").trim();
  if (!body) {
    return null;
  }
  return body.length > MAX_EXCERPT ? `${body.slice(0, MAX_EXCERPT)}…` : body;
};

const swatches = (h: H, card: TeakCard) =>
  card.colors.length > 0 &&
  h.div.class("swatches").children(
    card.colors.slice(0, 8).map((color) =>
      h.span
        .attr("title", color.name ?? color.hex)
        .class("swatch")
        .style({ backgroundColor: color.hex })
    )
  );

const cardImage = (h: H, { failed }: Shown, card: TeakCard, name: string) =>
  card.imageUrl &&
  !failed.includes(card.imageUrl) &&
  h.img
    // `src` goes last: the image loads with the attributes set before it.
    .attrs({
      alt: card.title ?? "",
      decoding: "async",
      referrerpolicy: "no-referrer",
      src: card.imageUrl,
    })
    .class(name)
    .on("error", Message.FailedImage({ src: card.imageUrl }));

const excerptText = (h: H, card: TeakCard, text: string) =>
  h.p.class(card.type === "quote" ? "excerpt quote" : "excerpt").children(text);

const preview = (h: H, card: TeakCard) => {
  if (card.type === "palette" && card.colors.length > 0) {
    return h.div
      .class("palette")
      .children(
        card.colors
          .slice(0, 8)
          .map((color) => h.span.style({ backgroundColor: color.hex }))
      );
  }
  const text = excerpt(card);
  return text && excerptText(h, card, text);
};

const meta = (h: H, { t }: Shown, card: TeakCard) =>
  h.p.class("meta").children(card.siteName ?? t(`cards.types.${card.type}`));

const icon = (h: H, d: string) =>
  h.svg
    .attrs({ "aria-hidden": "true", viewBox: "0 0 24 24" })
    .children(h.path.attr("d", d));

const metaRow = (h: H, shown: Shown, card: TeakCard) =>
  h.div.class("row").children(
    meta(h, shown, card),
    card.isFavorited &&
      h.span
        .attrs({ "aria-label": shown.t("mcpApp.favorite"), role: "img" })
        .class("favorite")
        .children(
          icon(
            h,
            "M12 21s-7.5-4.6-9.5-9.2C1.2 8.6 3.3 5 6.8 5c2.1 0 3.6 1.2 4.4 2.5h1.6C13.6 6.2 15.1 5 17.2 5c3.5 0 5.6 3.6 4.3 6.8C19.5 16.4 12 21 12 21z"
          )
        )
  );

const cardTile = (h: H, shown: Shown, card: TeakCard) => {
  const target = card.appUrl ?? card.url;
  const body = [
    cardImage(h, shown, card, "tile-image"),
    !card.imageUrl && preview(h, card),
    h.div
      .class("tile-text")
      .children(
        card.title &&
          !(isTextCard(card) && excerpt(card)) &&
          h.p.class("title").children(card.title),
        metaRow(h, shown, card)
      ),
  ];
  return target
    ? h.button
        .key(card.id)
        .attrs({ title: shown.t("mcpApp.openInTeak"), type: "button" })
        .class("tile")
        .on("click", Message.PressedLink({ url: target }))
        .children(body)
    : h.div.key(card.id).class("tile").children(body);
};

const linkButton = (h: H, name: string, label: string, url: string) =>
  h.button
    .attr("type", "button")
    .class(name)
    .on("click", Message.PressedLink({ url }))
    .children(label);

const actions = (h: H, { t }: Shown, card: TeakCard) =>
  h.div
    .class("actions")
    .children(
      card.appUrl &&
        linkButton(h, "button primary", t("mcpApp.openInTeak"), card.appUrl),
      card.url && linkButton(h, "button", t("mcpApp.visitSource"), card.url)
    );

const listTitle = (
  t: AppTranslator,
  source: ListSource,
  query: string | null
): string => {
  if (source === "favorites") {
    return t("mcpApp.favoritesTitle");
  }
  if (source === "pinned") {
    return t("mcpApp.pinnedTitle");
  }
  if (source === "recent") {
    return t("mcpApp.recentTitle");
  }
  return query
    ? t("mcpApp.searchTitle", { query })
    : t("mcpApp.searchTitleNoQuery");
};

const listView = (
  h: H,
  shown: Shown,
  { cards, query, source }: Extract<CardView, { kind: "list" }>
) =>
  h.section
    .class("list")
    .children(
      h.header
        .class("list-header")
        .children(
          h.h1.children(listTitle(shown.t, source, query)),
          h.span
            .class("count")
            .children(shown.t("mcpApp.cardCount", { count: cards.length }))
        ),
      cards.length === 0
        ? h.p.class("empty").children(shown.t("mcpApp.empty"))
        : h.div
            .class("grid")
            .children(cards.map((card) => cardTile(h, shown, card)))
    );

const cardDetail = (h: H, shown: Shown, card: TeakCard) => {
  const isQuote = card.type === "quote";
  const text = excerpt(card, !isQuote);
  const titled = (title: string, body: string | null) =>
    body && h.section.children(h.h2.children(title), h.p.children(body));
  return h.article
    .class("detail")
    .children(
      cardImage(h, shown, card, "detail-image"),
      card.type === "palette" && preview(h, card),
      h.div
        .class("detail-body")
        .children(
          metaRow(h, shown, card),
          card.title && !(isQuote && text) && h.h1.children(card.title),
          text && excerptText(h, card, text),
          titled(shown.t("mcpApp.summary"), card.aiSummary),
          titled(shown.t("mcpApp.notes"), card.notes),
          card.type !== "palette" && swatches(h, card),
          card.tags.length > 0 &&
            h.ul
              .class("tags")
              .children(
                card.tags.slice(0, 12).map((tag) => h.li.children(`#${tag}`))
              ),
          actions(h, shown, card)
        )
    );
};

const savedCard = (h: H, shown: Shown, card: TeakCard, resaved: boolean) =>
  h.article
    .class("saved")
    .children(
      (card.imageUrl || card.colors.length > 0) &&
        h.div
          .class("saved-thumb")
          .children(
            cardImage(h, shown, card, "thumb-image"),
            !card.imageUrl && swatches(h, card)
          ),
      h.div
        .class("saved-body")
        .children(
          h.p
            .class("status")
            .children(
              icon(h, "M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6 11.2-11.2-1.4-1.4z"),
              shown.t(resaved ? "mcpApp.resavedTitle" : "mcpApp.savedTitle")
            ),
          card.title && h.p.class("title").children(card.title),
          meta(h, shown, card),
          actions(h, shown, card)
        )
    );

/** What a tool returned, as cards. Asks its parent to open a pressed link. */
export const TeakView = Html.component({
  name: "TeakView",
  props: Schema.Struct({
    locale: LocaleSchema,
    messages: MessagesSchema,
    view: CardView,
  }),
  model: Schema.Struct({ failed: Schema.Array(Schema.String) }),
  message: Message,
  events: TeakViewEvents,
}).make({
  init: () => ({ failed: [] }),
  update: {
    FailedImage: ($, { src }) => $.evolve({ failed: [...$.model.failed, src] }),
    PressedLink: ($, { url }) => $.emit(TeakViewEvents.Opened({ url })),
  },
  view: (h, { failed }) => {
    const { locale, messages, view } = h.props;
    const t = createAppTranslator(locale, messages);
    const shown = { failed, t };
    switch (view.kind) {
      case "list":
        return listView(h, shown, view);
      case "card":
        return cardDetail(h, shown, view.card);
      case "saved":
        return savedCard(h, shown, view.card, view.resaved);
      case "error":
        return h.p.class("empty").children(t("mcpApp.error"));
      default:
        return h.p
          .attr("aria-busy", "true")
          .class("empty")
          .children(t("mcpApp.loading"));
    }
  },
});
