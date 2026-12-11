import { Effect } from "effect";
// Cloudflare's Images binding accepts raw inputs up to 20 MB. The
// URL-transformation path takes larger sources: its remote-image limit covers
// Teak's upload ceiling.
export const IMAGES_BINDING_MAX_INPUT_BYTES = 20 * 1024 * 1024;

/**
 * What `use` makes of the source through the Images binding: null when the binding is missing,
 * the source is over its limit or gone, or `use` fails (its body is then
 * cancelled). Only a failure to open the source fails.
 */
export const imagesBindingOutput = <T, E, R, E2>(
  images: ImagesBinding | undefined,
  sourceSize: number,
  open: Effect.Effect<R2ObjectBody | null, E, R>,
  use: (
    images: ImagesBinding,
    object: R2ObjectBody
  ) => Effect.Effect<T | null, E2>
): Effect.Effect<T | null, E, R> =>
  Effect.gen(function* () {
    if (!images || sourceSize > IMAGES_BINDING_MAX_INPUT_BYTES) {
      return null;
    }
    const object = yield* open;
    if (!object) {
      return null;
    }
    return yield* use(images, object).pipe(
      Effect.catchCause(() =>
        Effect.promise(() => object.body.cancel().catch(() => undefined)).pipe(
          Effect.as(null)
        )
      )
    );
  });
