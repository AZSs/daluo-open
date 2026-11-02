/**
 * `/live` 状态机判据（纯函数）：增量追加 / 页面侧限长 / 命令实时区尾部 / 交棒去重 / done 收尾。
 *
 * 这些口径逐条对照旧页：正文增量（`page.js:2144-2155`）、命令尾部 4000（`page.js:2194`）、
 * 收场文案四档（`core/command.ts` 的 `命令收场文案`）、交棒清正文（`page.js:3141` 的 `dropLive()`）、
 * done 后 4 秒兜底（`page.js:2162`）。
 */
import { describe, expect, it } from 'vitest'

import { TERM_PAGE_MAX_CHARS } from '../../src/core/term.ts'
import type { LiveCommandFrame } from '../../src/live/frames.ts'
import {
  COMMAND_LIVE_MAX,
  applyLiveFrame,
  droppedNotice,
  emptyLiveState,
  hideLive,
  markHandoff,
} from '../../src/live/state.ts'

function frame(kind: 'start' | 'output' | 'stop', extra: Partial<LiveCommandFrame> = {}): LiveCommandFrame {
  return {
    phase: kind,
    toolCallId: 't1',
    command: '',
    cwd: null,
    stream: null,
    text: '',
    tail: '',
    exitCode: null,
    stopped: null,
    note: null,
    ...extra,
  }
}

function delta(text: string): { kind: 'delta'; text: string } {
  return { kind: 'delta', text }
}

describe('正文 / 思维链增量', () => {
  it('按到达顺序追加（流式期间是纯文本，不做 Markdown 重解析）', () => {
    let state = emptyLiveState('s.jsonl')
    state = applyLiveFrame(state, delta('你'))
    state = applyLiveFrame(state, delta('好'))
    expect(state.text).toBe('你好')
    expect(state.frames).toBe(2)
  })

  it('思维链与正文分开攒：先想后答两段都在，互不覆盖', () => {
    let state = emptyLiveState('s.jsonl')
    state = applyLiveFrame(state, { kind: 'reasoning', text: '先想' })
    state = applyLiveFrame(state, delta('再答'))
    expect(state.reasoning).toBe('先想')
    expect(state.text).toBe('再答')
  })

  it('空 delta 是**无变化**：返回同一个对象（上层据此短路，不触发重画）', () => {
    const state = emptyLiveState('s.jsonl')
    expect(applyLiveFrame(state, delta(''))).toBe(state)
  })

  it('页面侧限长：超 TERM_PAGE_MAX_CHARS 从前面丢、保留最新（与终端页同一条规则，不是 6000 截断）', () => {
    const state = emptyLiveState('s.jsonl')
    const big = 'x'.repeat(TERM_PAGE_MAX_CHARS + 50)
    const next = applyLiveFrame(state, delta(big))
    expect(next.text.length).toBe(TERM_PAGE_MAX_CHARS)
    expect(next.text.endsWith('x'.repeat(10))).toBe(true)
    // 旧的前 50 个字符已被丢：拼上第二块后仍在阈值内，说明丢的是**开头**
    const after = applyLiveFrame(next, delta('尾巴'))
    expect(after.text.length).toBe(TERM_PAGE_MAX_CHARS)
    expect(after.text.endsWith('尾巴')).toBe(true)
  })

  it('思维链同样限长（长思考不会把气泡撑爆）', () => {
    const next = applyLiveFrame(emptyLiveState('s.jsonl'), { kind: 'reasoning', text: 'r'.repeat(TERM_PAGE_MAX_CHARS + 10) })
    expect(next.reasoning.length).toBe(TERM_PAGE_MAX_CHARS)
  })

  it('增量帧把气泡打开（交棒后再来增量 = 新一轮气泡）', () => {
    let state = applyLiveFrame(emptyLiveState('s.jsonl'), delta('第一段'))
    state = markHandoff(state)
    expect(state.text).toBe('')
    expect(state.visible).toBe(false)
    state = applyLiveFrame(state, delta('第二轮'))
    expect(state.text).toBe('第二轮')
    expect(state.visible).toBe(true)
    expect(state.handedOff).toBe(false)
  })
})

