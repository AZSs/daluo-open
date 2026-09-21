import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * **致命 LLM 错误的退出码，端到端**（spec/b1-cli.md §2）。
 *
 * 为什么要有这条（2026-09-21）：TODO 里挂了三天的一条——
 * 「**LLM 致命错误仍 exit 0**：`run` 因 `LlmTimeoutError` 中止，进程退出码却是 0——
 * 脚本/CI 层面把「失败」看成「成功」」（2026-09-14 `064afad` 记，口径「先记不改」）。
 *
 * 查它的时候发现：**分类器有单测，但没有任何判据真起子进程量过退出码**——
 * `errors.test.ts` 测的是 `classifyCliError(err)` 这个纯函数，而「`run` 这条路真的把错误抛到顶层、
 * `main().catch` 真的按分类退出」**一句都没被钉住**。所以那条观察既无法复现、也无法防回归：
 * 这正是它能一直挂着的空白。
 *
 * 这条判据把三档致命错误钉在**真进程**上（真 spawn + 真退出码 + 真 stderr 文案）。
 * 全程只碰本机回环，不连外网 ⇒ 确定性。三档覆盖 `spec/b1-cli.md` 表里的三条：
 * `network`(1) / `timeout`(1) / `config`(3)；**「非 0」是本条的主判据**。
 */

const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-exit-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 找一个**确定没人听**的端口（先占再放）——比硬编码端口稳（硬编码可能撞上本机在跑的东西）。 */
async function closedPort(): Promise<number> {
  const probe = createNetServer()
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
  const port = (probe.address() as { port: number }).port
  await new Promise<void>((r) => probe.close(() => r()))
  return port
}

/**
 * 起一个**接了连接但永不应答**的服务（确定性触发首字节超时）。
 * 用真 http server 而不是 mock fetch：这条要量的是**真进程**的行为。
 */
async function hangingServer(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    void req
    void res // 故意不响应：把「首字节」卡死
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  return { port, close: () => new Promise<void>((r) => server.close(() => r())) }
}

interface RunResult {
  status: number | null
  output: string
}

/**
 * 真起一次 `daluo run`。**env 是白名单**（不透传本进程的 DALUO_*）：判据要量与机器无关的事实，
 * 手上这台机器若有 DALUO_LLM_*（.env / 已导出）会把它变成「另一台机器上就红」的判据。
 * HOME 也指到临时目录：用户级配置（`~/.config/daluo/config.json`）同样不该掺进来。
 */
function runCli(cwd: string, home: string, extraEnv: Record<string, string>): RunResult {
  const r = spawnSync(process.execPath, [CLI, 'run', '写一句话', '--trust'], {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      ...extraEnv,
    },
    timeout: 60_000,
  })
  return { status: r.status, output: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

describe('致命 LLM 错误 ⇒ 非 0 退出（真子进程，spec/b1-cli.md §2）', () => {
  it('★ network：base URL 指向没人听的端口 ⇒ exit 1（不许被当成成功）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const port = await closedPort()
    const r = runCli(cwd, home, {
      DALUO_LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_MODEL: 'm',
    })
    expect(r.status, `连不上必须非 0（实际 ${r.status}）；输出：${r.output.slice(-400)}`).toBe(1)
    expect(r.output, '要说人话（不是静默退出）').toContain('daluo: ')
  }, 90_000)

  it('★ timeout：provider 卡住首字节 ⇒ exit 1（且提示可重试）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const hang = await hangingServer()
    try {
      const r = runCli(cwd, home, {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${hang.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
        DALUO_LLM_TIMEOUT_MS: '1000',
      })
      expect(r.status, `超时必须非 0（实际 ${r.status}）；输出：${r.output.slice(-400)}`).toBe(1)
      expect(r.output, '超时类的 hint 要指向重试').toContain('重试')
      // 阳性对照：这条断言不是「输出里随便有俩字」——它认的是超时那句人话
      expect(r.output).toContain('LLM request timeout')
    } finally {
      await hang.close()
    }
  }, 90_000)

  it('★ config：三项凭证一个都没有 ⇒ exit 3（与网络类区分：配置要单独可判）', async () => {
    const cwd = await tempDir()
    const home = await tempDir() // 隔离 HOME ⇒ 读不到用户级配置，才是真「没配」
    const r = runCli(cwd, home, {})
    expect(r.status, `缺配置必须 exit 3（实际 ${r.status}）；输出：${r.output.slice(-400)}`).toBe(3)
    expect(r.output, '要指出配哪三项（可操作）').toContain('DALUO_LLM_')
  }, 90_000)
})
