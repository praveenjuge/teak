import { Effect } from "effect";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useRef,
  useState,
} from "react";
import { resource, useScoped } from "@/lib/scoped";

export type LibraryCommand =
  | "emptyTrash"
  | "openShortcuts"
  | "recordAudio"
  | "uploadFiles";

/** Returns false when it can't run now (an upload already running, say). */
type CommandHandler = () => boolean | undefined;

interface LibraryCommands {
  register: (command: LibraryCommand, handler: CommandHandler) => () => void;
  run: (command: LibraryCommand) => boolean;
}

const LibraryCommandsContext = createContext<LibraryCommands | null>(null);

export function LibraryCommandsProvider({ children }: { children: ReactNode }) {
  const [commands] = useState<LibraryCommands>(() => {
    const handlers = new Map<LibraryCommand, CommandHandler[]>();
    return {
      register: (command, handler) => {
        handlers.set(command, [...(handlers.get(command) ?? []), handler]);
        return () => {
          handlers.set(
            command,
            (handlers.get(command) ?? []).filter((item) => item !== handler)
          );
        };
      },
      run: (command) => {
        const handler = handlers.get(command)?.at(-1);
        return handler ? handler() !== false : false;
      },
    };
  });
  return (
    <LibraryCommandsContext.Provider value={commands}>
      {children}
    </LibraryCommandsContext.Provider>
  );
}

export function useLibraryCommand(
  command: LibraryCommand,
  handler: CommandHandler
) {
  const commands = useContext(LibraryCommandsContext);
  const handlerRef = useRef(handler);
  useScoped(() =>
    Effect.sync(() => {
      handlerRef.current = handler;
    })
  );
  useScoped(
    () =>
      resource(() => commands?.register(command, () => handlerRef.current())),
    [command, commands]
  );
}

export function useRunLibraryCommand(): (command: LibraryCommand) => boolean {
  const commands = useContext(LibraryCommandsContext);
  return useCallback(
    (command: LibraryCommand) => commands?.run(command) ?? false,
    [commands]
  );
}
