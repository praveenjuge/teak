import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

export type LibraryCommand = "emptyTrash" | "recordAudio" | "uploadFiles";

/** Returns false when it can't run now (an upload already running, say). */
export type CommandHandler = () => boolean | undefined;

/** What the page can do now, by the part of it that does it. */
const handlersAtom = Atom.make(
  () => new Map<LibraryCommand, readonly CommandHandler[]>()
).pipe(Atom.keepAlive);

/** Answers a command while the Scope is open; the newest handler wins. */
export const handleLibraryCommand = (
  command: LibraryCommand,
  handler: CommandHandler
) =>
  Effect.flatMap(AtomRegistry.AtomRegistry, (registry) => {
    const handlers = registry.get(handlersAtom);
    const change = (
      next: (now: readonly CommandHandler[]) => readonly CommandHandler[]
    ) =>
      Effect.sync(() => {
        handlers.set(command, next(handlers.get(command) ?? []));
      });
    return Effect.acquireRelease(
      change((now) => [...now, handler]),
      () => change((now) => now.filter((item) => item !== handler))
    );
  });

export const runLibraryCommand = (command: LibraryCommand) =>
  Effect.map(AtomRegistry.AtomRegistry, (registry) => {
    const handler = registry.get(handlersAtom).get(command)?.at(-1);
    return handler ? handler() !== false : false;
  });
