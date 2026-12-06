# Clef eval

Measures the Clef decisions (link category, card type, visual styles and Best
match) on the hand-labelled fixtures in `fixtures/`, using the Core Worker's
own prompts from `apps/core-worker/src/ai/decisions.ts`. Use it before changing a
prompt or a threshold in `DECISION_THRESHOLDS`
(`packages/files-protocol/src/decisions.ts`), and bump that decision's
`DECISION_VERSIONS` entry when you do.

```bash
export CLOUDFLARE_API_TOKEN=…   # Workers AI Read on the Teak account
bun --no-env-file run scripts/clef-eval/run.ts --feature link-category
bun --no-env-file run scripts/clef-eval/run.ts --feature link-category --model clef-flash
bun --no-env-file run scripts/clef-eval/run.ts --feature card-type
bun --no-env-file run scripts/clef-eval/run.ts --feature visual-styles
bun --no-env-file run scripts/clef-eval/run.ts --feature relevance
```

It calls a paid model (a few cents for every fixture) and is not part of
`bun run test`. `metrics.test.ts` covers the scoring it prints.

## Reading the tables

- **precision**: of the answers Clef changed, how many were right.
- **coverage**: of the rules' mistakes, how many Clef fixed.
- **accuracy**: the answers people would see, Clef's or the rules'.

Pick the lowest threshold that keeps precision at 95% or more for link
category and card type, with coverage of at least 30% (link category) or 50%
(card type). For styles, pick the best F1 with precision at 85% and recall at
50% or more. A decision that can't meet both bars stays off: set its threshold
to 1. The per-style table shows any single style below the bar.

## Fixtures

- `link-categories.json`: links on made-up sites; ones a domain or path rule
  decides are skipped, as in production.
- `card-types.json`: notes, quotations, palettes and look-alikes. A quoted
  note saved with no type never reaches Clef and is skipped;
  `"savedAs": "text"` marks one Clef reviews.
- `search.json`: a small library and searches graded 0–3; `fused` is the
  order before Best match.
- `visual-styles/`: your own or CC0 images, labelled in `labels.json`, not
  committed.

Every fixture is made up. Never add anything from a real account.
