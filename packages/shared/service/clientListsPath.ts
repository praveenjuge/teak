/**
 * Where the backend serves the lists the apps and the extension would
 * otherwise only get with a store release (`clientLists.ts`), under the API's
 * base URL.
 *
 * Installed versions read this path for as long as they live, so the document
 * only grows: add a key, never rename, remove or retype one. A change that
 * can't be additive gets a new path.
 */
export const CLIENT_LISTS_PATH = "/client-lists/v1.json";