describe('命令实时区（`.tcmdlive`）', () => {
  it('命令起：开一条 running 视图，`已有` 作为初始尾巴（重连从快照接）', () => {
    const state = applyLiveFrame(emptyLiveState('s.jsonl'), {
      kind: 'command',
      frame: frame('start', { command: 'npm test', cwd: '/repo', tail: '旧输出' }),
    })
    const view = state.commands.get('t1')
    expect(view?.command).toBe('npm test')
    expect(view?.cwd).toBe('/repo')
    expect(view?.tail).toBe('旧输出')
    expect(view?.running).toBe(true)
  })

  it('命令输出：增量接在尾部；超过 4000 字只留**最新**那段', () => {
    let state = applyLiveFrame(emptyLiveState('s.jsonl'), { kind: 'command', frame: frame('start', { command: 'yes' }) })
    state = applyLiveFrame(state, { kind: 'command', frame: frame('output', { text: 'a'.repeat(5000) }) })
    const view = state.commands.get('t1')
    expect(view?.tail.length).toBe(COMMAND_LIVE_MAX)
    expect(view?.tail.endsWith('a')).toBe(true)
    state = applyLiveFrame(state, { kind: 'command', frame: frame('output', { text: 'TAIL' }) })
    expect(state.commands.get('t1')?.tail.endsWith('TAIL')).toBe(true)
  })

  it('命令止：接上「· 收场文案」，running 变 false（用户停 ≠ 超时 ≠ maxBuffer）', () => {
    let state = applyLiveFrame(emptyLiveState('s.jsonl'), { kind: 'command', frame: frame('start', { command: 'sleep 9' }) })
    state = applyLiveFrame(state, { kind: 'command', frame: frame('output', { text: '跑着' }) })
    state = applyLiveFrame(state, { kind: 'command', frame: frame('stop', { stopped: '用户' }) })
    const view = state.commands.get('t1')
    expect(view?.running).toBe(false)
    expect(view?.stopReason).toBe('用户')
    expect(view?.tail).toBe('跑着\n· 已停（你单独停的这一条）')
  })

  it('收场四档各说各的：超时 / 中断 / maxBuffer / 退出码，备注优先', () => {
    function stopTail(extra: Partial<LiveCommandFrame>): string {
      const state = applyLiveFrame(emptyLiveState('s.jsonl'), { kind: 'command', frame: frame('stop', extra) })
      return state.commands.get('t1')?.tail ?? ''
    }
    expect(stopTail({ stopped: '超时' })).toBe('\n· 超时（进程树已收）')
    expect(stopTail({ stopped: '中断' })).toBe('\n· 已中断（上层在收工）')
    expect(stopTail({ stopped: 'maxBuffer' })).toBe('\n· 输出超过上限，已收掉')
    expect(stopTail({ exitCode: 0 })).toBe('\n· 结束（退出码 0）')
    expect(stopTail({ note: '转后台了' })).toBe('\n· 转后台了')
  })

  it('重连：`命令起` 的 `已有` **替换**尾巴，不在旧尾巴上再接一遍（否则同一段输出画两遍）', () => {
    let state = applyLiveFrame(emptyLiveState('s.jsonl'), { kind: 'command', frame: frame('start', { command: 'yes' }) })
    state = applyLiveFrame(state, { kind: 'command', frame: frame('output', { text: 'AB' }) })
    expect(state.commands.get('t1')?.tail).toBe('AB')
    // 断线重连：服务端把「在跑()」快照（含已跑出的尾巴）补回来
    state = applyLiveFrame(state, { kind: 'command', frame: frame('start', { command: 'yes', tail: 'ABX' }) })
    expect(state.commands.get('t1')?.tail).toBe('ABX')
    expect(state.commands.get('t1')?.running).toBe(true)
  })

  it('命令帧不动正文，也不动气泡可见性（实时区只在工具卡上）', () => {
    const before = emptyLiveState('s.jsonl')
    const after = applyLiveFrame(before, { kind: 'command', frame: frame('output', { text: 'x' }) })
    expect(after.text).toBe('')
    expect(after.visible).toBe(before.visible)
    expect(after.frames).toBe(1)
  })

  it('正文增量不换 commands 的引用（工具卡订阅据此跳过重画）', () => {
    const base = applyLiveFrame(emptyLiveState('s.jsonl'), { kind: 'command', frame: frame('start', { command: 'ls' }) })
    const next = applyLiveFrame(base, delta('正文'))
    expect(next.commands).toBe(base.commands)
  })
})

describe('交棒 / done / 提示', () => {
  it('交棒清正文与思维链、收起气泡，但**保留命令实时区**（结果到之前它仍是线索）', () => {
    let state = emptyLiveState('s.jsonl')
    state = applyLiveFrame(state, delta('半截直播'))
    state = applyLiveFrame(state, { kind: 'reasoning', text: '想过' })
    state = applyLiveFrame(state, { kind: 'command', frame: frame('start', { command: 'ls' }) })
    const handed = markHandoff(state)
    expect(handed.text).toBe('')
    expect(handed.reasoning).toBe('')
    expect(handed.visible).toBe(false)
    expect(handed.handedOff).toBe(true)
    expect(handed.commands.get('t1')?.command).toBe('ls')
  })

  it('没内容可交棒时无变化（返回同一对象）', () => {
    const already = markHandoff(emptyLiveState('s.jsonl'))
    expect(markHandoff(already)).toBe(already)
  })

  it('done 只是标记；4 秒兜底由 `hideLive` 清正文并收气泡', () => {
    let state = applyLiveFrame(emptyLiveState('s.jsonl'), delta('收尾前'))
    state = applyLiveFrame(state, { kind: 'done', dropped: 3 })
    expect(state.done).toBe(true)
    expect(state.dropped).toBe(3)
    const hidden = hideLive(state)
    expect(hidden.visible).toBe(false)
    expect(hidden.text).toBe('')
  })

  it('丢帧提示只在 dropped > 0 时出现（最终文本以消息为准）', () => {
    expect(droppedNotice(emptyLiveState('s.jsonl'))).toBe('')
    const withDrop = applyLiveFrame(emptyLiveState('s.jsonl'), { kind: 'done', dropped: 2 })
    expect(droppedNotice(withDrop)).toContain('流式有丢帧（2）')
  })

  it('初始状态气泡是"正在生成"（按下发送到第一帧之间的线索）', () => {
    const state = emptyLiveState('s.jsonl')
    expect(state.visible).toBe(true)
    expect(state.text).toBe('')
  })
})
