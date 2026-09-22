/**
 * 风格漂移的可计算指标（spec/agent-runner.md 演进「风格漂移」，G4-40 / H#6、H§2.3#3）。
 *
 * **缺陷对象**：「输出风格/行为前后不一致」现在只能靠人感觉——无法回归、无法告警、无法做闸。
 *
 * **参考实现**：spica `src/workflow/style-fingerprint.ts`——**零 LLM** 特征提取 → 按经验上界归一化 →
 * 漂移度 = `1 − 余弦相似度` → 超阈值产 `[critical][style]` note；并**明确不存高频词**
 * （跨章词表不稳：这一条同样适用于跨会话的我们）。
 *
 * **本仓落到「编码 agent 的回复形态」上**（不是小说文风）：真正会漂的是**形态**而不是辞藻——
 * 代码占比、列表占比、标题占比、行内代码占比、句长、段长、短句比、中英比。
 * 这八维都能从文本零成本算出来，且**不依赖任何词表**（不存高频词）。
 */
import type { SessionEvent } from '../session/event/schema.ts'

/** 单条回复的风格特征（**未归一化**的原始量；归一化在 `featureVector`）。 */
export interface StyleFeatures {
  /** 平均句长（非空白字符数；句界 = 。！？!?；; 与换行）。 */
  avgSentenceLen: number
  /** 短句占比（< 20 非空白字符）。 */
  shortSentenceRatio: number
  /** 平均段长（非空白字符数；段 = 空行分隔的块）。 */
  avgParagraphLen: number
  /** ``` 代码块内字符 / 总字符（**编码 agent 的核心形态维**）。 */
  codeFenceRatio: number
  /** `` `x` `` 行内代码字符 / 总字符。 */
  inlineCodeRatio: number
  /** 列表行（`-`/`*`/`1.`）占比。 */
  bulletRatio: number
  /** 标题行（`#`）占比。 */
  headingRatio: number
  /** 拉丁字母+数字 / 非空白字符（中英混排度）。 */
  latinRatio: number
}

/** 特征的**经验上界**（归一化分母）。
 *
 * **为什么要归一化**：各维量纲差得远——句长 ~40、比例 ~0.9、拉丁比 ~0.3。不归一化就只有
 * 「数值大的维」在余弦里说话（句长会淹没所有比例维），漂移度会变成「句长变化度」的别名。
 * 按上界压到 0–1 附近后，每维贡献可比；上界取「本仓真见过的偏大值」，超界不截断（让极端形态照样有信号）。
 */
export const NORM_AVG_SENTENCE = 60
export const NORM_AVG_PARAGRAPH = 400

/** 非空白字符数（中英混排下比 `length` 稳）。 */
function nonSpaceLen(text: string): number {
  return text.replace(/\s/g, '').length
}

