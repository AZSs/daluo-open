import { describe, expect, it } from 'vitest'

import {
  BASELINE_REPLIES,
  cosineSimilarity,
  extractStyleFeatures,
  featureVector,
  languageShift,
  styleDrift,
  styleDriftForEvents,
  styleFingerprint,
  describeStyleDrift,
  STYLE_DIMENSIONS,
  STYLE_DRIFT_THRESHOLD,
} from '../../src/agent/style-drift.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 可计算的漂移指标（spec/agent-runner.md 演进「风格漂移」，G4-40 / H#6、H§2.3#3）。
 *
 * 缺陷对象：「输出风格/行为前后不一致」现在只能靠人感觉——无法回归、无法告警、无法做闸。
 * 参考实现 spica `src/workflow/style-fingerprint.ts`（零 LLM 特征 → 按经验上界归一化 → 1−余弦 → 超阈值出
 * `[critical][style]` note；并**明确不存高频词**：跨章词表不稳）。
 *
 * 本仓把它落到**编码 agent 的回复形态**上（不是小说文风）：代码占比 / 列表占比 / 标题占比 /
 * 行内代码占比 / 句长 / 段长 / 短句比 / 中英比。
 */

const 中文 = '这是一段普通的说明文字。它由若干句子组成，长度中等，没有代码块也没有列表。'.repeat(3)
const 带代码 = [
  '先看结论：改 `to-llm.ts` 的那一处。',
  '',
  '```ts',
  'const x = 1',
  'function f() { return x }',
  '```',
  '',
  '- 要点一',
  '- 要点二',
].join('\n')

describe('extractStyleFeatures / featureVector（零 LLM 纯函数）', () => {
  it('句子与段落统计：句长、短句比、段长', () => {
    const f = extractStyleFeatures('短。这是一句比较长的句子，用来把平均句长拉上去一些。')
    expect(f.avgSentenceLen).toBeGreaterThan(0)
    expect(f.shortSentenceRatio).toBeGreaterThan(0)
    expect(f.avgParagraphLen).toBeGreaterThan(0)
  })

  it('★ 代码占比 / 行内代码 / 列表 / 标题：编码 agent 才是真正会漂的几维', () => {
    const 代码 = extractStyleFeatures(带代码)
    const 纯文字 = extractStyleFeatures(中文)
    expect(代码.codeFenceRatio).toBeGreaterThan(0)
    expect(代码.inlineCodeRatio).toBeGreaterThan(0)
    expect(代码.bulletRatio).toBeGreaterThan(0)
    expect(纯文字.codeFenceRatio).toBe(0)
    expect(纯文字.bulletRatio).toBe(0)
    expect(extractStyleFeatures('# 标题\n正文').headingRatio).toBeGreaterThan(0)
  })

  it('空文本不崩（各维给 0，不产生 NaN）', () => {
    const v = featureVector(extractStyleFeatures(''))
    expect(v.every((x) => Number.isFinite(x))).toBe(true)
    expect(v.every((x) => x === 0)).toBe(true)
  })

  it('★ 归一化的理由（各维量纲差异）：每维都落在 0–1 附近，没有哪一维靠绝对大小压过其它维', () => {
    const v = featureVector(extractStyleFeatures(带代码))
    expect(v.every((x) => x >= 0 && x <= 1.2), `向量应各维可比：${JSON.stringify(v)}`).toBe(true)
  })

  it('★ 不存高频词（跨会话词表不稳）：指纹只由形态维数值构成，不含任何词表字段', () => {
    const fp = styleFingerprint([中文, 带代码])
    expect(fp.vector).toHaveLength(STYLE_DIMENSIONS)
    expect(JSON.stringify(fp)).not.toContain('说明文字')
  })

  it('★ 语言维**不进漂移向量**（自审修正：原先它与形态混在一个数里）', () => {
    const 中 = '这是一句中文说明，形态与英文版一致。'
    const 英 = 'This is an English sentence with the same shape.'
    expect(styleFingerprint([中]).vector, '向量里没有语言那一维').toHaveLength(STYLE_DIMENSIONS)
    // **诚实的边界**：换语言仍会通过句长/段长维部分反映（英文按字符计天然比中文长）——
    // 所以语言由 `languageShift` **单列点名**（见读侧那条判据），读者不必猜「这 0.7 是什么」。
    expect(languageShift(styleFingerprint([中]), styleFingerprint([英]))).toBeGreaterThan(0.5)
  })

  it('★ 语言切换**单独报**（`languageShift`），不混进形态漂移', () => {
    const 中 = '这是一句中文说明，形态与英文版一致。'
    const 英 = 'This is an English sentence with the same shape.'
    expect(languageShift(styleFingerprint([中]), styleFingerprint([英]))).toBeGreaterThan(0.5)
  })
})

