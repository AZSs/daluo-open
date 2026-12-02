/**
 * 用户级技能根开关（`DALUO_SKILL_USER`）的**接线守卫**。
 *
 * 判定与语义在 core 的判据里（`core/test/skill/skill.test.ts`：「关掉 ⇒ 两个用户级根都不读」、
 * 「同名时项目级赢」、门的三态）。这里只钉一件 core 钉不住的事——**装配点有没有真的问这道门**：
 * 旋钮判定写对了、装配点没传，用户写了 `DALUO_SKILL_USER=0` 而技能照旧从家目录进 system prompt，
 * 正是本仓反复记的「写了却不生效」（同 `auto-recall-knob.test.ts` 的接线守卫）。
 *
 * 扫的是**点位**而不是**文件**：同一个文件里别处的调用会替漏接的那处背书（本仓踩过）。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

describe('★ 接线守卫：每一处 FileSystemSkillProvider 装配都必须过这道门', () => {
  const 根 = resolve(import.meta.dirname, '../../..')

  function 所有源文件(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name)
      if (entry.isDirectory()) 所有源文件(p, out)
      else if (entry.name.endsWith('.ts')) out.push(p)
    }
    return out
  }

  const 源 = [
    ...所有源文件(join(根, 'packages/cli/src')),
    ...所有源文件(join(根, 'packages/server/src')),
  ]

  it('两个装配点（CLI 系 + serve 系）都在，且**每一处**都传了 includeUserRoots', () => {
    const 装配点: string[] = []
    const 漏传的: string[] = []
    for (const file of 源) {
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!line.includes('new FileSystemSkillProvider(')) return
        装配点.push(`${file}:${i + 1}`)
        // 窗口取到 options 对象那几行（构造调用本身 + 其后的字段行）
        const 窗口 = lines.slice(i, i + 12).join('\n')
        if (!窗口.includes('includeUserRoots:')) 漏传的.push(`${file}:${i + 1}`)
      })
    }
    // 扫描面塌陷 = 闸失效（空集上的「零违规」是真命题，不是通过）
    expect(装配点.length).toBeGreaterThanOrEqual(2)
    expect(漏传的).toEqual([])
  })

  it('★ serve 侧读的是**配置 env**（`配置env`），不是 `process.env`', () => {
    // 托管平台的声明落点是 `.env`（`opts.env`）；硬读 `process.env` 的写法在 HTTP 面上静默无效——
    // `DALUO_MCP_SERVERS` / `DALUO_PLUGINS_FILE` / `DALUO_PLAN_MODE` 都栽过这一处。
    const server源 = readFileSync(join(根, 'packages/server/src/tool-assembly.ts'), 'utf8')
    expect(server源).toMatch(/includeUserRoots: 技能用户级根开着\(配置env\),/)
    expect(server源, '不许绕过配置 env 直接读进程环境').not.toMatch(/includeUserRoots: 技能用户级根开着\(process\.env\)/)
  })

  it('★ CLI 系（run / chat / tui 共用 `cli-shared` → `skill-assembly`）问的是本会话的 `env`', () => {
    const 装配源 = readFileSync(join(根, 'packages/cli/src/skill-assembly.ts'), 'utf8')
    expect(装配源).toMatch(/includeUserRoots: 技能用户级根开着\(env\),/)
    // 装配段搬出去不等于可以没人调：`cli-shared` 必须真的把它接上（否则技能整体消失，
    // 而「一个技能都没有」看起来跟「这次任务不需要技能」一模一样）
    const cli源 = readFileSync(join(根, 'packages/cli/src/cli-shared.ts'), 'utf8')
    expect(cli源).toMatch(/const skills = 技能注册表\(cwd, 技能根, env, input\.configHome\)/)
  })
})
