import type { CardType } from "@teak/shared/constants";
import {
  DEMO_CARD_TYPES,
  DEMO_CARDS_BY_ID,
  type DemoCard,
  noteParts,
  SHORT_NOTE,
} from "../lib/home-demo-cards";

const tagClass =
  "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 whitespace-nowrap hover:underline";
const savedTagClass = `${tagClass} bg-secondary text-secondary-foreground`;
/** A tag Teak suggests, which one click adds in the app. */
const suggestedTagClass = `${tagClass} text-muted-foreground outline-1 -outline-offset-1 outline-dashed outline-border hover:text-foreground [&_svg]:size-3`;
const DAY_MS = 86_400_000;
const activeChipClass =
  "inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-primary px-2.5 font-medium whitespace-nowrap text-primary-foreground transition-all hover:bg-primary/90 [&_svg]:size-3.5";

interface FilterState {
  favorites: boolean;
  keywords: string[];
  query: string;
  trash: boolean;
  types: CardType[];
}

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
) => {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
};

export function mountHomeAppDemo(root: HTMLElement) {
  const $ = <T extends Element>(selector: string) =>
    root.querySelector<T>(selector) as T;

  const grid = $<HTMLElement>("[data-demo-grid]");
  const noteItem = $<HTMLElement>("[data-demo-note-item]");
  const filters = $<HTMLElement>("[data-demo-filters]");
  const activeChips = $<HTMLElement>("[data-demo-active-chips]");
  const queryInput = $<HTMLInputElement>("[data-demo-query]");
  const clearChip = $<HTMLButtonElement>("[data-chip-clear]");
  const empty = $<HTMLElement>("[data-demo-empty]");
  const panel = $<HTMLElement>("[data-demo-panel]");

  const state: FilterState = {
    favorites: false,
    keywords: [],
    query: "",
    trash: false,
    types: [],
  };
  let searchFocused = false;
  let noteCount = 0;
  let openCardId: string | null = null;

  const icon = (key: string) => {
    const template = root.querySelector<HTMLTemplateElement>(
      `template[data-demo-icon="${key}"]`
    );
    return template
      ? template.content.cloneNode(true)
      : document.createTextNode("");
  };

  const cardButtons = () => [
    ...grid.querySelectorAll<HTMLButtonElement>("[data-card-id]"),
  ];

  /** The cards on this page in the order they're drawn, then saved notes. */
  const cards: Record<string, DemoCard> = {};
  for (const { dataset } of cardButtons()) {
    const card = DEMO_CARDS_BY_ID.get(dataset.cardId ?? "");
    if (card) {
      cards[card.id] = card;
    }
  }

  const hasFilters = () =>
    state.favorites ||
    state.trash ||
    state.types.length > 0 ||
    state.keywords.length > 0;

  const matches = (button: HTMLButtonElement) => {
    const card = cards[button.dataset.cardId ?? ""];
    if (!card || state.trash) {
      return false;
    }
    if (state.types.length > 0 && !state.types.includes(card.type)) {
      return false;
    }
    if (state.favorites && !("favorite" in button.dataset)) {
      return false;
    }
    const tags = [...(card.tags ?? []), ...(card.aiTags ?? [])];
    if (!state.keywords.every((keyword) => tags.includes(keyword))) {
      return false;
    }
    const haystack = button.dataset.search ?? "";
    return state.query
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .every((word) => haystack.includes(word));
  };

  const addActiveChip = (
    iconKey: string | null,
    label: string,
    onClick: () => void
  ) => {
    const chip = el("button", activeChipClass);
    chip.type = "button";
    if (iconKey) {
      chip.append(icon(iconKey));
    }
    chip.append(el("span", undefined, label));
    chip.addEventListener("mousedown", (event) => event.preventDefault());
    chip.addEventListener("click", onClick);
    activeChips.append(chip);
  };

  const render = () => {
    const filtered = hasFilters() || state.query.trim().length > 0;

    activeChips.replaceChildren();
    for (const keyword of state.keywords) {
      addActiveChip("hash", keyword, () => {
        state.keywords = state.keywords.filter((item) => item !== keyword);
        render();
      });
    }
    for (const type of state.types) {
      addActiveChip(type, DEMO_CARD_TYPES[type].label, () => {
        state.types = state.types.filter((item) => item !== type);
        render();
      });
    }
    if (state.favorites) {
      addActiveChip("heart", "Favorites", () => {
        state.favorites = false;
        render();
      });
    }
    if (state.trash) {
      addActiveChip("trash", "Trash", () => {
        state.trash = false;
        render();
      });
    }

    for (const chip of root.querySelectorAll<HTMLButtonElement>(
      "[data-chip-type]"
    )) {
      chip.hidden = state.types.includes(chip.dataset.chipType as CardType);
    }
    $<HTMLButtonElement>("[data-chip-favorites]").hidden = state.favorites;
    $<HTMLButtonElement>("[data-chip-trash]").hidden = state.trash;
    clearChip.hidden = !filtered;
    filters.hidden = !(searchFocused || filtered);

    let visibleCount = 0;
    for (const button of cardButtons()) {
      const visible = matches(button);
      (button.parentElement as HTMLElement).hidden = !visible;
      visibleCount += visible ? 1 : 0;
    }
    noteItem.hidden = state.trash;
    grid.toggleAttribute("data-filtered", filtered);
    grid.hidden = visibleCount === 0;
    empty.hidden = visibleCount > 0;
  };

  const clearAll = () => {
    state.favorites = false;
    state.keywords = [];
    state.query = "";
    state.trash = false;
    state.types = [];
    queryInput.value = "";
    render();
  };

  const searchForm = $<HTMLFormElement>("[data-demo-search]");
  searchForm.addEventListener("submit", (event) => event.preventDefault());
  queryInput.addEventListener("input", () => {
    state.query = queryInput.value;
    render();
  });
  queryInput.addEventListener("focus", () => {
    searchFocused = true;
    render();
  });
  queryInput.addEventListener("blur", () => {
    searchFocused = false;
    render();
  });
  queryInput.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      clearAll();
      queryInput.blur();
    }
  });

  for (const chip of filters.querySelectorAll<HTMLButtonElement>("button")) {
    chip.addEventListener("mousedown", (event) => event.preventDefault());
  }
  for (const chip of root.querySelectorAll<HTMLButtonElement>(
    "[data-chip-type]"
  )) {
    chip.addEventListener("click", () => {
      state.types = [...state.types, chip.dataset.chipType as CardType];
      render();
    });
  }
  $<HTMLButtonElement>("[data-chip-favorites]").addEventListener(
    "click",
    () => {
      state.favorites = true;
      render();
    }
  );
  $<HTMLButtonElement>("[data-chip-trash]").addEventListener("click", () => {
    state.trash = true;
    render();
  });
  clearChip.addEventListener("click", clearAll);
  $<HTMLButtonElement>("[data-demo-clear]").addEventListener("click", clearAll);

  const noteForm = $<HTMLFormElement>("[data-demo-note]");
  const noteInput = $<HTMLTextAreaElement>("[data-demo-note-input]");
  const noteActions = $<HTMLElement>("[data-demo-note-actions]");
  const saveNote = () => {
    const content = noteInput.value.trim();
    if (!content) {
      return;
    }
    noteCount += 1;
    const id = `note-${noteCount}`;
    cards[id] = {
      id,
      type: "text",
      content,
      summary:
        "Your note, saved to the library. Teak adds a summary and tags in the background.",
      aiTags: ["note"],
    };

    const item = el("div", "demo-item");
    item.dataset.cardItem = id;
    const button = el("button", "demo-card");
    button.type = "button";
    button.dataset.cardId = id;
    button.dataset.type = "text";
    button.dataset.search = `${content} text note`.toLowerCase();
    button.setAttribute("aria-label", `Text: ${content}`);
    // The same tile and favorite chip as a server-rendered note
    // (HomeAppDemo.astro).
    const body = el(
      "span",
      "relative flex aspect-[4/3] w-full flex-col overflow-hidden rounded-[14px] border border-border/80 bg-card p-4"
    );
    const { body: text, heading } = noteParts(content);
    if (!heading && text.length <= SHORT_NOTE) {
      body.append(
        el(
          "span",
          "flex flex-1 items-center leading-normal font-semibold text-balance break-words",
          text
        )
      );
    } else {
      const words = el(
        "span",
        "min-h-0 flex-1 space-y-1.5 overflow-hidden [mask-image:linear-gradient(to_bottom,#000_65%,transparent)]"
      );
      if (heading) {
        words.append(
          el(
            "span",
            "line-clamp-2 block leading-normal font-semibold break-words",
            heading
          )
        );
      }
      words.append(
        el(
          "span",
          `block leading-normal whitespace-pre-line break-words${heading ? " text-muted-foreground" : ""}`,
          text
        )
      );
      body.append(words);
    }
    const corner = el(
      "span",
      "pointer-events-none absolute right-2 bottom-2 z-10"
    );
    const heart = el("span", "demo-heart");
    heart.append(icon("heart"));
    corner.append(heart);
    button.append(body, corner);
    item.append(button);
    noteItem.after(item);

    noteInput.value = "";
    noteActions.hidden = true;
    render();
  };
  noteInput.addEventListener("input", () => {
    noteActions.hidden = noteInput.value.trim().length === 0;
  });
  noteInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      saveNote();
    }
  });
  noteForm.addEventListener("submit", (event) => {
    event.preventDefault();
    saveNote();
  });

  const panelTitle = $<HTMLElement>("[data-demo-panel-title]");
  const panelType = $<HTMLButtonElement>("[data-demo-panel-type]");
  const panelPreview = $<HTMLElement>("[data-demo-panel-preview]");
  const panelSummary = $<HTMLElement>("[data-demo-panel-summary]");
  const panelBadges = $<HTMLElement>("[data-demo-panel-badges]");
  const notesSection = $<HTMLElement>("[data-demo-panel-notes-section]");
  const panelColors = $<HTMLElement>("[data-demo-panel-colors]");
  const colorsRow = $<HTMLElement>("[data-demo-panel-colors-row]");
  const folderRow = $<HTMLElement>("[data-demo-panel-folder-row]");
  const panelAdded = $<HTMLElement>("[data-demo-panel-added]");
  const panelFile = $<HTMLElement>("[data-demo-panel-file]");
  const fileRow = $<HTMLElement>("[data-demo-panel-file-row]");
  const favoriteAction = $<HTMLButtonElement>("[data-demo-panel-favorite]");
  const copyAction = $<HTMLButtonElement>("[data-demo-panel-copy]");
  const linkAction = $<HTMLAnchorElement>("[data-demo-panel-link]");
  const downloadAction = $<HTMLAnchorElement>("[data-demo-panel-download]");
  const editAction = $<HTMLAnchorElement>("[data-demo-panel-edit]");
  const panelSite = $<HTMLElement>("[data-demo-panel-site]");
  const siteRow = $<HTMLElement>("[data-demo-panel-site-row]");
  const panelScroller = $<HTMLElement>("[data-demo-panel-scroller]");
  const closeButton = $<HTMLButtonElement>("[data-demo-close]");
  const previousButton = $<HTMLButtonElement>("[data-demo-previous]");
  const nextButton = $<HTMLButtonElement>("[data-demo-next]");
  const main = $<HTMLElement>("[data-demo-main]");

  const cardButton = (id: string) =>
    grid.querySelector<HTMLButtonElement>(`[data-card-id="${id}"]`);

  const renderPreview = (card: DemoCard) => {
    panelPreview.replaceChildren();
    const image = card.image;

    if (
      (card.type === "image" ||
        card.type === "video" ||
        card.type === "document") &&
      image
    ) {
      const frame = el("span", "relative block w-full overflow-hidden");
      frame.style.aspectRatio = `${image.width / image.height}`;
      const img = el("img", "h-full w-full object-cover");
      img.src = image.full ?? image.src;
      img.alt = card.content ?? card.title ?? "";
      frame.append(img);
      if (card.type === "video") {
        const overlay = el(
          "span",
          "absolute inset-0 flex items-center justify-center bg-black/20"
        );
        const circle = el(
          "span",
          "rounded-full bg-black/50 p-3 text-white [&_svg]:size-8"
        );
        circle.append(icon("play"));
        overlay.append(circle);
        frame.append(overlay);
      }
      panelPreview.append(frame);
      return;
    }

    if (card.type === "link") {
      if (image) {
        const img = el("img", "block w-full object-cover");
        img.src = image.src;
        img.alt = "";
        panelPreview.append(img);
      }
      return;
    }

    if (card.type === "palette") {
      const wrap = el(
        "span",
        "mx-6 mt-6 grid w-full grid-cols-5 overflow-hidden rounded-2xl border"
      );
      for (const hex of card.colors ?? []) {
        const swatch = el(
          "span",
          "flex h-40 items-end justify-center pb-3 text-[11px] font-medium"
        );
        swatch.style.backgroundColor = hex;
        const label = el(
          "span",
          "rounded-full bg-background/90 px-1.5 py-0.5 text-foreground",
          hex
        );
        swatch.append(label);
        wrap.append(swatch);
      }
      panelPreview.append(wrap);
      return;
    }

    if (card.type === "audio") {
      const player = el(
        "span",
        "mx-6 mt-6 flex h-16 w-full items-center gap-3 rounded-full border bg-card pr-5 pl-2.5"
      );
      const play = el(
        "span",
        "flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground [&_svg]:size-4 [&_svg_*]:fill-current"
      );
      play.append(icon("play"));
      const bars = el(
        "span",
        "flex h-8 min-w-0 flex-1 items-center justify-between overflow-hidden"
      );
      const source = cardButton(card.id)?.querySelectorAll<HTMLElement>(
        "[style*='height']"
      );
      for (const bar of source ?? []) {
        bars.append(bar.cloneNode(true));
      }
      player.append(
        play,
        bars,
        el("span", "text-xs text-muted-foreground tabular-nums", card.duration)
      );
      panelPreview.append(player);
      return;
    }

    if (card.type === "quote") {
      const wrap = el(
        "span",
        "relative mx-10 my-12 block text-center text-2xl leading-[1.35] font-medium text-balance italic"
      );
      const markClass =
        "pointer-events-none absolute font-serif text-6xl leading-none text-muted-foreground/20 select-none";
      const [opening, closing] = [
        el("span", `${markClass} -top-8 -left-4`, "\u201C"),
        el("span", `${markClass} -right-4 -bottom-12`, "\u201D"),
      ];
      opening.ariaHidden = "true";
      closing.ariaHidden = "true";
      wrap.append(opening, card.content ?? "", closing);
      panelPreview.append(wrap);
      return;
    }

    panelPreview.append(
      el(
        "span",
        "w-full px-6 pt-8 pb-6 text-base leading-relaxed whitespace-pre-wrap",
        card.content
      )
    );
  };

  /** One of the visitor's own notes is from now, the others a day apart. */
  const addedOn = (id: string) => {
    const age = id.startsWith("note-") ? 0 : Object.keys(cards).indexOf(id) + 1;
    return new Date(Date.now() - age * DAY_MS).toLocaleDateString("en-US", {
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      month: "short",
      year: "numeric",
    });
  };

  const renderFavorite = (id: string) => {
    const isFavorite = "favorite" in (cardButton(id)?.dataset ?? {});
    favoriteAction.setAttribute(
      "aria-label",
      isFavorite ? "Unfavorite" : "Favorite"
    );
    favoriteAction.classList.toggle("demo-filled", isFavorite);
  };

  const addTag = (className: string, content: Node[], onClick: () => void) => {
    const tag = el("button", className);
    tag.type = "button";
    tag.append(...content);
    tag.addEventListener("click", onClick);
    panelBadges.append(tag);
  };

  const shownCards = () =>
    cardButtons().filter((button) => !button.parentElement?.hidden);

  /** Rings the open card's tile and keeps it in sight as the library narrows. */
  const markOpenCard = () => {
    grid.toggleAttribute("data-beside", openCardId !== null);
    main.scrollTop = 0;
    const shown = shownCards();
    for (const button of cardButtons()) {
      if (button.dataset.cardId === openCardId) {
        button.setAttribute("aria-current", "true");
        const below =
          button.getBoundingClientRect().bottom -
          main.getBoundingClientRect().bottom;
        main.scrollTop = Math.max(0, below + 16);
      } else {
        button.removeAttribute("aria-current");
      }
    }
    const at = shown.findIndex(({ dataset }) => dataset.cardId === openCardId);
    previousButton.disabled = at <= 0;
    nextButton.disabled = at === -1 || at === shown.length - 1;
  };

  const closeCard = () => {
    const tile = openCardId ? cardButton(openCardId) : null;
    panel.hidden = true;
    openCardId = null;
    markOpenCard();
    tile?.focus({ preventScroll: true });
  };

  const filterFromPanel = (apply: () => void) => {
    apply();
    closeCard();
    render();
  };

  const filterByKeyword = (tag: string) => () =>
    filterFromPanel(() => {
      if (!state.keywords.includes(tag)) {
        state.keywords = [...state.keywords, tag];
      }
    });

  const openCard = (id: string) => {
    const card = cards[id];
    if (!card) {
      return;
    }
    openCardId = id;
    // A note or a quote is its own title, so only a screen reader hears one.
    panelTitle.classList.toggle(
      "sr-only",
      card.type === "text" || card.type === "quote"
    );
    panelTitle.textContent =
      card.title ?? card.content ?? DEMO_CARD_TYPES[card.type].label;
    panelType.replaceChildren(
      icon(card.type),
      el("span", undefined, DEMO_CARD_TYPES[card.type].label)
    );
    panelSite.replaceChildren();
    siteRow.hidden = !card.url;
    if (card.url) {
      if (card.favicon) {
        const favicon = el("img", "size-4 rounded");
        favicon.src = card.favicon;
        favicon.alt = "";
        panelSite.append(favicon);
      }
      panelSite.append(
        el("span", "truncate", card.url.replace(/^https?:\/\/(www\.)?/, ""))
      );
    }
    panelSummary.textContent = card.summary ?? "";
    renderPreview(card);

    panelBadges.replaceChildren();
    for (const tag of card.tags ?? []) {
      addTag(savedTagClass, [el("span", undefined, tag)], filterByKeyword(tag));
    }
    for (const tag of card.aiTags ?? []) {
      if (card.tags?.includes(tag)) {
        continue;
      }
      addTag(
        suggestedTagClass,
        [icon("plus"), el("span", undefined, tag)],
        filterByKeyword(tag)
      );
    }
    // A note or a quote is edited in place, so it has no notes of its own.
    notesSection.hidden = card.type === "text" || card.type === "quote";

    panelColors.replaceChildren();
    if (card.type !== "palette") {
      for (const hex of card.colors ?? []) {
        const dot = el(
          "span",
          "size-4.5 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)]"
        );
        dot.style.backgroundColor = hex;
        dot.title = hex;
        panelColors.append(dot);
      }
    }
    colorsRow.hidden = panelColors.childElementCount === 0;
    folderRow.hidden = !card.folder;
    panelAdded.textContent = addedOn(id);
    const fileName = card.type === "link" ? undefined : card.title;
    panelFile.textContent = fileName ?? "";
    fileRow.hidden = !fileName;

    renderFavorite(id);
    const file = card.type === "link" ? undefined : card.image;
    linkAction.hidden = !card.url;
    editAction.hidden = card.type !== "text";
    if (card.url) {
      linkAction.href = card.url;
    }
    downloadAction.hidden = !file;
    if (file) {
      downloadAction.href = file.full ?? file.src;
    }
    copyAction.setAttribute("aria-label", "Copy");
    copyAction.classList.remove("text-primary");
    panel.hidden = false;
    panelScroller.scrollTop = 0;
    markOpenCard();
    panel.focus({ preventScroll: true });
  };

  const step = (by: number) => {
    const shown = shownCards();
    const at = shown.findIndex(({ dataset }) => dataset.cardId === openCardId);
    const next = at === -1 ? undefined : shown[at + by]?.dataset.cardId;
    if (next) {
      openCard(next);
    }
  };

  grid.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "[data-card-id]"
    );
    if (button?.dataset.cardId) {
      openCard(button.dataset.cardId);
    }
  });
  favoriteAction.addEventListener("click", () => {
    const button = openCardId ? cardButton(openCardId) : null;
    if (!(button && openCardId)) {
      return;
    }
    button.toggleAttribute("data-favorite");
    renderFavorite(openCardId);
    render();
    markOpenCard();
  });
  panelType.addEventListener("click", () => {
    const card = openCardId ? cards[openCardId] : null;
    if (!card) {
      return;
    }
    filterFromPanel(() => {
      if (!state.types.includes(card.type)) {
        state.types = [...state.types, card.type];
      }
    });
  });
  copyAction.addEventListener("click", () => {
    const card = openCardId ? cards[openCardId] : null;
    const text = card?.url ?? card?.content ?? card?.title;
    if (!text) {
      return;
    }
    navigator.clipboard
      .writeText(text)
      .then(() => {
        copyAction.setAttribute("aria-label", "Copied");
        copyAction.classList.add("text-primary");
      })
      .catch(() => undefined);
  });
  closeButton.addEventListener("click", closeCard);
  previousButton.addEventListener("click", () => step(-1));
  nextButton.addEventListener("click", () => step(1));
  // On a phone the dimmed strip over the sheet is the panel's own.
  panel.addEventListener("click", (event) => {
    if (event.target === panel) {
      closeCard();
    }
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      step(event.key === "ArrowLeft" ? -1 : 1);
    }
  });
  root.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      openCardId &&
      event.target !== queryInput &&
      event.target !== noteInput
    ) {
      closeCard();
    }
  });

  render();
}
