/**
 * Translation-mode extension (repo-local, gated by PI_TRANSLATE_MODE=1).
 *
 * Exposes the repo's CLI workflow (split → terms → doubao → arbitrate next/submit
 * → collect → verify) as typed tools so the model never needs a shell. Launched
 * via ./translate.sh; plain `pi` in this repo never loads these tools.
 *
 * Error model (decided): validation failures (CLI exit 2) return the problems
 * list as a normal error result the model fixes and resubmits. Fatal failures
 * (CLI crash, Doubao service down) return an error result too — bash is in the
 * tool set, so the model can inspect/fix on its own; no latch needed.
 *
 * Every workflow tool wraps its CLI call with pre-call and post-call checks
 * (see checkInput / postCheck): the contract is verified by code, not by trust.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

function readJson(relPath: string): unknown | null {
  const p = resolve(relPath);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function artifactFile(inputMd: string, name: string): string {
  const dir = basename(inputMd).replace(/\.md$/i, "") + ".artifacts";
  return resolve(dirname(inputMd), dir, name);
}

const CLI = ["npx", "tsx", "src/cli.ts"] as const;
const TIMEOUT_MS = 60 * 60 * 1000; // Doubao calls can take minutes per sentence

// Terms confirmation belongs to one article, not the whole session.
const confirmedTerms = new Set<string>();

/** Check input file exists and is .md, relative to the project root, before any CLI call. */
function checkInput(inputMd: string): string | null {
  if (typeof inputMd !== "string" || !inputMd.trim()) return "inputMd is required";
  if (inputMd.includes("..")) return "inputMd must be a repo-relative path, not a parent escape";
  if (!/\.md$/i.test(inputMd)) return `inputMd must be a .md file, got: ${inputMd}`;
  if (!existsSync(resolve(inputMd)))
    return `input file not found: ${inputMd} (resolve it against the project root)`;
  return null;
}

/**
 * Pre-call check for arbitrate_submit: payload must be
 * {"<code>": {"<sentenceId>": {"text": string, "ack": string}}}.
 * Returns a problem string, or null when the shape is right.
 */
function checkPayloadShape(submission: unknown): string | null {
  if (!submission || typeof submission !== "object" || Array.isArray(submission))
    return "payload must be an object: {\"<code>\": {\"<sentenceId>\": {\"text\", \"ack\"}}}";
  for (const [code, sentences] of Object.entries(submission as Record<string, unknown>)) {
    if (!sentences || typeof sentences !== "object" || Array.isArray(sentences))
      return `block ${code}: expected an object of sentenceId → {text, ack}`;
    for (const [sid, t] of Object.entries(sentences as Record<string, unknown>)) {
      const v = t as { text?: unknown; ack?: unknown };
      if (!t || typeof t !== "object") return `${code} sentence ${sid}: expected {text, ack}`;
      if (typeof v.text !== "string" || !v.text.trim()) return `${code} sentence ${sid}: "text" must be a non-empty string`;
      if (typeof v.ack !== "string") return `${code} sentence ${sid}: "ack" must be the fingerprint string echoed from arbitrate_next`;
    }
  }
  return null;
}

/**
 * Post-call check: verify the CLI actually did what the step promises.
 * Returns a problem string, or null when the side effect is confirmed.
 */
