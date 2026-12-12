---
created_at: 2026-12-12
updated_at: 2026-12-12
topic: cli-testing-clobbers-artifacts-state
status: resolved
affected_modules: [src/cli.ts, src/state.ts, .pi/extensions/translate.ts, test/terms-cli.test.ts]
tags: [testing, sandbox, state.json, data-loss, per-article, source-hash]
---

# Per-article artifacts prevent cross-article state loss

## 1. Context & Problem
Before per-article artifacts, all CLI subcommands resolved working files from
`process.cwd()` (`State(cwd)` → `cwd/artifacts/state.json`, `TRANSLATIONS_PATH` →
`cwd/translations.json`). Running a test command with cwd = the repo root
replaced the real in-flight translation state of the pending article. The
state was recovered only because the article run was repeated. The files
are gitignored — there is no recovery from git.
Starting another article could also delete good intermediate work.

## 2. Pitfalls & Failed Attempts (Gotchas - DO NOT REPEAT)
- **Attempt**: test the flow by running
  `npx tsx src/cli.ts split /tmp/x/in.md` from the repo root (only the
  input file pointed at /tmp).
  - **Failure Reason**: the input path being outside the repo does NOT
    sandbox the run. `State(cwd)` writes to `repo/artifacts/state.json`,
    so the test's block records overwrote the real article's state.
  - **Extra damage**: `split` also unconditionally `unlinkSync`s the
    repo-root `translations.json` (by design, to clear stale finals for a
    new article) — a test run destroys real arbitration progress too.
- **Attempt**: inspect the damage by grepping state.json afterwards.
  - **Failure Reason**: wasted effort; the file is a single JSON blob with
    no history. Verify contamination BEFORE deciding anything is intact.
- **Attempt**: preserve artifacts without checking the source hash.
  - **Failure Reason**: edited source can shift block codes and sentence ids, attaching old refs and translations to the wrong text.

## 3. Decision & Verified Solution
- **Chosen Approach**: each input owns a sibling `<article>.artifacts/` with
  state, article terms, and translations. `split` preserves them for unchanged
  source and refuses a source-hash mismatch before writing. Old global files
  stay untouched; root `terms.json` stays global.
- **Key Changes**: `src/state.ts` owns artifact paths and source hashes;
  `src/cli.ts` selects them by input; tool mode scopes submit, post-checks,
  and the terms gate to one article. CLI tests cover two same-named articles.
- **Minimal Code / Command Reference**:
  ```ts
  // sandbox: temp cwd + absolute cli.ts path
  const dir = mkdtempSync(join(tmpdir(), "collect-cli-"));
  writeFileSync(join(dir, "in.md"), content);
  execFileSync("npx",
    ["tsx", join(process.cwd(), "src/cli.ts"), "split", "in.md"],
    { cwd: dir, encoding: "utf8", timeout: 60_000 });
  const state = new State(join(dir, "in.md"));
  ```
  Shell equivalent:
  ```bash
  mkdir /tmp/t1 && cd /tmp/t1
  npx tsx /abs/path/to/repo/src/cli.ts split in.md
  npx tsx /abs/path/to/repo/src/cli.ts arbitrate submit in.md payload.json
  ```
- **Verification**: build and independent adversarial verification passed.
  A clean temp copy passed 62 tests; root `terms.json` causes one known fixture failure.

## 4. Hard Constraints for Future AI
- NEVER run any subcommand of this repo with cwd = the repo root for
  testing. Use temp article directories and a clean temp copy for the suite.
- ALWAYS treat `<article>.artifacts/state.json` as user data: expensive to rebuild and unrecoverable once lost.
- ALWAYS reuse the temp-sandbox test pattern when adding CLI-level tests
  (`test/collect-cli.test.ts`, `test/arbitrate-refs-cli.test.ts`).
- NEVER reset intermediate files during `split`; refuse changed source instead.
- KEEP root `terms.json` global and user-owned; never auto-migrate old artifacts.
