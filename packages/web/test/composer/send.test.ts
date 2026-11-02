/**
 * 发送判定（`composer/send.ts`）判据：**命令 > 运行中排队/插话 > 发新消息** 这条顺序，
 * 以及两档互斥（主键一档、副键另一档）与按钮文案。
 *
 * 这几条是行为迁移的核心口径（旧 `page.js:3424-3437` + `spec/input-queue.md`）：
 * 运行中发消息默认**排队**（不是 409、也不是插话），用户主动切档才走 steering。
 */
import { describe, expect, it } from 'vitest'

import {
  busyPlacements,
  interjectLabel,
  interjectTitle,
  runningHint,
  sendButtonAria,
  sendButtonLabel,
  sendButtonTitle,
  sendIntent,
} from '../../src/composer/send.ts'

describe('sendIntent：先命令、再运行态、最后新消息', () => {
  it('空闲时发新消息，文本两端空白被去掉', () => {
    expect(sendIntent({ text: '  你好 ', running: false, sendWhileBusy: 'queued' })).toEqual({
      kind: 'chat',
      text: '你好',
    })
  })

  it('运行中默认排队（不是直接 /chat，那会 409）', () => {
    expect(sendIntent({ text: '再问一句', running: true, sendWhileBusy: 'queued' })).toEqual({
      kind: 'queue',
      text: '再问一句',
      placement: 'queued',
    })
  })

  it('偏好改成插话时运行中投插话', () => {
    expect(sendIntent({ text: '改方向', running: true, sendWhileBusy: 'steering' })).toEqual({
      kind: 'queue',
      text: '改方向',
      placement: 'steering',
    })
  })

  it('斜杠命令跑着也照旧执行（它是对会话做的事，不进队列）', () => {
    expect(sendIntent({ text: '/title 新名字', running: true, sendWhileBusy: 'queued' })).toEqual({
      kind: 'command',
      name: 'title',
      line: '/title 新名字',
    })
  })

  it('待发队列里用户自己排的那条不会被再排一次', () => {
    const intent = sendIntent({ text: '  ', running: true, sendWhileBusy: 'steering' })
    expect(intent).toEqual({ kind: 'empty' })
  })

  it('绝对路径不算命令（名字规则要求小写字母开头）', () => {
    expect(sendIntent({ text: '/Users/zhangzhi 看下这个目录', running: false, sendWhileBusy: 'queued' })).toEqual({
      kind: 'chat',
      text: '/Users/zhangzhi 看下这个目录',
    })
  })

  it('纯空白什么都不做', () => {
    expect(sendIntent({ text: ' \n\t ', running: false, sendWhileBusy: 'queued' })).toEqual({ kind: 'empty' })
    expect(sendIntent({ text: '', running: true, sendWhileBusy: 'queued' })).toEqual({ kind: 'empty' })
  })
})

describe('busyPlacements：两档必须互补', () => {
  it('queued 偏好下主键排队、副键插话', () => {
    expect(busyPlacements('queued')).toEqual({ main: 'queued', alt: 'steering' })
  })

  it('steering 偏好下主键插话、副键排队', () => {
    expect(busyPlacements('steering')).toEqual({ main: 'steering', alt: 'queued' })
  })
})

describe('按钮文案与运行提示', () => {
  it('空闲时主键标签为空（CSS 的 :empty 收起标签、露出箭头）', () => {
    expect(sendButtonLabel(false, 'queued')).toBe('')
    expect(sendButtonLabel(false, 'steering')).toBe('')
  })

  it('运行中主键标签显示当前档位', () => {
    expect(sendButtonLabel(true, 'queued')).toBe('排队')
    expect(sendButtonLabel(true, 'steering')).toBe('插话')
  })

  it('aria 与 title 跟着档位走（读屏也能听出这一下会发生什么）', () => {
    expect(sendButtonAria(false, 'queued')).toBe('发送')
    expect(sendButtonAria(true, 'queued')).toBe('排队')
    expect(sendButtonAria(true, 'steering')).toBe('插话')
    expect(sendButtonTitle(false, 'queued')).toBe('发送（Enter）')
    expect(sendButtonTitle(true, 'queued')).toContain('这一回合跑完')
    expect(sendButtonTitle(true, 'steering')).toContain('下一次 request')
  })

  it('插话/排队按钮给的永远是另一档', () => {
    expect(interjectLabel(busyPlacements('queued').alt)).toBe('插话')
    expect(interjectLabel(busyPlacements('steering').alt)).toBe('排队')
    expect(interjectTitle('steering')).toContain('立刻改方向')
    expect(interjectTitle('queued')).toContain('这一回合之后')
  })

  it('运行提示说清 Enter 现在做哪一档，并带上已排队条数', () => {
    expect(runningHint({ main: 'queued', queueCount: 0 })).toBe('运行中：Enter 投进待发队列，这一回合跑完接着做')
    expect(runningHint({ main: 'queued', queueCount: 2 })).toContain('（待发 2 条）')
    expect(runningHint({ main: 'steering', queueCount: 1 })).toBe(
      '运行中：Enter 插话——下一次请求前就投进去（待发 1 条）',
    )
  })
})
