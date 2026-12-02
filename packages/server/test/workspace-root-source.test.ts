import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoFetch, createDaluoServer } from '../src/server.ts'

/**
 * **工作根的来源必须可被看见**（2026-12-02 下游审查 issue #8，`postmortem/0017-repro-issue8-10-before.txt`）。
 *
 * 起点的取值链是三档（`spec/settings.md` 决策 3 修订）：`--cwd` > 设置里上次的项目（目录还在）> `process.cwd()`。
 * 这条链本身是对的（用户在界面里选了项目、重启还给他是惊喜不是惊吓）；缺的是**它落在哪一档没有任何输出**——
 * 容器里配置目录一旦持久化/共享，重启后整个会话目录跟着漂到上次那个工作区，而启动行一个字都不提
 * （下游探针实测：cwd 传的是 `/tmp/…/ws`，agent 实际跑在另一个项目里）。
 *
 * 本文件钉服务端那一半：句柄如实报「根是什么、从哪来」；CLI 把它打进启动行（`packages/cli/test/serve.test.ts`）。
 * 四种来源各一条，缺一不可——`switched` 与 `settings` 的区别正是「这次进程里换过」与「启动就继承」。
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

/** 临时 HOME（切换用例要它当可浏览域）；断言隔离真生效，与 `workspace-lifecycle.test.ts` 同一套手法。 */
async function tempHome(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'daluo-root-source-')))
  dirs.push(dir)
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  if ((await realpath(homedir()).catch(() => homedir())) !== dir) {
    throw new Error(`临时 HOME 未生效：homedir()=${homedir()}，期望 ${dir}`)
  }
  return dir
}

/** 用户级设置：记（或不记）上次的工作区。 */
async function settings(configHome: string, remembered: string | undefined): Promise<string> {
  await mkdir(configHome, { recursive: true })
  await writeFile(
    join(configHome, 'settings.json'),
    JSON.stringify({ values: remembered === undefined ? {} : { 'workspace.activeRoot': remembered } }),
  )
  return configHome
}

function mockLlm(): LlmClient {
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => new Response(
    JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )) as unknown as typeof fetch)
}

describe('工作根的来源（句柄 workspaceRoot / workspaceRootSource）', () => {
  it('★ 显式 cwd → \'cwd\'（设置里记着别的也不认：显式优先这一档不变）', async () => {
    const home = await tempHome()
    const 显式 = join(home, 'explicit')
    const 记着的 = join(home, 'remembered')
    await mkdir(显式, { recursive: true })
    await mkdir(记着的, { recursive: true })
    const handle = createDaluoFetch({ llm: mockLlm(), cwd: 显式, guardian: false, configHome: await settings(join(home, 'cfg'), 记着的) })
    try {
      expect(handle.workspaceRoot()).toBe(显式)
      expect(handle.workspaceRootSource()).toBe('cwd')
    } finally {
      await handle.close()
    }
  })

  it('★ 没给 cwd、设置里记着且目录还在 → \'settings\'（静默继承就是这一档，必须报得出来）', async () => {
    const home = await tempHome()
    const 记着的 = join(home, 'remembered')
    await mkdir(记着的, { recursive: true })
    const handle = createDaluoFetch({ llm: mockLlm(), guardian: false, configHome: await settings(join(home, 'cfg'), 记着的) })
    try {
      expect(handle.workspaceRoot()).toBe(记着的)
      expect(handle.workspaceRootSource()).toBe('settings')
    } finally {
      await handle.close()
    }
  })

  it('★ 设置里记的目录已不在 / 没记过 → \'process\'（根 = process.cwd()；existsSync 兜底这一档照旧）', async () => {
    const home = await tempHome()
    for (const 记的 of [join(home, 'gone'), undefined]) {
      const handle = createDaluoFetch({ llm: mockLlm(), guardian: false, configHome: await settings(join(home, 'cfg'), 记的) })
      try {
        expect(handle.workspaceRoot()).toBe(process.cwd())
        expect(handle.workspaceRootSource(), `记的=${String(记的)}`).toBe('process')
      } finally {
        await handle.close()
      }
    }
  })

  it('★ POST /workspace 切根后 → \'switched\'，workspaceRoot() 跟着变（与全部路由读的是同一个值）', async () => {
    const home = await tempHome()
    const 起点 = join(home, 'start')
    const 目标 = join(home, 'target')
    await mkdir(起点, { recursive: true })
    await mkdir(目标, { recursive: true })
    const server = createDaluoServer({ llm: mockLlm(), cwd: 起点, guardian: false, configHome: join(home, 'cfg') })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const headers = { authorization: `Bearer ${server.launchToken}`, 'content-type': 'application/json' }
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      expect(server.workspaceRootSource()).toBe('cwd')
      const 切 = await fetch(`${base}/workspace`, { method: 'POST', headers, body: JSON.stringify({ path: 目标 }) })
      expect(切.status, '切根成功（目标在 HOME 下 = 可浏览域）').toBe(200)
      expect(server.workspaceRoot()).toBe(目标)
      expect(server.workspaceRootSource(), '「这次进程里换过」要与「启动就继承」区分得开').toBe('switched')
      expect(((await (await fetch(`${base}/workspace`, { headers })).json()) as { root: string }).root, 'HTTP 面与句柄同一个值').toBe(目标)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})
