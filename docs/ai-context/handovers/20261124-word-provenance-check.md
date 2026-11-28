---
created_at: 2026-11-24
updated_at: 2026-11-28
topic: word-provenance-check
status: resolved
affected_modules: [src/arbitrate.ts, src/cli.ts, test/arbitrate.test.ts, docs/USING.md, docs/HACKING.md, README.md]
tags: [doubao, translate, provenance, Intl.Segmenter, substring-match, termHits, exit-2, adversarial-verification, function-words, rejection-feedback]
---

# Word Provenance Check: translations composed only from Doubao refs

## 1. Context & Problem
Translation quality kept degrading because the old rule ("copy-first, rewrite to fix named defects") let the agent mix its own vocabulary into the final text. User decision: the agent is a matchmaker — every word in the final translation must come from that sentence's Doubao refs (raw `translation` + `explanation`), free assembly allowed, zero invented words. The rule must be CLI-enforced at `arbitrate submit` (exit 2, per-sentence list of unsourced words), not left to agent discipline.

## 2. Pitfalls & Failed Attempts (Gotchas - DO NOT REPEAT)
- **Attempt**: Exempt terms by exact match against the raw terms list (`terms.some(t => t === word)`).
  - **Failure Reason**: Deadlock. `termHits` records the matched VARIANT form from the source (list entry `subagent` → hit form `subagents`), and the keep-check demands that exact form in the text. If the refs lack the English word, both checks reject every possible payload: keep `subagents` → provenance reject; write `subagent` → "term not kept" reject. Same for hyphenated (`orchestrator-subagent`) and apostrophe (`Conway’s law`) forms — `Intl.Segmenter` splits them into pieces the source word-boundary regex can't match.
  - **Fix**: Exempt the per-sentence `termHits` forms (segment their pieces with the same segmenter), NOT the raw list.
- **Attempt**: Case-sensitive pool check (`pool.includes(word)`).
  - **Failure Reason**: False reject — text `SUBAGENTS` vs pool `subagents`. Lowercase both sides (no-op for Chinese).
- **Attempt**: Exemption unit test whose pool contains the tested word as a substring (`subagent` ⊂ pool `subagents`).
  - **Failure Reason**: Circular — the test stayed green with the exemption code deleted, so it proved nothing and hid the variant deadlock. Mutation-test exemption logic: removing an exemption must flip the test red. Load-bearing case: a hyphenated termHit (`orchestrator-subagent`) whose pieces CANNOT be rescued by the source-name exemption.
