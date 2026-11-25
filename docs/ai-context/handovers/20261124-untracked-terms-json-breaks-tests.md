---
created_at: 2026-11-24
updated_at: 2026-11-24
topic: untracked-terms-json-breaks-tests
status: pending
affected_modules: [test/terms.test.ts, terms.json]
tags: [npm-test, loadGlobal, terms.json, cwd-dependent-test, false-regression, user-data]
---

# Untracked terms.json in repo root breaks terms.test.ts loadGlobal test

## 1. Context & Problem
`npm test` always fails exactly one case: `test/terms.test.ts` — "loadGlobal returns the fixed <cwd>/terms.json when file differs, [] when absent". The test asserts `createTerms("/tmp/terms-test.json").loadGlobal()` deep-equals `[]`, but `loadGlobal()` reads the FIXED path `<cwd>/terms.json`, and an untracked `terms.json` (user's global keep-in-English list, ~26 entries) exists in the repo root. So the assertion compares against real data and fails.

## 2. Pitfalls & Failed Attempts (Gotchas - DO NOT REPEAT)
- **Gotcha**: Looks exactly like a regression from whatever you just changed (it surfaces mid-task after unrelated edits). Verified pre-existing: `git stash` → clean-tree `npm test` → same single failure. ALWAYS attribute before fixing.
- **Gotcha**: Do NOT "fix" it by deleting `terms.json` — it is user-owned data (persistent global terms list across articles; only the user adds/removes entries). Do NOT rewrite `src/terms.ts` for it.
- **Gotcha**: `grep -c "✖"` on test output overcounts: the failing-test summary block repeats the name. Count `ℹ pass` / `ℹ fail` lines instead.

## 3. Decision & Verified Solution
- **Chosen Approach**: None yet — needs user decision. Options: (a) make the test point `<cwd>` at a fixture dir (e.g. spawn with changed cwd or inject the global path), (b) accept the failure while `terms.json` is untracked, (c) gitignore/track `terms.json` (user call — it is user data).
- **Key Changes**: none.

## 4. Hard Constraints for Future AI
- NEVER delete or gitignore `terms.json` on your own — user-owned data.
- ALWAYS treat this single `loadGlobal` failure as pre-existing noise unless the test file or `src/terms.ts` changed; confirm via clean-tree run before blaming current work.
