export const cn = (...tokens: (string | false | null | undefined)[]) =>
  tokens.filter(Boolean).join(" ");

type Choices = Record<string, Record<string, string>>;
type Selection<T extends Choices> = {
  [K in keyof T]?: (keyof T[K] & string) | null;
};

export type VariantProps<F extends (...args: never[]) => string> = Omit<
  NonNullable<Parameters<F>[0]>,
  "className"
>;

export function variants<T extends Choices>(
  base: string,
  config: { variants: T; defaultVariants: Selection<T> }
) {
  const keys = Object.keys(config.variants) as (keyof T)[];
  return (props: Selection<T> & { className?: string } = {}) =>
    cn(
      base,
      ...keys.map((key) => {
        const value =
          props[key] === undefined ? config.defaultVariants[key] : props[key];
        return value === null || value === undefined
          ? undefined
          : config.variants[key][value];
      }),
      props.className
    );
}
