# USING.md — contract for agents translating with this repo

You drive the translation. You call the subcommands, merge translations,
fix verification problems. You do NOT write or edit the output file.

## Hard rules

- **Never create or edit `translations.json` yourself.** Only
  `arbitrate submit` writes it (the CLI validates and merges). You only
  submit per-batch payloads (in tool mode, `arbitrate_submit` writes the
  payload file for you).
- **Never create or edit `*.bilingual.md` yourself.** Only `collect`
  writes the output file.
- **Doubao references are a hard prerequisite.** If the service is down,
  commands exit with an error. Do not fall back to translating alone —
  start the service (see below). If it still fails, report it honestly.
  Never invent references.
- **Every sentence must be finalized.** `arbitrate submit` and `collect`
  both reject the batch if one sentence is missing, merged, or added.

## Prerequisite: Doubao service

```bash
node /Users/jooooody/Projects/doubao_hook/start_doubao.sh          # Doubao with debug port
node /Users/jooooody/Projects/doubao_hook/lib/doubao_server.js     # listens on 127.0.0.1:8765
curl -s localhost:8765/health                                      # ok:true = ready
```

One Doubao call can take minutes; client timeout defaults to 10 minutes
(`DOUBAO_TIMEOUT_MS`). Calls are serial — do not try to parallelize them.

## Workflow (in order)

### 1. split — chunk + sentence split

```bash
npx tsx src/cli.ts split input.md
```

Stdout is a compact block summary (codes + sentence counts); add `--full`
to include the sentences themselves. State, article terms, and translations
live in `<article>.artifacts/` next to the input. Re-running `split` preserves
them. If the source hash changed, `split` exits 1 without modifying them.

### 2. terms — agree on keep-in-English words (fast, before doubao)

**This step has a hard STOP: you must wait for the user's reply before
going further.** It cannot be skipped or batched with later steps.

1. Read the source article and propose words/phrases that should stay
   in English (product names, agent jargon like `subagent`,
   `context window`, `skill`). Merge in any words already present in the
   global `terms.json` from earlier translations.
2. Post the proposed list to the user and **end your turn.** The user
   decides what goes in — this is a user decision, not yours.
3. Only after the user confirms: write the final article list to a temp
   file (JSON string array) and validate it. The check is strict: a
   proposed word that never appears in this article exits 2 with the
   `missing` list — remove those words and resubmit. Global `terms.json`
   words are exempt (they may be kept for future articles).
4. If the user says to skip terms — and only then — call `terms_set` with
   an empty list (that also opens the doubao/arbitrate gate) and say so
   in your final report.

```bash
npx tsx src/cli.ts terms input.md article-terms.json
```

- On success the CLI writes the confirmed article list to
  `<article>.artifacts/terms.json`; arbitration enforces the union of that list
  and the global `terms.json`. You never write either file.
- `terms.json` (global) is maintained across articles. Reuse it next
  time, and add new confirmed words to it — the list gets better with
  every translation. Only the user adds/removes entries; never invent
  terms the user has not confirmed.
- During arbitration, keep every listed word untranslated at each place
  it appears in that sentence.

### 3. doubao — fetch references (one command, resumable)

```bash
npx tsx src/cli.ts doubao input.md          # all translatable blocks, serial
npx tsx src/cli.ts doubao input.md 042 044  # subset, if you need one
```

### 4. arbitrate — the CLI drives, you translate one batch at a time

You never write or edit `translations.json`. The CLI owns that file;
you only submit payloads and it validates + merges. This is enforced by
exit codes, not by trust.

Loop until done:

```bash
npx tsx src/cli.ts arbitrate next input.md [--batch N]
```

- The CLI picks the batch (default 5 blocks, `--batch` capped at 10 —
  quality degrades past that). You do not choose blocks — ever.
  Translate only what's in `payload`.
