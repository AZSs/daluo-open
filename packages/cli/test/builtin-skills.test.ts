import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { BUNDLED_SKILLS } from '@daluo/core'
import { 技能注册表 } from '../src/skill-assembly.ts'

/**
 * 内置来源在 **CLI 装配面**的口径（`spec/builtin-skills.md` AC-9 / AC-10）。
 *
 * CLI 与 server 必须注册**同一份**内置表、且都排在最后——两端各写一份表、或一端排在 fs 前面，
 * 都会让「项目里的同名技能赢」这条行为只在一端成立。
 */

const dirs: string[] = []
async function 临时目录(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-cli-builtin-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 内置名 = (): string[] => BUNDLED_SKILLS.map((s) => s.name).sort()

describe('CLI 装配（AC-9 / AC-10）', () => {
  it('[AC-9] 内置来源注册在最后，列出的技能名与内置表一致', async () => {
    const cwd = await 临时目录()
    const 注册表 = 技能注册表(cwd, [], { DALUO_SKILL_USER: '0' }, cwd)

    expect(注册表.providerNames().at(-1)).toBe('bundled') // 最后 = 最低优先
    expect([...(await 注册表.list({ cwd })).map((c) => c.name)].sort()).toEqual(内置名())
  })

  it('[AC-10] DALUO_BUILTIN_SKILLS=0 时不注册内置来源，与未接入时逐字一致', async () => {
    const cwd = await 临时目录()
    const 注册表 = 技能注册表(cwd, [], { DALUO_SKILL_USER: '0', DALUO_BUILTIN_SKILLS: '0' }, cwd)

    expect(注册表.providerNames()).toEqual(['filesystem'])
    expect(await 注册表.list({ cwd })).toEqual([]) // 空工作区 = 无技能，内置不补
  })

  it('[AC-10] 开关坏值在装配期就抛（不退化成「当没设」）', async () => {
    const cwd = await 临时目录()
    expect(() => 技能注册表(cwd, [], { DALUO_SKILL_USER: '0', DALUO_BUILTIN_SKILLS: 'maybe' }, cwd)).toThrow(/DALUO_BUILTIN_SKILLS/)
  })
})