- **Gotcha**: Substring matching (`pool.includes(word)`) false-ACCEPTS fragments (`con` ⊂ `context`, `译` ⊂ `翻译`). Accepted tradeoff: it is the literal implementation of "word must be findable in the refs", it absorbs segmentation mismatch (pool token `上下文窗口` vs text tokens `上下文`+`窗口`), and it only errs in the false-accept direction — it can never deadlock a sentence.
- **Gotcha**: Substring over the raw pool string (not segmented-set membership) is required. Set membership breaks when pool and text segment the same phrase differently.
- **Gotcha**: Old test fixtures (`ref = {translation: "译文甲"}`) are too small a pool for the new check — every arbitrate test needed enriched refs covering all submitted words.
- **Attempt (2026-11-26 fix, commit 6db85af)**: `strip()` removed `⟦n⟧` and markdown chars `[*_`\[\]()]` character-by-character.
  - **Failure Reason**: character-level stripping GLUES adjacent words. Real session case: translated image alt `![图 3：合并 subagents](https://assets…)` → removing `](` fuses `subagents` + `https` into the fake token `subagentshttps`, which matches neither pool nor source (the source carries the image masked). Result: 4 false rejections (blocks 048/072; 3 wasted retries on 072) and the agent warped the alt to `subagents 折叠机制` to appease the checker — the validator shaped the translation. Fix: strip the whole `](url)` tail FIRST (`/\]\([^)\n]*\)/g` → space), then strip markdown chars to spaces, then segment.
- **Attempt (2026-11-26 session review)**: The model's natural first draft used common function words and connectives the pool lacked (各自, 加上, 这种, 路径, 新的). 3 of 14 batches were rejected with "words with no source"; every actual fix was pool substitution, never re-fetch.
  - **Failure Reason**: The rejection message "re-run `doubao <code>` for a fresh pool" is misleading when the pool simply lacks the word the model chose — a fresh fetch returns the same pool shape. Content words (各自, 路径) are correct rejections per the composition rule; pure grammatical particles (的, 了, 和…) are over-strict.
  - **Fix (planned, Unit C, see `20261128-arbitrate-tool-design-review.md`)**: Narrow `FUNCTION_WORDS` exemption for pure grammatical particles in `foreignWords`, plus rejection wording "pick a substitute from this sentence's refs pool". NEVER exempt content connectives (加上, 并且) or content words.

## 3. Decision & Verified Solution
- **Chosen Approach**: `foreignWords(text, pool, source, keepForms)` — pure function in `src/arbitrate.ts`, wired into `validateBlock` (submit passes per-sentence `termHits`). Strip `⟦n⟧` + markdown markers, segment with `Intl.Segmenter("zh", {granularity:"word"})`, skip `\p{P}\p{S}` tokens, then require each word in: termHits-piece set ∪ lowercase pool ∪ source sentence (Latin/digit tokens, word-boundary regex — names/products kept per standard). No override flag: only legal escapes are re-running `doubao <code>` (fresh pool) or reporting to the user.
- **Key Changes**: `src/arbitrate.ts` (`foreignWords` + `BlockCheck` unchanged otherwise), `src/cli.ts` (instructions string), `test/arbitrate.test.ts` (mutation-hardened exemption test: subagents/Claude doubly-covered + orchestrator-subagent termHits-only), `docs/USING.md` (composition-not-invention section; copy-first ladder deleted; connectives/notes also pool-sourced), README/HACKING aligned. Commits: `3623ae2` (feat), then `162b420` (unrelated fix, kept separate per commit-size guard).
- **Minimal Code / Command Reference**:
  ```ts
  // src/arbitrate.ts — strip link tails whole, then markdown chars, before segmenting
  const strip = (s: string) =>
    s.replace(/\]\([^)\n]*\)/g, " ") // ](url) tail: strip whole, else words glue (subagentshttps)
     .replace(/⟦\d+⟧/g, "")
     .replace(/[*_`[\]()]/g, " ");
  // core loop (exemptions before pool check)
  if (exempt.has(lower)) continue;            // termHits form pieces
  if (lowerPool.includes(lower)) continue;     // Doubao translation + explanation
  if (/^[a-z0-9][a-z0-9'’.-]*$/i.test(word)
      && new RegExp(`(?<![\\w-])${esc(word)}(?![\\w-])`, "i").test(source)) continue;
  foreign.push(word);
  ```
- **Verification**: two adversarial sub-agent rounds (2026-11-24). Round 1 FAIL caught the terms-variant deadlock + circular test + case bug. Round 2 PASS end-to-end (CLI exit 0/2 probes, idempotent merge, no ack/ids/placeholder regressions). 2026-11-26: fake-token gluing bug found in a session review, fixed in commit 6db85af with a regression test mirroring the alt-text case; independent verification PASS.
- **Pending follow-up (2026-11-28, NOT yet implemented)**: Unit C — `FUNCTION_WORDS` exemption for pure grammatical particles (的 了 着 过 和 与 及 或 等 被 把 对 于 之 其 这 那 就 都 也 还 已 将 个 一 些 是 在 有 为) in `foreignWords`, and the rejection reason reworded to "pick a substitute from this sentence's refs pool (translation/explanation)". The feedback reword is the higher-value half: in the 2026-11-26 session all three unsourced-word rejections were fixed by pool substitution, not re-fetch. Full plan: `20261128-arbitrate-tool-design-review.md`.

## 4. Hard Constraints for Future AI
- NEVER exempt the raw terms list in provenance checks — exempt the per-sentence `termHits` forms (variant-safe).
- ALWAYS lowercase both pool and token before `includes` (English case changes are legal in composed text).
- ALWAYS mutation-test exemption branches: delete the exemption, the test must fail.
- NEVER add an override flag or fallback ladder for unsourced words — re-fetch `doubao <code>` or report; silent word invention is the bug this check exists to stop.
- ALWAYS treat a green exemption test as suspect: check whether it stays green with the exemption removed.
- ALWAYS strip structured syntax (links, images) as WHOLE units before character-level markdown stripping — never let deletion fuse neighboring words into fake tokens.
- ALWAYS add a regression test that mirrors the exact real-world failure shape (image alt ending in a Latin word followed by a URL), not a simplified version.
- NEVER whitelist content words or content connectives (加上, 并且, 而且, 各自, 路径) in `foreignWords` — exemptions stay limited to pure grammatical function words; content-word gaps are fixed by pool substitution, re-fetch, or user report.
- ALWAYS make rejection feedback actionable: point to pool substitution first; recommend re-fetch only when the pool genuinely lacks a needed word.
