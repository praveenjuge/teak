/**
 * The local stacks' token for teak-api's `/internal` routes (the account
 * copy). A local value only: deployed teak-api has none unless one is put.
 * Kept apart from `dev/teak-api.ts` so E2E specs, which load under Node,
 * can read it.
 */
export const LOCAL_ADMIN_TOKEN = "teak-api-local-admin-token-0001";
