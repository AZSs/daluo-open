import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import type { SessionMessage } from '@daluo/core'
import type { RevertPlan, RevertToMessageResult } from '@daluo/core/internal'
import type { SessionMeta } from '../src/ls.ts'
import {
  anchorChoices, historyEntries, HISTORY_LIMIT, rewindExtra, sessionChoices, sessionWhen, statusItems, switchNotice,
} from '../src/tui/sessions.ts'
import { statusLine, type StatusInput } from '../src/tui/status-bar.ts'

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
    expect(items[0]?.value).toBe(join(dir, 's-1.jsonl'))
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

  it('★ `/rewind` 的回执说的还是「源会话未动」，文件侧与「原本要跑什么」由 `extra` 接在后面', () => {
    const 回 = switchNotice('rewind', { sessionId: 's-9', logFile: '/p/s-9.jsonl', title: '缓存' }, 0, false,
      ['对话已回到 seq 2', '工作区文件未动：影子快照不可用'])
    expect(回).toContain('已回退到新会话「缓存」（s-9）——源会话未动')
    expect(回.indexOf('对话已回到 seq 2'), 'extra 接在身份/日志之后（先答「我在哪」再答「发生了什么」）').toBeGreaterThan(回.indexOf('日志：'))
    expect(回).toContain('工作区文件未动')
  })
})

describe('`/rewind` 的候选与回执补充（sessions，刀17d）', () => {
  const at = new Map<number, { role: 'user' | 'assistant'; text: string }>([
    [2, { role: 'user', text: '帮我看下\n这几行' }],
    [5, { role: 'assistant', text: ' 看完了 ' }],
  ])
  const 计划 = (o: Partial<RevertPlan> & { toSeq: number }): RevertPlan => ({ status: 'boundary', strategy: 'no-file-change', detail: '', ...o })

  it('★ 只列能当锚点的边界（回合中间那些摆出来就是陷阱），但**如实说有几条被滤掉**', () => {
    const { items, note } = anchorChoices([
      计划({ toSeq: 1, strategy: 'shadow-unavailable' }),
      计划({ toSeq: 2 }),
      计划({ toSeq: 3, status: 'mid-turn', nearestAnchor: { before: 2, after: 4 } }),
      计划({ toSeq: 5, strategy: 'restore-to-checkpoint', checkpoint: { hash: 'ab12cd34ef56', seq: 6, label: '改 a.ts' } }),
    ], at)
    expect(items.map((i) => i.value), 'value 就是 seq（采纳时交回装配方）').toEqual(['1', '2', '5'])
    expect(note).toContain('另有 1 条落在回合中间')
  })

  it('★ 标签是「那一刻说了什么」（`seq 12` 对用户不是可读的位置）；没有正文的位置如实只给 seq', () => {
    const { items } = anchorChoices([
      计划({ toSeq: 1 }), 计划({ toSeq: 2 }), 计划({ toSeq: 5 }),
    ], at)
    expect(items[0]?.label).toBe('seq 1') // 会话开始那条不是消息：不硬安一句原文
    expect(items[1]?.label).toBe('你说：帮我看下 这几行') // 换行压成一行（面板是一行一项）
    expect(items[2]?.label).toBe('助手：看完了')
  })

  it('★ 说明列答「真回退时文件侧会怎样」——三种策略各说各的（这是选锚点时唯一要权衡的）', () => {
    const { items } = anchorChoices([
      计划({ toSeq: 1, strategy: 'shadow-unavailable' }),
      计划({ toSeq: 2 }),
      计划({ toSeq: 5, strategy: 'restore-to-checkpoint', checkpoint: { hash: 'ab12cd34ef56', seq: 6, label: '' } }),
    ], at)
    expect(items[0]?.describe).toBe('seq 1 · 文件不动（影子快照不可用）')
    expect(items[1]?.describe).toBe('seq 2 · 文件不动（这条之后没有工具改过文件）')
    expect(items[2]?.describe).toBe('seq 5 · 文件回到快照 ab12cd34') // 短 hash 够用：完整哈希在日志里
  })

  it('★ 一个锚点都没有时说清为什么（空列表等于「按了没反应」）', () => {
    const { items, note } = anchorChoices([计划({ toSeq: 3, status: 'mid-turn' })], at)
    expect(items).toEqual([])
    expect(note).toContain('还没有能当锚点的位置')
  })

  it('★ 回退之后：对话回到哪 + 文件动没动 + **被撤销的那一步原本要跑什么**，三样都得说', () => {
    const 有文件: RevertToMessageResult = {
      forkFile: '/p/s-9.jsonl', sourceFile: '/p/s-1.jsonl', toSeq: 4,
      fileRestore: { checkpoint: 'ab12cd34ef56', checkpointSeq: 3, label: '改 a.ts', restored: '.' },
      reproposed: [{ toolCallId: 'c1', toolName: 'edit_file', input: { path: 'a.ts' } }],
    }
    const 行 = rewindExtra(有文件)
    expect(行[0]).toContain('对话已回到 seq 4')
    expect(行[0], '回退不是不可逆的：源还在，路没断').toContain('源会话未动')
    expect(行.some((l) => l.includes('工作区文件已回到那一刻（快照 ab12cd34，它记的位置是 seq 3）'))).toBe(true)
    expect(行.join('\n'), '不摆出原参数，「重跑 / 改参数 / 忽略」就不是可执行的选择').toContain('edit_file')

    const 没文件: RevertToMessageResult = {
      forkFile: '/p/s-9.jsonl', sourceFile: '/p/s-1.jsonl', toSeq: 4,
      fileRestoreSkipped: '影子快照不可用（不是 git 仓库）——文件未动', reproposed: [],
    }
    const 行2 = rewindExtra(没文件)
    expect(行2.join('\n'), '「没动文件」是结果不是失败，要说出来（否则会被读成「文件也回退了」）').toContain('工作区文件未动：影子快照不可用')
    expect(行2.join('\n')).not.toContain('原本要跑')
  })
})

