import {
  BULK_CARD_OPERATIONS,
  PUBLIC_API_MAX_BULK_ITEMS,
} from "@teak/api/contract";
import { FOLDER_COLORS } from "@teak/shared/folders";
import { MAX_PINNED_CARDS } from "@teak/shared/pins";
import { THUMBNAIL_MAX_BYTES } from "@teak/shared/thumbnails";
import { formatBytes } from "@teak/shared/utils/formatBytes";
import { Effect, Option } from "effect";
import { Argument, Command, Completions, Flag, GlobalFlag } from "effect/cli";
import {
  action,
  CommandFailed,
  GLOBAL_SETTINGS,
  Json,
  optionalArgument,
  parsed,
  repeated,
  required,
  text,
  toggle,
  variadic,
  type WorkServices,
} from "./commandKit";
import type { InvalidArgumentError } from "./errors";
import {
  describeCli,
  describeCommand,
  examplesFor,
  findCommand,
  SHELLS,
  writeCommandSearch,
} from "./help";
import {
  addHighlight,
  CONTENT_KINDS,
  changeFolderCards,
  createFolder,
  deleteCards,
  deleteFolders,
  downloadCard,
  downloadExport,
  editTags,
  exportStatus,
  findDuplicateCard,
  folderRuleRunStatus,
  listFolders,
  listHighlights,
  noteHighlight,
  openCard,
  refreshCards,
  removeHighlights,
  restoreCards,
  setCardsArchived,
  setCardThumbnail,
  setFolderRules,
  showCardContent,
  showCardLinks,
  showFolder,
  startExport,
  startTagOperation,
  tagOperationStatus,
  undoFolderRuleRun,
  updateFolder,
  whoami,
} from "./library";
import { CLI_OPERATIONS } from "./operations";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  formatDuration,
  hiddenCursorFlag,
  listOptions,
  oneOf,
  parseDuration,
  parseLimit,
  parsePaletteColor,
  parseSince,
  parseType,
} from "./options";
import {
  type GlobalOptions,
  login,
  logout,
  print,
  printStatus,
  printTip,
  VERSION,
  warn,
  write,
} from "./runtime";
import {
  createCard,
  favoriteCard,
  listChanges,
  listTags,
  markCardDone,
  pinCard,
  reorderPins,
  runBulk,
  savePdf,
  showAuthStatus,
  showCard,
  updateCard,
  writeCards,
} from "./work";

// The whole command tree on effect/cli. Each card command is built by one
// function, so `teak cards <name>` and its top-level shortcut (`teak ls`,
// `teak rm`…) can't drift apart.

/** The top-level shortcuts and the `teak cards` command each one runs. */
export const SHORTCUTS: Record<string, string> = {
  ls: "list",
  search: "search",
  similar: "similar",
  trash: "trash",
  add: "create",
  rm: "delete",
  restore: "restore",
  refresh: "refresh",
  archive: "archive",
  unarchive: "unarchive",
  content: "content",
  links: "links",
  open: "open",
  download: "download",
  fav: "favorite",
  unfav: "unfavorite",
  pin: "pin",
  unpin: "unpin",
  done: "done",
  todo: "todo",
};

/** The `teak cards` command a path names: `rm` is `cards delete`. */
const canonicalPath = (path: string) =>
  SHORTCUTS[path] ? `cards ${SHORTCUTS[path]}` : path;

/** Whether a command can change the library: it calls more than reads. */
export const changesData = (path: string) =>
  (CLI_OPERATIONS[canonicalPath(path)] ?? []).some(
    (operation) => !/^(get|list|find)/.test(operation)
  );

/** A command's handler, knowing its path for errors and its kind of work. */
/** A command's work as an Effect. */
type Job = Effect.Effect<unknown, unknown, WorkServices>;

const act = <T extends object>(
  path: string,
  work: Parameters<typeof action<T>>[1]
) => action<T>(path, work, changesData(path));

/** A renamed command or flag: still works, says its new name to a person. */
const warnDeprecated = (message: string, options: GlobalOptions) =>
  warn(message, options);

/** Description, then the examples of the command a path names. */
const describe =
  (description: string, path: string) =>
  <C extends Command.Command.Any>(command: C): C =>
    command.pipe(
      Command.withDescription(description),
      Command.withExamples(examplesFor(canonicalPath(path)))
    ) as C;

const waitFlags = (wait: string) => ({
  wait: toggle("wait", wait),
  timeout: parsed(
    "timeout",
    `with --wait, stop waiting after this long (default ${formatDuration(DEFAULT_WAIT_TIMEOUT_MS)})`,
    parseDuration,
    { metavar: "DURATION" }
  ),
});

