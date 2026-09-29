import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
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
 *
 * **踩过的坑（写给下一个改这个文件的人）**：mock LLM **必须跑在独立进程**（`fixtures/mock-llm.mjs`）。
 * 第一版把 mock 起在判据自己的进程里，然后用 `spawnSync` 跑 CLI —— 而 **`spawnSync` 会阻塞父进程的
 * 事件循环**，于是 mock 永远应答不了：子进程卡在等首字节（默认 120s），量到的是**自己的死锁**，
 * 表现为 `status: null`（被 spawnSync 的 timeout 杀掉）、而 mock 侧「收到 0 个请求」。
 * 「挂了但一个请求都没到」这个组合就是那种死锁的指纹——独立进程版一跑就过。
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
 * 起 mock LLM——**独立进程**（`fixtures/mock-llm.mjs`）：`spawnSync` 会阻塞本进程事件循环，
 * mock 若在本进程里就永远应答不了（详见文件头那段坑）。就绪由它 stdout 那行确定，不用 sleep 猜。
 */
async function startMockLlm(mode: 'text' | 'tool' | 'hang'): Promise<{ port: number; close: () => Promise<void> }> {
  const script = resolve(import.meta.dirname, 'fixtures', 'mock-llm.mjs')
  const child: ChildProcess = spawn(process.execPath, [script, mode], { stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolvePort, rejectPort) => {
    let buf = ''
    const timer = setTimeout(() => rejectPort(new Error(`mock-llm(${mode}) 没在 10s 内就绪：${buf}`)), 10_000)
    child.stdout!.on('data', (c: Buffer) => {
      buf += c.toString()
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(buf)
      if (m) {
        clearTimeout(timer)
        resolvePort(Number(m[1]))
      }
    })
    child.on('exit', (code) => rejectPort(new Error(`mock-llm(${mode}) 提前退出：code=${code}`)))
  })
  return { port, close: () => new Promise<void>((r) => { child.once('exit', () => r()); child.kill() }) }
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

/**
 * 真起一次 `daluo <args…>`（参数任意）——量**用法错**那类退出码用。
 * 挑 `--trust` 跳信任门与**凭证引导之前**就分派出去的子命令 ⇒ 不碰网络、不碰用户配置 ⇒ 确定性。
 */
function runCliArgs(cwd: string, home: string, args: string[]): RunResult {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
    timeout: 30_000,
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
    const hang = await startMockLlm('hang')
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

/**
 * **收尾退出码**：run 收了尾但「没干完」也要非 0（对齐 claudecode headless 的终态口径）。
 *
 * 上游取源（逐行读过，不是凭记忆）：`src/cli/print.ts:965` 按 `result.is_error` 定 0/1，
 * 而 `error_max_turns`（`src/QueryEngine.ts:853`）与 `error_max_budget_usd` 都是 `is_error: true`。
 * ⇒ 「预算/轮次耗尽」在上游**是非 0**。daluo 此前只打 reply 就返回 ⇒ 这类收尾全是 0。
 */

describe('run 收了尾但「没干完」⇒ 非 0（对齐 claudecode headless，spec/b1-cli.md）', () => {
  it('★ 撞轮次预算：模型一直调工具、从不收尾 ⇒ exit 53 + 一行如实说明', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // `tool` 档：每次都只要求调工具（永不收尾）⇒ 由轮次预算收场
    const mock = await startMockLlm('tool')
    try {
      const r = runCli(cwd, home, {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
        DALUO_SESSION_MAX_TURNS: '2',
      })
      expect(r.status, `被轮数预算截断必须是 53（不是通用的 1）；实际 ${r.status}；输出：${r.output.slice(-500)}`).toBe(53)
      expect(r.output, '要说清是「没干完」，而不是只丢一个码').toContain('本次 run 未完成')
    } finally {
      await mock.close()
    }
  }, 90_000)

  it('★ 阴性对照：正常收尾（模型给了文本）⇒ exit 0（别让这条修成「一律非 0」）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('text')
    try {
      const r = runCli(cwd, home, {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
        DALUO_SESSION_MAX_TURNS: '2',
      })
      expect(r.status, `正常收尾必须是 0（实际 ${r.status}）；输出：${r.output.slice(-500)}`).toBe(0)
      expect(r.output).toContain('干完了。')
      expect(r.output, '成功后不许出现「未完成」').not.toContain('本次 run 未完成')
    } finally {
      await mock.close()
    }
  }, 90_000)
})

/**
 * **输入错误 ⇒ 42**（G9-03）：与「一般错误 1」分开 ⇒ 脚本能一眼分出「你参数写错了」。
 *
 * 走的是与上面同一条真进程路径，但刻意挑**不碰网络/不碰用户配置**的形状（`--trust` 跳信任门 +
 * 不需要 LLM 凭证的用法错分支）⇒ 确定性（三档致命错误那个对照组见文件头）。
 */
describe('输入错误 ⇒ 42（G9-03：与「一般错误 1」分开，脚本可分支）', () => {
  it('★ 未知命令 ⇒ exit 42（不是 1，更不是 0）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliArgs(cwd, home, ['bogus-command', '--trust'])
    expect(r.status, `未知命令必须是 42（实际 ${r.status}）；输出：${r.output.slice(-400)}`).toBe(42)
  }, 30_000)

  it('★ `run` 缺 prompt ⇒ exit 42（顶层用法错与子命令用法错同码）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliArgs(cwd, home, ['run', '--trust'])
    expect(r.status, `缺 prompt 必须是 42（实际 ${r.status}）；输出：${r.output.slice(-400)}`).toBe(42)
  }, 30_000)
})
