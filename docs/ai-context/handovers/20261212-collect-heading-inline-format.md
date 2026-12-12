---
created_at: 2026-12-12
updated_at: 2026-12-12
topic: collect-heading-inline-format
status: resolved
affected_modules: [src/cli.ts, test/collect-cli.test.ts, README.md]
tags: [collect, heading, bilingual-output, markdown, spacing]
---

# collect: heading translations join inline on one line

## 1. Context & Problem
The bilingual output rendered every translated heading as a separate
block below the English heading (`## Things Change` then blank line then
`## 世事会变`). The user wants headings (ATX `#` levels 1–6) on ONE line:
`## Things Change 世事会变`. Paragraphs, lists, and quotes keep the old
two-block form: source block, blank line, translation block.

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

## 3. Decision & Verified Solution
- **Chosen Approach**: inline only when the heading is ATX, single-line, and
  the translation is single-line. Everything else falls back to the old
  block form. The inline path pushes the joined line with NO trailing
  newline; the gap chunk provides the break.
- **Key Changes**: `src/cli.ts` (collect assembly loop), `README.md` (2-line
  format note), `test/collect-cli.test.ts` (new: 3 CLI-level tests).
- **Minimal Code / Command Reference**:
  ```ts
  // src/cli.ts, collect assembly loop
  const atxSingle =
    c.kind === "heading" && /^#{1,6} /.test(c.raw) && !translationBlock.includes("\n");
  if (atxSingle) {
    outParts.push(`${c.raw.replace(/[ \t]+$/, "")} ${translationBlock.trim()}`);
  } else {
    outParts.push(c.raw, "\n\n", translationBlock);
  }
  ```
  Verified: levels 1–6 inline; spacing stays exactly one blank line
  (adjacent-heading fixtures too); closing hashes (`## Title ##`) survive;
  `collect` is idempotent; `verify` exits 0. Note: `verify` uses substring
  matching (`output.includes(c.raw)`), so it cannot detect a dropped inline
  translation on a heading — pre-existing, same as the old format.

## 4. Hard Constraints for Future AI
- NEVER insert `"\n\n"` after an inline heading — the gap chunk (`011b`)
  already supplies the line break and spacing.
- ALWAYS keep the setext/multi-line fallback; inlining a marker line
  corrupts the Markdown.
- ALWAYS run the CLI from a temp cwd when testing (see handover
  `20261212-cli-testing-clobbers-artifacts-state.md`); `split` with
  cwd = repo root destroys real `artifacts/state.json` and repo-root
  `translations.json`.
