---
created_at: 2026-11-28
updated_at: 2026-11-28
topic: arbitrate-payload-contract
status: decision-only
affected_modules: [docs/USING.md, .pi/extensions/translate.ts, src/cli.ts]
tags: [arbitrate, payload, tool-mode, arbitrate_submit, payloadJson, contract, USING.md]
---

# arbitrate submit payload contract: tool mode (payloadJson) is the preferred path

## 1. Context & Problem
The translation agent submits each arbitrate batch as a payload
`{"<code>": {"<sentenceId>": {"text", "ack"}}}`. USING.md step 4 used to tell
the agent to "write a payload file, then run `arbitrate submit <payload.json>`",
but tool mode (translate.sh + `.pi/extensions/translate.ts`) exposes no `write`
tool. In the 2026-11-26 session the model called `write`, got `Tool write not
found`, and burned one full round before falling back to passing the payload as
a string. User decision (2026-11-28): tool mode is the contract — pass the
payload as `payloadJson` to `arbitrate_submit`; shell mode stays the alternative.

## 2. Pitfalls & Failed Attempts (Gotchas - DO NOT REPEAT)
- **Attempt**: The model followed USING.md literally and called the `write` tool
  to create the payload file.
  - **Failure Reason**: `Tool write not found` — tool mode exposes only the
    workflow tools. One wasted round-trip before the model found the
    `payloadJson` escape hatch.
- **Gotcha**: The agent reads USING.md as the single contract. If the doc
  describes the shell flow but the tools implement a different flow, the model
  wastes a round discovering the mismatch at runtime.
- **Gotcha**: `payloadJson` is a JSON *string* inside a tool argument. The
  extension parses it and writes a temp file (`mkdtemp arbitrate-`); the CLI
  validates that file. The agent never touches repo files — this boundary must
  stay.

## 3. Decision & Verified Solution
- **Chosen Approach**: Tool mode is preferred. The agent submits the batch
  object as `payloadJson` to `arbitrate_submit`; the tool owns the temp payload
  file. Shell mode (write a payload file, run
  `npx tsx src/cli.ts arbitrate submit <payload.json>`) remains for raw CLI use.
- **Key Changes**: `docs/USING.md` (2026-11-28, uncommitted): step 4 bullet
  rewritten to present tool mode first; hard-rule bullet changed to "You only
  submit per-batch payloads (in tool mode, `arbitrate_submit` writes the
  payload file for you)." No code change needed — `.pi/extensions/translate.ts`
  already implements the payloadJson path.
- **Minimal Code / Command Reference**:
  ```markdown
  # docs/USING.md step 4 (new wording, 2026-11-28)
  - Submit exactly the batch you received, as
    `{"<code>": {"<sentenceId>": {"text": "…", "ack": "…"}}}`.
    **Tool mode (preferred): pass this object as `payloadJson` to
    `arbitrate_submit`** — it writes the payload file itself, so you never
    need file-write access. Shell mode (alternative): write the payload to
    a file, then run: npx tsx src/cli.ts arbitrate submit <payload.json>
  ```
  ```ts
  // .pi/extensions/translate.ts — arbitrate_submit already does this
  JSON.parse(params.payloadJson);   // model-supplied payload object
  fs.writeFileSync(tmpFile, JSON.stringify(submission, null, 2)); // tool writes, agent never writes
  runCli(pi, ["arbitrate", "submit", file], signal);
  ```

## 4. Hard Constraints for Future AI
- ALWAYS keep the tool-mode contract and USING.md step 4 in sync — update
  USING.md whenever a tool's arguments or flow change; the agent reads only the
  doc.
- NEVER require file-write access from the agent in tool mode — the extension
  owns temp payload files.
- NEVER let the agent write `translations.json` or `*.bilingual.md` —
  `arbitrate submit` and `collect` are the only writers.
