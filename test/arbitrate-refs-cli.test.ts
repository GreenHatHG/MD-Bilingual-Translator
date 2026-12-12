import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Run cli.ts in a sandbox cwd (repo copied npx tsx invocation). */
function runCli(cwd: string, args: string[]): { code: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync("npx", ["tsx", join(process.cwd(), "src/cli.ts"), ...args], {
      cwd,
      encoding: "utf8",
      timeout: 60_000,
    });
    return { code: 0, stdout, stderr: "" };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { code: e.status ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

function sandbox(): string {
  return mkdtempSync(join(tmpdir(), "arbitrate-refs-"));
}

/** split a two-paragraph input, optionally inject fake Doubao refs into every
 * translatable block; returns the translatable block codes. */
function sandboxSplitted(dir: string, withRefs: boolean): string[] {
  writeFileSync(join(dir, "in.md"), "First sentence here.\n\nSecond paragraph here.\n");
  execFileSync("npx", ["tsx", join(process.cwd(), "src/cli.ts"), "split", "in.md"], { cwd: dir, encoding: "utf8", timeout: 60_000 });
  const statePath = join(dir, "in.artifacts/state.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  const codes = state.blocks.filter((b: { sentences?: unknown[] }) => b.sentences?.length).map((b: { code: string }) => b.code);
  if (withRefs) {
    for (const b of state.blocks) {
      if (!b.sentences?.length) continue;
      b.refs = {};
      for (const s of b.sentences) b.refs[s.id] = { translation: `T:${s.text}`, explanation: `E:${s.text}` };
    }
    writeFileSync(statePath, JSON.stringify(state, null, 2));
  }
  return codes;
}

test("arbitrate refs prints source + translation + explanation per sentence", () => {
  const dir = sandbox();
  const codes = sandboxSplitted(dir, true);
  const code = codes[0];
  assert.ok(code);
  const r = runCli(dir, ["arbitrate", "refs", "in.md", code]);
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.blocks.length, 1);
  const sent = out.blocks[0].sentences[0];
  assert.ok(sent.text.length > 0);
  assert.match(sent.explanation, /^E:/);
  assert.match(sent.translation, /^T:/);
  // explanation must come before translation: read the meaning first, literal wording second
  const keys = Object.keys(sent);
  assert.ok(keys.indexOf("explanation") < keys.indexOf("translation"), `explanation must precede translation, got [${keys.join(", ")}]`);
  rmSync(dir, { recursive: true, force: true });
});

test("arbitrate refs returns known blocks and lists unknown codes in missing", () => {
  const dir = sandbox();
  const codes = sandboxSplitted(dir, true);
  const code = codes[0];
  assert.ok(code);
  const r = runCli(dir, ["arbitrate", "refs", "in.md", code, "999"]);
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.missing, ["999"]);
  assert.equal(out.blocks.length, 1);
  assert.equal(out.blocks[0].code, code);
  rmSync(dir, { recursive: true, force: true });
});

test("arbitrate refs exits 2 when every code is unknown", () => {
  const dir = sandbox();
  sandboxSplitted(dir, true);
  const r = runCli(dir, ["arbitrate", "refs", "in.md", "777"]);
  assert.equal(r.code, 2);
  const err = JSON.parse(r.stderr);
  assert.equal(err.ok, false);
  assert.deepEqual(err.missing, ["777"]);
  rmSync(dir, { recursive: true, force: true });
});

test("arbitrate refs reports sentence ids that have no Doubao ref yet", () => {
  const dir = sandbox();
  const codes = sandboxSplitted(dir, false); // split only, no refs
  const code = codes[0];
  assert.ok(code);
  const r = runCli(dir, ["arbitrate", "refs", "in.md", code]);
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.blocks[0].sentences.length, 0);
  assert.ok(out.blocks[0].missingRefs.length > 0);
  rmSync(dir, { recursive: true, force: true });
});

test("arbitrate refs without codes is a usage error (exit 1)", () => {
  const dir = sandbox();
  writeFileSync(join(dir, "in.md"), "First sentence here.\n");
  const r = runCli(dir, ["arbitrate", "refs", "in.md"]);
  assert.equal(r.code, 1);
  rmSync(dir, { recursive: true, force: true });
});
