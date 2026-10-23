import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { editTool } from '../../src/agent/tools/edit.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LifecycleUserError } from '../../src/session/lifecycle.ts'
import { revertToMessage, type RevertToMessageResult } from '../../src/session/revert.ts'
import { checkpointLabelOf, checkpointLabelWithSeq, checkpointSeqOf, listCheckpoints } from '../../src/workspace/snapshot.ts'

/**
 * **消息级 revert**（`TODO.md` 的 `G3-14`；上游 `F§2H35`/`F§3#6`：sirius `session/revert.ts` 的
 * `revert`/`unrevert`/`cleanup`）——本仓落成：**一条命令把「文件 + 对话」一起回到某条消息**。
 *
 * **与上游的两处有意不同（如实记，都是本仓既有纪律推出来的）**：
 * - **不做「原地销毁历史」**：真相是 append-only 事件日志（`spec/session-events.md`）。回退 = **把前缀
 *   fork 成新会话**（`session fork --at` 的既有原语），**源会话原封不动** ⇒ 上游的 `unrevert` 在本仓
 *   **不需要**（没有东西被销毁，随时可以继续用源）；
 * - **不做 `cleanup`**：物理回收的通道是 compaction / reclaim（`spec/compaction.md`），不在这里另开一条
 *   删历史的路径。
 *
 * **本片真正补的是「文件 + 对话」之间那道缺了的关联**：影子快照此前**只记一个自由文本 label**
 * （`before: edit a.txt`），**不知道它对应会话的哪一刻** ⇒ 用户说不出「回到第 N 条消息的文件状态」，
 * 只能说「回到某个我不认识 hash 的文件状态」。补法 = 打点时把**会话位置**写进 label
 * （`#seq=<承载这条 tool-call 的 message/assistant 的 seq>`），回退时据此把两侧对齐。
 *
 * **对齐规则（本片的核心语义，判据钉着）**：目标 `toSeq` 那一刻的文件状态 =
 * **`seq > toSeq` 里「最早」的那条快照**的内容（快照打在**变更之前** ⇒ 它拍的正是「那一刻的磁盘」；
 * 若 `toSeq` 之后**没有任何**快照，说明**没有文件类工具改过文件**，文件本就无需恢复）。
 */

const run = promisify(execFile)
const dirs: string[] = []
async function tempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-revert-'))
  dirs.push(dir)
  return dir
}
// 清理带重试（同 `snapshot.test.ts` / `mutation-checkpoint.test.ts`）：本文件在临时目录里跑**真 git**，
// 与未退出的 git 进程有竞态（`ENOTEMPTY …/.git/ai`，`46c02f9` 修过）；`rm` 的退避重试是既有修法。
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

/** 脚本化 LLM（与 `mutation-checkpoint.test.ts` 同款）：先发工具调用，再收尾。 */
function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): LlmClient {
  let callCount = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(callCount, responses.length - 1)]!
    callCount += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls ? { reasoning_content: '测试工具调用思考' } : {}),
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock as unknown as typeof fetch)
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

/** 跑一轮「读 → 改 a.txt」的真会话（真 runner、真 dispatch、真影子 git）。 */
async function 跑一轮改文件(cwd: string, logFile: string, from: string, to: string, prompt: string): Promise<void> {
  const target = join(cwd, 'a.txt')
  const llm = sequencedLlm([
    // edit 有 read-first 门（spec/edit-tool.md）：先读一次才放行
    { toolCalls: [call(`r-${from}`, 'read_file', { path: target })] },
    { toolCalls: [call(`e-${from}`, 'edit', { path: target, old_string: from, new_string: to })] },
    { content: '改好了' },
  ])
  await new AgentRunner().run({
    prompt, sessionId: 's1', logFile, llm, decision: new Context(),
    tools: [readFileTool, editTool], env: { cwd },
  })
}

/** 承载某 toolCallId 的 `message/assistant` 的 seq（判据用；= 打点该记下的会话位置）。 */
function assistantSeqOf(log: EventLog, toolCallId: string): number {
  for (const e of log.snapshot()) {
    if (e.type !== 'message/assistant') continue
    if (e.content.some((p) => p.type === 'tool-call' && p.toolCallId === toolCallId)) return e.seq
  }
  throw new Error(`日志里没有承载 ${toolCallId} 的 message/assistant`)
}

