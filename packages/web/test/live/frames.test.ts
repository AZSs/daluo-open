/**
 * `/live` 帧解析判据（纯函数）：对照服务端契约（`server.ts:1409-1415` 的 `onModelDelta`、
 * `:911-916` 的命令流订阅、`:1457-1466` 的 done 帧、`:1822-1857` 的 `/live` 首帧），
 * 以及旧页 `openLive` 的分支顺序（`page.js:2112-2166`）：命令 → reasoning → delta → done。
 */
import { describe, expect, it } from 'vitest'

import { liveUrl, parseLiveFrame } from '../../src/live/frames.ts'

function raw(payload: unknown): string {
  return JSON.stringify(payload)
}

describe('正文 / 思维链 / done', () => {
  it('delta 帧：`{delta:"…"}` → 正文增量', () => {
    expect(parseLiveFrame(raw({ delta: '你好' }))).toEqual({ kind: 'delta', text: '你好' })
  })

  it('reasoning 帧：`{reasoning:"…"}` → 思维链增量（**不落日志**那条通道）', () => {
    expect(parseLiveFrame(raw({ reasoning: '先想' }))).toEqual({ kind: 'reasoning', text: '先想' })
  })

  it('done 帧：`{done:true}` → dropped 缺省 0（不编一个"丢了几帧"）', () => {
    expect(parseLiveFrame(raw({ done: true }))).toEqual({ kind: 'done', dropped: 0 })
  })

  it('done 帧带丢帧计数：`{done:true,dropped:7}` 如实带出', () => {
    expect(parseLiveFrame(raw({ done: true, dropped: 7 }))).toEqual({ kind: 'done', dropped: 7 })
  })

  it('done 帧的 dropped 非法（负数/字符串）按 0，不抛', () => {
    expect(parseLiveFrame(raw({ done: true, dropped: -3 }))).toEqual({ kind: 'done', dropped: 0 })
    expect(parseLiveFrame(raw({ done: true, dropped: '7' }))).toEqual({ kind: 'done', dropped: 0 })
  })

  it('空 delta（一串空串）也是有效帧：交给状态机做同值短路', () => {
    expect(parseLiveFrame(raw({ delta: '' }))).toEqual({ kind: 'delta', text: '' })
  })
})

describe('命令过程帧（`{命令: 帧}`，core/command-stream.ts 的 命令起/命令输出/命令止）', () => {
  it('命令起：带 toolCallId/command/cwd/已有（重连快照）', () => {
    expect(
      parseLiveFrame(
        raw({
          命令: { kind: '命令起', toolCallId: 't1', 会话: '/s/a.jsonl', command: 'npm test', cwd: '/repo', 已有: '旧输出' },
        }),
      ),
    ).toEqual({
      kind: 'command',
      frame: {
        phase: 'start',
        toolCallId: 't1',
        command: 'npm test',
        cwd: '/repo',
        stream: null,
        text: '',
        tail: '旧输出',
        exitCode: null,
        stopped: null,
        note: null,
      },
    })
  })

  it('命令输出：`流`+`文本` 分开带出（stdout/stderr 不合并）', () => {
    expect(
      parseLiveFrame(raw({ 命令: { kind: '命令输出', toolCallId: 't1', 流: 'stderr', 文本: 'warning\n' } })),
    ).toEqual({
      kind: 'command',
      frame: {
        phase: 'output',
        toolCallId: 't1',
        command: '',
        cwd: null,
        stream: 'stderr',
        text: 'warning\n',
        tail: '',
        exitCode: null,
        stopped: null,
        note: null,
      },
    })
  })

  it('命令止：退出码 / 停止原因 / 备注都归一（收场文案在状态机里拼）', () => {
    const frame = parseLiveFrame(
      raw({ 命令: { kind: '命令止', toolCallId: 't1', 退出码: 130, 停止: '用户', 备注: '已停（你单独停的这一条）' } }),
    )
    expect(frame).toEqual({
      kind: 'command',
      frame: {
        phase: 'stop',
        toolCallId: 't1',
        command: '',
        cwd: null,
        stream: null,
        text: '',
        tail: '',
        exitCode: 130,
        stopped: '用户',
        note: '已停（你单独停的这一条）',
      },
    })
  })

  it('命令帧缺 toolCallId ⇒ 丢弃（认不出是哪张卡；旧页同样直接 return）', () => {
    expect(parseLiveFrame(raw({ 命令: { kind: '命令输出', 文本: 'x' } }))).toBeNull()
    expect(parseLiveFrame(raw({ 命令: { kind: '命令输出', toolCallId: 42, 文本: 'x' } }))).toBeNull()
  })

  it('命令 kind 不认识 ⇒ 丢弃', () => {
    expect(parseLiveFrame(raw({ 命令: { kind: '命令中途', toolCallId: 't1' } }))).toBeNull()
  })

  it('`命令` 键存在但值坏 ⇒ 走命令分支并丢弃，**不落**到 delta（旧页是 `frame.命令 !== undefined`）', () => {
    expect(parseLiveFrame(raw({ 命令: null, delta: '别画我' }))).toBeNull()
    expect(parseLiveFrame(raw({ 命令: '坏值', delta: '别画我' }))).toBeNull()
  })

  it('分支顺序：同时带命令与 delta 时命令优先', () => {
    const frame = parseLiveFrame(raw({ 命令: { kind: '命令输出', toolCallId: 't1', 文本: 'o' }, delta: '正文' }))
    expect(frame?.kind).toBe('command')
  })
})

describe('不认识 / 坏载荷一律静默丢（绝不把原始 JSON 当正文画）', () => {
  it('坏 JSON / 非对象 / 空串', () => {
    expect(parseLiveFrame('{坏')).toBeNull()
    expect(parseLiveFrame('[1,2]')).toBeNull()
    expect(parseLiveFrame('null')).toBeNull()
    expect(parseLiveFrame('"字符串"')).toBeNull()
    expect(parseLiveFrame('')).toBeNull()
  })

  it('未知字段（`{foo:1}`）⇒ null，不当 delta', () => {
    expect(parseLiveFrame(raw({ foo: 1 }))).toBeNull()
    expect(parseLiveFrame(raw({ delta: 42 }))).toBeNull()
    expect(parseLiveFrame(raw({ done: 'yes' }))).toBeNull()
  })

  it('非字符串载荷（MessageEvent.data 之外的意外类型）⇒ null', () => {
    expect(parseLiveFrame(undefined)).toBeNull()
    expect(parseLiveFrame(42)).toBeNull()
    expect(parseLiveFrame({ delta: 'x' })).toBeNull()
  })
})

describe('/live 的 URL', () => {
  it('同一个 session 键，文件名做 URL 编码', () => {
    expect(liveUrl('s-1.jsonl')).toBe('/live?session=s-1.jsonl')
    expect(liveUrl('a b/c.jsonl')).toBe('/live?session=a%20b%2Fc.jsonl')
  })
})
