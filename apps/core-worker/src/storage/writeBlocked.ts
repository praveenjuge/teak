/** The deletion gate refused a write: the account is being deleted. */
export class ObjectWriteBlockedError extends Error {
  constructor() {
    super("Object writes are blocked.");
    this.name = "ObjectWriteBlockedError";
  }
}
