---
created_at: 2026-11-25
updated_at: 2026-11-26
topic: link-mask-plain-text-output
status: resolved
affected_modules: [src/sentence.ts, src/arbitrate.ts, src/cli.ts, test/sentence.test.ts, test/arbitrate.test.ts, docs/USING.md, docs/HACKING.md]
tags: [markdown-links, mask-restore, hasLinkSyntax, sentence-split, badge-link, adversarial-verification, design-reversal]
---

# Links: text visible & translatable, URL dropped at split, no link syntax in output

## 1. Context & Problem
Final user rule (2026-11-26, reverses the 2026-11-25 design): the agent MUST see and translate link text. Output keeps zero link format — no `[text](url)`, no brackets, no URL on the Chinese side. The earlier rule (links restore to plain UNtranslated English text) shipped real defects: Chinese sentences carried raw English fragments (`我们近期 released 了一套`, `在 our comparisons across several enterprise deployments 中`) that no validator could flag, because `foreignWords` exempts source-English words.

## 2. Pitfalls & Failed Attempts (Gotchas - DO NOT REPEAT)
- **Attempt (REVERSED DESIGN, commit ea298eb)**: hide the whole link behind `⟦n⟧` (`unmaskKeepLinks` + `linkSlots`); agent never sees link text; `restore()` unwraps to plain English text.
  - **Failure Reason**: the agent cannot integrate text it never saw. Bilingual output got permanent untranslated English inside Chinese sentences, and verify stayed green because source-English words are exempt. User reversed the decision; this approach is dead.
- **Attempt (commit 2ffdf04, first cut of the new design)**: `takeLink` expands the stashed link text into the sentence and backfills inner placeholders — including IMAGE placeholders.
  - **Failure Reason**: badge link `[![alt](img)](url)`: the image was already masked to `⟦0⟧`; expanding it re-injected raw `![alt](img)` markdown AFTER the image-masking pass. The bare-URL pass then re-masked the inner URL, yielding `![alt text](⟦1⟧)`; ICU split mid-syntax (`"Look !["` + `"alt text](⟦1⟧) here."`). The second sentence was unsatisfiable: placeholder reconciliation demands `⟦1⟧`, but restore emits `](…)` which `hasLinkSyntax` rejects. No valid translation exists. Caught by adversarial verification round 1; fixed in 7f07eff by re-masking images/URLs inside the expanded text.
- **Attempt**: `hasLinkSyntax = /\[[^\]\n]*\]\([^)\n]*\)/` on the raw translation.
  - **Failure Reason**: false-flags images `![alt](url)` — Doubao refs themselves contain `![图N：…](url)`, so sanctioned translations were rejected. Fix (still current): strip images FIRST, then reject residual `](…)` pairs.
- **Attempt**: simple link regex trusted to catch all links.
  - **Failure Reason**: balanced-bracket links `[[]](url)` and `[a [b] c](url)` pass it. Keep the residual `](…)`-pair check.
- **Gotcha**: mask order matters: inline code → image → link → bare URL → list number. Any content expanded inside link text must be re-masked by the passes that already ran.
- **Gotcha**: CJK pseudo-links `【文本】(url)` and full-width `[中文]（url）` render literally in CommonMark — correctly NOT flagged.
- **Gotcha**: the new split changes sentence text shape for link sentences, so cached translations from old-format articles are invalid (placeholder reconciliation fails). Existing finished articles keep their old output; the next `split` resets state. Refs survive re-split only if sentence ids are unchanged — verify old-vs-new ids first.

## 3. Decision & Verified Solution
- **Chosen Approach**: at split, drop the URL and expand the link text into the sentence as plain words. The agent translates it under normal terms/word-source rules; the translation is plain text. `restore()` = plain `unmask` (links take no slot). `hasLinkSyntax()` stays in BOTH `validateBlock` (submit, exit 2) and `verify` as backstop — no `[text](url)` can ever reach the output.
- **Key Changes**: `src/sentence.ts` (`takeLink` rewrite, `unmaskKeepLinks`/`linkSlots` deleted), `src/arbitrate.ts` (rejection message wording), `test/sentence.test.ts` (plain/nested/badge cases), `test/arbitrate.test.ts` (fixture update), `docs/USING.md` (Inline Markdown + Placeholders), `docs/HACKING.md` (mask order, module table). Commits: `2ffdf04` (feat), `7f07eff` (badge fix). Verification: 2 adversarial sub-agent rounds — round 1 FAIL caught the badge regression, round 2 PASS end-to-end; `npm test` 45 pass / 1 pre-existing environmental fail.
- **Minimal Code / Command Reference**:
```ts
// src/sentence.ts — link text visible & translatable, URL gone;
// re-mask what earlier passes already ran (badge images, bare URLs in text)
const takeLink = (m: string) =>
  m.slice(1, m.indexOf("]("))
   .replace(PLACEHOLDER, (_, i) => stash[Number(i)] ?? "")
   .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, take)
   .replace(/https?:\/\/[^\s)\]<>""]*[^\s)\]<>".,;:!?)\]]/g, take);
```

## 4. Hard Constraints for Future AI
- NEVER hide link text from the agent behind a placeholder — that design shipped broken output and was reversed.
- ALWAYS drop the link URL at split time; NEVER stash or restore it.
- ALWAYS re-mask images and bare URLs inside expanded link text — earlier mask passes already ran and will not protect them again.
- ALWAYS keep `hasLinkSyntax` in both `validateBlock` and `verify` — backstop against hand-edited `translations.json`.
- ALWAYS run an end-to-end adversarial probe (split → submit → collect → verify with hostile payloads), not just unit tests — the badge hole passed unit-level regex reasoning and only failed in the pipeline.
- Update `docs/USING.md` (Inline Markdown + Placeholders) in sync with `mask()` — the agent reads only the doc.
