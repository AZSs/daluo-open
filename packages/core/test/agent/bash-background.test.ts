import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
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
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })
})

/**
 * **`task_stop` 必须真的把孙进程收干净**（`U-10`，2026-11-27 真机探针抓到的 P0 级泄漏）。
 *
 * 现场：后台起一条 `bash -c 'trap : TERM; while true; …' &`（**忽略 SIGTERM** 的孙进程），
 * `task_stop` 返回 `{stopped:true}`、`task_list` 显示 `已停止`，而那个孙进程**以 PPID=1 活着**
 * （`ps` 实证）—— 端口/文件锁/CPU 一直被占，daluo 退出收尾走的也是同一个 `stop()`。
 *
 * 两处根因（都在这条判据的射程内）：
 * ① `stop()` 只 `kill(-pgid, TERM)`，**没有子孙快照**（job control 另开组的收不到）；
 * ② `close` 回调 `清Stop账()` 里 **`clearTimeout` 了 SIGKILL 定时器**，而组长往往先于
 *    TERM-immune 的孙进程退出 ⇒ 补刀在最需要它的场景里永远不触发。
 *
 * 现有判据只停 `sleep 10`（它收到 TERM 就死）⇒ **测不到这个洞**，所以单列一条。
 */
describe('[AC-3] 忽略 SIGTERM 的孙进程也要被收掉（U-10）', () => {
  it('★ 后台 `trap : TERM; while true` 被 stop 后，`ps` 里不许留 PPID=1 的残党', async () => {
    if (!有可用POSIX壳()) return
    /**
     * **leader 必须活到被叫停那一刻**（这才是原 bug 的场景）：
     * 孙进程 `trap : TERM` 吃掉 SIGTERM，leader 在前台 `sleep 30`——所以 stop() 时任务仍是 running，
     * 组长先死于 TERM，而 TERM-immune 的孙进程活下来 + `close` 取消补刀 = 孤儿。
     * （若 leader 立刻退出，任务已 completed，`stop()` 直接返回 false —— 那是另一种形态，另测。）
     */
    // **唯一标记**：只有自己起的进程会带它 —— 否则上一次失败留下的残党会让这条判据假红
    const 标记 = `daluo-u10-${process.pid}-${Date.now().toString(36)}`
    const bg = await bashTool.run({
      command: `bash -c 'trap : TERM; while true; do sleep 5; done # ${标记}' > /dev/null 2>&1 & sleep 30 # ${标记}`,
      run_in_background: true,
    })
    const taskId = taskIdOf(String(bg.kind === 'success' ? bg.output : ''))
    await new Promise((r) => setTimeout(r, 300)) // 等孙进程真起来

    await taskStopTool.run({ task_id: taskId })
    // 宽限期 250ms ⇒ 等 1.5s 足够补刀
    await new Promise((r) => setTimeout(r, 1500))

    // **判据落在 ps 上**（不是 task_list 的状态）：状态说 stopped 而进程还活着，正是这个 bug 的形态
    const ps = execFileSync('ps', ['-Ao', 'pid=,ppid=,command='], { encoding: 'utf8' })
    const 残党 = ps.split('\n').filter((l) => l.includes(标记))
    expect(残党, `★ 孙进程没收干净：\n${残党.join('\n')}`).toEqual([])
  }, 60_000)
})

/**
 * **后台的 stderr 要同时做到两件事**（第三轮审查 P1-A / P1-B）：
 * ① **看得见**（进 `task.output`，否则纯 stderr 失败显示「(无输出)」）；
 * ② **判得准**（进退出码判定，且**长输出裁掉早期 `fatal:` 也不影响**——用 sticky 硬错样本）。
 */
describe('[AC-10] 后台 stderr：既要看得见，也要判得准（U-10 三轮）', () => {
  it('★ 纯 stderr 的失败 ⇒ output 里有错误正文（不是「(无输出)」），且 status=error', async () => {
    const bg = await bashTool.run({ command: 'echo BOOM-ONLY-STDERR >&2; exit 1', run_in_background: true })
    const taskId = taskIdOf(String(bg.kind === 'success' ? bg.output : ''))
    const 文本 = await waitForTerminal(taskId)
    expect(文本, '★ 后台的 stderr 必须进 output（可见性）').toContain('BOOM-ONLY-STDERR')
  }, 60_000)

  it('★ 非 git 目录的 `git diff --quiet` 在**后台**也判 error（与前台的 stderr 口径一致）', async () => {
    const 非仓 = mkdtempSync(join(tmpdir(), 'daluo-bg-notrepo-'))
    const bg = await bashTool.run({ command: 'git diff --quiet --exit-code HEAD -- .', cwd: 非仓, run_in_background: true })
    const taskId = taskIdOf(String(bg.kind === 'success' ? bg.output : ''))
    const 文本 = await waitForTerminal(taskId)
    /**
     * **判据必须钉到具体那一行**（第三轮审查让我发现：只 `toContain('失败')` 会命中别处的字，
     * 变异后照样绿）。所以钉两件：状态是失败、且输出里带着 git 的硬错原文。
     */
    expect(文本, '★ 不许把「命令根本没跑成」说成「有差异」（completed）').not.toContain('已完成')
    expect(文本, '★ 要把 git 的硬错原文给出来').toContain('Could not access')
  }, 60_000)
})

