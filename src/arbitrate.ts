/**
 * arbitrate 步骤的纯校验逻辑（CLI 负责 I/O，这里不碰文件系统）。
 *
 * 目标：把 USING.md 里的纪律变成退出码——
 *   - 每次只提交 CLI 指定的块（ids 必须与 state 完全一致，多/少/拼错都拒绝）
 *   - ack 前缀匹配：提交里必须回显 CLI 打印的豆包参考指纹，没读参考就交不上
 *   - terms 词必须原样保留在译文中
 *   - ⟦n⟧ 占位符逐句对账
 */
import { createHash } from "node:crypto";
import type { Sentence } from "./sentence.js";
import type { DoubaoResult } from "./doubao.js";

/** Echo fingerprint length (first 8 hex of sha256 of the Doubao raw translation) */
export const ACK_LEN = 8;

/** 译文里禁止出现的 markdown 链接语法（链接文字在拆分时已回填为可译文本，URL 已丢弃）。
 *  先剥掉图片 ![alt](url) —— 图片是合法译文内容；再看是否残留 ](…) 对，
 *  连 [[]](url)、[a [b] c](url) 这类嵌套括号链接也一并拦住。 */
export function hasLinkSyntax(text: string): boolean {
  const noImages = text.replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, "");
  return /\]\([^)\n]*\)/.test(noImages);
}

const wordSeg = new Intl.Segmenter("zh", { granularity: "word" });

/** 纯语法虚词豁免：拼装时补足通顺所用的助词/副词，不算自造词。
 *  只限虚词——内容词（各自、路径）与内容连词（加上、并且）不在此列，仍然拒绝。 */
const FUNCTION_WORDS = new Set([
  "的", "了", "着", "过", "和", "与", "及", "或", "等", "被",
  "把", "对", "于", "之", "其", "这", "那", "就", "都", "也",
  "还", "已", "将", "个", "一", "些", "是", "在", "有", "为",
]);

/**
 * 用词出处校验：译文里的每个词都必须能在豆包翻译或解释里找到（子串匹配）。
 * agent 只负责拼装，不造词。豁免（出处是源文，不是豆包）：⟦n⟧ 占位符（另有
 * 对账）、markdown 标记、标点符号、termHits 强制保留的词形（含其分词碎片，
 * 覆盖复数/连字符/撇号）、源文里就有的英文数字词（人名/产品名按标准保留）。
 */
export function foreignWords(text: string, pool: string, source: string, keepForms: string[]): string[] {
  const strip = (s: string) =>
    s.replace(/\]\([^)\n]*\)/g, " ") // 链接尾巴 ](url) 整体剥掉，防止去括号后相邻词粘成假词（subagentshttps）
     .replace(/⟦\d+⟧/g, "")
     .replace(/[*_`[\]()]/g, " ");
  const lowerPool = pool.toLowerCase();
  const exempt = new Set<string>();
  for (const form of keepForms) {
    for (const { segment } of wordSeg.segment(strip(form))) {
      const w = segment.trim().toLowerCase();
      if (w && !/^[\p{P}\p{S}\s]+$/u.test(w)) exempt.add(w);
    }
  }
  const foreign: string[] = [];
  for (const { segment } of wordSeg.segment(strip(text))) {
    const word = segment.trim();
    if (!word || /^[\p{P}\p{S}\s]+$/u.test(word)) continue;
    const lower = word.toLowerCase();
    if (exempt.has(lower)) continue;
    if (FUNCTION_WORDS.has(word)) continue;
    if (lowerPool.includes(lower)) continue;
    if (/^[a-z0-9][a-z0-9'’.-]*$/i.test(word)
        && new RegExp(`(?<![\\w-])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "i").test(source)) continue;
    foreign.push(word);
  }
  return foreign;
}

export function ackOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, ACK_LEN);
}

export interface SubmittedSentence {
  text: string;
  ack: string;
}

/** 提交载荷：{ "042": { "1": { text, ack } } }（句子 id 用字符串键） */
export type Submission = Record<string, Record<string, SubmittedSentence>>;

export interface BlockCheck {
  code: string;
  sentences: Sentence[];
  refs: Record<number, DoubaoResult>;
  /** 句子 id → 该句源文命中的 terms 词形（小写） */
  termHits: Record<number, string[]>;
  submitted: Record<string, SubmittedSentence>;
  /** exact (default) = full-batch submit, ids must match the block exactly;
   *  merge = partial submit after a rejection, only the submitted ids are checked (must be a subset) */
  exact?: boolean;
}

