# HACKING.md — contract for agents changing this codebase

Read `README.md` first for the what & why. This file covers the code.

## Architecture

Six CLI subcommands in `src/cli.ts`, one flow:

```
split → terms → (per batch) arbitrate next/submit → collect → verify
```

- `split` chunks the Markdown and splits sentences; both land in
  `artifacts/state.json`. A new run also clears last run's
  `translations.json` and `artifacts/terms.json` (stale state can never
  leak into a new article).
- `terms` validates the user-confirmed **article list** (strict: a word
  absent from the source → exit 2) and writes it to
  `artifacts/terms.json`. The **global list** `<cwd>/terms.json` is
  persistent across articles and exempt from the missing check.
- `doubao` fetches /translate + /explain per sentence, serial, saved to
  disk after every sentence (resume support).
- `arbitrate next` picks the next un-arbitrated batch (CLI-chosen, cap
  10) and prints source + ack fingerprints (refs stay in
  `artifacts/state.json`); `arbitrate refs <code...>` prints the stored
  Doubao refs for the given codes so the agent never reads state.json by
  guessed offset; `arbitrate submit` validates a payload (ids, ack, terms,
  placeholders, word provenance) and is the only writer of
  `translations.json` (`src/arbitrate.ts` holds the pure validation
  logic). By default the payload's ids must match the batch exactly;
  `--merge` accepts a subset (the rejected sentences to fix),
  validates and merges only those, and keeps the rest of the block. The
  `exact` flag on `validateBlock` switches between the two modes.
- `collect` takes the agent's translations JSON and assembles the
  bilingual file.
- `verify` checks the output for completeness.

## Module roles

| File | Role |
|---|---|
| `src/cli.ts` | Subcommand dispatch, argument parsing, all I/O. Each subcommand block ends with `process.exit`. |
| `src/arbitrate.ts` | `validateBlock`/`ackOf`/`blockDone`/`foreignWords`: pure per-batch arbitration checks (ids, ack, terms, placeholders, link-syntax ban, word provenance). No I/O. |
| `src/terms.ts` | `createTerms`: keep-in-English lists (global `<cwd>/terms.json` via `loadGlobal`, per-article list via `load`), word-shape matching (`variants`/`pattern`). |
| `src/markdown.ts` | `splitIntoChunks`: remark AST → ordered blocks. Only top-level nodes. |
| `src/sentence.ts` | `splitBlockIntoSentences`: per-line ICU split, mask/restore of ⟦n⟧ placeholders (link URLs are dropped at split; link text is visible, translatable text). |
| `src/doubao.ts` | `createDoubao`: serial HTTP client, retries with backoff, throws `DoubaoError` on final failure (no fallback). Also `health()`. |
| `src/state.ts` | `State`: `artifacts/state.json` read/write. Blocks stored as a code-sorted array (old Record format auto-migrates on load). Global JSON file, flushed on every record. |
| `src/env.ts` | `.env` parsing → `Config` (doubaoBaseUrl, doubaoRetries, doubaoTimeoutMs). |

Dependencies are only `remark-parse`, `remark-gfm`,
`remark-frontmatter`, `unified`. Runtime is Node 20+ (`Intl.Segmenter`,
`fetch`).

## Invariants — do not break these

1. **Byte-level reconstruction.** Join all chunk `raw` values in order →
   the normalized (CRLF→LF) source, byte-for-byte. Blank lines are
   separate `b` blocks for this reason. `test/markdown.test.ts` checks
   it; if your change breaks that test, the change is wrong.
2. **Code writes all files.** `collect` is the only writer of the
   bilingual output (tmp + `renameSync`, atomic). The agent must never
   need file-write access to the output.
3. **Doubao failure = loud failure.** `doubao.ts` throws
   `DoubaoError`; `cli.ts` dies with exit 1. No null-refs, no silent
   degradation, no `<!-- TODO -->` fallbacks. This was a deliberate
   product decision — do not re-add fallback ladders.
4. **Serial Doubao calls.** One sentence at a time, translate then
   explain. Do not parallelize (upstream risk-control reasons).
5. **Per-sentence persistence.** Every fetched reference is flushed to
   `state.json` immediately. An interrupted run must never re-fetch
   completed sentences.
6. **collect refuses partial input.** Missing or blank sentence → exit
   1, nothing written. The check runs before any write.

## Block model

- Translatable: `code` = `007` (no suffix), `kind` = para/heading/quote/list.
- Passthrough content: `code` = `010p` — copied to output unchanged.
- Blank gaps: `code` = `011b` — spacing between blocks.
- Codes are global, zero-padded, sequential. In `state.json` they are a
  `code` field on each block entry (array, sorted numerically), not
  object keys — `JSON.stringify` hoists integer-like keys (`"100"`
  before `"000"`), which scrambles the file order agents read.
- Sentence ids are per-block, start at 1, continuous across lines;
  `lineIds[i]` lists the ids on line i (empty array for blank lines).
  `collect` rebuilds the translation block line-by-line with it.

## Placeholder masking

`mask()` replaces, in order: inline code, images, links `[text](url)`,
bare URLs, leading ordered-list numbers → `⟦n⟧` (n = index into a stash
array). `restore()` puts the originals back. Links are special: only the
URL is masked away — the stash slot holds just the plain link text, and
`unmask` already expands it into sentence text, so the agent sees and
translates the link text like any other words; the URL never enters the
stash and never appears in the output. The stash lives inside one
`splitBlockIntoSentences` call, so a block's translations must go through
the same call's `restore` (collect re-splits to get it).

## Tests

```bash
npm test        # node:test, markdown + sentence + state + terms suites (37 cases)
npm run build   # tsc --noEmit
```

Tests are behavior-only: input → output of `splitIntoChunks` and
`splitBlockIntoSentences`. If you add a module with real logic, give it
a `test/<name>.test.ts` in the same style.

## Known sharp edges

- `verify` checks `output.includes(raw)` for passthrough blocks —
  substring, not uniqueness. Fine for tampering detection; don't reuse
  it as an ordering check.
- The placeholder check in `verify` compares sorted placeholder lists of
  source vs translation. A translation that writes out the masked
  content literally (instead of keeping ⟦n⟧) fails — this is intended
  (the standard mandates keeping them).
- `collect` with a nonexistent translations path throws a raw ENOENT
  stack (exit 1, nothing written). Polish opportunity, not a bug.
- Doubao upstream latency: minutes for long text. Timeouts live in
  `env.ts` (`DOUBAO_TIMEOUT_MS`, default 10 min). Do not lower it.
