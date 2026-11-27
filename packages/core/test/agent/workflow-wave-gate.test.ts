/**
 * workflow 波间门判据（spec/workflow.md 演进「波间门」，G5-47 第二件）。
 *
 * 钉在**真被消费的那两份数据**上：**workflow 工具返回给模型的汇总** 与 **`workflow/end` 事件**。
 * 手法：真 `AgentRunner` + 脚本化 `LlmClient`（**不手写事件、不绕过 dispatch**）+ **真 bash 工具**
 * （装配 `daluoTools`；**不传 `sandbox.workspace`** ⇒ 无 seatbelt 依赖）+ 临时目录里的**真标记文件**
 * ——「命令真跑了」用**可同步观测的副作用**证明，而不是"日志里有一行"。
 *
 * ⚠️ **声明的验证命令必须把关键词放在「命令位」**：本仓形状表（`DEFAULT_VERIFY_PATTERNS`，
 * `completion-guard.ts:58-80`）是**词边界**匹配（前导须是行首/空白/`;&|(`），所以
 * `npx my-test-runner` 这类「关键词藏在 `--flag`/包名里」的写法**不命中**
 * ⇒ 门如实判 `unverifiable` 且**不执行**（见 ④）。本文件统一用 `make -f <Makefile> verify`
 * （`make` 在命令位，命中）。这不是测试将就，而是**表的口径本身**——已如实写进 spec 的「边界」。
 *
 * **`node --test` 是例外（2026-11-10 起命中）**：它原本也落在上面那条口径外（`test` 前导是 `-`），
 * 由评测 `eval/suites/real/01` 跑出来——纯 `node:test` 项目（`package.json` 无 `scripts`）
 * 永远判 `verification-missing`、模型被提醒两次去换命令。已给它加**独立一条**模式
 * （认 `--test` / `--test-only`，不认 `node <脚本>`），两门共用同一张表所以一起生效。
 */
import { describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { evaluateWaveGate } from '../../src/agent/workflow/wave-gate.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { daluoTools } from '../../src/agent/tools/index.ts'
import { 能跑真verify命令 } from '../helpers/real-verify-env.ts'

// 机器条件（真 make + 认得 Windows 绝对路径的 POSIX shell）不满足时如实跳过，理由见 helper 文件头。
const 跳过真verify = !能跑真verify命令()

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

/** 真跑一轮「主代理调 workflow」：返回主 log 的 workflow/end、工具返回给模型的汇总、以及子代理启动序。 */
async function runOnce(
  dir: string,
  nodes: NodeSpec[],
  dependsOn: Record<string, string[]> = {},
): Promise<{ end: { results: NodeResult[] }; summary: string; startIds: string[] }> {
  const logFile = join(dir, 's.jsonl')
  const decision = new Context()
  let i = 0
  const fetchMock = vi.fn(async () => {
    // 第 1 轮：主代理调 workflow（声明式 DAG）；其后所有轮（含子代理的每一轮）：直接收尾。
    const r = [
      { toolCalls: [{ id: 'w1', type: 'function' as const, name: 'workflow', arguments: JSON.stringify({ nodes, dependsOn }) }] },
      { content: '收到汇总' },
    ][Math.min(i, 1)]!
    i += 1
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
      { status: 200 },
    )
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

  await new AgentRunner().run({
    prompt: '编排',
    sessionId: 's1',
    logFile,
    llm,
    decision,
    tools: daluoTools, // 含真 bash 工具（门经它真跑命令）
    enableWorkflow: true,
  })
  const log = await EventLog.restore(logFile)
  const events = log.snapshot()
  await decision.fiber.dispose()

  const rawEnd = events.find((e) => e.type === 'workflow/end') as unknown as { results: NodeResult[] } | undefined
  const results = rawEnd?.results ?? []
  // 汇总 = workflow 那一次 tool/result 的 output（模型真读到的那份）
  const summary = events
    .filter((e) => e.type === 'tool/result')
    .map((e) => JSON.stringify((e as unknown as { output?: unknown }).output ?? ''))
    .join('\n')
  const startIds = events
    .filter((e) => e.type === 'subagent/start')
    .map((e) => String((e as unknown as { subagentId?: string }).subagentId ?? ''))

  return { end: { results }, summary, startIds }
}

interface VerifyFixture {
  /** 声明的验证命令（`make` 在**命令位** ⇒ 命中形状表）。 */
  cmd: string
  /** 真跑过就会出现的标记文件（"命令真执行了"的可同步观测证据）。 */
  marker: string
  /** fail-once 用来分两次行为的哨兵。 */
  seen: string
  /** 被测脚本的绝对路径（失败详情里会带上它）。 */
  script: string
}

/**
 * 造一条**真跑得起来**的验证命令：`make -f <Makefile> verify` → recipe 真跑一个 node 脚本 →
 * 真写标记文件 → 按 `mode` 退 0 / 非 0（非 0 由 bash 工具落成 `kind:'error'`，正是门的失败输入）。
 *
 * 用**绝对**路径且 recipe 里显式引用 `process.execPath`：子进程环境经 `scrubbedParentEnv()` 脱敏
 * （只摘敏感变量名，PATH 仍在），但显式路径让 fixture 连 PATH 都不依赖。
 */
async function writeVerifyFixture(dir: string, name: string, mode: 'pass' | 'fail' | 'fail-once'): Promise<VerifyFixture> {
  const marker = join(dir, `${name}.marker`)
  const seen = join(dir, `${name}.seen`)
  const script = join(dir, `${name}.check.mjs`)
  const head = `import { existsSync, writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, '1')\n`
  // 失败时把 script 路径写进 stderr —— 门失败详情里就能看到是**哪条脚本**在报错
  const body =
    mode === 'pass'
      ? `${head}process.exit(0)\n`
      : mode === 'fail'
        ? `${head}console.error(\`fixture ${name} 故意失败：${script}\`)\nprocess.exit(3)\n`
        : // fail-once：首次非 0（并留 seen），第二次退 0 —— 复评语义的输入
          `${head}if (!existsSync(${JSON.stringify(seen)})) {\n  writeFileSync(${JSON.stringify(seen)}, '1')\n  console.error(\`fixture ${name} 首次失败：${script}\`)\n  process.exit(3)\n}\nprocess.exit(0)\n`
  await writeFile(script, body)
  const makefile = join(dir, 'Makefile')
  // recipe 行必须是 **TAB** 缩进；`.PHONY` 关键——否则 cwd 里万一有个同名文件，make 会认为「已是最新」
  // 而**不跑 recipe**（那样「命令真跑了」的证据就假了）；make 非 0 ⇒ bash 工具落 error（make 不在否定退出码语义表里）
  await writeFile(makefile, `.PHONY: verify-fixture\nverify-fixture:\n\t${JSON.stringify(process.execPath)} ${JSON.stringify(script)}\n`)
  return { cmd: `make -f ${makefile} verify-fixture`, marker, seen, script }
}

describe('workflow 波间门（真 AgentRunner + 真 bash 工具）', () => {
  it.skipIf(跳过真verify)('★①本波声明的 verify 真跑且失败 ⇒ 余下 node 全 skipped（不静默放行），汇总带门失败原因', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wfg-fail-'))
    try {
      const { cmd, marker } = await writeVerifyFixture(dir, 'failing', 'fail')
      const { end, summary, startIds } = await runOnce(
        dir,
        [
          { id: 'w1', task: '改代码', verify: cmd },
          { id: 'w2', task: '后续依赖活' },
        ],
        { w2: ['w1'] },
      )

      // 「真跑了」用可同步观测的副作用证明（不是"日志里有一行"）
      expect(existsSync(marker)).toBe(true)
      // 本波 node 自己没问题（那是证据门的职责），但**下一波不许跑**
      expect(end.results.find((r) => r.nodeId === 'w1')?.status).toBe('completed')
      expect(end.results.find((r) => r.nodeId === 'w2')?.status).toBe('skipped')
      expect(startIds.some((s) => s.endsWith('/w2'))).toBe(false)
      // 模型拿到的汇总里能看到是哪条命令没过
      expect(summary).toContain(cmd)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.skipIf(跳过真verify)('②verify 通过 ⇒ 后续波正常执行（正例对照，防「一律拦」）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wfg-pass-'))
    try {
      const { cmd, marker } = await writeVerifyFixture(dir, 'passing', 'pass')
      const { end, startIds } = await runOnce(
        dir,
        [
          { id: 'w1', task: '改代码', verify: cmd },
          { id: 'w2', task: '后续依赖活' },
        ],
        { w2: ['w1'] },
      )

      expect(existsSync(marker)).toBe(true)
      expect(end.results.find((r) => r.nodeId === 'w2')?.status).toBe('completed')
      expect(startIds.some((s) => s.endsWith('/w2'))).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('③不声明 verify ⇒ 门不跑、不拦（不误伤既有的 workflow 用法）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wfg-none-'))
    try {
      const { end, startIds } = await runOnce(
        dir,
        [
          { id: 'w1', task: '改代码' },
          { id: 'w2', task: '后续依赖活' },
        ],
        { w2: ['w1'] },
      )

      expect(end.results.find((r) => r.nodeId === 'w1')?.status).toBe('completed')
      expect(end.results.find((r) => r.nodeId === 'w2')?.status).toBe('completed')
      expect(startIds.some((s) => s.endsWith('/w2'))).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('④非验证形状的命令 ⇒ 记 unverifiable 且**不执行**（副作用缺席），也不拦', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wfg-shape-'))
    try {
      // 两条都不命中形状表，但理由不同：①自由文本（`echo … >`）②**命令里一个验证关键词都没有**
      // （`node <脚本>`：既不是 `--test`，文件名也不叫 test）。
      //
      // ⚠️ 后者的样本**原先是 `node --test <path>`**，2026-11-10 起它**命中**了 —— 那张表补了
      // Node 内置测试运行器（评测 `eval/suites/real/01` 跑出来的缺口：纯 `node:test` 项目永远
      // 判 verification-missing）。所以换成 `node <脚本>`：它仍是要钉的那条边界（**形状**表不是
      // 「声明了就一定跑」），而且**真能执行、真会写标记**，判据才有分辨力（换成一条不存在的
      // 命令也能让标记缺席，那是假绿）。
      const markerFree = join(dir, 'free.marker')
      const markerPlainNode = join(dir, 'plainnode.marker')
      const plainNodeFile = join(dir, 'plausible.app.mjs')
      await writeFile(plainNodeFile, `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(markerPlainNode)}, '1')\n`)

      const { end, summary } = await runOnce(
        dir,
        [
          { id: 'w1', task: '改代码', verify: `echo hi > ${markerFree}` },
          { id: 'w2', task: '改代码', verify: `node ${plainNodeFile}` },
          { id: 'w3', task: '后续依赖活' },
        ],
        { w3: ['w1', 'w2'] },
      )

      // 自由文本 / 命令里没有验证关键词 —— 两种都不许被当 shell 跑
      expect(existsSync(markerFree)).toBe(false)
      expect(existsSync(markerPlainNode)).toBe(false)
      // 它们是「没把它当验证」而不是「验证没过」⇒ 不拦
      expect(end.results.find((r) => r.nodeId === 'w3')?.status).toBe('completed')
      // 但要**可见**（不是静默丢弃）
      expect(summary).toContain('不执行')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.skipIf(跳过真verify)('⑤自愈复评：首次失败、复评通过 ⇒ 放行（有界一次）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wfg-heal-'))
    try {
      const { cmd, marker, seen } = await writeVerifyFixture(dir, 'flaky', 'fail-once')
      const { end } = await runOnce(
        dir,
        [
          { id: 'w1', task: '改代码', verify: cmd },
          { id: 'w2', task: '后续依赖活' },
        ],
        { w2: ['w1'] },
      )

      expect(existsSync(marker)).toBe(true)
      expect(existsSync(seen)).toBe(true) // 第一次确实跑过（且非 0）
      expect(end.results.find((r) => r.nodeId === 'w2')?.status).toBe('completed') // 复评通过 ⇒ 放行
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('⑥拦截理由落到 workflow/end 的 skipped node 上（真被消费的数据）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wfg-reason-'))
    try {
      const { cmd } = await writeVerifyFixture(dir, 'failing2', 'fail')
      const { end } = await runOnce(
        dir,
        [
          { id: 'w1', task: '改代码', verify: cmd },
          { id: 'w2', task: '后续依赖活' },
        ],
        { w2: ['w1'] },
      )

      const skipped = end.results.find((r) => r.nodeId === 'w2')
      expect(skipped?.status).toBe('skipped')
      expect(skipped?.result ?? '').toContain('波间门')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

/**
 * **管道命令与完成门同源拒收**（`U-10` 第四轮审查 P2）。
 *
 * `$?` 只反映末段 ⇒ `npm test | tail -3` 里测试失败也报 0。完成门已拒收；本门若不拒就是**两套口径**，
 * 而本文件头注自称「判据与完成门同源」——那会变成假话。
 */
describe('[AC-18] 波次门：管道命令拒收（U-10 四轮）', () => {
  it('★ `npm test | tail -3` ⇒ `unverifiable`，且**不执行**它', async () => {
    let 跑过 = 0
    const r = await evaluateWaveGate({
      wave: 1,
      commands: ['npm test | tail -3'],
      runCommand: async () => { 跑过 += 1; return { kind: 'success', output: 'ok' } as never },
    })
    expect(跑过, '★ 判不了形状的命令不许当 shell 跑').toBe(0)
    expect(r.checks[0]?.status).toBe('unverifiable')
    expect(r.checks[0]?.detail ?? '', '要点出原因（管道退出码不可信）').toContain('管道')
  })

  it('对照组：不带管道的 `npm test` 照旧执行并判 passed（别把它修成一律不执行）', async () => {
    let 跑过 = 0
    const r = await evaluateWaveGate({
      wave: 1,
      commands: ['npm test'],
      runCommand: async () => { 跑过 += 1; return { kind: 'success', output: 'ok' } as never },
    })
    expect(跑过).toBe(1)
    expect(r.checks[0]?.status).toBe('passed')
  })
})
