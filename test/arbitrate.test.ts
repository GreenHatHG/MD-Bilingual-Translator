import { test } from "node:test";
import assert from "node:assert/strict";
import { ackOf, validateBlock, blockDone, hasLinkSyntax } from "../src/arbitrate.js";
import type { DoubaoResult } from "../src/doubao.js";

const ref: DoubaoResult = {
  translation: "你好 ⟦0⟧ 世界。这里使用 subagents。把占位符写丢了",
  explanation: "解释：这里不是子代理，而是 subagent；占位符写丢了要补回",
};
const sentences = [
  { id: 1, text: "Hello ⟦0⟧ world. " },
  { id: 2, text: "Use subagents here. " },
];
const refs = { 1: ref, 2: ref };

test("correct submission passes validation", () => {
  const problems = validateBlock({
    code: "004",
    sentences,
    refs,
    termHits: {},
    submitted: {
      "1": { text: "你好 ⟦0⟧ 世界。", ack: ackOf(ref.translation) },
      "2": { text: "这里使用 subagents。", ack: ackOf(ref.translation) },
    },
  });
  assert.deepEqual(problems, []);
});

test("markdown link syntax in the translation is rejected", () => {
  const problems = validateBlock({
    code: "004",
    sentences: [{ id: 1, text: "See the docs here. " }],
    refs,
    termHits: {},
    submitted: {
      "1": { text: "见 [工具搜索](https://x.com) 这里。", ack: ackOf(ref.translation) },
    },
  });
  assert.ok(problems.some((p) => p.reason.includes("markdown link syntax")));
});

test("hasLinkSyntax flags only real markdown links", () => {
  assert.equal(hasLinkSyntax("见 [工具搜索](https://x.com) 这里。"), true);
  assert.equal(hasLinkSyntax("普通中文句子，没有链接。"), false);
  // 图片是合法译文内容（Doubao 参考本身含 ![图N：…](url)），不能误伤
  assert.equal(hasLinkSyntax("![图1：设计](https://x.com/a.gif)"), false);
  // 嵌套/平衡括号链接同样是链接语法，必须拦住
  assert.equal(hasLinkSyntax("查看[[]](https://x.com)。"), true);
  assert.equal(hasLinkSyntax("[a [b] c](https://x.com)"), true);
});

