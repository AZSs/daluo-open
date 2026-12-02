import { describe, expect, it } from 'vitest'

import { 建技能命令执行器 } from '../../src/skill/exec.ts'

/**
 * `!`cmd`` 执行器（`spec/builtin-skills.md` §4）：**先判、再跑**；非全权档不跑；输出结构化。
 */

describe('策略闸', () => {
  it('allow 才执行，输出结构化 stdout/exit code', async () => {
    const exec = 建技能命令执行器({
      cwd: process.cwd(),
      profile: 'danger-full',
      decide: () => ({ kind: 'allow' }),
    })
    const r = await exec('echo hi')
    expect(r.code).toBe(0)
    expect(r.stdout.trim()).toBe('hi')
  })

  it('ask / deny 一律不执行（模型只看到「未执行」）', async () => {
    for (const kind of ['ask', 'deny'] as const) {
      let 跑过 = false
      const exec = 建技能命令执行器({
        cwd: process.cwd(),
        profile: 'danger-full',
        decide: () => ({ kind, reason: '测试' }),
      })
      const r = await exec('touch /tmp/should-not-exist-技能')
      if (r.stdout !== '' ) 跑过 = true
      expect(跑过).toBe(false)
      expect(r.error).toContain('权限未授予')
    }
  })

  it('非全权档直接不跑（没有沙箱通道就不冒充）', async () => {
    const exec = 建技能命令执行器({
      cwd: process.cwd(),
      profile: 'workspace',
      decide: () => ({ kind: 'allow' }),
    })
    const r = await exec('echo hi')
    expect(r.error).toContain('不执行插值命令')
  })

  it('超时杀整个进程组：`sleep & wait` 不放管道也不挂死', async () => {
    const exec = 建技能命令执行器({
      cwd: process.cwd(),
      profile: 'danger-full',
      decide: () => ({ kind: 'allow' }),
      timeoutMs: 50,
    })
    const 起 = Date.now()
    const r = await exec('sleep 30 & wait')
    expect(Date.now() - 起).toBeLessThan(5_000) // 只有直接子进程被杀时这里会挂到 30s
    expect(r.error).toContain('超时')
  })

  it('超时如实报错，不返回半截成功', async () => {
    const exec = 建技能命令执行器({
      cwd: process.cwd(),
      profile: 'danger-full',
      decide: () => ({ kind: 'allow' }),
      timeoutMs: 50,
    })
    const r = await exec('sleep 1')
    expect(r.error).toContain('超时')
  })
})
