import { PUBLIC_API_MAX_LIMIT } from "@teak/shared/publicApiLimits";
import { Schema, SchemaTransformation } from "effect";
import type { QueryReading } from "../requestCheck";

// Query parameters several areas share, each with the one sentence the API
// refuses it with (its `message`) and how the vault reads it before judging
// it (its `queryReading`).

/** A query parameter's one refusal, whatever is wrong with it. */
export const refused = (name: string, problem: string) =>
  `Query parameter \`${name}\` ${problem}`;

/**
 * Text the vault trims, and leaves out when blank (`parseOptionalString`).
 */
export const TEXT: QueryReading = { blank: "absent", trim: true };

/** `limit`: a whole number from 1; one above the most is the most. */
export const pageLimit = (description: string) =>
  Schema.optionalKey(
    Schema.Finite.check(Schema.isInt())
      .check(Schema.isGreaterThanOrEqualTo(1))
      .annotate({ description })
      .pipe(
        Schema.decodeTo(
          Schema.Finite,
          SchemaTransformation.transform({
            decode: (size) => Math.min(size, PUBLIC_API_MAX_LIMIT),
            encode: (size) => size,
          })
        )
      )
      .annotate({
        message: refused(
          "limit",
          `must be a whole number from 1 to ${PUBLIC_API_MAX_LIMIT}`
        ),
      })
  );

/** `cursor`: the `nextCursor` of the page before; blank is no cursor. */
export const pageCursor = Schema.optionalKey(
  Schema.String.annotate({
    description: "pageInfo.nextCursor from the previous page",
    queryReading: { blank: "absent" } satisfies QueryReading,
  })
);