describe('快照记住它对应的会话位置（G3-14 的前置）', () => {
  it('★ 自动打点把会话位置写进快照：seq = 承载该 tool-call 的 message/assistant 的 seq', async () => {
    const cwd = await tempRepo()
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '把 v1 改成 v2')

    const log = await EventLog.restore(logFile)
    const 期望 = assistantSeqOf(log, 'e-v1')
    const { ok, checkpoints } = await listCheckpoints({ cwd })
    expect(ok).toBe(true)
    // 自动打点的 label 形状 = `before: <路径>`（`mutation-checkpoint.ts` 的 `autoLabel` 只写被改的路径）
    const 自动 = checkpoints.find((c) => c.label.startsWith('before: ') && c.label.includes('a.txt'))
    expect(自动, '应当有一条自动打点（before: …/a.txt）').toBeDefined()
    expect(自动!.seq, '快照必须记下它对应的会话位置').toBe(期望)
    // 同一个位置也要能从 label 解析出来（单一来源：`checkpointSeqOf`）
    expect(checkpointSeqOf(自动!.label)).toBe(期望)
  })

  it('★ 没有位置后缀的快照 ⇒ seq 为 undefined（零迁移：旧影子仓库照读）', () => {
    expect(checkpointSeqOf('before: edit a.txt')).toBeUndefined()
    expect(checkpointSeqOf('手动打点')).toBeUndefined()
    expect(checkpointSeqOf('before: edit a.txt  #seq=42')).toBe(42)
  })

  it('★ 展示用的 label 与 `checkpointSeqOf` 是**同一个锚**（否则会出现「解得出位置、后缀却抹不掉」）', () => {
    // 拼 → 解 → 剥：三者往返闭合（`checkpointLabelWithSeq` 是唯一写法）
    const 拼 = checkpointLabelWithSeq('before: edit a.txt', 42)
    expect(checkpointSeqOf(拼)).toBe(42)
    expect(checkpointLabelOf(拼)).toBe('before: edit a.txt') // ★ 连带两个空格一起剥干净
    // 不带后缀的原样返回（不误伤用户自己写的 `#`）
    expect(checkpointLabelOf('手动打点')).toBe('手动打点')
    expect(checkpointLabelOf('fix #42 的回归')).toBe('fix #42 的回归') // ★ `#42` 不是 `#seq=`
    // 空白缺失的形态不算后缀（与 `checkpointSeqOf` 的 `^|\s` 同一条边界）
    expect(checkpointLabelOf('x#seq=3')).toBe('x#seq=3')
    expect(checkpointSeqOf('x#seq=3')).toBeUndefined()
  })
})

