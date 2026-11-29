/**
 * workflow node 交付复现门判据（spec/workflow.md 演进「node 交付复现门」，G5-47 第三件）。
 *
 * 钉在**真被消费的那两份数据**上：**workflow 工具返回给模型的汇总**（含「复现记录」一节）与
 * **`subagent/report` / `workflow/end` 事件**。手法：真 `AgentRunner` + 脚本化 `LlmClient`
 * （**不手写事件、不绕过 dispatch**）+ **真 bash 工具**（装配 `daluoTools`；**不传 `sandbox.workspace`**
 * ⇒ 无 seatbelt 依赖）+ 临时目录里的**真标记文件 / 真计数器文件**。
 *
 * ⚠️ 与上一节（波间门）判据的两点差别，都是本门的性质逼出来的：
 * ① **worker 必须自己先改文件、再跑验证**——本门读的是证据门提取的 `verifiedBy`，
 *    上一节那种「子代理只回文本」的夹具取不到它；
 * ② 回放序列**按会话分派**（不是全局序号）：workflow 的 node 是 `Promise.all` **并行**的，
 *    一个全局计数器会串台；「这条命令被跑了几次」用**计数器文件里追加的字节数**证明
 *    （可同步观测，不靠时序、不靠"日志里有一行"）。
 *
 * ⚠️ 验证命令的写法同上一节：`DEFAULT_VERIFY_PATTERNS`（`completion-guard.ts:58-64`）是**词边界**匹配
 * ⇒ 命令必须是 `make -f <Makefile> verify-fixture`（`make` 落在**命令位**）。
 */
import { describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { daluoTools } from '../../src/agent/tools/index.ts'
import { recheckNodeDelivery } from '../../src/agent/workflow/recheck-gate.ts'
import type { NodeEvidence } from '../../src/agent/workflow/evidence-gate.ts'
import { 能跑真verify命令 } from '../helpers/real-verify-env.ts'

interface NodeSpec {
  id: string
  task: string
  verify?: string
}

interface NodeResult {
  nodeId: string
  status: string
  result?: string
}

interface Round {
  content?: string
  toolCalls?: { id: string; name: string; arguments: string }[]
}

type 请求体 = { messages?: { role?: string; content?: unknown }[] }

/** 父会话的初始用户消息（用来把这个请求认回父会话）。 */
const 父任务 = '编排这次工作流'

/** 父会话的脚本：首轮调 workflow（声明式 DAG），次轮收尾。 */
function 父脚本(nodes: NodeSpec[], dependsOn: Record<string, string[]>): Round[] {
  return [
    { toolCalls: [{ id: 'wf', name: 'workflow', arguments: JSON.stringify({ nodes, dependsOn }) }] },
    { content: '收到汇总' },
  ]
}

/** 造一个「改过文件、跑过验证」的子代理脚本（本门要的 `verifiedBy` 由它留下）。 */
function 子代理改后验(out: string, command: string): Round[] {
  return [
    { toolCalls: [{ id: `${out}#1`, name: 'write_file', arguments: JSON.stringify({ path: out, content: 'export const x = 1\n' }) }] },
    { toolCalls: [{ id: `${out}#2`, name: 'bash', arguments: JSON.stringify({ command }) }] },
    { content: '已实现并自验' },
  ]
}

/**
 * 真跑一轮「主代理调 workflow」。
 * 请求按**会话**分派：先把请求体里的用户消息与各 node 的 `task` 对上，对不上就是父会话。
 */
async function runOnce(
  dir: string,
  nodes: NodeSpec[],
  dependsOn: Record<string, string[]>,
  子脚本: Record<string, Round[]>,
): Promise<{ end: { results: NodeResult[] }; summary: string; reports: string[]; startIds: string[] }> {
  const 任务到节点 = new Map(nodes.map((n) => [n.task, n.id]))
  const 认会话 = (body: 请求体): string => {
    for (const m of body.messages ?? []) {
      if (m.role !== 'user' || typeof m.content !== 'string') continue
      const id = 任务到节点.get(m.content)
      if (id !== undefined) return id
    }
    return '父'
  }
  const 脚本: Record<string, Round[]> = { 父: 父脚本(nodes, dependsOn), ...子脚本 }
  const 轮次 = new Map<string, number>()
  const fetchMock = vi.fn(async (_url: string, init?: { body?: unknown }) => {
    const body = (typeof init?.body === 'string' ? JSON.parse(init.body) : {}) as 请求体
    const 会话 = 认会话(body)
    const arr = 脚本[会话] ?? [{ content: '完成' }]
    const n = 轮次.get(会话) ?? 0
    轮次.set(会话, n + 1)
    const r = arr[Math.min(n, arr.length - 1)]!
    return new Response(
      JSON.stringify({
        choices: [
          {
            index: 0,
            finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
            message: {
              role: 'assistant',
              content: r.content ?? null,
              ...(r.toolCalls
                ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
                : {}),
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  })
  const logFile = join(dir, 's.jsonl')
  const decision = new Context()
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

  await new AgentRunner().run({
    prompt: 父任务,
    sessionId: 's1',
    logFile,
    llm,
    decision,
    tools: daluoTools, // 含真 bash 工具（两处门都经它真跑命令）
    enableWorkflow: true,
  })
  const events = (await EventLog.restore(logFile)).snapshot()
  await decision.fiber.dispose()

  const rawEnd = events.find((e) => e.type === 'workflow/end') as unknown as { results: NodeResult[] } | undefined
  // 汇总 = workflow 那一次 tool/result 的 output（模型真读到的那份）
  const summary = events
    .filter((e) => e.type === 'tool/result')
    .map((e) => JSON.stringify((e as unknown as { output?: unknown }).output ?? ''))
    .join('\n')
  const reports = events
    .filter((e) => e.type === 'subagent/report')
    .map((e) => String((e as unknown as { result?: string }).result ?? ''))
  const startIds = events
    .filter((e) => e.type === 'subagent/start')
    .map((e) => String((e as unknown as { subagentId?: string }).subagentId ?? ''))

  return { end: { results: rawEnd?.results ?? [] }, summary, reports, startIds }
}

type FixtureMode = 'pass' | 'fail' | 'pass-once' | 'false-green-once'

interface Fixture {
  /** 形如 `make -f <Makefile> verify-fixture`（`make` 在**命令位** ⇒ 命中验证形状表）。 */
  cmd: string
  /** 真跑过就出现的标记文件。 */
  marker: string
  /** 头一次与后续行为分岔用的哨兵。 */
  seen: string
  /** 每跑一次追加一个字节 —— 「被跑了几次」的**可同步观测**证据。 */
  count: string
}

/**
 * 造一条**真跑得起来**的验证命令。`mode` 决定「第一次跑」与「后续跑」的结果：
 * - `pass` / `fail`：每次一样（正例 / 一律失败）；
 * - `pass-once`：**第一次退 0、后续退非 0** —— 「worker 那次过、主控复现不过」的确定性构造；
 * - `false-green-once`：第一次退 0，后续退 0 但自称零用例（`No test files found`）⇒ bash 源头判假绿。
 */
async function writeFixture(dir: string, name: string, mode: FixtureMode): Promise<Fixture> {
  const marker = join(dir, `${name}.marker`)
  const seen = join(dir, `${name}.seen`)
  const count = join(dir, `${name}.count`)
  const script = join(dir, `${name}.check.mjs`)
  const head = [
    `import { appendFileSync, existsSync, writeFileSync } from 'node:fs'`,
    `appendFileSync(${JSON.stringify(count)}, 'x')`,
    `writeFileSync(${JSON.stringify(marker)}, '1')`,
    `const seen = ${JSON.stringify(seen)}`,
  ].join('\n')
  const body: Record<FixtureMode, string> = {
    pass: `process.exit(0)`,
    fail: `console.error(\`fixture ${name} 故意失败：${script}\`)\nprocess.exit(3)`,
    'pass-once': `if (!existsSync(seen)) {\n  writeFileSync(seen, '1')\n  process.exit(0)\n}\nconsole.error(\`fixture ${name} 不可复现：${script}\`)\nprocess.exit(3)`,
    'false-green-once': `if (!existsSync(seen)) {\n  writeFileSync(seen, '1')\n  process.exit(0)\n}\nconsole.log('No test files found, exiting with code 0')\nprocess.exit(0)`,
  }
  await writeFile(script, `${head}\n${body[mode]}\n`)
  const makefile = join(dir, `${name}.Makefile`)
  // recipe 行必须 **TAB** 缩进；`.PHONY` 关键——不然 cwd 里万一有同名文件，make 会认为「已是最新」
  // 而**不跑 recipe**（那样「命令真跑了」的证据就假了）。非 0 ⇒ bash 工具落 `kind:'error'`
  //（make 不在否定退出码语义表里），正是门的失败输入。
  await writeFile(makefile, `.PHONY: verify-fixture\nverify-fixture:\n\t${JSON.stringify(process.execPath)} ${JSON.stringify(script)}\n`)
  return { cmd: `make -f ${makefile} verify-fixture`, marker, seen, count }
}

/** 这条命令被真跑过的次数（计数器文件里追加的字节数）。 */
const 次数 = (f: Fixture): number => (existsSync(f.count) ? readFileSync(f.count, 'utf8').length : 0)

/** 取某个 node 在 `workflow/end` 里的结果。 */
const 结果 = (end: { results: NodeResult[] }, id: string): NodeResult | undefined => end.results.find((r) => r.nodeId === id)

describe.skipIf(!能跑真verify命令())('workflow node 交付复现门（真 AgentRunner + 真 bash 工具）', () => {
  it('★①worker 自报的通过不可复现 ⇒ 本 node failed + 下游级联 skipped，理由点名那条命令', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-rc-fail-'))
    try {
      const x = await writeFixture(dir, 'x', 'pass-once')
      const out = join(dir, 'w1.out.mjs')
      const { end, summary, reports, startIds } = await runOnce(
        dir,
        [
          { id: 'w1', task: '改代码并自验' },
          { id: 'w2', task: '后续依赖活' },
        ],
        { w2: ['w1'] },
        { w1: 子代理改后验(out, x.cmd) },
      )

      // 「命令真跑了」由副作用证明：worker 那次 + 主控复现那次 = 2
      expect(existsSync(x.marker)).toBe(true)
      expect(次数(x)).toBe(2)
      // 复现不过 ⇒ 本 node 判死（worker 自己那侧是无辜的：它那次确实过了）
      expect(结果(end, 'w1')?.status).toBe('failed')
      // 下游自动级联 skipped，且**真没派**出去
      expect(结果(end, 'w2')?.status).toBe('skipped')
      expect(startIds.some((s) => s.endsWith('/w2'))).toBe(false)
      // 落成与旁边既有标记同形的报告（可机械识别「为什么这是 failed」）
      expect(reports.some((r) => r.startsWith('__verify_not_reproduced__'))).toBe(true)
      // 模型拿到的汇总里能看到是哪条命令没复现
      expect(summary).toContain(x.cmd)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('②可复现 ⇒ completed（正例对照，防「一律判死」）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-rc-pass-'))
    try {
      const p = await writeFixture(dir, 'p', 'pass')
      const out = join(dir, 'w1.out.mjs')
      const { end, summary, startIds } = await runOnce(
        dir,
        [
          { id: 'w1', task: '改代码并自验' },
          { id: 'w2', task: '后续依赖活' },
        ],
        { w2: ['w1'] },
        { w1: 子代理改后验(out, p.cmd) },
      )

      expect(次数(p)).toBe(2) // 主控确实重跑了（否则这条「通过」证明不了什么）
      expect(结果(end, 'w1')?.status).toBe('completed')
      expect(结果(end, 'w2')?.status).toBe('completed')
      expect(startIds.some((s) => s.endsWith('/w2'))).toBe(true)
      // 过了也留痕（不是静默跳过）
      expect(summary).toContain('复现')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('③只读 node（没改过需验证的文件）⇒ 不重跑（对齐上游 worker-write-gate.ts:71-74）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-rc-readonly-'))
    try {
      const ro = await writeFixture(dir, 'ro', 'pass')
      const { end, startIds } = await runOnce(
        dir,
        [
          { id: 'w1', task: '只探查不改文件' },
          { id: 'w2', task: '后续依赖活' },
        ],
        { w2: ['w1'] },
        // 子代理**只**跑验证、不动任何文件 ⇒ 没有 `verifiedBy`（本门不适用）
        {
          w1: [
            { toolCalls: [{ id: 'ro#1', name: 'bash', arguments: JSON.stringify({ command: ro.cmd }) }] },
            { content: '探查完成' },
          ],
        },
      )

      expect(existsSync(ro.marker)).toBe(true)
      expect(次数(ro)).toBe(1) // 只有 worker 那一次 —— 主控**没**再跑
      expect(结果(end, 'w1')?.status).toBe('completed')
      expect(结果(end, 'w2')?.status).toBe('completed')
      expect(startIds.some((s) => s.endsWith('/w2'))).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('★④主控跑的是 worker **自报**的那条，不是 node 声明的 verify（命令来源搞反就红）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-rc-source-'))
    try {
      const x = await writeFixture(dir, 'x', 'pass') // worker 自己在日志里跑的那条
      const y = await writeFixture(dir, 'y', 'pass') // node 声明给**波间门**的那条
      const out = join(dir, 'w1.out.mjs')
      const { end } = await runOnce(
        dir,
        [
          { id: 'w1', task: '改代码并自验', verify: y.cmd },
          { id: 'w2', task: '后续依赖活' },
        ],
        { w2: ['w1'] },
        { w1: 子代理改后验(out, x.cmd) },
      )

      // X（worker 自报）：worker 1 次 + 主控复现 1 次 = 2
      expect(次数(x)).toBe(2)
      // Y（node 声明）：只有**波间门**跑那 1 次（它跑声明的那条，不跑自报的）
      expect(次数(y)).toBe(1)
      expect(结果(end, 'w1')?.status).toBe('completed')
      expect(结果(end, 'w2')?.status).toBe('completed')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('⑤未注入命令执行器 ⇒ 门不跑、不拦（逃生阀；模块级判据，理由见 spec 边界）', async () => {
    const 证据: NodeEvidence = { eventCount: 10, hasActivity: true, mutated: true, files: ['a.ts'], verifiedBy: 'make -f /tmp/none.Makefile verify-fixture' }
    // 不传执行器 ⇒ 门不跑（与波间门同一份注入：缺省就是不装，**不是静默放行**）
    const 无 = await recheckNodeDelivery({ evidence: 证据 })
    expect(无.status).toBe('not-run')
    // 正例对照：唯一差别就是注入了执行器 ⇒ 门真的跑起来（否则上面那条「不跑」证明不了什么）
    let 跑过 = 0
    const 有 = await recheckNodeDelivery({
      evidence: 证据,
      runCommand: async () => {
        跑过 += 1
        return { kind: 'success', output: 'ok' }
      },
    })
    expect(有.status).toBe('reproduced')
    expect(跑过).toBe(1)
  })

  it('⑥复现那次跑出假绿（exit 0 却自称零用例）⇒ 不算复现，理由点名「没验到东西」', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-rc-fg-'))
    try {
      const g = await writeFixture(dir, 'g', 'false-green-once')
      const out = join(dir, 'w1.out.mjs')
      const { end, summary } = await runOnce(
        dir,
        [
          { id: 'w1', task: '改代码并自验' },
          { id: 'w2', task: '后续依赖活' },
        ],
        { w2: ['w1'] },
        { w1: 子代理改后验(out, g.cmd) },
      )

      expect(次数(g)).toBe(2)
      expect(结果(end, 'w1')?.status).toBe('failed')
      expect(结果(end, 'w2')?.status).toBe('skipped')
      // 「没验到东西」既不是通过、也不是「命令挂了」——由假绿那条轴如实点名（与波间门裁决同源）
      expect(summary).toContain('假绿')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
