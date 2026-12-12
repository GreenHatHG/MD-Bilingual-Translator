---
created_at: 2026-11-28
updated_at: 2026-12-12
topic: arbitrate-tool-design-review
status: pending
affected_modules: [src/cli.ts, src/arbitrate.ts, .pi/extensions/translate.ts, docs/USING.md, src/doubao.ts]
tags: [arbitrate, tool-design, review, doubao, token-cost, merge-mode, refs, offset-guessing]
---

# Arbitrate workflow tool-design review (2026-11-26 session) + fix plan

## 1. Context & Problem
A full translation session (67 blocks, 14 batches, ~130 sentences) ran
end-to-end and succeeded (67/67 merged, verify clean), but a review of its
transcript found tool-design and LLM-call-pattern issues that cost extra rounds
and tokens. This document lists every issue with its planned fix. Units A, B,
C, and D are implemented and verified; Units E and F are planned but NOT coded. See
`20261128-arbitrate-payload-contract.md` for the Unit A detail,
`20261128-arbitrate-refs-command.md` for the Unit B detail, and
`20261128-arbitrate-merge-mode.md` for the Unit D detail.

Note: the working tree also carries an untracked `terms.json` (26 terms from
the 2026-11-26 session). It breaks one `test/terms.test.ts` case until
removed or committed — see `20261124-untracked-terms-json-breaks-tests.md`.

## 2. Pitfalls & Failed Attempts (Gotchas - DO NOT REPEAT)
- **Attempt**: The model wrote the payload via a `write` tool because USING.md
  said "write a payload file".
  - **Failure Reason**: `Tool write not found`; one wasted round. Fixed by
    Unit A (doc contract) — see the payload-contract handover.
- **Attempt**: The model read Doubao refs from the 188 KB
  `artifacts/state.json` with guessed `offset`/`limit` values (161, 291, 371,
  541, 721, 921, 1141, 1371, 1601), because `arbitrate next` deliberately does
  not inline refs.
  - **Failure Reason**: Fragile and token-heavy. Reads cut blocks mid-JSON and
    forced backtracks; once it grepped with the regex `"code": "00[02468]"`.
    Offsets shift as state.json grows; a wrong-region read risks composing from
    the wrong block's refs.
- **Attempt**: The model relied on memory across turns ("已见过 040 全部与 042
  句 1") to skip refs reads.
  - **Failure Reason**: Breaks on context compaction or session resume — refs
    must come from a fresh tool call each batch, never from recollection.
- **Gotcha**: Word-provenance rejections were misleading. 3 of 14 batches were
  rejected for "words with no source" (各自, 加上, 这种/路径, 新的). The rejection
  text advises re-running `doubao <code>` for a fresh pool, but every actual fix
  was pool substitution (各自→独立, 加上→再加, 新的→新); re-fetching would not
  have helped. Content words (各自, 路径) are correct rejections per the
  composition rule — see `20261124-word-provenance-check.md`.
- **Gotcha (was; fixed by Unit D)**: A rejection forced a full-batch resend.
  `validateBlock` demanded ids match the batch exactly, so a one-word fix
  resent the entire batch JSON — double token cost on every retry.
  - **Gotcha (new, verified)**: `--merge` must come AFTER the payload path
    (`submit <file> --merge`); a leading flag is consumed as the file argument
    (CLI parses `argv[4]` positionally, exit 1 ENOENT). Pre-existing wart, not
    fixed. Detail in `20261128-arbitrate-merge-mode.md`.
- **Gotcha**: `terms_set` with `persist: []` left 17 confirmed article terms
  article-local only. Nothing reminds the user to persist new terms into the
  global `terms.json`, so they never carry to the next article.
- **Gotcha**: The `ack` echo is fragile. The model must reproduce an 8-char
  sha256 prefix byte-for-byte; any paraphrase fails submit (no failures in this
  session, but no guardrail either).
- **Gotcha**: Doubao is the dominant wall-clock cost: ~130 sentences ×
  (`/translate` + `/explain`) = ~260 serial LLM calls, minutes each. This is a
  deliberate decision (HACKING.md invariant 4, upstream risk control) — NOT a
  bug; do not parallelize or batch without an explicit user decision.

## 3. Decision & Verified Solution
- **Unit A (done)**: Doc contract alignment — tool mode (`payloadJson`) is the
  preferred path in USING.md step 4. See `20261128-arbitrate-payload-contract.md`.
- **Unit B (done, verified)**: Implemented as `arbitrate refs <input.md>
  <code...>` + the `arbitrate_refs` tool; replaces all offset-guessed
  state.json reads. Full detail: `20261128-arbitrate-refs-command.md`.
- **Unit C (done 2026-12-12, verified)**: `src/arbitrate.ts` `foreignWords`
  now exempts 30 pure grammatical particles through `FUNCTION_WORDS`; the
  rejection reason recommends pool substitution first and re-fetch only for a
  real pool gap. Content connectives (加上, 并且, 而且) and content words remain
  rejected. Three tests cover the exemption, continued content rejection, and
  message wording. Independent verification PASS: 18/18 arbitrate tests, clean
  build, mutation check, and behavior probes. Full detail and the documentation
  consistency pitfalls: `20261124-word-provenance-check.md`.
- **Unit D (done, verified)**: Merge mode for rejections. `exact: false` on
  `validateBlock` (validate only submitted ids, reject unknown ids, skip the
  full-set match); `--merge` on `arbitrate submit` in `src/cli.ts` (merge
  only the submitted ids into `translations[code]`); `merge?: boolean` on
  `arbitrate_submit`. On rejection the model resends only the fixed sentences.
  Full detail + verification: `20261128-arbitrate-merge-mode.md`.
- **Unit E (planned)**: In `terms_set`, after the confirm dialog, ask a second
  `ctx.ui.input` for terms to persist into the global `terms.json` (suggested
  list = confirmed terms not already in the global list).
- **Unit F (planned)**: Doc polish — `arbitrate_submit` description: "copy
  `ack` exactly from the payload, do not retype"; `translate-prompt.ts`:
  "always fetch refs for each batch via the refs tool; never rely on
  earlier-turn memory."
- **What worked (keep)**: exit-code error model with the fatal-error latch, the
  terms gate (doubao/arbitrate refuse until `terms_set` succeeds), batch size 5,
  streamed doubao progress, and composition-rule enforcement.

## 4. Hard Constraints for Future AI
- ALWAYS treat serial Doubao calls as a deliberate, user-owned decision —
  NEVER parallelize or batch them without explicit approval (upstream risk
  control).
- ALWAYS fetch Doubao refs per batch from a tool call — NEVER rely on the
  model's memory of earlier reads.
- NEVER weaken the composition rule for content words — exemptions stay limited
  to pure grammatical function words.
- NEVER let the agent write `translations.json` or `*.bilingual.md`;
  `arbitrate submit` and `collect` own those files.
- ALWAYS keep each fix unit as one minimal commit (≤10 files, ≤400 lines) and
  stop for user review between units.
