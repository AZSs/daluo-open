import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// 窗口的期望值来源（独立于 result 的组装代码）：压缩预算的缺省表。跨包按**源码路径**引，
// 与本仓既有手法一致（CLI 侧多条判据都这么引 core 的内部面）。
import { SESSION_COMPACT_BUDGET } from '../../core/src/session/context-budget.ts'
import { EventLog } from '../../core/src/session/event-log.ts'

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

/**
 * 同 `runCli`，但 **stdout 与 stderr 分开**——结构化档的判据必须分开量：
 * stdout 只许有 JSON 行（`spec/cli-structured-output.md` 的 stdout 卫生），人话一律在 stderr。
 */
function runCliSplit(cwd: string, home: string, extraEnv: Record<string, string>, extraArgs: string[] = []): {
  status: number | null
  stdout: string
  stderr: string
} {
  const r = spawnSync(process.execPath, [CLI, 'run', '写一句话', '--trust', ...extraArgs], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, ...extraEnv },
    timeout: 60_000,
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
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

  /**
   * 裸命令的另一条边（2026-11-25）：**交互式**裸命令进 TUI（真 pty 判据在
   * `tui-interactive-e2e.test.ts`）；**非 TTY** 没有面板可起 ⇒ 保持用法错 42，
   * 但消息必须是「缺少命令」而不是 `未知命令 undefined`（那是对人无意义的内部值）。
   */
  /**
   * `--permission-mode`（2026-11-25）：缺值 / 非法值都必须是**输入错误 42**，且不落到网络——
   * 「我明明写了 bypass 怎么还问我」这类谜，根因往往就是这里静默回落了。
   */
  it('★ --permission-mode 非法值 ⇒ exit 42（真子进程，stderr 点名，stdout 干净）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliSplit(cwd, home, { DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1', DALUO_LLM_API_KEY: 'x', DALUO_LLM_MODEL: 'm' }, ['--permission-mode', 'bogus'])
    expect(r.status, `非法值必须是 42（实际 ${r.status}）；stderr：${r.stderr.slice(-300)}`).toBe(42)
    expect(r.stderr).toContain('未知 --permission-mode')
    expect(r.stdout, '用法错不该往 stdout 写东西').toBe('')
  }, 30_000)

  it('★ 五档都收（plan / dontAsk 不再被拒；真实跑起来读到 LLM 才算接线）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const port = await closedPort()
    for (const 档 of ['plan', 'dontAsk', 'default', 'acceptEdits', 'bypassPermissions']) {
      const r = runCliSplit(cwd, home, {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${port}/v1`, DALUO_LLM_API_KEY: 'x', DALUO_LLM_MODEL: 'm',
      }, ['--permission-mode', 档])
      // 走过了用法校验（不是 42）⇒ 进到真跑；连不上 LLM 是 1，那是**接线之后**的失败
      expect(r.status, `${档} 不该被判成用法错（实际 ${r.status}）`).not.toBe(42)
      expect(r.stderr).not.toContain('未知 --permission-mode')
    }
  }, 60_000)

  it('★ --permission-mode 缺值 ⇒ exit 42（不静默当没传）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliSplit(cwd, home, { DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1', DALUO_LLM_API_KEY: 'x', DALUO_LLM_MODEL: 'm' }, ['--permission-mode'])
    expect(r.status).toBe(42)
    expect(r.stderr).toContain('--permission-mode 需要取值')
  }, 30_000)

  it('★ 裸命令（无参数、非 TTY）⇒ exit 42 + 「缺少命令」（不出现 undefined）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliArgs(cwd, home, [])
    expect(r.status, `非 TTY 的裸命令必须是用法错（实际 ${r.status}）；输出：${r.output.slice(-400)}`).toBe(42)
    expect(r.output, '要说人话：是「缺少命令」，不是「未知命令 undefined」').toContain('缺少命令')
    expect(r.output, '不许把内部 undefined 打到用户脸上').not.toContain('undefined')
  }, 30_000)

  it('★ `run` 缺 prompt ⇒ exit 42（顶层用法错与子命令用法错同码）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliArgs(cwd, home, ['run', '--trust'])
    expect(r.status, `缺 prompt 必须是 42（实际 ${r.status}）；输出：${r.output.slice(-400)}`).toBe(42)
  }, 30_000)
})

/**
 * **结构化错误行**（2026-10-22 加，GitHub issue #3）：宿主把 daluo 当子进程管，需要机器判别
 * 「该换凭证 / 该重试 / 该报给人」，而不是对 stderr 做正则（真实踩过 `"responseTime":0.401` 被当 401）。
 *
 * 判据为什么必须在**真子进程**上：这一行产在 `main().catch` 里，而那条路径**不经过** `run` 的
 * result 组装（错误把整条路抛穿了）——单测只能证明 builder 的形状，证明不了「真跑崩了会不会吐出来」。
 * 两条用例各钉一侧：`config`（配置错 · 重试无用）与 `network`（环境错 · 可重试）。
 * 期望值取自 `errors.ts` 的分类器与 `HOST_RETRYABLE` 表（**独立来源**，不是从这一行的实现里读）。
 */
describe('run 前/中途失败 ⇒ stdout 吐结构化错误行（spec/cli-structured-output.md 演进节）', () => {
  it('★ config（缺凭证 · stream-json）⇒ 一行 {type:error, code:config, retryable:false}，exit 3', async () => {
    const cwd = await tempDir()
    const home = await tempDir() // 隔离 HOME ⇒ 读不到用户级配置，才是真「没配」
    const r = runCliSplit(cwd, home, {}, ['--output-format', 'stream-json'])
    expect(r.status, `缺配置仍须 exit 3（实际 ${r.status}）；stderr：${r.stderr.slice(-300)}`).toBe(3)
    const 行s = r.stdout.split('\n').filter((l) => l.trim() !== '')
    expect(行s, `stdout 只许有 JSON 行，实际 ${行s.length} 行：${r.stdout.slice(-300)}`).toHaveLength(1)
    const 载荷 = JSON.parse(行s[0]!) as { type?: string; code?: string; retryable?: boolean; detail?: string }
    expect(载荷.type, '靠 type 与 result 分流').toBe('error')
    expect(载荷.code, '分类器早就分好了 8 类，这里只是外化').toBe('config')
    expect(载荷.retryable, '配置错重跑一百次也一样').toBe(false)
    expect(载荷.detail, '人读详情要与 stderr 那句同源').toContain('DALUO_LLM_')
    // 人话仍在 stderr（人读档不许因为结构化档而丢失：`daluo: …` + 提示）
    expect(r.stderr).toContain('daluo: ')
    expect(r.stderr, 'hint 是人话，走 stderr').toContain('DALUO_LLM_BASE_URL')
  }, 90_000)

  it('★ network（连不上 · stream-json）⇒ code:network 且 retryable:true', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const port = await closedPort()
    const r = runCliSplit(cwd, home, {
      DALUO_LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_MODEL: 'm',
    }, ['--output-format', 'stream-json'])
    expect(r.status, `连不上必须非 0（实际 ${r.status}）`).toBe(1)
    // `stream-json` 档**先**吐出已经发生的事件（date/workspace 上下文等），错误行在最后
    // ——所以这里钉的是两件事：①每一行都是合法 JSON（stdout 卫生）；②错误行恰好一条且在末尾。
    const 行s = r.stdout.split('\n').filter((l) => l.trim() !== '')
    expect(行s.length, `stdout 不该为空：${r.stderr.slice(-300)}`).toBeGreaterThan(0)
    for (const l of 行s) expect(() => JSON.parse(l), `非 JSON 行混进 stdout：${l.slice(0, 120)}`).not.toThrow()
    const 错行 = 行s.map((l) => JSON.parse(l) as { type?: string }).filter((p) => p.type === 'error')
    expect(错行, '错误行应当恰好一条').toHaveLength(1)
    expect(JSON.parse(行s.at(-1)!), '错误行在最后（它是终止态）').toMatchObject({
      type: 'error', code: 'network', retryable: true,
    })
  }, 90_000)

  it('★ 阴性对照：text 档（缺省）不吐错误行（老档行为一个字不动）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliSplit(cwd, home, {})
    expect(r.status).toBe(3)
    expect(r.stdout, 'text 档 stdout 不该出现 JSON 错误行').not.toContain('"type":"error"')
  }, 90_000)
})

/**
 * **上下文水位 / 窗口进了 result**（2026-10-22 加，GitHub issue #2）：宿主据此算「还剩多少」。
 *
 * 期望值怎么来的（**独立来源**，不从实现里读）：mock LLM 回的 `usage.prompt_tokens` 是 5
 * （`fixtures/mock-llm.mjs`），而 `contextTokens` 的口径是「最后一次请求的实测 prompt」⇒ 这一跑
 * 必须恰好是 5；窗口没声明（无 `DALUO_LLM_CONTEXT_WINDOW_TOKENS`）⇒ 走压缩预算的保守兜底，
 * 与 `sessionCompactBudget` 的缺省同源（`SESSION_COMPACT_BUDGET.contextWindowTokens`）。
 * **两个数是不同来源**：一个是上游真回的，一个是本机预算的，所以这一条同时钉住了「没混」。
 */
describe('result 带上下文水位与窗口（GitHub issue #2）', () => {
  it('★ 真跑一轮 ⇒ context_tokens = 实测 prompt(5)、context_window = 缺省窗口、usage 仍是累加', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('text')
    try {
      const r = runCliSplit(cwd, home, {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      }, ['--output-format', 'json'])
      expect(r.status, `正常收尾必须 0（实际 ${r.status}）；stderr：${r.stderr.slice(-300)}`).toBe(0)
      const 行s = r.stdout.split('\n').filter((l) => l.trim() !== '')
      expect(行s, `json 档 stdout 恰好一行：${r.stdout.slice(-300)}`).toHaveLength(1)
      const 载荷 = JSON.parse(行s[0]!) as {
        type?: string; usage?: { promptTokens?: number }; context_tokens?: number; context_window?: number
      }
      expect(载荷.type).toBe('result')
      expect(载荷.usage?.promptTokens, '前提：mock 真回了 usage').toBe(5)
      expect(载荷.context_tokens, '水位 = 最后一次请求的实测 prompt（独立来源：mock 的 usage）').toBe(5)
      // 窗口的期望值取**压缩预算那张表**（独立来源：判据不读 `result` 的组装代码）——
      // 未声明 provider 窗口 ⇒ `sessionCompactBudget` 回落到 `SESSION_COMPACT_BUDGET.contextWindowTokens`。
      // 写成「> 0」不够：把窗口硬编码成任何数都会绿，那就成了假绿。
      expect(载荷.context_window, '窗口 = 压缩预算的缺省那份（与压缩判定同源，不是另算的一个数）')
        .toBe(SESSION_COMPACT_BUDGET.contextWindowTokens)
      expect(载荷.context_window, '分母必须大于水位，否则这一对没有意义').toBeGreaterThan(载荷.context_tokens!)
    } finally {
      await mock.close()
    }
  }, 90_000)
})

/**
 * usage 档也走同一条错误行（2026-10-22，发 0.1.1 后的真装验收发现）。
 *
 * 缺口：`--output-format bogus` 时 `parseOutputFormat` 抛错，而那条分支当时是
 * `console.error` + `process.exit(42)` —— **绕开了分类器**，于是结构化档下 stdout 一个字节都没有。
 * 「脚本把档位名拼错」恰好是最需要机器可判的一类错（宿主只能去 regex stderr）。
 *
 * 修法：usage 错统一抛 `CliUsageError`，由顶层 catch 出 `{"type":"error","code":"usage"}`；
 * `structuredFromArgv` 对**非法值**也返回 true（用户写了 `--output-format` 就是要机读输出）。
 */
describe('usage 档 ⇒ 同样一行结构化错误（真子进程）', () => {
  it('★ 非法 --output-format ⇒ stdout 恰好一行 code:usage / retryable:false，exit 42', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliSplit(cwd, home, {}, ['--output-format', 'bogus'])
    expect(r.status, '输入错误稳定退出码 42（EXIT.input）').toBe(42)
    const lines = r.stdout.trimEnd().split('\n').filter((l) => l !== '')
    expect(lines, 'stdout 只许有那一行（这是 stdout 卫生的一半）').toHaveLength(1)
    const 载荷 = JSON.parse(lines[0]!) as { type?: string; code?: string; retryable?: boolean; detail?: string }
    expect(载荷.type).toBe('error')
    expect(载荷.code, '期望值取自分类器口径（usage），不是从这一行的实现里读').toBe('usage')
    expect(载荷.retryable, 'HOST_RETRYABLE.usage = false：拼错档位重试没用').toBe(false)
    expect(String(载荷.detail)).toContain('output-format')
    // 人话仍在 stderr（stdout 让给机读）
    expect(r.stderr).toContain('output-format')
  }, 60_000)

  it('★ --output-format 缺值（另一条 usage 出口）⇒ 同样一行，不留「只有 stderr」的缝', async () => {
    // 为什么单列这条：`--output-format bogus` 走的是 parseOutputFormat 的 catch，而「flag 后面没给值」
    // 走的是 missingValueError 那条**独立分支**——变异验证里把那条分支退回
    // `console.error + process.exit(42)` 时上面那条用例照样绿（stdout 空它才管），是判据的盲区。
    const cwd = await tempDir()
    const home = await tempDir()
    // 只追加 `--output-format`：runCliSplit 已经拼好 `run 写一句话 --trust`，flag 落在末尾即「缺值」
    const r = runCliSplit(cwd, home, {}, ['--output-format'])
    expect(r.status).toBe(42)
    const lines = r.stdout.trimEnd().split('\n').filter((l) => l !== '')
    expect(lines, '缺值也必须给机读那一行').toHaveLength(1)
    const 载荷 = JSON.parse(lines[0]!) as { type?: string; code?: string; retryable?: boolean; detail?: string }
    expect(载荷.type).toBe('error')
    expect(载荷.code).toBe('usage')
    expect(载荷.retryable).toBe(false)
    expect(String(载荷.detail)).toContain('output-format')
  }, 60_000)

  it('阴性对照：缺 prompt（非结构化档）⇒ stdout 保持空，帮助走 stderr', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliArgs(cwd, home, ['run'])
    expect(r.status).toBe(42)
    expect(r.output, '缺省 text 档：帮助照旧打出来（这里合并了 stdout+stderr）').toContain('用法: daluo')
  }, 60_000)
})


/**
 * **结果未知未确认 ⇒ 拒绝推进**（`P0-2`，spec/session-lifecycle.md 演进）。
 *
 * 造一份「上一回合工具已开始执行、但没有结果」的日志（`tool/intent` 在、`tool/result` 不在），
 * 再真起 `daluo run --resume`：默认必须**非 0 + 说出下一步**，日志一个字节都不写；
 * `--resolve-unknown` 才闭合为「结果未知」并继续。这条判据量的是**入口真的把这个决定交给人**，
 * 而不是 core 单测里的函数行为。
 */
async function tornUnknownOutcomeLog(dir: string): Promise<string> {
  const file = join(dir, 's.jsonl')
  const log = await EventLog.create(file)
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-11-19T00:00:00.000Z', type: 'session/created' })
  await log.append({ sessionId: 's1', seq: 2, ts: '2026-11-19T00:00:00.000Z', type: 'message/user', content: '改 a.txt' })
  await log.append({
    sessionId: 's1', seq: 3, ts: '2026-11-19T00:00:00.000Z', type: 'message/assistant',
    content: [{ type: 'tool-call', toolCallId: 'c-edit', toolName: 'edit', input: { path: 'a.txt', old_string: 'v1', new_string: 'v2' } }],
  })
  await log.append({
    sessionId: 's1', seq: 4, ts: '2026-11-19T00:00:00.000Z', type: 'tool/intent',
    toolCallId: 'c-edit', toolName: 'edit', inputDigest: 'a'.repeat(64), inputChars: 10,
  })
  return file
}

describe('结果未知未确认 ⇒ 拒绝推进（P0-2，真子进程）', () => {
  it('★ 默认：exit 1 + 指引 --resolve-unknown；日志一个字节都不写', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const logFile = await tornUnknownOutcomeLog(cwd)
    const 前 = readFileSync(logFile)
    const r = spawnSync(process.execPath, [CLI, 'run', '继续', '--resume', logFile, '--trust'], {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: home,
        DALUO_LLM_BASE_URL: 'http://127.0.0.1:9/v1',
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      },
      timeout: 60_000,
    })
    const output = `${r.stdout ?? ''}${r.stderr ?? ''}`
    expect(r.status, `未确认必须非 0（实际 ${r.status}）；输出：${output.slice(-600)}`).toBe(1)
    expect(output).toContain('结果未知')
    expect(output).toContain('--resolve-unknown')
    expect(readFileSync(logFile, 'utf8'), '拒绝推进不改日志真相').toBe(前.toString('utf8'))
  }, 90_000)

  it('★ 显式确认：--resolve-unknown ⇒ 闭合为「结果未知」并跑完（exit 0）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const logFile = await tornUnknownOutcomeLog(cwd)
    const mock = await startMockLlm('text')
    try {
      const r = spawnSync(process.execPath, [CLI, 'run', '继续', '--resume', logFile, '--trust', '--resolve-unknown'], {
        cwd,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: home,
          DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
          DALUO_LLM_API_KEY: 'sk-cli-resolve-unknown-fake',
          DALUO_LLM_MODEL: 'deepseek-chat',
        },
        timeout: 90_000,
      })
      const output = `${r.stdout ?? ''}${r.stderr ?? ''}`
      expect(r.status, `确认后应正常跑完（实际 ${r.status}）；输出：${output.slice(-600)}`).toBe(0)
      const log = await EventLog.restore(logFile)
      const 结果 = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c-edit')
      expect(结果?.type === 'tool/result' ? (结果.output as { code?: string }).code : undefined).toBe('tool-outcome-unknown')
    } finally {
      await mock.close()
    }
  }, 120_000)
})
