import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { splitBlockIntoSentences } from "../src/sentence.js";

/**
 * 返回值三要素（与 pipeline 的用法对应）：
 * - sentences：送翻译的句子列表，id 从 1 起跨行连续递增
 * - lineIds：与块内行一一对应，每行是该行句子的 id 数组（空行 → 空数组），
 *   翻译后按它把每行的译文重新拼回一块
 * - restore：把 LLM 译文里的 ⟦n⟧ 占位符还原成原始内容（链接 URL 不占槽）
 */
describe("splitBlockIntoSentences", () => {
  it("单行多句：ICU 分句，句子间的空格保留在前一句尾部", () => {
    const r = splitBlockIntoSentences("One. Two. Three.");
    assert.deepEqual(
      r.sentences.map((s) => [s.id, s.text]),
      [
        [1, "One. "],
        [2, "Two. "],
        [3, "Three."],
      ],
    );
    assert.deepEqual(r.lineIds, [[1, 2, 3]]);
  });

  // 核心场景：一个真实混合块。行内代码/图片/裸 URL/列表序号在拆分前被替换
  // 为 ⟦n⟧ 占位符保护起来（防句点误切），句子文本里已还原为原文；链接文字
  // 同样已回填为可见文本（URL 丢弃）；id 跨行连续，空行在 lineIds 里是空数组。
  it("混合块拆句：占位符保护内容完整、id 跨行连续、空行行号为空", () => {
    const block = [
      "Read the [docs](https://example.com/a.b) first.", // 链接 URL 带句点，不能被误切
      "",
      "Use `npm test` and `npm run build`, then visit https://example.com/x.",
      "",
      "![logo](https://example.com/logo.png)",
      "",
      "1. First item",
      "2. Second item",
    ].join("\n");
    const r = splitBlockIntoSentences(block);
    assert.deepEqual(
      r.sentences.map((s) => [s.id, s.text]),
      [
        [1, "Read the docs first."],
        [2, "Use `npm test` and `npm run build`, then visit https://example.com/x."],
        [3, "![logo](https://example.com/logo.png)"],
        [4, "1. First item"],
        [5, "2. Second item"],
      ],
    );
    // 8 行输入 → 8 个条目；空行没有句子
    assert.deepEqual(r.lineIds, [[1], [], [2], [], [3], [], [4], [5]]);
    // restore：⟦n⟧ 按占位符在块内出现的全局顺序还原；链接不占槽，URL 已丢弃
    assert.equal(
      r.restore("译文 ⟦0⟧ 中 ⟦1⟧ 结束 ⟦2⟧ 完 ⟦3⟧"),
      "译文 `npm test` 中 `npm run build` 结束 https://example.com/x 完 ![logo](https://example.com/logo.png)",
    );
    // 越界占位符还原为空串，不抛错
    assert.equal(r.restore("⟦99⟧"), "");
  });

  it("链接：URL 拆分时丢弃，句子文本只剩纯链接文字，agent 可直接翻译", () => {
    const r = splitBlockIntoSentences("See [the docs](https://example.com/a.b) now.");
    // URL 里的句点不暴露给分句器，整行仍是一句；文字可见可译
    assert.deepEqual(r.sentences.map((s) => s.text), ["See the docs now."]);
    // 译文已是纯文字，restore 只处理代码/图片等其余占位符
    assert.equal(r.restore("见 the docs。"), "见 the docs。");
  });

  it("嵌套链接：链接文字回填后可见，内层占位符不悬空泄漏", () => {
    const r = splitBlockIntoSentences("Run [`npm test`](https://example.com) now.");
    // 内层代码占 ⟦0⟧，链接文字（含回填后的占位符）直接可见
    assert.deepEqual(r.sentences.map((s) => s.text), ["Run `npm test` now."]);
    assert.equal(r.restore("运行 `npm test`。"), "运行 `npm test`。");
  });

  it("徽章链接 [![alt](img)](url)：文字回填后保持完整一句，不被切碎", () => {
    const r = splitBlockIntoSentences("Look [![alt text](https://img.gif)](https://site.com) here.");
    // 图片占位符回填后若不重新遮蔽，原始 markdown 会被分句器切碎（回归）；
    // 重遮蔽后句子文本恢复为与普通图片行相同的完整 markdown，可直接译 alt
    assert.deepEqual(r.sentences.map((s) => s.text), ["Look ![alt text](https://img.gif) here."]);
    assert.equal(r.restore("看 ![alt 文字](https://img.gif) 这里。"), "看 ![alt 文字](https://img.gif) 这里。");
  });

  it("软换行段落：每行独立拆句，不跨行粘连", () => {
    const r = splitBlockIntoSentences("line1\nline2");
    assert.deepEqual(
      r.sentences.map((s) => [s.id, s.text]),
      [
        [1, "line1"],
        [2, "line2"],
      ],
    );
    assert.deepEqual(r.lineIds, [[1], [2]]);
  });

  it("字母序号行首标记同样受保护，整行成为一句", () => {
    const r = splitBlockIntoSentences("a. Alpha\nb. Beta");
    assert.deepEqual(
      r.sentences.map((s) => [s.id, s.text]),
      [
        [1, "a. Alpha"],
        [2, "b. Beta"],
      ],
    );
    assert.deepEqual(r.lineIds, [[1], [2]]);
  });

  // FIXME: 这块需要修复
  it("常见缩写：U.S.、e.g.、1.2.3 不被误切；Dr. 人名前缀会被切开（已知限制）", () => {
    const texts = (md: string) => splitBlockIntoSentences(md).sentences.map((s) => s.text);
    assert.deepEqual(texts("U.S. economy grew fast."), ["U.S. economy grew fast."]);
    assert.deepEqual(texts("Version 1.2.3 is out now."), ["Version 1.2.3 is out now."]);
    assert.deepEqual(texts("Compare e.g. apples. Oranges are similar."), [
      "Compare e.g. apples. ",
      "Oranges are similar.",
    ]);
    // ICU 不认识 Dr. 缩写，会拆开成独立句送翻（现状行为，先钉住）
    assert.deepEqual(texts("Dr. Smith went to Washington D.C. He was happy."), [
      "Dr. ",
      "Smith went to Washington D.C. ",
      "He was happy.",
    ]);
  });

  it("纯标点碎片合并回前一句，避免产生只有标点的句子", () => {
    // ICU 在引号内句点后切开，"..."." 一段是纯标点碎片，合并回前句
    const r = splitBlockIntoSentences('He said: "...". Then left.');
    assert.deepEqual(
      r.sentences.map((s) => [s.id, s.text]),
      [
        [1, 'He said: "...". '],
        [2, "Then left."],
      ],
    );
    assert.deepEqual(r.lineIds, [[1, 2]]);
  });

  it("空输入与空白行：不产生句子，但行结构照常反映在 lineIds", () => {
    assert.deepEqual(splitBlockIntoSentences("").sentences, []);
    assert.deepEqual(splitBlockIntoSentences("").lineIds, [[]]);
    const r = splitBlockIntoSentences("   \n\n");
    assert.deepEqual(r.sentences, []);
    assert.deepEqual(r.lineIds, [[], [], []]);
  });
});
