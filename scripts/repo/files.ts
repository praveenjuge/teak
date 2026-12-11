/**
 * Reading the repository's own config files as data: YAML (workflows,
 * skill frontmatter), JSONC (bun.lock, tsconfig, turbo.json, Wrangler),
 * TOML (bunfig), each through effect/encoding and, given a Schema, decoded
 * to a checked shape. A file that doesn't parse or decode fails with
 * `ConfigFileInvalid`, naming the file.
 */
import { Data, Effect, FileSystem, type Result, Schema } from "effect";
import { type EncodingError, Json5, Toml, Yaml } from "effect/encoding";

export class ConfigFileInvalid extends Data.TaggedError("ConfigFileInvalid")<{
  readonly message: string;
  readonly path: string;
}> {}

type Parser = (
  text: string
) => Result.Result<unknown, EncodingError.EncodingError>;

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
        Effect.fromResult(parse(text)).pipe(
          Effect.mapError(
            (error) => new ConfigFileInvalid({ message: error.message, path })
          )
        )
      )
    );

export const readYaml = reader(Yaml.parse);
/**
 * JSON with comments and trailing commas, as Bun (bun.lock), TypeScript and
 * Wrangler read it. effect/encoding's Jsonc refuses trailing commas, so this
 * reads with its JSON5 superset.
 */
export const readJsonc = reader(Json5.parse);
export const readToml = reader(Toml.parse);

/** `read(path)` decoded with `schema`. */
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
