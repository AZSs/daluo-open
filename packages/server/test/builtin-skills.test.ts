import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { BUNDLED_SKILLS } from '@daluo/core'
import { createToolAssembly } from '../src/tool-assembly.ts'

/**
 * 内置来源在 **server 装配面**的口径（`spec/builtin-skills.md` AC-9 / AC-10）。
 *
 * 与 CLI 的关键差别：`buildSkills` 原来在「没有 skillRoots」时返回 `undefined`（HTTP 会话没有技能面）。
 * 内置来源默认开之后，**没有根也要建注册表**，否则内置技能只在 CLI 可用、HTTP 会话永远看不到——
 * 那正是两端不一致的典型形态。
 */

const dirs: string[] = []
async function 临时目录(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-server-builtin-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function 装配(root: string, configDir: string, env: Record<string, string | undefined>) {
  return createToolAssembly({
    opts: { env, configHome: configDir } as never,
    root: () => root,
    configDir: () => configDir,
    llm: () => ({}) as never,
    profile: () => 'danger-full',
    singleActiveChannel: () => undefined,
  })
}

const 内置名 = (): string[] => BUNDLED_SKILLS.map((s) => s.name).sort()

describe('server 装配（AC-9 / AC-10）', () => {
  it('[AC-9] 没有 skillRoots 也建注册表，内置来源在最后且名单与 CLI 同一份', async () => {
    const dir = await 临时目录()
    const 工具 = await 装配(dir, dir, { DALUO_SKILL_USER: '0' })
    const 注册表 = 工具.buildSkills()

    expect(注册表).toBeDefined()
    expect(注册表!.providerNames().at(-1)).toBe('bundled')
    expect([...(await 注册表!.list({ cwd: dir })).map((c) => c.name)].sort()).toEqual(内置名())
  })

  it('[AC-9] 服务端按会话分桶的技能授权随装配暴露（别的会话拿不到）', async () => {
    const dir = await 临时目录()
    const 工具 = await 装配(dir, dir, { DALUO_SKILL_USER: '0' })
    工具.skillGrants.for('s-a').declare('code-review', ['bash(git diff*)'])
    expect(工具.skillGrants.snapshot('s-a')).toHaveLength(1)
    expect(工具.skillGrants.snapshot('s-b')).toEqual([])
  })

  it('[AC-10] DALUO_BUILTIN_SKILLS=0 且无 skillRoots → 回到 undefined（旧口径逐字不变）', async () => {
    const dir = await 临时目录()
    const 工具 = await 装配(dir, dir, { DALUO_SKILL_USER: '0', DALUO_BUILTIN_SKILLS: '0' })

    expect(工具.buildSkills()).toBeUndefined()
  })
})
