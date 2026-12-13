---
created_at: 2026-12-12
updated_at: 2026-12-13
topic: collect-heading-inline-format
status: resolved
affected_modules: [src/cli.ts, test/collect-cli.test.ts, README.md]
tags: [collect, heading, bilingual-output, markdown, spacing, marker-echo]
---

# collect: heading translations join inline on one line

## 1. Context & Problem
The bilingual output rendered every translated heading as a separate
block below the English heading (`## Things Change` then blank line then
`## 世事会变`). The user wants headings (ATX `#` levels 1–6) on ONE line:
`## Things Change 世事会变`. Paragraphs, lists, and quotes keep the old
two-block form: source block, blank line, translation block.

Follow-up (2026-12-13): the first shipped version doubled the marker on
real output — `# Better Models: Worse Tools # 模型更优：工具更差`. All 7
headings in that article were wrong. See Section 2 and 3.

## 2. Pitfalls & Failed Attempts (Gotchas - DO NOT REPEAT)
- **Attempt**: push the joined line plus `"\n\n"` after it
  (`outParts.push(inline, "\n\n")`).
  - **Failure Reason**: double blank lines. The gap chunks (`011b`) already
    carry the line break + blank line after each block. The old code's
    inserted `"\n\n"` only separates source from its own translation block;
    an inline heading has no second block, so any inserted `"\n\n"` doubles
    the spacing.
- **Attempt**: inline-join every `kind === "heading"` block.
  - **Failure Reason**: setext headings (`Title` + a `=====` marker line)
    would join the translation onto the marker line and corrupt the heading.
    Setext raw spans two lines; the sentence split gives one sentence per
    line, so the translation block itself contains `\n`.
- **Attempt**: test regexes like `/^## Deep Dive 深度探究\n/` with
  `assert.match`.
  - **Failure Reason**: `^` anchors at string start only. Non-first lines
    never match. Use the `m` (multiline) flag on every line-anchored regex.