const dryRunFlag = () =>
  toggle(
    "dry-run",
    "say how many cards in your library have the tag; change nothing"
  );

const yesFlag = (description = "don't ask for confirmation") =>
  toggle("yes", description, { alias: "y" });

const cardId = () => required("id", "a card id");
const cardIds = () => variadic("ids", "card ids");

type Build = (path: string, name: string) => Command.Command.Any;

const listBuilder =
  (description: string, extra: Record<string, unknown> = {}): Build =>
  (path, name) =>
    Command.make(
      name,
      listOptions(),
      act(path, (options) => writeCards({ ...options, ...extra }))
    ).pipe(describe(description, path));

const searchBuilder: Build = (path, name) =>
  Command.make(
    name,
    {
      search: optionalArgument("query", "search text, the same as --query"),
      ...listOptions(),
    },
    act(path, ({ search, ...options }) =>
      writeCards({ ...options, query: search || options.query }, "search")
    )
  ).pipe(
    describe(
      "Search cards, e.g. 'site:github.com tag:design' or \"design -tag:old\"",
      path
    )
  );

const similarBuilder: Build = (path, name) =>
  Command.make(
    name,
    { id: cardId(), ...listOptions() },
    act(path, ({ id, ...options }) =>
      writeCards({ ...options, similarTo: id }, "similar")
    )
  ).pipe(describe("List the cards closest in meaning to a card", path));

const createBuilder: Build = (path, name) =>
  Command.make(
    name,
    {
      content: optionalArgument(
        "content",
        "text, a URL, or a file path; reads stdin if omitted"
      ),
      url: text("url", "save a link; any text becomes its content", {
        metavar: "URL",
      }),
      file: text("file", "upload a file", { metavar: "PATH" }),
      tags: text("tags", "comma-separated tags", { metavar: "tags" }),
      notes: text("notes", "notes to add to the card", { metavar: "notes" }),
      sourceUrl: text(
        "source-url",
        "the page the text came from; it stays text, not a link",
        { metavar: "URL" }
      ),
      sourceTitle: text("source-title", "the title of that page", {
        metavar: "title",
      }),
      type: parsed(
        "type",
        "card type; omit to let Teak detect links, quotes, and palettes",
        parseType,
        { metavar: "type" }
      ),
    },
    act(path, ({ content, ...options }) => createCard(content, options))
  ).pipe(describe("Save text, a link, or a file as a card", path));

const deleteBuilder: Build = (path, name) =>
  Command.make(
    name,
    {
      ids: cardIds(),
      permanent: toggle(
        "permanent",
        "delete forever instead of moving to Trash"
      ),
      yes: yesFlag("skip the confirmation for --permanent"),
    },
    act(path, ({ ids, ...options }) => deleteCards(ids, options))
  ).pipe(describe("Move cards to Trash, or delete them forever", path));

const idsBuilder =
  (
    description: string,
    run: (ids: string[], options: GlobalOptions) => Job
  ): Build =>
  (path, name) =>
    Command.make(
      name,
      { ids: cardIds() },
      act(path, ({ ids, ...options }) => run(ids, options))
    ).pipe(describe(description, path));

const idBuilder =
  (
    description: string,
    run: (id: string, options: GlobalOptions) => Job
  ): Build =>
  (path, name) =>
    Command.make(
      name,
      { id: cardId() },
      act(path, ({ id, ...options }) => run(id, options))
    ).pipe(describe(description, path));

const contentBuilder: Build = (path, name) =>
  Command.make(
    name,
    {
      id: cardId(),
      kind: parsed(
        "kind",
        `one kind of text: ${CONTENT_KINDS.join(", ")}`,
        oneOf("--kind", CONTENT_KINDS),
        { metavar: "kind" }
      ),
    },
    act(path, ({ id, ...options }) =>
      showCardContent(id, {
        ...options,
        kind: options.kind as (typeof CONTENT_KINDS)[number] | undefined,
      })
    )
  ).pipe(
    describe(
      "Print a card's text: its document's text or its transcript, or a link's article with --kind article",
      path
    )
  );

const downloadBuilder: Build = (path, name) =>
  Command.make(
    name,
    {
      id: cardId(),
      output: text(
        "output",
        "where to save it, or - for stdout; defaults to its file name",
        { alias: "o", metavar: "PATH" }
      ),
      force: toggle("force", "replace an existing file"),
    },
    act(path, ({ id, ...options }) => downloadCard(id, options))
  ).pipe(describe("Save a card's original file", path));

