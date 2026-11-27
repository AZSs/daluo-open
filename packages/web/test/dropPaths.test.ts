import { describe, expect, it } from 'vitest'

import { 追加路径, 拖入绝对路径 } from '../src/dropPaths.ts'

const 桥 = (extra: Record<string, unknown>): Record<string, unknown> => ({
  daluoDesktop: { pickDirectory: async () => null, ...extra },
})

describe('[AC-24] 拖入取绝对路径（D-10）', () => {
  it('★ Web 载体（没有桥）⇒ 空数组（浏览器行为一个字不交）', () => {
    expect(拖入绝对路径({ 文件们: [{ name: 'a' } as File], uriList: 'file:///a' }, undefined)).toEqual([])
  })

  it('★ 主通道：真 File 走 pathForFile', () => {
    const scope = 桥({ pathForFile: (f: File) => `/abs/${f.name}` })
    expect(拖入绝对路径({ 文件们: [{ name: 'a.txt' } as File], uriList: '' }, scope)).toEqual(['/abs/a.txt'])
  })

  it('★ 主通道拿不到（合成 File ⇒ 空串）⇒ 退回 uri-list 兜底', () => {
    const scope = 桥({ pathForFile: () => '', 拖入路径: () => ['/从uri/a.txt'] })
    expect(拖入绝对路径({ 文件们: [{ name: 'a.txt' } as File], uriList: 'file:///从uri/a.txt' }, scope)).toEqual(['/从uri/a.txt'])
  })

  it('★ 两条通道给了同一份 ⇒ **去重**（不许同一个文件出现两次）', () => {
    const scope = 桥({ pathForFile: () => '/a.txt', 拖入路径: () => ['/a.txt'] })
    expect(拖入绝对路径({ 文件们: [{ name: 'a.txt' } as File], uriList: 'file:///a.txt' }, scope)).toEqual(['/a.txt'])
  })
})

describe('[AC-25] 路径追加到输入框（D-10）', () => {
  it('★ 空文本：直接一行一条', () => {
    expect(追加路径('', ['/a', '/b'])).toBe('/a\n/b\n')
  })

  it('★ 已有文字：**换行隔开**（不粘在最后一句后面）', () => {
    expect(追加路径('帮我看这个', ['/a'])).toBe('帮我看这个\n/a\n')
  })

  it('★ 已经有换行结尾：不重复多加空行', () => {
    expect(追加路径('第一行\n', ['/a'])).toBe('第一行\n/a\n')
  })

  it('★ 同一个路径拖两次 ⇒ 不追加第二遍（输入框不该被灌重复行）', () => {
    const 一次 = 追加路径('', ['/a'])
    expect(追加路径(一次, ['/a'])).toBe(一次)
  })

  it('★ 空路径/空白丢弃', () => {
    expect(追加路径('', ['  ', ''])).toBe('')
  })
})