- The payload carries `text`, `ack`, `termHits` — it does NOT inline the
  Doubao refs (they bloat stdout past pi's output guard). Print them with
  `arbitrate refs <input.md> <code...>` for the batch codes: one entry per
  sentence with the source text, the raw translation, and the explanation.
  (Reading `<article>.artifacts/state.json` directly by guessed offset is fragile —
  use this command.) Each entry gives the source text, then the
  explanation, then the raw translation — read in that order.
- For each sentence in the payload: compose the translation of `text`
  from the Doubao refs, echo `ack` unchanged, and keep every `termHits`
  word form untranslated in `text`. One sentence in, one sentence out —
  do not merge, split, or move content between ids.
- Submit exactly the batch you received, as
  `{"<code>": {"<sentenceId>": {"text": "…", "ack": "…"}}}`.
  **Tool mode (preferred): pass `inputMd` and this object as `payloadJson`
  to `arbitrate_submit`** — it writes the payload file itself, so you never
  need file-write access. Shell mode (alternative): write the payload to
  a file, then run:

```bash
npx tsx src/cli.ts arbitrate submit <input.md> <payload.json>
```

- Exit 0 = merged; the output's `next` field says what to run.
- Exit 2 = rejected with a per-sentence `problems` list; nothing is
  merged. Fix exactly those sentences and resubmit. To avoid resending
  the whole batch, resubmit **only the rejected sentences** with
  `--merge`:

```bash
npx tsx src/cli.ts arbitrate submit <input.md> <fixed.json> --merge
```

  With `--merge` the ids must be a subset of the batch; the CLI
  validates and merges only those sentences and keeps the rest of the
  block as already submitted.

How to use the two Doubao results — **composition, not invention**:

**Every content word in your final text must come from Doubao's two
outputs for that sentence: the raw translation (`translation`) and the
explanation (`explanation`). You are the matchmaker: you pick words
from this pool and assemble them. You never use a content word that
appears in neither. Pure grammatical particles (的 了 就 都 也 …) are
the one exception — use them freely to make the text flow.**
The CLI enforces this at `arbitrate submit`: exit 2 lists every
unsourced word, per sentence.

- **The pool is both refs.** A word anywhere in the translation or the
  explanation counts as sourced — including the explanation's own
  翻译/译文 section, its word notes, and its sense disambiguation ("X
  这里不是 A，而是 B"). You may take words from the explanation to
  replace words of the raw translation, and the other way round.
- **Read the explanation first — always.** Refs come as explanation, then
  raw translation. The explanation usually carries Doubao's own polished
  meaning-level translation (look for a "翻译" / "译文" section) plus the
  word senses that tell you which candidate fits the real meaning.
- **Prefer the explanation's meaning-level wording over the raw
  translation's literal words.** Doubao's raw translation is deliberately
  literal (e.g. `open-ended` → `开放式`, `write gates` → `写入闸门`); the
  explanation explains the meaning behind them (`不限终止条件`,
  `写入权限控制`) and usually renders the whole sentence more naturally.
  When both offer a candidate, the explanation's reading wins unless you
  have a concrete reason (terminology consistency, register mismatch) to
  keep the raw one.
- **Free assembly.** You choose the order, the sentence splits, and how
  the pieces join. What you may not do is introduce a content word that
  appears in neither ref (grammatical particles are exempt).
- **Connectives and notes follow the same rule.** You may add connective
  words between sentences and a short `（注：…）` inside a sentence —
  but only with words that appear in the refs, plus grammatical
  particles. If the pool has no suitable connective or note wording,
  add nothing.
- **Terms, source names, and grammatical particles are the only
  non-Doubao words.** Word forms the term rules force you to keep (the
  `termHits` list, plural and variant forms included) and English names
  that appear in the source sentence stay by rule; their source is the
  source text, not Doubao. Pure grammatical particles need no source.
  Content connectives (加上, 并且, 而且) and content words still must
  come from the refs.
- **Rejected for an unsourced word? Substitute from the pool first.**
  When `arbitrate submit` rejects a word, first look for a substitute in
  that sentence's refs — this fixes almost every rejection. Re-fetch
  (`doubao <code>`) only when the pool genuinely lacks a word the
  sentence needs or both candidates are wrong; a fresh fetch usually
  returns the same pool shape. Pure grammatical particles (的 了 就 都
  也 …) are exempt from the check, so use them freely to make the text
  flow. If a re-fetch still cannot give you what you need, report the
  sentence and its refs to the user honestly instead of filling the gap
  with your own words.
- **One sentence in, one sentence out.** Do not move content between
  sentences, do not merge or split ids. (The CLI enforces this: ids
  must match the split exactly.)

### 5. collect — assemble the bilingual file

```bash
npx tsx src/cli.ts collect input.md  # defaults to <article>.artifacts/translations.json
```

### 6. verify — completeness check

```bash
npx tsx src/cli.ts verify input.md
```

- Exit 2 = fix each reported problem, go back to step 4 (only the
  affected sentences), then collect + verify again.

## Debugging

- `chunk <input.md>`: chunk only, nothing saved — quick look at block
  structure.
- After an interrupt: just re-run the same step. Saved parts are reused.

---

# Translation standard

Your task: translate the sentences of an English tech blog into
simplified Chinese. Output JSON.

## Faithfulness (top priority)

- Keep all facts, numbers, versions, dates, percentages, code
  identifiers, opinions, logic, and argument structure from the source.
- Never drop or add content. Every input id must have an output.
- If the source has an obvious typo, you may fix it in the translation.

## Sentence rules

- Translate sentence by sentence, one output id per input id. Joined in
  id order, the translations must read as one fluent text.
- Inside a sentence you may split a long English sentence or reorder
  clauses; between sentences you may add connective words. Connective
  words must come from the Doubao refs of the sentence they follow
  (see step 4 — the pool rule applies to them too; pure grammatical
  particles like 和/与/就 are exempt).
- Do not move content from one sentence into another. Do not merge or
  split ids.
- Match register and tone: keep the original's casualness, emotional
  force, irony, and humor. Do not flatten them into neutral prose.

## Terms and names

- Use the accepted Chinese term for technical terms; if none exists,
  keep the English.
- Keep names of people, places, products, and companies in English.
- Never translate inline code, commands, file names, API names.

## Inline Markdown

- Keep markers: bold `**…**`, italic `*…*`, inline code `` `…` ``,
  footnotes `[^1]`.
- Links `[text](url)` never reach you as markdown: the URL is dropped at
  split time and the link text arrives as plain words inside the
  sentence. Translate it like any other text (terms and word-source
  rules apply). Never write `[text](url)` in a translation — the output
  has no link syntax anywhere.
- Keep URLs, inline code, and footnote anchors unchanged.
- Keep list markers `- ` and quote markers `> ` as they are.

## Placeholders

- `⟦0⟧`-style placeholders stand for masked inline code, URLs, images,
  or ordered-list numbers. Keep them at the matching spot in the
  translation.
- Do not translate, rewrite, add, or drop them. Do not invent new ones.

## Notes (use with restraint)

- If the Doubao explanation gives key background the reader needs
  (jargon, metaphor, cultural reference), you may add a short
  `（注：xxx）` inside that sentence's translation — written with words
  that appear in that sentence's Doubao refs, plus pure grammatical
  particles (see step 4).
- When not needed, add nothing. No stacked notes.

## Chinese typography

- Full-width punctuation: ，。：；？！. Ellipsis is ……; dash is ——.
- One space between Chinese and English words or numbers: 「使用 Node
  实现」「共 3 章」.
- Use curly quotes "" in Chinese text.
- One space between emphasis markers like `**加粗**` and Chinese text.
