---
created_at: 2026-11-25
updated_at: 2026-11-25
topic: link-mask-plain-text-output
status: resolved
affected_modules: [src/sentence.ts, src/arbitrate.ts, src/cli.ts, test/sentence.test.ts, test/arbitrate.test.ts, docs/USING.md, docs/HACKING.md]
tags: [markdown-links, placeholder, mask-restore, hasLinkSyntax, sentence-split, re-split, doubao-refs, adversarial-verification]
---

# Links become plain text: mask `[text](url)` in split, ban link syntax in translations

## 1. Context & Problem
User rule: markdown links must not be translated, and the `.bilingual.md` output must contain NO `[text](url)` syntax — links restore to plain link text only (URL + brackets dropped). Old behavior: links reached the agent raw in sentence text, the agent translated link text and kept `[译文](url)` in the output. Required: code-level enforcement, not agent discipline. Applied to the in-flight article (67 blocks, 151 cached Doubao refs) with zero re-fetch.

## 2. Pitfalls & Failed Attempts (Gotchas - DO NOT REPEAT)
- **Attempt**: Restore links like other masked content (URL back into sentence text).
  - **Failure Reason**: Agent sees and translates the URL; output keeps markdown link format. Links must stay `⟦n⟧` in sentence text — the ONLY placeholder type not unmasked there (new `unmaskKeepLinks` vs `unmask`).
- **Attempt**: `hasLinkSyntax = /\[[^\]\n]*\]\([^)\n]*\)/` on the raw translation.
  - **Failure Reason**: False-flags images `![alt](url)` — Doubao refs themselves contain `![图N：…](url)`, so the sanctioned ref-faithful translation was rejected and the pipeline stalled at submit. Fix: strip images FIRST, then check for residual `](…)` pairs.
- **Attempt**: Same simple regex trusted to catch all links.
  - **Failure Reason**: Balanced-bracket links `[[]](url)` and `[a [b] c](url)` pass it, merge, and ship. Found only by an end-to-end adversarial probe. Fix: residual `](…)`-pair check catches them.
- **Attempt**: `takeLink` stashes link text raw: `m.slice(1, m.indexOf("]("))`.
  - **Failure Reason**: Nested masked content in link text (`` [`code`](url) ``, badge `[![alt](img)](url)`) stashes an inner `⟦n⟧` that never gets restored — dangling placeholder leaks into the output. Fix: expand inner placeholders before stashing.
- **Gotcha**: Sentence text arrives at the agent with placeholders ALREADY expanded (mask only protects ICU sentence splitting) — except now links. Docs previously said "output时已还原"; that claim was wrong once links changed.
- **Gotcha**: Wrong slot index in nested-link test: inner code takes `⟦0⟧`, the link takes `⟦1⟧` — stash order is global, not per-link.
- **Gotcha**: CJK pseudo-links `【文本】(url)` render literally in CommonMark — correctly NOT flagged. Full-width `[中文]（url）` also literal, not flagged.
- **Gotcha**: Re-split preserves refs: `recordSentences` replaces only `sentences`, leaves `refs` untouched; split clears `translations.json` + `artifacts/terms.json` but NOT refs. Ids were 0-change here because link URLs (masked) never influenced ICU boundaries — verified old-vs-new across all 67 chunks before re-splitting.

## 3. Decision & Verified Solution
- **Chosen Approach**: Links masked at split (`mask` order: inline code → image → link → bare URL → list number; link slot holds ONLY plain text, expanded for nesting); sentence text keeps link `⟦n⟧` (agent never sees URL); `restore()` unwraps all slots, links → plain text. Enforcement: `hasLinkSyntax()` (strip images, then reject residual `](…)` pairs) in BOTH `validateBlock` (submit, exit 2) and `verify` — defense-in-depth against hand-edited `translations.json`.
- **Key Changes**: `src/sentence.ts` (`takeLink`, `unmaskKeepLinks`), `src/arbitrate.ts` (`hasLinkSyntax` + validateBlock check), `src/cli.ts` (verify check), tests, `docs/USING.md` (Inline Markdown + Placeholders), `docs/HACKING.md` (mask order, module table).
- **Minimal Code / Command Reference**:
```ts
// src/arbitrate.ts — images legit, everything else with ](…) is a link
export function hasLinkSyntax(text: string): boolean {
  const noImages = text.replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, "");
  return /\]\([^)\n]*\)/.test(noImages);
}
// src/sentence.ts — link slot: only plain text, nesting expanded
const takeLink = (m: string) => {
  const inner = m.slice(1, m.indexOf("](")).replace(PLACEHOLDER, (_, i) => stash[Number(i)] ?? "");
  const i = stash.push(inner) - 1; linkSlots.add(i);
  return `⟦${i}⟧`;
};
```

## 4. Hard Constraints for Future AI
- NEVER write `[text](url)` in any translation — keep the `⟦n⟧`; restore emits plain link text.
- ALWAYS exempt `![alt](url)` from link checks — images are sanctioned content in refs and output.
- BEFORE re-splitting an in-flight article: diff old-vs-new sentence ids across all chunks first; if 0 diffs, cached Doubao refs survive (they do NOT survive `translations.json`/`artifacts/terms.json` deletion).
- ALWAYS run an end-to-end adversarial probe (submit → collect → verify with a hostile payload), not just unit tests — both real holes (image false positive, `[[]](url)` bypass) passed unit-level regex reasoning and only failed in the pipeline.
- Update `docs/USING.md` placeholder list in sync with `mask()` order — the agent reads only the doc.
