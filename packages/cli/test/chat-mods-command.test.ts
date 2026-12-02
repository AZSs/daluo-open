import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '@daluo/core'
import { createChatCommandRegistry } from '../src/chat.ts'

/**
 * readline `chat` 的 mod 面（AC-43）：`/mods` 列表 / 状态行 / 执行。
 * 判据只钉命令面装配，不起真会话。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function newLog(): Promise<EventLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-chatmods-'))
  dirs.push(dir)
  const log = await EventLog.create(join(dir, `${randomUUID()}.jsonl`))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-12-01T00:00:00.000Z', type: 'session/created' })
  return log
}

const 假面 = {
  命令清单: () => 'mod 命令：\n  demo · plan <目标> — 做计划',
  状态行: () => '迁移进度 3/12',
  运行: (id: string, name: string, args?: string) => {
    if (id === 'demo' && name === 'plan' && args === '重构') return {}
    if (name === 'prompt') return { 提示: '这是提示词命令：readline 面没有输入框可填充，请用 TUI 或桌面执行' }
    return { 错误: `没有这条命令：${name}` }
  },
}

describe('chat /mods（AC-43）', () => {
  it('[AC-43] ★ 列表 / status / 执行并回执（错误原话）', async () => {
    const log = await newLog()
    const registry = createChatCommandRegistry({ mods: 假面 })
    expect(await registry.execute(log, '/mods')).toContain('demo · plan <目标> — 做计划')
    expect(await registry.execute(log, '/mods list')).toContain('demo · plan')
    expect(await registry.execute(log, '/mods status')).toBe('迁移进度 3/12')
    expect(await registry.execute(log, '/mods demo plan 重构')).toBe('已执行 demo · plan')
    expect(await registry.execute(log, '/mods demo nope')).toContain('命令执行失败：没有这条命令：nope')
    expect(await registry.execute(log, '/mods onlyid')).toContain('用法')
    // 提示词命令：不能回执「已执行」，要如实说没有输入框
    expect(await registry.execute(log, '/mods demo prompt x')).toContain('没有输入框')
  })

  it('[AC-43] ★ chatMain 的装配：applyMods / session.start 先于状态行 / 退出 dispose / 提示词请求被消费', async () => {
    const src = await readFile(new URL('../src/chat.ts', import.meta.url), 'utf8')
    expect(src).toContain('applyMods(decision')
    expect(src).toContain("modsService.manager.钩子('session.start'")
    expect(src).toContain('[mod] ')
    expect(src).toContain('modsService.dispose()')
    // 启动状态行必须在 session.start 之后采样（否则 handler 里设的状态行看不到）
    expect(src.indexOf("钩子('session.start'")).toBeLessThan(src.indexOf('const 启动状态行'))
    // 提示词命令在 readline 面：消费请求并明确说明，不能滞留/假成功
    expect(src).toContain('取走prompt请求')
    expect(src).toContain('没有输入框')
  })

  it('[AC-43] ★ 没有 mod 面时不注册 /mods（不出现点了就报错的命令）', async () => {
    const log = await newLog()
    const registry = createChatCommandRegistry()
    expect(await registry.execute(log, '/mods')).toBeUndefined()
    expect(registry.list().some((c) => c.name === 'mods')).toBe(false)
  })

  it('[AC-8] ★ chat 隔离开关接线：DALUO_MODS_ISOLATE / 等就绪 / 退出关闭', async () => {
    const src = await readFile(new URL('../src/chat.ts', import.meta.url), 'utf8')
    expect(src).toContain("process.env.DALUO_MODS_ISOLATE === '1'")
    expect(src).toContain('createIsolatedModManager')
    expect(src).toContain('await 隔离管理器.就绪')
    expect(src).toContain('await 隔离管理器.关闭()')
  })

  it('[AC-11] ★ chat 轮次钩子与 TUI 真实视口接线', async () => {
    const 根 = new URL('../../../', import.meta.url)
    const chat = await readFile(new URL('packages/cli/src/chat.ts', 根), 'utf8')
    expect(chat).toContain("modHooks?.钩子('turn.start'")
    expect(chat).toContain("modHooks?.钩子('prompt.submit'")
    expect(chat).toContain("modHooks?.钩子('turn.complete'")
    const tui = await readFile(new URL('packages/cli/src/tui/tui.ts', 根), 'utf8')
    expect(tui).toContain('ccViewport')
    expect(tui).toContain('process.stdout.columns')
  })
})
