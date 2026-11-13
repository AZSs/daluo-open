import { describe, expect, it } from 'vitest'

import { redactServerPaths } from '../src/redact-paths.ts'

/**
 * 响应路径脱敏（`spec/agent-profiles.md`「错误一律 400」）：一处管全部 throw 点。
 *
 * 三条要钉的：①前缀被换掉、**后半段还在**（可定位性）；②`configDir` 落在 `root` 之内时长的先换
 * （否则 `root` 先吃掉了公共前缀，`<config>` 永远出不来）；③极端前缀（`/`、尾斜杠差异）不把文字撕碎。
 */
describe('redactServerPaths', () => {
  it('把 root / configDir 换成占位符，保留相对后半段', () => {
    const text = 'agent 档超过 65536 字节上限：/w/.daluo/agents/x.md（正文会整份进 system）'
    expect(redactServerPaths(text, { root: '/w', configDir: '/cfg' }))
      .toBe('agent 档超过 65536 字节上限：<workspace>/.daluo/agents/x.md（正文会整份进 system）')
    expect(redactServerPaths('读 /cfg/agents/y.md 失败', { root: '/w', configDir: '/cfg' }))
      .toBe('读 <config>/agents/y.md 失败')
  })

  it('★ configDir 在 root 之内时长的先换（否则 <config> 永远出不来）', () => {
    const text = '/h/.config/daluo/agents/x.md 与 /h/proj/.daluo/agents/y.md'
    expect(redactServerPaths(text, { root: '/h', configDir: '/h/.config/daluo' }))
      .toBe('<config>/agents/x.md 与 <workspace>/proj/.daluo/agents/y.md')
  })

  it('极端前缀不动手：root 是 `/`、尾斜杠、缺项 —— 都不许把整段文字撕碎', () => {
    const text = '路径 /a/b.md 与 /c/d.md'
    expect(redactServerPaths(text, { root: '/' }), 'root=/ 换掉会把每个斜杠都变成占位符').toBe(text)
    expect(redactServerPaths(text, { root: '/a/' }), '尾斜杠归一化后仍保留分隔符').toBe('路径 <workspace>/b.md 与 /c/d.md')
    expect(redactServerPaths(text, {}), '什么都没给 ⇒ 原样').toBe(text)
    expect(redactServerPaths('无路径的普通错误', { root: '/w', configDir: '/cfg' })).toBe('无路径的普通错误')
  })
})
