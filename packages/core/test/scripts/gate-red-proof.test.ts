import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  判定结构,
  跑一条,
  真跑红,
  selfTest,
  默认判定组,
  MIN_注册表,
  type 现状,
  type 判定组,
} from '../../../../scripts/check-gates.ts'
import { 闸们, type 闸记载 } from '../../../../scripts/gate-registry.ts'

/**
 * 闸：`check:gates`（`scripts/check-gates.ts`，spec/gate-red-proof.md）—— **闸的闸**。
 *
 * 为什么值得有这条闸：6 个闸各自带自检，但**没有任何机制**保证「新闸也带」或「自检真的会红」。
 * 本条把「塞违规样本 → 变红（含退出码）」变成**每次 `npm run check` 都跑**的可复核事实。
 *
 * 判据形态照 `packages/core/test/scripts/source-budget.test.ts`（同族闸的既有范式）：
 * **起真子进程跑闸断言退出码** + **调导出的纯函数断言判定**；夹具一律用临时目录，不依赖本仓现状。
 * ★ = 最关键的那几条。
 */

/** 注册表下限：**从闸本身 import**，不在这里抄一份（抄的那份会忘抬——2026-10-21 抬 13 时就漏了）。 */
const 下限 = MIN_注册表
const 脚本 = join(process.cwd(), 'scripts', 'check-gates.ts')