export function validateBlock(input: BlockCheck): Array<{ sentenceId: number; reason: string }> {
  const problems: Array<{ sentenceId: number; reason: string }> = [];
  const given = input.submitted ?? {};
  const exact = input.exact ?? true;

  const want = input.sentences.map((s) => String(s.id));
  const wantSet = new Set(want);
  const got = Object.keys(given);

  if (exact) {
    // ids 必须与拆句结果完全一致
    const wantSorted = [...want].sort();
    const gotSorted = [...got].sort();
    if (wantSorted.join() !== gotSorted.join()) {
      problems.push({
        sentenceId: 0,
        reason: `Sentence ids mismatch: expected [${wantSorted.join(", ")}] got [${gotSorted.join(", ")}] (one sentence in, one sentence out — never add, drop, or merge)`,
      });
      return problems;
    }
  } else {
    // merge 模式：拒绝不属于本块的句子 id
    for (const id of got) {
      if (!wantSet.has(id)) {
        problems.push({
          sentenceId: Number(id) || 0,
          reason: `Unknown sentence id ${id} for block ${input.code} (ids must come from arbitrate next)`,
        });
      }
    }
  }

  // exact 校验全部句子；merge 只校验提交进来、且属于本块的句子
  const idsToCheck = exact ? want : got.filter((id) => wantSet.has(id));
  for (const id of idsToCheck) {
    const s = input.sentences.find((x) => String(x.id) === id);
    if (!s) continue;
    const sub = given[id];
    if (!sub?.text?.trim()) {
      problems.push({ sentenceId: s.id, reason: "Empty translation" });
      continue;
    }
    // ack 必须与该句豆包参考的指纹一致 —— 没读参考就给不出 ack
    const ref = input.refs[s.id];
    if (!ref) {
      problems.push({ sentenceId: s.id, reason: "No Doubao ref for this sentence; run doubao first" });
      continue;
    }
    if (sub.ack !== ackOf(ref.translation)) {
      problems.push({ sentenceId: s.id, reason: `ack mismatch (${sub.ack || "empty"}) — read artifacts/state.json blocks[] (match entry by code) refs.${s.id} first, then finalize` });
    }
    // terms 命中必须原样保留
    for (const hit of input.termHits[s.id] ?? []) {
      const re = new RegExp(`(?<![\\w-])${hit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "i");
      if (!re.test(sub.text)) {
        problems.push({ sentenceId: s.id, reason: `terms.json word not kept in English: ${hit}` });
      }
    }
    // 占位符对账
    const srcPh = (s.text.match(/⟦\d+⟧/g) ?? []).sort().join();
    const dstPh = (sub.text.match(/⟦\d+⟧/g) ?? []).sort().join();
    if (srcPh !== dstPh) {
      problems.push({ sentenceId: s.id, reason: `Placeholder mismatch: source ${srcPh || "none"} translation ${dstPh || "none"}` });
    }
    // 链接语法禁止出现在译文里 —— 链接文字拆分时已回填为可译文本，URL 不存在
    if (hasLinkSyntax(sub.text)) {
      problems.push({ sentenceId: s.id, reason: `translation contains markdown link syntax [text](url) — links were already flattened to plain text; just translate the text` });
    }
    // 用词出处：每个词必须出自豆包翻译或解释，agent 不得自造；termHits 词形
    // 与源文英文词豁免（出处是源文）。注意 termHits 是词形匹配（复数等变体）
    const foreign = foreignWords(
      sub.text,
      `${ref.translation}\n${ref.explanation}`,
      s.text,
      input.termHits[s.id] ?? [],
    );
    if (foreign.length > 0) {
      problems.push({
        sentenceId: s.id,
        reason: `words with no source in the Doubao translation/explanation: ${foreign.join("、")} — pick a substitute from this sentence's refs pool (translation/explanation); re-run doubao ${input.code} only if the pool genuinely lacks a needed word`,
      });
    }
  }
  return problems;
}

/** 一个块是否已全部定稿（存在且逐句非空） */
export function blockDone(translations: Record<string, Record<string, string>>, code: string, sentences: Sentence[]): boolean {
  const t = translations[code];
  if (!t) return false;
  return sentences.every((s) => t[String(s.id)]?.trim());
}
