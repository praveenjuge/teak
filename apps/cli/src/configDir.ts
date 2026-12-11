import { homedir } from "node:os";
import path from "node:path";

/** Where the CLI keeps its files: `$XDG_CONFIG_HOME/teak` or `~/.config/teak`. */
export const configDir = () =>
  path.join(
    process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config"),
    "teak"
  );
