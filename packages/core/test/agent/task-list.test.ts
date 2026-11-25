import { describe, expect, it } from 'vitest'

import { createTaskListTool } from '../../src/agent/tools/task-list.ts'
import type { BackgroundTask, BackgroundTaskStatus } from '../../src/agent/background.ts'
import type { AsyncAgentTask, AsyncAgentStatus } from '../../src/agent/async-agent.ts'
// MemberRunStatus 已随 @daluo/team 拆出 core（第 7 刀）；core 侧测试用本地结构声明——
// 结构即契约：两边漂移时 task-list 的赋值点先红（见 task-status.ts 的同名本地声明）。
type MemberRunStatus = 'running' | 'completed' | 'failed' | 'interrupted'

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
  ({ taskId, command: `echo ${taskId}`, status, output, startedAt: '2026-09-13T00:00:00.000Z' })
const ag = (agentId: string, status: AsyncAgentStatus, reply?: string): AsyncAgentTask =>
  ({ agentId, status, logFile: '/tmp/x.jsonl', startedAt: '2026-09-13T00:00:00.000Z', ...(reply === undefined ? {} : { reply }) })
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

/**
 * **源码级残留闸**（2026-09-13 真跑暴露的教训）：归一删掉 `task_output` / `subagent_query` /
 * `member_result` 之后，**工具描述与回执里仍有 11 处在教模型用它们**（我第一次 sweep 被 `head`
 * 截断而漏看）——模型照着提示调用只会得到「未注册工具」。这类残留靠人眼扫不可靠，故用源码级断言钉住：
 * 这三个名字只允许出现在注释里（历史说明），一旦回到代码串里就红。
 */
describe('★ 无残留：已归一的三个查询工具名不得回到代码里', () => {
  it('packages/*/src 下非注释处 0 处出现', async () => {
    const { readdir, readFile } = await import('node:fs/promises')
    const { join } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const root = join(fileURLToPath(import.meta.url), '..', '..', '..', '..')
    const removed = ['task_output', 'subagent_query', 'member_result']
    const stripComments = (src: string): string => {
      const normalized = src.replaceAll('\r\n', '\n')
      return normalized.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    }
    const walk = async (dir: string): Promise<string[]> => {
      const out: string[] = []
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue
        const full = join(dir, entry.name)
        if (entry.isDirectory()) out.push(...(await walk(full)))
        else if (entry.name.endsWith('.ts')) out.push(full)
      }
      return out
    }
    const files = (await Promise.all(['core', 'cli', 'server'].map((pkg) => walk(join(root, pkg, 'src'))))).flat()
    expect(files.length).toBeGreaterThan(50) // 防「扫了空目录也绿」
    const hits: string[] = []
    for (const file of files) {
      const code = stripComments(await readFile(file, 'utf8'))
      for (const name of removed) if (code.includes(name)) hits.push(`${file}: ${name}`)
    }
    expect(hits, `已删工具名回到代码里（模型会照着调用不存在的工具）：\n${hits.join('\n')}`).toEqual([])
  })
})

/**
 * **按会话收窄**（`N-01` 的第二扇门）：后台 registry 是进程内共享的，`task_list` 不按会话过滤就能读出
 * 别的会话的命令与输出——而完成通知正把模型导向这个入口（「要看全量用 `task_list`」）。
 */
describe('createTaskSources 按会话收窄（N-01）', () => {
  it('★ 给了 sessionId ⇒ 只列本会话的任务；没给 ⇒ 保持原样（零回归）', async () => {
    const { backgroundRegistry } = await import('../../src/agent/background.ts')
    const { createTaskSources } = await import('../../src/agent/tools/task-list.ts')
    // 真 registry 是进程单例：起两条真任务（`echo` 立刻结束），给它们不同 sessionId
    const a = backgroundRegistry().spawn('echo mine', { sessionId: 'sess-A', cwd: process.cwd() })
    const b = backgroundRegistry().spawn('echo theirs', { sessionId: 'sess-B', cwd: process.cwd() })
    try {
      const 收窄 = createTaskSources(false, 'sess-A')
      const ids = (收窄.background?.list() ?? []).map((t) => t.taskId)
      expect(ids, '本会话的要有').toContain(a.taskId)
      expect(ids, '别的会话的不许出现').not.toContain(b.taskId)
      // 零回归：不给 sessionId 就**不过滤**（库调用 / 旧装配的行为不变）
      const 全 = createTaskSources(false).background?.list().map((t) => t.taskId) ?? []
      expect(全).toContain(a.taskId)
      expect(全).toContain(b.taskId)
    } finally {
      backgroundRegistry().stop(a.taskId)
      backgroundRegistry().stop(b.taskId)
    }
  }, 30_000)
})