describe('`/status` 的条目（sessions）', () => {
  const 事实 = { sessionId: 't-1', logFile: '/p/s-1.jsonl', cwd: '/p', title: '' }
  /** 状态栏那一份素材的最小形态（`/status` 面板读的就是它，刀43）。 */
  const 素材 = (o: Partial<StatusInput> = {}): StatusInput =>
    ({ model: 'm', plan: 'auto', busy: false, interrupted: false, tokens: { prompt: 5, completion: 6 }, ...o })

  it('读壳那份会话镜像（换会话后这几行跟着变）；没名字就不占一行', () => {
    const 没名 = statusItems({ 素材: 素材(), 会话: 事实 })
    expect(没名.map((i) => i.label)).toEqual(['模型', '计划档', '本会话 token', '会话', '日志', '工作区'])
    expect(没名.find((i) => i.label === '本会话 token')?.describe).toBe('↑5 ↓6')

    const 有名 = statusItems({ 素材: 素材({ tokens: { prompt: 0, completion: 0 } }), 会话: { ...事实, title: '缓存' } })
    expect(有名.map((i) => i.label)).toContain('标题')
    expect(有名.find((i) => i.label === '标题')?.describe).toBe('缓存')
  })

  /**
   * 刀43：状态栏是「装不下从尾部丢」的一行读数——窄终端（46–80 列）里分支 / 耗时 / 成本
   * 会一个都看不见。面板必须把它们补回来，否则那几项等于这条命令不存在。
   */
  it('★ 状态栏会丢的那几段，在面板里一条不少（且与状态栏同一份文案）', () => {
    const rows = statusItems({
      素材: 素材({
        context: { used: 12345, window: 128000 },
        lastMs: 3400,
        branch: { name: 'main', changed: 3, detached: false },
        cost: { total: 0.0123, currency: 'USD' },
      }),
      会话: 事实,
    })
    const 取 = (label: string): string | undefined => rows.find((i) => i.label === label)?.describe
    expect(取('上下文'), '水位与状态栏一个口径（不带 `ctx ` 前缀）').toBe('12k/128k (10%)')
    expect(取('上轮耗时')).toBe('3.4s')
    expect(取('分支'), '分支不带 `⎇ `：这一行已经有 label').toBe('main ±3')
    expect(取('成本')).toBe('$0.0123')
    // 与状态栏逐字同源：同一份素材，两边算出来的数字段必须一模一样
    const 行 = statusLine({ model: 'm', plan: 'auto', busy: false, interrupted: false, tokens: { prompt: 5, completion: 6 },
      context: { used: 12345, window: 128000 }, lastMs: 3400, branch: { name: 'main', changed: 3, detached: false },
      cost: { total: 0.0123, currency: 'USD' } })
    for (const 段 of ['ctx 12k/128k (10%)', '上轮 3.4s', '⎇ main ±3', '$0.0123']) expect(行).toContain(段)
  })

  it('没量到的段在面板里也**不占一行**（`undefined` ⇒ 不出现，不是写「未知」）', () => {
    const rows = statusItems({ 素材: 素材(), 会话: 事实 })
    for (const label of ['上下文', '上轮耗时', '分支', '成本', '危险模式']) expect(rows.map((i) => i.label)).not.toContain(label)
  })

  /** 刀62：`/danger` 改得动之后，「现在审查是被绕过的」必须在面板里认得出（值是真的就够，别在壳里复述）。 */
  it('★ 危险模式开着时面板多一行，关着不占一行', () => {
    const 开 = statusItems({ 素材: 素材({ danger: true }), 会话: 事实 })
    const 行 = 开.find((i) => i.label === '危险模式')?.describe
    expect(行).toContain('审查被绕过')
    expect(行).toContain('danger-full')
    expect(行, '要写清作用范围：只这一会话').toContain('本会话')
    expect(statusItems({ 素材: 素材({ danger: false }), 会话: 事实 }).map((i) => i.label)).not.toContain('危险模式')
  })
})
