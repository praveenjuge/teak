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
import { text as message } from "./i18n";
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
    message("program.waitTimeout", {
      duration: formatDuration(DEFAULT_WAIT_TIMEOUT_MS),
    }),
    parseDuration,
    { metavar: "DURATION" }
  ),
});

const dryRunFlag = () =>
  toggle("dry-run", message("program.sayHowManyCardsIn"));

const yesFlag = (description = message("program.donTAskForConfirmation")) =>
  toggle("yes", description, { alias: "y" });

const cardId = () => required("id", message("program.aCardId"));
const cardIds = () => variadic("ids", message("program.cardIds"));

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
      search: optionalArgument("query", message("program.searchTextTheSameAs")),
      ...listOptions(),
    },
    act(path, ({ search, ...options }) =>
      writeCards({ ...options, query: search || options.query }, "search")
    )
  ).pipe(describe(message("program.searchCardsEGSite"), path));

const similarBuilder: Build = (path, name) =>
  Command.make(
    name,
    { id: cardId(), ...listOptions() },
    act(path, ({ id, ...options }) =>
      writeCards({ ...options, similarTo: id }, "similar")
    )
  ).pipe(describe(message("program.listTheCardsClosestIn"), path));

const createBuilder: Build = (path, name) =>
  Command.make(
    name,
    {
      content: optionalArgument("content", message("program.textAUrlOrA")),
      url: text("url", message("program.saveALinkAnyText"), {
        metavar: "URL",
      }),
      file: text("file", message("program.uploadAFile"), { metavar: "PATH" }),
      tags: text("tags", message("program.commaSeparatedTags"), {
        metavar: "tags",
      }),
      notes: text("notes", message("program.notesToAddToThe"), {
        metavar: "notes",
      }),
      sourceUrl: text("source-url", message("program.thePageTheTextCame"), {
        metavar: "URL",
      }),
      sourceTitle: text("source-title", message("program.theTitleOfThatPage"), {
        metavar: "title",
      }),
      type: parsed("type", message("program.cardTypeOmitToLet"), parseType, {
        metavar: "type",
      }),
    },
    act(path, ({ content, ...options }) => createCard(content, options))
  ).pipe(describe(message("program.saveTextALinkOr"), path));

const deleteBuilder: Build = (path, name) =>
  Command.make(
    name,
    {
      ids: cardIds(),
      permanent: toggle(
        "permanent",
        message("program.deleteForeverInsteadOfMoving")
      ),
      yes: yesFlag(message("program.skipTheConfirmationForPermanent")),
    },
    act(path, ({ ids, ...options }) => deleteCards(ids, options))
  ).pipe(describe(message("program.moveCardsToTrashOr"), path));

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
        message("program.contentKind", { kinds: CONTENT_KINDS.join(", ") }),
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
  ).pipe(describe(message("program.printACardSText"), path));

const downloadBuilder: Build = (path, name) =>
  Command.make(
    name,
    {
      id: cardId(),
      output: text("output", message("program.whereToSaveItOr"), {
        alias: "o",
        metavar: "PATH",
      }),
      force: toggle("force", message("program.replaceAnExistingFile")),
    },
    act(path, ({ id, ...options }) => downloadCard(id, options))
  ).pipe(describe(message("program.saveACardSOriginal"), path));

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
          message("program.oldWayTo", {
            command: oldFlag?.replacement ?? "undo",
          }),
          { hidden: true }
        ),
      },
      act(path, ({ id, undo, ...options }) => {
        let on = input.on;
        if (oldFlag && undo) {
          warnDeprecated(
            message("program.flagIsNowCommand", {
              flag: `--${oldFlag.name}`,
              command: `teak ${oldFlag.replacement} ${id}`,
            }),
            options
          );
          on = !on;
        }
        return input.run(id, on, options);
      })
    ).pipe(describe(input.description, path));
  };

