/**
 * Teak's own rules for `bun lint`, loaded and switched on per folder in
 * bunfig.toml. Each has samples that must fail and pass in plugin.test.ts.
 * Turn one off for a line with
 * `// eslint-disable-next-line teak/<rule> -- <why>`.
 */

interface Node {
  readonly end: number;
  readonly start: number;
  readonly type: string;
}

/** The parts of an ESTree node these rules read; what's absent is undefined. */
interface Fields extends Node {
  readonly arguments: Fields[];
  readonly async?: boolean;
  readonly body: Fields;
  readonly callee: Fields;
  readonly computed?: boolean;
  readonly expression: Fields;
  readonly key: Fields;
  readonly name: unknown;
  readonly object: Fields;
  readonly openingElement: Fields;
  readonly parent: Fields;
  readonly property: Fields;
  readonly quasis: { readonly value: { readonly raw: string } }[];
  readonly value: unknown;
}

interface Context {
  readonly report: (problem: { message: string; node: Node }) => void;
  readonly sourceCode: {
    readonly getText: (node: Node) => string;
    readonly visitorKeys: Readonly<Record<string, readonly string[]>>;
  };
}

type Visitor = Record<string, (node: Fields) => void>;

const rule = (create: (context: Context) => Visitor) => ({
  create,
  meta: { schema: [], type: "problem" },
});

const isNode = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && "type" in value;

const children = (context: Context, node: Fields): Fields[] =>
  (context.sourceCode.visitorKeys[node.type] ?? [])
    .flatMap((key) => node[key as keyof Fields] as unknown)
    .filter(isNode);

/** Whether `node` or anything in it passes, not looking inside `until`. */
const contains = (
  context: Context,
  node: Fields,
  passes: (inner: Fields) => boolean,
  until: (inner: Fields) => boolean = () => false
): boolean =>
  passes(node) ||
  (!until(node) &&
    children(context, node).some((child) =>
      contains(context, child, passes, until)
    ));

const isIdentifier = (node: Fields, ...names: string[]): boolean =>
  node.type === "Identifier" && names.includes(String(node.name));

/** The `name` in `object.name`. */
const memberName = (node: Fields): string | undefined =>
  node.type === "MemberExpression" && !node.computed
    ? String(node.property.name)
    : undefined;

const isString = (node: Fields): boolean =>
  node.type === "Literal" && typeof node.value === "string";

/** `$x.removeChild($y)`, `$x.reload()` and so on. */
const isMethodCall = (node: Fields, name: string, args: number): boolean =>
  node.type === "CallExpression" &&
  memberName(node.callee) === name &&
  node.arguments.length === args;

const noBareAppReload = rule((context) => ({
  CallExpression(node) {
    if (isMethodCall(node, "reload", 0)) {
      context.report({
        message:
          "The app renders on the server, so after a bare reload a spec can act on the page before it hydrates and the action does nothing. Use reloadApp(browser) from helpers/app, which waits for data-hydrated.",
        node,
      });
    }
  },
}));

const noE2eAgent = rule((context) => ({
  CallExpression(node) {
    const { callee } = node;
    if (
      ["act", "assert"].includes(memberName(callee) ?? "") &&
      isIdentifier(callee.object, "agent")
    ) {
      context.report({
        message:
          "No suite has a model. Use a locator or an exact expect assertion.",
        node,
      });
    }
  },
}));

const FIXED_WAIT =
  "A fixed wait guesses how long the app takes. Wait on what the app shows when it is ready, or poll with expect.poll.";

