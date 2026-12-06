import type { Value } from "./wireValue";

/**
 * An expected failure of an app API or workflow RPC function: its `data`
 * (usually `{ code, message }`, or a bare code string) crosses the wire as
 * the answer's `data`, so the caller can tell one failure from another.
 */
export class AppError<TData extends Value = Value> extends Error {
  readonly data: TData;

  constructor(data: TData) {
    super(typeof data === "string" ? data : JSON.stringify(data));
    this.name = "AppError";
    this.data = data;
  }
}
