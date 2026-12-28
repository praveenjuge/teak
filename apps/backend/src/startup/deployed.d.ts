/**
 * Defined by the deployed Worker's bundle alone (`define` in wrangler.jsonc),
 * so `typeof TEAK_DEPLOYED === "undefined"` marks local-only code, which that
 * bundle drops with everything only it imports. Ask in place: a shared constant
 * would keep the code in the bundle.
 */
declare const TEAK_DEPLOYED: true | undefined;
