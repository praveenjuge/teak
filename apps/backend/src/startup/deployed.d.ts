/**
 * Defined by the deployed Worker's bundle alone (`define` in wrangler.jsonc).
 * The local stack and the tests leave it out, so `typeof TEAK_DEPLOYED ===
 * "undefined"` marks local-only code, which the deployed bundle drops along
 * with everything only it imports. Ask in place: a shared constant would keep
 * the code in the bundle.
 */
declare const TEAK_DEPLOYED: true | undefined;
