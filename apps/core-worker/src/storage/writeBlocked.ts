export class ObjectWriteBlockedError extends Error {
  constructor() {
    super("Object writes are blocked.");
    this.name = "ObjectWriteBlockedError";
  }
}