function 跑闸(cwd = process.cwd()): { 码: number; 输出: string } {
  try {
    const 出 = execFileSync('node', [脚本], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 300_000,
    })
    return { 码: 0, 输出: 出 }
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string }
    return { 码: e.status ?? -1, 输出: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

/** 造一条最小记载（判据只关心「判定怎么读它」，不关心它是不是真闸）。 */
function 记载(over: Partial<闸记载> = {}): 闸记载 {
  return {
    脚本: 'scripts/check-erasable.ts',
    npm脚本: 'check:erasable',
    违规退出码: 1,
    失效退出码: 2,
    造夹具: (根) => ({ cwd: 根, 参数: [] }),
    ...over,
  }
}

/** 合成记载（条数 = 下限），三向自洽。 */
function 合成表(): 闸记载[] {
  return Array.from({ length: 下限 }, (_, i) =>
    记载({ 脚本: `scripts/check-合成${i}.ts`, npm脚本: `check:合成${i}` }))
}

/** 一份三向一致的现状（各用例只覆盖自己关心的那一处）。 */
function 现状(over: Partial<现状> = {}): 现状 {
  const 注册表 = over.注册表 ?? 合成表()
  return {
    仓根: '/tmp/(判据)',
    文件集: 注册表.map((记) => 记.脚本),
    命令集: new Map(注册表.map((记) => [记.npm脚本, `node ${记.脚本}`])),
    注册表,
    ...over,
  }
}

const 临时目录: string[] = []
async function 新临时目录(): Promise<string> {
  const 根 = await mkdtemp(join(tmpdir(), 'daluo-gates-'))
  临时目录.push(根)
  return 根
}
afterEach(async () => {
  while (临时目录.length > 0) {
    const 根 = 临时目录.pop()
    if (根 !== undefined) await rm(根, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
})

describe('闸：闸的闸（G10-13）', () => {
  it('★ G1 三向穷尽：多了一个没登记的闸 ⇒ 报违规', () => {
    const 违规 = 判定结构(现状({ 文件集: [...合成表().map((记) => 记.脚本), 'scripts/check-野闸.ts'] }))
    expect(违规.map((v) => v.detail).join('\n')).toContain('check-野闸.ts')
    expect(违规.length).toBeGreaterThan(0)
  })

  it('★ G1 三向穷尽：登记了却不在 check 链里 ⇒ 报违规（这个闸根本没在跑）', () => {
    const 条 = 合成表()
    const 违规 = 判定结构(现状({ 命令集: new Map(条.slice(1).map((记) => [记.npm脚本, `node ${记.脚本}`])) }))
    expect(违规.map((v) => v.detail).join('\n')).toContain(条[0]?.npm脚本 as string)
    expect(违规.length).toBeGreaterThan(0)
  })

  it('★ G1 三向穷尽：链里挂着一条不存在的闸 ⇒ 报违规', () => {
    const 条 = 合成表()
    const 违规 = 判定结构(现状({ 文件集: 条.slice(1).map((记) => 记.脚本) }))
    expect(违规.map((v) => v.detail).join('\n')).toContain(条[0]?.脚本 as string)
    expect(违规.length).toBeGreaterThan(0)
  })

  it('★ G1 三向穷尽：链里的命令指向别的闸 ⇒ 报违规（登记与实跑不一致）', () => {
    const 条 = 合成表()
    const 命令集 = new Map(条.map((记) => [记.npm脚本, `node ${记.脚本}`]))
    命令集.set(条[0]?.npm脚本 as string, `node ${条[1]?.脚本 as string}`)
    const 违规 = 判定结构(现状({ 命令集 }))
    expect(违规.map((v) => v.kind)).toContain('gate-not-in-chain')
  })

  it('★ G1 三向穷尽：链里挂着一条指向未登记闸的命令 ⇒ 报违规', () => {
    const 条 = 合成表()
    const 命令集 = new Map(条.map((记) => [记.npm脚本, `node ${记.脚本}`]))
    命令集.set('check:野', 'node scripts/check-野闸.ts')
    const 违规 = 判定结构(现状({ 命令集 }))
    expect(违规.map((v) => v.kind)).toContain('unregistered-gate')
    expect(违规.map((v) => v.detail).join('\n')).toContain('check-野闸.ts')
  })

  it('★ G1 正控：三向一致 ⇒ 零违规', () => {
    expect(判定结构(现状())).toEqual([])
  })

  it('★ G3 退出码分档：违规码与失效码相同 ⇒ 报违规（红与「闸自己坏了」分不开）', () => {
    const 条 = 合成表()
    const 违规 = 判定结构(现状({ 注册表: [记载({ ...(条[0] as 闸记载), 违规退出码: 2, 失效退出码: 2 }), ...条.slice(1)] }))
    expect(违规.map((v) => v.kind)).toContain('exit-code-collision')
  })

  it('★ G3 退出码分档：违规码为 0 ⇒ 报违规（0 是「通过」，不是「抓住人」）', () => {
    const 条 = 合成表()
    const 违规 = 判定结构(现状({ 注册表: [记载({ ...(条[0] as 闸记载), 违规退出码: 0 }), ...条.slice(1)] }))
    expect(违规.map((v) => v.kind)).toContain('exit-code-undefined')
  })

  it('★ G3 退出码分档：失效码为 0 ⇒ 报违规（「闸门自己坏了」不能算「通过」）', () => {
    const 条 = 合成表()
    const 违规 = 判定结构(现状({ 注册表: [记载({ ...(条[0] as 闸记载), 失效退出码: 0 }), ...条.slice(1)] }))
    expect(违规.map((v) => v.kind)).toContain('exit-code-undefined')
    expect(违规.map((v) => v.detail).join('\n')).toContain('闸门自己坏了')
  })

  it('★ G4 注册表塌陷 ⇒ 报违规（不是「三向穷尽在空集上通过」）', () => {
    const 违规 = 判定结构({ 仓根: '/tmp/(判据)', 文件集: [], 命令集: new Map(), 注册表: [] })
    expect(违规.map((v) => v.kind)).toContain('registry-collapsed')
  })

  it('★ G1 去重：同一处问题被注册表重复登记 ⇒ 只报一条', () => {
    const 条 = 合成表()
    const 重复 = [...条, 条[0] as 闸记载]
    const 文件集 = 条.slice(1).map((记) => 记.脚本)
    const 命令集 = new Map(重复.map((记) => [记.npm脚本, `node ${记.脚本}`]))
    const 违规 = 判定结构(现状({ 文件集, 命令集, 注册表: 重复 }))
    expect(违规.filter((v) => v.kind === 'missing-gate-file')).toHaveLength(1)
  })

  it('★ G2 真跑：声明的违规码与实际不符（声明 3、实际 1）⇒ 报违规', async () => {
    // P6 前拿退役的 check:templates 当被试；它随旧页删除后又换成 check-completeness
    // （夹具只需「违规样本真红 + 声明的码对不上」，与具体闸无关）。
    const 记 = 闸们.find((m) => m.脚本 === 'scripts/check-completeness.ts')
    expect(记).toBeDefined()
    const 违规 = await 跑一条({ ...(记 as 闸记载), 违规退出码: 3 }, true)
    expect(违规.map((v) => v.detail).join('\n')).toContain('3')
    expect(违规.length).toBeGreaterThan(0)
  }, 120_000)

  it('★ G2 正控：同一份填充**不注入违规** ⇒ 零违规（排掉「永远红的闸」也合格）', async () => {
    const 记 = 闸们.find((m) => m.脚本 === 'scripts/check-completeness.ts') as 闸记载
    expect(await 跑一条(记, false)).toEqual([])
  }, 120_000)

  it('★ G2 主证：注册表里**每一条**违规夹具都真的红（退出码 == 声明的违规码）', async () => {
    expect(闸们.length).toBe(下限)
    // **把每条结果展开进消息**（`U-31`）：`toEqual([])` 只印 `{ kind: 'false-positive', …(1) }`，
    // 看不出是哪条闸、也看不出它吐了什么 —— 负载下偶发时等于没有信息。
    const 红 = await 真跑红(闸们)
    expect(红, `有 ${String(红.length)} 条闸的红证明不成立：\n${JSON.stringify(红, null, 2)}`).toEqual([])
    // 非空洞：只把**一条**的声明改掉 ⇒ 必须被抓到。否则上面那句 `[]` 可能出自一个
    // 「永远返回空」的假判定（这种假过正是本片要防的）。
    const 一条 = { ...(闸们.find((记) => 记.脚本 === 'scripts/check-erasable.ts') as 闸记载), 违规退出码: 3 }
    expect((await 跑一条(一条, true)).length).toBeGreaterThan(0)
  }, 300_000)

  it('★ 内建自检：注入一个「永远放行」的判定 ⇒ 当场报失败', async () => {
    const 放行: 判定组 = { 结构: () => [], 真跑: async () => [] }
    expect((await selfTest(放行)).ok).toBe(false)
    expect((await selfTest({ 结构: 默认判定组.结构, 真跑: async () => [] })).ok).toBe(false)
    expect((await selfTest({ 结构: () => [], 真跑: 默认判定组.真跑 })).ok).toBe(false)
    expect((await selfTest()).ok).toBe(true)
  }, 120_000)

  it('真树下绿 + 自报读数（真跑全部闸）', () => {
    const { 码, 输出 } = 跑闸()
    // **把输出带进断言消息**（`U-31`）：这条红过一次却说不清是哪条闸红的（输出没进消息）。
    // 负载下偶发时，消息里必须有那条闸的名字与 `[red-missing]`/`[false-positive]`，否则只能靠猜。
    expect(码, `check:gates 在真树上没绿：\n${输出}`).toBe(0)
    expect(输出).toContain('已核')
    expect(输出).toContain('个闸')
  }, 180_000)

  it('闸门失效与「有闸没红过」分得开：读不到 package.json ⇒ exit 2（不是 1）', async () => {
    const 根 = await 新临时目录()
    const { 码, 输出 } = 跑闸(根)
    expect(码).toBe(2)
    expect(输出).toContain('闸门')
  }, 60_000)

  it('★ 端到端：合成仓里多一个未登记的闸 ⇒ 真跑闸 exit 1，并点名它', async () => {
    const 根 = await 新临时目录()
    await mkdir(join(根, 'scripts'), { recursive: true })
    await Promise.all([
      writeFile(join(根, 'scripts', 'check-erasable.ts'), 'process.exit(0)\n'),
      writeFile(join(根, 'scripts', 'check-野闸.ts'), 'process.exit(0)\n'),
      writeFile(
        join(根, 'package.json'),
        `${JSON.stringify({ scripts: { check: 'npm run check:erasable', 'check:erasable': 'node scripts/check-erasable.ts' } }, null, 2)}\n`,
      ),
    ])
    const { 码, 输出 } = 跑闸(根)
    expect(码).toBe(1)
    expect(输出).toContain('check-野闸.ts')
  }, 60_000)
})
