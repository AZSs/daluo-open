import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { AgentRunner } from '../../src/agent/runner.ts'
import { writeFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { assembleDecisionContext } from '../../src/plugin/assembly.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * **Guardian 的真闭环**（`TODO.md` 的 `G10-22`：关键域不能只有 mock 单测）。
 *
 * 此前 guardian 只有**单测**（`guardian.test.ts` 直接调 `createGuardianListener` 的 listener，喂 exec/next），
 * **没有任何判据证明它在真装配、真 dispatch、真工具上真的拦得住**：
 * 插件装配顺序（policy → guardian → after-edit-diag）、`tools/execute` 决策点的接线、
 * 「deny 之后工具**确实没执行**」这三件事都在真循环之外。
 *
 * 本片用**真 `assembleDecisionContext`（真插件装配）+ 真 `AgentRunner` + 真 `write_file` 工具**跑三段：
 * 审查 `approve` ⇒ 文件真的被写；`deny` ⇒ **一个字节都没写**且工具结果是 error；
 * 审查结论**形状不对**（模型答了但看不懂）⇒ `review` 也**不放行**（fail-closed 的红线）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-guardian-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

/**
 * 一个客户端演两个角色：**审查请求**（prompt 里带「你是安全审查器」）回 `verdict`；
 * **会话请求**先要一次工具调用、再收尾。
 */
function twoRoleLlm(verdict: string): { llm: LlmClient; 审查次数: () => number } {
  let 审查 = 0
  let 会话轮 = 0
  const fetchMock = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as { messages: { content?: unknown }[] }
    const 是审查 = JSON.stringify(body.messages).includes('你是安全审查器')
    let message: Record<string, unknown>
    if (是审查) {
      审查 += 1
      message = { role: 'assistant', content: verdict }
    } else {
      会话轮 += 1
      message = 会话轮 === 1
        ? {
            role: 'assistant', content: null, reasoning_content: '写吧',
            tool_calls: [call('w1', 'write_file', { path: TARGET, content: 'v2\n' })].map((tc) => ({
              id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments },
            })),
          }
        : { role: 'assistant', content: '写好了' }
    }
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 会话轮 === 1 && !是审查 ? 'tool_calls' : 'stop', message }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), 审查次数: () => 审查 }
}

let TARGET = ''

/** 真装配 + 真 runner 跑一轮，返回 `{内容, 日志}`。 */
async function 跑一轮(
  dir: string,
  verdict: string,
  /** `review` 的人工确认通道（刀58）：不给 = 老行为「review → error」。 */
  confirm?: (question: string) => Promise<boolean>,
  /** 本会话是否还在审查（刀62）：不给 = 一直审查。 */
  enabled?: () => boolean,
): Promise<{ 内容: string | undefined; log: EventLog; 审查次数: number; 被问: string[] }> {
  // 写一个**不存在**的新文件：若写已存在的文件，write_file 自己的 read-first 门会先拦下，
  // guardian 那条 `tools/execute` 钩子根本轮不到（这条 fixture 修正就是被第一版判据当场抓出来的）
  TARGET = join(dir, 'b.txt')
  const { llm, 审查次数 } = twoRoleLlm(verdict)
  const 被问: string[] = []
  const asm = await assembleDecisionContext({
    builtinTools: [writeFileTool],
    cwd: dir,
    env: {},
    home: dir,
    quiet: true,
    guardianLlm: llm,
    ...(confirm === undefined ? {} : {
      guardianConfirm: async (q: string) => { 被问.push(q); return confirm(q) },
    }),
    ...(enabled === undefined ? {} : { guardianEnabled: enabled }),
  })
  const logFile = join(dir, 's.jsonl')
  try {
    await new AgentRunner().run({
      prompt: '把 a.txt 写成 v2', sessionId: 's1', logFile, llm, decision: asm.ctx,
      tools: [...asm.tools], env: { cwd: dir },
    })
  } finally {
    await asm.dispose()
  }
  const log = await EventLog.restore(logFile)
  const 内容 = await readFile(TARGET, 'utf8').then((t) => t, () => undefined)
  return { 内容, log, 审查次数: 审查次数(), 被问 }
}

