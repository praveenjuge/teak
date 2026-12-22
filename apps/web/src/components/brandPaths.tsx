export const brandPaths = (
  paths: readonly { readonly d: string; readonly evenOdd: boolean }[]
) =>
  paths.map(({ d, evenOdd }) =>
    evenOdd ? (
      <path clipRule="evenodd" d={d} fillRule="evenodd" key={d} />
    ) : (
      <path d={d} key={d} />
    )
  );