// `fav --remove`, `pin --remove` and `done --undo` are the old way to undo;
// they still work and point at unfav, unpin and todo.
const toggleBuilder =
  (input: {
    description: string;
    oldFlag?: { name: string; replacement: string };
    run: (id: string, on: boolean, options: GlobalOptions) => Job;
    on: boolean;
  }): Build =>
  (path, name) => {
    const { oldFlag } = input;
    return Command.make(
      name,
      {
        id: cardId(),
        undo: toggle(
          oldFlag?.name ?? "old-undo",
          `old way to ${oldFlag?.replacement ?? "undo"}`,
          { hidden: true }
        ),
      },
      act(path, ({ id, undo, ...options }) => {
        let on = input.on;
        if (oldFlag && undo) {
          warnDeprecated(
            `--${oldFlag.name} is now its own command: teak ${oldFlag.replacement} ${id}`,
            options
          );
          on = !on;
        }
        return input.run(id, on, options);
      })
    ).pipe(describe(input.description, path));
  };

const CARD_COMMANDS: Record<string, Build> = {
  list: listBuilder("List cards"),
  search: searchBuilder,
  similar: similarBuilder,
  trash: listBuilder("List cards in Trash", { trashed: true }),
  create: createBuilder,
  delete: deleteBuilder,
  restore: idsBuilder("Restore cards from Trash", restoreCards),
  refresh: idsBuilder(
    "Refresh summaries, tags and link previews for cards",
    refreshCards
  ),
  archive: idsBuilder(
    "Archive cards: hide them from the library without deleting",
    (ids, options) => setCardsArchived(ids, true, options)
  ),
  unarchive: idsBuilder(
    "Return archived cards to the library",
    (ids, options) => setCardsArchived(ids, false, options)
  ),
  content: contentBuilder,
  links: idBuilder(
    "List the cards a card links to with [[…]], and the cards linking to it",
    showCardLinks
  ),
  open: idBuilder("Open a card in Teak on the web", openCard),
  download: downloadBuilder,
  favorite: toggleBuilder({
    description: "Favorite a card",
    oldFlag: { name: "remove", replacement: "unfav" },
    on: true,
    run: favoriteCard,
  }),
  unfavorite: toggleBuilder({
    description: "Remove a card from favorites",
    on: false,
    run: favoriteCard,
  }),
  pin: toggleBuilder({
    description: `Pin a card to the top of the library (up to ${MAX_PINNED_CARDS})`,
    oldFlag: { name: "remove", replacement: "unpin" },
    on: true,
    run: pinCard,
  }),
  unpin: toggleBuilder({
    description: "Unpin a card",
    on: false,
    run: pinCard,
  }),
  done: toggleBuilder({
    description: "Mark a link read, watched, bought or done",
    oldFlag: { name: "undo", replacement: "todo" },
    on: true,
    run: markCardDone,
  }),
  todo: toggleBuilder({
    description: "Mark a link not done yet",
    on: false,
    run: markCardDone,
  }),
};

// The cards group's own aliases, so `teak cards ls` works like `teak ls`.
const CARD_ALIASES: Record<string, string> = {
  create: "add",
  delete: "rm",
  favorite: "fav",
  list: "ls",
  unfavorite: "unfav",
};

const cardCommand = (name: string) => {
  const builder = CARD_COMMANDS[name];
  if (!builder) {
    throw new Error(`No card command named ${name}`);
  }
  const command = builder(`cards ${name}`, name);
  const alias = CARD_ALIASES[name];
  return alias ? command.pipe(Command.withAlias(alias)) : command;
};

const cardsGet = Command.make(
  "get",
  { id: cardId() },
  act("cards get", ({ id, ...options }) => showCard(id, options))
).pipe(describe("Show a card's details", "cards get"));

const cardsUpdate = Command.make(
  "update",
  {
    id: cardId(),
    content: text("content", "new content, or - to read stdin", {
      metavar: "text",
    }),
    title: text("title", 'card title; "" clears it', { metavar: "title" }),
    notes: text("notes", "the card's notes", { metavar: "notes" }),
    url: text("url", "the card's link", { metavar: "URL" }),
    tags: text("tags", "replaces the card's own tags", { metavar: "tags" }),
    addColor: repeated(
      "add-color",
      "add a color to a palette card; repeatable",
      parsePaletteColor,
      { metavar: "hex" }
    ),
    removeColor: repeated(
      "remove-color",
      "remove a color from a palette card (before any --add-color); repeatable",
      parsePaletteColor,
      { metavar: "hex" }
    ),
  },
  act("cards update", ({ id, ...options }) => updateCard(id, options))
).pipe(
  describe(
    "Change a card's content, title, notes, link, tags, or palette colors",
    "cards update"
  )
);

