/**
 * 输入队列（刀60）：`spec/tui.md` 刀60 条。
 *
 * 钉住的是**规则**（FIFO、上限、满了不丢、队空不画），不是接线——接线的真假由真 pty e2e
 * （`tui-interactive-e2e.test.ts` 的「忙时回车排队」那条）在真终端里验：屏上要有那一行、
 * 本轮结束之后第二句**真的到了模型**（事实取自 mock 记下的请求体）。
 */
import { describe, expect, it } from 'vitest'

import { MAX_QUEUE, dequeue, emptyQueue, enqueue, queueLine, type QueueState } from '../src/tui/queue.ts'
import { displayWidth } from '../src/tui/text-width.ts'

/** 攒若干条（从空队列开始）。 */
const 攒 = (...句: string[]): QueueState => 句.reduce<QueueState>((q, t) => enqueue(q, t).queue, emptyQueue)

describe('输入队列：FIFO 与上限', () => {
  it('★ 先进先出：出队拿的是最早那条，且**不修改**原队列对象', () => {
    const q = 攒('第一句', '第二句')
    const r = dequeue(q)
    expect(r.next, '先排的先发').toBe('第一句')
    expect(r.queue.items).toEqual(['第二句'])
    expect(q.items, '入队/出队都不改原对象（否则 React 看不见变化）').toEqual(['第一句', '第二句'])
  })

  it('★ 队空出队 ⇒ 没有下一条（调用方据此停止发车，不该拿空串当一条消息）', () => {
    expect(dequeue(emptyQueue).next).toBeUndefined()
    expect(dequeue(emptyQueue).queue.items).toEqual([])
  })

  it('★ 空白句不入队（"按了回车但什么都没打" 不该占一个位置）', () => {
    const r = enqueue(emptyQueue, '   \n  ')
    expect(r.queue.items).toEqual([])
  })

  it('★ 满了如实说 `full`，且**老的一条都不丢**（宁可拒新的，也不静默丢已经答应过的）', () => {
    const 满 = 攒(...Array.from({ length: MAX_QUEUE }, (_, i) => `第 ${i + 1} 句`))
    const r = enqueue(满, '多出来的一句')
    expect(r.kind).toBe('full')
    expect(r.queue.items).toHaveLength(MAX_QUEUE)
    expect(r.queue.items[0]).toBe('第 1 句')
    expect(r.queue.items.at(-1)).toBe(`第 ${MAX_QUEUE} 句`)
  })

  it('入队返回的名次从 1 起（回执要说「你是第几条」，不是下标）', () => {
    const r = enqueue(攒('第一句'), '第二句')
    expect(r.kind === 'queued' ? r.position : -1).toBe(2)
  })
})

describe('队列条：只在真有排队时占一行，且按显示宽裁', () => {
  it('★ 队空 ⇒ `null`（一个字符都不画；高度算式也是照这个数加的）', () => {
    expect(queueLine(emptyQueue, 80)).toBeNull()
  })

  it('★ 说清三件事：几条、会不会发、下一条是什么', () => {
    const 行 = queueLine(攒('把测试也跑一下'), 100) ?? ''
    expect(行).toContain('排队 1 条')
    expect(行, '用户唯一想知道的就是"它到底会不会发"').toContain('本轮跑完依次发出')
    expect(行).toContain('把测试也跑一下')
  })

  it('★ 中文摘要按**显示宽**裁：整行不超宽（按 length 裁会超 1.5~2 倍，ink 折行就多占一行）', () => {
    const q = 攒('把仓库里所有跟权限有关的测试都跑一遍，然后把失败的用例逐条列出来给我看')
    for (const 宽 of [40, 60, 80, 120]) {
      const 行 = queueLine(q, 宽)
      expect(行).not.toBeNull()
      expect(displayWidth(行 ?? ''), `${宽} 列下超宽了`).toBeLessThanOrEqual(宽)
    }
  })

  it('★ 窄终端**收档**而不是整行消失（60 列仍然要知道"有没有排队"）', () => {
    const 行 = queueLine(攒('随便一句'), 40)
    expect(行, '40 列下放不下长文案，但要退到短档').not.toBeNull()
    expect(行).toContain('排队 1 条')
    expect(displayWidth(行 ?? '')).toBeLessThanOrEqual(40)
  })

  it('★ 连短档都放不下 ⇒ `null`，不画半截噪声（`⏸ 排` 这种只是干扰）', () => {
    expect(queueLine(攒('随便一句'), 8)).toBeNull()
  })

  it('多行 / 带制表符的一句压成一行（否则队列条自己会折成两三行，把高度算式的 1 行撑破）', () => {
    const 行 = queueLine(攒('第一行\n第二行\t第三行'), 80) ?? ''
    expect(行).not.toContain('\n')
    expect(行).not.toContain('\t')
    expect(行).toContain('第一行 第二行 第三行')
  })
})
