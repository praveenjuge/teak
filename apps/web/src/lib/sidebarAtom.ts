import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { forgetKeptPages } from "./share/forgetPages";
import {
  clampSidebarWidth,
  SIDEBAR_COOKIE_NAME,
  SIDEBAR_WIDTH_COOKIE_NAME,
} from "./sidebarState";

const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export interface SidebarLayout {
  readonly isMobile: boolean;
  readonly isResizing: boolean;
  /** Whether the desktop sidebar shows its labels, or only its icons. */
  readonly open: boolean;
  /** Whether the phone's drawer is open. */
  readonly openMobile: boolean;
  readonly width: number;
}

/**
 * The sidebar's layout. Null until a page with a sidebar sets
 * it. Apart from `sidebar.ts`, which adds Effect UI's reader.
 */
export const sidebarAtom = Atom.make<SidebarLayout | null>(null).pipe(
  Atom.keepAlive
);

const keep = (name: string, value: boolean | number) =>
  Effect.andThen(
    Effect.sync(() => {
      // eslint-disable-next-line unicorn/no-document-cookie -- the Cookie Store API is missing in older Safari
      document.cookie = `${name}=${value}; path=/; max-age=${COOKIE_MAX_AGE}`;
    }),
    forgetKeptPages
  );

export const changeSidebar = (change: Partial<SidebarLayout>) =>
  Atom.update(sidebarAtom, (now) => (now ? { ...now, ...change } : now));

export const setSidebarOpen = (open: boolean) =>
  Effect.andThen(changeSidebar({ open }), keep(SIDEBAR_COOKIE_NAME, open));

export const setSidebarWidth = (
  value: number,
  options?: { readonly persist?: boolean }
) => {
  const width = clampSidebarWidth(value);
  return Effect.andThen(
    changeSidebar({ width }),
    options?.persist ? keep(SIDEBAR_WIDTH_COOKIE_NAME, width) : Effect.void
  );
};

/** Opens or closes the drawer on a phone, the labels anywhere else. */
export const toggleSidebar = Effect.flatMap(Atom.get(sidebarAtom), (now) => {
  if (!now) {
    return Effect.void;
  }
  return now.isMobile
    ? changeSidebar({ openMobile: !now.openMobile })
    : setSidebarOpen(!now.open);
});
