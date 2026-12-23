/** The docs site's page slug for an operation, as Blume names it: a dash before every capital, all lowercase. */
export const operationSlug = (operationId: string): string =>
  operationId.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
