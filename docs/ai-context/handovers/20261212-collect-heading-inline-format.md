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
  - **Detection gap**: `verify` cannot catch it. It only does substring
    checks (`output.includes(c.raw)`), and the doubled line still contains
    `# Better Models: Worse Tools`. `verify` exits 0 on broken heading lines.
    Only eyeballing the rendered output finds it.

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
  const atxSingle =
    c.kind === "heading" && /^#{1,6} /.test(c.raw) && !zh.includes("\n") && zh !== "";
  if (atxSingle) {
    outParts.push(`${c.raw.replace(/[ \t]+$/, "")} ${zh}`);
  } else if (c.kind !== "heading" || zh !== "") {
    outParts.push(c.raw, "\n\n", zh);
  }
  ```
  The regex needs whitespace (or line end) after the hashes, so a real
  `#hashtag` translation survives. The `zh !== ""` guards cover a translation
  that is nothing but a marker: no trailing space, no empty block.
- **Verified**: `npx tsx --test test/collect-cli.test.ts` → 4/4. Full suite
  62/63 (the 1 failure is the known `loadGlobal` one, see handover
  `20261124-untracked-terms-json-breaks-tests.md`). `collect` + `verify` on
  `pending-translation/better-models-worse-tools.md` → 7/7 headings clean,
  `verify` ok:true, one blank line kept after each heading.
  Earlier checks still hold: levels 1–6 inline; adjacent-heading fixtures
  keep one blank line; closing hashes on the SOURCE (`## Title ##`) survive;
  `collect` is idempotent.

## 4. Hard Constraints for Future AI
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
- Known doc gap (open): `docs/USING.md` "Inline Markdown" lists `- ` and `> `
  as keep-as-is but never says what happens to `#`. It still reads fine (the
  strip is silent), so no change was made; update it only if the user asks.
