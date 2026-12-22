import { AsyncLocalStorage } from "node:async_hooks";
import { type RequestContext, readRequestFrom } from "./requestContext";

const storage = new AsyncLocalStorage<RequestContext>();
readRequestFrom(() => storage.getStore());

/** Runs `answer`, and all it starts, with `context` as `currentRequest()`. */
export const withRequest = <A>(context: RequestContext, answer: () => A): A =>
  storage.run(context, answer);
