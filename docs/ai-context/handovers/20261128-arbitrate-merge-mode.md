---
created_at: 2026-11-28
updated_at: 2026-11-28
topic: arbitrate-merge-mode
status: resolved
affected_modules: [src/arbitrate.ts, src/cli.ts, .pi/extensions/translate.ts, test/arbitrate.test.ts, docs/USING.md, docs/HACKING.md]
tags: [arbitrate, merge-mode, validateBlock, exact-flag, rejection-retry, token-cost]
---

# Arbitrate merge mode — resubmit only rejected sentences after a rejection

## 1. Context & Problem
Before this change, `arbitrate submit` rejected any payload whose sentence
ids did not match the block exactly (`Sentence ids mismatch`). So one wrong
word in one sentence forced the model to resend the WHOLE batch JSON (all
blocks, all sentences) — double token cost on every retry. Fix: add a
`--merge` mode that accepts a subset (only the rejected sentences), validates
and merges just those, and keeps the rest of the block as already submitted.

## 2. Pitfalls & Failed Attempts (Gotchas - DO NOT REPEAT)
- **Attempt**: Relaxing the id check by simply skipping validation for
  non-submitted ids.
  - **Failure Reason**: Not enough — merge mode must still reject ids that do
    not belong to the block, else a typo'd id silently creates a junk entry in
    `translations.json` (the file only `arbitrate submit` may write).
- **Gotcha**: Sentence ids are compared as canonical `String(s.id)` keys. A
  zero-padded id like `"01"` (instead of `"1"`) is rejected as `Unknown
  sentence id`. Payload keys must come verbatim from `arbitrate next`.
- **Gotcha (verified, pre-existing)**: `--merge` placed BEFORE the payload
  path (`submit --merge <file>`) fails: the CLI reads the payload path from
  `process.argv[4]` unconditionally, so it tries to open a file named
  `--merge` (exit 1, ENOENT). Only the documented order
  `submit <payload.json> --merge` works. Not fixed — positional-arg pattern.
- **Gotcha**: Merge mode keeps ALL per-sentence validations (ack fingerprint,
  term-hit retention, ⟦n⟧ placeholder accounting, link-syntax ban, word
  provenance). It only relaxes the id-SET check. Do not confuse the two.
- **Gotcha**: Rejection stays atomic in merge mode too — one bad code in a
  multi-code payload writes nothing (validation of all codes runs before the
  write loop).

## 3. Decision & Verified Solution
- **Chosen Approach**: Add an `exact` flag to `validateBlock` in
  `src/arbitrate.ts` (pure validation, no I/O). `exact: true` (default) =
  old full-set behavior. `exact: false` = merge mode: reject unknown ids,
  validate only the submitted subset. `src/cli.ts` parses `--merge` and
  passes `exact: !merge`; the existing merge loop already overwrites only
  submitted ids, so no writer logic changed.
- **Key Changes**:
  - `src/arbitrate.ts`: `BlockCheck.exact?: boolean`; id-check branch +
    `idsToCheck = exact ? want : got.filter(id => wantSet.has(id))`.
  - `src/cli.ts`: `const merge = process.argv.includes("--merge")`;
    `validateBlock({ ..., exact: !merge })`; usage line + header comment.
  - `.pi/extensions/translate.ts`: `arbitrate_submit` gains optional
    `merge?: boolean`; appends `--merge` when true; description updated.
  - `test/arbitrate.test.ts`: 3 tests — subset accepted, unknown id rejected,
    per-sentence validation still fires in merge mode.
  - `docs/USING.md` step 4 + `docs/HACKING.md`: `--merge` documented.
- **Minimal Code / Command Reference**:
  ```ts
  // src/arbitrate.ts
  const exact = input.exact ?? true;
  if (exact) { /* full-set ids must match, else exit 2 */ }
  else { for (const id of got) if (!wantSet.has(id)) problems.push({ sentenceId: Number(id) || 0, reason: `Unknown sentence id ${id} for block ${input.code}...` }); }
  const idsToCheck = exact ? want : got.filter((id) => wantSet.has(id));

  // src/cli.ts
  const merge = process.argv.includes("--merge");
  const problems = validateBlock({ code, sentences, refs, termHits, submitted: sentMap, exact: !merge });

  # retry after rejection — only the rejected sentences
  npx tsx src/cli.ts arbitrate submit <fixed.json> --merge
  ```
- **Verification**: Independent adversarial verify (25/25 checks PASS):
  build clean; 54/54 tests (with untracked `terms.json` removed — see
  `20261124-untracked-terms-json-breaks-tests.md`); end-to-end temp-dir runs
  proved exact mode unchanged, subset merge, accumulation to `blockDone`,
  unknown-id and per-sentence rejections, idempotent repeat merge (no-op),
  in-place correction of one sentence, atomic multi-code rejection, and the
  extension tool threading `merge:true` → `--merge` in the real argv.

## 4. Hard Constraints for Future AI
- ALWAYS keep exact mode as the default; `--merge` is only for fixing
  rejected sentences after an exit-2 response.
- ALWAYS compare sentence ids as canonical `String(s.id)` keys — never
  zero-pad or renumber payload keys.
- NEVER relax the per-sentence validations in merge mode (ack, terms,
  placeholders, link ban, word provenance all still apply).
- NEVER move the `--merge` flag before the payload path — the CLI parses
  positionally (`argv[4]` = payload file).
- NEVER write `translations.json` by hand; `arbitrate submit` remains the
  CLI-exclusive writer in both modes.