const noE2eGuesswork = rule((context) => {
  const checkLoop = (node: Fields) => {
    const swallowsFailure = (inner: Fields) =>
      inner.type === "TryStatement" || isMethodCall(inner, "catch", 1);
    if (contains(context, node.body, swallowsFailure)) {
      context.report({
        message:
          "A loop that retries a failing step hides why it failed. Wait on what the app shows when it is ready (expect(locator).toBeVisible(), data-state, aria-busy), or poll a value with expect.poll; retry() in helpers/test.ts is for a block that must rerun together.",
        node,
      });
    }
  };
  return {
    CallExpression(node) {
      const { arguments: args, callee } = node;
      const [, delay] = args;
      if (
        isMethodCall(node, "waitForTimeout", 1) ||
        (isIdentifier(callee, "setTimeout") &&
          typeof delay?.value === "number" &&
          delay.value !== 0)
      ) {
        context.report({ message: FIXED_WAIT, node });
      }
      if (
        memberName(callee) === "skip" &&
        isIdentifier(callee.object, "test", "describe", "it")
      ) {
        context.report({
          message:
            "A skipped test hides drift until someone remembers it. Fix the test or delete it.",
          node,
        });
      }
    },
    DoWhileStatement: checkLoop,
    ForStatement: checkLoop,
    Literal(node) {
      if (node.value === "networkidle") {
        context.report({
          message:
            "networkidle never settles on a page with live queries. Wait on what the app shows when it is ready.",
          node,
        });
      }
    },
    WhileStatement: checkLoop,
  };
});

const noFloatingAssertion = rule((context) => ({
  ExpressionStatement(node) {
    if (node.expression.type !== "CallExpression") {
      return;
    }
    let { object } = node.expression.callee;
    if (object && memberName(object) === "not") {
      ({ object } = object);
    }
    if (
      object &&
      ["rejects", "resolves"].includes(memberName(object) ?? "") &&
      object.object.type === "CallExpression" &&
      isIdentifier(object.object.callee, "expect")
    ) {
      context.report({
        message:
          "Await the rejects or resolves assertion so a failure fails the test.",
        node,
      });
    }
  },
}));

const PROMISE_API = [
  "all",
  "allSettled",
  "any",
  "race",
  "reject",
  "resolve",
  "try",
  "withResolvers",
];

const noPromiseCode = rule((context) => {
  const report = (node: Node) =>
    context.report({
      message:
        "This workspace is all Effect: write this as an Effect (Effect.tryPromise at a real Promise boundary, Effect.fn for functions, HttpClient for fetch, Effect.try/catchTag for errors). See scripts/ci/effect-gate.ts.",
      node,
    });
  const checkFunction = (node: Fields) => {
    if (node.async) {
      const { parent } = node;
      const isMethod =
        parent.type === "MethodDefinition" ||
        (parent.type === "Property" && parent.value === node);
      report(isMethod ? parent : node);
    }
  };
  return {
    ArrowFunctionExpression: checkFunction,
    CallExpression(node) {
      const { callee } = node;
      const name = memberName(callee) ?? "";
      if (
        isIdentifier(callee, "fetch") ||
        name === "then" ||
        (name === "fetch" &&
          isIdentifier(callee.object, "globalThis", "self", "window")) ||
        (PROMISE_API.includes(name) && isIdentifier(callee.object, "Promise"))
      ) {
        report(node);
      }
    },
    FunctionDeclaration: checkFunction,
    FunctionExpression: checkFunction,
    NewExpression(node) {
      if (isIdentifier(node.callee, "Promise")) {
        report(node);
      }
    },
    TryStatement: report,
  };
});

const noRemoveChild = rule((context) => ({
  CallExpression(node) {
    if (isMethodCall(node, "removeChild", 1)) {
      context.report({
        message:
          "Use node.remove(). The web app's PostHog filter drops removeChild NotFoundErrors as browser-extension noise (apps/web/src/lib/posthog-config.ts).",
        node,
      });
    }
  },
}));

