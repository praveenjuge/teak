/**
 * The note editor's test list: what a person does in a note, and the
 * Markdown it saves. Every browser engine runs all of it (`editor.e2e.ts`).
 *
 * In `at` and `caret`, `|` is the caret and the text around it says where.
 */

export type Step =
  | { readonly at: string; readonly to?: string }
  | { readonly type: string }
  /** Keys one after another. `Mod` is Cmd on a Mac and Ctrl elsewhere. */
  | { readonly press: string }
  | { readonly paste: string; readonly html?: string }
  | { readonly copyPaste: "copy" | "cut"; readonly at?: string }
  /** Typing through an input method: what it shows, then what is chosen. */
  | { readonly compose: readonly string[]; readonly final: string }
  /** A word an Android keyboard still underlines, so it may change it. */
  | { readonly underline: string }
  /** It moves its underline to the word at the caret, and changes that. */
  | { readonly rewrite: readonly [string, string] }
  /** A phone keyboard replaces the word before the caret. */
  | { readonly correct: readonly [string, string] }
  /** Backspace on Android, where Chrome deletes although it was told not to. */
  | { readonly deleteAnyway: number }
  | { readonly click: string }
  /** The caret slid from a line's start on to something that isn't text. */
  | { readonly slideTo: string }
  | { readonly sync: string };

export interface EditorCase {
  readonly caret?: string | readonly [string, string];
  readonly cardLinks?: boolean;
  readonly name: string;
  readonly note: string;
  readonly saves: string;
  readonly steps: readonly Step[];
}

const list = (
  area: string,
  cases: readonly EditorCase[]
): readonly [string, readonly EditorCase[]] => [area, cases];

const TABLE = "| A   | B   |\n| --- | --- |\n| 1   | 2   |";
const CARD = "[[Garden plan|teak:k17a8m9x2p3q4r5s6t7u8v9w0y1z2a3b]]";

