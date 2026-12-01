/**
 * `/mods`（AC-32）：插件命令的 CLI 命令面——不带参数列出，带了就执行。
 *
 * 判据只钉**分派**这一层（回执文本 + 转给 manager 的调用），渲染面不在本文件。
 */
import { describe, expect, it } from 'vitest'

import { SLASH_COMMANDS } from '../src/tui/commands.ts'
import { readFile } from 'node:fs/promises'
import { dispatchCommand, type DispatchDeps, type DispatchMods } from '../src/tui/dispatch.ts'

function 假deps(over: { mods?: DispatchMods; 回执: string[] }): DispatchDeps {
  return {
    // 只走 `mods` 分支时其余依赖不会被碰：给会炸的桩，谁被调到就说明接线走偏了
    面板: new Proxy({}, { get: () => () => { throw new Error('不该调面板') } }) as never,
    切键位: () => { throw new Error('不该切键位') },
    退出: () => { throw new Error('不该退出') },
    清屏: () => { throw new Error('不该清屏') },
    回执: (text) => over.回执.push(text),
    打开状态面板: () => { throw new Error('不该开面板') },
    帮助正文: () => '',
    ...(over.mods === undefined ? {} : { mods: over.mods }),
  }
}

describe('/mods 命令（AC-32）', () => {
  it('[AC-32] ★ 命令表里有 mods，不带参数列出 id · 命令 — 说明', () => {
    expect(SLASH_COMMANDS.some((c) => c.name === 'mods')).toBe(true)
    const 回执: string[] = []
    dispatchCommand('mods', '', 假deps({
      回执,
      mods: {
        list: () => [{ id: 'a.tsx', commands: { hi: { description: '打招呼' }, bare: { description: '' } } }],
        run: () => ({}),
      },
    }))
    expect(回执[0]).toContain('a.tsx')
    expect(回执[0]).toContain('hi — 打招呼')
    expect(回执[0]).toContain('bare')
  })

  it('[AC-32] ★ /mods <id> <命令> [参数…] 把 id/命令/参数原样交给 manager', async () => {
    const 回执: string[] = []
    const 调用: [string, string, string][] = []
    dispatchCommand('mods', 'a.tsx hi 你 好', 假deps({
      回执,
      mods: {
        list: () => [],
        run: (id, name, args) => { 调用.push([id, name, args ?? '']); return {} },
      },
    }))
    await new Promise((r) => setTimeout(r, 0)) // 执行面已异步（隔离宿主），回执晚一个 tick
    expect(调用).toEqual([['a.tsx', 'hi', '你 好']])
    expect(回执).toEqual(['已执行 a.tsx · hi'])
  })

  it('[AC-32] ★ 执行错误透出原话；少参给用法；没有命令面如实说', async () => {
    const 回执: string[] = []
    dispatchCommand('mods', 'a.tsx nope', 假deps({
      回执,
      mods: { list: () => [], run: () => ({ 错误: '没有这条命令：nope' }) },
    }))
    await new Promise((r) => setTimeout(r, 0))
    expect(回执.at(-1)).toContain('没有这条命令：nope')

    dispatchCommand('mods', '只有id', 假deps({ 回执, mods: { list: () => [], run: () => ({}) } }))
    expect(回执.at(-1)).toContain('用法')

    dispatchCommand('mods', '', 假deps({ 回执 }))
    expect(回执.at(-1)).toContain('没有 mod 命令面')

    dispatchCommand('mods', '', 假deps({ 回执, mods: { list: () => [], run: () => ({}) } }))
    expect(回执.at(-1)).toContain('没有 mod 命令')
  })

  it('[AC-35] ★ 提示词命令的 argument-hint 出现在列表里', () => {
    const 回执: string[] = []
    dispatchCommand('mods', '', 假deps({
      回执,
      mods: {
        list: () => [{ id: 'demo', commands: { plan: { description: '做计划', argumentHint: '<目标>' } } }],
        run: () => ({}),
      },
    }))
    expect(回执[0]).toContain('plan <目标> — 做计划')
  })

  it('[AC-32] ★ 零命令的已装 mod：说「没有注册命令」，而不是「没这个 mod」', () => {
    const 回执: string[] = []
    dispatchCommand('mods', 'empty.tsx', 假deps({
      回执,
      mods: { list: () => [], ids: () => ['empty.tsx'], run: () => ({}) },
    }))
    expect(回执.at(-1)).toContain('没有注册命令')
  })

  it('[AC-32] ★ mod id 含空格也能定位；只给 id 列出该 mod 的命令；参数保留连续空格', () => {
    const 回执: string[] = []
    const 调用: [string, string, string][] = []
    const 命令面: DispatchMods = {
      list: () => [
        { id: 'a b.tsx', commands: { hi: { description: '带空格的 id' } } },
        { id: 'c.tsx', commands: { hi: { description: '别的' } } },
      ],
      run: (id, name, args) => { 调用.push([id, name, args ?? '']); return {} },
    }
    dispatchCommand('mods', 'a b.tsx hi 你  好', 假deps({ 回执, mods: 命令面 }))
    expect(调用).toEqual([['a b.tsx', 'hi', '你  好']])

    dispatchCommand('mods', 'c.tsx', 假deps({ 回执, mods: 命令面 }))
    expect(回执.at(-1)).toContain('c.tsx 的命令')
    expect(回执.at(-1)).toContain('hi — 别的')
  })

  it('[AC-9] ★ TUI 隔离开关接线：开关 / 就绪 / press 异步 / dispatch await', async () => {
    const 根 = new URL('../../../', import.meta.url)
    const tui = await readFile(new URL('packages/cli/src/tui/tui.ts', 根), 'utf8')
    expect(tui).toContain("process.env.DALUO_MODS_ISOLATE === '1'")
    expect(tui).toContain('createIsolatedModManager')
    expect(tui).toContain('await 隔离管理器.就绪')
    const app = await readFile(new URL('packages/cli/src/tui/app.ts', 根), 'utf8')
    expect(app).toContain('结果 instanceof Promise')
    const dispatch = await readFile(new URL('packages/cli/src/tui/dispatch.ts', 根), 'utf8')
    expect(dispatch).toContain('await 命令面.run')
  })

  it('[AC-5] ★ TUI 一轮里派发 turn.start / prompt.submit / turn.complete（成败都发）', async () => {
    const src = await readFile(new URL('../../../packages/cli/src/tui/tui.ts', import.meta.url), 'utf8')
    expect(src).toContain("钩子('turn.start'")
    expect(src).toContain("钩子('prompt.submit'")
    expect(src).toContain("钩子('turn.complete'")
    expect(src).toContain('ok: !失败')
  })
})
