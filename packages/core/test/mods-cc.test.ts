import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { Raster, Text } from '../src/mods/cc/elements.ts'
import { 启动CcMod } from '../src/mods/cc/runtime.ts'

/**
 * **CC mods 吸收层**（spec/mods-cc.md）：社区 `register(on, options)` + `($, e, next)`。
 * 用 DSH 仓库里 token-weather 的发布模块原样跑（只换宿主 facts），证明不是纸面兼容。
 */
const 夹具 = (p: string): string => fileURLToPath(new URL(`./fixtures/cc-plugins/${p}`, import.meta.url))

async function tokenWeather() {
  return await 启动CcMod({
    modId: 'token-weather',
    modulePath: 夹具('token-weather/hooks/token-weather.mjs'),
    facts: {
      sessionId: 's1',
      cwd: '/tmp/work',
      usage: async () => ({ context: { tokens: 40_000, window: 200_000, percent: 20 } }),
    },
  })
}

describe('CC mods 吸收层（AC-1..）', () => {
  it('[AC-1] ★ token-weather 原样加载：session.start/turn.complete 写入 state，ui.render 出 band', async () => {
    const m = await tokenWeather()
    try {
      await m.派发('session.start', {})
      await m.派发('turn.complete', {})
      const tree = await m.渲染({ component: 'AbovePrompt', props: { bodyColumns: 100, hasSurvey: false } })
      expect(tree).toBeTruthy()
      const 文本 = JSON.stringify(tree)
      expect(文本).toContain('Clear')
      expect(文本).toContain('20% of context')
      // hasSurvey 时让位（next 链语义）
      expect(await m.渲染({ component: 'AbovePrompt', props: { bodyColumns: 100, hasSurvey: true } })).toBeUndefined()
    } finally {
      m.释放()
    }
  }, 10_000)

  it('[AC-2] ★ matcher + next 链 + deny；prompt 改写；元素表可用', async () => {
    const m = await 启动CcMod({
      modId: 'cc-guard',
      modulePath: 夹具('cc-guard/hooks/guard.mjs'),
      facts: { sessionId: 's1', cwd: '/tmp/work' },
    })
    try {
      expect(await m.派发('tool.call', { tool: 'Bash', command: 'rm -rf /tmp/x' })).toEqual({ deny: 'guard: rm -rf blocked' })
      // 链底给 `{}`（CC 的 tool.call handler 会读 next() 的工具结果对象）
      expect(await m.派发('tool.call', { tool: 'Bash', command: 'ls' })).toEqual({})
      expect(await m.派发('prompt.submit', { text: 'hi' })).toEqual({ text: 'hi [cc]' })
      const tree = await m.渲染({ component: 'AbovePrompt', props: {} })
      expect(JSON.stringify(tree)).toContain('GUARD')
    } finally {
      m.释放()
    }
  })

  it('[AC-3] ★ 未服务的 $ 成员点名报错（不静默降级），并记录缺口', async () => {
    const m = await 启动CcMod({
      modId: 'cc-guard',
      modulePath: 夹具('cc-guard/hooks/guard.mjs'),
      facts: { sessionId: 's1', cwd: '/tmp/work' },
      日志: () => {},
    })
    try {
      await m.派发('tool.call', { tool: 'Bash', command: 'gap' })
      expect(m.缺口).toContain('process.run')
    } finally {
      m.释放()
    }
  })

  it('[AC-8] ★ 嵌套 Text 扁平化成可读文本（CC 允许 Text 套 Text）', () => {
    const inner = Text({ children: 'world', bold: true })
    expect((Text({ children: ['hello ', inner, '!'] }) as { text?: string }).text).toBe('hello world!')
  })

  it('[AC-19] ★ CC Raster 的 base64 cells 解码成纯文本矩阵', () => {
    const 字节 = Buffer.alloc(24)
    const 视 = new DataView(字节.buffer)
    视.setUint32(0, 'A'.codePointAt(0)!, true)
    视.setUint32(12, 'B'.codePointAt(0)!, true)
    const 节点 = Raster({ cells: 字节.toString('base64'), columns: 2, rows: 1 }) as { cells?: string }
    expect(节点.cells).toBe('AB')
    // 非该形状的纯文本原样保留
    expect((Raster({ cells: 'ab', columns: 2, rows: 1 }) as { cells?: string }).cells).toBe('ab')
  })
})
