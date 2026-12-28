import type { Schema } from "effect";
import type { PublicApiOperationId } from "../contract";

/** Who may call an operation. */
export type OperationSecurity =
  /** An API key or OAuth token: the default. */
  | "key"
  /** WorkOS Connect's own token, for disconnecting an app. */
  | "connect"
  /** No credential. */
  | "none"
  /** Only a Teak app's own sign-in (`access: "session"`). */
  | "session";

export interface ApiOperation {
  /**
   * The JSON body, for the operations `PUBLIC_API_BODIES` doesn't hold.
   */
  body?: Schema.Top;
  description?: string;
  /** Other answers it gives, by status: what each means. */
  errors?: Readonly<Record<number, string>>;
  /**
   * Only Teak's own apps call it, though it needs no session: listed with
   * the apps' operations in the API guide. Every `session` operation is too.
   */
  forApps?: true;
  /** Other success statuses that answer the same `response`. */
  orStatus?: Readonly<Record<number, string>>;
  /**
   * The query parameters, as one object: a field's description is the
   * parameter's, and a field that isn't optional is required. Path
   * parameters come from the operation's path.
   */
  query?: Schema.Struct<Schema.Struct.Fields>;
  /** What it answers; left out, it answers 204 with no body. */
  response?: Schema.Top;
  /** What a success means, in a few words. */
  responseDescription?: string;
  /** Who may call it: `key` by default. */
  security?: OperationSecurity;
  /** The success status: 200 by default, 204 without a `response`. */
  status?: number;
  summary: string;
}

/** Operations by `operationId`, as each area of the API declares them. */
export type ApiOperations = Partial<Record<PublicApiOperationId, ApiOperation>>;
