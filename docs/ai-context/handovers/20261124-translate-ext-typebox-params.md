---
created_at: 2026-11-24
updated_at: 2026-11-24
topic: translate-ext-typebox-params
status: resolved
affected_modules: [.pi/extensions/translate.ts]
tags: [pi-extension, typebox, registerTool, parameters, JSON-schema, tool-args-stripped, translate.sh]
---

# translate.ts simpleTool: bare params object → empty tool schema → args dropped

## 1. Context & Problem
`translate.sh` launches translation-mode pi with custom tools defined in `.pi/extensions/translate.ts`. Calling the `split` tool with `inputMd=<real path>` failed: CLI reported `Input file not found: <repo>/undefined`. The model-visible tool schema was `properties: {}` — the `inputMd` argument was stripped before `execute()`, so `params.inputMd` was `undefined`.

## 2. Pitfalls & Failed Attempts (Gotchas - DO NOT REPEAT)
- **Attempt**: Pass a bare object as `parameters`: `parameters: params` where `params = { inputMd: Type.String(...) }`.
  - **Failure Reason**: pi serializes `parameters` (typebox) into the provider's `parametersJsonSchema`. A bare object has no `type: "object"` / `properties` / `required` wrapper (top-level key is just `inputMd`), so the delivered schema degenerates to `properties: {}` and every argument the model sends is discarded. Silent — no registration error, no runtime warning.
- **Gotcha**: Only the three `simpleTool` users (`split`, `collect`, `verify`) were broken; `terms_set`/`doubao`/`arbitrate_next`/`arbitrate_submit` passed `Type.Object({...})` directly and worked. A spot-check of one working tool proves nothing about the others.
- **Gotcha**: `typebox` is NOT in the repo's `node_modules`; it resolves from pi's own install (`@earendil-works/pi-coding-agent/node_modules/typebox`, v1.3.7). Plain `require('typebox')` from repo scripts → `MODULE_NOT_FOUND`.
- **Gotcha**: `npm run build` (tsc) does NOT type-check `.pi/` — TypeScript's default include skips dot-directories (`tsc --listFiles` contains zero `.pi/` files). pi only syntax-transpiles extensions at load time. The extension therefore has NO type-check path in this repo; verify it at runtime (schema probe / headless session), never via tsc.
- **Gotcha**: typebox 1.3.7 is ESM-only (`"type": "module"`). `require()` on its path fails even with the correct absolute path — use `await import(".../typebox/build/index.mjs")`.
- **Gotcha**: `timeout` command does not exist in this sandbox; bound long commands with the bash tool's own `timeout` argument instead.
- **Gotcha**: NEVER verify `split` end-to-end inside the real repo — split clears `translations.json` + `artifacts/terms.json` (anti-stale-state design). Use a throwaway copy (`cp -R src .pi translate.sh package.json tsconfig.json` + symlink `node_modules`).

## 3. Decision & Verified Solution
- **Chosen Approach**: Wrap the schema: `parameters: Type.Object(params)`. `Type.Object` adds `type/properties/required`, so the model's `inputMd` passes validation and reaches `execute`.
- **Key Changes**: `.pi/extensions/translate.ts` — one line + comment (commit `162b420`).
- **Minimal Code / Command Reference**:
  ```ts
  const simpleTool = (name, description, params: { inputMd: Type.TString }, argsOf) => {
    pi.registerTool({
      name, label: name, description,
      parameters: Type.Object(params),   // was: parameters: params  ← bug
      ...
  ```
- **Verification**: (1) typebox shape probe: bare object keys `[inputMd]` vs `Type.Object` → `type:"object", required:["inputMd"], properties.inputMd`; (2) headless reproduction on a /tmp copy with the exact `translate.sh` command: `SPLIT_OK`, 67 blocks written, zero `undefined`. Note: `npm run build` does NOT cover this file (tsc skips dot-directories) — it cannot serve as evidence here.

## 4. Hard Constraints for Future AI
- ALWAYS pass a `Type.Object({...})` (TObject) to `pi.registerTool({ parameters })` — NEVER a bare property map, even if it type-checks.
- NEVER claim `npm run build` guards `.pi/` files — tsc's default include skips dot-directories; ALWAYS runtime-verify extension changes (schema probe or headless session in a throwaway copy).
- NEVER trust "one tool works" as evidence for siblings built by the same factory — check the serialized schema of each.
- When reproducing translate-mode issues, ALWAYS run in a throwaway project copy; NEVER in the repo (split wipes run state).
