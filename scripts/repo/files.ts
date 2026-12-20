/**
 * Reading the repository's own config files as data: YAML (workflows,
 * skill frontmatter), JSONC (bun.lock, tsconfig, turbo.json, Wrangler),
 * TOML (bunfig), each through Bun's own parsers and, given a Schema, decoded
 * to a checked shape. A file that doesn't parse or decode fails with
 * `ConfigFileInvalid`, naming the file.
 */
import { Data, Effect, FileSystem, Result, Schema } from "effect";

export class ConfigFileInvalid extends Data.TaggedError("ConfigFileInvalid")<{
  readonly message: string;
  readonly path: string;
}> {}

type Parser = (text: string) => unknown;

const reader =
  (parse: Parser) =>
  (
    path: string
  ): Effect.Effect<unknown, ConfigFileInvalid, FileSystem.FileSystem> =>
    FileSystem.FileSystem.pipe(
      Effect.flatMap((fs) => fs.readFileString(path)),
      Effect.mapError(
        (error) => new ConfigFileInvalid({ message: error.message, path })
      ),
      Effect.flatMap((text) =>
        Effect.fromResult(
          Result.try({
            try: () => parse(text),
            catch: (error) =>
              error instanceof Error ? error : new Error(String(error)),
          })
        ).pipe(
          Effect.mapError(
            (error) => new ConfigFileInvalid({ message: error.message, path })
          )
        )
      )
    );

export const readYaml = reader(Bun.YAML.parse);
/** JSON with comments and trailing commas, as Bun, TypeScript and Wrangler read it. */
export const readJsonc = reader(Bun.JSONC.parse);
export const readToml = reader(Bun.TOML.parse);

export const decodedWith =
  <A>(schema: Schema.Decoder<A>) =>
  <R>(read: (path: string) => Effect.Effect<unknown, ConfigFileInvalid, R>) =>
  (path: string): Effect.Effect<A, ConfigFileInvalid, R> =>
    read(path).pipe(
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(schema)(value).pipe(
          Effect.mapError(
            (issue) => new ConfigFileInvalid({ message: issue.message, path })
          )
        )
      )
    );
