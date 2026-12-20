// `messages/*.json?source`: a catalog's ICU text, which the web app's build
// doesn't compile (apps/web/scripts/precompileMessagesPlugin.ts).
declare module "*.json?source" {
  const catalog: Record<string, unknown>;
  export default catalog;
}