const cardsFavorites = Command.make(
  "favorites",
  listOptions(),
  act("cards favorites", (options) => writeCards(options, "favorites"))
).pipe(describe("List favorite cards", "cards favorites"));

const pinsOrder = Command.make(
  "order",
  { ids: variadic("ids", "every pinned card's id, first to last") },
  act("cards pins order", ({ ids, ...options }) => reorderPins(ids, options))
).pipe(describe("Reorder the pinned cards", "cards pins order"));

const cardsPins = Command.make(
  "pins",
  listOptions(),
  act("cards pins", (options) => writeCards(options, "pinned"))
).pipe(
  describe("List the cards pinned to the top, first to last", "cards pins"),
  Command.withSubcommands([pinsOrder])
);

const cardsThumbnail = Command.make(
  "thumbnail",
  {
    id: required("id", "a link card"),
    file: optionalArgument(
      "file",
      `a JPEG, PNG, WebP, GIF or AVIF image under ${formatBytes(THUMBNAIL_MAX_BYTES)}`
    ),
    reset: toggle("reset", "go back to the image Teak found for the link"),
  },
  act("cards thumbnail", ({ id, file, ...options }) =>
    setCardThumbnail(id, file, options)
  )
).pipe(
  describe(
    "Replace a link card's image, or reset it with --reset",
    "cards thumbnail"
  )
);

const cardsDuplicate = Command.make(
  "duplicate",
  { url: required("url", "the link to look for") },
  act("cards duplicate", ({ url, ...options }) =>
    findDuplicateCard(url, options)
  )
).pipe(
  describe(
    "Print the id of the card that saves this link (ignoring http/https, www., a trailing slash, a #fragment (but not a #/ or #! route) and utm_*, fbclid and gclid parameters); exits not found when none does",
    "cards duplicate"
  )
);

const cardsSavePdf = Command.make(
  "save-pdf",
  { id: required("id", "an arXiv link card's id") },
  act("cards save-pdf", ({ id, ...options }) => savePdf(id, options))
).pipe(
  describe("Save an arXiv link's paper as a document card", "cards save-pdf")
);

const cardsBulk = Command.make(
  "bulk",
  {
    operation: required("operation", BULK_CARD_OPERATIONS.join(", ")),
    file: text("file", "JSON items; - or no --file reads stdin", {
      metavar: "PATH",
    }),
    input: text("input", "old name of --file", {
      hidden: true,
      metavar: "PATH",
    }),
    dryRun: toggle(
      "dry-run",
      "check each item has the fields its operation needs; change nothing"
    ),
  },
  act("cards bulk", ({ operation, input, ...options }) => {
    if (input !== undefined) {
      warnDeprecated("--input is now --file", options);
    }
    return runBulk(operation, { ...options, file: options.file ?? input });
  })
).pipe(
  describe(
    `Run one operation on up to ${PUBLIC_API_MAX_BULK_ITEMS} cards from a JSON file`,
    "cards bulk"
  )
);

const cardsChanges = Command.make(
  "changes",
  {
    since: Flag.String("since").pipe(
      Flag.withDescription(
        "2026-01-01, 2026-01-01T09:30:00Z, 3d (3 days ago) or a millisecond timestamp"
      ),
      Flag.withMetavar("TIME"),
      Flag.mapTryCatch(parseSince, (error) =>
        error instanceof Error ? error.message : String(error)
      )
    ),
    next: text("next", "continue from where the last page stopped", {
      metavar: "CURSOR",
    }),
    cursor: hiddenCursorFlag(),
    limit: parsed("limit", "how many cards per page", parseLimit, {
      alias: "n",
      metavar: "NUMBER",
    }),
  },
  act("cards changes", (options) => listChanges(options))
).pipe(describe("List cards changed since a time", "cards changes"));

