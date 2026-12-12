import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ackOf } from "../src/arbitrate.js";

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

function runTerms(cwd: string, article: string, _list: string[]) {
  return runCli(cwd, ["terms", article, "list.json"]);
}

function sandbox(): string {
  return mkdtempSync(join(tmpdir(), "terms-cli-"));
}

test("terms exits 2 when an article term never appears in the source", () => {
  const dir = sandbox();
  writeFileSync(join(dir, "in.md"), "We use subagents here.\n");
  writeFileSync(join(dir, "list.json"), JSON.stringify(["subagent", "skill"]));
  const r = runTerms(dir, "in.md", []);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /"missing"/);
  assert.match(r.stderr, /skill/);
  rmSync(dir, { recursive: true, force: true });
});

test("terms exits 0 with a clean per-article list", () => {
  const dir = sandbox();
  writeFileSync(join(dir, "in.md"), "We use subagents here.\n");
  writeFileSync(join(dir, "list.json"), JSON.stringify(["subagent"]));
  const r = runTerms(dir, "in.md", []);
  assert.equal(r.code, 0, r.stderr);
  const saved = JSON.parse(readFileSync(join(dir, "in.artifacts/terms.json"), "utf8"));
  assert.deepEqual(saved, ["subagent"]);
  rmSync(dir, { recursive: true, force: true });
});

test("global terms.json is exempt from the missing check", () => {
  const dir = sandbox();
  writeFileSync(join(dir, "in.md"), "We use subagents here.\n");
  writeFileSync(join(dir, "terms.json"), JSON.stringify(["MCP"])); // global, not in source
  writeFileSync(join(dir, "list.json"), JSON.stringify(["subagent"]));
  const r = runTerms(dir, "in.md", []);
  assert.equal(r.code, 0, r.stderr);
  const saved = JSON.parse(readFileSync(join(dir, "in.artifacts/terms.json"), "utf8"));
  assert.deepEqual(saved, ["subagent"]); // global not merged into article list
  rmSync(dir, { recursive: true, force: true });
});

test("split preserves refs, terms, and translations for an unchanged article", () => {
  const dir = sandbox();
  writeFileSync(join(dir, "in.md"), "We use subagents here.\n");
  assert.equal(runCli(dir, ["split", "in.md"]).code, 0);
  const artifactDir = join(dir, "in.artifacts");
  const statePath = join(artifactDir, "state.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  state.blocks[0].refs = { 1: { translation: "cached", explanation: "cached" } };
  writeFileSync(statePath, JSON.stringify(state, null, 2));
  writeFileSync(join(artifactDir, "terms.json"), JSON.stringify(["subagent"]));
  writeFileSync(join(artifactDir, "translations.json"), JSON.stringify({ "000": { "1": "保留" } }));
  const before = readFileSync(statePath, "utf8");

  const r = runCli(dir, ["split", "in.md"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readFileSync(statePath, "utf8"), before);
  assert.deepEqual(JSON.parse(readFileSync(join(artifactDir, "terms.json"), "utf8")), ["subagent"]);
  assert.deepEqual(JSON.parse(readFileSync(join(artifactDir, "translations.json"), "utf8")), { "000": { "1": "保留" } });
  rmSync(dir, { recursive: true, force: true });
});

test("split refuses changed source without modifying artifacts", () => {
  const dir = sandbox();
  const input = join(dir, "in.md");
  writeFileSync(input, "We use subagents here.\n");
  assert.equal(runCli(dir, ["split", "in.md"]).code, 0);
  const artifactDir = join(dir, "in.artifacts");
  writeFileSync(join(artifactDir, "terms.json"), "[\"subagent\"]\n");
  writeFileSync(join(artifactDir, "translations.json"), "{\"000\":{\"1\":\"保留\"}}\n");
  const before = ["state.json", "terms.json", "translations.json"].map((name) => readFileSync(join(artifactDir, name), "utf8"));
  writeFileSync(input, "The source changed.\n");

  const r = runCli(dir, ["split", "in.md"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Source file changed/);
  const after = ["state.json", "terms.json", "translations.json"].map((name) => readFileSync(join(artifactDir, name), "utf8"));
  assert.deepEqual(after, before);
  rmSync(dir, { recursive: true, force: true });
});

test("same-named articles keep independent artifacts through submit, collect, and verify", () => {
  const dir = sandbox();
  for (const name of ["a", "b"]) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, "in.md"), "We use subagents here.\n");
    assert.equal(runCli(dir, ["split", `${name}/in.md`]).code, 0);
  }
  const aArtifacts = join(dir, "a/in.artifacts");
  const statePath = join(aArtifacts, "state.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  state.blocks[0].refs = { 1: { translation: "译文", explanation: "说明" } };
  writeFileSync(statePath, JSON.stringify(state, null, 2));
  writeFileSync(join(dir, "list.json"), "[]");
  assert.equal(runTerms(dir, "a/in.md", []).code, 0);
  writeFileSync(join(dir, "payload.json"), JSON.stringify({ "000": { "1": { text: "译文", ack: ackOf("译文") } } }));

  const submitted = runCli(dir, ["arbitrate", "submit", "a/in.md", "payload.json"]);
  assert.equal(submitted.code, 0, submitted.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(aArtifacts, "translations.json"), "utf8")), { "000": { "1": "译文" } });
  assert.equal(existsSync(join(dir, "b/in.artifacts/translations.json")), false);
  assert.equal(runCli(dir, ["collect", "a/in.md"]).code, 0);
  assert.equal(runCli(dir, ["verify", "a/in.md"]).code, 0);
  assert.equal(existsSync(join(dir, "a/in.bilingual.md")), true);
  rmSync(dir, { recursive: true, force: true });
});

test("terms without list file is a usage error (exit 1, die)", () => {
  const dir = sandbox();
  writeFileSync(join(dir, "in.md"), "We use subagents here.\n");
  try {
    execFileSync("npx", ["tsx", join(process.cwd(), "src/cli.ts"), "terms", "in.md"], { cwd: dir, encoding: "utf8" });
    assert.fail("expected nonzero exit");
  } catch (err) {
    const e = err as { status?: number };
    assert.equal(e.status, 1);
  }
  rmSync(dir, { recursive: true, force: true });
});
