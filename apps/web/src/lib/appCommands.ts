import type { englishMessages } from "@teak/i18n";
import { SETTINGS_PATHS, TAGS_PATH } from "@teak/shared/webRoutes";
import {
  Archive,
  Hash,
  Heart,
  LayoutGrid,
  Settings,
  Trash,
  type VadivamIcon,
} from "vadivam-react";
import { LIBRARY_VIEW_PATHS, type LibraryView } from "./libraryViews";

type ShortcutRowId = keyof (typeof englishMessages)["shortcuts"]["rows"];
type PaletteLabel = keyof (typeof englishMessages)["commandPalette"]["actions"];

export const keyName = (key: string): string =>
  key.length === 1 ? key.toUpperCase() : key;

export type GoToTarget = LibraryView | "tags" | "settings";

interface GoToCommand {
  href: string;
  icon: VadivamIcon;
  key: string;
  keywords: readonly string[];
  listRow: ShortcutRowId;
}

const VIEW_KEYWORDS = ["go to", "view"] as const;

export const GO_TO: Record<GoToTarget, GoToCommand> = {
  all: {
    href: LIBRARY_VIEW_PATHS.all,
    icon: LayoutGrid,
    key: "e",
    keywords: VIEW_KEYWORDS,
    listRow: "goToEverything",
  },
  favorites: {
    href: LIBRARY_VIEW_PATHS.favorites,
    icon: Heart,
    key: "f",
    keywords: VIEW_KEYWORDS,
    listRow: "goToFavorites",
  },
  archive: {
    href: LIBRARY_VIEW_PATHS.archive,
    icon: Archive,
    key: "a",
    keywords: VIEW_KEYWORDS,
    listRow: "goToArchive",
  },
  trash: {
    href: LIBRARY_VIEW_PATHS.trash,
    icon: Trash,
    key: "t",
    keywords: VIEW_KEYWORDS,
    listRow: "goToTrash",
  },
  tags: {
    href: TAGS_PATH,
    icon: Hash,
    key: "l",
    keywords: ["labels"],
    listRow: "goToTags",
  },
  settings: {
    href: SETTINGS_PATHS.account,
    icon: Settings,
    key: "s",
    keywords: ["account", "preferences", "billing"],
    listRow: "goToSettings",
  },
};

export const GO_TO_TARGETS = Object.keys(GO_TO) as GoToTarget[];

export const isLibraryViewTarget = (
  target: GoToTarget
): target is LibraryView => target !== "tags" && target !== "settings";

export const goToKeys = (target: GoToTarget): string[] => [
  "G",
  keyName(GO_TO[target].key),
];

export const goToSequence = (target: GoToTarget): string =>
  `g ${GO_TO[target].key}`;

export type AppActionId =
  | "search"
  | "newNote"
  | "uploadFiles"
  | "recordAudio"
  | "import"
  | "export"
  | "toggleTheme"
  | "shuffle"
  | "keyboardShortcuts"
  | "emptyTrash"
  | "signOut"
  | "commandPalette";

interface PaletteEntry {
  keywords: readonly string[];
  label: PaletteLabel;
  view?: LibraryView;
}

interface AppAction {
  key?: string;
  palette?: PaletteEntry;
}

export const APP_ACTIONS: Record<AppActionId, AppAction> = {
  search: { key: "/" },
  newNote: {
    key: "n",
    palette: {
      keywords: ["write", "text", "add"],
      label: "newNote",
    },
  },
  uploadFiles: {
    key: "u",
    palette: {
      keywords: ["file", "image", "add"],
      label: "upload",
    },
  },
  recordAudio: { key: "r" },
  import: {
    palette: {
      keywords: ["bookmarks", "pocket", "data"],
      label: "import",
    },
  },
  export: {
    palette: {
      keywords: ["download", "backup", "data"],
      label: "export",
    },
  },
  toggleTheme: {
    palette: {
      keywords: ["dark", "light", "appearance"],
      label: "toggleTheme",
    },
  },
  shuffle: {
    palette: { keywords: ["random", "sort"], label: "shuffle" },
  },
  keyboardShortcuts: {
    key: "?",
    palette: {
      keywords: ["keys", "help", "hotkeys"],
      label: "shortcuts",
    },
  },
  emptyTrash: {
    palette: {
      keywords: ["delete", "forever", "clear"],
      label: "emptyTrash",
      view: "trash",
    },
  },
  signOut: {
    palette: {
      keywords: ["log out", "logout"],
      label: "signOut",
    },
  },
  commandPalette: { key: "k" },
};

export const APP_ACTION_IDS = Object.keys(APP_ACTIONS) as AppActionId[];

export const appActionKey = (id: AppActionId): string =>
  APP_ACTIONS[id].key ?? "";

export const appActionKeys = (id: AppActionId): string[] => {
  const { key } = APP_ACTIONS[id];
  if (!key) {
    return [];
  }
  return id === "commandPalette" ? ["Mod", keyName(key)] : [keyName(key)];
};