const cards = Command.make("cards").pipe(
  describe("List, search, create, and change cards", "cards"),
  Command.withSubcommands([
    cardCommand("list"),
    cardCommand("search"),
    cardCommand("similar"),
    cardsFavorites,
    cardsPins,
    cardCommand("trash"),
    cardsGet,
    cardCommand("create"),
    cardsUpdate,
    cardCommand("delete"),
    cardCommand("restore"),
    cardCommand("refresh"),
    cardsThumbnail,
    cardCommand("archive"),
    cardCommand("unarchive"),
    cardsDuplicate,
    cardCommand("content"),
    cardCommand("links"),
    cardCommand("open"),
    cardCommand("download"),
    cardCommand("favorite"),
    cardCommand("unfavorite"),
    cardCommand("pin"),
    cardCommand("unpin"),
    cardCommand("done"),
    cardCommand("todo"),
    cardsSavePdf,
    cardsBulk,
    cardsChanges,
  ])
);

const tags = Command.make(
  "tags",
  {},
  act("tags", (options) => listTags(options))
).pipe(
  describe("List tags, and add, remove, rename, merge or delete them", "tags"),
  Command.withSubcommands([
    Command.make(
      "list",
      {},
      act("tags list", (options) => listTags(options))
    ).pipe(describe("List tags with how many cards use each", "tags list")),
    Command.make(
      "add",
      { id: cardId(), names: variadic("tags", "the tags to add") },
      act("tags add", ({ id, names, ...options }) =>
        editTags(id, names, "add", options)
      )
    ).pipe(describe("Add tags to a card", "tags add")),
    Command.make(
      "remove",
      { id: cardId(), names: variadic("tags", "the tags to remove") },
      act("tags remove", ({ id, names, ...options }) =>
        editTags(id, names, "remove", options)
      )
    ).pipe(
      describe(
        "Remove tags from a card, including tags Teak added",
        "tags remove"
      )
    ),
    // `tags rm` was `tags remove`. Everywhere else rm deletes, so it's no
    // longer listed; it still works and says so.
    Command.make(
      "rm",
      { id: cardId(), names: variadic("tags", "the tags to remove") },
      act("tags rm", ({ id, names, ...options }) => {
        warnDeprecated("teak tags rm is now teak tags remove", options);
        return editTags(id, names, "remove", options);
      })
    ).pipe(
      Command.withDescription("Old name of tags remove"),
      Command.unlisted
    ),
    Command.make(
      "rename",
      {
        from: required("from", "the tag to rename, in any capitalization"),
        to: required("to", "the new name, as written"),
        dryRun: dryRunFlag(),
        ...waitFlags("wait until every card has changed"),
      },
      act("tags rename", ({ from, to, ...options }) =>
        startTagOperation("rename", from, to, options)
      )
    ).pipe(
      describe(
        "Rename a tag on every card, including Trash and Archive",
        "tags rename"
      )
    ),
    Command.make(
      "merge",
      {
        from: required("from", "the tag to merge away"),
        into: required("into", "the tag to keep"),
        dryRun: dryRunFlag(),
        ...waitFlags("wait until every card has changed"),
      },
      act("tags merge", ({ from, into, ...options }) =>
        startTagOperation("merge", from, into, options)
      )
    ).pipe(describe("Replace a tag with another on every card", "tags merge")),
    Command.make(
      "delete",
      {
        tag: required("tag", "the tag to remove from every card"),
        dryRun: dryRunFlag(),
        yes: yesFlag(),
        ...waitFlags("wait until every card has changed"),
      },
      act("tags delete", ({ tag, ...options }) =>
        startTagOperation("delete", tag, undefined, options)
      )
    ).pipe(
      describe(
        "Remove a tag from every card; the cards are kept",
        "tags delete"
      )
    ),
    Command.make(
      "status",
      {
        operationId: required(
          "operationId",
          "the id tags rename, merge or delete printed"
        ),
        ...waitFlags("wait until it finishes"),
      },
      act("tags status", ({ operationId, ...options }) =>
        tagOperationStatus(operationId, options)
      )
    ).pipe(
      describe("Show how far a tag rename, merge, or delete got", "tags status")
    ),
  ])
);

const folderRef = () => required("folder", "folder name or id");
const runId = () =>
  optionalArgument("runId", "a rule run id; the folder's latest by default");
const folderColor = (values: readonly string[], description: string) =>
  parsed("color", description, oneOf("color", values), { metavar: "color" });

