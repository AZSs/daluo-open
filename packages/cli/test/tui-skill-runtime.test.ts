import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { SkillGrants } from '@daluo/core'
import { runOpts, 技能运行时Of } from '../src/tui/session.ts'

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
    const skillRunContext: { sessionId?: string; mode?: 'plan' | 'normal' } = {}

    const 运行时 = 技能运行时Of({
      skillGrants: grants,
      skillExec: exec,
      cwd,
      sessionId: 's-1',
      planMode: 'always',
      skillRunContext,
    })
    expect(运行时.grants).toBe(grants)
    expect(运行时.grants.snapshot()).toEqual([]) // 上一轮的声明被清掉
    expect(运行时.facts.repoHost).toBe('github') // 按当前工作区探，不是常量
    expect(运行时.exec).toBe(exec)
    // 执行器判定要带会话事实：没带的话会话授权恒为空、plan 档被当 normal
    expect(skillRunContext).toMatchObject({ sessionId: 's-1', mode: 'plan' })
  })
})

describe('runOpts 真的带上技能运行时（防「辅助函数测了、接线删了」）', () => {
  it('runOpts 产物里的 skillRuntime 与 技能运行时Of 同源', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-tui-opts-'))
    dirs.push(cwd)
    const grants = new SkillGrants()
    const exec = async () => ({ code: 0, stdout: '', stderr: '' })
    const 假会话 = {
      skillGrants: grants,
      skillExec: exec,
      skillRunContext: {},
      sessionId: 's-9',
      planMode: 'normal',
      cwd,
      memory: { projects: {} }, // runOpts 只把它交给 autoExtractBoundary，构造期不调方法
    } as unknown as Parameters<typeof runOpts>[0]
    const opts = runOpts(假会话, { injected: new Set<string>(), used: 0 })
    expect(opts.skillRuntime).toBeDefined()
    expect(opts.skillRuntime.grants).toBe(grants)
    expect(opts.skillRuntime.exec).toBe(exec)
  })
})
