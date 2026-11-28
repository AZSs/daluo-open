import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'
import { ToolActivity, 运行阶段 } from '../src/tool-activity.ts'

/**
 * **每调用**的工具运行态（`D-29`，`U-33` P1-1 修正）：`GET /running` 必须交付
 * 「此刻在跑的 `toolCallId` 集合 + 该快照的日志 seq 水位」——页面据此**逐条**判「进行中 / 中断」。
 *
 * 判据是**真起 server + 真跑一轮工具**：脚本化 LLM 先要一条 `bash sleep 2`，在这条命令真的
 * 挂着的时候问 `/running` ⇒ 集合里必须有它的 id、水位 > 0；跑完后集合必须空（否则页面会把
 * 已经结束的调用一直画成进行中）。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }).catch(() => undefined)))
  dirs.length = 0
})

/** 脚本化 LLM：第一次要一条 bash 命令，第二次给收尾文本。 */
function 脚本llm(命令: string, 工具id: string): LlmClient {
  let i = 0
  const impl = (async () => {
    const 是工具 = i === 0
    i += 1
    const message = 是工具
      ? { role: 'assistant', content: null, tool_calls: [{ id: 工具id, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 命令 }) } }] }
      : { role: 'assistant', content: '好' }
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 是工具 ? 'tool_calls' : 'stop', message }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl)
}

interface Handle { base: string; cookie: string; close: () => Promise<void> }
async function start(命令: string, 工具id: string): Promise<Handle> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-toolact-'))
  dirs.push(dir)
  const server = createDaluoServer({ llm: 脚本llm(命令, 工具id), cwd: dir, configHome: join(dir, 'cfg'), guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

type 运行体 = { running: boolean; toolCallIds: string[]; seq?: number; phase?: 'model' | 'tools' | 'post' }
const 查 = async (h: Handle, file: string): Promise<运行体> => {
  const res = await fetch(`${h.base}/running?session=${encodeURIComponent(file)}`, { headers: { cookie: h.cookie } })
  expect(res.status).toBe(200)
  return (await res.json()) as 运行体
}

describe('[AC-64] /running 每调用在跑集合（真 server）', () => {
  it('★ 命令真的在跑 ⇒ 集合里有它的 toolCallId + 水位 > 0；跑完 ⇒ 集合空', async () => {
    const h = await start('sleep 2', 'call-sleep')
    try {
      const 建 = await fetch(`${h.base}/sessions`, { method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' }, body: '{}' })
      const { logFile } = (await 建.json()) as { logFile: string }
      const 跑着 = fetch(`${h.base}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '跑个命令', logFile }),
      }).catch(() => undefined)

      // 等工具真进到执行态（最多 ~6 秒：起 shell + 进表格）
      let 见到的: 运行体 | undefined
      for (let i = 0; i < 120; i += 1) {
        const now = await 查(h, logFile)
        if (now.running && now.toolCallIds.length > 0) { 见到的 = now; break }
        await new Promise((r) => setTimeout(r, 50))
      }
      expect(见到的, '命令挂着的时候 /running 必须答 running + 集合非空（页面靠它画「进行中」）').toBeDefined()
      expect(见到的!.toolCallIds, '★ 集合里是这一条调用（按 toolCallId，不是会话级布尔）').toEqual(['call-sleep'])
      expect(见到的!.seq, '★ 必须带日志水位：页面用它区分"快照之后才起的调用"与"旧轮悬挂调用"').toBeGreaterThan(0)
      expect(见到的!.phase, '★ 工具在跑时阶段应为 tools（[AC-74]）').toBe('tools')

      await 跑着
      const 收尾 = await 查(h, logFile)
      expect(收尾.running).toBe(false)
      expect(收尾.toolCallIds, '★ 跑完集合必须清空（否则页面一直转）').toEqual([])
      expect(收尾.phase, '★ 不在跑就不发阶段（页面不把旧值当现在）').toBeUndefined()
    } finally {
      await h.close()
    }
  }, 30_000)
})


/**
 * **[AC-74] 运行阶段**（`D-24` 第十五刀）：`post` 只由 runner 的 `onPhase` 打标，登记表随 run 清理。
 * 纯函数判据直接喂三份事实；不依赖真 run 的时序。
 */
describe('[AC-74] 运行阶段映射', () => {
  it('★ 不在跑不发阶段；有工具 → tools；否则 model；post 优先', () => {
    expect(运行阶段(false, 2, true)).toBeUndefined()
    expect(运行阶段(true, 2, false)).toBe('tools')
    expect(运行阶段(true, 0, false)).toBe('model')
    expect(运行阶段(true, 1, true), '★ post 优先于 tools（主循环已结束，残留集合不应翻回 tools）').toBe('post')
  })

  it('★ markPost / post / clear：阶段是进程内运行态，run 收尾即清', () => {
    const 表 = new ToolActivity()
    表.markPost('s-1.jsonl')
    expect(表.post('s-1.jsonl')).toBe(true)
    表.clear('s-1.jsonl')
    expect(表.post('s-1.jsonl')).toBe(false)
  })
})