describe('cosineSimilarity / styleDrift', () => {
  it('余弦：同向量 = 1，正交 = 0，零向量 = 0（防 NaN）', () => {
    expect(cosineSimilarity([1, 2], [1, 2])).toBeCloseTo(1)
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0)
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0)
  })

  it('漂移度 = 1 − 余弦（0 = 完全一致；越大越漂）', () => {
    const 甲 = styleFingerprint([中文])
    expect(styleDrift(甲, 甲)).toBeCloseTo(0, 5)
    expect(styleDrift(甲, styleFingerprint([带代码]))).toBeGreaterThan(0)
  })

  it('★ 否例：刻意改变风格 ⇒ 漂移度**必须越过阈值**（0.25）', () => {
    const 基线 = styleFingerprint([中文, 中文, 中文])
    const 变了 = styleFingerprint([带代码, 带代码, 带代码])
    const d = styleDrift(基线, 变了)
    expect(d).toBeGreaterThan(STYLE_DRIFT_THRESHOLD)
    expect(describeStyleDrift(d)).toContain('[critical][style]')
  })

  it('★ 阈值可配（不是写死的魔法数）', () => {
    const 甲 = styleFingerprint([中文])
    const 乙 = styleFingerprint([带代码])
    const d = styleDrift(甲, 乙)
    expect(describeStyleDrift(d, { threshold: 999 }), '阈值调高 ⇒ 不报').toBeUndefined()
    expect(describeStyleDrift(d, { threshold: 0 })).toContain('[critical][style]')
  })

  it('没漂到阈值 ⇒ 不产 note（正常波动不该报警）', () => {
    const 甲 = styleFingerprint([中文, 中文])
    expect(describeStyleDrift(styleDrift(甲, 甲))).toBeUndefined()
  })
})