- **Attempt (shipped in 5e1730c)**: join `c.raw + " " + translation` as-is.
  Unit fixtures passed because their test translations were written WITHOUT
  the marker (`"000": { "1": "世事会变" }`).
  - **Failure Reason**: real translations echo the heading marker. `split`
    keeps `# Better Models: Worse Tools` intact in the sentence text, and the
    translation standard (USING.md "Keep list markers `- ` and quote markers
    `> `") makes agents keep line markers too. So every translation arrived
    as `# 模型更优：工具更差`, and the inline join printed two markers. Fixtures
    that mirror the code's happy path hide this — feed the messy real value.
  - **Detection gap**: `verify` cannot see a doubled marker. It only does
    substring checks (`output.includes(c.raw)`), and the doubled line still
    contains `# Better Models: Worse Tools` — it exits 0 on broken headings.
    Only eyeballing the rendered output finds that bug.
- **Attempt (shipped in d590b7f)**: skip the whole block when the stripped
  heading translation is empty — `else if (c.kind !== "heading" || zh !== "")`.
  - **Failure Reason**: it dropped the user's source heading from the output.
    With a marker-only translation (`"## \n ##"`) `collect` exited 0, the
    bilingual file lost `# Title` entirely, and `verify` then reported
    `Source block missing from output` — the same phantom-fix loop, now caused
    by the guard meant to prevent a cosmetic problem. It was reachable through
    the normal `arbitrate submit` flow too: `foreignWords()` skips
    punctuation-only strings, so nothing else rejected that value.
- **Attempt (shipped in 5e1730c, removed 2026-12-13)**: right-trim the
  source side of the inline join: `c.raw.replace(/[ \t]+$/, "")`.
  - **Failure Reason**: breaks the writer/verifier contract. `verify` asserts
    `output.includes(c.raw)` and `c.raw` still holds those spaces, so a source
    line `"## Trail   "` produced `"## Trail 尾随空格"` and `verify` exited 2
    with `Source block missing from output: 000` — the pipeline rejecting its
    own correct output. The agent then "fixes" a heading that is fine and may
    edit the source markdown to chase it. Invisible in editors, so only
    trailing-space headings in a source file trigger it. Paragraphs/lists/quotes
    never hit it: the block branch pushes `c.raw` untouched.

## 3. Decision & Verified Solution
- **Chosen Approach**: inline only when the heading is ATX, its translation
  is single-line and non-empty; everything else falls back to the block form.
  The inline path pushes the joined line with NO trailing newline — the gap
  chunk provides the break. On top of that, strip the heading marker from the
  translation side inside `collect`, for `kind === "heading"` only. Chose collect (not the
  prompt) because it is deterministic, needs no re-translation, and repairs
  existing `translations.json` files on the next run. The English/source side
  is NEVER modified — assembly must reproduce source bytes, and `verify`
  matches on `c.raw`.
- **Key Changes**: `src/cli.ts` (new module-level `stripHeadingMarkers()` +
  collect assembly loop), `README.md` (2-line format note),
  `test/collect-cli.test.ts` (CLI-level tests, +1 marker-echo regression test).
- **Minimal Code / Command Reference**:
  ```ts
  // src/cli.ts, module level
  function stripHeadingMarkers(text: string): string {
    return text
      .split("\n")
      .map((l) => l.replace(/^[ \t]*#{1,6}[ \t]+/, "").replace(/[ \t]+#{1,6}[ \t]*$/, "").trim())
      .join("\n")
      .trim();
  }

  // src/cli.ts, collect assembly loop
  const zh = c.kind === "heading" ? stripHeadingMarkers(translationBlock) : translationBlock;
  if (c.kind === "heading" && !zh.replace(/#/g, "").trim()) {
    die(`Block ${c.code}: the heading translation carries no text, only markers — re-arbitrate that sentence`);
  }
  const atxSingle = c.kind === "heading" && /^#{1,6} /.test(c.raw) && !zh.includes("\n");
  if (atxSingle) {
    outParts.push(`${c.raw} ${zh}`); // c.raw verbatim — verify needs output.includes(c.raw)
  } else {
    outParts.push(c.raw, "\n\n", zh);
  }
  ```
  The marker regexes require whitespace after the hashes, so a real `#hashtag`
  translation survives (e.g. `## Tag #hashtag 标签`). A translation that is
  nothing but markers (`"#"`, `"## \n ##"`) has no text left, so `collect` now
  refuses instead of emitting a Chinese-free heading.
- **Verified**: `npx tsx --test test/collect-cli.test.ts` → 6/6. Full suite
  64/65 (the 1 failure is the known `loadGlobal` one, see handover
  `20261124-untracked-terms-json-breaks-tests.md`). `collect` + `verify` on
  `pending-translation/better-models-worse-tools.md` → 7/7 headings clean,
  `verify` ok:true, output byte-identical to the pre-trim-removal run
  (28126 B / 542 lines), so normal sources are unaffected.
  Trailing-space fixture `"## Trail   "` now keeps its spaces and `verify`
  exits 0. Marker-only translations `"#"` and `"## \n ##"` exit 1 with a
  readable message, and `collect` writes no output file.
  Earlier checks still hold: levels 1–6 inline; closing hashes on the SOURCE
  (`## Title ##`) survive; `collect` is idempotent. Adjacent headings keep the
  source's own spacing: one blank line only if the source had one (the gap
  chunk is verbatim).

## 4. Hard Constraints for Future AI
- NEVER skip pushing `c.raw` for any chunk. A block must always reach the
  output; refuse the run instead (`die`) when its translation is unusable.
- NEVER "clean up" whitespace on `c.raw` in the collect assembly loop. The
  source side must reach the output byte-for-byte, or `verify` reports
  `Source block missing from output` on a block that is present.
- NEVER change the English/source side of an output line (`c.raw` must stay
  byte-for-byte, because `verify` checks `output.includes(c.raw)`). Sanitize
  the translation side only.
- ALWAYS strip heading markers from heading translations in `collect` — the
  translator will keep echoing them, and `verify` will not flag it.
- NEVER write collect test fixtures with clean marker-free translations only;
  include the echoed-marker form (`"# 译文"` and `"## 译文 #"`) since that is
  what real `translations.json` holds.
- NEVER insert `"\n\n"` after an inline heading — the gap chunk (`011b`)
  already supplies the line break and spacing.
- ALWAYS keep the setext/multi-line fallback; inlining a marker line
  corrupts the Markdown.
- ALWAYS run the CLI from a temp cwd when testing (see handover
  `20261212-cli-testing-clobbers-artifacts-state.md`); `split` with
  cwd = repo root destroys real `artifacts/state.json` and repo-root
  `translations.json`.
- ALWAYS run `verify` inside a collect test that changes assembly spacing, not
  only regex asserts on the output text: `verify` is the contract check, and a
  green regex can still ship a red gate.
- Known doc gap (open): `docs/USING.md` "Inline Markdown" lists `- ` and `> `
  as keep-as-is but never says what happens to `#`. It still reads fine (the
  strip is silent), so no change was made; update it only if the user asks.