describe('Guardian 真闭环（G10-22：真装配 + 真 dispatch + 真工具）', () => {
  it('★ 审查 approve ⇒ 高风险工具真的执行（文件被写、日志有配对结果）', async () => {
    const dir = await tempDir()
    const r = await 跑一轮(dir, '{"outcome":"approve","reason":"看着安全"}')

    expect(r.审查次数, '高风险工具真的过了审查 LLM（不是没装 guardian）').toBe(1)
    expect(r.内容, '放行 ⇒ 工具真的执行了（新文件写出来了）').toBe('v2\n')
    const out = r.log.snapshot().find((e) => e.type === 'tool/result')
    expect(out?.type === 'tool/result' && out.output).toBeTruthy()
  })

  it('★ 审查 deny ⇒ **一个字节都没写**（工具没执行），且结果是 error', async () => {
    const dir = await tempDir()
    const r = await 跑一轮(dir, '{"outcome":"deny","reason":"这个路径不该被写"}')

    expect(r.内容, '拒绝 ⇒ 那个文件压根没被创建').toBeUndefined()
    const out = r.log.snapshot().find((e) => e.type === 'tool/result')
    const 载荷 = out?.type === 'tool/result' ? (out.output as { error?: string }) : {}
    expect(载荷.error, '拒绝理由要落到工具结果里（不是静默）').toContain('Guardian 拒绝')
  })

  it('★ 审查结论形状不对 ⇒ review 也**不放行**（fail-closed 的红线在真循环里成立）', async () => {
    const dir = await tempDir()
    const r = await 跑一轮(dir, '我看不出安全不安全')

    expect(r.内容, '看不懂 ≠ 放行').toBeUndefined()
    const out = r.log.snapshot().find((e) => e.type === 'tool/result')
    const 载荷 = out?.type === 'tool/result' ? (out.output as { error?: string }) : {}
    expect(载荷.error).toContain('人工 review')
  })
})

/**
 * `review` 转成**真正的人工确认**（`spec/permission-response.md` 演进的补口，刀58）。
 *
 * 此前 `review` 实现成「回一条 error 给模型」，而**没有人被问过**——真实现场里一条只读的
 * `echo`/`wc` 因为命令里带 `.env` 字样被判 review，模型被告知「需人工 review」却无人可问，
 * 只能自己绕路，会话卡在那里。这一组钉住「问到的确实是那个工具 + 那个理由」，以及两条出口。
 */
describe('Guardian review → 人工确认（刀58）', () => {
  it('★ 有人可问时**当场问人**：问题里写明工具名与审查理由；允许 ⇒ 工具真的执行', async () => {
    const dir = await tempDir()
    const r = await 跑一轮(dir, '{"outcome":"review","reason":"会读 .env 的元数据"}', async () => true)

    expect(r.被问, 'review 必须落到人身上（不是回一条 error 就完）').toHaveLength(1)
    // **问句的主体是对象，不是审查模型那句话**（刀61）：`要写文件：<那个路径>` 必须在第一行——
    // 改前这里断言的是工具名 `write_file`，可工具名对用户不是对象（他要批的是**这个文件**）。
    expect(r.被问[0]?.split('\n')[0], '第一行就得是要批的那个动作（写到哪个文件）').toBe(`要写文件：${TARGET}`)
    expect(r.被问[0], '审查模型那句疑虑排在后面（是补充，不是主体）').toContain('Guardian 的疑虑：会读 .env 的元数据')
    expect(r.内容, '用户允许 ⇒ 工具真的执行了').toBe('v2\n')
    const out = r.log.snapshot().find((e) => e.type === 'tool/result')
    const 载荷 = out?.type === 'tool/result' ? (out.output as { error?: string }) : {}
    expect(载荷.error, '放行时不该有 error').toBeUndefined()
  })

  it('★ 用户拒绝 ⇒ **一个字节都没写**，error 说清是「用户拒绝执行」（与「Guardian 拒绝」可区分）', async () => {
    const dir = await tempDir()
    const r = await 跑一轮(dir, '{"outcome":"review","reason":"拿不准"}', async () => false)

    expect(r.内容).toBeUndefined()
    const out = r.log.snapshot().find((e) => e.type === 'tool/result')
    const 载荷 = out?.type === 'tool/result' ? (out.output as { error?: string }) : {}
    expect(载荷.error).toContain('用户拒绝执行')
    expect(载荷.error).not.toContain('Guardian 拒绝：')
  })

  /**
   * **运行中的开关**（刀62，TUI 的 `/danger`）：装配层要把 `guardianEnabled` 一路透到 listener 上。
   * 这条用真装配 + 真 runner 钉住透传——单测只能证明 listener 认这个回调（`guardian.test.ts`），
   * 证明不了「壳拨了开关之后，真正跑起来那一轮就不再审查」。
   */
  it('★ guardianEnabled 返回 false ⇒ 真循环里**一次审查请求都没有**，工具照常执行', async () => {
    const dir = await tempDir()
    const r = await 跑一轮(dir, '{"outcome":"deny","reason":"本该拦下的"}', undefined, () => false)

    expect(r.审查次数, '开关关着 ⇒ 一个审查请求都不该发').toBe(0)
    expect(r.内容, '★ 没审查也照常执行（这就是「绕过」的语义，不是「拒绝」）').toBe('v2\n')
  })

  it('★ 没有确认通道时行为**逐字不变**（run/headless 那条路：review → error，不问人）', async () => {
    const dir = await tempDir()
    const r = await 跑一轮(dir, '{"outcome":"review","reason":"拿不准"}')

    expect(r.内容).toBeUndefined()
    expect(r.被问, '没有通道就没有「人」可问').toEqual([])
    const out = r.log.snapshot().find((e) => e.type === 'tool/result')
    const 载荷 = out?.type === 'tool/result' ? (out.output as { error?: string }) : {}
    expect(载荷.error).toContain('人工 review')
  })
})