const CARD_COMMANDS: Record<string, Build> = {
  list: listBuilder(message("program.listCards")),
  search: searchBuilder,
  similar: similarBuilder,
  trash: listBuilder(message("program.listCardsInTrash"), { trashed: true }),
  create: createBuilder,
  delete: deleteBuilder,
  restore: idsBuilder(message("program.restoreCardsFromTrash"), restoreCards),
  refresh: idsBuilder(
    message("program.refreshSummariesTagsAndLink"),
    refreshCards
  ),
  archive: idsBuilder(
    message("program.archiveCardsHideThemFrom"),
    (ids, options) => setCardsArchived(ids, true, options)
  ),
  unarchive: idsBuilder(
    message("program.returnArchivedCardsToThe"),
    (ids, options) => setCardsArchived(ids, false, options)
  ),
  content: contentBuilder,
  links: idBuilder(message("program.listTheCardsACard"), showCardLinks),
  open: idBuilder(message("program.openACardInTeak"), openCard),
  download: downloadBuilder,
  favorite: toggleBuilder({
    description: message("program.favoriteACard"),
    oldFlag: { name: "remove", replacement: "unfav" },
    on: true,
    run: favoriteCard,
  }),
  unfavorite: toggleBuilder({
    description: message("program.removeACardFromFavorites"),
    on: false,
    run: favoriteCard,
  }),
  pin: toggleBuilder({
    description: message("program.pinCard", { max: MAX_PINNED_CARDS }),
    oldFlag: { name: "remove", replacement: "unpin" },
    on: true,
    run: pinCard,
  }),
  unpin: toggleBuilder({
    description: message("program.unpinACard"),
    on: false,
    run: pinCard,
  }),
  done: toggleBuilder({
    description: message("program.markALinkReadWatched"),
    oldFlag: { name: "undo", replacement: "todo" },
    on: true,
    run: markCardDone,
  }),
  todo: toggleBuilder({
    description: message("program.markALinkNotDone"),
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
).pipe(describe(message("program.showACardSDetails"), "cards get"));

const cardsUpdate = Command.make(
  "update",
  {
    id: cardId(),
    content: text("content", message("program.newContentOrToRead"), {
      metavar: "text",
    }),
    title: text("title", 'card title; "" clears it', { metavar: "title" }),
    notes: text("notes", message("program.theCardSNotes"), {
      metavar: "notes",
    }),
    url: text("url", message("program.theCardSLink"), { metavar: "URL" }),
    tags: text("tags", message("program.replacesTheCardSOwn"), {
      metavar: "tags",
    }),
    addColor: repeated(
      "add-color",
      message("program.addAColorToA"),
      parsePaletteColor,
      { metavar: "hex" }
    ),
    removeColor: repeated(
      "remove-color",
      message("program.removeAColorFromA"),
      parsePaletteColor,
      { metavar: "hex" }
    ),
  },
  act("cards update", ({ id, ...options }) => updateCard(id, options))
).pipe(describe(message("program.changeACardSContent"), "cards update"));

const cardsFavorites = Command.make(
  "favorites",
  listOptions(),
  act("cards favorites", (options) => writeCards(options, "favorites"))
).pipe(describe(message("program.listFavoriteCards"), "cards favorites"));

const pinsOrder = Command.make(
  "order",
  { ids: variadic("ids", message("program.everyPinnedCardSId")) },
  act("cards pins order", ({ ids, ...options }) => reorderPins(ids, options))
).pipe(describe(message("program.reorderThePinnedCards"), "cards pins order"));

const cardsPins = Command.make(
  "pins",
  listOptions(),
  act("cards pins", (options) => writeCards(options, "pinned"))
).pipe(
  describe(message("program.listTheCardsPinnedTo"), "cards pins"),
  Command.withSubcommands([pinsOrder])
);

const cardsThumbnail = Command.make(
  "thumbnail",
  {
    id: required("id", message("program.aLinkCard")),
    file: optionalArgument(
      "file",
      message("program.thumbnailFile", {
        size: formatBytes(THUMBNAIL_MAX_BYTES),
      })
    ),
    reset: toggle("reset", message("program.goBackToTheImage")),
  },
  act("cards thumbnail", ({ id, file, ...options }) =>
    setCardThumbnail(id, file, options)
  )
).pipe(describe(message("program.replaceALinkCardS"), "cards thumbnail"));

const cardsDuplicate = Command.make(
  "duplicate",
  { url: required("url", message("program.theLinkToLookFor")) },
  act("cards duplicate", ({ url, ...options }) =>
    findDuplicateCard(url, options)
  )
).pipe(describe(message("program.printTheIdOfThe"), "cards duplicate"));

const cardsSavePdf = Command.make(
  "save-pdf",
  { id: required("id", message("program.anArxivLinkCardS")) },
  act("cards save-pdf", ({ id, ...options }) => savePdf(id, options))
).pipe(describe(message("program.saveAnArxivLinkS"), "cards save-pdf"));

const cardsBulk = Command.make(
  "bulk",
  {
    operation: required("operation", BULK_CARD_OPERATIONS.join(", ")),
    file: text("file", message("program.jsonItemsOrNoFile"), {
      metavar: "PATH",
    }),
    input: text("input", message("program.oldNameOfFile"), {
      hidden: true,
      metavar: "PATH",
    }),
    dryRun: toggle("dry-run", message("program.checkEachItemHasThe")),
  },
  act("cards bulk", ({ operation, input, ...options }) => {
    if (input !== undefined) {
      warnDeprecated(message("program.inputIsNowFile"), options);
    }
    return runBulk(operation, { ...options, file: options.file ?? input });
  })
).pipe(
  describe(
    message("program.bulk", { max: PUBLIC_API_MAX_BULK_ITEMS }),
    "cards bulk"
  )
);

const cardsChanges = Command.make(
  "changes",
  {
    since: Flag.String("since").pipe(
      Flag.withDescription(message("program.tZDDaysAgo")),
      Flag.withMetavar("TIME"),
      Flag.mapTryCatch(parseSince, (error) =>
        error instanceof Error ? error.message : String(error)
      )
    ),
    next: text("next", message("program.continueFromWhereTheLast"), {
      metavar: "CURSOR",
    }),
    cursor: hiddenCursorFlag(),
    limit: parsed("limit", message("program.howManyCardsPerPage"), parseLimit, {
      alias: "n",
      metavar: "NUMBER",
    }),
  },
  act("cards changes", (options) => listChanges(options))
).pipe(describe(message("program.listCardsChangedSinceA"), "cards changes"));

const cards = Command.make("cards").pipe(
  describe(message("program.listSearchCreateAndChange"), "cards"),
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
  describe(message("program.listTagsAndAddRemove"), "tags"),
  Command.withSubcommands([
    Command.make(
      "list",
      {},
      act("tags list", (options) => listTags(options))
    ).pipe(describe(message("program.listTagsWithHowMany"), "tags list")),
    Command.make(
      "add",
      {
        id: cardId(),
        names: variadic("tags", message("program.theTagsToAdd")),
      },
      act("tags add", ({ id, names, ...options }) =>
        editTags(id, names, "add", options)
      )
    ).pipe(describe(message("program.addTagsToACard"), "tags add")),
    Command.make(
      "remove",
      {
        id: cardId(),
        names: variadic("tags", message("program.theTagsToRemove")),
      },
      act("tags remove", ({ id, names, ...options }) =>
        editTags(id, names, "remove", options)
      )
    ).pipe(describe(message("program.removeTagsFromACard"), "tags remove")),
    // `tags rm` was `tags remove`. Everywhere else rm deletes, so it's no
    // longer listed; it still works and says so.
    Command.make(
      "rm",
      {
        id: cardId(),
        names: variadic("tags", message("program.theTagsToRemove")),
      },
      act("tags rm", ({ id, names, ...options }) => {
        warnDeprecated(message("program.teakTagsRmIsNow"), options);
        return editTags(id, names, "remove", options);
      })
    ).pipe(
      Command.withDescription(message("program.oldNameOfTagsRemove")),
      Command.unlisted
    ),
    Command.make(
      "rename",
      {
        from: required("from", message("program.theTagToRenameIn")),
        to: required("to", message("program.theNewNameAsWritten")),
        dryRun: dryRunFlag(),
        ...waitFlags(message("program.waitUntilEveryCardHas")),
      },
      act("tags rename", ({ from, to, ...options }) =>
        startTagOperation("rename", from, to, options)
      )
    ).pipe(describe(message("program.renameATagOnEvery"), "tags rename")),
    Command.make(
      "merge",
      {
        from: required("from", message("program.theTagToMergeAway")),
        into: required("into", message("program.theTagToKeep")),
        dryRun: dryRunFlag(),
        ...waitFlags(message("program.waitUntilEveryCardHas")),
      },
      act("tags merge", ({ from, into, ...options }) =>
        startTagOperation("merge", from, into, options)
      )
    ).pipe(describe(message("program.replaceATagWithAnother"), "tags merge")),
    Command.make(
      "delete",
      {
        tag: required("tag", message("program.theTagToRemoveFrom")),
        dryRun: dryRunFlag(),
        yes: yesFlag(),
        ...waitFlags(message("program.waitUntilEveryCardHas")),
      },
      act("tags delete", ({ tag, ...options }) =>
        startTagOperation("delete", tag, undefined, options)
      )
    ).pipe(describe(message("program.removeATagFromEvery"), "tags delete")),
    Command.make(
      "status",
      {
        operationId: required(
          "operationId",
          message("program.theIdTagsRenameMerge")
        ),
        ...waitFlags(message("program.waitUntilItFinishes")),
      },
      act("tags status", ({ operationId, ...options }) =>
        tagOperationStatus(operationId, options)
      )
    ).pipe(describe(message("program.showHowFarATag"), "tags status")),
  ])
);

const folderRef = () => required("folder", message("program.folderNameOrId"));
const runId = () => optionalArgument("runId", message("program.aRuleRunIdThe"));
const folderColor = (values: readonly string[], description: string) =>
  parsed("color", description, oneOf("color", values), { metavar: "color" });

const folders = Command.make(
  "folders",
  {},
  act("folders", (options) => listFolders(options))
).pipe(
  describe(message("program.listCreateAndChangeFolders"), "folders"),
  Command.withSubcommands([
    Command.make(
      "list",
      {},
      act("folders list", (options) => listFolders(options))
    ).pipe(
      describe(message("program.listFoldersWithHowMany"), "folders list"),
      Command.withAlias("ls")
    ),
    Command.make(
      "get",
      { folder: folderRef() },
      act("folders get", ({ folder, ...options }) =>
        showFolder(folder, options)
      )
    ).pipe(
      describe(message("program.showOneFolderItsId"), "folders get"),
      Command.withAlias("show")
    ),
    Command.make(
      "create",
      {
        name: required("name", message("program.theFolderSName")),
        color: folderColor(FOLDER_COLORS, FOLDER_COLORS.join(", ")),
        query: text("query", message("program.saveASearchAsA"), {
          metavar: "search",
        }),
        autoTag: repeated(
          "auto-tag",
          message("program.aTagEveryCardPut"),
          undefined,
          { metavar: "tag" }
        ),
        autoFile: text("auto-file", message("program.fileCardsThatMatchThis"), {
          metavar: "search",
        }),
      },
      act("folders create", ({ name, autoTag, color, ...options }) =>
        createFolder(name, {
          ...options,
          autoTag: autoTag.length > 0 ? autoTag : undefined,
          color: color as (typeof FOLDER_COLORS)[number] | undefined,
        })
      )
    ).pipe(describe(message("program.createAFolderOrWith"), "folders create")),
    Command.make(
      "rules",
      {
        folder: folderRef(),
        autoTag: repeated(
          "auto-tag",
          message("program.replaceTheFolderSTags"),
          undefined,
          { metavar: "tag" }
        ),
        noAutoTags: toggle(
          "no-auto-tags",
          message("program.clearTheFolderSTags")
        ),
        autoFile: text(
          "auto-file",
          message("program.fileCardsThatMatchThis2"),
          {
            metavar: "search",
          }
        ),
        noAutoFile: toggle(
          "no-auto-file",
          message("program.clearTheAutoFileSearch")
        ),
        pause: toggle("pause", message("program.pauseTheAutoFileSearch")),
        resume: toggle("resume", message("program.resumeTheAutoFileSearch")),
        ...waitFlags(message("program.waitUntilTheRuleRun")),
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
    ).pipe(describe(message("program.showOrChangeAManual"), "folders rules")),
    Command.make(
      "rule-run",
      {
        folder: folderRef(),
        runId: runId(),
        ...waitFlags(message("program.waitUntilItFinishes")),
      },
      act("folders rule-run", ({ folder, runId, ...options }) =>
        folderRuleRunStatus(folder, runId, options)
      )
    ).pipe(describe(message("program.showHowFarAFolder"), "folders rule-run")),
    Command.make(
      "undo-rule-run",
      {
        folder: folderRef(),
        runId: runId(),
        ...waitFlags(message("program.waitUntilItFinishes")),
      },
      act("folders undo-rule-run", ({ folder, runId, ...options }) =>
        undoFolderRuleRun(folder, runId, options)
      )
    ).pipe(
      describe(message("program.undoAFolderRuleRun"), "folders undo-rule-run")
    ),
    Command.make(
      "rename",
      {
        folder: folderRef(),
        name: optionalArgument("name", message("program.newName")),
        color: folderColor(
          [...FOLDER_COLORS, "none"],
          `${FOLDER_COLORS.join(", ")}, or none`
        ),
        query: text("query", message("program.aSmartFolderSNew"), {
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
      describe(message("program.renameAFolderChangeIts"), "folders rename")
    ),
    Command.make(
      "delete",
      {
        folders: variadic("folders", message("program.folderNamesOrIds")),
        yes: yesFlag(),
      },
      act("folders delete", ({ folders, ...options }) =>
        deleteFolders(folders, options)
      )
    ).pipe(
      describe(message("program.deleteFoldersTheirCardsAre"), "folders delete"),
      Command.withAlias("rm")
    ),
    Command.make(
      "add",
      { folder: folderRef(), ids: cardIds() },
      act("folders add", ({ folder, ids, ...options }) =>
        changeFolderCards(folder, ids, "add", options)
      )
    ).pipe(describe(message("program.addCardsToAFolder"), "folders add")),
    Command.make(
      "remove",
      { folder: folderRef(), ids: cardIds() },
      act("folders remove", ({ folder, ids, ...options }) =>
        changeFolderCards(folder, ids, "remove", options)
      )
    ).pipe(
      describe(message("program.removeCardsFromAFolder"), "folders remove")
    ),
  ])
);

const highlights = Command.make("highlights").pipe(
  describe(message("program.listAddNoteAndDelete"), "highlights"),
  Command.withSubcommands([
    Command.make(
      "list",
      { cardId: required("cardId", message("program.aLinkCardSId")) },
      act("highlights list", ({ cardId, ...options }) =>
        listHighlights(cardId, options)
      )
    ).pipe(
      describe(message("program.listALinkSHighlights"), "highlights list"),
      Command.withAlias("ls")
    ),
    Command.make(
      "add",
      {
        cardId: required("cardId", message("program.aLinkCardSId")),
        quote: required("quote", message("program.textFromTheLinkS")),
        note: text("note", message("program.aNoteOnTheHighlight"), {
          metavar: "text",
        }),
        prefix: text("prefix", message("program.textJustBeforeTheQuote"), {
          metavar: "text",
        }),
        suffix: text("suffix", message("program.textJustAfterTheQuote"), {
          metavar: "text",
        }),
      },
      act("highlights add", ({ cardId, quote, ...options }) =>
        addHighlight(cardId, quote, options)
      )
    ).pipe(describe(message("program.highlightAPassageOfA"), "highlights add")),
    Command.make(
      "note",
      {
        id: required("id", message("program.highlightId")),
        note: optionalArgument("text", message("program.theNote")),
        clear: toggle("clear", message("program.removeTheNote")),
      },
      act("highlights note", ({ id, note, ...options }) =>
        noteHighlight(id, note, options)
      )
    ).pipe(
      describe(message("program.writeOrChangeAHighlight"), "highlights note")
    ),
    Command.make(
      "delete",
      { ids: variadic("ids", message("program.highlightIds")), yes: yesFlag() },
      act("highlights delete", ({ ids, ...options }) =>
        removeHighlights(ids, options)
      )
    ).pipe(
      describe(
        message("program.deleteHighlightsAndTheirNotes"),
        "highlights delete"
      ),
      Command.withAlias("rm")
    ),
  ])
);

const outputFlags = (description: string) => ({
  output: text("output", description, { alias: "o", metavar: "PATH" }),
  force: toggle("force", message("program.replaceAnExistingFile")),
});

const exportCommand = Command.make(
  "export",
  {
    ...outputFlags(message("program.waitThenSaveTheZip")),
    ...waitFlags(message("program.waitUntilTheExportIs")),
  },
  act("export", (options) => startExport(options))
).pipe(
  describe(message("program.exportEveryCardAndOriginal"), "export"),
  Command.withSubcommands([
    Command.make(
      "status",
      {},
      act("export status", (options) => exportStatus(options))
    ).pipe(describe(message("program.showTheLatestExport"), "export status")),
    Command.make(
      "download",
      outputFlags(message("program.whereToSaveTheZip")),
      act("export download", (options) => downloadExport(options))
    ).pipe(
      describe(message("program.saveTheLatestReadyExport"), "export download")
    ),
  ])
);

const loginCommand = Command.make(
  "login",
  {
    noBrowser: toggle("no-browser", message("program.printTheSignInUrl")),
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
).pipe(describe(message("program.signInToTeakIn"), "login"));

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
).pipe(describe(message("program.signOutAndDisconnectThe"), "logout"));

const auth = Command.make("auth").pipe(
  describe(message("program.checkHowTheCliSigns"), "auth"),
  Command.withSubcommands([
    Command.make(
      "status",
      {},
      act("auth status", (options) => showAuthStatus(options))
    ).pipe(
      describe(message("program.showWhichAccountAndCredential"), "auth status")
    ),
  ])
);

const whoamiCommand = Command.make(
  "whoami",
  {},
  act("whoami", (options) => whoami(options))
).pipe(describe(message("program.showYourAccountPlanAnd"), "whoami"));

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
).pipe(describe(message("program.printAShellCompletionScript"), "completion"));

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
    Command.withDescription(
      message("program.shortcut", {
        description: command.description ?? "",
        command: `teak cards ${name}`,
      })
    )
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
      Argument.withDescription(message("program.theCommandToExplain")),
      Argument.atLeast(0)
    ),
    search: Flag.String("search").pipe(
      Flag.withDescription(message("program.findCommandsByWhatThey")),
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
).pipe(describe(message("program.showHelpForTeakOr"), "help"));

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
  Command.withDescription(message("program.commandLineClientForTeak")),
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
    { group: message("help.shortcuts"), commands: shortcuts },
  ]),
  Command.withGlobalFlags(GLOBAL_SETTINGS)
);
