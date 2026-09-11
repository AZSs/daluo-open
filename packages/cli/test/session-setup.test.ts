import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createConfirmChannel, setupSession } from '../src/cli-shared.ts'

/**
 * run/tui 会话装配（spec/agent-complete.md G4）：三入口装配曾各自内联而漂移——
 * escalate 工具只在 chat 注册，run/tui 在低档 profile 下 ask 类动作永远无法升级。
 * 本测试锁死「低档 profile + 有确认通道 → escalate 可见」这条不变量。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-setup-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const ENV = { DALUO_LLM_API_KEY: 'k', DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_MODEL: 'm' }

describe('createConfirmChannel（确认通道）', () => {
  it('非 tty → undefined（fail-safe：无通道则 ask 动作拒）', () => {
    expect(createConfirmChannel({ isTTY: false })).toBeUndefined()
  })

  it('tty → 返回通道；y/yes 放行', async () => {
    const answers = ['y']
    const c = createConfirmChannel({ isTTY: true, question: async () => answers.shift() ?? '' })
    expect(c).toBeDefined()
    expect(await c!('是否执行？')).toBe(true)
  })

  it('空/其他输入 → 拒绝（fail-safe 偏拒）', async () => {
    const answers = ['', 'maybe', 'n']
    const c = createConfirmChannel({ isTTY: true, question: async () => answers.shift() ?? '' })
    expect(await c!('q')).toBe(false) // 空 → 拒
    expect(await c!('q')).toBe(false) // 无法识别 → 拒
  })

  it('重新提问直到有效输入（同 chat 语义）', async () => {
    const answers = ['maybe', 'Y']
    const q = vi.fn(async () => answers.shift() ?? '')
    const c = createConfirmChannel({ isTTY: true, question: q })
    expect(await c!('q')).toBe(true)
    expect(q).toHaveBeenCalledTimes(2) // 第一次无法识别 → 再问
  })

  it('问答抛错（EOF）→ 拒（不炸）', async () => {
    const c = createConfirmChannel({ isTTY: true, question: async () => { throw new Error('EOF') } })
    expect(await c!('q')).toBe(false)
  })
})

describe('setupSession 装配（G4 防再犯）', () => {
  it('低档 profile（workspace）+ 确认通道 → escalate 工具可见', async () => {
    const cwd = await tempDir()
    const s = await setupSession({
      cwd,
      env: { ...ENV, DALUO_PROFILE: 'workspace' },
      sessionId: 's1',
      confirm: async () => true,
    })
    expect(s.escalation).toBeDefined() // 低档才需要升级能力
    expect(s.assembly.tools.map((t) => t.name)).toContain('escalate')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('低档 profile 但无确认通道 → 不注册 escalate（无通道=模型不可见，免空转）', async () => {
    const cwd = await tempDir()
    const s = await setupSession({ cwd, env: { ...ENV, DALUO_PROFILE: 'read-only' }, sessionId: 's1' })
    expect(s.escalation).toBeDefined()
    expect(s.assembly.tools.map((t) => t.name)).not.toContain('escalate')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('danger-full → 无 escalation、无 escalate 工具（已是最高档，无需升级）', async () => {
    const cwd = await tempDir()
    const s = await setupSession({
      cwd,
      env: { ...ENV, DALUO_PROFILE: 'danger-full' },
      sessionId: 's1',
      confirm: async () => true,
    })
    expect(s.escalation).toBeUndefined()
    expect(s.assembly.tools.map((t) => t.name)).not.toContain('escalate')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('装配基础工具与记忆工具（回归：抽取后不丢工具）', async () => {
    const cwd = await tempDir()
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1' })
    const names = s.assembly.tools.map((t) => t.name)
    for (const expected of ['read_file', 'write_file', 'bash', 'edit', 'remember', 'recall', 'session_search']) {
      expect(names).toContain(expected)
    }
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('profile 经 getProfile 生效（escalation 提升后 policy 读到新档）', async () => {
    const cwd = await tempDir()
    const s = await setupSession({
      cwd,
      env: { ...ENV, DALUO_PROFILE: 'read-only' },
      sessionId: 's1',
      confirm: async () => true,
    })
    expect(s.profile).toBe('read-only')
    s.escalation!.escalate('workspace') // 运行时升级
    expect(s.getProfile()).toBe('workspace') // policy 消费的 getProfile 反映新档
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })
})
