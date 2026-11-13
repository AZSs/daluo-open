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

  it('★ 前缀必须有**路径边界**：`/Users/z/code` 不吃 `/Users/z/codegen`（纯子串替换会失真）', () => {
    // 替换器是导出函数：本调用点的路径都是 `join(dir, name + '.md')`，触发不了；接在别的错误出口就会踩。
    // 方向上是安全的（泄漏被换掉了），但 `<workspace>gen/x.md` 是**失真**，不是脱敏。
    expect(redactServerPaths('/Users/z/codegen/x.md', { root: '/Users/z/code' })).toBe('/Users/z/codegen/x.md')
    expect(redactServerPaths('/app/x.md 与 /a', { root: '/a' }), '结尾处仍算命中').toBe('/app/x.md 与 <workspace>')
    // 正向对照：真子路径照换（否则「不换」可能只是整个函数没生效）
    expect(redactServerPaths('/Users/z/code/x.md', { root: '/Users/z/code' })).toBe('<workspace>/x.md')
    expect(redactServerPaths('读 /a/x.md', { root: '/a' })).toBe('读 <workspace>/x.md')
  })

  it('极端前缀不动手：root 是 `/`、尾斜杠、缺项 —— 都不许把整段文字撕碎', () => {
    const text = '路径 /a/b.md 与 /c/d.md'
    expect(redactServerPaths(text, { root: '/' }), 'root=/ 换掉会把每个斜杠都变成占位符').toBe(text)
    expect(redactServerPaths(text, { root: '/a/' }), '尾斜杠归一化后仍保留分隔符').toBe('路径 <workspace>/b.md 与 /c/d.md')
    expect(redactServerPaths(text, {}), '什么都没给 ⇒ 原样').toBe(text)
    expect(redactServerPaths('无路径的普通错误', { root: '/w', configDir: '/cfg' })).toBe('无路径的普通错误')
  })
})
