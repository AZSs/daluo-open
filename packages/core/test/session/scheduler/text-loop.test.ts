import { describe, expect, it } from 'vitest'

import { detectTextLoop, extractTextRuns, type FoldedTextRun } from '../../../src/session/scheduler/steps/text-loop.ts'
import type { SessionMessage } from '../../../src/session/fold.ts'

/** textLoop 检测纯函数（spec/scheduler.md 决策 4：不靠真 LLM，读 fold 态判重复）。 */

const user = (content: string): SessionMessage => ({ role: 'user', content })
/** `fold` 对 `context/injected` 的投影：role 仍是 user，只多一个 `source` 标记。 */
const 上下文块 = (content: string): SessionMessage => ({ role: 'user', content, source: 'context' })
const assistant = (text: string): SessionMessage => ({ role: 'assistant', content: [{ type: 'text', text }] })

describe('detectTextLoop', () => {
  it('重复同一段文本 → 命中（triggerCount=3）', () => {
    const runs: FoldedTextRun[] = [
      { text: '我觉得可以先写一个工具', step: 1 },
      { text: '我觉得可以先写一个工具', step: 2 },
      { text: '我觉得可以先写一个工具', step: 3 },
    ]
    expect(detectTextLoop(runs, 3)).toBe(true)
  })

  it('文本各异 → 未命中', () => {
    const runs: FoldedTextRun[] = [
      { text: '第一步', step: 1 },
      { text: '第二步', step: 2 },
      { text: '第三步', step: 3 },
    ]
    expect(detectTextLoop(runs, 3)).toBe(false)
  })

  it('不足 triggerCount 条 → 未命中（不能太早误报）', () => {
    const runs: FoldedTextRun[] = [
      { text: '同一个', step: 1 },
      { text: '同一个', step: 2 },
    ]
    expect(detectTextLoop(runs, 3)).toBe(false)
  })

  it('尾部重复但更早出现过不同文本 → 命中（连续最近 N 条）', () => {
    const runs: FoldedTextRun[] = [
      { text: '开头不同', step: 1 },
      { text: '死循环了', step: 2 },
      { text: '死循环了', step: 3 },
      { text: '死循环了', step: 4 },
    ]
    expect(detectTextLoop(runs, 3)).toBe(true)
  })

  it('triggerCount < 2 → 恒未命中（1 无循环语义）', () => {
    const runs: FoldedTextRun[] = [{ text: '只有一条', step: 1 }]
    expect(detectTextLoop(runs, 1)).toBe(false)
    expect(detectTextLoop(runs, 0)).toBe(false)
  })

  it('runs 为空 → 未命中（不崩溃）', () => {
    expect(detectTextLoop([], 3)).toBe(false)
  })
})

/**
 * 回合边界（`extractTextRuns`）——2026-09-14 接真实主链时补。
 * 这是原「跨轮比较会误伤」顾虑的**真实条件**：只数当前回合，才是误伤的反面。
 */
describe('extractTextRuns 的回合边界', () => {
  it('★ 用户把同一问题问两遍、答复逐字相同 → 只取当前回合，不误判循环', () => {
    const messages: SessionMessage[] = [
      user('这个函数做什么？'),
      assistant('它把输入排序。'),
      user('这个函数做什么？'),
      assistant('它把输入排序。'),
    ]
    const runs = extractTextRuns(messages)
    expect(runs).toHaveLength(1) // 只当前回合那一条
    expect(detectTextLoop(runs, 3)).toBe(false)
  })

  it('★ [system 纠正] 不算新回合 → 纠正链上的连续重复照样命中', () => {
    const messages: SessionMessage[] = [
      user('把这个功能做完'),
      assistant('已经完成了。'),
      user('[system 纠正] 你改过文件却没有显式声明完成'),
      assistant('已经完成了。'),
      user('[system 纠正] 你改过文件，但之后没有成功通过的验证命令'),
      assistant('已经完成了。'),
    ]
    const runs = extractTextRuns(messages)
    expect(runs).toHaveLength(3) // 三段都在同一回合内（纠正不开新回合）
    expect(detectTextLoop(runs, 3)).toBe(true)
  })

  it('真实用户消息开新回合 → 回合内不足阈值则不命中', () => {
    const messages: SessionMessage[] = [
      user('先看第一个'),
      assistant('同一句话'),
      user('再看第二个'),
      assistant('同一句话'),
    ]
    const runs = extractTextRuns(messages)
    expect(runs).toHaveLength(1)
    expect(detectTextLoop(runs, 3)).toBe(false)
  })

  it('★ 上下文块不隔断回合：块夹在中间时，块之前的重复还数得到', () => {
    // 自动召回在**同一轮中间**注入记忆时，块就落在 assistant 段之间（`fold` 把它投影成 role:'user'）。
    // 把它当「用户开了新回合」⇒ 回合窗口被截到块之后 ⇒ 只剩 2 段，triggerCount=3 永远不命中。
    const messages: SessionMessage[] = [
      user('把这个功能做完'),
      assistant('已经完成了。'),
      上下文块('当前日期：2026-11-11；本机技能：…'),
      assistant('已经完成了。'),
      assistant('已经完成了。'),
    ]
    const runs = extractTextRuns(messages)
    expect(runs).toHaveLength(3)
    expect(detectTextLoop(runs, 3), '召回注入不该把循环检测弄哑').toBe(true)
  })

  it('空文本段不进 runs（只有 tool-call 的 assistant 消息）', () => {
    const messages: SessionMessage[] = [
      user('做点什么'),
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: {} }] },
    ]
    expect(extractTextRuns(messages)).toHaveLength(0)
  })
})
