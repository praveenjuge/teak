import type { RequestSession } from "./requestSession";
import type { ServerTimings } from "./serverTiming";

/** What `server.ts` gives everything that renders one page. */
export interface RequestContext {
  /** The CSP nonce every inline script of the page carries. */
  readonly nonce: string;
  readonly session: RequestSession;
  readonly timings: ServerTimings;
}

let read: () => RequestContext | undefined = () => undefined;

/**
 * The request being answered, or undefined outside one (the browser, a
 * test). Apart from the storage behind it (`requestStorage.ts`), which needs
 * Node's API, because code the browser also runs asks for it.
 */
export const currentRequest = (): RequestContext | undefined => read();

export const readRequestFrom = (source: typeof read): void => {
  read = source;
};
