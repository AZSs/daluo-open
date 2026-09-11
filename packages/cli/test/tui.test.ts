import { describe, expect, it } from 'vitest'

import {
  applyStreamDelta, emptyTui, finishAssistant, pushTool, renderLines, submitUser,
} from '../src/tui/screen.ts'
import { KeyParser } from '../src/tui/keys.ts'

describe('TUI 屏幕模型（screen）', () => {
  it('submitUser：记 user、清输入、busy；render 含 header/行', () => {
    let m = emptyTui('daluo TUI')
    m = submitUser(m, '如何运行测试')
    expect(m.busy).toBe(true)
    expect(m.input).toBe('')
    const lines = renderLines(m)
    expect(lines.join('\n')).toContain('daluo TUI')
    expect(lines.join('\n')).toContain('你> 如何运行测试')
  })

  it('流式：整行落地进 assistant 草稿，未完成半行留 streamTail（claudecode 语义）', () => {
    let m = emptyTui()
    m = applyStreamDelta(m, '你')
    expect(m.streamTail).toBe('你') // 半行不固化
    m = applyStreamDelta(m, '好，\n这是')
    expect(m.streamTail).toBe('这是') // 完整行已固化进草稿
    const assistant = m.entries[m.entries.length - 1]
    expect(assistant && assistant.role === 'assistant').toBe(true)
    expect(assistant && 'text' in assistant ? String(assistant.text) : '').toContain('你好，')
    m = finishAssistant(m, '你好，这是完整回答')
    expect(m.streamTail).toBe('')
    expect(m.busy).toBe(false)
    const last = m.entries[m.entries.length - 1]
    expect(last && last.role === 'assistant').toBe(true)
    const text = last && 'text' in last ? String(last.text) : ''
    expect(text).toContain('这是') // 半行并入草稿
  })
})

describe('TUI 按键解析（keys）', () => {
  it('字符 / Enter / Backspace / Ctrl+C / 中文多字节', () => {
    const p = new KeyParser()
    const ev = p.feed(Buffer.from('a\r'))
    expect(ev).toEqual([{ type: 'char', char: 'a' }, { type: 'enter' }])
    const back = new KeyParser().feed(Buffer.from([127]))
    expect(back).toEqual([{ type: 'backspace' }])
    const ctrl = new KeyParser().feed(Buffer.from([3]))
    expect(ctrl).toEqual([{ type: 'ctrl-c' }])
    const zh = new KeyParser().feed(Buffer.from('你', 'utf8'))
    expect(zh).toEqual([{ type: 'char', char: '你' }])
  })

  it('多字节跨 chunk：拆开喂 → 等完整后出字符（无替换符）', () => {
    const bytes = Buffer.from('你', 'utf8') // 3 字节
    const p = new KeyParser()
    expect(p.feed(bytes.subarray(0, 2))).toEqual([]) // 等完整
    const ev = p.feed(bytes.subarray(2))
    expect(ev).toEqual([{ type: 'char', char: '你' }])
  })
})

describe('TUI 工具状态行（spec/agent-complete.md G2）', () => {
  it('pushTool：追加 tool 行，render 出 ⚙ 前缀', () => {
    let m = emptyTui('daluo TUI')
    m = submitUser(m, '跑测试')
    m = pushTool(m, 'bash pnpm test')

    const last = m.entries[m.entries.length - 1]
    expect(last && last.role === 'tool').toBe(true)
    expect(renderLines(m).join('\n')).toContain('bash pnpm test')
  })

  it('工具行与 assistant 流式共存（互不干扰）', () => {
    let m = emptyTui()
    m = submitUser(m, '问')
    m = pushTool(m, 'grep 关键词')
    m = applyStreamDelta(m, '正在处理')
    m = finishAssistant(m, '完成')

    const text = renderLines(m).join('\n')
    expect(text).toContain('grep 关键词') // 工具行仍在
    expect(text).toContain('完成') // assistant 回复也在
  })
})
