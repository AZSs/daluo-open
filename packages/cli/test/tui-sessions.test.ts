import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import type { SessionMessage } from '@daluo/core'
import type { SessionMeta } from '../src/ls.ts'
import {
  historyEntries, HISTORY_LIMIT, sessionChoices, sessionWhen, statusItems, switchNotice,
} from '../src/tui/sessions.ts'

/** 一条会话列表项（只填用得到的字段——`listSessions` 的返回值结构上就是这个）。 */
const 项 = (o: Partial<SessionMeta> & { file: string }): SessionMeta => ({ events: 1, lastActiveMs: 0, ...o })

const 用户 = (content: string, source?: 'context'): SessionMessage =>
  (source === undefined ? { role: 'user', content } : { role: 'user', content, source })
const 文本 = (...texts: string[]): SessionMessage => ({ role: 'assistant', content: texts.map((text) => ({ type: 'text' as const, text })) })
const 工具轮 = (): SessionMessage => ({
  role: 'assistant',
  content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: {} }],
})

describe('会话列表时间（sessions，spec/tui.md 刀17b）', () => {
  it('UTC、与 `daluo ls` 同一口径（不折本机时区——验收可复现）', () => {
    expect(sessionWhen(Date.UTC(2026, 9, 16, 11, 39, 59))).toBe('10-16 11:39')
  })
})

describe('`/resume` 的候选（sessions）', () => {
  const dir = '/p/.daluo/sessions'

  it('有名字用名字（`/rename` 的名字 / 首条用户消息派生的标题 **由 `listSessions` 填进 title**），时间与末条摘要进说明列', () => {
    const { items } = sessionChoices([
      项({ file: 's-1.jsonl', title: '修好了缓存失效', lastMessage: '根因在 key 的构造', lastActiveMs: Date.UTC(2026, 9, 16, 11, 39) }),
      项({ file: 's-2.jsonl', lastMessage: '你好', lastActiveMs: Date.UTC(2026, 9, 15, 1, 2) }),
    ], dir, join(dir, 's-2.jsonl'))
    expect(items[0]?.label).toBe('修好了缓存失效')
    expect(items[1]?.label).toBe('s-2.jsonl') // 名字都没有才回落到文件名（身份）
    expect(items[0]?.describe).toBe('10-16 11:39 · 根因在 key 的构造')
  })

  it('★ 当前会话标出来但不排除（它是「我在哪」的锚点），采纳时壳给回执而不是静默 no-op', () => {
    const { items } = sessionChoices([项({ file: 's-2.jsonl' })], dir, join(dir, 's-2.jsonl'))
    expect(items).toHaveLength(1)
    expect(items[0]?.describe.startsWith('当前 · ')).toBe(true)
    // 判据是**全路径**的比较：只比文件名会在「同名文件在两个项目下」时标错（也得防着 dir 带不带尾斜杠）
    expect(sessionChoices([项({ file: 's-2.jsonl' })], dir, 's-2.jsonl').items[0]?.describe).not.toContain('当前')
  })

  it('★ 损坏的会话不列（切过去只会得到一次「读不动」的报错，摆成选项就是陷阱）', () => {
    const { items } = sessionChoices([项({ file: 's-1.jsonl', corrupt: true }), 项({ file: 's-2.jsonl' })], dir, 's-9.jsonl')
    expect(items.map((i) => i.label)).toEqual(['s-2.jsonl'])
  })

  it('value 是**全路径**（采纳时直接交回装配方，两边不必再约定一次拼接规则）；摘要压成一行', () => {
    const { items } = sessionChoices([项({ file: 's-1.jsonl', lastMessage: '第一行\n第二行' })], dir, 'x')
    expect(items[0]?.value).toBe(`${dir}/s-1.jsonl`)
    expect(items[0]?.describe).toContain('第一行 第二行') // 折行会把面板的「一行一项」毁掉
  })

  it('★ 空面板必须说明为什么空（一个空列表等于「按了没反应」）', () => {
    expect(sessionChoices([], dir, 'x').note).toContain('还没有历史会话')
    expect(sessionChoices([项({ file: 's-1.jsonl', corrupt: true })], dir, 'x').note).toContain('损坏')
    expect(sessionChoices([项({ file: 's-1.jsonl' })], dir, 'x').note).toBe('')
  })
})

