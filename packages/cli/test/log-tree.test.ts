import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '@daluo/core'

import { runLogCommand } from '../src/log.ts'
import { 渲染树 } from '../src/log-tree.ts'
import { buildTraceTree } from '@daluo/core/internal'

/**
 * `daluo log --tree`（spec/trace-tree.md）：因果树投影的**真消费方**。
 *
 * 判据钉在「真 `EventLog` 写出的日志 → 真命令 → 真输出」上。为什么必须有一个真消费方：
 * 投影本身是纯函数，光有单测就是没人用的抽象——本仓禁止「加了能力但没有出口」。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-log-tree-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Captured {
  out: string[]
  err: string[]
  code: number
}

async function run(argv: string[], cwd: string): Promise<Captured> {
  const out: string[] = []
  const err: string[] = []
  const code = await runLogCommand(['log', ...argv], { out: (l) => out.push(l), err: (l) => err.push(l), cwd })
  return { out, err, code }
}

/**
 * 造一个「一趟里什么都干过」的会话（seq 从 1 递增）：
 * run → 批次（一成一败）→ 验证子代理（verdict 收尾）→ 未收尾子代理 → 工作流（含 skipped/failed node）。
 */
async function seedTraceSession(dir: string): Promise<string> {
  const file = join(dir, '.daluo', 'sessions', 'trace.jsonl')
  const log = await EventLog.restore(file)
  const 起点 = Date.parse('2026-11-09T10:00:00.000Z')
  /** 每条事件隔 1 秒（真实日志就是这样，也让「时长」列有非零值可断言）。 */
  const tsAt = (n: number): string => new Date(起点 + n * 1000).toISOString()
  let seq = 1
  const append = (event: Record<string, unknown>): Promise<void> =>
    log.append({ sessionId: 'trace', seq: seq, ts: tsAt(seq++), ...event } as never)

  await append({ type: 'session/created' })
  await append({ type: 'message/user', content: '做点事' })
  await append({
    type: 'message/assistant',
    content: [
      { type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'ls' } },
      { type: 'tool-call', toolCallId: 'c2', toolName: 'grep', input: { pattern: 'x' } },
    ],
  })
  await append({ type: 'tool/batch', toolCallIds: ['c1', 'c2'], startedAt: tsAt(2), ok: 1, failed: 1, ignorable: true })
  await append({ type: 'tool/result', toolCallId: 'c1', output: 'ok' })
  await append({ type: 'tool/result', toolCallId: 'c2', output: { error: 'boom' } })
  await append({ type: 'subagent/start', subagentId: 'verify-a', task: '验证一件事' })
  await append({ type: 'verify/verdict', verifierId: 'verify-a', claim: '交付自述', verdict: 'verified', artifacts: [], logFile: '/tmp/verify-a.jsonl' })
  await append({ type: 'subagent/start', subagentId: 'sa-open', task: '没等到报告的子代理' })
  await append({
    type: 'workflow/start',
    workflowId: 'wf1',
    nodes: [{ id: 'n1', task: '第一步' }, { id: 'n2', task: '第二步' }],
    dependsOn: { n1: [] },
  })
  await append({
    type: 'workflow/end',
    workflowId: 'wf1',
    results: [{ nodeId: 'n1', status: 'completed' }, { nodeId: 'n2', status: 'failed' }],
  })
  return file
}

