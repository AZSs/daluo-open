import { mkdtemp, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { projectMemoryFile } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 记忆面总闸 `DALUO_MEMORY`（`spec/a4-memory.md` 演进「env 门」）。
 *
 * 要钉的是**它比 `DALUO_AUTO_RECALL` 多关掉了什么**：召回旋钮只管「挂上了注不注」，而
 * `memory` 还在 ⇒ ①仍会建项目/全局两份 memory 日志、②仍挂 `remember`/`recall`/`forget`
 * 三个工具（每个都带 schema，每轮都进 prompt）、③模型仍能主动 `recall` 去查一个产品从不消费的库。
 *
 * 判据按这个区别分三档：总闸关 ⇒ 三件事一起消失；召回旋钮关 ⇒ 只有注入消失、工具还在；
 * 坏值 ⇒ **装配期就抛**（写成 `abc` 却当开，等于产品以为自己关掉了、实际每轮还在付 schema 钱）。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Handle {
  readonly base: string
  readonly cookie: string
  readonly dir: string
  /** 每次 LLM 请求里 `tools` 的名字（按调用顺序）。 */
  readonly 工具面: string[][]
  readonly close: () => Promise<void>
}

async function 起服务(env: Record<string, string>, opts: { 让模型写记忆?: boolean } = {}): Promise<Handle> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-memory-knob-'))
  dirs.push(dir)
  // 全局记忆落在 `~/.config/daluo/memory.jsonl`：不隔离就会读写真实 HOME（判据变成「看机器状态」）
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  const 工具面: string[][] = []
  let n = 0
  const fetchImpl = (async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { tools?: { function?: { name?: string } }[]; messages?: { role?: string }[] }
    工具面.push((body.tools ?? []).map((t) => t.function?.name ?? ''))
    // 第一轮让模型动手写记忆（只有工具真挂着才调得动），之后收尾
    const 要写 = opts.让模型写记忆 === true && n === 0
    n += 1
    const message = 要写
      ? {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'c1',
          type: 'function',
          function: { name: 'remember', arguments: JSON.stringify({ key: 'k1', content: '记忆正文' }) },
        }],
      }
      : { role: 'assistant', content: '好' }
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 要写 ? 'tool_calls' : 'stop', message }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://gw.test/v1', apiKey: 'sk-host', model: 'm' }, fetchImpl)
  const server = createDaluoServer({ llm, cwd: dir, configHome: join(dir, 'cfg'), guardian: false, env })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base,
    cookie,
    dir,
    工具面,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}

async function chat(h: Handle): Promise<void> {
  const res = await fetch(`${h.base}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: h.cookie },
    body: JSON.stringify({ prompt: '只回一个字：好' }),
  })
  expect(res.status, await res.clone().text()).toBeLessThan(300)
  await res.text()
}

const 记忆工具 = ['remember', 'recall', 'forget']
const 有 = (h: Handle): string[] => (h.工具面[0] ?? []).filter((n) => 记忆工具.includes(n))

describe('DALUO_MEMORY（记忆面总闸）', () => {
  it('★ 关掉 ⇒ 三个 memory 工具**都不在**工具面里，模型想写记忆也写不进去（日志文件没被建出来）', async () => {
    const h = await 起服务({ DALUO_MEMORY: '0' }, { 让模型写记忆: true })
    try {
      await chat(h)
      expect(有(h), '总闸关了就不该挂记忆工具').toEqual([])
      await expect(stat(projectMemoryFile(h.dir)), '也不该建库（连第一次写入都到不了）').rejects.toThrow()
    } finally {
      await h.close()
    }
  })

  it('阴性：不设 ⇒ 三个工具都在，模型写记忆**真落盘**（这是上一条的分辨力来源）', async () => {
    const h = await 起服务({}, { 让模型写记忆: true })
    try {
      await chat(h)
      expect(有(h).sort()).toEqual([...记忆工具].sort())
      await expect(stat(projectMemoryFile(h.dir)), '缺省会建库').resolves.toBeTruthy()
    } finally {
      await h.close()
    }
  })

  it('★ 只关召回旋钮 ⇒ **工具还在**、库也还在（两层各管一摊，`DALUO_AUTO_RECALL` 不是总闸）', async () => {
    const h = await 起服务({ DALUO_AUTO_RECALL: '0' }, { 让模型写记忆: true })
    try {
      await chat(h)
      expect(有(h).sort(), '召回旋钮只关注入，不关工具').toEqual([...记忆工具].sort())
      await expect(stat(projectMemoryFile(h.dir))).resolves.toBeTruthy()
    } finally {
      await h.close()
    }
  })

  it('坏值 ⇒ **装配期就抛**（不是静默当开），错误里带旋钮名', async () => {
    await expect(起服务({ DALUO_MEMORY: 'abc' })).rejects.toThrow(/DALUO_MEMORY/)
  })
})
