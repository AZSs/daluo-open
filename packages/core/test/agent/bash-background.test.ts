import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { taskStopTool } from '../../src/agent/tools/task.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { createTaskListTool } from '../../src/agent/tools/task-list.ts'
import { backgroundRegistry } from '../../src/agent/background.ts'
import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'
import { resetBackgroundRegistry } from '../../src/agent/background.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'

/** bash run_in_background + task_list/task_stop 全链路（spec/bash-background.md）：真进程 + registry 豁免。
 * 注：查询工具已于 2026-09-13 归一到 `task_list`（bash 明细形态 `task=bash:<id>`）——本文件随之改用它。 */
// registry 是模块级单例且测试会 reset —— 工具必须在**调用点**构造（模块级捕获会拿到旧实例）
const mkTaskList = (): Tool => createTaskListTool({ background: backgroundRegistry() })

beforeEach(() => resetBackgroundRegistry())
afterEach(() => resetBackgroundRegistry())

function taskIdOf(output: string): string {
  const m = output.match(/task-\d+/)
  if (!m) throw new Error(`未找到 taskId：${output}`)
  return m[0]
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

/**
 * 确定性等后台任务跑完（**不猜时间**）：Windows 上 git-bash 进程启动本身就要几百毫秒，
 * 「固定 sleep 600ms」在 `sleep 0.3` 用例上会飘。轮询到「已完成」为止，超时才 fail。
 */
async function waitForDone(taskId: string, timeoutMs = 8000): Promise<string> {
  const t0 = Date.now()
  for (;;) {
    const q = await mkTaskList().run({ task: `bash:${taskId}` })
    const text = String(q.kind === 'success' ? q.output : '')
    if (text.includes('已完成')) return text
    if (Date.now() - t0 > timeoutMs) throw new Error(`后台任务未在 ${timeoutMs}ms 内完成：${text}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

/** 等到**任一终态**（成功/失败/已停止）——用否定退出码用例时要能看到「失败」才算真红，不是干等超时。 */
async function waitForTerminal(taskId: string, timeoutMs = 8000): Promise<string> {
  const t0 = Date.now()
  for (;;) {
    const q = await mkTaskList().run({ task: `bash:${taskId}` })
    const text = String(q.kind === 'success' ? q.output : '')
    if (/已完成|失败|已停止/.test(text)) return text
    if (Date.now() - t0 > timeoutMs) throw new Error(`后台任务未在 ${timeoutMs}ms 内到终态：${text}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

describe('★ 后台任务的退出码语义（G2-20）——前台修好的语义在后台必须同款', () => {
  it('后台 grep 无匹配（exit 1）→ 「已完成」+ 人话标签，不是「失败」', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-bg-sem-'))
    try {
      await writeFile(join(dir, 'f.txt'), 'alpha\n')
      const started = await bashTool.run({ command: 'grep -n zzz f.txt', cwd: dir, run_in_background: true })
      const taskId = taskIdOf(String(started.kind === 'success' ? started.output : ''))
      const text = await waitForTerminal(taskId)
      expect(text, '否定退出码不是失败').toContain('已完成')
      expect(text, '状态位不得是「失败」（标签里出现「不是失败」不算）').not.toContain('] 失败')
      expect(text).toContain('无匹配')
      // **列表形态也要带标签**（不只明细）：用户/运维看的是列表行，`已完成 exit 1` 单看会像故障
      const listed = await mkTaskList().run({})
      const listText = String(listed.kind === 'success' ? listed.output : '')
      expect(listText, '列表行也要能看懂（含 exit 与标签）').toContain('exit 1')
      expect(listText).toContain('无匹配')
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 })
    }
  })

  it('后台真失败（exit 2，表外码）→ 仍是「失败」', async () => {
    const started = await bashTool.run({ command: 'grep -n zzz /nonexistent-dir-xyz/f.txt', run_in_background: true })
    const taskId = taskIdOf(String(started.kind === 'success' ? started.output : ''))
    const text = await waitForTerminal(taskId)
    expect(text).toContain('失败')
  })
})

describe('bash run_in_background + task_list/task_stop（工具级）', () => {
  it('run_in_background 立即返回 taskId（不阻塞）', async () => {
    const bg = await bashTool.run({ command: 'sleep 1 && echo late', run_in_background: true })
    expect(bg.kind).toBe('success')
    const out = String(bg.kind === 'success' ? bg.output : '')
    expect(out).toMatch(/task-\d+/)
    expect(out).toContain('已启动后台任务')
  })

  it.skipIf(!有可用POSIX壳())('task_list（bash 明细）：运行中 → 运行中；完成后 → 已完成 + 全量输出 + exit 0', async () => {
    const bg = await bashTool.run({ command: 'sleep 0.3 && echo done', run_in_background: true })
    const taskId = taskIdOf(String(bg.kind === 'success' ? bg.output : ''))
    const q0 = await mkTaskList().run({ task: `bash:${taskId}` })
    expect(String(q0.kind === 'success' ? q0.output : '')).toContain('运行中')
    const text1 = await waitForDone(taskId) // 确定性轮询（不用固定 sleep 猜时间）
    expect(text1).toContain('done')
    expect(text1).toContain('exit 0')
  })

  it('task_stop 停止运行中任务；task_list 查不存在 → 提示', async () => {
    const bg = await bashTool.run({ command: 'sleep 10', run_in_background: true })
    const taskId = taskIdOf(String(bg.kind === 'success' ? bg.output : ''))
    const stop = await taskStopTool.run({ task_id: taskId })
    // issue #57：停止是**请求**——先 TERM、宽限后 KILL，状态等进程退出才落 stopped（不回执撒谎）。
    expect(String(stop.kind === 'success' ? stop.output : '')).toContain('已请求停止')
    // 等进程真退出（宽限后 KILL）再查 task_list：状态不先撒谎。
    let 文本 = ''
    for (let i = 0; i < 300; i += 1) {
      const q = await mkTaskList().run({ task: `bash:${taskId}` })
      文本 = String(q.kind === 'success' ? q.output : '')
      if (文本.includes('已停止')) break
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(文本).toContain('已停止')
    const missing = await mkTaskList().run({ task: 'bash:task-999' })
    expect(String(missing.kind === 'success' ? missing.output : '')).toContain('不存在')
  })
})

describe('后台任务 registry 豁免（原则①）', () => {
  it('真 AgentRunner：run_in_background → task_list → 只有 tool/result 落日志，无后台任务专属事件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-bg-'))
    try {
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      let i = 0
      const fetchMock = vi.fn(async () => {
        const r = [
          { toolCalls: [call('c1', 'bash', { command: 'sleep 0.2 && echo bg-done', run_in_background: true })] },
          { toolCalls: [call('c2', 'task_list', { task: 'bash:task-1' })] },
          { content: '后台任务已启动' },
        ][Math.min(i, 2)]!
        i += 1
        return new Response(JSON.stringify({
          choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
        }), { status: 200 })
      })
      const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

      await new AgentRunner().run({ prompt: '后台跑', sessionId: 's1', logFile, llm, decision, tools: [bashTool, mkTaskList(), taskStopTool] })

      const log = await EventLog.restore(logFile)
      const results = log.snapshot().filter((e) => e.type === 'tool/result')
      // 工具调用真相落日志（可重放）
      expect(results.some((e) => String(e.output).includes('已启动后台任务'))).toBe(true)
      expect(results.some((e) => String(e.output).includes('task-1'))).toBe(true)
      // 无后台任务专属事件（豁免——registry 是进程内运行态，不进日志）
      const types = log.snapshot().map((e) => e.type as string)
      expect(types).not.toContain('task/start')
      expect(types).not.toContain('task/update')
      await decision.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
