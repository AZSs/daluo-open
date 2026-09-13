import { describe, expect, it } from 'vitest'

import { createTaskListTool } from '../../src/agent/tools/task-list.ts'
import type { BackgroundTask, BackgroundTaskStatus } from '../../src/agent/background.ts'
import type { AsyncAgentTask, AsyncAgentStatus } from '../../src/agent/async-agent.ts'
import type { MemberRunStatus } from '../../src/agent/team/service.ts'

/**
 * `task_list`：**异步任务的唯一查询入口**（spec/tool-registry.md「归一查询」）。
 *
 * 它归一掉了 `task_output` / `subagent_query` / `member_result` 三个查询工具，所以要锁死：
 * ① 三类来源**都在一个列表里**，且状态用**统一词表**（bash 的 stopped、子代理的 stopped、
 *    成员的 interrupted 都显示成同一个词——这正是归一的可见收益）；
 * ② 运行中的排在前面（先看还活着的）；
 * ③ 明细按 `kind:id` 分派，成员「被中断」**不得**显示成「已完成」（沿用统一层的回归钉子）；
 * ④ 用错时给**可行动**的提示（形如 bash:task-1 / subagent:agent-2 / member:reviewer）。
 */
const bg = (taskId: string, status: BackgroundTaskStatus, output = ''): BackgroundTask =>
  ({ taskId, status, output, startedAt: '2026-09-13T00:00:00.000Z' })
const ag = (agentId: string, status: AsyncAgentStatus, reply?: string): AsyncAgentTask =>
  ({ agentId, status, logFile: '/tmp/x.jsonl', ...(reply === undefined ? {} : { reply }) })
const mem = (name: string, status: MemberRunStatus, reply?: string): { name: string; status: MemberRunStatus; reply?: string } =>
  ({ name, status, ...(reply === undefined ? {} : { reply }) })

const sources = {
  background: { list: () => [bg('task-1', 'running', 'building…'), bg('task-2', 'stopped', 'done?')] },
  subagents: { list: () => [ag('agent-2', 'completed', '子代理结论')] },
  members: { listBackgroundMembers: () => [mem('reviewer', 'interrupted', '写了一半'), mem('bg2', 'running')] },
}
const text = async (input: Record<string, unknown> = {}): Promise<string> => {
  const out = await createTaskListTool(sources).run(input)
  expect(out.kind).toBe('success')
  return out.kind === 'success' ? String(out.output) : ''
}

describe('task_list：列表（三类来源 + 统一状态）', () => {
  it('★ 三类都在一个列表里，且状态是**统一词表**（stopped/interrupted 都显示「已停止」）', async () => {
    const out = await text()
    expect(out).toContain('[bash:task-1] 运行中')
    expect(out).toContain('[bash:task-2] 已停止')
    expect(out).toContain('[subagent:agent-2] 已完成')
    expect(out).toContain('[member:reviewer] 已停止') // interrupted 归一到 cancelled → 同一个词
    expect(out).toContain('[member:bg2] 运行中')
  })

  it('★ 运行中的排在终态之前（先看还活着的）', async () => {
    const lines = (await text()).split('\n').filter((l) => l.startsWith('['))
    const firstTerminal = lines.findIndex((l) => !l.includes('运行中'))
    const lastRunning = lines.map((l) => l.includes('运行中')).lastIndexOf(true)
    expect(lastRunning).toBeLessThan(firstTerminal)
  })

  it('摘要给「够判断要不要细看」的信息（bash 取最后一行输出）', async () => {
    expect(await text()).toContain('building…')
  })

  it('没有来源 / 全空 → 明确说没有（不是空字符串）', async () => {
    const empty = createTaskListTool({})
    const out = await empty.run({})
    expect(out.kind === 'success' ? out.output : '').toBe('(当前没有异步任务)')
    const onlyBg = createTaskListTool({ background: { list: () => [] } })
    expect(await onlyBg.run({})).toMatchObject({ kind: 'success' })
  })
})

describe('task_list：明细（kind:id 分派）', () => {
  it('bash：给全量输出与 exit code（走既有 renderTask）', async () => {
    const out = await text({ task: 'bash:task-1' })
    expect(out).toContain('[task-1] 运行中')
    expect(out).toContain('building…')
  })

  it('subagent：状态 + 最终 reply', async () => {
    const out = await text({ task: 'subagent:agent-2' })
    expect(out).toContain('[agent-2] 已完成')
    expect(out).toContain('子代理结论')
  })

  it('★ member：被中断显示「已取消/被中断」，**不得**显示「已完成」（统一层的回归钉子）', async () => {
    const out = await text({ task: 'member:reviewer' })
    expect(out).not.toContain('已完成')
    expect(out).toContain('已取消/被中断')
    expect(out).toContain('写了一半')
  })

  it('不存在的 id → 提示（不是 error：查不到是正常情况）', async () => {
    expect(await text({ task: 'bash:task-404' })).toContain('不存在或已随进程退出')
    expect(await text({ task: 'member:nobody' })).toContain('没有后台任务记录')
  })
})

describe('task_list：用错时报可行动的错', () => {
  it('缺 kind 前缀（没有冒号）→ error，并给出正确形态', async () => {
    const out = await createTaskListTool(sources).run({ task: 'task-1' })
    expect(out.kind).toBe('error')
    expect(out.kind === 'error' ? out.message : '').toContain('<kind>:<id>')
  })

  it('未知 kind → 提示可用值', async () => {
    expect(await text({ task: 'workflow:w1' })).toContain('可用：bash / subagent / member')
  })
})