async function postCheck(
  pi: ExtensionAPI,
  tool: string,
  args: string[],
  output: string,
): Promise<string | null> {
  if (tool === "split") {
    const statePath = artifactFile(args[1]!, "state.json");
    const state = readJson(statePath) as { inputFile?: string } | null;
    if (!state?.inputFile) return `post-check failed: split ran ok but ${statePath} has no inputFile`;
    return null;
  }
  if (tool === "terms_set") {
    const termsPath = artifactFile(args[1]!, "terms.json");
    const saved = readJson(termsPath) as unknown;
    if (!Array.isArray(saved)) return `post-check failed: terms ran ok but ${termsPath} is not a list`;
    return null;
  }
  if (tool === "doubao") {
    let parsed: { ok?: boolean } | null = null;
    try {
      parsed = JSON.parse(output) as { ok?: boolean };
    } catch {
      /* non-JSON stdout is caught below */
    }
    if (parsed?.ok !== true) return "post-check failed: doubao exited 0 but stdout is not {ok:true}";
    return null;
  }
  if (tool === "arbitrate_submit") {
    // The merge is the side effect; re-derive progress from translations.json.
    const translationsPath = artifactFile(args[2]!, "translations.json");
    const tr = readJson(translationsPath) as Record<string, unknown> | null;
    if (!tr || typeof tr !== "object") return `post-check failed: submit ran ok but ${translationsPath} is missing or not an object`;
    return null;
  }
  if (tool === "collect") {
    const inputMd = args[1];
    const expected = basename(inputMd).replace(/\.md$/i, "") + ".bilingual.md";
    if (!existsSync(resolve(dirname(inputMd), expected)))
      return `post-check failed: collect ran ok but ${expected} not found next to the source`;
    return null;
  }
  if (tool === "verify") {
    let parsed: { ok?: boolean; problems?: string[] } | null = null;
    try {
      parsed = JSON.parse(output) as { ok?: boolean; problems?: string[] };
    } catch {
      /* fall through */
    }
    if (parsed?.ok !== true)
      return parsed?.problems?.length
        ? `verify reported ${parsed.problems.length} problem(s) — fix them and re-run collect + verify`
        : "verify exited 0 but its report is not ok:true — treat as failed";
    return null;
  }
  return null;
}

type Outcome =
  | { rejected: false; output: string }
  | { rejected: true; output: string };

async function runCli(pi: ExtensionAPI, args: string[], signal?: AbortSignal): Promise<Outcome> {
  const result = await pi.exec(CLI[0], [...CLI.slice(1), ...args], { signal, timeout: TIMEOUT_MS });
  if (result.code === 0) return { rejected: false, output: result.stdout };
  // Exit 2 = validation problems; other failures surface as errors the model can fix (bash is available).
  return { rejected: true, output: (result.stderr || result.stdout).trim() || `CLI exited ${result.code}` };
}

function result(text: string, isError: boolean) {
  return { content: [{ type: "text" as const, text }], details: {}, isError };
}

function gateRefused(): string {
  return "Terms not confirmed yet — run terms_set first (step 2: propose keep-in-English words, the user confirms). Never skip or batch this step.";
}

interface SpawnResult {
  stdout: string;
  stderr: string;
  code: number;
  killed: boolean;
}

