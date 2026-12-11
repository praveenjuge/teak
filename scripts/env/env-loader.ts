import { Effect, FileSystem, Option, Path } from "effect";
import { type SupportedTarget, TARGET_DOTENV_FILES } from "./env-targets.ts";

export interface ParsedDotenv {
  names: string[];
  values: Map<string, string>;
}

export const parseDotenvContent = (content: string): ParsedDotenv => {
  const values = new Map<string, string>();
  for (const line of content.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) {
      continue;
    }
    const index = trimmed.indexOf("=");
    const key = trimmed.slice(0, index).trim();
    if (!key || values.has(key)) {
      continue;
    }
    const raw = trimmed.slice(index + 1).trim();
    // Unquoted values end at an inline comment (`NAME=value # note`).
    const value = (
      /^['"]/.test(raw) ? raw : raw.replace(/\s+#.*$/, "")
    ).replace(/^(['"])(.*)\1$/, "$2");
    values.set(key, value);
  }
  return { names: [...values.keys()], values };
};

export const parseDotenvValue = (
  content: string,
  name: string
): string | undefined => parseDotenvContent(content).values.get(name);

/** The file's variables; None when it doesn't exist or can't be read. */
export const readDotenvFile = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(path).pipe(
    Effect.map((content) => Option.some(parseDotenvContent(content))),
    Effect.orElseSucceed(() => Option.none<ParsedDotenv>())
  );
});

export interface LoadedEnvFile {
  exists: boolean;
  names: string[];
  path: string;
}

export interface TargetEnv {
  files: LoadedEnvFile[];
  target: SupportedTarget;
  values: Map<string, string>;
}

/** Every dotenv file `target` reads, in order; a later file's value wins. */
export const loadTargetEnv = Effect.fnUntraced(function* (
  target: SupportedTarget,
  root: string
) {
  const path = yield* Path.Path;
  const files: LoadedEnvFile[] = [];
  const values = new Map<string, string>();
  for (const rel of TARGET_DOTENV_FILES[target]) {
    const parsed = Option.getOrUndefined(
      yield* readDotenvFile(path.join(root, rel))
    );
    files.push({
      path: rel,
      exists: parsed !== undefined,
      names: parsed?.names ?? [],
    });
    for (const [name, value] of parsed?.values ?? []) {
      values.set(name, value);
    }
  }
  return { target, files, values } satisfies TargetEnv;
});
