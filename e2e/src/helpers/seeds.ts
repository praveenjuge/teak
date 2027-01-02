const SEEDS_A_RUN = 10;

/**
 * The seeds of a random spec: its own, the same on every run, or ten others
 * from `E2E_FIRST_SEED` on. The daily run starts somewhere new each time.
 */
export const seeds = (own: readonly number[]): readonly number[] => {
  const first = Number(process.env.E2E_FIRST_SEED);
  return first > 0
    ? Array.from({ length: SEEDS_A_RUN }, (_, at) => first + at)
    : own;
};
