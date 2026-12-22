/** `make`, giving the last result again while its arguments are the same. */
export const lastResult = <Args extends readonly unknown[], A>(
  make: (...args: Args) => A
) => {
  let last: { readonly args: Args; readonly value: A } | undefined;
  return (...args: Args): A => {
    if (!last?.args.every((arg, index) => Object.is(arg, args[index]))) {
      last = { args, value: make(...args) };
    }
    return last.value;
  };
};