describe('历史回放（sessions，`/resume` 把日志铺回屏上）', () => {
  it('★ 只回放文本：注入的上下文块不是用户说的话，工具轮与思维链不回放', () => {
    const { entries, 省略 } = historyEntries([
      用户('看下这个仓', 'context'), // 动态上下文注入
      用户('你好'),
      工具轮(), // 只有 tool-call：没有正文可回放（工具卡是**当时的**读数，不重画）
      { role: 'assistant', content: [{ type: 'reasoning', text: '想一下' }] },
      文本('嗨', '，有什么可以帮你的'),
    ])
    expect(省略).toBe(0)
    expect(entries).toEqual([
      { role: 'user', text: '你好' },
      { role: 'assistant', text: '嗨，有什么可以帮你的' }, // 多个 text 块拼成一条（与 to-llm 一致）
    ])
  })

  it('空正文的条目一个都不落（空条目会在消息区多留一行空白）', () => {
    expect(historyEntries([用户('   '), 文本(''), 工具轮()]).entries).toEqual([])
  })

  it('★ 超上限只留最近那段，并把丢掉的条数如实回报（截断必须出声）', () => {
    const many: SessionMessage[] = Array.from({ length: HISTORY_LIMIT + 3 }, (_, i) => 用户(`第 ${i} 句`))
    const { entries, 省略 } = historyEntries(many)
    expect(entries).toHaveLength(HISTORY_LIMIT)
    expect(省略).toBe(3)
    expect(entries[0]?.text).toBe('第 3 句') // 留的是**最近**那一段
    expect(entries.at(-1)?.text).toBe(`第 ${HISTORY_LIMIT + 2} 句`)
  })
})

describe('换会话的回执（sessions）', () => {
  it('说清切到哪了：id 与日志路径**都在**（切完之后唯一还能查证的东西）；截断过就补一句', () => {
    const 新 = switchNotice('new', { sessionId: 't-1', logFile: '/p/s-1.jsonl', title: '' }, 0)
    expect(新).toContain('已开新会话（t-1）')
    expect(新).toContain('日志：/p/s-1.jsonl')
    expect(新).not.toContain('没上来')

    const 续 = switchNotice('resume', { sessionId: 't-2', logFile: '/p/s-2.jsonl', title: '缓存' }, 7)
    expect(续).toContain('已切到会话「缓存」（t-2）')
    expect(续).toContain('更早的 7 条没上来')
  })

  // 「壳为了渲染快截掉」与「日志自己缺了尾巴」是两回事：省掉后者的说法会变成
  // 「这次会话就是这些」——那是对真相的假陈述（两句话必须能分辨）。
  it('末行残行单独一句，与「回放截断」分开说', () => {
    const 断 = switchNotice('resume', { sessionId: 't-2', logFile: '/p/s-2.jsonl', title: '' }, 0, true)
    expect(断).toContain('末行是断的')
    expect(断).not.toContain('没上来') // 只断了尾巴，壳并没有截
    expect(switchNotice('new', { sessionId: 't-1', logFile: '/p/s-1.jsonl', title: '' }, 0)).not.toContain('末行是断的')
  })
})

describe('`/status` 的条目（sessions）', () => {
  const 事实 = { sessionId: 't-1', logFile: '/p/s-1.jsonl', cwd: '/p', title: '' }

  it('读壳那份会话镜像（换会话后这几行跟着变）；没名字就不占一行', () => {
    const 没名 = statusItems({ 模型: 'm', 计划档: 'auto', tokens: { prompt: 5, completion: 6 }, 会话: 事实 })
    expect(没名.map((i) => i.label)).toEqual(['模型', '计划档', '本会话 token', '会话', '日志', '工作区'])
    expect(没名.find((i) => i.label === '本会话 token')?.describe).toBe('↑5 ↓6')

    const 有名 = statusItems({ 模型: 'm', 计划档: 'auto', tokens: { prompt: 0, completion: 0 }, 会话: { ...事实, title: '缓存' } })
    expect(有名.map((i) => i.label)).toContain('标题')
    expect(有名.find((i) => i.label === '标题')?.describe).toBe('缓存')
  })
})
