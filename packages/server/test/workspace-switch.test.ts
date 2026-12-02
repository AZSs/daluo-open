import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { globalWorkspaceRegistryFile } from '@daluo/core/internal'
import { createDaluoServer, resolvePublicTrust } from '../src/server.ts'
import { 切根许可 } from '../src/workspace-routes.ts'

/**
 * **对外模式的部署契约（二）**（`spec/web-transport-public-deploy.md`，2026-12-02，下游审查清单 #9）：
 * 对外模式下运行中禁止切根（`DALUO_SERVE_ALLOW_WORKSPACE_SWITCH=1` 显式开闸），本机形态照常。
 *
 * 隔离：HOME 指到临时目录（可浏览域缺省就是 HOME，切根目标必须落在它里面）。
 */

const TOKEN = 't'.repeat(40)
const dirs: string[] = []
const savedHome = process.env.HOME
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

async function tempHome(): Promise<string> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'daluo-ws-switch-')))
  dirs.push(dir)
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  return dir
}
function mkdtempSync(p: string): string {
  // mkdirSync 的幂等包装：mkdtemp 不存在时退化为「建一个唯一目录」——测试里只需一个不存在的路径
  const d = `${p}-${String(Math.random()).slice(2, 8)}`
  mkdirSync(d, { recursive: true })
  return d
}
function mockLlm(): LlmClient {
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => new Response(
    JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )) as unknown as typeof fetch)
}

interface Handle { base: string; cfg: string; home: string; close: () => Promise<void> }
async function start(cwd: string, extra: { trust?: boolean; env?: Record<string, string> }): Promise<Handle> {
  const home = await tempHome()
  const cfg = join(home, 'cfg')
  const server = createDaluoServer({
    llm: mockLlm(), cwd, guardian: false, configHome: cfg, launchToken: TOKEN,
    env: { ...(extra.env ?? {}) },
    ...(extra.trust ? { trust: resolvePublicTrust({ origin: 'https://qtp-sandbox-1.demo.corp' })! } : {}),
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  return {
    home, cfg, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) },
  }
}
const bearer = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }
async function post(h: Handle, path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}${path}`, { method: 'POST', headers: bearer, body: JSON.stringify(body) })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
async function get(h: Handle, path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}${path}`, { headers: bearer })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
/** 设置文件与工作区注册表的字节快照（「一个字节不动」的对照）。 */
function snapshot(h: Handle): Record<string, string | null> {
  const read = (f: string): string | null => (existsSync(f) ? readFileSync(f, 'utf8') : null)
  return { settings: read(join(h.cfg, 'settings.json')), registry: read(globalWorkspaceRegistryFile(h.cfg)) }
}

describe('对外模式的部署契约（二）：运行中禁止切根（spec/web-transport-public-deploy.md）', () => {
  it('[AC-7] ★ 对外模式默认：POST /workspace 与 /workspace/select ⇒ 403 forbidden，且设置文件与注册表一个字节不动', async () => {
    const 起 = join(await tempHome(), 'start')
    const 目标 = join(await tempHome(), 'target')
    mkdirSync(起, { recursive: true }); mkdirSync(目标, { recursive: true })
    const h = await start(起, { trust: true })
    try {
      const 前 = snapshot(h)
      const 切 = await post(h, '/workspace', { path: 目标 })
      expect(切.status).toBe(403)
      expect(切.body.code).toBe('forbidden')
      expect(String(切.body.error)).toContain('进程级')
      expect(String(切.body.error)).toContain('DALUO_SERVE_ALLOW_WORKSPACE_SWITCH=1')
      const 选 = await post(h, '/workspace/select', { workspaceId: 'ws-nope' })
      expect(选.status, '门在「id 存不存在」之前——拒绝时不泄漏任何状态').toBe(403)
      expect(snapshot(h), '拒绝不留半截状态（登记 / 写设置都在门之后）').toEqual(前)
      expect((await get(h, '/workspace')).body.root, '根没换').toBe(起)
    } finally {
      await h.close()
    }
  })

  it('[AC-8] ★ 显式开闸 DALUO_SERVE_ALLOW_WORKSPACE_SWITCH=1：POST /workspace ⇒ 200 且根切到新目录', async () => {
    const 起跑 = join(await tempHome(), 'start')
    mkdirSync(起跑, { recursive: true })
    const h = await start(起跑, { trust: true, env: { DALUO_SERVE_ALLOW_WORKSPACE_SWITCH: '1' } })
    try {
      const 新 = join(h.home, 'target') // 可浏览域缺省 = HOME（start 刚换成的临时目录）
      mkdirSync(新, { recursive: true })
      const 切 = await post(h, '/workspace', { path: 新 })
      expect(切.status, JSON.stringify(切.body)).toBe(200)
      expect((await get(h, '/workspace')).body.root).toBe(新)
    } finally {
      await h.close()
    }
  })

  it('[AC-9] ★ 本机模式（没声明公开源）：POST /workspace 照常切换（本机形态逐字不变）', async () => {
    const 起跑 = await tempHome()
    const 目标 = join(起跑, 'target')
    mkdirSync(目标, { recursive: true })
    const h = await start(起跑, {})
    try {
      // 目标必须在可浏览域里：HOME 此刻是 start() 新建的临时目录，把目标放进去
      const 新 = join(h.home, 'target'); mkdirSync(新, { recursive: true })
      expect((await post(h, '/workspace', { path: 新 })).status).toBe(200)
      expect((await get(h, '/workspace')).body.root).toBe(新)
    } finally {
      await h.close()
    }
  })

  it('[AC-10] ★ 只禁切、不禁看：对外模式下 GET /workspace 与 GET /workspaces 照常 200', async () => {
    const 起跑 = join(await tempHome(), 'start')
    mkdirSync(起跑, { recursive: true })
    const h = await start(起跑, { trust: true })
    try {
      expect((await get(h, '/workspace')).status).toBe(200)
      expect((await get(h, '/workspaces')).status).toBe(200)
    } finally {
      await h.close()
    }
  })

  it('[AC-11] ★ 非法值（yes）⇒ 装配即抛，点名旋钮与合法取值；本机模式读到非法值同样抛', () => {
    expect(() => 切根许可({ DALUO_SERVE_ALLOW_WORKSPACE_SWITCH: 'yes' }, resolvePublicTrust({ origin: 'https://x.example.com' })))
      .toThrow(/DALUO_SERVE_ALLOW_WORKSPACE_SWITCH/)
    expect(() => 切根许可({ DALUO_SERVE_ALLOW_WORKSPACE_SWITCH: 'yes' }, undefined)).toThrow(/1/)
    expect(() => 切根许可({ DALUO_SERVE_ALLOW_WORKSPACE_SWITCH: ' 1 ' }, undefined)).not.toThrow()
    expect(() => 切根许可({ DALUO_SERVE_ALLOW_WORKSPACE_SWITCH: '0' }, undefined)).not.toThrow()
    expect(切根许可({}, undefined)).toEqual({ ok: true })
    expect(切根许可({}, resolvePublicTrust({ origin: 'https://x.example.com' }))).toMatchObject({ ok: false })
    expect(切根许可({ DALUO_SERVE_ALLOW_WORKSPACE_SWITCH: '1' }, resolvePublicTrust({ origin: 'https://x.example.com' }))).toEqual({ ok: true })
    // `0` 明确关掉 = 与不写一样拒
    expect(切根许可({ DALUO_SERVE_ALLOW_WORKSPACE_SWITCH: '0' }, resolvePublicTrust({ origin: 'https://x.example.com' })).ok).toBe(false)
  })
})
