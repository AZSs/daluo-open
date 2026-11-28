import { describe, expect, it } from 'vitest'

import { 这一条在跑, 是否收尾中, 显示态, 状态文案, type 运行快照 } from '../src/toolState.ts'

/**
 * **[AC-64] 工具显示态（`D-29`，`U-33` P1-1 修正）**：重启后会话最后一条是 `tool/intent` 无
 * `tool/result`（进程被杀在工具半路）。照 `state === 'running'` 渲染会**永远显示「进行中」**。
 *
 * 修正点：判定必须是**每调用**的。旧实现用会话级 `busy`，同一会话里历史轮悬挂的 intent 会在
 * 新一轮在跑时被复活成「进行中」（对抗审查给的反例，第一条用例就是它）。
 */
const 快照 = (p: Partial<运行快照> & { readonly 在跑调用?: readonly string[] } = {}): 运行快照 => ({
  会话在跑: p.会话在跑 ?? true,
  在跑调用: new Set(p.在跑调用 ?? []),
  ...(p.水位 === undefined ? {} : { 水位: p.水位 }),
  ...(p.阶段 === undefined ? {} : { 阶段: p.阶段 }),
})

describe('[AC-64] 进行中 vs 中断（每调用判定）', () => {
  it('★ 会话在跑，但这条是**上一轮**留下的悬挂 intent（不在集合、seq 在水位之前）⇒ 中断', () => {
    // P1-1 的原反例：第二轮正在跑（会话在跑 = true），第一轮那条旧调用**不许**跟着变「进行中」
    const s = 快照({ 会话在跑: true, 在跑调用: ['call-new'], 水位: 20 })
    expect(这一条在跑('call-old', 10, s)).toBe(false)
    expect(显示态('running', 这一条在跑('call-old', 10, s))).toBe('interrupted')
    expect(状态文案('interrupted')).toBe('中断')
  })

  it('★ 集合里有这条 ⇒ 进行中（长跑调用即便 seq 早于水位也算）', () => {
    const s = 快照({ 会话在跑: true, 在跑调用: ['call-old'], 水位: 20 })
    expect(这一条在跑('call-old', 10, s)).toBe(true)
    expect(显示态('running', true)).toBe('running')
    expect(状态文案('running')).toBe('进行中')
  })

  it('★ 轮询快照**之后**才起的调用（seq > 水位）⇒ 乐观按进行中（否则每次工具刚开始都闪「中断」）', () => {
    const s = 快照({ 会话在跑: true, 在跑调用: [], 水位: 20 })
    expect(这一条在跑('call-just-started', 21, s)).toBe(true)
  })

  it('★ 会话没在跑 ⇒ 一律不是进行中（哪怕 seq 很新：不拿"不知道"当"在跑"）', () => {
    const s = 快照({ 会话在跑: false, 在跑调用: ['call-x'], 水位: 20 })
    expect(这一条在跑('call-x', 30, s)).toBe(false)
    expect(显示态('running', false)).toBe('interrupted')
  })

  it('★ 服务端没给水位 ⇒ 不乐观放行，只认集合', () => {
    const s = 快照({ 会话在跑: true, 在跑调用: [] })
    expect(这一条在跑('call-new', 999, s)).toBe(false)
    expect(这一条在跑('call-in-set', 1, 快照({ 会话在跑: true, 在跑调用: ['call-in-set'] }))).toBe(true)
  })

  it('★ 完成 / 失败不受影响', () => {
    expect(显示态('done', false)).toBe('ok')
    expect(显示态('error', false)).toBe('err')
    expect(显示态('error', true)).toBe('err')
  })

  it('★ 文案只有四个（不许出现第五种含糊态）', () => {
    const 全 = ['ok', 'err', 'running', 'interrupted'] as const
    expect(全.map(状态文案)).toEqual(['完成', '失败', '进行中', '中断'])
  })
})


/**
 * **[AC-74] 收尾中的**服务端事实**优先**（`D-24` 第十五刀）：`/running` 的 `phase='post'`
 * 是 runner 在主循环结束后、记忆提取之前上报的事实；服务端没给（老版本）才退回启发式。
 */
describe('[AC-74] 收尾中：phase 优先、启发式兜底', () => {
  const 事实 = (over: Partial<{ 末块是助手: boolean; liveText: string; 末条正文: string; 末条工具数: number; 块内工具在跑: boolean }> = {}) => ({
    末块是助手: true,
    liveText: '',
    末条正文: '答完了',
    末条工具数: 0,
    块内工具在跑: false,
    ...over,
  })

  it('★ phase=post ⇒ 收尾中（即便启发式条件不满足也信事实）', () => {
    expect(是否收尾中(快照({ 会话在跑: true, 阶段: 'post' }), 事实({ 末条正文: '' }))).toBe(true)
  })

  it('★ 没给 phase 时退回启发式：正文已落 / 无流式 / 无工具 ⇒ 收尾中', () => {
    expect(是否收尾中(快照({ 会话在跑: true, 阶段: 'model' }), 事实())).toBe(true)
    expect(是否收尾中(快照({ 会话在跑: true, 阶段: 'model' }), 事实({ liveText: '还在写' }))).toBe(false)
    expect(是否收尾中(快照({ 会话在跑: true, 阶段: 'model' }), 事实({ 末条工具数: 1 }))).toBe(false)
    expect(是否收尾中(快照({ 会话在跑: true, 阶段: 'model' }), 事实({ 块内工具在跑: true }))).toBe(false)
  })

  it('★ 会话没在跑 ⇒ 不是收尾中（旧快照不冒充现在）', () => {
    expect(是否收尾中(快照({ 会话在跑: false, 阶段: 'model' }), 事实())).toBe(false)
  })
})