const folders = Command.make(
  "folders",
  {},
  act("folders", (options) => listFolders(options))
).pipe(
  describe("List, create, and change folders", "folders"),
  Command.withSubcommands([
    Command.make(
      "list",
      {},
      act("folders list", (options) => listFolders(options))
    ).pipe(
      describe(
        "List folders with how many cards each holds; smart folders show their search",
        "folders list"
      ),
      Command.withAlias("ls")
    ),
    Command.make(
      "get",
      { folder: folderRef() },
      act("folders get", ({ folder, ...options }) =>
        showFolder(folder, options)
      )
    ).pipe(
      describe(
        "Show one folder: its id, card count, name and smart search",
        "folders get"
      ),
      Command.withAlias("show")
    ),
    Command.make(
      "create",
      {
        name: required("name", "the folder's name"),
        color: folderColor(FOLDER_COLORS, FOLDER_COLORS.join(", ")),
        query: text(
          "query",
          "save a search as a smart folder, e.g. 'tag:design type:link'",
          { metavar: "search" }
        ),
        autoTag: repeated(
          "auto-tag",
          "a tag every card put in the folder gets; repeatable",
          undefined,
          { metavar: "tag" }
        ),
        autoFile: text(
          "auto-file",
          "file cards that match this search into the folder, e.g. 'tag:fonts'",
          { metavar: "search" }
        ),
      },
      act("folders create", ({ name, autoTag, color, ...options }) =>
        createFolder(name, {
          ...options,
          autoTag: autoTag.length > 0 ? autoTag : undefined,
          color: color as (typeof FOLDER_COLORS)[number] | undefined,
        })
      )
    ).pipe(
      describe(
        "Create a folder, or with --query a smart folder that shows the cards matching a search",
        "folders create"
      )
    ),
    Command.make(
      "rules",
      {
        folder: folderRef(),
        autoTag: repeated(
          "auto-tag",
          "replace the folder's tags with these; repeatable",
          undefined,
          { metavar: "tag" }
        ),
        noAutoTags: toggle("no-auto-tags", "clear the folder's tags"),
        autoFile: text("auto-file", "file cards that match this search", {
          metavar: "search",
        }),
        noAutoFile: toggle("no-auto-file", "clear the auto-file search"),
        pause: toggle("pause", "pause the auto-file search"),
        resume: toggle("resume", "resume the auto-file search"),
        ...waitFlags("wait until the rule run finishes"),
      },
      act(
        "folders rules",
        ({ folder, autoTag, noAutoTags, autoFile, noAutoFile, ...options }) =>
          setFolderRules(folder, {
            ...options,
            ...(autoTag.length > 0 ? { autoTag } : {}),
            ...(noAutoTags ? { autoTags: false as const } : {}),
            ...(autoFile === undefined ? {} : { autoFile }),
            ...(noAutoFile ? { autoFile: false as const } : {}),
          })
      )
    ).pipe(
      describe(
        "Show or change a manual folder's rules: tags its cards get, and a search that files cards into it. New rules run over your existing cards",
        "folders rules"
      )
    ),
    Command.make(
      "rule-run",
      {
        folder: folderRef(),
        runId: runId(),
        ...waitFlags("wait until it finishes"),
      },
      act("folders rule-run", ({ folder, runId, ...options }) =>
        folderRuleRunStatus(folder, runId, options)
      )
    ).pipe(
      describe(
        "Show how far a folder rule run got and whether it can be undone",
        "folders rule-run"
      )
    ),
    Command.make(
      "undo-rule-run",
      {
        folder: folderRef(),
        runId: runId(),
        ...waitFlags("wait until it finishes"),
      },
      act("folders undo-rule-run", ({ folder, runId, ...options }) =>
        undoFolderRuleRun(folder, runId, options)
      )
    ).pipe(
      describe(
        "Undo a folder rule run within a day: take back the cards it filed and the tags it added",
        "folders undo-rule-run"
      )
    ),
    Command.make(
      "rename",
      {
        folder: folderRef(),
        name: optionalArgument("name", "new name"),
        color: folderColor(
          [...FOLDER_COLORS, "none"],
          `${FOLDER_COLORS.join(", ")}, or none`
        ),
        query: text("query", "a smart folder's new search", {
          metavar: "search",
        }),
      },
      act("folders rename", ({ folder, name, color, ...options }) =>
        updateFolder(folder, name, {
          ...options,
          color: color as (typeof FOLDER_COLORS)[number] | "none" | undefined,
        })
      )
    ).pipe(
      describe(
        "Rename a folder, change its color, or change a smart folder's search",
        "folders rename"
      )
    ),
    Command.make(
      "delete",
      { folders: variadic("folders", "folder names or ids"), yes: yesFlag() },
      act("folders delete", ({ folders, ...options }) =>
        deleteFolders(folders, options)
      )
    ).pipe(
      describe("Delete folders; their cards are kept", "folders delete"),
      Command.withAlias("rm")
    ),
    Command.make(
      "add",
      { folder: folderRef(), ids: cardIds() },
      act("folders add", ({ folder, ids, ...options }) =>
        changeFolderCards(folder, ids, "add", options)
      )
    ).pipe(
      describe(
        "Add cards to a folder (smart folders refuse cards)",
        "folders add"
      )
    ),
    Command.make(
      "remove",
      { folder: folderRef(), ids: cardIds() },
      act("folders remove", ({ folder, ids, ...options }) =>
        changeFolderCards(folder, ids, "remove", options)
      )
    ).pipe(
      describe(
        "Remove cards from a folder; the cards are kept",
        "folders remove"
      )
    ),
  ])
);

