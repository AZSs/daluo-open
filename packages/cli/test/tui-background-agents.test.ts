/**
 * 后台子代理的**常驻读数**（刀73b）：状态栏那一格 + `/status` 的那几行。
 *
 * 这一格存在的理由是**屏上会骗人**：`subagent(run_in_background)` 一次返回就撒手，
 * 于是主回合收尾、状态栏显示「空闲」，而三四个子代理还在烧钱——`Ctrl+C` 也打不断它们
 * （那是另一条会话）。所以判据有三面：
 * ① 有就说、没有就**一个字都不多**（`0` 是另一句假话，同 `context` 的口径）；
 * ② 一个的时候报名字（一个不说话的 `↳1` 只会逼用户去翻 `task_list`），多个时报数；
 * ③ `/status` 里**一条一行、带 id**——那是「我想叫停其中一个」时用户会来看的地方。
 */
import { describe, expect, it } from 'vitest'

import { 同一批读数, 采后台读数 } from '../src/tui/background-agents.ts'
import { statusItems } from '../src/tui/sessions.ts'
import { 状态素材 } from '../src/tui/status-facts.ts'
import { statusLine, type StatusInput } from '../src/tui/status-bar.ts'

const 素材 = (o: Partial<StatusInput> = {}): StatusInput => ({
  model: 'm',
  plan: 'off',
  busy: false,
  interrupted: false,
  tokens: { prompt: 0, completion: 0 },
  ...o,
})

const 会话 = { sessionId: 's', title: '', logFile: '/tmp/s.jsonl', cwd: '/w' }

describe('刀73b 后台子代理读数（状态栏一格）', () => {
  it('★ 没有就一个字都不多（不印 0）；一个时报名字', () => {
    expect(statusLine(素材())).not.toContain('后台')
    expect(statusLine(素材({ background: [] }))).not.toContain('后台')

    const 一个 = statusLine(素材({ background: [{ id: 'sub-a', label: 'log-forensics' }] }))
    expect(一个).toContain('↳ log-forensics')
    // 只有一格时不报数（名字已经说明了一切；`↳1 后台` 是两处说同一件事）
    expect(一个).not.toContain('后台')
  })

  it('多个时只报数（名字挤进来会把上下文水位挤掉）', () => {
    const 行 = statusLine(素材({ background: [{ id: 'a', label: 'x' }, { id: 'b', label: 'y' }, { id: 'c' }] }))
    expect(行).toContain('↳3 后台')
    expect(行).not.toContain('x')
  })

  it('没有名字时不编（不印 id，也不印「未命名」）：退回报数', () => {
    const 行 = statusLine(素材({ background: [{ id: 'sub-1a2b' }] }))
    expect(行).toContain('↳1 后台')
    expect(行).not.toContain('sub-1a2b')
  })

  it('名字裁到 16 **列**（中日韩各两列 ⇒ 只容得下 7 个字）、折成一行', () => {
    const 长 = statusLine(素材({ background: [{ id: 'a', label: '把日志里的所有错误\n归拢成一张表并且按时间排序' }] }))
    expect(长).toContain('↳ 把日志里的所有')
    expect(长).toContain('…') // 裁了就得有省略号（不是悄悄截断）
    expect(长).not.toContain('\n') // 换行先被压成空格，不能把状态栏折成两行
    expect(长).not.toContain('按时间排序')
  })

  it('★ 装的宽度不够时它**最先留下**（其余可选项从尾部丢）', () => {
    const 满 = 素材({
      context: { used: 12_300, window: 128_000 },
      lastMs: 3400,
      branch: { name: 'main', changed: 2, detached: false },
      cost: { total: 0.0123, currency: 'USD' },
      background: [{ id: 'a', label: 'x' }, { id: 'b' }],
    })
    const 窄 = statusLine(满, 40)
    expect(窄).toContain('↳2 后台')
    expect(窄).not.toContain('成本')
    expect(窄).not.toContain('$0.0123')
  })
})

describe('刀73b 后台子代理读数（`/status` 一条一行）', () => {
  it('★ 每个后台任务一行、label 位置是 id（叫停它要用这个 id）', () => {
    const rows = statusItems({
      素材: 素材({ background: [{ id: 'sub-a', label: 'log-forensics' }, { id: 'sub-b' }] }),
      会话,
    })
    const 后台行 = rows.filter((r) => r.label.startsWith('后台 '))
    expect(后台行).toEqual([
      { label: '后台 sub-a', describe: 'log-forensics', value: '' },
      { label: '后台 sub-b', describe: '', value: '' },
    ])
  })

  it('没有后台任务时面板不多这几行', () => {
    expect(statusItems({ 素材: 素材(), 会话 }).some((r) => r.label.startsWith('后台 '))).toBe(false)
  })
})

describe('刀73b 后台子代理读数（装配这一跳）', () => {
  /**
   * 上面那些判据都是**直接把 `background` 塞进 `StatusInput`**，绕过了装配那一步——
   * 于是「装配处忘了透传」这种改法一条都红不了（屏上永远不亮，而这个文件全绿）。这里补上那一跳。
   */
  const 事实 = (background?: readonly { id: string; label?: string }[]) => 状态素材({
    model: 'm', danger: false, plan: 'off', busy: false, interrupted: false,
    window: 128_000, tokens: { prompt: 0, completion: 0 }, git: null,
    ...(background !== undefined ? { background } : {}),
  })

  it('★ 读到几个就透传几个；没有就**一个键都不给**（空数组不许变成 `background: []`）', () => {
    expect(事实([{ id: 'a', label: 'x' }]).background).toEqual([{ id: 'a', label: 'x' }])
    expect(事实([]).background).toBeUndefined()
    expect(事实().background).toBeUndefined()
  })
})

describe('刀73b 后台子代理读数（真的从 core 读上来）', () => {
  /**
   * 这一条钉的是**接线本身**：`采后台读数()` 的缺省参数就是 core 的只读面。
   * 谁把它兜底成 `[]` 或干脆不再 import，这里就抛（`undefined is not a function`）——
   * 而「跑着的时候报得出来」由 core 侧 `running-subagents.test.ts` 用真 spawn 钉住（那边造得出）。
   */
  it('★ 缺省就走 core 的只读面（不兜底成空数组），没任务时报空', () => {
    expect(采后台读数()).toEqual([])
  })

  it('换成别的数据源时照搬（形状不变：id 必给、label 可选）', () => {
    expect(采后台读数(() => [{ id: 'a', label: 'x' }, { id: 'b' }])).toEqual([{ id: 'a', label: 'x' }, { id: 'b' }])
  })

  it('读数抛错时吞掉（这一格不该让整个 app 崩）', () => {
    expect(采后台读数(() => { throw new Error('boom') })).toEqual([])
  })

  it('同一批读数按 id 判（React 靠它避免每 500ms 重渲染整屏）', () => {
    expect(同一批读数([{ id: 'a' }], [{ id: 'a' }])).toBe(true)
    expect(同一批读数([{ id: 'a' }], [{ id: 'a' }, { id: 'b' }])).toBe(false)
    expect(同一批读数([{ id: 'a' }], [{ id: 'b' }])).toBe(false)
  })
})