describe('styleDriftForEvents（从会话日志读：给人看的出口）', () => {
  const 回复 = (seq: number, text: string): SessionEvent => ({
    sessionId: 's1', seq, ts: '2026-09-22T00:00:00.000Z', type: 'message/assistant', content: [{ type: 'text', text }],
  })

  it('★ 前半段当基线、后半段当现状 ⇒ 风格突变被报出来（含 note）', () => {
    const events = [
      ...Array.from({ length: 5 }, (_, i) => 回复(i + 1, 中文)),
      ...Array.from({ length: 5 }, (_, i) => 回复(6 + i, 带代码)),
    ]
    const r = styleDriftForEvents(events)
    expect(r).toBeDefined()
    expect(r!.drift).toBeGreaterThan(STYLE_DRIFT_THRESHOLD)
    expect(r!.note).toContain('[critical][style]')
    expect(r!.baselineReplies).toBe(BASELINE_REPLIES)
    expect(r!.currentReplies).toBe(BASELINE_REPLIES)
  })

  it('样本太少（< 2×基线条数）⇒ 不报（别拿两句话当风格）', () => {
    expect(styleDriftForEvents([回复(1, 中文), 回复(2, 带代码)])).toBeUndefined()
    expect(styleDriftForEvents([])).toBeUndefined()
  })

  it('★ 中段变过、最后 N 条又回到基线风格 ⇒ **不报**（「固定首 N vs 最后 N」比「前后各半」强的地方）', () => {
    const events = [
      ...Array.from({ length: 5 }, (_, i) => 回复(i + 1, 中文)), // 基线：散文
      ...Array.from({ length: 4 }, (_, i) => 回复(6 + i, 带代码)), // 中段：密集代码
      ...Array.from({ length: 5 }, (_, i) => 回复(10 + i, 中文)), // 又回散文
    ]
    const r = styleDriftForEvents(events)!
    expect(r.drift).toBeLessThan(STYLE_DRIFT_THRESHOLD)
    expect(r.note).toBeUndefined()
  })

  it('风格稳定 ⇒ 不报（漂移 0）', () => {
    const events = Array.from({ length: 10 }, (_, i) => 回复(i + 1, 中文))
    const r = styleDriftForEvents(events)!
    expect(r.drift).toBeCloseTo(0, 5)
    expect(r.note).toBeUndefined()
  })

  /**
   * 2026-10-23：**把「固定首 N」这条钉住**（此前是 0 红变异）。
   *
   * `spec/agent-runner.md` 自审修正之二把基线从「前后各半」改成「固定首 N」，但**没有一个判据能区分它们**：
   * 上面三条读侧判据的会话都只有 2N 条回复，这时「前后各半」与「首 N/末 N」是同一份切片 ⇒
   * M-BE（退回前后各半）跑下来 0 红，spec 里如实记了这件事。会话一长两者就分开了：
   * 20 条回复时，「首 5 条」是**纯粹**的基线，而「前 10 条」已经被后来的风格稀释了一半。
   * 判据不比阈值比**数值**（与纯函数算出的同一对数比），所以稀释会精确地把它顶红。
   */
  it('★ 基线是**纯粹的前 N 条**，会话再长也不被稀释（钉住「固定首 N」而不是「前后各半」）', () => {
    const 散文N条 = Array.from({ length: BASELINE_REPLIES }, () => 中文)
    const 代码N条 = Array.from({ length: BASELINE_REPLIES }, () => 带代码)
    const events = [
      ...散文N条.map((t, i) => 回复(i + 1, t)),
      ...Array.from({ length: BASELINE_REPLIES * 3 }, (_, i) => 回复(BASELINE_REPLIES + i + 1, 带代码)),
    ]
    const r = styleDriftForEvents(events)!
    const 该是 = styleDrift(styleFingerprint(散文N条), styleFingerprint(代码N条))
    expect(该是, '前提：纯散文 vs 纯代码确实漂（否则这条判据没有分辨力）').toBeGreaterThan(STYLE_DRIFT_THRESHOLD)
    expect(r.drift, '基线被稀释 ⇒ 这个数会变小').toBeCloseTo(该是, 6)
    expect(r.baselineReplies).toBe(BASELINE_REPLIES)
  })

  it('★ 语言切换：形态没变也要**单独说清**（不是风格漂移，别让读者去查代码）', () => {
    const 英文 = 'This is an English sentence with exactly the same shape as before.'
    const events = [
      ...Array.from({ length: 5 }, (_, i) => 回复(i + 1, 中文)),
      ...Array.from({ length: 5 }, (_, i) => 回复(6 + i, 英文)),
    ]
    const r = styleDriftForEvents(events)!
    expect(r.languageShift).toBeGreaterThan(0.5)
    expect(r.note ?? '', '形态漂移不报时，语言变了要单独提示').toContain('语言')
  })
})

describe('自审修正：代码块内容不污染行级形态维', () => {
  it('★ 代码块里的 `# 注释` / `- npm i` **不算**标题行与列表行（同一批字符不该在两处各说一次）', () => {
    const 带代码注释 = ['说明一句。', '', '```bash', '# 这是注释不是标题', '- npm i', '- npm test', '```'].join('\n')
    const f = extractStyleFeatures(带代码注释)
    expect(f.codeFenceRatio, '代码占比照样算').toBeGreaterThan(0)
    expect(f.headingRatio, '代码块里的 # 不是标题').toBe(0)
    expect(f.bulletRatio, '代码块里的 - 不是列表').toBe(0)
  })
})