const highlights = Command.make("highlights").pipe(
  describe(
    "List, add, note and delete highlights in a link's article",
    "highlights"
  ),
  Command.withSubcommands([
    Command.make(
      "list",
      { cardId: required("cardId", "a link card's id") },
      act("highlights list", ({ cardId, ...options }) =>
        listHighlights(cardId, options)
      )
    ).pipe(
      describe(
        "List a link's highlights in article order, with their ids and notes",
        "highlights list"
      ),
      Command.withAlias("ls")
    ),
    Command.make(
      "add",
      {
        cardId: required("cardId", "a link card's id"),
        quote: required("quote", "text from the link's saved article"),
        note: text("note", "a note on the highlight", { metavar: "text" }),
        prefix: text("prefix", "text just before the quote", {
          metavar: "text",
        }),
        suffix: text("suffix", "text just after the quote", {
          metavar: "text",
        }),
      },
      act("highlights add", ({ cardId, quote, ...options }) =>
        addHighlight(cardId, quote, options)
      )
    ).pipe(
      describe(
        "Highlight a passage of a link's saved article, found by its text (the first match unless --prefix or --suffix points at another)",
        "highlights add"
      )
    ),
    Command.make(
      "note",
      {
        id: required("id", "highlight id"),
        note: optionalArgument("text", "the note"),
        clear: toggle("clear", "remove the note"),
      },
      act("highlights note", ({ id, note, ...options }) =>
        noteHighlight(id, note, options)
      )
    ).pipe(
      describe(
        "Write or change a highlight's note, or clear it with --clear",
        "highlights note"
      )
    ),
    Command.make(
      "delete",
      { ids: variadic("ids", "highlight ids"), yes: yesFlag() },
      act("highlights delete", ({ ids, ...options }) =>
        removeHighlights(ids, options)
      )
    ).pipe(
      describe("Delete highlights and their notes", "highlights delete"),
      Command.withAlias("rm")
    ),
  ])
);

const outputFlags = (description: string) => ({
  output: text("output", description, { alias: "o", metavar: "PATH" }),
  force: toggle("force", "replace an existing file"),
});

const exportCommand = Command.make(
  "export",
  {
    ...outputFlags("wait, then save the ZIP here, or - for stdout"),
    ...waitFlags("wait until the export is ready"),
  },
  act("export", (options) => startExport(options))
).pipe(
  describe("Export every card and original file as a ZIP", "export"),
  Command.withSubcommands([
    Command.make(
      "status",
      {},
      act("export status", (options) => exportStatus(options))
    ).pipe(describe("Show the latest export", "export status")),
    Command.make(
      "download",
      outputFlags("where to save the ZIP, or - for stdout"),
      act("export download", (options) => downloadExport(options))
    ).pipe(describe("Save the latest ready export", "export download")),
  ])
);

const loginCommand = Command.make(
  "login",
  {
    noBrowser: toggle(
      "no-browser",
      "print the sign-in URL instead of opening it"
    ),
  },
  act("login", ({ noBrowser, ...options }) =>
    Effect.gen(function* () {
      const message = yield* login({ ...options, browser: !noBrowser });
      if (options.json) {
        return yield* print(message, options);
      }
      yield* printStatus(message, options);
      yield* printTip('Save something with: teak add "<TEXT OR URL>"', options);
    })
  )
).pipe(describe("Sign in to Teak in your browser", "login"));

const logoutCommand = Command.make(
  "logout",
  {},
  act("logout", (options) =>
    logout(options).pipe(
      Effect.flatMap((message) =>
        options.json ? print(message, options) : printStatus(message, options)
      )
    )
  )
).pipe(describe("Sign out and disconnect the CLI", "logout"));

const auth = Command.make("auth").pipe(
  describe("Check how the CLI signs in", "auth"),
  Command.withSubcommands([
    Command.make(
      "status",
      {},
      act("auth status", (options) => showAuthStatus(options))
    ).pipe(
      describe("Show which account and credential the CLI uses", "auth status")
    ),
  ])
);

