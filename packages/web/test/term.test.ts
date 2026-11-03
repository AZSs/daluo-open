import { describe, expect, it } from 'vitest'

import { stripAnsi } from '../src/term.ts'

describe('stripAnsi（终端输出的只读清洗）', () => {
  it('去掉 CSI 颜色/光标序列，保留可见文字与换行', () => {
    expect(stripAnsi('\u001b[01;32m➜\u001b[00m daluo\n\u001b[Kdone')).toBe('➜ daluo\ndone')
  })

  it('去掉 OSC（窗口标题）与单字符转义，不误伤正文', () => {
    expect(stripAnsi('\u001b]0;title\u0007hello\u001b(Bworld')).toBe('helloworld')
  })

  it('没有转义时原样返回（幂等）', () => {
    expect(stripAnsi('plain text\n$ echo')).toBe('plain text\n$ echo')
  })
})