/** **余下四条 P2**（第三轮审查）：readOnly fail-open / 后台非法 workspace / 后台 stdin / 超时文案。 */
describe('[AC-13] 余下四条（U-10 三轮）', () => {
  it('★ `sandbox.readOnly` 单独给出 ⇒ **fail loud**（静默失效是 fail-open）', async () => {
    const r = await bashTool.run({ command: 'echo X', sandbox: { readOnly: true } } as never)
    expect(r.kind).toBe('error')
    if (r.kind === 'error') {
      expect(r.message).toContain('readOnly')
      expect(r.message, '要点出缺什么').toContain('workspace')
    }
  }, 30_000)

  it('★ 后台 + 非法 workspace ⇒ **error result**（不是抛异常）', async () => {
    const r = await bashTool.run({ command: 'echo x', run_in_background: true, sandbox: { workspace: '/tmp/a"b' } } as never)
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('没有执行')
  }, 30_000)

  it('★ 后台读 stdin 的命令**不许卡住**（stdin 要 ignore，前台同款）', async () => {
    const bg = await bashTool.run({ command: 'cat', cwd: tmpdir(), run_in_background: true })
    const taskId = taskIdOf(String(bg.kind === 'success' ? bg.output : ''))
    const 文本 = await waitForTerminal(taskId, 5000)
    expect(文本, '★ stdin 是管道的话 cat 永远等不到 EOF').toMatch(/已完成|失败/)
  }, 30_000)

  it('★ 超时转后台的文案：点名「超时」、秒数按毫秒自适应（不说「0s」）', async () => {
    const r = await bashTool.run({ command: 'sleep 3', timeoutMs: 300, cwd: tmpdir() })
    expect(r.kind).toBe('success')
    const 文本 = String(r.kind === 'success' ? r.output : '')
    expect(文本, '★ 不许说「已超过 0s」').not.toContain('已超过 0s')
    expect(文本).toContain('超时')
    expect(文本, '300ms 要说成 300ms').toContain('300ms')
    expect(文本, '要让模型知道命令没跑完').toContain('没有跑完')
  }, 60_000)
})

/**
 * **sticky 硬错样本要顶住滑窗**（第四轮审查 P1-B）：
 * `stderr累计` 是 256KB 滑窗，长输出会把早期的 `fatal:` 裁掉 —— 若判定只读滑窗，
 * 同一命令前台判 error、后台判完成（前后台同语义就破了）。
 */
describe('[AC-15] 长 stderr 里的早期硬错仍生效（U-10 四轮）', () => {
  it('★ 先打一行 `fatal:`，再灌 >256KB stderr，最后 exit 1 ⇒ 仍判失败（不是「有差异/完成」）', async () => {
    const 非仓 = mkdtempSync(join(tmpdir(), 'daluo-big-err-'))
    // 早期 fatal: + 大段 stderr + 末段是表内命令（git diff）⇒ 只看滑窗就会漏掉那条 fatal:
    const bg = await bashTool.run({
      command: 'printf "fatal: early-hard-error\\n" >&2; head -c 300000 /dev/zero | tr "\\0" "x" >&2; git diff --quiet --exit-code HEAD -- . 2>/dev/null',
      cwd: 非仓,
      run_in_background: true,
    })
    const taskId = taskIdOf(String(bg.kind === 'success' ? bg.output : ''))
    const 文本 = await waitForTerminal(taskId, 15000)
    expect(文本, '★ 滑窗裁掉了早期 fatal: ⇒ 会误判成完成').not.toContain('已完成')
    expect(文本).toContain('失败')
  }, 60_000)
})

/** **`handedOff` 这个结构化事实必须真的产出**（第四轮审查：判据侧修好了，产出侧没有判据） */
describe('[AC-16] 超时交接要产出 handedOff（U-10 四轮）', () => {
  it('★ 真跑一次超时交接 ⇒ 结果里带 `handedOff: true`（不是只靠文案）', async () => {
    const r = await bashTool.run({ command: 'sleep 3', timeoutMs: 300, cwd: tmpdir() })
    expect(r.kind).toBe('success')
    expect((r as { handedOff?: unknown }).handedOff, '★ 完成门靠这个字段拒收，缺了它就白改').toBe(true)
    // 收尾：把转出去的那个后台任务停掉，别留在 registry 里
    const m = /task-\d+/u.exec(String(r.kind === 'success' ? r.output : ''))
    if (m !== null) await taskStopTool.run({ task_id: m[0] })
  }, 60_000)
})
