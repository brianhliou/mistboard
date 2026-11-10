# Local puzzle board review

Build a review from an existing, read-only corpus audit:

```sh
node_modules/.bin/tsx scripts/build-puzzle-board-review.ts \
  --report tmp/puzzle-corpus-cc0-1110/full/report.json \
  --pilot tmp/puzzle-cc0-validation-1109/analysis-all.json \
  --out tmp/puzzle-corpus-cc0-1110/board-review
node scripts/serve-puzzle-board-review.mjs \
  --dir tmp/puzzle-corpus-cc0-1110/board-review --port 8937
```

Open http://127.0.0.1:8937/ in a browser. The optional pilot supplies missing
later positions only when engine, network, patch, executable, board and rule
identities match. The audit's original evidence is preserved.

The landing page summarizes the decision, recurring findings and next steps.
A hash-bound optional `summary` in `assistant-reviews.json` supplies the written
synthesis; counts come from matching reviewed sample records. Use Browse evidence
for the individual cases, or link directly with `#PUZZLE_CODE`.

Use the position selector and choice cards to compare continuations, then step
or play the board. Search budgets and single-move searches are labeled
separately. Search output is evidence, not an exhaustive proof of long mates.
Optional `searchLabels` and `preferredBudgetIndex` in the generated data support
additional recorded node-budget experiments. Missing searches are disabled for
the selected turn; each experiment shows its cap, elapsed time and stop reason.
Historical automatic dispositions remain distinct from the new search evidence.

The diagnostic sample is deliberately stratified; it cannot estimate the
corpus-wide error rate.

Assistant assessments live in `assistant-reviews.json`, keyed by puzzle id with
its exact `puzzleHash`, a `verdict` (`keep`, `retire`, `shorten`, `deepen`, or
`curate`), `confidence`, `reason`, `observations`, and optional `preferredPly`.
Optional user notes are stored separately in `user-reviews.json` and can be
exported from the page. Rebuilding preserves both files. Neither represents
permission to change serving data. The server binds only to 127.0.0.1 and has
no production connection or corpus mutation endpoint.
