import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 判定, 相对文件, 抽旋钮, 旋钮名单违规 } from '../../../../scripts/check-config.ts'
import { 非旋钮, 旋钮们, 旋钮名 } from '../../../../scripts/config-registry.ts'
import { KNOB_NAMES_PATH, 序列化 as 序列化旋钮名单 } from '../../../../scripts/export-knob-names.ts'
import { 闸们 } from '../../../../scripts/gate-registry.ts'

/**
 * 闸：`check:config`（`scripts/check-config.ts`，`spec/config-guard.md`）——**环境变量旋钮的单一来源 + 双向穷尽**。
 *
 * 为什么值得有这条闸：环境变量是本仓**阻力最小**的配置面（写一行 `env.DALUO_X` 就生效，没有编译期检查）；
 * 补的正是上游「60 个 verify-*」里那一类「配置合法性」，而本仓既有的 6 条闸都不管它。
 *
 * 判据形态照同族的 `architecture.test.ts`：**起真子进程跑闸断言退出码** + 调导出纯函数断言判定；
 * fixture 用临时目录；★ = 最关键的那几条。
 */

const 脚本 = join(process.cwd(), 'scripts', 'check-config.ts')

function runGate(cwd = process.cwd()): { code: number; out: string } {
  try {
    const out = execFileSync('node', [脚本], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string }
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-config-gate-'))
  dirs.push(dir)
  return dir
}

describe('配置合法性闸（check:config）', () => {
  it('★ 纯函数：未登记 ⇒ 违规；僵尸条目 ⇒ 违规；落点不存在 ⇒ 违规', () => {
    const 未登记 = 判定(['DALUO_偷偷加的'], new Set(['DALUO_登记的']), process.cwd(), ['DALUO_偷偷加的', ...非旋钮.map((n) => n.模式)])
    expect(未登记.some((v) => v.kind === 'unregistered-knob')).toBe(true)

    const 僵尸 = 判定([...旋钮名], 旋钮名, process.cwd(), [...旋钮名, ...非旋钮.map((n) => n.模式)])
    expect(僵尸.some((v) => v.kind === 'stale-entry'), '把注册表原样喂进去不该报僵尸').toBe(false)

    const 只剩一个 = 判定(['DALUO_SESSION_MAX_TURNS'], 旋钮名, process.cwd(), ['DALUO_SESSION_MAX_TURNS', ...非旋钮.map((n) => n.模式)])
    expect(只剩一个.filter((v) => v.kind === 'stale-entry').length, '登记了 40 个只读到 1 个 ⇒ 其余 39 条都是僵尸').toBe(旋钮们.length - 1)

    const 落点丢 = 判定(['DALUO_SESSION_MAX_TURNS'], new Set(['DALUO_SESSION_MAX_TURNS']), '/不存在的仓根', ['DALUO_SESSION_MAX_TURNS'])
    expect(落点丢.some((v) => v.kind === 'missing-spec')).toBe(true)
  })

  it('★ 抽旋钮：两种读法都抓（字符串字面量 + 属性访问），前缀 / 常量 / 模板占位不抓', () => {
    const 命中 = 抽旋钮("const a = env.DALUO_SESSION_MAX_TURNS\nconst b = process.env['DALUO_PROFILE']\n")
    expect(命中).toEqual(['DALUO_PROFILE', 'DALUO_SESSION_MAX_TURNS'])
    // 拼名用的裸前缀、导出常量、UI 模板占位都不算旋钮
    expect(抽旋钮("const k = `DALUO_LLM_${suffix}`\nconst v = DALUO_FORMAT_VERSION\nconst m = '__DALUO_BRAND_MARK_BOX__'\n")).toEqual([])
    // `\b` 会漏掉前置下划线的占位符——这条钉住那个坑（改用「前一字符不是字母数字」）
    expect(抽旋钮('__DALUO_BRAND_MARK_PATH__')).toEqual([])
  })

  it('★ 真树下绿：退出码 0，且自报读了几个源文件 / 几个旋钮（防「空集上的真命题」）', () => {
    const r = runGate()
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/已扫 \d+ 个源文件 \/ \d+ 个旋钮/)
  })

  it('★ 夹具里真跑：合法 ⇒ 0；**塞一个没登记的旋钮 ⇒ 1**（这条闸真能抓住它声称抓的东西）', async () => {
    const 记载 = 闸们.find((g) => g.脚本 === 'scripts/check-config.ts')
    expect(记载, '闸必须登记在 scripts/gate-registry.ts 里（G10-13：每条闸都得能证明自己会红）').toBeDefined()

    const 合法根 = await tempDir()
    const 合法 = runGate(记载!.造夹具(合法根, false).cwd)
    expect(合法.code, 合法.out).toBe(0)

    const 违规根 = await tempDir()
    const 违规 = runGate(记载!.造夹具(违规根, true).cwd)
    expect(违规.code).toBe(1)
    expect(违规.out).toContain('unregistered-knob')
  })

  it('★ 运行期旋钮名单（issue #45）：漂了 ⇒ 违规、缺文件 ⇒ 违规、与注册表一致 ⇒ 无', async () => {
    const 根 = await tempDir()
    mkdirSync(join(根, 'packages/core/src/config'), { recursive: true })
    // 缺文件：运行期那句告警就没有判据了，必须红
    expect(旋钮名单违规(根).map((v) => v.kind), '缺文件却没红').toEqual(['stale-knob-names'])
    writeFileSync(join(根, KNOB_NAMES_PATH), 'export const 已知旋钮名: readonly string[] = []\n')
    expect(旋钮名单违规(根).map((v) => v.kind), '空名单没被判漂移（空集上的「一致」是真命题）').toEqual(['stale-knob-names'])
    writeFileSync(join(根, KNOB_NAMES_PATH), 序列化旋钮名单())
    expect(旋钮名单违规(根), '正确内容被误报').toEqual([])
  })

  it('★ 生成物不许进受检面：`knob-names.generated.ts` 逐字列了全部旋钮名，收进来会让 P2（僵尸）永久绿', () => {
    const 文件 = 相对文件(process.cwd())
    // 阳性前提：受检面本身是满的（否则「不含生成物」是空集上的真命题）
    expect(文件.length).toBeGreaterThanOrEqual(200)
    expect(文件.some((f) => f.endsWith('packages/core/src/agent/tool-dispatch.ts'))).toBe(true)
    expect(文件.filter((f) => f.endsWith('.generated.ts'))).toEqual([])
  })

  it('★ 扫描面塌陷 ⇒ 2（不是「检查通过」）', async () => {
    const 空根 = await tempDir()
    const r = runGate(空根)
    expect(r.code).toBe(2)
    expect(r.out).toMatch(/闸门失效/)
  })
})
