import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 清理 } from '../support/cleanup.ts'

import {
  MIN_未建行,
  MIN_源文件,
  原则文档,
  未建表行,
  检查,
  检查文档骨架,
  检查未建清单,
  扫描协议字面量,
  selfTest,
  走文件,
} from '../../../../scripts/check-principles.ts'

/**
 * 闸：`check:principles`（`scripts/check-principles.ts`，`spec/agent-architecture-principles.md`）——
 * 把五条架构原则里**能机械判**的部分接进 `check`：协议字面量收口在 `llm/` + 原则文档的未建清单双向穷尽。
 *
 * 判据形态照 `packages/core/test/scripts/architecture.test.ts`（同族闸的既有范式）：
 * **起真子进程跑闸断言退出码** + **调导出的纯函数断言判定**；fixture 一律临时目录，不依赖本仓现状。
 * ★ = 最关键的那几条。
 */

const 脚本 = join(process.cwd(), 'scripts', 'check-principles.ts')

function runGate(args: string[] = [], cwd = process.cwd()): { code: number; out: string } {
  try {
    const out = execFileSync('node', [脚本, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string }
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

/** 合法原则文档：五条原则各有判据、正文 3 处【未建】与清单 3 行一一对应。 */
function 合法文档(): string {
  return [
    '# 原则（夹具）',
    '',
    '| 标记 | 含义 |',
    '|---|---|',
    '| 【未建】 | 如实记账（表格里的标记是解释，不是一条声明） |',
    '',
    '## 原则一：甲',
    '',
    '1.【闸】协议字面量收口在 llm 层。',
    '',
    '## 原则二：乙',
    '',
    '1.【闸】层序闸禁止编排依赖宿主。',
    '',
    '## 原则三：丙',
    '',
    '1.【落地】事件日志重放。',
    '2.【未建】分布式工作区。',
    '',
    '## 原则四：丁',
    '',
    '1.【落地】sandbox 探针。',
    '2.【未建】短期凭证。',
    '',
    '## 原则五：戊',
    '',
    '1.【闸】评测基线。',
    '2.【未建】prompt 版本指纹。',
    '',
    '## 未建清单与触发条件',
    '',
    '| 能力 | 现状 | 触发条件 |',
    '|---|---|---|',
    '| 分布式工作区 | 单机 | 多 Runtime 并发写 |',
    '| 短期凭证 | 无 | 接入外部凭证 |',
    '| prompt 版本指纹 | 无 | 需要归因到提示改动 |',
    '',
  ].join('\n')
}

/** 铺一棵能过下限的夹具树：`MIN_源文件` 个源文件 + 一份原则文档。 */
async function 铺夹具(根: string, 文档 = 合法文档(), 违规源码 = false): Promise<void> {
  await mkdir(join(根, 'packages/core/src/agent'), { recursive: true })
  await mkdir(join(根, 'packages/core/src/llm'), { recursive: true })
  await mkdir(join(根, 'spec'), { recursive: true })
  for (let i = 0; i < MIN_源文件 - 1; i += 1) await writeFile(join(根, 'packages/core/src/agent', `f${i}.ts`), '')
  await writeFile(join(根, 'packages/core/src/agent/real.ts'), 'export const x = 1\n')
  if (违规源码) await writeFile(join(根, 'packages/core/src/agent/bad.ts'), "const 协议 = 'anthropic'\n")
  await writeFile(join(根, 原则文档), 文档)
}

const 临时们: string[] = []

async function 新根(): Promise<string> {
  const 根 = await mkdtemp(join(tmpdir(), 'daluo-principles-'))
  临时们.push(根)
  return 根
}

afterEach(async () => {
  for (const 根 of 临时们.splice(0)) await 清理(根)
})

describe('check:principles', () => {
  it('★ [P1] 真仓零违规，且自报受检面（防空集上的真命题）', () => {
    const { code, out } = runGate()
    expect(code).toBe(0)
    expect(out).toContain('个源文件')
    expect(out).toContain('条原则')
    expect(out).toContain('条未建记账')
  })

  it('★ [P1] 协议字面量在 agent/ 下违规、同一份内容在 llm/ 下合法（同一判定的两种结果）', () => {
    const 内容 = "const 协议 = 'anthropic'\n"
    const 越界 = 扫描协议字面量('packages/core/src/agent/policy.ts', 内容)
    expect(越界).toHaveLength(1)
    expect(越界[0]?.行).toBe(1)
    expect(越界[0]?.说明).toContain('llm 层')
    expect(扫描协议字面量('packages/core/src/llm/client.ts', 内容)).toEqual([])
  })

  it('★ [P1] 注释里的自然语言不算字面量（只认带引号的）', () => {
    expect(扫描协议字面量('packages/core/src/agent/x.ts', '// 这是 anthropic 的说明\n')).toEqual([])
  })

  it('★ [P2] 正文【未建】与清单行数不等即违规（缺行、孤儿行两种都报）', () => {
    const 缺行 = 合法文档().replace('| 短期凭证 | 无 | 接入外部凭证 |\n', '')
    expect(检查未建清单(缺行).some((p) => p.说明.includes('正文 3 处【未建】，清单表 2 行'))).toBe(true)
    const 孤儿行 = 合法文档().replace('2.【未建】短期凭证。\n', '')
    expect(检查未建清单(孤儿行).some((p) => p.说明.includes('正文 2 处【未建】，清单表 3 行'))).toBe(true)
  })

  it('★ [P2] 表格图例里的【未建】不算声明（否则「怎么读」那行会永久假红）', () => {
    const 文本 = 合法文档()
    expect(未建表行(文本)).toHaveLength(3)
    expect(检查未建清单(文本)).toEqual([])
  })

  it('★ [P2] 清单行缺触发条件即违规', () => {
    const 空 = 合法文档().replace('| 短期凭证 | 无 | 接入外部凭证 |', '| 短期凭证 | 无 |  |')
    expect(检查未建清单(空).some((p) => p.说明.includes('没有触发条件'))).toBe(true)
  })

  it('★ [P3] 文档骨架：缺原则标题 / 某条只有评审项 / 点名了不存在的 spec，都违规', () => {
    const 缺标题 = 合法文档().replace('## 原则四：丁', '## 四')
    expect(检查文档骨架(缺标题, () => true).some((p) => p.说明.includes('缺少「## 原则四：」'))).toBe(true)

    const 无判据 = 合法文档().replace('1.【闸】层序闸禁止编排依赖宿主。', '1. 层序闸禁止编排依赖宿主。')
    expect(检查文档骨架(无判据, () => true).some((p) => p.说明.includes('没有任何【闸】/【落地】判据'))).toBe(true)

    const 死链 = `${合法文档()}见 \`spec/ghost.md\`。\n`
    expect(检查文档骨架(死链, () => false).some((p) => p.说明.includes('不存在的 spec：spec/ghost.md'))).toBe(true)
    expect(检查文档骨架(死链, () => true)).toEqual([])
  })

  it('★ [P4] 受检面塌陷 ⇒ 退出码 2，不是「通过」', async () => {
    const 根 = await 新根()
    await mkdir(join(根, 'spec'), { recursive: true })
    await mkdir(join(根, 'packages/core/src/agent'), { recursive: true })
    await writeFile(join(根, 'packages/core/src/agent/only.ts'), '')
    await writeFile(join(根, 原则文档), 合法文档())
    expect(检查(根).退出码).toBe(2)
    expect(runGate([`--root=${根}`], 根).code).toBe(2)
  })

  it('★ [P4] 文档缺失 ⇒ 退出码 2（受检面不在，不是通过）', async () => {
    const 根 = await 新根()
    await 铺夹具(根)
    await rm(join(根, 原则文档))
    expect(检查(根).退出码).toBe(2)
  })

  it('★ [P4] 自检：注入「永远判无违规」的判定 ⇒ 必须判失效', () => {
    expect(selfTest((_文件: string, _内容: string) => [])).toEqual({
      ok: false,
      reason: '违规样本没有被判违规 —— 判定已失效，闸门拦不住任何东西',
    })
    expect(selfTest()).toEqual({ ok: true })
  })

  it('★ 真子进程端到端：合法夹具 ⇒ 0；注入协议字面量 ⇒ 1 且点名文件', async () => {
    const 好 = await 新根()
    await 铺夹具(好)
    const 绿 = runGate([`--root=${好}`], 好)
    expect(绿.code).toBe(0)
    expect(绿.out).toContain(`已扫 ${MIN_源文件} 个源文件`)

    const 坏 = await 新根()
    await 铺夹具(坏, 合法文档(), true)
    const 红 = runGate([`--root=${坏}`], 坏)
    expect(红.code).toBe(1)
    expect(红.out).toContain('packages/core/src/agent/bad.ts:1')
  })

  it('走文件只收 .ts 且路径可复现', async () => {
    const 根 = await 新根()
    await 铺夹具(根)
    const 文件们 = 走文件(根, 'packages/core/src')
    expect(文件们).toContain('packages/core/src/agent/real.ts')
    expect(文件们.every((f) => f.endsWith('.ts'))).toBe(true)
    expect(走文件(根, 'packages/core/src/不存在')).toEqual([])
  })

  it('未建行下限是非零的（0 行的表会让「正文 0 处【未建】」恒真）', () => {
    expect(MIN_未建行).toBeGreaterThan(0)
  })
})
