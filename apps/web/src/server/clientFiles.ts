import type { PageRoute } from "@/lib/appRoutes";

/** The browser's files for a page, by its route's name. */
export type ClientFiles = (tag: PageRoute["_tag"]) => {
  /** The large ones every page loads, sent ahead of the page (103). */
  readonly early: readonly string[];
  readonly entry: string;
  /** Everything the page runs at first, the entry aside. */
  readonly scripts: readonly string[];
  /** The stylesheets those scripts import, besides the one every page has. */
  readonly styles: readonly string[];
};

/** What the client build made (`scripts/clientFilesPlugin.ts`). */
export interface ClientBuild {
  readonly entry: string;
  /** A source file's own chunk and all it imports, by its path. */
  readonly modules: Readonly<Record<string, readonly string[]>>;
  /** The stylesheets those chunks import, by the same path. */
  readonly styles: Readonly<Record<string, readonly string[]>>;
}

/**
 * The few large chunks every page loads (Effect, the UI libraries, the app
 * and its entry; vite.config.ts `codeSplitting`).
 */
const EARLY_SCRIPT = /\/assets\/(effect|ui|app|index)-[\w-]+\.js$/;

export const clientFilesOf =
  (
    { entry, modules, styles }: ClientBuild,
    pageModules: (tag: PageRoute["_tag"]) => readonly string[]
  ): ClientFiles =>
  (tag) => {
    const names = ["src/client.ts", ...pageModules(tag)];
    const files = new Set(names.flatMap((name) => modules[name] ?? []));
    files.delete(entry);
    return {
      early: [entry, ...files].filter((file) => EARLY_SCRIPT.test(file)),
      entry,
      scripts: [...files],
      styles: [...new Set(names.flatMap((name) => styles[name] ?? []))],
    };
  };
