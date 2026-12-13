import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

/** split <content>, write translations (code → id → text), return sandbox dir */
function setup(content: string, translations: Record<string, Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "collect-cli-"));
  writeFileSync(join(dir, "in.md"), content);
  runCli(dir, ["split", "in.md"]);
  writeFileSync(join(dir, "translations.json"), JSON.stringify(translations, null, 2));
  return dir;
}

function outputOf(dir: string): string {
  return readFileSync(join(dir, "in.bilingual.md"), "utf8");
}

test("headings put the translation on the same line after the English", () => {
  const dir = setup(
    "# Things Change\n\nSome intro paragraph here.\n\n## Deep Dive\n\nFinal paragraph.\n",
    { "000": { "1": "世事会变" }, "002": { "1": "这里是引言段落。" }, "004": { "1": "深度探究" }, "006": { "1": "最后的段落。" } },
  );
  const r = runCli(dir, ["collect", "in.md", "translations.json"]);
  assert.equal(r.code, 0, r.stderr);
  const out = outputOf(dir);
  assert.match(out, /^# Things Change 世事会变\n/m);
  assert.match(out, /^## Deep Dive 深度探究\n/m);
  assert.doesNotMatch(out, /^## 世事会变/m);
  rmSync(dir, { recursive: true, force: true });
});

test("translations that echo the heading marker do not double it up", () => {
  const dir = setup(
    "# Things Change\n\nSome intro paragraph here.\n\n## Deep Dive\n\nFinal paragraph.\n",
    { "000": { "1": "# 世事会变" }, "002": { "1": "这里是引言段落。" }, "004": { "1": "## 深度探究 #" }, "006": { "1": "最后的段落。" } },
  );
  const r = runCli(dir, ["collect", "in.md", "translations.json"]);
  assert.equal(r.code, 0, r.stderr);
  const out = outputOf(dir);
  assert.match(out, /^# Things Change 世事会变\n/m);
  assert.match(out, /^## Deep Dive 深度探究\n/m);
  assert.doesNotMatch(out, /Change #|Dive #/);
  rmSync(dir, { recursive: true, force: true });
});

test("heading source keeps its trailing spaces so verify still passes", () => {
  const dir = setup(
    "## Trail   \n\nSome body paragraph here.\n",
    { "000": { "1": "尾随空格" }, "002": { "1": "这里是正文段落。" } },
  );
  const r = runCli(dir, ["collect", "in.md", "translations.json"]);
  assert.equal(r.code, 0, r.stderr);
  const out = outputOf(dir);
  assert.match(out, /^## Trail[ \t]+尾随空格$/m);
  assert.ok(out.includes("## Trail   "), "source heading must keep its trailing spaces byte-for-byte");
  const v = runCli(dir, ["verify", "in.md", "in.bilingual.md", "translations.json"]);
  assert.equal(v.code, 0, v.stdout + v.stderr);
  rmSync(dir, { recursive: true, force: true });
});

test("a heading translated as only markers fails instead of dropping the heading", () => {
  for (const junk of ["#", "## \n ##"]) {
    const dir = setup(
      "# Title\n\nSome body paragraph here.\n",
      { "000": { "1": junk }, "002": { "1": "这里是正文段落。" } },
    );
    const r = runCli(dir, ["collect", "in.md", "translations.json"]);
    assert.equal(r.code, 1, `translation ${JSON.stringify(junk)}: expected refusal, got exit 0\n${r.stdout}`);
    assert.match(r.stderr, /Block 000: the heading translation carries no text, only markers/);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("paragraphs and lists keep the translation as a separate block", () => {
  const dir = setup(
    "## Deep Dive\n\n- item one\n- item two\n",
    { "000": { "1": "深度探究" }, "002": { "1": "第一个条目", "2": "第二个条目" } },
  );
  const r = runCli(dir, ["collect", "in.md", "translations.json"]);
  assert.equal(r.code, 0, r.stderr);
  const out = outputOf(dir);
  assert.match(out, /^## Deep Dive 深度探究\n/m);
  assert.match(out, /^- item one\n- item two\n\n第一个条目\n第二个条目\n/m);
  rmSync(dir, { recursive: true, force: true });
});

test("setext headings fall back to a separate translation block", () => {
  const dir = setup(
    "Setext Title\n=============\n\nSome paragraph here.\n",
    { "000": { "1": "设置式标题", "2": "=" }, "002": { "1": "这里是段落。" } },
  );
  const r = runCli(dir, ["collect", "in.md", "translations.json"]);
  assert.equal(r.code, 0, r.stderr);
  const out = outputOf(dir);
  assert.match(out, /^Setext Title\n=============\n\n设置式标题\n=\n/m);
  assert.match(out, /设置式标题\n/);
  assert.doesNotMatch(out, /============= 设置式标题/);
  rmSync(dir, { recursive: true, force: true });
});