describe('revertToMessage：文件 + 对话一起回到那条消息（G3-14）', () => {
  it('★ 回到「改坏之前」：文件回到那一刻的内容，对话分叉成前缀，**源会话逐字节未变**', async () => {
    const cwd = await tempRepo()
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2-改坏了', '把 v1 改成 v2')

    const log = await EventLog.restore(logFile)
    const 源字节 = await readFile(logFile, 'utf8')
    // 目标 = 那条 user 消息（回合边界：它之前没有任何悬空 tool-call）
    const 用户seq = log.snapshot().find((e) => e.type === 'message/user')!.seq
    const forkFile = join(cwd, 'sf-revert.jsonl')

    const r: RevertToMessageResult = await revertToMessage({ sourceFile: logFile, toSeq: 用户seq, newFile: forkFile, cwd })

    // ① 文件侧：回到 v1（快照打在变更**之前**）
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('v1')
    expect(r.fileRestore?.checkpointSeq).toBeGreaterThan(用户seq)
    expect(r.fileRestore?.restored).toBe('.')
    // ② 对话侧：新会话 = 源 [1..用户seq] 的前缀 + 出生记录点名源与切割点
    const 新 = await EventLog.restore(forkFile)
    expect(新.snapshot().at(-1)!.seq).toBe(用户seq)
    expect(新.state.forkedFrom).toEqual({ file: basename(logFile), seq: 用户seq, sessionId: 's1' })
    // ③ 源**原封不动**（这就是本仓不需要 unrevert 的原因：没有东西被销毁）
    expect(await readFile(logFile, 'utf8')).toBe(源字节)
  })

  it('★ 用的是「toSeq 之后**最早**的那条快照」：回到第二轮之前 ⇒ 文件是第一轮改完的 v2', async () => {
    const cwd = await tempRepo()
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '改成 v2')
    await 跑一轮改文件(cwd, logFile, 'v2', 'v3', '改成 v3')

    const log = await EventLog.restore(logFile)
    const 两轮之间 = log.snapshot().filter((e) => e.type === 'message/user').at(-1)!.seq
    const forkFile = join(cwd, 'sf-revert.jsonl')

    const r = await revertToMessage({ sourceFile: logFile, toSeq: 两轮之间, newFile: forkFile, cwd })

    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('v2') // 第一轮的结果，不是 v3
    expect(r.fileRestore?.checkpointSeq).toBeLessThan(log.snapshot().at(-1)!.seq)
  })

  it('★ 有**多条**后继快照时取最早那条：回到两轮之前 ⇒ 文件是第一轮之前的内容', async () => {
    const cwd = await tempRepo()
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '改成 v2')
    await 跑一轮改文件(cwd, logFile, 'v2', 'v3', '改成 v3')

    const log = await EventLog.restore(logFile)
    const 首条用户seq = log.snapshot().find((e) => e.type === 'message/user')!.seq
    const forkFile = join(cwd, 'sf-revert.jsonl')
    // 这条 fixture 里 toSeq 之后有**两条**快照（两轮各一条）——取错（取最新那条）就会得到 v2/v3 而不是 v1
    const r = await revertToMessage({ sourceFile: logFile, toSeq: 首条用户seq, newFile: forkFile, cwd })

    const { checkpoints } = await listCheckpoints({ cwd })
    expect(checkpoints.filter((c) => c.seq !== undefined && c.seq > 首条用户seq).length).toBeGreaterThanOrEqual(2)
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('v1')
    expect(r.fileRestore?.checkpointSeq).toBe(Math.min(...checkpoints.map((c) => c.seq!)))
  })

  it('★ 回退后把「被撤销那一步原本要跑的调用」摆出来（G3-16 的重新提议；参数原样取自日志）', async () => {
    const cwd = await tempRepo()
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '改成 v2')

    const log = await EventLog.restore(logFile)
    const 用户seq = log.snapshot().find((e) => e.type === 'message/user')!.seq
    const r = await revertToMessage({ sourceFile: logFile, toSeq: 用户seq, newFile: join(cwd, 'sf.jsonl'), cwd })

    // 快照记的位置 = 那条 assistant 消息的 seq ⇒ 它的 tool-call（名字 + **原参数**）被摆出来
    expect(r.reproposed).toEqual([
      { toolCallId: 'e-v1', toolName: 'edit', input: { path: join(cwd, 'a.txt'), old_string: 'v1', new_string: 'v2' } },
    ])
  })

  it('★ toSeq 之后没有任何快照 ⇒ **不恢复文件**、如实说明（不是静默、也不是错误）', async () => {
    const cwd = await tempRepo()
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '改成 v2')

    const log = await EventLog.restore(logFile)
    const 末条 = log.snapshot().at(-1)!.seq
    const forkFile = join(cwd, 'sf-revert.jsonl')

    const r = await revertToMessage({ sourceFile: logFile, toSeq: 末条, newFile: forkFile, cwd })

    expect(r.fileRestore).toBeUndefined()
    expect(r.fileRestoreSkipped, '要说清为什么没动文件').toContain('没有')
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('v2') // 文件保持原样
  })

  it('★ toSeq 落在回合中间 ⇒ 拒（列出锚点），且**文件未动、没造出新会话文件**（先校验、后副作用）', async () => {
    const cwd = await tempRepo()
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '改成 v2')
    await 跑一轮改文件(cwd, logFile, 'v2', 'v3', '改成 v3')

    const log = await EventLog.restore(logFile)
    const 工具调用seq = assistantSeqOf(log, 'e-v1') // 第一轮那条 tool-call：悬空在工具结果之前，不是回合边界
    const forkFile = join(cwd, 'sf-revert.jsonl')

    const err = await revertToMessage({ sourceFile: logFile, toSeq: 工具调用seq, newFile: forkFile, cwd })
      .then(() => undefined, (e: unknown) => e as Error)

    expect(err).toBeInstanceOf(LifecycleUserError)
    expect(err?.message).toContain('锚点')
    // ★ 这一格钉的是「**先校验、后副作用**」：若把边界校验拿掉，代码会先用「seq > toSeq 的最早快照」
    // （= 第二轮那条，内容是 v2）把文件改掉，再在 fork 那步抛 —— 于是这里读到 v2 而不是 v3。
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('v3')
    await expect(readFile(forkFile, 'utf8')).rejects.toThrow() // ★ 也没造出半截新会话
  })

  it('★ toSeq 越界 ⇒ 拒（不是静默截到范围内）', async () => {
    const cwd = await tempRepo()
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '改成 v2')

    const err = await revertToMessage({ sourceFile: logFile, toSeq: 9999, newFile: join(cwd, 'x.jsonl'), cwd })
      .then(() => undefined, (e: unknown) => e as Error)
    expect(err).toBeInstanceOf(LifecycleUserError)
    expect(err?.message).toContain('越界')
  })
})
