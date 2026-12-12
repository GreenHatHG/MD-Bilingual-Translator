---
created_at: 2026-12-12
updated_at: 2026-12-12
topic: cli-testing-clobbers-artifacts-state
status: resolved
affected_modules: [src/cli.ts, src/state.ts, test/collect-cli.test.ts]
tags: [testing, sandbox, state.json, data-loss, cwd]
---

# Testing this CLI from the repo root destroys real state

## 1. Context & Problem
All CLI subcommands resolve their working files from `process.cwd()`
(`State(cwd)` → `cwd/artifacts/state.json`, `TRANSLATIONS_PATH` →
`cwd/translations.json`). Running a test command with cwd = the repo root
replaced the real in-flight translation state of the pending article. The
state was recovered only because the article run was repeated. The files
are gitignored — there is no recovery from git.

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

## 3. Decision & Verified Solution
- **Chosen Approach**: always run the CLI for testing inside a temp
  directory created with `mkdtempSync`, and pass the repo's cli.ts by
  absolute path. This is already the pattern of the repo's own CLI tests.
- **Key Changes**: `test/collect-cli.test.ts` (new) follows the sandbox
  pattern of `test/arbitrate-refs-cli.test.ts`.
- **Minimal Code / Command Reference**:
  ```ts
  // sandbox: temp cwd + absolute cli.ts path
  const dir = mkdtempSync(join(tmpdir(), "collect-cli-"));
  writeFileSync(join(dir, "in.md"), content);
  execFileSync("npx",
    ["tsx", join(process.cwd(), "src/cli.ts"), "split", "in.md"],
    { cwd: dir, encoding: "utf8", timeout: 60_000 });
  ```
  Shell equivalent:
  ```bash
  mkdir /tmp/t1 && cd /tmp/t1
  npx tsx /abs/path/to/repo/src/cli.ts split in.md
  ```

## 4. Hard Constraints for Future AI
- NEVER run any subcommand of this repo with cwd = the repo root for
  testing. `split`, `collect`, and `verify` all write or read cwd-relative
  files (`artifacts/state.json`, `translations.json`).
- ALWAYS treat `artifacts/state.json` as user data: gitignored, expensive
  to rebuild (every Doubao ref costs minutes), unrecoverable once lost.
- ALWAYS reuse the temp-sandbox test pattern when adding CLI-level tests
  (`test/collect-cli.test.ts`, `test/arbitrate-refs-cli.test.ts`).
