---
created_at: 2026-11-28
updated_at: 2026-11-28
topic: arbitrate-refs-command
status: resolved
affected_modules: [src/cli.ts, .pi/extensions/translate.ts, .pi/extensions/translate-prompt.ts, docs/USING.md, docs/HACKING.md]
tags: [arbitrate, refs, doubao, state.json, offset-guessing, tool-design]
---

# `arbitrate refs` — targeted Doubao refs access (replaces offset-guessed state.json reads)

## 1. Context & Problem
`arbitrate next` deliberately does NOT inline Doubao refs into its payload
(they bloat stdout past pi's output guard), so the model had to read the
188 KB `artifacts/state.json` with guessed `offset`/`limit` values to get the
`translation` + `explanation` per sentence. In a real session (67 blocks,
14 batches) this caused backtracking, truncated reads, and wasted tokens.
Fix: a targeted read-only subcommand plus a wrapped tool, so each batch's
refs come from one exact call. Implemented and verified 2026-11-28 (Unit B of
the arbitrate tool-design review; see `20261128-arbitrate-tool-design-review.md`).

## 2. Pitfalls & Failed Attempts (Gotchas - DO NOT REPEAT)
- **Attempt**: Read refs from `artifacts/state.json` with guessed
  `offset`/`limit` (161, 291, 371, 541, 721, 921, 1141, 1371, 1601 in one
  session) using the `read` tool.
  - **Failure Reason**: Offsets shift as state.json grows; reads cut blocks
    mid-JSON and forced backtracks. A wrong-region read risks composing a
    translation from the wrong block's refs — silent corruption, not a crash.
- **Attempt**: `grep` state.json with a regex like `"code": "00[02468]"` to
  locate batch blocks.
  - **Failure Reason**: Still requires assembling the full refs from a giant
    file by hand; same misalignment risk, extra tokens.
- **Attempt**: Skip re-reading refs by relying on memory across turns ("已见过
  040 全部与 042 句 1").
  - **Failure Reason**: Breaks on context compaction or session resume. Refs
    must come from a fresh tool call for every batch.
- **Gotcha**: `npm run build` (`tsc --noEmit`) does NOT type-check the dot
  directory `.pi/extensions/*` (tsc's default glob excludes it). The extension
  files must be syntax-checked separately — verified by copying the file,
  stubbing the three external imports
  (`@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `typebox`),
  and executing with Node 24 native type stripping.
- **Gotcha**: `npm test` fails one pre-existing terms test when an untracked
  repo-root `terms.json` exists (translation-session output). Not caused by
  this unit — see `20261124-untracked-terms-json-breaks-tests.md`. Move it
  aside when running the suite.

## 3. Decision & Verified Solution
- **Chosen Approach**: Add a read-only `arbitrate refs <input.md> <code...>`
  subcommand that prints exactly the stored refs for the requested codes, wrap
  it as an `arbitrate_refs` tool, and repoint `arbitrate_next`, the system
  prompt, and both docs at it. No state is written; state.json and
  translations.json stay CLI-owned.
- **Key Changes**:
  - `src/cli.ts` — new `arbitrate refs` branch inside the `arbitrate` command
    block; `arbitrate next` instructions string, header comment, and usage die
    line updated.
  - `.pi/extensions/translate.ts` — new `arbitrate_refs` tool
    (`{inputMd, codes}`), same fatal-latch and terms-gate checks as the other
    arbitrate tools; `arbitrate_next` description now says "call
    arbitrate_refs" instead of "read state.json with the read tool".
  - `.pi/extensions/translate-prompt.ts` — step 4 routes through
    `arbitrate_refs`.
  - `docs/USING.md` (step 4) + `docs/HACKING.md` — document the command and
    warn against guessed-offset reads.
  - `test/arbitrate-refs-cli.test.ts` — 5 CLI tests (sandbox `split` +
    hand-injected refs in `artifacts/state.json`).
- **Output contract**: exit 0 prints
  `{ok:true, blocks:[{code, sentences:[{id, text, translation, explanation}],
  missingRefs?}], missing, note?}`. Unknown codes go to `missing`. All codes
  unknown → exit 2 with `{ok:false, missing, reason}` on stderr. Sentences
  without refs → block's `missingRefs` id list. No codes → exit 1.
- **Minimal Code / Command Reference**:
  ```ts
  // src/cli.ts — core of the refs branch (read-only, no writes)
  if (sub === "refs") {
    const { path } = readInput(process.argv[4]);
    const codes = process.argv.slice(5);
    if (codes.length === 0) die("Usage: arbitrate refs <input.md> <code...>");
    const state = new State(cwd);
    for (const code of codes) {
      const block = state.getBlock(code);
      if (!block?.sentences?.length) { missing.push(code); continue; }
      for (const s of block.sentences) {
        const ref = block.refs?.[s.id];
        if (!ref) { missingRefs.push(s.id); continue; }
        sentences.push({ id: s.id, text: s.text, translation: ref.translation, explanation: ref.explanation });
      }
    }
    // all-unknown → exit 2 {ok:false, missing, reason}; else exit 0 {ok:true, blocks, missing}
  }
  ```
  ```bash
  npx tsx src/cli.ts arbitrate refs <input.md> 000 002  # batch codes from `arbitrate next`
  ```
- **Verification (2026-11-28)**: `npm run build` clean; `npm test` 51/51
  (untracked root `terms.json` aside); end-to-end run against the real
  `artifacts/state.json` of a finished translation session — blocks `000`/`002`
  returned with all four sentence fields, unknown code `999` landed in
  `missing`, exit 0.

## 4. Hard Constraints for Future AI
- ALWAYS fetch Doubao refs per batch via `arbitrate refs` / `arbitrate_refs` —
  NEVER read `artifacts/state.json` by guessed `offset`/`limit`.
- NEVER rely on the model's memory of refs read in earlier turns; each batch
  needs a fresh refs call (compaction/resume breaks memory).
- NEVER inline refs into `arbitrate next` stdout (they blow past pi's output
  guard) — the refs command is the access path.
- ALWAYS keep `arbitrate refs` read-only — it must never write state.json,
  translations.json, or the bilingual output.
- ALWAYS remember `tsc --noEmit` skips `.pi/extensions/*` — syntax-check
  extension files separately before claiming they load.
