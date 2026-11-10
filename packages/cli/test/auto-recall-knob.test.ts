/**
 * 自动召回开关（`G4-54` 消融实验的前置旋钮）的判据。
 *
 * 两件事要钉住：
 *  1. **判定本身**（缺省开 / 关的那些写法 / 坏值 fail loud / 命令行压过环境）；
 *  2. **接线不许漏一处**（五个装配点：run / chat / tui / MCP / server）。漏一处比没有旋钮更糟 ——
 *     对照实验的对照组是脏的，而读数看上去完全正常（这坑在本仓有过先例：壳层加依赖字段要串多处）。
 *     故第 2 组是**源码扫描**：任何一处 `autoRecall: {` 装配，同文件必须出现 `自动召回开着`。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { 自动召回开着, 自动召回旋钮 } from '../../core/src/agent/auto-recall-knob.ts'

describe('判定：自动召回开着', () => {
  it('不设 / 空值 → 开（缺省行为一个字不动）', () => {
    expect(自动召回开着({})).toBe(true)
    expect(自动召回开着({ [自动召回旋钮]: '' })).toBe(true)
    expect(自动召回开着({ [自动召回旋钮]: '   ' })).toBe(true)
  })

  it('关的四种写法都认（大小写不敏感）', () => {
    for (const v of ['0', 'false', 'off', 'no', 'FALSE', ' Off ']) {
      expect(自动召回开着({ [自动召回旋钮]: v }), v).toBe(false)
    }
  })

  it('开的写法也认（显式打开时不被误判成关）', () => {
    for (const v of ['1', 'true', 'on', 'yes']) {
      expect(自动召回开着({ [自动召回旋钮]: v }), v).toBe(true)
    }
  })

  it('★ 坏值 fail loud（不许静默当开：那会让对照组静默失效）', () => {
    expect(() => 自动召回开着({ [自动召回旋钮]: 'abc' })).toThrow(/DALUO_AUTO_RECALL=abc/)
    expect(() => 自动召回开着({ [自动召回旋钮]: '2' })).toThrow(/不认识/)
  })

  it('★ 命令行压过环境变量（人的当下意图优先）', () => {
    expect(自动召回开着({ [自动召回旋钮]: '1' }, { 命令行关: true })).toBe(false)
    expect(自动召回开着({}, { 命令行关: true })).toBe(false)
    // 命令行没关时仍按环境变量走
    expect(自动召回开着({ [自动召回旋钮]: '0' }, { 命令行关: false })).toBe(false)
  })
})

describe('★ 接线守卫：任何一处装配 autoRecall 都必须过这道开关', () => {
  /** 装配面：CLI 与 server 的 src（外壳到底盘，都在这里）。 */
  const 根 = resolve(import.meta.dirname, '../../..')

  function 所有源文件(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name)
      if (entry.isDirectory()) 所有源文件(p, out)
      else if (entry.name.endsWith('.ts')) out.push(p)
    }
    return out
  }

  it('五个装配点都在、且**每一处**都先问开关（漏一处 = 对照组是脏的）', () => {
    const files = [...所有源文件(join(根, 'packages/cli/src')), ...所有源文件(join(根, 'packages/server/src'))]
    const 装配点: string[] = []
    const 漏问的: string[] = []
    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!line.includes('autoRecall: {')) return
        装配点.push(`${file}:${i + 1}`)
        // 判「**这一处**问没问」而不是「这个文件里有没有」：同文件里别处的调用会替漏接的那处背书
        // （先前那版就是这么写的：只要文件里出现过 `自动召回开着(` 就算过）。
        // 允许两种形态：现场判定（`自动召回开着(`）与装配期算好的字段（`s.自动召回`）。
        const 窗口 = lines.slice(Math.max(0, i - 3), i + 1).join('\n')
        if (!窗口.includes('自动召回开着(') && !窗口.includes('s.自动召回')) 漏问的.push(`${file}:${i + 1}`)
      })
    }
    // 扫描面塌陷 = 闸失效（空集上的「零违规」是真命题，不是通过）
    expect(装配点.length).toBeGreaterThanOrEqual(5)
    expect(漏问的).toEqual([])
  })

  it('★ 三个 CLI 入口都接了这个 flag，且 tui 的每处 `buildSession` 都把开关传下去', () => {
    // 上一条守卫只钉住「装配点问没问」，钉不住「flag 有没有从命令行传到那里」——
    // `tuiOnce`（`daluo tui "<prompt>"` 的一次性路径）就漏接过一次：flag 解析了、没往下传，
    // 用户写了 `--no-auto-recall` 却照样注入，正是本仓最恨的「写了却不生效」。
    const 读 = (rel: string): string => readFileSync(join(根, 'packages/cli/src', rel), 'utf8')
    for (const rel of ['run.ts', 'chat.ts', 'tui/tui.ts']) {
      expect(读(rel).includes("flags.has('no-auto-recall')"), `${rel} 没把这个 flag 接进判定`).toBe(true)
    }
    const 漏传 = 读('tui/tui.ts')
      .split('\n')
      .filter((line) => line.includes('buildSession(') && !line.includes('export'))
      // 两种合法形态：直接传命令行判定，或传已解析好的形参
      .filter((line) => !line.includes("no-auto-recall") && !line.includes('命令行关自动召回'))
    expect(漏传).toEqual([])
  })
})
