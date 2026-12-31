/** The largest prime a 32-bit number holds, and a multiplier known to mix well. */
const PRIME = 2_147_483_647;
const MULTIPLIER = 48_271;

/**
 * The same choices for the same seed, for tests that try things at random: a
 * failure names its seed and can be repeated (Park and Miller's generator).
 */
export const randomOf = (seed: number) => {
  // Seeds next to each other start far apart.
  let state = ((seed + 1) * 7_919_191) % PRIME;
  const next = () => {
    state = (state * MULTIPLIER) % PRIME;
    return state / PRIME;
  };
  const pick = <A>(from: readonly A[]): A =>
    from[Math.floor(next() * from.length)] as A;
  return { chance: (odds: number) => next() < odds, pick };
};
