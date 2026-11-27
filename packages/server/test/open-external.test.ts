import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'
import { applicationRoots, launchDetached, launchSpecFor, listApplications, scrubbedEnv } from '../src/open-external.ts'

/**
 * 宿主动作「打开工作区 / 用别的应用打开」（spec/web-ui.md 决策 50）。
 * 判据重点都在**边界**上：argv 不过 shell、应用名只认清单、平台做不到就如实 501、
 * 启动器早期失败要把原话带回来；以及**判据自己不许真的弹应用**（执行口注入）。
 */
const dirs: string[] = []
const savedHome = process.env.HOME
/** Windows 上 `os.homedir()` 读 **USERPROFILE**（不读 HOME）——只设 HOME 的隔离在本机等于没做（2026-09-19 实测：/tmp 全落空）。 */
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

async function tempDir(prefix = 'daluo-open-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

describe('open-external 纯函数（借 dsh 的三条纪律）', () => {
  it('★ 环境擦洗：/KEY|PASSWORD|SECRET|TOKEN/i 与 DALUO_* 一律不传（PATH 照常留）', () => {
    const env = scrubbedEnv({
      PATH: '/usr/bin', HOME: '/Users/x',
      OPENAI_API_KEY: 'sk-x', MY_secret: 'y', GITHUB_TOKEN: 'z', DB_PASSWORD: 'p',
      DALUO_PROFILE: 'read-only', DALUO_LLM_BASE_URL: 'https://x',
    })
    expect(env.PATH).toBe('/usr/bin')
    expect(env.HOME).toBe('/Users/x')
    for (const k of ['OPENAI_API_KEY', 'MY_secret', 'GITHUB_TOKEN', 'DB_PASSWORD', 'DALUO_PROFILE', 'DALUO_LLM_BASE_URL']) {
      expect(Object.keys(env), `${k} 不该传给子进程`).not.toContain(k)
    }
  })

  it('★ argv 是数组、永不过 shell；名称里的元字符原样成一个 argv（没有注入面）', () => {
    const evil = 'X; rm -rf / #'
    const spec = launchSpecFor('darwin', { kind: 'app', app: evil }, '/tmp/ws')
    expect(spec).toEqual({ command: 'open', args: ['-a', evil, '/tmp/ws'] }) // 一个元素，不是一串命令
    expect(launchSpecFor('darwin', { kind: 'finder' }, '/tmp/ws')).toEqual({ command: 'open', args: ['/tmp/ws'] })
    expect(launchSpecFor('linux', { kind: 'finder' }, '/tmp/ws')?.command).toBe('xdg-open')
    expect(launchSpecFor('win32', { kind: 'finder' }, 'C:\\ws')?.command).toBe('explorer')
    // 做不到的平台**如实 null**（端点据此回 501，不假装）
    expect(launchSpecFor('aix' as NodeJS.Platform, { kind: 'finder' }, '/tmp/ws')).toBe(null)
    expect(launchSpecFor('darwin', { kind: 'app', app: '   ' }, '/tmp/ws')).toBe(null)
  })

  it('★ reveal（在文件管理器里**选中**）：macOS `open -R`、Windows `explorer /select,`、Linux 如实 null', () => {
    // macOS：选中的唯一可移植 argv 就是 `open -R`（finder 的 reveal）
    expect(launchSpecFor('darwin', { kind: 'finder' }, '/tmp/ws/a.txt', { reveal: true })).toEqual({
      command: 'open', args: ['-R', '/tmp/ws/a.txt'],
    })
    expect(launchSpecFor('darwin', { kind: 'finder' }, '/tmp/ws/a.txt', { reveal: false })).toEqual({
      command: 'open', args: ['/tmp/ws/a.txt'],
    })
    // Windows：explorer 的 /select,<abs>（一个 argv，逗号后跟路径）
    expect(launchSpecFor('win32', { kind: 'finder' }, 'C:\\ws\\a.txt', { reveal: true })).toEqual({
      command: 'explorer', args: ['/select,C:\\ws\\a.txt'],
    })
    // Linux：没有可移植的「选中」语义 ⇒ **如实 null**（端点回 501，不假装选中）
    expect(launchSpecFor('linux', { kind: 'finder' }, '/tmp/ws/a.txt', { reveal: true })).toBe(null)
    expect(launchSpecFor('linux', { kind: 'finder' }, '/tmp/ws/a.txt', { reveal: false })?.command).toBe('xdg-open')
    // reveal 只对 finder 有意义：target=app 仍是「用应用打开这个路径」（不擅自改成选中）
    expect(launchSpecFor('darwin', { kind: 'app', app: 'Safari' }, '/tmp/ws/a.txt', { reveal: true })).toEqual({
      command: 'open', args: ['-a', 'Safari', '/tmp/ws/a.txt'],
    })
  })

  it('★ 应用清单：只看一层子目录、去重排序、目录不存在不算错', async () => {
    const root = await tempDir()
    await mkdir(join(root, 'Utilities'), { recursive: true })
    await mkdir(join(root, 'Safari.app'), { recursive: true })
    await mkdir(join(root, 'Utilities', 'Terminal.app'), { recursive: true })
    await mkdir(join(root, 'Utilities', 'Terminal.app', 'Contents'), { recursive: true })
    await writeFile(join(root, 'readme.txt'), 'x')
    const apps = await listApplications([root, join(root, 'nope')])
    expect(apps).toEqual(['Safari', 'Terminal']) // 去重、排序；不往 .app 里钻；坏根跳过
    expect(applicationRoots('linux')).toEqual([]) // 非 macOS 不假装有清单
  })

  it('★ 启动成功与进程退出**解耦**：窗口内还活着 = 成功（unref 不杀）；早期非 0 退出/ENOENT = 失败带原话', async () => {
    const makeChild = (): EventEmitter & { unref: () => void } => {
      const child = new EventEmitter() as EventEmitter & { unref: () => void }
      child.unref = vi.fn()
      return child
    }
    // ① 一直活着（kitty/JetBrains 那种占前台到窗口关掉）⇒ 窗口到点判成功，且**没被杀**
    const alive = makeChild()
    const spawned: { command: string; args: unknown; options: Record<string, unknown> }[] = []
    const spawnImpl = ((command: string, args: unknown, options: Record<string, unknown>) => {
      spawned.push({ command, args, options })
      return alive
    }) as unknown as typeof import('node:child_process').spawn
    await expect(launchDetached({ command: 'open', args: ['-a', 'X', '/ws'] }, { watchMs: 20, spawnImpl })).resolves.toBeUndefined()
    expect(alive.unref).toHaveBeenCalled()
    expect(spawned[0]!.options.detached).toBe(true)
    expect(spawned[0]!.options.stdio).toBe('ignore')
    expect(Object.keys(spawned[0]!.options.env as Record<string, string>)).not.toContain('DALUO_PROFILE')
    // ② 窗口内非 0 退出 ⇒ 失败，**原话带回来**（code + signal）
    const dying = makeChild()
    const p = launchDetached({ command: 'open', args: [] }, { watchMs: 50, spawnImpl: ((() => dying) as unknown as typeof import('node:child_process').spawn) })
    dying.emit('exit', 3, null)
    await expect(p).rejects.toThrow(/code 3/)
    // ③ spawn 失败（ENOENT）⇒ 同样上抛
    const broken = makeChild()
    const p2 = launchDetached({ command: 'nope', args: [] }, { watchMs: 50, spawnImpl: ((() => broken) as unknown as typeof import('node:child_process').spawn) })
    broken.emit('error', new Error('spawn nope ENOENT'))
    await expect(p2).rejects.toThrow(/ENOENT/)
  })
})

describe('open-external 端点（执行口注入：判据不许真的弹应用）', () => {
  async function startServer(cwd: string, apps: { roots: string[]; calls: { command: string; args: string[] }[] }, platform?: NodeJS.Platform): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
      new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '好' } }] }), { status: 200 })) as unknown as typeof fetch)
    const server = createDaluoServer({
      llm, cwd, guardian: false, appRoots: apps.roots,
      ...(platform !== undefined ? { platform } : {}),
      openExternal: async (spec) => { apps.calls.push(spec) },
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const auth = await fetch(`${base}/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }) })
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
  }

  it('★ /apps 只枚举；/open-external 只对**活动根**动作、应用名只认清单、坏输入各自拒', async () => {
    const root = await tempDir()
    await mkdir(join(root, 'Safari.app'), { recursive: true })
    const apps = { roots: [root], calls: [] as { command: string; args: string[] }[] }
    const cwd = await tempDir('daluo-openws-')
    const h = await startServer(cwd, apps)
    const post = async (body: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
      const res = await fetch(`${h.base}/open-external`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body) })
      return { status: res.status, body: (await res.json()) as Record<string, unknown> }
    }
    try {
      const list = await (await fetch(`${h.base}/apps`, { headers: { cookie: h.cookie } })).json() as { supported: boolean; apps: string[] }
      expect(list.supported).toBe(true)
      expect(list.apps).toEqual(['Safari'])
      // finder：对**活动工作区根**动作（路径不来自请求体）
      const f = await post({ target: 'finder' })
      if (process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux') {
        expect(f.status).toBe(200)
        expect(apps.calls.at(-1)!.args.at(-1)).toBe(cwd) // 就是活动根，不是请求里给的什么
      }
      // app：清单里的名字 ⇒ 放行；不在清单 ⇒ 400（**这是安全边界**）
      expect((await post({ target: 'app', app: 'Safari' })).status).toBe(200)
      expect((await post({ target: 'app', app: 'Evil; rm -rf /' })).status).toBe(400)
      expect((await post({ target: 'app' })).status).toBe(400)
      expect((await post({ target: 'nope' })).status).toBe(400)
      expect(apps.calls.length, '被拒的请求**不该**碰到执行口').toBe(1 + 1)
    } finally {
      await h.close()
    }
  })

  it('★ path 来自请求体但**只能在工作区内**：绝对/越界 400（不碰执行口）；相对 path 解析成绝对路径再开', async () => {
    const root = await tempDir()
    await mkdir(join(root, 'Safari.app'), { recursive: true })
    const apps = { roots: [root], calls: [] as { command: string; args: string[] }[] }
    const cwd = await tempDir('daluo-openws-')
    await mkdir(join(cwd, 'sub'), { recursive: true })
    await writeFile(join(cwd, 'sub', 'a.txt'), 'x\n')
    const h = await startServer(cwd, apps, 'darwin')
    const post = async (body: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
      const res = await fetch(`${h.base}/open-external`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body),
      })
      return { status: res.status, body: (await res.json()) as Record<string, unknown> }
    }
    try {
      // 越界不认：绝对路径与 .. 都拒，且**根本不该碰到执行口**
      expect((await post({ target: 'finder', path: '/etc' })).status, '绝对路径 400').toBe(400)
      expect((await post({ target: 'finder', path: '../outside' })).status, '.. 越界 400').toBe(400)
      expect(apps.calls, '被拒的 path 不该启动任何东西').toHaveLength(0)
      // 工作区内的相对 path：真的开它（解析成绝对路径）
      expect((await post({ target: 'finder', path: 'sub/a.txt' })).status).toBe(200)
      expect(apps.calls.at(-1)).toEqual({ command: 'open', args: [join(cwd, 'sub', 'a.txt')] })
      expect(apps.calls.at(-1)!.args.at(-1)).not.toBe(cwd) // 不是回落成根
    } finally {
      await h.close()
    }
  })

  it('★ finder 的 path/reveal 组合：reveal 在 macOS 用 `open -R`（选中文件）；缺省 path = 根', async () => {
    const root = await tempDir()
    await mkdir(join(root, 'Safari.app'), { recursive: true })
    const apps = { roots: [root], calls: [] as { command: string; args: string[] }[] }
    const cwd = await tempDir('daluo-openws-')
    await mkdir(join(cwd, 'sub'), { recursive: true })
    await writeFile(join(cwd, 'sub', 'a.txt'), 'x\n')
    const h = await startServer(cwd, apps, 'darwin')
    const post = async (body: unknown): Promise<number> => {
      const res = await fetch(`${h.base}/open-external`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body),
      })
      return res.status
    }
    try {
      // reveal=false（缺省）⇒ 打开文件本身
      expect(await post({ target: 'finder', path: 'sub/a.txt' })).toBe(200)
      expect(apps.calls.at(-1)).toEqual({ command: 'open', args: [join(cwd, 'sub', 'a.txt')] })
      // reveal=true ⇒ 在 Finder 里**选中**它
      expect(await post({ target: 'finder', path: 'sub/a.txt', reveal: true })).toBe(200)
      expect(apps.calls.at(-1)).toEqual({ command: 'open', args: ['-R', join(cwd, 'sub', 'a.txt')] })
      // 缺省 path = 工作区根；根也能被选中
      expect(await post({ target: 'finder', reveal: true })).toBe(200)
      expect(apps.calls.at(-1)).toEqual({ command: 'open', args: ['-R', cwd] })
      // 坏输入各自 400（类型与越界分开报）
      expect(await post({ target: 'finder', path: 42 })).toBe(400)
      expect(await post({ target: 'finder', reveal: 'yes' })).toBe(400)
      expect(await post({ target: 'finder', path: 'sub/../..' })).toBe(400)
      expect(apps.calls).toHaveLength(3)
    } finally {
      await h.close()
    }
  })

  it('★ reveal 的平台语义：Linux 无「选中」⇒ 501 如实说（不假装成功）；Windows 用 explorer /select,', async () => {
    const root = await tempDir()
    await mkdir(join(root, 'Safari.app'), { recursive: true })
    const cwd = await tempDir('daluo-openws-')
    await writeFile(join(cwd, 'a.txt'), 'x\n')
    const 打 = async (platform: NodeJS.Platform, body: unknown): Promise<{ status: number; body: Record<string, unknown>; calls: { command: string; args: string[] }[] }> => {
      const apps = { roots: [root], calls: [] as { command: string; args: string[] }[] }
      const h = await startServer(cwd, apps, platform)
      try {
        const res = await fetch(`${h.base}/open-external`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body),
        })
        return { status: res.status, body: (await res.json()) as Record<string, unknown>, calls: apps.calls }
      } finally {
        await h.close()
      }
    }
    // Linux：reveal 做不到 ⇒ 501；同一条端点 reveal=false 仍然正常打开
    const linuxReveal = await 打('linux', { target: 'finder', path: 'a.txt', reveal: true })
    expect(linuxReveal.status, '做不到就 501（不是 200 也不是静默）').toBe(501)
    expect(String(linuxReveal.body.code)).toBe('unsupported')
    expect(linuxReveal.calls, '做不到 ⇒ 不碰执行口').toHaveLength(0)
    expect((await 打('linux', { target: 'finder', path: 'a.txt' })).status).toBe(200)
    // Windows：/select,<abs> 一个 argv
    const winReveal = await 打('win32', { target: 'finder', path: 'a.txt', reveal: true })
    expect(winReveal.status).toBe(200)
    expect(winReveal.calls.at(-1)).toEqual({ command: 'explorer', args: [`/select,${join(cwd, 'a.txt')}`] })
  })

  it('★ target=app 的 path 同样解析（缺省仍是根）：`open -a <app> <abs>`', async () => {
    const root = await tempDir()
    await mkdir(join(root, 'Safari.app'), { recursive: true })
    const apps = { roots: [root], calls: [] as { command: string; args: string[] }[] }
    const cwd = await tempDir('daluo-openws-')
    await mkdir(join(cwd, 'sub'), { recursive: true })
    await writeFile(join(cwd, 'sub', 'a.txt'), 'x\n')
    const h = await startServer(cwd, apps, 'darwin')
    const post = async (body: unknown): Promise<number> => {
      const res = await fetch(`${h.base}/open-external`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body),
      })
      return res.status
    }
    try {
      expect(await post({ target: 'app', app: 'Safari', path: 'sub/a.txt' })).toBe(200)
      expect(apps.calls.at(-1)).toEqual({ command: 'open', args: ['-a', 'Safari', join(cwd, 'sub', 'a.txt')] })
      expect(await post({ target: 'app', app: 'Safari' })).toBe(200)
      expect(apps.calls.at(-1)).toEqual({ command: 'open', args: ['-a', 'Safari', cwd] })
    } finally {
      await h.close()
    }
  })

  it('★ 平台分支：linux 走 xdg-open；不支持的平台 **501 如实说**（不假装成功）', async () => {
    const root = await tempDir()
    await mkdir(join(root, 'Safari.app'), { recursive: true })
    const cwd = await tempDir('daluo-openws-')
    const 打 = async (platform: NodeJS.Platform): Promise<{ status: number; body: Record<string, unknown>; calls: { command: string; args: string[] }[] }> => {
      const apps = { roots: [root], calls: [] as { command: string; args: string[] }[] }
      const h = await startServer(cwd, apps, platform)
      try {
        const res = await fetch(`${h.base}/open-external`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify({ target: 'finder' }) })
        return { status: res.status, body: (await res.json()) as Record<string, unknown>, calls: apps.calls }
      } finally {
        await h.close()
      }
    }
    const linux = await 打('linux')
    expect(linux.status).toBe(200)
    expect(linux.calls.at(-1)!.command).toBe('xdg-open')
    const aix = await 打('aix' as NodeJS.Platform)
    expect(aix.status, '做不到就 501（不是 200 也不是静默）').toBe(501)
    expect(String(aix.body.error)).toContain('aix')
    expect(aix.calls, '做不到 ⇒ 根本不碰执行口').toHaveLength(0)
  })

  it('★ 启动器早期失败 ⇒ 500 + **它的原话**（吞掉就只剩"点了没反应"）', async () => {
    const root = await tempDir()
    await mkdir(join(root, 'Safari.app'), { recursive: true })
    const cwd = await tempDir('daluo-openws-')
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch)
    const server = createDaluoServer({ llm, cwd, guardian: false, appRoots: [root], openExternal: async () => { throw new Error('launcher exited with code 3, signal null') } })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const auth = await fetch(`${base}/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }) })
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    try {
      const res = await fetch(`${base}/open-external`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ target: 'finder' }) })
      expect(res.status).toBe(500)
      expect(String(((await res.json()) as { error: string }).error)).toContain('code 3')
    } finally {
      server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r()))
    }
  })
})