test("wrong ack is rejected", () => {
  const problems = validateBlock({
    code: "004", sentences, refs, termHits: {},
    submitted: { "1": { text: "你好 ⟦0⟧ 世界。", ack: "deadbeef" }, "2": { text: "这里使用 subagents。", ack: ackOf(ref.translation) } },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!.reason, /ack mismatch/);
});

test("missing or extra sentence ids are rejected", () => {
  const problems = validateBlock({
    code: "004", sentences, refs, termHits: {},
    submitted: { "1": { text: "你好 ⟦0⟧ 世界。", ack: ackOf(ref.translation) }, "3": { text: "多出来的", ack: ackOf(ref.translation) } },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!.reason, /Sentence ids mismatch/);
});

test("placeholder mismatch is rejected", () => {
  const problems = validateBlock({
    code: "004", sentences, refs, termHits: {},
    submitted: { "1": { text: "把占位符写丢了", ack: ackOf(ref.translation) }, "2": { text: "这里使用 subagents。", ack: ackOf(ref.translation) } },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!.reason, /Placeholder mismatch/);
});

test("term word dropped from translation is rejected", () => {
  const problems = validateBlock({
    code: "004", sentences, refs,
    termHits: { 2: ["subagent"] },
    submitted: { "1": { text: "你好 ⟦0⟧ 世界。", ack: ackOf(ref.translation) }, "2": { text: "这里使用子代理。", ack: ackOf(ref.translation) } },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!.reason, /terms.json word not kept/);
});

test("word invented outside the Doubao pool is rejected", () => {
  const problems = validateBlock({
    code: "004", sentences, refs, termHits: {},
    submitted: { "1": { text: "你好 ⟦0⟧ 世界。", ack: ackOf(ref.translation) }, "2": { text: "这里使用了神秘代码和 Blorptool。", ack: ackOf(ref.translation) } },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!.reason, /no source in the Doubao translation\/explanation/);
  assert.match(problems[0]!.reason, /神秘|代码|Blorptool/);
});

test("word found only in the explanation is accepted", () => {
  const ref2: DoubaoResult = { translation: "这里使用 subagents。", explanation: "说明：这里不是子代理，是 subagent" };
  const refs2 = { 1: ref, 2: ref2 };
  const problems = validateBlock({
    code: "004", sentences, refs: refs2, termHits: {},
    submitted: { "1": { text: "你好 ⟦0⟧ 世界。", ack: ackOf(ref.translation) }, "2": { text: "这里使用子代理。", ack: ackOf(ref2.translation) } },
  });
  assert.deepEqual(problems, []);
});

test("image alt text ending in a Latin word does not glue onto the URL", () => {
  // 回归：session 中 048/072 被误拒 —— 「subagents](https」去括号后粘成
  // subagentshttps，池里没有这个词。](url) 必须整体剥掉再分词。
  const ref2: DoubaoResult = { translation: "![图 3：合并 subagents](https://x.gif)", explanation: "说明：这里使用 subagents" };
  const problems = validateBlock({
    code: "072",
    sentences: [{ id: 1, text: "![Image 3: folding in subagents](https://x.gif)" }],
    refs: { 1: ref2 },
    termHits: {},
    submitted: {
      "1": { text: "![图 3：合并 subagents](https://x.gif)", ack: ackOf(ref2.translation) },
    },
  });
  assert.deepEqual(problems, []);
});

test("markdown, placeholders, punctuation, term-hit forms and source names are exempt", () => {
  // pool 故意不含这些英文词。subagents/Claude 双保险（源文也救得了），
  // 连字符词形只有 termHits 豁免能救 —— 删任一豁免本测试都必须变红。
  const ref2: DoubaoResult = { translation: "这里使用。运行。", explanation: "说明" };
  const s2 = [
    { id: 1, text: "Hello ⟦0⟧ world. " },
    { id: 2, text: "Use subagents here. " },
    { id: 3, text: "Claude runs the loop. " },
    { id: 4, text: "The orchestrator-subagent pattern works. " },
  ];
  const problems = validateBlock({
    code: "004", sentences: s2, refs: { 1: ref, 2: ref2, 3: ref2, 4: ref2 },
    termHits: { 2: ["subagents"], 4: ["orchestrator-subagent"] },
    submitted: {
      "1": { text: "**你好** ⟦0⟧ 世界。", ack: ackOf(ref.translation) },
      "2": { text: "这里使用 subagents。", ack: ackOf(ref2.translation) },
      "3": { text: "Claude 运行。", ack: ackOf(ref2.translation) },
      "4": { text: "orchestrator-subagent 运行。", ack: ackOf(ref2.translation) },
    },
  });
  assert.deepEqual(problems, []);
});

test("pure grammatical particles outside the pool are exempt", () => {
  // 池里没有「就/的/了」，但它们是纯虚词，补足通顺不算自造词。
  // 删掉 FUNCTION_WORDS 豁免本测试必须变红（变异测试）。
  const ref2: DoubaoResult = { translation: "这里使用 subagents", explanation: "说明" };
  const problems = validateBlock({
    code: "004",
    sentences: [{ id: 1, text: "Just use subagents here. " }],
    refs: { 1: ref2 },
    termHits: {},
    submitted: {
      "1": { text: "这里就使用 subagents 的了", ack: ackOf(ref2.translation) },
    },
  });
  assert.deepEqual(problems, []);
});

test("content connectives and content words are still rejected", () => {
  // 加上/并且是内容连词，各自是内容词 —— 不在虚词豁免之列，必须拒绝。
  const ref2: DoubaoResult = { translation: "这里使用 subagents", explanation: "说明" };
  const problems = validateBlock({
    code: "004",
    sentences: [{ id: 1, text: "Use subagents here. " }],
    refs: { 1: ref2 },
    termHits: {},
    submitted: {
      "1": { text: "这里使用 subagents 加上各自", ack: ackOf(ref2.translation) },
    },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!.reason, /加上/);
  assert.match(problems[0]!.reason, /各自/);
});

test("unsourced-word rejection points to pool substitution first", () => {
  const ref2: DoubaoResult = { translation: "这里使用 subagents", explanation: "说明" };
  const problems = validateBlock({
    code: "004",
    sentences: [{ id: 1, text: "Use subagents here. " }],
    refs: { 1: ref2 },
    termHits: {},
    submitted: {
      "1": { text: "这里使用神秘代码", ack: ackOf(ref2.translation) },
    },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!.reason, /pick a substitute from this sentence's refs pool/);
});

test("blockDone requires every sentence non-empty", () => {
  assert.equal(blockDone({}, "004", sentences), false);
  assert.equal(blockDone({ "004": { "1": "你好 ⟦0⟧ 世界。", "2": " " } }, "004", sentences), false);
  assert.equal(blockDone({ "004": { "1": "你好 ⟦0⟧ 世界。", "2": "好" } }, "004", sentences), true);
});

test("merge mode accepts a subset of the batch (only fixed sentences)", () => {
  const problems = validateBlock({
    code: "004", sentences, refs, termHits: {},
    exact: false,
    submitted: { "2": { text: "这里使用 subagents。", ack: ackOf(ref.translation) } },
  });
  assert.deepEqual(problems, []);
});

test("merge mode rejects a sentence id not in the block", () => {
  const problems = validateBlock({
    code: "004", sentences, refs, termHits: {},
    exact: false,
    submitted: { "9": { text: "多出来的", ack: ackOf(ref.translation) } },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!.reason, /Unknown sentence id/);
});

test("merge mode still validates each submitted sentence", () => {
  const problems = validateBlock({
    code: "004", sentences, refs, termHits: {},
    exact: false,
    submitted: { "2": { text: "这里使用 subagents。", ack: "deadbeef" } },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!.reason, /ack mismatch/);
});
