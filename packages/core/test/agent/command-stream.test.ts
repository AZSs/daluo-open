import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { 命令流, 建命令通道, 命令尾部上限, type 命令帧 } from '../../src/agent/command-stream.ts'
import { bashTool } from '../../src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * 命令流的运行态登记（`G2-44`，spec/command-stream.md）。
 *
 * 判据钉五句：①**边跑边推**（输出帧在命令结束**之前**就到，且分块——不是退出时一次性灌）；
 * ②`命令起` 带的是 `(toolCallId, 会话日志)`（页面要按会话分频道）；③**单独停某一条**：停的是
 * **整棵进程树**，工具回头把「用户停了」与「超时」说成**两句不同的话**（不许再折叠成
 * `killed (timeout)`）；④停不掉的三档理由各不相同（`没有这条`/`已结束`/`已停`）；⑤没有通道时
 * （直调工具、无日志的嵌入方）**一切照旧**，命令照跑。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-cmd-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  命令流().reset()
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

/** 一轮真 run：模型只调一次 bash（`命令`），然后给一句收尾文本。返回（帧、tool/result 正文）。 */
function 起一轮(cwd: string, 命令: string): { 帧: 命令帧[]; 完成: Promise<string>; logFile: string } {
  const 帧: 命令帧[] = []
  const 退订 = 命令流().订阅((f) => 帧.push(f))
  let i = 0
  const responses: { content?: string; toolCalls?: LlmToolCall[] }[] = [
    { toolCalls: [call('b1', 'bash', { command: 命令 })] },
    { content: '好' },
  ]
  const fetchMock = (async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant', content: r.content ?? null,
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  const decision = new Context()
  const logFile = join(cwd, 's.jsonl')
  const 完成 = new AgentRunner().run({
    prompt: '跑一条命令', sessionId: 's1', logFile,
    llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
    decision, tools: [bashTool], env: { cwd }, requireGoalCompletion: false,
  }).then(async () => {
    退订()
    const log = await EventLog.restore(logFile)
    // 成功是字符串、失败是 `{error}`：统一 `JSON.stringify`（否则 `String({...})` 得到 `[object Object]`，
    // 判据就永远看不到那条错误正文了 —— 第一版就是这么红的）
    return [...log.snapshot()].filter((e) => e.type === 'tool/result').map((e) => JSON.stringify((e as { output?: unknown }).output ?? '')).join('\n')
  })
  return { 帧, 完成, logFile }
}

describe('命令流集（纯登记）', () => {
  it('★ 建条目 / 攒尾部（超限留最新）/ 止了就进「已结束」', () => {
    const 集 = 命令流()
    const 通道 = 建命令通道('t1', '/w/s-1.jsonl', 集)
    通道.帧({ kind: '命令起', command: 'echo hi' })
    expect(集.在跑().map((p) => [p.toolCallId, p.command, p.会话])).toEqual([['t1', 'echo hi', '/w/s-1.jsonl']])
    通道.帧({ kind: '命令输出', 流: 'stdout', 文本: 'x'.repeat(100) })
    通道.帧({ kind: '命令输出', 流: 'stderr', 文本: '警告\n' })
    const 项 = 集.在跑()[0]!
    expect(项.尾部).toContain('[stderr] 警告')
    expect(项.尾部.length).toBeGreaterThan(100)
    通道.帧({ kind: '命令止', 退出码: 0 })
    expect(集.在跑()).toEqual([])
    expect(集.停('t1'), '收过场的命令 ⇒ 已结束（不是「没有这条」）').toBe('已结束')
  })

  it('★ 尾部超上限留**最新**（页面关心的是「现在打到哪儿了」）', () => {
    const 集 = 命令流()
    const 通道 = 建命令通道('t2', '/w/s.jsonl', 集)
    通道.帧({ kind: '命令起', command: 'chatty' })
    通道.帧({ kind: '命令输出', 流: 'stdout', 文本: 'A'.repeat(命令尾部上限) })
    通道.帧({ kind: '命令输出', 流: 'stdout', 文本: '尾巴' })
    const 尾部 = 集.在跑()[0]!.尾部
    expect(尾部.endsWith('尾巴')).toBe(true)
    expect(尾部.length).toBeLessThanOrEqual(命令尾部上限)
  })

  it('★ 停不掉的四档各说各的：没有这条 / 已结束 / 跨会话挡掉 / 已停', () => {
    const 集 = 命令流()
    expect(集.停('没见过')).toBe('没有这条')
    let 收过 = 0
    const 通道 = 建命令通道('t3', '/w/s-1.jsonl', 集)
    通道.帧({ kind: '命令起', command: 'sleep 1' })
    通道.登记停(() => { 收过 += 1 })
    expect(集.停('t3', '/w/别的会话.jsonl'), '跨会话停不掉（同一进程里的另一个会话也不行）').toBe('没有这条')
    expect(收过).toBe(0)
    expect(集.停('t3')).toBe('已停')
    expect(收过, '收的是那一条（句柄只被调一次）').toBe(1)
    expect(集.停过('t3')).toBe(true)
  })
})

describe.skipIf(!有可用POSIX壳()) ('真 run 里的命令流（G2-44）', () => {
  it('★ 边跑边推：第一块输出**早于**收场帧几百毫秒到（不是退出时一次性灌）', async () => {
    const cwd = await tempDir()
    // 先打一行、停 0.8s、再打一行：只有真的「边跑边推」才会看到第一块**早到**
    const { 帧, 完成, logFile } = 起一轮(cwd, "printf '第一块\\n'; sleep 0.8; printf '第二块\\n'")
    const 结果 = await 完成
    expect(结果).toContain('第一块')
    expect(结果).toContain('第二块')
    const 起帧 = 帧.find((f) => f.kind === '命令起')
    expect(起帧, '有起帧').toBeDefined()
    expect(起帧!.toolCallId).toBe('b1')
    expect(起帧!.会话, '按**会话日志**分频道（与 /live、/events 同一个键）').toBe(logFile)
    const 输出 = 帧.filter((f) => f.kind === '命令输出')
    const 止帧 = 帧.find((f) => f.kind === '命令止')
    expect(输出.length, '至少两块输出（分块，不是一整坨）').toBeGreaterThanOrEqual(2)
    expect(止帧?.退出码).toBe(0)
    const 收场 = Date.parse(止帧!.at)
    expect(收场 - Date.parse(输出[0]!.at), '第一块在收场前 ≥300ms 就到了（真·流式）').toBeGreaterThanOrEqual(300)
    expect(命令流().在跑(), '跑完就不该再挂在在跑表里').toEqual([])
  }, 30_000)

  it('★ 单独停某一条：`停()` 真收掉那棵树，工具回头说「被单独叫停」而**不是**「超时」', async () => {
    const cwd = await tempDir()
    const 一轮 = 起一轮(cwd, 'sleep 30') // 真跑 30s：停不掉的话这条判据会等满超时
    const 线 = Date.now() + 15_000
    while (!一轮.帧.some((f) => f.kind === '命令起') && Date.now() < 线) await new Promise((r) => setTimeout(r, 20))
    expect(一轮.帧.some((f) => f.kind === '命令起'), '命令起来了（起帧 = spawn 之后）').toBe(true)
    const 停的时刻 = Date.now()
    expect(命令流().停('b1')).toBe('已停')
    const 结果 = await 一轮.完成
    expect(Date.now() - 停的时刻, '真被收掉了（没有等满 30s）').toBeLessThan(15_000)
    expect(结果, '工具如实说「被单独叫停」').toContain('被单独叫停')
    expect(结果, '**不许**再说成超时（那是另一件要改小任务的事）').not.toContain('killed (timeout)')
    expect(一轮.帧.find((f) => f.kind === '命令止')?.停止, '收场帧点名是谁停的').toBe('用户')
  }, 60_000)

  it('★ 没有通道（直调工具）⇒ 一切照旧：没有帧，命令照跑', async () => {
    const cwd = await tempDir()
    const 帧: 命令帧[] = []
    const 退订 = 命令流().订阅((f) => 帧.push(f))
    const 果 = await bashTool.run({ command: 'echo 直调', cwd })
    退订()
    expect(果.kind).toBe('success')
    expect(String((果 as { output?: unknown }).output)).toContain('直调')
    expect(帧, '没人给通道就不该冒出帧来').toEqual([])
  }, 30_000)
})
