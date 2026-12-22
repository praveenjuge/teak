import { APP_BASE_PATH } from "@teak/shared/webRoutes";
import { Effect, Layer, Schema } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import type * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import { locationAtom, routerAtom } from "./routerAtom";

/**
 * Links and navigation for Effect UI components, through the app's router.
 *
 * A component that draws links takes `linkMessages` into its Message, draws
 * them with `link`, answers both messages with `follow`, and provides
 * `navigationCommands`:
 *
 *     const Message = UiSchema.TaggedEnum({ ...linkMessages, Other: {} });
 *     update: {
 *       Followed: ($, message) => $.run(follow(message)),
 *       Approached: ($, message) => $.run(follow(message)),
 *     }
 *     view: (h) => link(h, "/settings").children("Settings")
 *
 * Paths leave out the `/app` base path, and may carry a search.
 */
export const linkMessages = {
  Approached: { to: Schema.String },
  Followed: { to: Schema.String },
};
type LinkMessage =
  | { readonly _tag: "Approached"; readonly to: string }
  | { readonly _tag: "Followed"; readonly to: string };

const routerCommand = <A>(
  run: (
    router: NonNullable<Atom.Type<typeof routerAtom>>,
    args: A
  ) => Promise<unknown>
) =>
  Effect.map(
    AtomRegistry.AtomRegistry,
    (registry) => (args: A) =>
      Effect.suspend(() => {
        const router = registry.get(routerAtom);
        return router
          ? Effect.ignore(Effect.tryPromise(() => run(router, args)))
          : Effect.void;
      })
  );

/** Goes to a page of the app. */
export class Navigate extends Command.Service<Navigate>()(
  "@teak/web/Navigate",
  {
    args: {
      /** Takes the place of the page in the history. */
      replace: Schema.optional(Schema.Boolean),
      /** False keeps the page where it is scrolled. */
      resetScroll: Schema.optional(Schema.Boolean),
      to: Schema.String,
    },
  }
) {
  static readonly layer = this.toLayer(
    routerCommand(
      (
        router,
        {
          to,
          ...options
        }: { replace?: boolean; resetScroll?: boolean; to: string }
      ) => router.navigate({ href: to, ...options })
    )
  );
}

/** Starts loading a page someone heads for, as the router's links do. */
export class Preload extends Command.Service<Preload>()("@teak/web/Preload", {
  args: { to: Schema.String },
}) {
  static readonly layer = this.toLayer(
    routerCommand((router, { to }: { to: string }) =>
      router.preloadRoute({ to: ".", href: to })
    )
  );
}

export const navigationCommands = Layer.mergeAll(Navigate.layer, Preload.layer);

export const follow = ({ _tag, to }: LinkMessage) =>
  _tag === "Followed" ? Navigate.make({ to }) : Preload.make({ to });

/**
 * A link to a page of the app; the browser keeps modified clicks. `followed`
 * replaces the message a click sends, for a link that does more than follow.
 */
export const link = <M>(
  h: Html.H<M | LinkMessage>,
  to: string,
  followed: M | LinkMessage = { _tag: "Followed", to }
) => {
  const approached: LinkMessage = { _tag: "Approached", to };
  return h.a
    .attr("href", APP_BASE_PATH + to)
    .on("focus", approached)
    .on("pointerenter", approached)
    .on(
      "click",
      ({ alt, button, ctrl, meta, shift }) =>
        button !== 0 || ctrl || shift || alt || meta ? undefined : followed,
      { preventDefault: true }
    );
};

/** What a component lists in `reads` to know which page shows. */
export const Pathname = UiAtom.share(
  Atom.map(locationAtom, ({ pathname }) => pathname),
  { name: "Pathname" }
);