const SEE_THROUGH =
  /(?:^|[\s"':])(?:text|fill|stroke)-[a-z][a-z0-9-]*\/(?:[0-9]+|\[)/;
const SOLID_SVG = /svg[^\s]*\]:text-[a-z][a-z0-9-]*(?:\s|"|$)/;
const SEE_THROUGH_SVG =
  /svg[^\s]*\]:(?:text|fill|stroke)-[a-z][a-z0-9-]*\/(?:[0-9]+|\[)/;

const noTranslucentIconColor = rule((context) => {
  const report = (node: Node) =>
    context.report({
      message:
        "Icons need a solid color: overlapping strokes in a see-through color (text-x/55) show brighter spots. Use a solid color and fade the svg with opacity, e.g. [&>svg]:text-x [&>svg]:opacity-55.",
      node,
    });
  const isIcon = (opening: Fields) =>
    /^[A-Z]/.test(context.sourceCode.getText(opening.name as Fields));
  const hasSeeThroughClass = (opening: Fields) =>
    children(context, opening).some((attribute) => {
      if (
        attribute.type !== "JSXAttribute" ||
        (attribute.name as Fields).name !== "className" ||
        !isNode(attribute.value)
      ) {
        return false;
      }
      const classes = context.sourceCode.getText(attribute.value);
      return (
        SEE_THROUGH.test(classes) &&
        !classes.includes("placeholder:text-") &&
        !SOLID_SVG.test(classes)
      );
    });
  return {
    JSXElement(node) {
      if (!hasSeeThroughClass(node.openingElement)) {
        return;
      }
      const holdsIcon = contains(
        context,
        node,
        (inner) =>
          inner.type === "JSXOpeningElement" &&
          "selfClosing" in inner &&
          inner.selfClosing === true &&
          isIcon(inner)
      );
      if (holdsIcon) {
        report(node);
      }
    },
    Literal(node) {
      if (!isString(node)) {
        return;
      }
      const text = String(node.value);
      if (
        SEE_THROUGH_SVG.test(text) ||
        (text.includes("svg") &&
          SEE_THROUGH.test(text) &&
          !SOLID_SVG.test(text))
      ) {
        report(node);
      }
    },
  };
});

/** Attributes people see or hear. */
const READ_ALOUD = [
  "alt",
  "aria-description",
  "aria-label",
  "placeholder",
  "title",
];

/** The name, a link, or search syntax such as `tag:design type:link`. */
const SAME_IN_EVERY_LANGUAGE =
  /^(?:Teak|@\w+|https?:\/\/\S*|\w+:\w+(?: \w+:\w+)*)$/;

const hasWords = (text: string): boolean =>
  /[A-Za-z]{2,}/.test(text) && !SAME_IN_EVERY_LANGUAGE.test(text);

const isStringWithWords = (node: Fields): boolean =>
  node.type === "TemplateLiteral"
    ? hasWords(node.quasis.map(({ value }) => value.raw).join(" "))
    : isString(node) && hasWords(String(node.value));

const noUiString = rule((context) => {
  const report = (node: Node) =>
    context.report({
      message:
        "Text people read comes from the @teak/shared/i18n catalog: use t() (see teakvault.com/docs/translating). For dates and numbers, pass the app's own locale to Intl instead of a fixed locale.",
      node,
    });
  const holdsWords = (value: unknown): boolean =>
    isNode(value) &&
    contains(context, value, isStringWithWords, (inner) =>
      ["BinaryExpression", "CallExpression"].includes(inner.type)
    );
  const isReadAloud = (name: unknown) => READ_ALOUD.includes(String(name));
  return {
    CallExpression(node) {
      const { arguments: args, callee } = node;
      const [first, second] = args;
      const name = memberName(callee);
      if (
        isIdentifier(callee, "toast") ||
        (name !== undefined && isIdentifier(callee.object, "toast"))
      ) {
        if (first && isStringWithWords(first)) {
          report(node);
        }
      } else if (name === "children") {
        // Effect UI: h.p.children("Words")
        for (const child of args.filter(holdsWords)) {
          report(child);
        }
      } else if (name === "attr" && isReadAloud(first?.value)) {
        if (holdsWords(second)) {
          report(node);
        }
      } else if (name === "attrs" && first?.type === "ObjectExpression") {
        for (const property of children(context, first)) {
          if (
            property.type === "Property" &&
            isReadAloud(property.key.name ?? property.key.value) &&
            holdsWords(property.value)
          ) {
            report(property);
          }
        }
      }
    },
    JSXAttribute(node) {
      if (isReadAloud((node.name as Fields).name) && holdsWords(node.value)) {
        report(node);
      }
    },
    Literal(node) {
      if (node.value === "en-US") {
        report(node);
      }
    },
  };
});

export default {
  meta: { name: "teak" },
  rules: {
    "no-bare-app-reload": noBareAppReload,
    "no-e2e-agent": noE2eAgent,
    "no-e2e-guesswork": noE2eGuesswork,
    "no-floating-assertion": noFloatingAssertion,
    "no-promise-code": noPromiseCode,
    "no-remove-child": noRemoveChild,
    "no-translucent-icon-color": noTranslucentIconColor,
    "no-ui-string": noUiString,
  },
};
