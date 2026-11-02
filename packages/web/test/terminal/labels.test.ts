import { describe, expect, it } from 'vitest'

import {
  TERM_CLEAR_TITLE,
  TERM_OPENING_TEXT,
  TERM_PIPE_PLACEHOLDER,
  TERM_PTY_PLACEHOLDER,
  TERM_SIGNAL_TITLE,
  TERM_TITLE,
  TERM_WRITE_FAILED_TEXT,
  exitedStatusText,
  openFailureText,
  sessionStatusText,
  terminalTitle,
} from '../../src/terminal/labels.ts'

/**
 * 终端页文案的判据：**与旧页逐字一致**的那几串（状态行/失败/退出），别在组件里另拼一套。
 * 出处：旧页 `startTerminal`（`sessionStatusText` 的三段）与 `termMarkDead`（退出行）。
 */
describe('terminalLabels：状态行与两种档的提示（旧页原话）', () => {
  it('★ 打开中/失败/活着的状态行：失败带服务端原话，管道档必须明说「无行编辑」', () => {
    expect(TERM_OPENING_TEXT).toBe('连接中…')
    expect(openFailureText('spawn 不了')).toBe('开不起来（spawn 不了）')
    expect(openFailureText('')).toBe('开不起来（未知错误）')
    expect(sessionStatusText({ id: 'term-3', pid: 123, pty: false })).toBe('会话 term-3 · pid 123（管道档：无行编辑）')
    expect(sessionStatusText({ id: 'term-3', pid: null, pty: true })).toBe('会话 term-3')
  })

  it('★ 退出行：exit code 优先；只有信号就说信号；拿不到状态只说「已退出」', () => {
    expect(exitedStatusText({ kind: 'exited', exitCode: 0, signal: null })).toBe('已退出（exit 0）')
    expect(exitedStatusText({ kind: 'exited', exitCode: null, signal: 'SIGINT' })).toBe('已退出（信号 SIGINT）')
    expect(exitedStatusText({ kind: 'exited', exitCode: null, signal: null })).toBe('已退出（信号 未知）')
    expect(exitedStatusText(null)).toBe('已退出')
    expect(exitedStatusText({ kind: 'running' })).toBe('已退出')
  })

  it('两种档的输入框提示与标题：管道档说「敲命令」，PTY 档说「直接敲」；标题写明工作区级', () => {
    expect(TERM_TITLE).toBe('终端')
    expect(TERM_PTY_PLACEHOLDER).toContain('直接敲')
    expect(TERM_PIPE_PLACEHOLDER).toContain('Enter 执行')
    expect(TERM_PIPE_PLACEHOLDER).toContain('↑ ↓ 翻历史')
    expect(TERM_CLEAR_TITLE).toContain('只清这一页')
    expect(TERM_SIGNAL_TITLE).toContain('SIGINT')
    expect(TERM_WRITE_FAILED_TEXT).toContain('写入失败')
    expect(terminalTitle(null)).toContain('工作区级')
    expect(terminalTitle(null)).not.toContain('当前会话')
    expect(terminalTitle('s-1.jsonl')).toContain('当前会话 s-1.jsonl')
  })
})
