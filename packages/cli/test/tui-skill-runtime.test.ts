import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { SkillGrants } from '@daluo/core'
import { 技能运行时Of } from '../src/tui/session.ts'

/**
 * TUI 的 run 必须带技能运行时（`spec/builtin-skills.md` §3/§4）：此前 TUI 漏传，
 * 表现是「技能能加载，但 allowed-tools 不声明、!`cmd` 不执行」——两处静默失效。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('技能运行时（TUI）', () => {
  it('[AC-4] 每次开跑前清空上一轮授权，并带上 facts 与执行器', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-tui-skill-'))
    dirs.push(cwd)
    await mkdir(join(cwd, '.git'), { recursive: true })
    await writeFile(join(cwd, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:o/r.git\n', 'utf8')

    const grants = new SkillGrants()
    grants.declare('code-review', ['bash(git diff*)'])
    const exec = async () => ({ code: 0, stdout: '', stderr: '' })

    const 运行时 = 技能运行时Of({ skillGrants: grants, skillExec: exec, cwd })
    expect(运行时.grants).toBe(grants)
    expect(运行时.grants.snapshot()).toEqual([]) // 上一轮的声明被清掉
    expect(运行时.facts.repoHost).toBe('github') // 按当前工作区探，不是常量
    expect(运行时.exec).toBe(exec)
  })
})
