import { Option } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { replaceEqualDeep } from "./appStore/replaceEqualDeep";

/**
 * An Atom whose value stays the same object for as long as `read` gives the
 * same answer, so what follows from it doesn't run again.
 */
export const steadyAtom = <A>(
  read: (get: Atom.AtomContext) => A
): Atom.Atom<A> =>
  Atom.readable((get) => {
    const before = Option.getOrUndefined(get.self<A>());
    return replaceEqualDeep(before, read(get));
  });
