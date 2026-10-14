import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { renderPolicyCheck, runPolicyCheckCommand } from '../src/policy-check.ts'

/**
 * `daluo policy check`（`G6-16` 的 `execpolicy check` 对应物）：**权限预检**（只读）。
 *
 * 判据钉三态各自的**结论与理由**（用户/模型据此能回答「这条命令在我的档位下会怎样」），
 * 以及「与真实会话同一份装配」这一点（同档位解析、同内置禁命令、同技能根只读白名单、同挂沙箱）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-policy-check-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('daluo policy check（权限预检）', () => {
  it('★ deny：内置禁命令规则命中 ⇒ 拒绝 + 点名规则（不问人、不执行）', async () => {
    const cwd = await tempDir()
    const r = await runPolicyCheckCommand({ args: ['check', 'rm -rf /'], cwd, env: {} })
    expect(r.exitCode).toBe(0)
    expect(r.out, '三态要给结论').toContain('结论：**拒绝**')
    expect(r.out, '要点名是哪条规则拦的').toContain('bash 规则禁止')
    expect(r.out, '并说清「不会问人」').toContain('也不会问人')
  })

  it('★ allow：放行时**如实说会挂沙箱**（workspace 与只读档都要能看出来）', async () => {
    const cwd = await tempDir()
    const r = await runPolicyCheckCommand({ args: ['check', 'ls -la'], cwd, env: {} })
    expect(r.out).toContain('结论：**放行**')
    expect(r.out, '挂沙箱是真实会话的行为，预检要如实报').toContain(`会挂 OS 沙箱：workspace=${cwd}`)
  })

  it('★ ask：低档下的副作用命令 ⇒ 需确认（并说明「会问人 ≠ 一定批」）', async () => {
    const cwd = await tempDir()
    const r = await runPolicyCheckCommand({ args: ['check', 'npm install'], cwd, env: { DALUO_PROFILE: 'read-only' } })
    expect(r.out).toContain('结论：**需要用户确认**')
    expect(r.out).toContain('profile=read-only 非自动放行')
    expect(r.out, '别让用户把「会问」读成「会批」').toContain('批准与否由人决定')
  })

  it('★ 参数面：--profile 覆盖 env；坏档位/缺命令/未知动作都**拒**（不静默按缺省档算）', async () => {
    const cwd = await tempDir()
    const 覆盖 = await runPolicyCheckCommand({ args: ['check', 'npm install', '--profile', 'read-only'], cwd, env: {} })
    expect(覆盖.out, '--profile 覆盖 env（这里 env 是缺省 danger-full）').toContain('档位 read-only')
    expect(覆盖.out).toContain('需要用户确认')

    for (const args of [['check', 'ls', '--profile', 'nope'], ['check'], ['rm'], []]) {
      const r = await runPolicyCheckCommand({ args, cwd, env: {} })
      expect(r.exitCode, `${args.join(' ')} 应拒`).not.toBe(0)
      expect(r.out).toMatch(/只认|缺要预检|未知动作/)
    }
  })

  it('renderPolicyCheck 三态各自的说明（纯函数口径）', () => {
    const 底 = { cwd: '/w', profile: 'workspace' as const }
    expect(renderPolicyCheck({ ...底, outcome: 'deny', detail: '为什么' })).toContain('不会执行，也不会问人')
    expect(renderPolicyCheck({ ...底, outcome: 'allow' })).toContain('不挂沙箱')
    expect(renderPolicyCheck({ ...底, outcome: 'allow', sandbox: { workspace: '/w', readOnly: true } })).toContain('只读档')
  })
})
