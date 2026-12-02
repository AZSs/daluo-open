import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')

/**
 * `daluo web` 对外模式的**命令行行为**（真起进程；`spec/web-transport.md` §8）。
 *
 * 为什么单测不够（2026-12-02 下游审查，`postmortem/0017`）：`resolveServeToken` 的纯函数判据一直是绿的
 * ——它只防住了「过短」，没防住「压根没设」。真进程里声明了公开源、没给 token：容器正常启动、
 * `/health` 200、业务调用一律 401，可用凭据只存在于 stdout 一行（重启即换），启动行还自称
 * 「token 来自 DALUO_SERVE_TOKEN」。操作员看到的是**进程的行为**，不是函数的返回值，所以这一层要有判据。
 *
 * 现场隔离与 `exit-code-e2e.test.ts` 同一套：**env 是白名单**（不透传本进程的 DALUO_*），
 * HOME 指到临时目录（用户级配置 / 记住的工作区都不掺进来）；三键给假值只为跳过首次运行引导（本文件不打模型）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })))
  dirs.length = 0
})

async function scene(): Promise<{ home: string; cwd: string; env: Record<string, string> }> {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'daluo-serve-e2e-')))
  dirs.push(home)
  const cwd = join(home, 'ws')
  await mkdir(cwd, { recursive: true })
  return {
    home,
    cwd,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      DALUO_LLM_BASE_URL: 'http://127.0.0.1:9/v1',
      DALUO_LLM_API_KEY: 'sk-e2e-dummy',
      DALUO_LLM_MODEL: 'e2e-dummy',
    },
  }
}

const 对外 = { DALUO_SERVE_PUBLIC_ORIGIN: 'https://daluo.example.com', DALUO_SERVE_HOST: '127.0.0.1', DALUO_PORT: '0' } as const

describe('daluo web 对外模式（真进程）', () => {
  it(
    '★ 未设 DALUO_SERVE_TOKEN ⇒ 起不来：非零退出、stderr 点名 DALUO_SERVE_TOKEN 与 DALUO_SERVE_PUBLIC_ORIGIN、不打印「已启动」',
    async () => {
      const { cwd, env } = await scene()
      const r = spawnSync(process.execPath, [CLI, 'web', '--cwd', cwd], {
        cwd,
        env: { ...env, ...对外 },
        encoding: 'utf8',
        timeout: 20_000, // 修前它会一直活着（起得来、没人进得去）：到点被杀 ⇒ status=null ⇒ 下面几条当场红
      })
      expect(r.status, `stdout=${r.stdout}\nstderr=${r.stderr}`).not.toBe(0)
      expect(r.status).not.toBeNull()
      expect(r.stderr).toMatch(/DALUO_SERVE_TOKEN/)
      expect(r.stderr).toMatch(/DALUO_SERVE_PUBLIC_ORIGIN/)
      expect(r.stdout).not.toContain('已启动')
    },
    30_000,
  )

  /**
   * 跨源 API 面（`spec/web-transport-api-plane.md`）的启动校验：只声明受信源 = 半个对外模式，与「只声明后缀」同类。
   */
  it(
    '[AC-8] ★ 只声明 DALUO_SERVE_TRUSTED_ORIGINS、不声明公开源 ⇒ 起不来：非零退出、stderr 点名该旋钮与 DALUO_SERVE_PUBLIC_ORIGIN',
    async () => {
      const { cwd, env } = await scene()
      const r = spawnSync(process.execPath, [CLI, 'web', '--cwd', cwd], {
        cwd,
        env: { ...env, DALUO_SERVE_TRUSTED_ORIGINS: 'https://qtp.example.com', DALUO_SERVE_HOST: '127.0.0.1', DALUO_PORT: '0' },
        encoding: 'utf8',
        timeout: 20_000,
      })
      expect(r.status, `stdout=${r.stdout}\nstderr=${r.stderr}`).not.toBe(0)
      expect(r.stderr).toMatch(/DALUO_SERVE_TRUSTED_ORIGINS/)
      expect(r.stderr).toMatch(/DALUO_SERVE_PUBLIC_ORIGIN/)
      expect(r.stdout).not.toContain('已启动')
    },
    30_000,
  )

  /**
   * 工作根及其来源进启动行（issue #8 的真进程那一半）：句柄报得再准，启动行不打，容器 stdout 里还是没有。
   */
  it(
    '★ 对照：给了够长的 token ⇒ 起得来，启动行多一行「工作区根：…（--cwd 显式指定）」；SIGTERM 后干净退出',
    async () => {
      const { cwd, env } = await scene()
      const child = spawn(process.execPath, [CLI, 'web', '--cwd', cwd], {
        cwd,
        env: { ...env, ...对外, DALUO_SERVE_TOKEN: 'k'.repeat(40) },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const { out, err, code } = await 跑到启动行再停(child, /工作区根：/)
      expect(out, `stderr=${err}`).toContain(`工作区根：${cwd}（--cwd 显式指定）`)
      expect(out).toContain('token 来自 DALUO_SERVE_TOKEN')
      expect(code, 'SIGTERM 后干净退出').toBe(0)
    },
    30_000,
  )

  it(
    '★ 不传 --cwd 而设置里记着别的工作区 ⇒ 根落在记着的那个，启动行**说出来**（下游探针踩的就是这个：cwd 在 A、agent 跑在 B、零行日志）',
    async () => {
      const { home, cwd, env } = await scene()
      const 记着的 = join(home, 'remembered')
      await mkdir(记着的, { recursive: true })
      const cfg = join(home, '.config', 'daluo')
      await mkdir(cfg, { recursive: true })
      await writeFile(join(cfg, 'settings.json'), JSON.stringify({ values: { 'workspace.activeRoot': 记着的 } }))
      // 本机形态（不设 token / 公开源）——这条判据只关心根的来源，不掺围栏那一层
      const child = spawn(process.execPath, [CLI, 'web'], { cwd, env: { ...env, DALUO_PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] })
      const { out, err, code } = await 跑到启动行再停(child, /工作区根：/)
      expect(out, `stderr=${err}`).toContain(`工作区根：${记着的}（来自设置里上次打开的项目，不是进程 cwd——要钉死请传 --cwd）`)
      expect(out).not.toContain(`工作区根：${cwd}`)
      expect(code).toBe(0)
    },
    30_000,
  )
})

/** 起子进程，等到 stdout 出现目标行（或它自己退出 / 到点），再 SIGTERM 收掉；返回全程 stdout/stderr 与退出码。 */
async function 跑到启动行再停(child: ReturnType<typeof spawn>, 目标: RegExp): Promise<{ out: string; err: string; code: number | null }> {
  let out = ''
  let err = ''
  child.stdout!.on('data', (c: Buffer) => { out += c.toString('utf8') })
  child.stderr!.on('data', (c: Buffer) => { err += c.toString('utf8') })
  let exited: number | null | undefined
  child.once('exit', (code) => { exited = code })
  const deadline = Date.now() + 20_000
  while (exited === undefined && !目标.test(out) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50))
  }
  if (exited === undefined) child.kill('SIGTERM')
  while (exited === undefined) {
    await new Promise((r) => setTimeout(r, 50))
  }
  return { out, err, code: exited }
}
