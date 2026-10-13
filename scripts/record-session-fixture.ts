/**
 * **录一份会话夹具**（`G3` 系列的「无 key 录制会话回放测试」，`TODO.md` 的 `G10-10`）。
 *
 * 判据要的是一份**冻结的、真跑出来的**会话日志（不是手写 JSON）：拿它当夹具，可以钉住
 * 「**今天这个版本仍读得懂并折得出**过去某一版写下的会话」——这是「只读向前兼容」那条承诺的
 * **真数据回归**（`spec/session-event.md` 的契约演进法则）。
 *
 * **为什么要单独一个录制脚本**：`AgentRunner` 的事件 `ts` 取自真实时钟（`new Date().toISOString()`），
 * 所以**重录会得到不同字节** —— 夹具因此是**一次真跑的冻结件**，不是可复算的产物。
 * 重录的正确姿势：跑本脚本 → 更新夹具 → **显式更新判据里的 sha 常量**（顺手改夹具会当场红）。
 *
 * 用法：`node scripts/record-session-fixture.ts --write`
 * （不带 `--write` 只打印「会写成什么样」的摘要，不落盘。）
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../packages/core/src/agent/runner.ts'
import { readFileTool, writeFileTool } from '../packages/core/src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../packages/core/src/llm/client.ts'
import { EventLog } from '../packages/core/src/session/event-log.ts'

const OUT = join(process.cwd(), 'packages', 'core', 'test', 'fixtures', 'session-recorded-v1.jsonl')

/** 脚本化 LLM（**离线**：不连网、不需要 key）——三轮：读文件 → 写文件 → 收尾。 */
function scriptedLlm(target: string): LlmClient {
  const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
    ({ id, type: 'function', name, arguments: JSON.stringify(args) })
  const responses = [
    { toolCalls: [call('r1', 'read_file', { path: target })] },
    { toolCalls: [call('w1', 'write_file', { path: target, content: 'v2\n' })] },
    { content: '改好了：a.txt 现在是 v2。' },
  ]
  let n = 0
  const fetchMock = (async () => {
    const r = responses[Math.min(n, responses.length - 1)]!
    n += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls ? { reasoning_content: '先看一眼再改' } : {}),
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://example.invalid/v1', apiKey: 'recorded', model: 'recorded-model' }, fetchMock)
}

async function main(): Promise<void> {
  // **固定的工作区路径**（不是 mkdtemp）：夹具里会记下 workspace 路径与工具结果里的文件名，
  // 用随机临时目录会让这份冻结件带上「谁在哪台机器上录的」这类噪音 —— 固定成一个中性的临时路径。
  const dir = '/tmp/daluo-recorded-fixture' // 显式稳定路径（不用 os.tmpdir()：它在 macOS 上是 /var/folders/<随机>）
  await mkdir(dir, { recursive: true })
  const target = join(dir, 'a.txt')
  await writeFile(target, 'v1\n', 'utf8')
  const logFile = join(await mkdir(join(dir, '.daluo', 'sessions'), { recursive: true }).then(() => join(dir, '.daluo', 'sessions')), 's-recorded.jsonl')

  await new AgentRunner().run({
    prompt: '把 a.txt 改成 v2', sessionId: 's-recorded', logFile,
    llm: scriptedLlm(target), decision: new Context(), tools: [readFileTool, writeFileTool],
    env: { cwd: dir },
  })

  const bytes = await readFile(logFile, 'utf8')
  if (process.argv.includes('--write')) {
    await mkdir(join(process.cwd(), 'packages', 'core', 'test', 'fixtures'), { recursive: true })
    await writeFile(OUT, bytes, 'utf8')
    console.log(`✓ 已录制夹具：packages/core/test/fixtures/session-recorded-v1.jsonl（${bytes.length} 字节）`)
    console.log('  记得把判据里的 sha256 常量一起更新（`core/test/session/recorded-replay.test.ts`）。')
  } else {
    console.log(`（未落盘）本次录到 ${bytes.split('\n').filter((l) => l.trim() !== '').length} 行 / ${bytes.length} 字节`)
  }
}

await main()