const whoamiCommand = Command.make(
  "whoami",
  {},
  act("whoami", (options) => whoami(options))
).pipe(describe("Show your account, plan, and card usage", "whoami"));

/** `teak completion <shell>`: effect/cli's script for the whole tree. */
const completion = Command.make(
  "completion",
  { name: required("shell", SHELLS.join(", ")) },
  act("completion", ({ name }) =>
    Effect.try({
      try: () => {
        const shell = oneOf("shell", SHELLS)(name) as (typeof SHELLS)[number];
        process.stdout.write(
          `${Completions.generate(
            "teak",
            shell,
            Completions.fromCommand(tree(), { builtIns: BUILT_INS })
          ).replaceAll("teak --completions ", "teak completion ")}\n`
        );
      },
      // oneOf refuses an unknown shell with an InvalidArgumentError.
      catch: (error) => error as InvalidArgumentError,
    })
  )
).pipe(describe("Print a shell completion script for teak", "completion"));

/** -V was the version flag before -v; it still works, unlisted. */
const OldVersion = GlobalFlag.Action({
  flag: Flag.Boolean("old-version").pipe(
    Flag.withAlias("V"),
    Flag.withoutNegation,
    Flag.withHidden,
    Flag.withDefault(false)
  ),
  run: () =>
    Effect.sync(() => {
      process.stdout.write(`${VERSION}\n`);
    }),
});

/** The built-in flags teak keeps: --help and --version (-v). */
export const BUILT_INS = [GlobalFlag.Help, GlobalFlag.Version, OldVersion];

const shortcuts = Object.entries(SHORTCUTS).map(([shortcut, name]) => {
  const builder = CARD_COMMANDS[name];
  if (!builder) {
    throw new Error(`No card command named ${name}`);
  }
  const command = builder(shortcut, shortcut);
  return command.pipe(
    Command.withDescription(`${command.description ?? ""} (teak cards ${name})`)
  );
});

/**
 * `teak help [command…]` prints a command's help like `--help`; with --json
 * it's the command as data, and `--search <words>` finds commands by what
 * they do. Like --help, it reads no credentials and makes no request.
 */
const helpCommand = Command.make(
  "help",
  {
    names: Argument.String("command").pipe(
      Argument.withDescription("the command to explain"),
      Argument.atLeast(0)
    ),
    search: Flag.String("search").pipe(
      Flag.withDescription("find commands by what they do"),
      Flag.withMetavar("words"),
      Flag.optional
    ),
  },
  ({ names, search }): Effect.Effect<void, CommandFailed, Environment> =>
    Effect.gen(function* () {
      const json = yield* Json;
      if (Option.isSome(search)) {
        yield* Effect.try({
          try: () =>
            writeCommandSearch(
              tree(),
              [search.value, ...names].join(" ").trim(),
              json,
              SHORTCUTS
            ),
          catch: (cause) =>
            new CommandFailed({ cause, command: "help", options: { json } }),
        });
        return;
      }
      yield* showHelp(tree(), names, json);
    })
).pipe(describe("Show help for teak or a command", "help"));

/** Help for the command some words name, as text or with --json as data. */
export const showHelp = (
  root: Command.Command.Any,
  names: readonly string[],
  json: boolean
): Effect.Effect<void, never, Environment> =>
  Effect.gen(function* () {
    const { path } = findCommand(root, names);
    if (json) {
      write(
        path === ""
          ? describeCli(root, SHORTCUTS)
          : describeCommand(root, path, SHORTCUTS),
        { json: true }
      );
      return;
    }
    yield* Command.runWith(root, { version: VERSION })([
      ...(path ? path.split(" ") : []),
      "--help",
    ]).pipe(Effect.orDie) as Effect.Effect<void, never, Environment>;
  });

type Environment = Command.Environment | GlobalFlag.Setting.Identifier<"json">;

/** The finished tree, for commands that look through it. */
const tree = (): Command.Command.Any => teak;

/** The `teak` command: every command, the shortcuts, and the global flags. */
export const teak = Command.make("teak").pipe(
  Command.withDescription("Command line client for Teak"),
  Command.withExamples(examplesFor("")),
  Command.withSubcommands([
    loginCommand,
    logoutCommand,
    auth,
    whoamiCommand,
    cards,
    tags,
    folders,
    highlights,
    exportCommand,
    completion,
    helpCommand,
    { group: "Shortcuts", commands: shortcuts },
  ]),
  Command.withGlobalFlags(GLOBAL_SETTINGS)
);