describe('daluo log --tree', () => {
  it('★ 真日志 → 因果树：run 是根，批次/子代理/工作流按层级挂在下面', async () => {
    const dir = await tempDir()
    await seedTraceSession(dir)
    const r = await run(['trace.jsonl', '--tree'], dir)
    expect(r.code).toBe(0)
    const text = r.out.join('\n')
    // 表头：几个 run + 归属证据（证据等级必须露在表面——它是推断来的父子关系）
    expect(text).toContain('1 个 run')
    expect(text).toContain('归属证据：seq')
    // run 行 + 缩进两格的直接子节点
    expect(text).toMatch(/^run {2}#2→#\d+ {2}ok {2}做点事$/m)
    expect(text).toMatch(/^ {2}tool-batch {2}#4→#6 {2}failed {2}\S+ {2}2 个调用 {2}ok=1 failed=1$/m)
    // 批次内的调用（名字取自 assistant 的 tool-call 块）
    expect(text).toMatch(/^ {4}tool-call {2}#4→#5 {2}ok {2}\S+ {2}bash$/m)
    expect(text).toMatch(/^ {4}tool-call {2}#4→#6 {2}failed {2}\S+ {2}grep$/m)
  })

  it('★ 子代理按 verify/verdict 收尾（跨字段配对）；没有收尾的保持 unfinished 并给人话原因', async () => {
    const dir = await tempDir()
    await seedTraceSession(dir)
    const r = await run(['trace.jsonl', '--tree'], dir)
    const text = r.out.join('\n')
    expect(text).toMatch(/^ {2}subagent {2}#7→#8 {2}ok {2}\S+ {2}verify-a {2}task=/m)
    expect(text).toMatch(/^ {2}subagent {2}#9→#9 {2}unfinished {2}sa-open .*← /m)
    // 表头把未收尾的数字也报出来（不许让读者自己数）
    expect(text).toContain('未收尾 1 个')
  })

  it('★ 工作流：node 结论来自 workflow/end（skipped 不算失败）', async () => {
    const dir = await tempDir()
    await seedTraceSession(dir)
    const r = await run(['trace.jsonl', '--tree'], dir)
    const text = r.out.join('\n')
    expect(text).toMatch(/^ {2}workflow {2}#10→#11 {2}failed {2}\S+ {2}wf1 {2}nodes=2 edges=0$/m)
    expect(text).toMatch(/^ {4}workflow-node {2}#10→#11 {2}ok {2}n1 {2}task=/m)
    expect(text).toMatch(/^ {4}workflow-node {2}#10→#11 {2}failed {2}n2 {2}task=/m)
  })

  it('★ `--tree` 与 `--lines` / `--repairs` / `--export` 互斥（静默取其一 = 拿到不是要的那段）', async () => {
    const dir = await tempDir()
    await seedTraceSession(dir)
    for (const argv of [['trace.jsonl', '--tree', '--lines', '5'], ['trace.jsonl', '--tree', '--repairs'], ['trace.jsonl', '--tree', '--export']]) {
      const r = await run(argv, dir)
      expect(r.code, `argv=${JSON.stringify(argv)} 应当拒`).toBe(42)
      expect(r.err.join('\n')).toContain('互斥')
    }
  })

  it('日志损坏 ⇒ 退出码 4（树是读全量，窗口内那条坏掉一样不许假装读到）', async () => {
    const dir = await tempDir()
    const file = await seedTraceSession(dir)
    const text = (await readFile(file, 'utf8')).replace('"content":"做点事"', '"content":"做点事呀"')
    await writeFile(file, text, 'utf8')
    const r = await run(['trace.jsonl', '--tree'], dir)
    expect(r.code).toBe(4)
    expect(r.err.join('\n')).toMatch(/校验和|损坏|corrupt/i)
  })
})

/** 渲染是纯函数：给同一棵树两次，输出逐字相同（不吃状态、不吃时钟）。 */
describe('渲染树', () => {
  it('同一棵树渲染两次逐字相同；表头在无 data 证据时说明是按 seq 推断', () => {
    const 树 = buildTraceTree([
      { sessionId: 's', seq: 1, ts: '2026-11-09T10:00:00.000Z', type: 'message/user', content: '你好' },
      { sessionId: 's', seq: 2, ts: '2026-11-09T10:00:01.000Z', type: 'tool/result', toolCallId: 'c9', output: 'ok' },
    ] as never)
    const 一 = 渲染树(树)
    const 二 = 渲染树(树)
    expect(一).toEqual(二)
    expect(一[0]).toContain('归属证据：seq')
    expect(一.join('\n')).toContain('run  #1→#2  ok  你好')
  })

  it('长属性值只在**渲染时**截断：终端行不被整段判据压成散文，结构里仍是原文', () => {
    const 长任务 = '一段很长的判据描述，'.repeat(20)
    const 树 = buildTraceTree([
      { sessionId: 's', seq: 1, ts: '2026-11-09T10:00:00.000Z', type: 'message/user', content: '你好' },
      { sessionId: 's', seq: 2, ts: '2026-11-09T10:00:01.000Z', type: 'subagent/start', subagentId: 'sa', task: 长任务 },
    ] as never)
    const 行 = 渲染树(树).join('\n')
    expect(行).toContain('task=一段很长的判据描述，')
    expect(行).toContain('…')
    expect(行).not.toContain(长任务) // 整段原文不该进终端行
    expect(树.runs[0]?.children[0]?.attrs?.task).toBe(长任务) // 结构里原样保留（渲染不改事实）
  })
})
