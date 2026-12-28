import { Effect, Result } from "effect";
import { GateFailure } from "./gateFailure";
import { InvalidOpInput } from "./opFailure";

// The gate's old hand-built requests, answered until every running copy of
// the Worker calls it over RPC. Delete this file one deploy after that.

const gateFailed = (message: string) =>
  new GateFailure({ cause: new Error(message) });

type WireValue =
  | null
  | string
  | number
  | boolean
  | ["date", string]
  | ["headers", [string, string][]]
  | ["buffer", number[]]
  | ["array", WireValue[]]
  | ["object", [string, WireValue][]];

type Wired<A> = Result.Result<A, GateFailure>;

const encode = (value: unknown): Wired<WireValue> => {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return Result.succeed(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return Result.succeed(value);
  }
  if (value instanceof Date) {
    return Result.succeed(["date", value.toISOString()]);
  }
  if (value instanceof Headers) {
    return Result.succeed(["headers", [...value.entries()]]);
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    const bytes =
      value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return Result.succeed(["buffer", [...bytes]]);
  }
  if (Array.isArray(value)) {
    return Result.map(
      Result.all(value.map((item) => encode(item ?? null))),
      (items): WireValue => ["array", items]
    );
  }
  if (
    typeof value === "object" &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  ) {
    return Result.map(
      Result.all(
        Object.entries(value)
          .filter(([, item]) => item !== undefined)
          .map(([key, item]) =>
            Result.map(encode(item), (wired): [string, WireValue] => [
              key,
              wired,
            ])
          )
      ),
      (entries): WireValue => ["object", entries]
    );
  }
  return Result.fail(gateFailed("unsupported_object_gate_wire_value"));
};
const decode = (value: WireValue): Wired<unknown> => {
  if (!Array.isArray(value)) {
    return Result.succeed(value);
  }
  switch (value[0]) {
    case "date":
      return Result.succeed(new Date(value[1]));
    case "headers":
      return Result.succeed(new Headers(value[1]));
    case "buffer":
      return Result.succeed(Uint8Array.from(value[1]).buffer);
    case "array":
      return Result.all(value[1].map(decode));
    case "object":
      return Result.map(
        Result.all(
          value[1].map(([key, item]) =>
            Result.map(decode(item), (read) => [key, read] as const)
          )
        ),
        Object.fromEntries
      );
    default:
      return Result.fail(
        new GateFailure({
          cause: new InvalidOpInput("invalid_object_gate_wire_value"),
        })
      );
  }
};
export const serialize = (value: unknown): Effect.Effect<string, GateFailure> =>
  Effect.fromResult(
    Result.map(encode(value), (wired) => JSON.stringify(wired))
  );
export const deserialize = <T>(value: string): Effect.Effect<T, GateFailure> =>
  Effect.fromResult(
    Result.try({
      try: () => JSON.parse(value) as WireValue,
      catch: (cause) => new GateFailure({ cause }),
    }).pipe(Result.flatMap(decode))
  ) as Effect.Effect<T, GateFailure>;
/** The options a write's `x-options` header carries. */
export const optionsOf = <T extends object>(request: Request) => {
  const wired = request.headers.get("x-options");
  return wired === null ? Effect.succeed({} as T) : deserialize<T>(wired);
};
