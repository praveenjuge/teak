# /// script
# requires-python = ">=3.10"
# dependencies = ["fonttools[woff]==4.61.1"]
# ///
"""Build the web app's and the extension's Allo files from the full fonts in
apps/docs/public/fonts.

Run from the repo root: `uv run apps/web/scripts/subset-allo.py`.

Every character the fonts draw stays (but the obliques' private-use
alternates, which text never reaches): each face is split in two by
`unicode-range`, so a page only downloads the second file when its text
needs a character from it.

- `*-latin.woff2`: ASCII, Latin-1, the combining accents, and the
  punctuation, arrows and keyboard symbols the app's own text uses.
- `*-ext.woff2`: everything else Allo draws (Latin Extended, Vietnamese,
  the other currency signs), with the combining accents again so accented
  text shapes in either file.

Allo has no Greek, Cyrillic, CJK, Arabic or Indic letters; text in those
scripts uses the system font, with or without this split.
The upright face is variable; it keeps its optical-size axis and its weight
axis from 400 to 700, the weights the app sets (100 to 900 before).
It writes the files and apps/web/src/styles/fonts.css (formatted with Biome),
and the same files and CSS to apps/extension/assets for the extension popup.
"""

import subprocess
from io import BytesIO
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / "apps/docs/public/fonts"
# (font folder, CSS file): the CSS sits beside the folder, so each loads
# its files from "./fonts/".
OUTPUTS = [
    (ROOT / "apps/web/src/styles/fonts", ROOT / "apps/web/src/styles/fonts.css"),
    (ROOT / "apps/extension/assets/fonts", ROOT / "apps/extension/assets/fonts.css"),
]

COMBINING = set(range(0x0300, 0x0370))
LATIN = (
    set(range(0x0000, 0x0100))
    | {0x0131, 0x0152, 0x0153, 0x02BB, 0x02BC, 0x02C6, 0x02DA, 0x02DC}
    | COMBINING
    # General punctuation, super/subscripts, letterlike forms, arrows, math,
    # keyboard keys (⌘ ⌥ ⇧ ⌫), shapes, check marks: all in the app's UI.
    | set(range(0x2000, 0x20A0))
    | {0x20AC}
    | set(range(0x2100, 0x2800))
    | {0xFEFF, 0xFFFD}
)

# (source file, output stem, weight, style)
FACES = [
    ("AlloVariableFriendly.woff2", "Allo", "400 700", "normal"),
    ("Allo-Oblique.woff2", "Allo-Oblique", "400", "italic"),
    ("Allo-MediumOblique.woff2", "Allo-MediumOblique", "500", "italic"),
    ("Allo-SemiBoldOblique.woff2", "Allo-SemiBoldOblique", "600", "italic"),
    ("Allo-BoldOblique.woff2", "Allo-BoldOblique", "700", "italic"),
]


# The `unicode-range` each file declares: whole blocks, which keeps the CSS
# short. A block may hold characters Allo lacks; those still fall back to the
# system font. Greek, Cyrillic and other scripts Allo doesn't draw stay out,
# so their text never downloads a file it can't use.
LATIN_RANGE = (
    "U+0000-00FF, U+0131, U+0152-0153, U+02BC, U+0300-036F, U+2000-209F, "
    "U+20AC, U+2100-27FF, U+FEFF, U+FFFD"
)
EXT_RANGE = (
    "U+0100-02FF, U+0300-036F, U+058F, U+060B, U+09F3, U+0E3F, U+17DB, "
    "U+1D00-1EFF, U+20A0-20C0"
)


def covered(unicode_range: str) -> set[int]:
    points: set[int] = set()
    for part in unicode_range.split(", "):
        first, _, last = part.removeprefix("U+").partition("-")
        points |= set(range(int(first, 16), int(last or first, 16) + 1))
    return points


def write_subset(font_bytes: bytes, codepoints: set[int], path: Path) -> None:
    font = TTFont(BytesIO(font_bytes))
    options = subset.Options()
    options.layout_features = ["*"]
    options.name_IDs = ["*"]
    options.name_languages = ["*"]
    options.notdef_outline = True
    options.flavor = "woff2"
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=codepoints)
    subsetter.subset(font)
    font.flavor = "woff2"
    font.save(path)


def main() -> None:
    for out, _ in OUTPUTS:
        for old in out.glob("*.woff2"):
            old.unlink()
    rules = []
    for source, stem, weight, style in FACES:
        font = TTFont(SOURCE / source)
        if "fvar" in font:
            font = instancer.instantiateVariableFont(font, {"wght": (400, 700)})
        buffer = BytesIO()
        font.flavor = None
        font.save(buffer)
        # The obliques also draw private-use code points (alternates only
        # Allo's own tools reach; the upright face has none): left out.
        cmap = {cp for cp in font.getBestCmap() if not 0xE000 <= cp <= 0xF8FF}
        # The -ext face comes first: where the two ranges overlap, the
        # browser tries the face declared last, the -latin one.
        parts = {
            "ext": ((cmap - LATIN) | (cmap & COMBINING), EXT_RANGE),
            "latin": (cmap & LATIN, LATIN_RANGE),
        }
        for part, (codepoints, unicode_range) in parts.items():
            missing = codepoints - covered(unicode_range)
            if missing:
                raise SystemExit(
                    f"{stem}-{part}: unicode-range misses "
                    + ", ".join(f"U+{cp:04X}" for cp in sorted(missing))
                )
            name = f"{stem}-{part}.woff2"
            for out, _ in OUTPUTS:
                write_subset(buffer.getvalue(), codepoints, out / name)
            rules.append(
                "@font-face {\n"
                '  font-family: "Allo";\n'
                f'  src: url("./fonts/{name}") format("woff2");\n'
                f"  font-weight: {weight};\n"
                f"  font-style: {style};\n"
                "  font-display: swap;\n"
                f"  unicode-range: {unicode_range};\n"
                "}\n"
            )
    header = (
        "/* Allo by Josh Puckett (SIL OFL 1.1, apps/docs/public/fonts/Allo-OFL.txt).\n"
        "   Generated by apps/web/scripts/subset-allo.py: edit that, not this.\n"
        "   Each face is split by unicode-range, so the -ext files load only\n"
        "   for text that needs them; no glyph is dropped. The upright face is\n"
        "   variable (400 to 700); Allo has no variable oblique, so italics use\n"
        "   its drawn obliques at the weights the app sets. */\n"
    )
    for _, css in OUTPUTS:
        css.write_text(header + "\n" + "\n".join(rules))
        # In the repo's own style, so the commit hook's check passes.
        subprocess.run(["bunx", "biome", "format", "--write", str(css)], check=True)


if __name__ == "__main__":
    main()
