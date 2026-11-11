/**
 * 自动召回 query 的选择（评审 P1「query 只取最后一条 user 消息」）。
 *
 * 判据落在这一层而不是 e2e：这里全是**边界**（多短算短、往回带几条、超长怎么截、带图消息怎么办），
 * 一次真 pty / 真 run 只能量到「某一轮的注入块里有没有那条记忆」，量不到这些分界。
 */
import { describe, expect, it } from 'vitest'

import { autoRecallQuery, 回溯条数, 短句上限 } from '../../src/agent/auto-recall-query.ts'
import type { ChatMessage } from '../../src/llm/client.ts'

const 用户 = (content: string): ChatMessage => ({ role: 'user', content })
const 助手 = (content: string): ChatMessage => ({ role: 'assistant', content })
const 工具 = (content: string): ChatMessage => ({ role: 'tool', tool_call_id: 't1', content })

describe('autoRecallQuery（自动召回的 query）', () => {
  it('★ 完整提问原样用它——不拼上文（拼了只会多出一堆词元，把真正的命中稀释掉）', () => {
    const q = autoRecallQuery([
      用户('把 packages/core 的测试命令换成 vitest 跑全量'),
      助手('好'),
      用户('这个项目的测试命令是什么？我想在提交前跑一遍全量检查'),
    ])
    expect(q).toBe('这个项目的测试命令是什么？我想在提交前跑一遍全量检查')
  })

  it('★ 短句（「继续」「修一下」）往前补上文——这正是旧实现召回不到东西的情形', () => {
    const q = autoRecallQuery([
      用户('记住：这个仓库跑测试用 npm run check，别用 npm test'),
      助手('好'),
      用户('继续'),
    ])
    expect(q).toContain('npm run check')
    expect(q.endsWith('继续')).toBe(true)
    expect(q.split('\n')).toHaveLength(2)
  })

  it('短句回溯有上限：只带最近几条，早期的抱怨不该参与召回', () => {
    const 早期 = Array.from({ length: 5 }, (_, i) => 用户(`第 ${i + 1} 件很早以前的事，与现在无关`))
    const q = autoRecallQuery([...早期, 用户('修一下')])
    expect(q.split('\n'), `最多 ${回溯条数} 条`).toHaveLength(回溯条数)
    expect(q).not.toContain('第 1 件')
    expect(q).toContain('第 5 件')
    expect(q.endsWith('修一下')).toBe(true)
  })

  it('不把带图消息的 content 拼进 query（它是分片数组，不是文本）', () => {
    const q = autoRecallQuery([
      用户('这个项目的测试命令是什么？我想在提交前跑一遍全量检查'),
      { role: 'user', content: [{ type: 'text', text: '看这张图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
    ])
    expect(q).not.toContain('base64')
    expect(q).not.toContain('看这张图')
    expect(q).toBe('这个项目的测试命令是什么？我想在提交前跑一遍全量检查')
  })

  it('系统/助手/工具消息一概不看（query 只来自人说的话）', () => {
    expect(autoRecallQuery([
      { role: 'system', content: '你是助手' },
      助手('我会跑测试'),
      工具('npm test'),
    ])).toBe('')
  })

  it('空消息跳过：全空的会话给空 query（调用方据此不注入记忆块）', () => {
    expect(autoRecallQuery([])).toBe('')
    expect(autoRecallQuery([用户('   '), 用户('')])).toBe('')
  })

  it('回溯后仍超长时保留尾部（最近说的话才是当下意图）', () => {
    const 长句 = `前面这一大段是历史：${'甲'.repeat(1500)}`
    const q = autoRecallQuery([用户(长句), 用户('继续')])
    expect(q.length).toBeLessThanOrEqual(1200)
    expect(q.endsWith('继续')).toBe(true)
    expect(q).not.toContain(长句.slice(0, 100))
  })

  it('阈值是一句话，不是「有没有实义词」：短句上限之上不再回溯', () => {
    const 刚够 = '这张图里的按钮为什么点不动呢'
    expect(刚够.length).toBeGreaterThanOrEqual(短句上限)
    const q = autoRecallQuery([用户('这与本次无关的旧话题'), 用户(刚够)])
    expect(q).toBe(刚够)
  })

  /**
   * 动态上下文块（`source: 'context'`）**不是人说的话**（2026-11-11 真跑实测的缺陷）。
   *
   * 这在真跑里是从**第二个请求**起必然发生的：`context/injected`（日期 + 技能清单 + 工作区状态，
   * 上千字）被 `fold` 投影成 `role: 'user'` 的字符串消息追在提问之后。真实现吃的若是 wire 形态
   * （丢了 `source`），末条 user 就永远是那个块。
   */
  it('★ 上下文块不算用户提问：末条是块时，query 取的是人真正说的那句', () => {
    const 块 = `[context:date]\n当前日期：2026-11-11\n\n[context:skill]\n- x: 跑测试、更新文档、检查变更清单`
    const q = autoRecallQuery([
      用户('把 scratch/queue.txt 读一下，告诉我还漏哪一环'),
      { role: 'user', content: 块, source: 'context' },
    ])
    expect(q).toBe('把 scratch/queue.txt 读一下，告诉我还漏哪一环')
    expect(q).not.toContain('更新文档')
  })

  it('★ 回溯也不许被上下文块占额度（块混在中间时，回溯到的仍是最新的几句话）', () => {
    const 块 = `[context:date]\n当前日期：2026-11-11\n\n[context:workspace]\n工作目录：/tmp/x`
    const q = autoRecallQuery([
      用户('这个仓库跑测试用 npm run check'),
      { role: 'user', content: 块, source: 'context' },
      用户('继续'),
    ])
    expect(q.split('\n')).toEqual(['这个仓库跑测试用 npm run check', '继续'])
    expect(q).not.toContain('当前日期')
  })
})