export const editorCases = [
  list("typing", [
    {
      name: "into an empty note",
      note: "",
      steps: [{ at: "|" }, { type: "Hello there" }],
      saves: "Hello there",
      caret: "Hello there|",
    },
    {
      name: "in the middle of a word",
      note: "Hllo",
      steps: [{ at: "H|llo" }, { type: "e" }],
      saves: "Hello",
      caret: "He|llo",
    },
    {
      name: "leaves the rest of the note as it was written",
      note: "# Title\n\n- Parent\n  - Child\n\n```ts\nconst code = '<script>';\n```\n\nLast",
      steps: [{ at: "Last|" }, { type: " edited" }],
      saves:
        "# Title\n\n- Parent\n  - Child\n\n```ts\nconst code = '<script>';\n```\n\nLast edited",
    },
    {
      name: "over a selection",
      note: "One two three",
      steps: [{ at: "One |two", to: "two| three" }, { type: "2" }],
      saves: "One 2 three",
      caret: "One 2| three",
    },
    {
      name: "over a selection of several blocks",
      note: "# First\n\nSecond\n\n- Third item",
      steps: [{ at: "Fi|rst", to: "Third| item" }, { type: "x" }],
      saves: "# Fix item",
      caret: "Fix| item",
    },
    {
      name: "keeps spaces side by side",
      note: "a",
      steps: [{ at: "a|" }, { type: "  b" }],
      saves: "a  b",
      caret: "a  b|",
    },
    {
      name: "Markdown's own characters stay text",
      note: "",
      steps: [{ at: "|" }, { type: "2 * 3 [x] a_b & <b> ~" }],
      saves: "2 \\* 3 \\[x\\] a\\_b & \\<b> \\~",
    },
    {
      name: "right to left",
      note: "مرحبا",
      steps: [{ at: "مرحبا|" }, { type: " بك" }],
      saves: "مرحبا بك",
    },
  ]),
  list("line breaks", [
    {
      name: "Enter splits a paragraph",
      note: "HelloWorld",
      steps: [{ at: "Hello|World" }, { press: "Enter" }],
      saves: "Hello\n\nWorld",
      caret: "|World",
    },
    {
      name: "Enter at the end starts a paragraph",
      note: "Hello",
      steps: [{ at: "Hello|" }, { press: "Enter" }, { type: "World" }],
      saves: "Hello\n\nWorld",
    },
    {
      name: "Enter at the start pushes the text down",
      note: "Hello",
      steps: [{ at: "|Hello" }, { press: "Enter" }],
      saves: "\n\nHello",
      caret: "|Hello",
    },
    {
      name: "Enter after a heading starts a paragraph",
      note: "## Title",
      steps: [{ at: "Title|" }, { press: "Enter" }, { type: "Text" }],
      saves: "## Title\n\nText",
    },
    {
      name: "Enter inside a heading makes two headings",
      note: "## OneTwo",
      steps: [{ at: "One|Two" }, { press: "Enter" }],
      saves: "## One\n\n## Two",
    },
    {
      name: "Enter over a selection",
      note: "One two three",
      steps: [{ at: "One |two", to: "two| three" }, { press: "Enter" }],
      saves: "One \n\n three",
    },
    {
      name: "Shift+Enter breaks the line",
      note: "OneTwo",
      steps: [{ at: "One|Two" }, { press: "Shift+Enter" }],
      saves: "One  \nTwo",
      caret: "One|Two",
    },
    {
      name: "Shift+Enter at the end, then typing",
      note: "One",
      steps: [{ at: "One|" }, { press: "Shift+Enter" }, { type: "Two" }],
      saves: "One  \nTwo",
    },
    {
      name: "Backspace takes a line break back",
      note: "One  \nTwo",
      steps: [{ at: "|Two" }, { press: "Backspace" }],
      saves: "OneTwo",
      caret: "One|Two",
    },
    {
      name: "the left arrow goes over a divider in one press",
      note: "One\n\n---\n\nTwo",
      steps: [{ at: "|Two" }, { press: "ArrowLeft" }, { type: "!" }],
      caret: "One!|",
      saves: "One!\n\n---\n\nTwo",
    },
  ]),
  list("deleting", [
    {
      name: "Backspace takes one character",
      note: "Hello",
      steps: [{ at: "Hel|lo" }, { press: "Backspace" }],
      saves: "Helo",
      caret: "He|lo",
    },
    {
      name: "Delete takes the next character",
      note: "Hello",
      steps: [{ at: "Hel|lo" }, { press: "Delete" }],
      saves: "Helo",
      caret: "Hel|o",
    },
    {
      name: "Backspace takes a whole emoji",
      note: "Hi 👩🏽‍💻!",
      steps: [{ at: "👩🏽‍💻|!" }, { press: "Backspace" }],
      saves: "Hi !",
    },
    {
      name: "Backspace takes a flag",
      note: "Hi 🇮🇳!",
      steps: [{ at: "🇮🇳|!" }, { press: "Backspace" }],
      saves: "Hi !",
    },
    {
      name: "the last character leaves an empty note to type in",
      note: "A",
      steps: [{ at: "A|" }, { press: "Backspace" }, { type: "New" }],
      saves: "New",
    },
    {
      name: "Backspace at the start joins two paragraphs",
      note: "One\n\nTwo",
      steps: [{ at: "|Two" }, { press: "Backspace" }],
      saves: "OneTwo",
      caret: "One|Two",
    },
    {
      name: "Delete at the end joins two paragraphs",
      note: "One\n\nTwo",
      steps: [{ at: "One|" }, { press: "Delete" }],
      saves: "OneTwo",
      caret: "One|Two",
    },
    {
      name: "a selection across blocks joins what is left",
      note: "One here\n\nMiddle\n\nTwo there",
      steps: [{ at: "One| here", to: "Two| there" }, { press: "Backspace" }],
      saves: "One there",
      caret: "One| there",
    },
    {
      name: "a selection made backwards",
      note: "One two three",
      steps: [{ at: "two| three", to: "One |two" }, { press: "Backspace" }],
      saves: "One  three",
    },
    {
      name: "everything, headings and lists included",
      note: "# Title\n\n- One\n- Two\n\n> Quote",
      steps: [
        { at: "|Title" },
        { press: "Mod+a Backspace" },
        { type: "Fresh" },
      ],
      saves: "Fresh",
    },
    {
      name: "Backspace after a divider removes it",
      note: "One\n\n---\n\nTwo",
      steps: [{ at: "|Two" }, { press: "Backspace" }],
      saves: "One\n\nTwo",
    },
    {
      name: "a word at a time",
      note: "One two three",
      steps: [{ at: "three|" }, { press: "Word+Backspace" }],
      saves: "One two ",
    },
  ]),
  list("formatting", [
    {
      name: "a link's address changes with a click on Apply",
      note: "See [the docs](https://a.example/old) now",
      steps: [
        { at: "See the |docs now", to: "See the docs| now" },
        { press: "Mod+k" },
        { click: ".editor-link input" },
        { press: "End Shift+Home" },
        { type: "https://a.example/new" },
        { click: ".editor-link button" },
      ],
      saves: "See [the docs](https://a.example/new) now",
    },
    {
      name: "bold on a selection and off again",
      note: "One two three",
      steps: [
        { at: "One |two", to: "two| three" },
        { press: "Mod+b Mod+i Mod+b" },
      ],
      saves: "One *two* three",
    },
    {
      name: "bold for what is typed next",
      note: "One",
      steps: [
        { at: "One|" },
        { type: " " },
        { press: "Mod+b" },
        { type: "two" },
        { press: "Mod+b" },
        { type: " three" },
      ],
      saves: "One **two** three",
    },
    {
      name: "across paragraphs",
      note: "One\n\nTwo",
      steps: [{ at: "O|ne", to: "Tw|o" }, { press: "Mod+b" }],
      saves: "O**ne**\n\n**Tw**o",
    },
    {
      name: "strikethrough by its key",
      note: "Gone",
      steps: [{ at: "|Gone", to: "Gone|" }, { press: "Mod+Shift+s" }],
      saves: "~~Gone~~",
    },
    {
      name: "typed as Markdown",
      note: "",
      steps: [{ at: "|" }, { type: "a **b** c *d* e ~~f~~ g `h` i" }],
      saves: "a **b** c *d* e ~~f~~ g `h` i",
    },
    {
      name: "typing at the end of bold text stays bold",
      note: "**Bold**",
      steps: [{ at: "Bold|" }, { type: "er" }],
      saves: "**Bolder**",
    },
    {
      name: "typing at the end of a link stays outside it",
      note: "[Teak](https://teakvault.com)",
      steps: [{ at: "Teak|" }, { type: " app" }],
      saves: "[Teak](https://teakvault.com) app",
    },
    {
      name: "nested marks open and close in order",
      note: "one two three",
      steps: [
        { at: "|one", to: "two| three" },
        { press: "Mod+b" },
        { at: "|two", to: "three|" },
        { press: "Mod+i" },
      ],
      saves: "**one *two*** *three*",
    },
    {
      name: "headings by their keys",
      note: "Title",
      steps: [{ at: "Ti|tle" }, { press: "Mod+Alt+2" }],
      saves: "## Title",
    },
  ]),
  list("starting a block", [
    ...(
      [
        ["# ", "# x"],
        ["### ", "### x"],
        ["- ", "- x"],
        ["* ", "- x"],
        ["1. ", "1. x"],
        ["3. ", "3. x"],
        ["> ", "> x"],
        ["[ ] ", "- [ ] x"],
        ["[x] ", "- [x] x"],
        ["``` ", "```\nx\n```"],
        ["```ts ", "```ts\nx\n```"],
      ] as const
    ).map(([typed, saves]) => ({
      name: `typing ${JSON.stringify(typed)}`,
      note: "",
      steps: [{ at: "|" }, { type: `${typed}x` }],
      saves,
    })),
    {
      name: "three dashes make a divider",
      note: "",
      steps: [{ at: "|" }, { type: "---After" }],
      saves: "---\n\nAfter",
    },
    {
      name: "``` and Enter make a code block",
      note: "",
      steps: [
        { at: "|" },
        { type: "```js" },
        { press: "Enter" },
        { type: "x" },
      ],
      saves: "```js\nx\n```",
    },
    {
      name: "undo gives back the characters typed",
      note: "",
      steps: [{ at: "|" }, { type: "# " }, { press: "Mod+z" }, { type: "x" }],
      saves: "\\# x",
    },
    {
      name: "Backspace gives them back too",
      note: "",
      steps: [
        { at: "|" },
        { type: "- " },
        { press: "Backspace" },
        { type: "x" },
      ],
      saves: "\\- x",
    },
    {
      name: "a dash inside a sentence stays one",
      note: "",
      steps: [{ at: "|" }, { type: "a - b" }],
      saves: "a - b",
    },
  ]),
  list("lists", [
    {
      name: "Enter adds an item, and on an empty one ends the list",
      note: "- One",
      steps: [
        { at: "One|" },
        { press: "Enter" },
        { type: "Two" },
        { press: "Enter Enter" },
        { type: "After" },
      ],
      saves: "- One\n- Two\n\nAfter",
    },
    {
      name: "Enter splits an item",
      note: "1. OneTwo",
      steps: [{ at: "One|Two" }, { press: "Enter" }],
      saves: "1. One\n2. Two",
      caret: "|Two",
    },
    {
      name: "Tab nests an item and Shift+Tab takes it out",
      note: "- One\n- Two\n- Three",
      steps: [
        { at: "Tw|o" },
        { press: "Tab" },
        { at: "Thr|ee" },
        { press: "Tab Tab Shift+Tab" },
      ],
      saves: "- One\n  - Two\n  - Three",
    },
    {
      name: "Shift+Tab takes the items below along",
      note: "- One\n  - Two\n  - Three",
      steps: [{ at: "Tw|o" }, { press: "Shift+Tab" }],
      saves: "- One\n- Two\n  - Three",
    },
    {
      name: "Shift+Tab on a top item ends the list there",
      note: "- One\n- Two\n- Three",
      steps: [{ at: "Tw|o" }, { press: "Shift+Tab" }],
      saves: "- One\n\nTwo\n\n- Three",
    },
    {
      name: "Enter on an empty nested item steps out one level",
      note: "- One\n  - Two",
      steps: [{ at: "Two|" }, { press: "Enter Enter" }, { type: "Three" }],
      saves: "- One\n  - Two\n- Three",
    },
    {
      name: "Backspace at the start of an item takes it out of the list",
      note: "- One\n- Two",
      steps: [{ at: "|Two" }, { press: "Backspace" }],
      saves: "- One\n\nTwo",
      caret: "|Two",
    },
    {
      name: "Backspace after a list joins its last item",
      note: "- One\n- Two\n\nAfter",
      steps: [{ at: "|After" }, { press: "Backspace" }],
      saves: "- One\n- TwoAfter",
      caret: "Two|After",
    },
    {
      name: "Delete at the end of an item joins the next",
      note: "- One\n- Two\n- Three",
      steps: [{ at: "One|" }, { press: "Delete" }],
      saves: "- OneTwo\n- Three",
    },
    {
      name: "a new number continues the list above it",
      note: "1. One",
      steps: [{ at: "One|" }, { press: "Enter Enter" }, { type: "2. Two" }],
      saves: "1. One\n2. Two",
    },
    {
      name: "deleting across items keeps the list",
      note: "- One\n- Two\n- Three",
      steps: [{ at: "On|e", to: "Thr|ee" }, { press: "Backspace" }],
      saves: "- Onee",
    },
    {
      name: "a list key turns lines into a list and back",
      note: "One\n\nTwo",
      steps: [{ at: "|One", to: "Two|" }, { press: "Mod+Shift+8" }],
      saves: "- One\n- Two",
    },
    {
      name: "a list turns into another kind",
      note: "- One\n- Two",
      steps: [{ at: "On|e" }, { press: "Mod+Shift+7" }],
      saves: "1. One\n2. Two",
    },
  ]),
  list("to-do items", [
    {
      name: "Enter adds an open item below a done one",
      note: "- [x] Done",
      steps: [{ at: "Done|" }, { press: "Enter" }, { type: "Next" }],
      saves: "- [x] Done\n- [ ] Next",
    },
    {
      name: "ticking one moves it below the open ones, and undo puts it back",
      note: "- [ ] Milk\n- [ ] Eggs\n- [ ] Tea",
      steps: [
        { click: "li:nth-child(1) input" },
        { press: "Mod+z Mod+Shift+z" },
      ],
      saves: "- [ ] Eggs\n- [ ] Tea\n- [x] Milk",
    },
    {
      name: "Tab nests one",
      note: "- [ ] Trip\n- [ ] Tickets",
      steps: [{ at: "Tick|ets" }, { press: "Tab" }],
      saves: "- [ ] Trip\n  - [ ] Tickets",
    },
    {
      name: "typing works after the caret slides on to the checkbox",
      note: "- [ ] One\n- [ ] Two",
      steps: [
        { at: "|Two" },
        { slideTo: "li:nth-child(2) label" },
        { type: "Zy" },
      ],
      caret: "Zy|Two",
      saves: "- [ ] One\n- [ ] ZyTwo",
    },
    {
      name: "typing works after the caret slides past the checkbox",
      note: "- [ ] One\n- [ ] Two",
      steps: [{ at: "|Two" }, { slideTo: "li:nth-child(2)" }, { type: "Zy" }],
      caret: "Zy|Two",
      saves: "- [ ] One\n- [ ] ZyTwo",
    },
    {
      name: "Backspace at the start makes it text",
      note: "- [ ] One\n- [ ] Two",
      steps: [{ at: "|Two" }, { press: "Backspace" }],
      saves: "- [ ] One\n\nTwo",
    },
  ]),
  list("quotes and code", [
    {
      name: "Enter on an empty line ends a quote",
      note: "> One",
      steps: [{ at: "One|" }, { press: "Enter Enter" }, { type: "After" }],
      saves: "> One\n\nAfter",
    },
    {
      name: "Backspace at the start takes a line out of a quote",
      note: "> One",
      steps: [{ at: "|One" }, { press: "Backspace" }],
      saves: "One",
    },
    {
      name: "Enter in code adds a line",
      note: "```js\na\n```",
      steps: [{ at: "a|" }, { press: "Enter" }, { type: "b" }],
      saves: "```js\na\nb\n```",
    },
    {
      name: "Enter three times leaves the code",
      note: "```js\na\n```",
      steps: [{ at: "a|" }, { press: "Enter Enter Enter" }, { type: "After" }],
      saves: "```js\na\n```\n\nAfter",
    },
    {
      name: "Markdown typed in code stays as typed",
      note: "",
      steps: [{ at: "|" }, { type: "``` **a** # - `" }],
      saves: "```\n**a** # - `\n```",
    },
    {
      name: "Backspace in empty code makes it text",
      note: "",
      steps: [
        { at: "|" },
        { type: "```js x" },
        { press: "Backspace Backspace" },
        { type: "x" },
      ],
      saves: "x",
    },
    {
      name: "the down arrow leaves code at the end of the note",
      note: "```js\na\n```",
      steps: [{ at: "a|" }, { press: "ArrowDown" }, { type: "After" }],
      saves: "```js\na\n```\n\nAfter",
    },
    {
      name: "a note Teak can't edit richly is edited as its text",
      note: "---\ntitle: A\n---\n\nBody",
      steps: [{ at: "Body|" }, { press: "Enter" }, { type: "**x**" }],
      saves: "---\ntitle: A\n---\n\nBody\n**x**",
    },
  ]),
  list("pasting", [
    {
      name: "Markdown becomes blocks",
      note: "",
      steps: [{ at: "|" }, { paste: "# Title\n\n- One\n- Two" }],
      saves: "# Title\n\n- One\n- Two",
    },
    {
      name: "a word goes into the line",
      note: "One three",
      steps: [{ at: "One |three" }, { paste: "**two** " }],
      saves: "One **two** three",
      caret: "One two |three",
    },
    {
      name: "two paragraphs into the middle of one",
      note: "StartEnd",
      steps: [{ at: "Start|End" }, { paste: "one\n\ntwo" }],
      saves: "Startone\n\ntwoEnd",
    },
    {
      name: "a link over selected text links it",
      note: "See Teak now",
      steps: [
        { at: "See |Teak", to: "Teak| now" },
        { paste: "https://teakvault.com" },
      ],
      saves: "See [Teak](https://teakvault.com) now",
    },
    {
      name: "a link ending in a backslash over selected text links it",
      note: "See Teak now",
      steps: [
        { at: "See |Teak", to: "Teak| now" },
        { paste: "https://teakvault.com/files\\" },
      ],
      saves: "See [Teak](<https://teakvault.com/files\\\\>) now",
    },
    {
      name: "HTML stays text",
      note: "",
      steps: [
        { at: "|" },
        {
          paste: '<img src="x" onerror="alert(1)">',
          html: '<img src="x" onerror="alert(1)">',
        },
      ],
      saves: '\\<img src="x" onerror="alert(1)">',
    },
    {
      name: "lines go into code as they are",
      note: "```\na\n```",
      steps: [{ at: "a|" }, { paste: "\n# b\n\n- c" }],
      saves: "```\na\n# b\n\n- c\n```",
    },
    {
      name: "cut and paste moves text",
      note: "One two",
      steps: [
        { at: "|One", to: "One| two" },
        { copyPaste: "cut", at: " two|" },
      ],
      saves: " twoOne",
    },
  ]),
  list("undo", [
    {
      name: "takes typing back and forth",
      note: "First\n\nSecond",
      steps: [
        { at: "Second|" },
        { type: " more" },
        { press: "Mod+z Mod+Shift+z Mod+z" },
        { type: "!" },
      ],
      saves: "First\n\nSecond!",
    },
    {
      name: "puts a deleted selection back, selected",
      note: "One two three",
      steps: [{ at: "One |two", to: "two| three" }, { press: "Delete Mod+z" }],
      saves: "One two three",
      caret: ["One |two three", "One two| three"],
    },
    {
      name: "keeps an edit made on another device",
      note: "First\n\nSecond",
      steps: [
        { at: "First|" },
        { type: " mine" },
        { sync: "First mine\n\nSecond theirs" },
        { press: "Mod+z" },
      ],
      saves: "First\n\nSecond theirs",
    },
  ]),
  list("tables", [
    {
      name: "typing in a cell",
      note: TABLE,
      steps: [{ at: "1|" }, { type: "0" }],
      saves: "| A   | B   |\n| --- | --- |\n| 10  | 2   |",
    },
    {
      name: "Tab goes to the next cell, and past the last adds a row",
      note: TABLE,
      steps: [
        { at: "1|" },
        { press: "Tab" },
        { type: "x" },
        { press: "Tab" },
        { type: "3" },
      ],
      saves: "| A   | B   |\n| --- | --- |\n| 1   | x   |\n| 3   |     |",
    },
    {
      name: "Enter goes down a row, and past the last adds one",
      note: TABLE,
      steps: [{ at: "A|" }, { press: "Enter Enter" }, { type: "3" }],
      saves: "| A   | B   |\n| --- | --- |\n| 1   | 2   |\n| 3   |     |",
    },
    {
      name: "a break typed in a cell stays one line",
      note: TABLE,
      steps: [{ at: "1|" }, { paste: "one\ntwo" }],
      saves: "| A        | B   |\n| -------- | --- |\n| 1one two | 2   |",
    },
    {
      name: "Backspace at the start of a cell stays in it",
      note: `Before\n\n${TABLE}`,
      steps: [{ at: "|A" }, { press: "Backspace" }, { type: "x" }],
      saves: `Before\n\n${TABLE.replace("A ", "xA")}`,
    },
    {
      name: "deleting across cells empties them",
      note: "| A   | B   |\n| --- | --- |\n| 1   | 2   |\n| 3   | 4   |",
      steps: [{ at: "|1", to: "2|" }, { press: "Backspace" }],
      saves: "| A   | B   |\n| --- | --- |\n|     |     |\n| 3   | 4   |",
    },
    {
      name: "Backspace right after one leaves it alone",
      note: `${TABLE}\n\nAfter`,
      steps: [{ at: "|After" }, { press: "Backspace" }, { type: "x" }],
      saves: `${TABLE}\n\nxAfter`,
    },
  ]),
  list("other languages", [
    {
      name: "Japanese into an empty note",
      note: "",
      steps: [
        { at: "|" },
        { compose: ["に", "にほ", "にほん", "日本"], final: "日本" },
        { type: " ok" },
      ],
      saves: "日本 ok",
    },
    {
      name: "Chinese in the middle of a line",
      note: "Hello world",
      steps: [
        { at: "Hello |world" },
        { compose: ["n", "ni", "ni h", "ni hao"], final: "你好" },
      ],
      saves: "Hello 你好world",
      caret: "Hello 你好|world",
    },
    {
      name: "Korean twice in a row",
      note: "",
      steps: [
        { at: "|" },
        { compose: ["ㅎ", "하", "한"], final: "한" },
        { compose: ["ㄱ", "그", "글"], final: "글" },
      ],
      saves: "한글",
    },
    {
      name: "in bold text",
      note: "**Bold**",
      steps: [{ at: "Bold|" }, { compose: ["に"], final: "二" }],
      saves: "**Bold二**",
    },
    {
      name: "in bold just turned on",
      note: "One",
      steps: [
        { at: "One|" },
        { press: "Mod+b" },
        { compose: ["に"], final: "二" },
        { type: "x" },
      ],
      saves: "One**二x**",
    },
    {
      name: "over a selection",
      note: "One two three",
      steps: [
        { at: "One |two", to: "two| three" },
        { compose: ["に"], final: "二" },
      ],
      saves: "One 二 three",
    },
    {
      name: "over a selection of two blocks",
      note: "One\n\nTwo",
      steps: [
        { at: "On|e", to: "Tw|o" },
        { compose: ["に"], final: "二" },
      ],
      saves: "On二o",
    },
    {
      name: "in a list item, then Enter",
      note: "- One",
      steps: [
        { at: "One|" },
        { press: "Enter" },
        { compose: ["に"], final: "二" },
        { press: "Enter" },
        { type: "x" },
      ],
      saves: "- One\n- 二\n- x",
    },
    {
      name: "given up, which changes nothing",
      note: "One",
      steps: [{ at: "One|" }, { compose: ["に"], final: "" }, { type: "!" }],
      saves: "One!",
    },
    {
      name: "undo takes the whole word",
      note: "One",
      steps: [
        { at: "One|" },
        { compose: ["に", "にほ"], final: "日本" },
        { press: "Mod+z" },
        { type: "!" },
      ],
      saves: "One!",
    },
  ]),
  list("phone keyboards", [
    {
      name: "a correction replaces the word",
      note: "",
      steps: [{ at: "|" }, { type: "I saw teh" }, { correct: ["teh", "the"] }],
      saves: "I saw the",
      caret: "I saw the|",
    },
    {
      name: "a correction keeps the word's formatting",
      note: "a **teh** b",
      steps: [{ at: "teh|" }, { correct: ["teh", "the"] }],
      saves: "a **the** b",
    },
    {
      name: "Return right after a word, sent as part of it, starts a line",
      note: "",
      steps: [
        { at: "|" },
        { compose: ["o", "on", "one"], final: "One\n" },
        { type: "Two" },
      ],
      saves: "One\n\nTwo",
      caret: "Two|",
    },
    {
      name: "Return right after a word in a to-do starts the next one",
      note: "- [ ] Buy",
      steps: [
        { at: "Buy|" },
        { type: " " },
        { compose: ["m", "milk"], final: "milk\n" },
        { type: "Eggs" },
      ],
      saves: "- [ ] Buy milk\n- [ ] Eggs",
    },
    {
      name: "a tap on an earlier word while another is underlined",
      note: "Warm today",
      steps: [
        { at: "today|" },
        { type: " " },
        { underline: "ok" },
        { at: "War|m today ok" },
        { type: "x" },
      ],
      saves: "Warxm today ok",
    },
    {
      name: "a tap on another line while a word is underlined",
      note: "World\n\nTwo",
      steps: [
        { at: "Two|" },
        { type: " " },
        { underline: "ok" },
        { at: "World|" },
        { rewrite: ["World", "Worlds"] },
      ],
      saves: "Worlds\n\nTwo ok",
      caret: "Worlds|",
    },
    {
      name: "Backspace inside a word takes one letter each time",
      note: "Hello brave world",
      steps: [{ at: "bra|ve" }, { deleteAnyway: 2 }],
      saves: "Hello bve world",
      caret: "Hello b|ve world",
    },
    {
      name: "Backspace takes a letter typed inside a word",
      note: "- [ ] Hello brave world",
      steps: [{ at: "bra|ve" }, { type: "zy" }, { deleteAnyway: 1 }],
      saves: "- [ ] Hello brazve world",
      caret: "Hello braz|ve world",
    },
  ]),
  list("card links", [
    {
      name: "typed with [[ and picked",
      note: "See",
      cardLinks: true,
      steps: [
        { at: "See|" },
        { type: " [[gard" },
        { click: '[role="option"]' },
        { type: "now" },
      ],
      saves: `See ${CARD} now`,
    },
    {
      name: "Backspace removes one whole",
      note: `See ${CARD} now`,
      cardLinks: true,
      steps: [{ at: "| now" }, { press: "Backspace" }],
      saves: "See  now",
    },
    {
      name: "typing around one that is the whole note",
      note: CARD,
      cardLinks: true,
      steps: [
        { at: "|Garden plan" },
        { press: "Mod+a ArrowLeft" },
        { type: "a " },
        { press: "Mod+a ArrowRight" },
        { type: " b" },
      ],
      saves: `a ${CARD} b`,
    },
  ]),
];