/** Spawn the CLI directly (pi.exec buffers, so it cannot stream progress). */
async function spawnCli(args: string[], signal: AbortSignal | undefined, onLine: (line: string) => void, timeoutMs = TIMEOUT_MS): Promise<SpawnResult> {
  const { spawn } = await import("node:child_process");
  return new Promise((resolvePromise) => {
    const proc = spawn(CLI[0], [...CLI.slice(1), ...args], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let killed = false;
    let stderrBuf = "";
    const kill = () => {
      if (!killed) {
        killed = true;
        proc.kill("SIGTERM");
        setTimeout(() => {
          if (!proc.killed) proc.kill("SIGKILL");
        }, 5000);
      }
    };
    if (signal?.aborted) kill();
    else signal?.addEventListener("abort", kill, { once: true });
    const timeoutId = setTimeout(kill, timeoutMs);
    proc.stdout?.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    proc.stderr?.on("data", (d: Buffer) => {
      const text = d.toString();
      stderr += text;
      stderrBuf += text;
      let idx: number;
      while ((idx = stderrBuf.indexOf("\n")) !== -1) {
        const line = stderrBuf.slice(0, idx).trim();
        stderrBuf = stderrBuf.slice(idx + 1);
        if (line) onLine(line);
      }
    });
    proc.on("close", (code) => {
      clearTimeout(timeoutId);
      signal?.removeEventListener("abort", kill);
      resolvePromise({ stdout, stderr, code: code ?? 0, killed });
    });
    proc.on("error", () => {
      clearTimeout(timeoutId);
      signal?.removeEventListener("abort", kill);
      resolvePromise({ stdout, stderr, code: 1, killed });
    });
  });
}

// Progress lines accumulate into a single growing text block, so the tool row
// shows the full history like a terminal scrollback instead of one line at a time.
const PROGRESS_PREVIEW_LINES = 6;
class DoubaoProgress {
  lines: string[] = [];
  summary: string | null = null;
  push(line: string) {
    if (/^done: /.test(line)) this.summary = line;
    else this.lines.push(line);
  }
  render(theme: { fg: (role: string, t: string) => string }, expanded: boolean, isPartial: boolean) {
    const styled = this.lines.map((l) => theme.fg("toolOutput", l));
    if (isPartial && !expanded) {
      // Running, collapsed: terminal tail — you always see where it is now.
      return new Text(styled.slice(-PROGRESS_PREVIEW_LINES).join("\n"), 0, 0);
    }
    if (!isPartial && !expanded && (this.lines.length > PROGRESS_PREVIEW_LINES || this.summary)) {
      // Finished, collapsed: tail + summary, rest folds away until expand.
      const parts = styled.slice(-PROGRESS_PREVIEW_LINES);
      if (this.summary) parts.push(theme.fg("success", this.summary));
      const skipped = Math.max(0, this.lines.length - PROGRESS_PREVIEW_LINES);
      const hint = skipped > 0 ? `${theme.fg("muted", `... (${skipped} earlier lines, ctrl+o to expand)`)}\n` : "";
      return new Text(hint + parts.join("\n"), 0, 0);
    }
    const all = [...styled];
    if (this.summary) all.push(theme.fg("success", this.summary));
    return new Text(all.join("\n"), 0, 0);
  }
}

export default function translateExtension(pi: ExtensionAPI) {
  if (process.env.PI_TRANSLATE_MODE !== "1") return;

  type Params = { inputMd: string };
  const inputParams = () =>
    Type.Object({
      inputMd: Type.String({ description: "Path to the source article, relative to the project root (e.g. pending-translation/foo.md)" }),
    });

  /** Simple pass-through tools: one CLI call, wrapped in pre-call and post-call checks. */
  const simpleTool = (
    name: string,
    description: string,
    params: { inputMd: Type.TString },
    argsOf: (params: Params) => string[],
  ) => {
    pi.registerTool({
      name,
      label: name,
      description,
      // 必须是 Type.Object —— 裸对象没有 type/properties 包裹，序列化后
      // schema 变成 properties:{} ，模型的 inputMd 会被校验层丢弃（undefined）
      parameters: Type.Object(params),
      async execute(_toolCallId, params, signal) {
        const p = params as Params;
        // Pre-call check: fail fast on a bad input path, before spawning the CLI.
        const preErr = checkInput(p.inputMd);
        if (preErr) return result(`${name} — pre-call check: ${preErr}`, true);
        try {
          const args = argsOf(p);
          const r = await runCli(pi, args, signal);
          if (r.rejected) return result(r.output, true);
          // Post-call check: confirm the side effect the step promises.
          const postErr = await postCheck(pi, name, args, r.output);
          if (postErr) return result(postErr, true);
          return result(r.output, false);
        } catch (err) {
          return result(`tool ${name} crashed: ${err instanceof Error ? err.message : String(err)}`, true);
        }
      },
    });
  };

  simpleTool(
    "split",
    "Step 1: chunk the Markdown source and split sentences. Persists beside the article in <article>.artifacts/state.json. Re-running preserves refs, terms, and translations; changed source is refused.",
    { inputMd: Type.String({ description: "Path to the source article, relative to the project root" }) },
    (p) => ["split", p.inputMd],
  );

  simpleTool(
    "collect",
    "Step 5: assemble the bilingual output file (only after every block is finalized). Refuses partial input.",
    { inputMd: Type.String({ description: "Path to the source article, relative to the project root" }) },
    (p) => ["collect", p.inputMd],
  );

  // CLI defaults select the bilingual output and translations beside this article.
  simpleTool(
    "verify",
    "Step 6: completeness check of the bilingual output. Problems come back as a JSON report — fix and re-run collect.",
    { inputMd: Type.String({ description: "Path to the source article, relative to the project root" }) },
    (p) => ["verify", p.inputMd],
  );

  pi.registerTool({
    name: "terms_set",
    label: "terms_set",
    description:
      "Step 2: propose keep-in-English words to the user in a confirm dialog, then validate the list against the source (strict: words absent from the article are rejected — fix and resubmit). terms = the article list; persist = words the user asked to remember for future articles (appended to global terms.json). Do not invent terms; seed your proposal from global terms.json.",
    parameters: Type.Object({
      inputMd: Type.String({ description: "Path to the source article, relative to the project root" }),
      terms: Type.Array(Type.String(), { description: "Keep-in-English words/phrases for THIS article, exactly as proposed" }),
      persist: Type.Optional(Type.Array(Type.String(), { description: "Words the user explicitly asked to remember for future articles (appended to global terms.json)" })),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const p = params as { inputMd: string; terms: string[]; persist?: string[] };
      // Pre-call checks: input path, then the terms list itself.
      const preErr = checkInput(p.inputMd);
      if (preErr) return result(`terms_set — pre-call check: ${preErr}`, true);
      if (!Array.isArray(p.terms) || p.terms.length === 0 || p.terms.some((t) => typeof t !== "string" || !t.trim()))
        return result("terms_set — pre-call check: terms must be a non-empty list of non-empty strings", true);
      if (p.persist && (!Array.isArray(p.persist) || p.persist.some((t) => typeof t !== "string" || !t.trim())))
        return result("terms_set — pre-call check: persist, when passed, must be a list of non-empty strings", true);
      try {
        // Human checkpoint (TUI only; headless -p runs have no UI and are user-launched).
        if (ctx.hasUI) {
          const listText = p.terms.map((t) => `- ${t}`).join("\n");
          const ok = await ctx.ui.confirm(
            "Terms list",
            `Keep these in English for this article?\n\n${listText}`,
          );
          if (!ok) {
            const suggestion = await ctx.ui.input("Adjustments?", "e.g. remove X, add Y, or 'keep MCP anyway'");
            return result(
              `User rejected the terms list${suggestion ? ` with feedback: ${suggestion}` : "."} Revise the list per the feedback and call terms_set again. Do not proceed to doubao until terms_set succeeds.`,
              true,
            );
          }
        }
        // The CLI reads terms from a file; pass the list via a temp file so the
        // model never writes into the repo.
        const fs = await import("node:fs");
        const os = await import("node:os");
        const path = await import("node:path");
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "terms-")), "terms.json");
        fs.writeFileSync(file, JSON.stringify(p.terms, null, 2));
        const r = await runCli(pi, ["terms", p.inputMd, file], signal);
        if (r.rejected) return result(r.output, true);
        const postErr = await postCheck(pi, "terms_set", ["terms", p.inputMd, file], r.output);
        if (postErr) return result(postErr, true);
        if (p.persist?.length) {
          // User-confirmed additions to the global list; merge without duplicates.
          const globalPath = path.resolve("terms.json");
          const existing = fs.existsSync(globalPath)
            ? (JSON.parse(fs.readFileSync(globalPath, "utf8")) as string[])
            : [];
          fs.writeFileSync(globalPath, JSON.stringify([...new Set([...existing, ...p.persist])], null, 2) + "\n");
        }
        confirmedTerms.add(p.inputMd);
        return result(r.output, false);
      } catch (err) {
        return result(`tool terms_set crashed: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    },
  });

  pi.registerTool({
    name: "doubao",
    label: "doubao",
    description:
      "Step 3: fetch Doubao references for all translatable blocks (serial, resumable, minutes per sentence). Fatal if the service is down — report and abort; the user starts the service.",
    parameters: Type.Object({
      inputMd: Type.String({ description: "Path to the source article, relative to the project root" }),
    }),
    renderResult(result, { expanded, isPartial }, theme, context) {
      if (result.details?.progress) context.state.progress = result.details.progress;
      const progress = (context.state.progress ??= new DoubaoProgress());
      // Session restores / stale details can yield a plain object without render().
      const p = progress instanceof DoubaoProgress ? progress : Object.assign(new DoubaoProgress(), progress);
      // Partial updates and error results carry text in content, not details.progress.
      if (!p.lines.length && !p.summary) {
        const text = result.content?.[0]?.type === "text" ? result.content[0].text : "";
        return new Text(theme.fg(result.isError ? "error" : "toolOutput", text), 0, 0);
      }
      return p.render(theme, expanded, isPartial);
    },
    async execute(_toolCallId, params, signal, onUpdate) {
      const p = params as { inputMd: string };
      const preErr = checkInput(p.inputMd);
      if (preErr) return result(`doubao — pre-call check: ${preErr}`, true);
      if (!confirmedTerms.has(p.inputMd)) return result(gateRefused(), true);
      try {
        onUpdate?.({ content: [{ type: "text", text: "Fetching Doubao references (serial; can take many minutes)…" }], details: {} });
        const progress = new DoubaoProgress();
        // pi.exec buffers output, so spawn directly to stream the CLI's per-sentence
        // progress to the UI; lines accumulate so earlier ones stay visible.
        const proc = await spawnCli(["doubao", (params as { inputMd: string }).inputMd, "-a"], signal, (line) => {
          progress.push(line);
          onUpdate?.({ content: [{ type: "text", text: progress.lines.join("\n") }], details: { progress } });
        });
        // A timeout kill (SIGTERM → exit 143) is resumable, not fatal: cached
        // sentences are skipped on the next run, so just tell the model to retry.
        if (proc.killed && proc.code === 143) {
          return result(
            `doubao timed out after ${TIMEOUT_MS / 60000} min and was stopped — this is NOT fatal. Fetched sentences are cached (they show as "cached, skipping"), so call doubao again with the same inputMd to resume where it left off. Repeat until it finishes.`,
            true,
          );
        }
        const resultText = proc.code === 0 ? proc.stdout : (proc.stderr || proc.stdout).trim();
        if (proc.code !== 0) return { content: [{ type: "text" as const, text: resultText }], details: { progress }, isError: true };
        // Post-call check: exit 0 must mean the final {ok:true} report.
        const postErr = await postCheck(pi, "doubao", ["doubao", p.inputMd, "-a"], proc.stdout);
        if (postErr) return result(postErr, true);
        return { content: [{ type: "text" as const, text: resultText }], details: { progress }, isError: false };
      } catch (err) {
        return result(`tool doubao crashed: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    },
  });

  pi.registerTool({
    name: "arbitrate_next",
    label: "arbitrate_next",
    description:
      "Step 4a: get the next batch (CLI picks the blocks; default 5, max 10). Returns compact payload: id, text, ack (echo unchanged), termHits (keep untranslated). Doubao refs are NOT inline — call arbitrate_refs with these batch codes to print them.",
    parameters: Type.Object({
      inputMd: Type.String({ description: "Path to the source article, relative to the project root" }),
      batch: Type.Optional(Type.Number({ description: "Batch size, 1-10. Default 5. Do not exceed 10." })),
    }),
    async execute(_toolCallId, params, signal) {
      const p = params as { inputMd: string; batch?: number };
      const preErr = checkInput(p.inputMd);
      if (preErr) return result(`arbitrate_next — pre-call check: ${preErr}`, true);
      if (!confirmedTerms.has(p.inputMd)) return result(gateRefused(), true);
      if (p.batch !== undefined && (!Number.isInteger(p.batch) || p.batch < 1 || p.batch > 10))
        return result("arbitrate_next — pre-call check: batch must be an integer 1-10", true);
      try {
        const args = ["arbitrate", "next", p.inputMd];
        if (p.batch !== undefined) args.push("--batch", String(p.batch));
        const r = await runCli(pi, args, signal);
        if (r.rejected) return result(r.output, true);
        return result(r.output, false);
      } catch (err) {
        return result(`tool arbitrate_next crashed: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    },
  });

  pi.registerTool({
    name: "arbitrate_refs",
    label: "arbitrate_refs",
    description:
      "Step 4 helper: print the stored Doubao references for the given block codes — per sentence: source text, then explanation, then raw translation (read the explanation first; it is the meaning-level word pool you compose from). Call this with the batch codes from arbitrate_next instead of reading the article's state.json. Codes not found come back in the missing list; sentences without refs come back in the block's missingRefs.",
    parameters: Type.Object({
      inputMd: Type.String({ description: "Path to the source article, relative to the project root" }),
      codes: Type.Array(Type.String(), { description: 'Block codes from the current arbitrate_next batch, e.g. ["000", "002", "004"]' }),
    }),
    async execute(_toolCallId, params, signal) {
      const p = params as { inputMd: string; codes: string[] };
      const preErr = checkInput(p.inputMd);
      if (preErr) return result(`arbitrate_refs — pre-call check: ${preErr}`, true);
      if (!confirmedTerms.has(p.inputMd)) return result(gateRefused(), true);
      try {
        if (p.codes.length === 0) return result("Pass at least one block code from the current arbitrate_next batch.", true);
        const r = await runCli(pi, ["arbitrate", "refs", p.inputMd, ...p.codes], signal);
        if (r.rejected) return result(r.output, true);
        return result(r.output, false);
      } catch (err) {
        return result(`tool arbitrate_refs crashed: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    },
  });

  pi.registerTool({
    name: "arbitrate_submit",
    label: "arbitrate_submit",
    description:
      'Step 4b: submit one batch for this article and merge into its translations.json. payloadJson shape: {"<code>": {"<sentenceId>": {"text": "…", "ack": "…"}}}. Rejections (ack mismatch, term violations, placeholder mismatch, unsourced words) come back as a per-sentence problems list. Default = full-batch exact submit (every sentence of the batch). With merge:true, submit only the rejected sentences to fix (ids must be a subset of the batch); the rest of the block is kept as-is — use this after a rejection to avoid resending the whole batch.',
    parameters: Type.Object({
      inputMd: Type.String({ description: "Path to the source article, relative to the project root" }),
      payloadJson: Type.String({ description: 'The batch payload as a JSON string: {"<code>": {"<sentenceId>": {"text", "ack"}}}' }),
      merge: Type.Optional(Type.Boolean({ description: "Merge mode: submit only the rejected sentences to fix (ids must be a subset of the batch). Use after a rejection; default false = full-batch exact submit." })),
    }),
    async execute(_toolCallId, params, signal) {
      const p = params as { inputMd: string; payloadJson: string; merge?: boolean };
      const preErr = checkInput(p.inputMd);
      if (preErr) return result(`arbitrate_submit — pre-call check: ${preErr}`, true);
      // Pre-call check: parse the payload here so a bad one never reaches the CLI.
      let submission: unknown;
      try {
        submission = JSON.parse(p.payloadJson);
      } catch (err) {
        // Nothing was merged; the model can fix the JSON and retry.
        return result(
          `Payload is not valid JSON: ${err instanceof Error ? err.message : err}. Fix payloadJson and resubmit — nothing was merged.`,
          true,
        );
      }
      const shapeErr = checkPayloadShape(submission);
      if (shapeErr) return result(`arbitrate_submit — pre-call check: ${shapeErr}`, true);
      try {
        const fs = await import("node:fs");
        const os = await import("node:os");
        const path = await import("node:path");
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "arbitrate-")), "payload.json");
        fs.writeFileSync(file, JSON.stringify(submission, null, 2));
        const args = ["arbitrate", "submit", p.inputMd, file];
        if (p.merge) args.push("--merge");
        const r = await runCli(pi, args, signal);
        if (r.rejected) return result(r.output, true);
        const postErr = await postCheck(pi, "arbitrate_submit", args, r.output);
        if (postErr) return result(postErr, true);
        return result(r.output, false);
      } catch (err) {
        return result(`tool arbitrate_submit crashed: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    },
  });
}
