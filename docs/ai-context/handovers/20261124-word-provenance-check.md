---
created_at: 2026-11-24
updated_at: 2026-11-24
topic: word-provenance-check
status: resolved
affected_modules: [src/arbitrate.ts, src/cli.ts, test/arbitrate.test.ts, docs/USING.md, docs/HACKING.md, README.md]
tags: [doubao, translate, provenance, Intl.Segmenter, substring-match, termHits, exit-2, adversarial-verification]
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

## 3. Decision & Verified Solution
- **Chosen Approach**: `foreignWords(text, pool, source, keepForms)` — pure function in `src/arbitrate.ts`, wired into `validateBlock` (submit passes per-sentence `termHits`). Strip `⟦n⟧` + markdown markers, segment with `Intl.Segmenter("zh", {granularity:"word"})`, skip `\p{P}\p{S}` tokens, then require each word in: termHits-piece set ∪ lowercase pool ∪ source sentence (Latin/digit tokens, word-boundary regex — names/products kept per standard). No override flag: only legal escapes are re-running `doubao <code>` (fresh pool) or reporting to the user.
- **Key Changes**: `src/arbitrate.ts` (`foreignWords` + `BlockCheck` unchanged otherwise), `src/cli.ts` (instructions string), `test/arbitrate.test.ts` (mutation-hardened exemption test: subagents/Claude doubly-covered + orchestrator-subagent termHits-only), `docs/USING.md` (composition-not-invention section; copy-first ladder deleted; connectives/notes also pool-sourced), README/HACKING aligned. Commits: `3623ae2` (feat), then `162b420` (unrelated fix, kept separate per commit-size guard).
- **Minimal Code / Command Reference**:
  ```ts
  // src/arbitrate.ts — core loop (exemptions before pool check)
  if (exempt.has(lower)) continue;            // termHits form pieces
  if (lowerPool.includes(lower)) continue;     // Doubao translation + explanation
  if (/^[a-z0-9][a-z0-9'’.-]*$/i.test(word)
      && new RegExp(`(?<![\\w-])${esc(word)}(?![\\w-])`, "i").test(source)) continue;
  foreign.push(word);
  ```
- **Verification**: two adversarial sub-agent rounds. Round 1 FAIL caught the terms-variant deadlock + circular test + case bug. Round 2 PASS end-to-end (CLI exit 0/2 probes, idempotent merge, no ack/ids/placeholder regressions).

## 4. Hard Constraints for Future AI
- NEVER exempt the raw terms list in provenance checks — exempt the per-sentence `termHits` forms (variant-safe).
- ALWAYS lowercase both pool and token before `includes` (English case changes are legal in composed text).
- ALWAYS mutation-test exemption branches: delete the exemption, the test must fail.
- NEVER add an override flag or fallback ladder for unsourced words — re-fetch `doubao <code>` or report; silent word invention is the bug this check exists to stop.
- ALWAYS treat a green exemption test as suspect: check whether it stays green with the exemption removed.
