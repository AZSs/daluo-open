import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  MIN_命令片段,
  取片段,
  判定,
  查接线,
  查绕过,
  像命令,
  受检文档,
  typecheck脚本,
  type 违规,
} from '../../../../scripts/check-entry-commands.ts'

/**
 * **入口命令闸**（`P1-13` 收口）：`tsc` 的唯一入口是 `npm run typecheck` → `scripts/typecheck.ts`
 * （共享 buildinfo + 跨进程锁）。绕过它手敲 `tsc` 的进程不受锁约束，并发时把 buildinfo 写坏
 * 而**没有任何一层会报**。
 *
 * 这条闸抓的不是代码而是**规范文档的口径**：`CLAUDE.md` 是 agent 与人的第一读物，
 * 它写 `npx tsc --noEmit` 就等于教人走旁路（已真实发生一次）。
 */

const 仓根 = join(import.meta.dirname, '..', '..', '..', '..')
const 有 = (vs: 违规[], k: 违规['kind']): boolean => vs.some((v) => v.kind === k)

/** 够撑过扫描面下限的合法文档。 */
const 合法文档 = Array.from({ length: MIN_命令片段 }, () => '`npm run typecheck`').join(' / ')

/** 合法入口脚本：真调用 `带锁运行` + 真把 `--tsBuildInfoFile` 当字面量传出去。 */
const 好脚本 = "await 带锁运行('/x.lock', () => run(['tsc', '--tsBuildInfoFile', 构建信息]))\n"

describe('入口命令闸（P1-13）', () => {
  it('★ 当前树上干净：CLAUDE.md 不含绕过入口的 tsc 命令，接线指向共享 buildinfo + 锁', () => {
    const 文档 = readFileSync(join(仓根, 受检文档), 'utf8')
    const 包 = JSON.parse(readFileSync(join(仓根, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
    const 脚本 = readFileSync(join(仓根, typecheck脚本), 'utf8')
    const 违规 = 判定(文档, 包.scripts?.typecheck, 脚本)
    expect(违规, 违规.map((v) => `${v.kind}：${v.detail}`).join('\n')).toEqual([])
  })

  it('★ 文档里写回 `npx tsc --noEmit` ⇒ 红（这正是修之前 CLAUDE.md 的原文）', () => {
    const 违规 = 判定(`${合法文档}\n- typecheck：\`npx tsc --noEmit\`\n`, `node ${typecheck脚本}`, 好脚本)
    expect(有(违规, 'bypass-typecheck'), JSON.stringify(违规)).toBe(true)
    expect(违规[0]?.detail).toContain('CLAUDE.md:2')
  })

  it('★ 显式带共享 buildinfo 的 tsc 命令不判（判定的是「绕过共享缓存」，不是「不许出现 tsc」）', () => {
    const 片段们 = 取片段('`tsc --noEmit --tsBuildInfoFile node_modules/.cache/tsbuildinfo`')
    expect(查绕过(片段们)).toEqual([])
  })

  it('★ 不带 flag 的 `tsc` 是「提到编译器」不是命令 —— 不判（防把正文判红）', () => {
    // `像命令` 故意宽（它以运行器开头也算），那是给**扫描面下限**用的；真正挡住误报的是
    // `查绕过` 要求片段里有 `--`（有 flag 才叫在敲命令）。
    expect(像命令('tsc')).toBe(true)
    expect(查绕过(取片段('各起一次 `tsc` 的 api-surface'))).toEqual([])
  })

  it('★ 接线被改回无锁版 ⇒ 红；入口脚本丢了硬件 ⇒ 红（两个方向）', () => {
    const 改回旁路 = 查接线('npx tsc --noEmit', 好脚本)
    expect(有(改回旁路, 'typecheck-wiring'), JSON.stringify(改回旁路)).toBe(true)
    expect(改回旁路.some((v) => v.detail.includes('必须是'))).toBe(true)

    const 缺硬件 = 查接线(`node ${typecheck脚本}`, 'const x = 1\n')
    expect(缺硬件).toHaveLength(2)
    expect(缺硬件.some((v) => v.detail.includes('--tsBuildInfoFile'))).toBe(true)
    expect(缺硬件.some((v) => v.detail.includes('带锁运行'))).toBe(true)

    expect(查接线(`node ${typecheck脚本}`, 好脚本)).toEqual([])
  })

  it('★ 只出现在**注释**里的锁/缓存参数不算数（这条判据来自一次真实假绿）', () => {
    // 第一版查接线用 `脚本源.includes('带锁运行')`：变异「把调用点改成别的函数」**照样绿**，
    // 因为注释里还留着这个词。现在要求真 CallExpression + 真 StringLiteral。
    const 注释骗子 = "// 这里本该 await 带锁运行(锁文件, …) 并传 '--tsBuildInfoFile'\nconst x = 1\n"
    const 违规 = 查接线(`node ${typecheck脚本}`, 注释骗子)
    expect(违规, JSON.stringify(违规)).toHaveLength(2)
  })

  it('★ 扫描面塌陷 ⇒ 闸门自身失效（不是「没有问题」）', () => {
    const 违规 = 判定('没有命令片段', `node ${typecheck脚本}`, 好脚本)
    expect(违规).toHaveLength(1)
    expect(违规[0]?.kind).toBe('low-surface')
  })
})