/** 抽一条回复的风格特征（纯函数；空文本各维给 0，不产生 NaN）。 */
export function extractStyleFeatures(text: string): StyleFeatures {
  const total = nonSpaceLen(text)
  if (total === 0) {
    return {
      avgSentenceLen: 0, shortSentenceRatio: 0, avgParagraphLen: 0,
      codeFenceRatio: 0, inlineCodeRatio: 0, bulletRatio: 0, headingRatio: 0, latinRatio: 0,
    }
  }
  const 去代码 = text.replace(/```[\s\S]*?```/g, (m) => ' '.repeat(m.length))
  const 代码字符 = [...text.matchAll(/```[\s\S]*?```/g)].reduce((n, m) => n + nonSpaceLen(m[0].replace(/```/g, '')), 0)
  const 行内字符 = [...去代码.replace(/```[\s\S]*?```/g, '').matchAll(/`[^`\n]+`/g)].reduce((n, m) => n + nonSpaceLen(m[0].replace(/`/g, '')), 0)
  const 句子 = text.split(/[。！？!?；;\n]/).map((s) => s.trim()).filter((s) => s !== '')
  const 句长 = 句子.map(nonSpaceLen)
  const avgSentenceLen = 句长.length > 0 ? 句长.reduce((a, b) => a + b, 0) / 句长.length : 0
  const shortSentenceRatio = 句长.length > 0 ? 句长.filter((n) => n < 20).length / 句长.length : 0

  const 段 = text.split(/\n{2,}/).map((p) => p.trim()).filter((p) => p !== '')
  const avgParagraphLen = 段.length > 0 ? 段.reduce((a, p) => a + nonSpaceLen(p), 0) / 段.length : 0

  // **行级统计走「去代码」文本**（自审修正）：代码块里的 `# 注释`/`- npm i` 曾被算成标题行/列表行，
  // 而「代码占比」这一维已经单独统计代码块——同一批字符不该在两处各说一次。
  const 全部行 = 去代码.split('\n').filter((l) => l.trim() !== '')
  const bulletRatio = 全部行.length > 0 ? 全部行.filter((l) => /^\s*([-*+]|\d+\.)\s/.test(l)).length / 全部行.length : 0
  const headingRatio = 全部行.length > 0 ? 全部行.filter((l) => /^\s*#{1,6}\s/.test(l)).length / 全部行.length : 0
  const latinRatio = (text.match(/[A-Za-z0-9]/g) ?? []).length / total

  return {
    avgSentenceLen, shortSentenceRatio, avgParagraphLen,
    codeFenceRatio: Math.min(代码字符 / total, 1),
    inlineCodeRatio: Math.min(行内字符 / total, 1),
    bulletRatio, headingRatio, latinRatio,
  }
}

/**
 * 漂移向量维数（**形态维**，判据按它断言）。
 *
 * **语言维不在这里**（2026-09-22 自审修正）：`latinRatio` 曾混进这个向量，于是「中文→英文」被判成
 * 0.830 的「风格漂移」——那是**换语言**（一个更强的、性质不同的事实），不是「形态漂了」。
 * 两者混在一个数里，读者既不知道发生了什么、也没法分别设阈值。现在语言由 `languageShift` **单列报**。
 */
export const STYLE_DIMENSIONS = 7

/** 特征 → 7 维归一化向量（判据：每维落在 0–1 附近，各维可比）。 */
export function featureVector(f: StyleFeatures): number[] {
  return [
    f.avgSentenceLen / NORM_AVG_SENTENCE,
    f.shortSentenceRatio,
    f.avgParagraphLen / NORM_AVG_PARAGRAPH,
    f.codeFenceRatio,
    f.inlineCodeRatio,
    f.bulletRatio,
    f.headingRatio,
  ]
}

/** 基线条数（**固定首 N 条**）与现状条数（**最后 N 条**）。 */
export const BASELINE_REPLIES = 5

/** 语言占比变化（`latinRatio` 之差，0–1）：> `LANGUAGE_SHIFT_MIN` 时单独提示。 */
export const LANGUAGE_SHIFT_MIN = 0.3

/** 两个指纹的**语言占比差**（形态维不含它 ⇒ 这是唯一会说「换语言了」的地方）。 */
export function languageShift(baseline: StyleFingerprint, current: StyleFingerprint): number {
  return Math.abs((baseline.latinRatio ?? 0) - (current.latinRatio ?? 0))
}

/** 余弦相似度（零向量 → 0，防 NaN）。 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  let dot = 0
  let na = 0
  let nb = 0
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i += 1) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    dot += x * y
    na += x * x
    nb += y * y
  }
  if (na === 0 || nb === 0) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

export interface StyleFingerprint {
  /** 这一批回复的**平均**形态向量（基线或现状）。 */
  vector: number[]
  replies: number
  /** 平均中英比——**不进向量**，只供 `languageShift` 单列报（见 `STYLE_DIMENSIONS` 的注释）。 */
  latinRatio: number
}

/** 一批回复 → 指纹（各维取均值；**不存词表**——见文件头「不存高频词」）。 */
export function styleFingerprint(texts: readonly string[]): StyleFingerprint {
  const 有效 = texts.filter((t) => t.trim() !== '')
  if (有效.length === 0) return { vector: featureVector(extractStyleFeatures('')), replies: 0, latinRatio: 0 }
  const 特征 = 有效.map((t) => extractStyleFeatures(t))
  const 向量 = 特征.map(featureVector)
  const dims = 向量[0]!.length
  const vector = Array.from({ length: dims }, (_, i) => 向量.reduce((sum, v) => sum + (v[i] ?? 0), 0) / 向量.length)
  const latinRatio = 特征.reduce((sum, f) => sum + f.latinRatio, 0) / 特征.length
  return { vector, replies: 有效.length, latinRatio }
}

/** 漂移度 = `1 − 余弦`（0 = 完全一致；越大越漂）。 */
export function styleDrift(baseline: StyleFingerprint, current: StyleFingerprint): number {
  return 1 - cosineSimilarity(baseline.vector, current.vector)
}

/** 漂移阈值（可配；缺省 0.25 照参考实现）。 */
export const STYLE_DRIFT_THRESHOLD = 0.25

/** 超阈值 ⇒ `[critical][style]` note；没超 ⇒ `undefined`（正常波动不报警）。 */
export function describeStyleDrift(drift: number, opts: { threshold?: number } = {}): string | undefined {
  const 阈值 = opts.threshold ?? STYLE_DRIFT_THRESHOLD
  if (!(drift > 阈值)) return undefined
  return `[critical][style] 回复形态漂移 ${drift.toFixed(3)} > 阈值 ${阈值}：代码占比/列表/句长等形态维与前期基线明显不同——检查是不是换了行为模式（或提示词/上下文变了）。`
}

/** 读侧：从**会话日志**取 assistant 文本，前一半当基线、后一半当现状。 */
export function styleDriftForEvents(
  events: readonly SessionEvent[],
  opts: { threshold?: number; baselineReplies?: number } = {},
): { drift: number; note?: string; languageShift?: number; baselineReplies: number; currentReplies: number } | undefined {
  const 文本 = events
    .filter((e): e is Extract<SessionEvent, { type: 'message/assistant' }> => e.type === 'message/assistant')
    .flatMap((e) => e.content.filter((p) => p.type === 'text').map((p) => (p.type === 'text' ? p.text : '')))
    .filter((t) => t.trim() !== '')
  const N = opts.baselineReplies ?? BASELINE_REPLIES
  if (文本.length < N * 2) return undefined
  // **基线 = 固定首 N 条，现状 = 最后 N 条**（自审修正：原先「前后各半」会把「早期计划 / 后期执行」
  // 这类**阶段结构**当成风格漂移，而且中段变过又变回也会误报）。取首尾固定窗口后，中段波动不影响判定。
  const 基线 = styleFingerprint(文本.slice(0, N))
  const 现状 = styleFingerprint(文本.slice(-N))
  const drift = styleDrift(基线, 现状)
  const shift = languageShift(基线, 现状)
  const note = describeStyleDrift(drift, opts)
  const 语言提示 =
    shift > LANGUAGE_SHIFT_MIN
      ? `[style] 语言占比变化大（${基线.latinRatio.toFixed(2)} → ${现状.latinRatio.toFixed(2)}）：这是**换语言**，不是形态漂移——形态维（代码占比/列表/句长…）另算，漂移度 ${drift.toFixed(3)}。`
      : undefined
  const 合并 = [note, 语言提示].filter((x): x is string => x !== undefined).join('\n')
  return {
    drift,
    baselineReplies: 基线.replies,
    currentReplies: 现状.replies,
    ...(shift === 0 ? {} : { languageShift: shift }),
    ...(合并 === '' ? {} : { note: 合并 }),
  }
}
