import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * **结构化输出的端到端判据**（spec/cli-structured-output.md）。
 *
 * 为什么必须是**真子进程**：`--output-format` 的全部价值就在「**进程 stdout 长什么样**」上——
 * `output.test.ts` 那层纯函数证明不了 `run.ts` 真的把 stdout 让给了结构化数据
 * （`G9-03` 的教训：分类器有单测，而退出码从没被真进程钉过，于是「致命错误仍 exit 0」挂了三天）。
 *
 * 起 mock LLM 的姿势照抄 `exit-code-e2e.test.ts`：**独立进程**（`fixtures/mock-llm.mjs`），
 * 因为 `spawnSync` 会阻塞本进程事件循环 —— mock 若在同一个进程里就永远应答不了（那是自己的死锁）。
 *
 * ⚠️ 本文件**分开**收 stdout / stderr（`exit-code-e2e.test.ts` 的 harness 是把两者拼起来的）——
 * 「stdout 只承载结构化数据」这条判据的全部意义就在于分清这两路。
 */

const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-structured-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 起 mock LLM（独立进程）；就绪由它 stdout 那行确定。 */
async function startMockLlm(
  mode: 'text' | 'tool' | 'tool-then-text' | 'bad-tool-args' | 'truncated-tool-args',
  /** 可选：把每次收到的请求体记到这个文件（`MOCK_LLM_RECORD`，见 fixtures 文件头）。 */
  record?: string,
): Promise<{ port: number; close: () => Promise<void> }> {
  const script = resolve(import.meta.dirname, 'fixtures', 'mock-llm.mjs')
  const child: ChildProcess = spawn(process.execPath, [script, mode], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: record === undefined ? process.env : { ...process.env, MOCK_LLM_RECORD: record },
  })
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
  return {
    port,
    close: () => new Promise<void>((r) => {
      child.once('exit', () => r())
      child.kill()
    }),
  }
}

interface Captured {
  status: number | null
  stdout: string
  stderr: string
}

/** 真起一次 `daluo <args…>`。env 白名单（别把本机的 DALUO_* 掺进来）+ 隔离 HOME。 */
function runCliCapture(cwd: string, home: string, args: string[], extraEnv: Record<string, string> = {}): Captured {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    // Windows 上 `homedir()` 读 USERPROFILE（不读 HOME）——只设 HOME 等于没隔离（同 server 侧 test 的注释）
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, ...(process.platform === 'win32' ? { USERPROFILE: home } : {}), ...extraEnv },
    timeout: 60_000,
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

/** 会话日志（`.daluo/sessions/*.jsonl`）——结构化输出要与它逐行对账。 */
async function readOnlySessionLog(cwd: string): Promise<string[]> {
  const dir = join(cwd, '.daluo', 'sessions')
  const files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl'))
  expect(files, `期望恰好 1 个会话日志，实得 ${files.length}：${files.join(', ')}`).toHaveLength(1)
  const text = await readFile(join(dir, files[0]!), 'utf8')
  return text.replace(/\n+$/, '').split('\n')
}

describe('--output-format json：stdout 恰好一个 result 对象，别无他物', () => {
  it('★ 正常收尾 ⇒ 单行 JSON + result 字段 + exit 0（真子进程 + mock LLM）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('text')
    try {
      const r = runCliCapture(cwd, home, ['run', '写一句话', '--trust', '--output-format', 'json'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `正常收尾必须是 0（实际 ${r.status}）；stderr：${r.stderr.slice(-500)}`).toBe(0)
      const lines = r.stdout.replace(/\n+$/, '').split('\n')
      expect(lines, `stdout 必须恰好一行 JSON（实得 ${lines.length} 行）：${r.stdout.slice(0, 400)}`).toHaveLength(1)
      const payload = JSON.parse(lines[0]!) as Record<string, unknown>
      expect(payload.type).toBe('result')
      expect(payload.subtype).toBe('success')
      expect(payload.is_error).toBe(false)
      expect(payload.result).toContain('干完了。')
      expect(typeof payload.session_id).toBe('string')
      expect(String(payload.log_file).replace(/\\/g, '/')).toMatch(/\.daluo\/sessions\/.*\.jsonl$/)
      expect(typeof payload.duration_ms).toBe('number')
      expect('stop_reason' in payload).toBe(false)
      // stdout 卫生：人读信息（含 `日志:` 那行）不许混进来
      expect(r.stdout, 'stdout 不许出现「日志:」').not.toContain('日志:')
    } finally {
      await mock.close()
    }
  }, 90_000)

  it('★ 没干完（撞轮数预算）⇒ 仍是一个 result 对象，但 is_error=true + stop_reason，且退出码非 0', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('tool')
    try {
      const r = runCliCapture(cwd, home, ['run', '写一句话', '--trust', '--output-format', 'json'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
        DALUO_SESSION_MAX_TURNS: '2',
      })
      expect(r.status, `撞轮数预算必须是 53（实际 ${r.status}）`).toBe(53)
      const payload = JSON.parse(r.stdout.replace(/\n+$/, '')) as Record<string, unknown>
      expect(payload.subtype).toBe('budget-turns')
      expect(payload.stop_reason).toBe('budget-turns')
      expect(payload.is_error).toBe(true)
    } finally {
      await mock.close()
    }
  }, 90_000)

  /**
   * 失败时的 stdout（**2026-10-22 改判**，GitHub issue #3）。
   *
   * 原承诺（取自上游那句「失败不发出任何格式良好的 JSON」，出处 6）：失败 ⇒ stdout **一个字节都没有**
   * ⇒ 下游解析器不必处理半成品。这条**至今有效的是它的用意**，但形态改了：什么都不给，宿主就**只能**
   * 去正则 stderr，而这正是 issue #3 报的那半个缺口（认证/配置/超时/限流在退出码上全是 1，分不开）。
   *
   * 新契约：失败 ⇒ stdout **恰好一行** `{"type":"error","code":…,"retryable":…}`。
   * 它**不是半成品**——半成品的定义是「看起来像 result 但缺字段」；这是一个**完整的终态记录**，
   * 用 `type` 与 `result` 分得开，宿主拿到它就结束了（`retryable` 直接告诉他该不该自动重试）。
   * 判据同时钉住两边：**不许出现 result**（半成品）**且** 不许出现第二行。
   */
  it('★ 失败不留半成品：缺凭证 ⇒ exit 3 + stdout **恰好一行 error**（不是 result，也不是空）', async () => {
    const cwd = await tempDir()
    const home = await tempDir() // 隔离 HOME ⇒ 真「没配」
    const r = runCliCapture(cwd, home, ['run', '写一句话', '--trust', '--output-format', 'json'])
    expect(r.status, `缺配置必须 exit 3（实际 ${r.status}）；stderr：${r.stderr.slice(-400)}`).toBe(3)
    const lines = r.stdout.replace(/\n+$/, '').split('\n').filter((l) => l !== '')
    expect(lines, `stdout 只许一行（实得 ${lines.length}）：${JSON.stringify(r.stdout)}`).toHaveLength(1)
    const 载荷 = JSON.parse(lines[0]!) as { type?: string; code?: string; retryable?: boolean }
    expect(载荷.type, '半成品是「像 result 却缺字段」；error 行是完整终态，用 type 分开').toBe('error')
    expect(载荷.code).toBe('config')
    expect(载荷.retryable, '配置错 ⇒ 宿主不该自动重试').toBe(false)
    expect(r.stdout, '失败时**不许**出现 result（那才是半成品）').not.toContain('"type":"result"')
    expect(r.stderr, '错误仍要说人话（走 stderr）').toContain('daluo: ')
  }, 90_000)
})

describe('--output-format stream-json：流 ≡ 日志（同一份真相的实时通道）', () => {
  it('★ 事件行与日志文件逐行同序同内容；末行是 result；exit 0', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('text')
    try {
      const r = runCliCapture(cwd, home, ['run', '写一句话', '--trust', '--output-format', 'stream-json'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `正常收尾必须是 0（实际 ${r.status}）；stderr：${r.stderr.slice(-500)}`).toBe(0)

      const lines = r.stdout.replace(/\n+$/, '').split('\n')
      // 每行都能 parse（NDJSON 的第一性要求）
      const parsed = lines.map((l, i) => {
        try {
          return JSON.parse(l) as Record<string, unknown>
        } catch {
          throw new Error(`第 ${i + 1} 行不是合法 JSON：${l.slice(0, 200)}`)
        }
      })

      const last = parsed.at(-1)!
      expect(last.type, '末行必须是 result').toBe('result')
      expect(last.is_error).toBe(false)

      // ★ 核心不变式：事件行 ≡ 日志文件的事件行（跳过首行的格式版本头）
      const logLines = await readOnlySessionLog(cwd)
      expect(logLines[0], '日志首行是格式版本头（不是事件）').toBe('{"$daluoFormat":1}')
      const logEvents = logLines.slice(1)
      const streamEvents = lines.slice(0, -1)
      expect(streamEvents.length, '流里至少有 created/user/assistant 三条事件').toBeGreaterThanOrEqual(3)
      expect(streamEvents).toEqual(logEvents)

      // 事件行自己也带 sessionId，与 result 的一致
      const first = JSON.parse(streamEvents[0]!) as Record<string, unknown>
      expect(first.type).toBe('session/created')
      expect(first.sessionId).toBe(last.session_id)
    } finally {
      await mock.close()
    }
  }, 90_000)
})

/**
 * **中途水位**（GitHub issue #2 后半，2026-10-22）：`context/report` 每次请求一行。
 *
 * 判据的关键不是「有这条事件」（那只是 schema 生效），而是**两个出口同一个数**：
 * 流中最后一行的 `tokens` 必须等于收尾 `result.context_tokens`，`window` 等于 `result.context_window`。
 * 两处各算一遍就会漂——而这正是宿主最容易被坑的地方（拿流里的数与 result 的比对不上）。
 */
describe('--output-format stream-json：context/report 给的是「此刻水位」，与 result 同源', () => {
  it('★ 每次请求一行；最后一行与 result 的 context_tokens / context_window 逐字相同', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('tool-then-text') // 两次请求 ⇒ 两条 report
    try {
      const r = runCliCapture(cwd, home, ['run', '写一句话', '--trust', '--output-format', 'stream-json'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `正常收尾（实际 ${r.status}）；stderr：${r.stderr.slice(-400)}`).toBe(0)
      const parsed = r.stdout.replace(/\n+$/, '').split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
      const reports = parsed.filter((e) => e.type === 'context/report')
      expect(reports.length, '两次请求 ⇒ 两条水位报告').toBeGreaterThanOrEqual(2)
      const result = parsed.at(-1)!
      const 末条 = reports.at(-1)!
      expect(typeof 末条!.tokens, 'tokens 必须是数字').toBe('number')
      expect(末条!.tokens, '与 result.context_tokens 同源（不是另算一遍）').toBe(result.context_tokens)
      expect(末条!.window, '与 result.context_window 同源').toBe(result.context_window)
      expect(typeof 末条!.threshold, '阈值也报出去：宿主自己算「还剩多久要压」').toBe('number')
      // 水位是**此刻**不是累加：累加 usage 一定远大于单次 prompt
      const usage = result.usage as { promptTokens: number } | undefined
      expect(末条!.tokens as number, '水位 < 累加（这两个字段混了就是本仓最忌讳的那种错）').toBeLessThan(
        (usage?.promptTokens ?? 0) + 1,
      )
    } finally {
      await mock.close()
    }
  }, 90_000)
})

describe('--output-format 的参数面与老档回归', () => {
  it('★ 缺值 ⇒ exit 42（与 --resume 缺值同档：不许静默当布尔用）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliCapture(cwd, home, ['run', '写一句话', '--trust', '--output-format'], {
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      DALUO_LLM_MODEL: 'm',
    })
    expect(r.status, `缺值必须 42（实际 ${r.status}）；stderr：${r.stderr.slice(-400)}`).toBe(42)
    expect(r.stderr).toContain('output-format')
  }, 60_000)

  it('★ 非法值 ⇒ exit 42（不静默退化成 text）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliCapture(cwd, home, ['run', '写一句话', '--trust', '--output-format', 'yaml'], {
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      DALUO_LLM_MODEL: 'm',
    })
    expect(r.status, `非法值必须 42（实际 ${r.status}）；stderr：${r.stderr.slice(-400)}`).toBe(42)
    expect(r.stderr).toContain('output-format')
  }, 60_000)

  it('★ 老档回归：不带这个 flag 时 stdout 仍是「回复 + 日志:」两行（没被顺手改掉）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('text')
    try {
      const r = runCliCapture(cwd, home, ['run', '写一句话', '--trust'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status).toBe(0)
      expect(r.stdout).toContain('干完了。')
      expect(r.stdout, 'text 档必须仍然打出「日志:」').toContain('日志: ')
      // 阴性对照：text 档不是 JSON（别把老档也结构化掉了）
      expect(() => JSON.parse(r.stdout.replace(/\n+$/, ''))).toThrow()
    } finally {
      await mock.close()
    }
  }, 90_000)
})

/**
 * `--stream`（LLM 增量渲染）与 `--output-format`（stdout 编码）**正交**（spec §边界 2）：
 * 两者可同时用——但增量是「**人读渲染**」，结构化档下必须改走 stderr，否则 stdout 会被插进一行正文，
 * 「恰好一个 result」当场不成立（spec §4）。
 *
 * ⚠️ 这条判据**确实打到改动上**（不是看着有）：假 provider 回的是普通 JSON（不是 SSE），
 * 非流式回退路径**仍然会发一次 `onDelta`**（`packages/core/src/llm/client.ts:414`
 * 的「非流式下就是一次性一帧」）⇒ 增量真会被投递一次，`structured ? process.stderr : process.stdout`
 * 这一格有真实输入。
 */
describe('--stream 与 --output-format 正交：结构化档下增量走 stderr', () => {
  it('★ `--stream --output-format json` ⇒ stdout 仍是单个 result；增量出现在 stderr', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('text')
    try {
      const r = runCliCapture(cwd, home, ['run', '写一句话', '--trust', '--output-format', 'json', '--stream'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `正常收尾必须是 0（实际 ${r.status}）；stderr：${r.stderr.slice(-500)}`).toBe(0)
      const lines = r.stdout.replace(/\n+$/, '').split('\n')
      // ⚠️ 增量（`onModelDelta`）**没有换行** ⇒ 它若留在 stdout，会**贴在同一行**的前面：行数仍是 1，
      // `toHaveLength` 抓不到，只会以 `JSON.parse` 崩溃现形（那是**崩出来的红**，不算判据抓住人）。
      // ⇒ 单独断言这一条「stdout 从 result 对象开头」。
      expect(
        r.stdout.startsWith('{'),
        `stdout 必须以 result 对象开头（增量若留在 stdout 会先出现正文）：${r.stdout.slice(0, 200)}`,
      ).toBe(true)
      expect(
        lines,
        `stdout 必须恰好一行 JSON（增量若留在 stdout 就会多出一行正文）：${r.stdout.slice(0, 400)}`,
      ).toHaveLength(1)
      expect((JSON.parse(lines[0]!) as { result: string }).result).toContain('干完了。')
      // 增量（run.ts 的 onModelDelta）改走 stderr —— 这正是「stdout 只承载结构化数据」的要求
      expect(r.stderr, '增量应落在 stderr').toContain('干完了。')
    } finally {
      await mock.close()
    }
  }, 90_000)
})

/**
 * `result.session_id` 的**来源**（spec §2）：新会话 = 本次那个；`--resume` = **恢复出来的历史** id。
 *
 * 为什么必须单钉一条：`run.ts` 手里的 `sessionId` 是「本次新生成」的，而 `--resume` 时真正的
 * sessionId 在日志里、**只有 runner 知道**（`RunOutput.sessionId`）。不做这条判据的话，
 * 把返回值换成 `input.sessionId` 这种变异**不会被任何用例抓到**（新会话下两者恰好相等）。
 */
describe('--resume 时 result.session_id 取历史 id（不是本次新生成的）', () => {
  it('★ 同一日志续跑两次：两次的 session_id 相同；日志文件也只有那一个', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('text')
    const env = {
      DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_MODEL: 'm',
    }
    try {
      const first = runCliCapture(cwd, home, ['run', '第一句', '--trust', '--output-format', 'json'], env)
      expect(first.status, `首跑必须 0（实际 ${first.status}）；stderr：${first.stderr.slice(-400)}`).toBe(0)
      const firstPayload = JSON.parse(first.stdout.replace(/\n+$/, '')) as { session_id: string; log_file: string }

      const second = runCliCapture(
        cwd,
        home,
        ['run', '第二句', '--trust', '--output-format', 'json', '--resume', firstPayload.log_file],
        env,
      )
      expect(second.status, `续跑必须 0（实际 ${second.status}）；stderr：${second.stderr.slice(-400)}`).toBe(0)
      const secondPayload = JSON.parse(second.stdout.replace(/\n+$/, '')) as { session_id: string }

      expect(secondPayload.session_id, '--resume 必须沿用历史 sessionId（不是本次新生成的那个）').toBe(
        firstPayload.session_id,
      )
      // 续跑写的是**同一个**日志文件（不是开了新的）
      expect(await readOnlySessionLog(cwd)).toBeDefined()
    } finally {
      await mock.close()
    }
  }, 120_000)
})

/**
 * **模型输出坏掉**时的分类（GitHub issue #5，2026-10-22）。
 *
 * 真实事故：宿主的长链跑到十几分钟，模型给一个长参数工具（600+ 字中文）吐了**截断的 JSON**，
 * run 以 `code: unknown / retryable: false` 结束 —— 宿主被迫 `detail.includes('arguments 非 JSON')`
 * 猜，正是 issue #3 想消灭的文本匹配。而这类失败**重新采样一次大概率就好** ⇒ 宿主该看到 `true`。
 *
 * 为什么这条必须是真子进程 + 真 mock：判据的对象是「进程 stdout 上那一行」与「退出码」，
 * 而 `classifyCliError` 的单测只证明分类函数对；「它真的被抛出来并走到顶层 catch」只有端到端能证。
 */
describe('--output-format json：模型吐非法工具参数 ⇒ code=model-output + retryable=true', () => {
  it('★ 不是 unknown、宿主敢重试；stdout 仍恰好一行 error', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('bad-tool-args')
    try {
      const r = runCliCapture(cwd, home, ['run', '写一句话', '--trust', '--output-format', 'json'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `一般错误档（实际 ${r.status}）；stderr：${r.stderr.slice(-400)}`).toBe(1)
      const lines = r.stdout.replace(/\n+$/, '').split('\n').filter((l) => l !== '')
      expect(lines, `stdout 必须恰好一行 error（实得 ${lines.length} 行）：${r.stdout.slice(0, 300)}`).toHaveLength(1)
      const 载荷 = JSON.parse(lines[0]!) as Record<string, unknown>
      expect(载荷.type).toBe('error')
      expect(载荷.code, 'issue #5 的核心：不再落 unknown').toBe('model-output')
      expect(载荷.retryable, 'HOST_RETRYABLE.model-output = true').toBe(true)
      // detail 是人话（不带参数原文——那可能几百字），但要指出是工具参数的问题
      expect(String(载荷.detail)).toContain('工具参数')
      // 人话仍在 stderr，且给出「重跑一次」的出路
      expect(r.stderr).toContain('重跑一次')
    } finally {
      await mock.close()
    }
  }, 90_000)
})

/**
 * 结构化输出开关（`DALUO_LLM_RESPONSE_FORMAT` / 设置 `llm.responseFormat`，
 * `spec/llm-transport.md` 演进「response_format 开关」）。
 *
 * 判据看的是 **mock 真收到的请求体**——「配置读进来了」与「线上真发了」是两件事，
 * 中间还有 `resolveLlmEnv` 的逐键枚举、`mergeGeneration`、`resolveResponseFormat` 三道，
 * 任何一道断了都只有抓体才看得出来（本仓 `resolveLlmEnv` 的注释原话：漏一个键那个旋钮就是空壳）。
 */
describe('结构化输出开关：配置真的改变线上请求体', () => {
  /** 读 mock 记下的请求体（每行一次请求）。 */
  async function readBodies(file: string): Promise<Record<string, unknown>[]> {
    const text = await readFile(file, 'utf8').catch(() => '')
    return text.split('\n').filter((l) => l !== '').map((l) => (JSON.parse(l) as { body: Record<string, unknown> }).body)
  }

  it('★ 缺省（不设）⇒ 请求体里没有 response_format（阴性对照：别把它修成「永远都发」）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const rec = join(await tempDir(), 'req.jsonl')
    const mock = await startMockLlm('text', rec)
    try {
      const r = runCliCapture(cwd, home, ['run', '把结果按 json 给我', '--trust'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, r.stderr.slice(-300)).toBe(0)
      const bodies = await readBodies(rec)
      expect(bodies.length, 'mock 至少要收到一次请求').toBeGreaterThan(0)
      expect(bodies[0]).not.toHaveProperty('response_format')
    } finally {
      await mock.close()
    }
  }, 120_000)

  it('★ always ⇒ 主循环的请求体带上 { type: "json_object" }（env 一路透到线上）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const rec = join(await tempDir(), 'req.jsonl')
    const mock = await startMockLlm('text', rec)
    try {
      const r = runCliCapture(cwd, home, ['run', '把结果按 json 给我', '--trust'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
        DALUO_LLM_RESPONSE_FORMAT: 'always',
      })
      expect(r.status, r.stderr.slice(-300)).toBe(0)
      const bodies = await readBodies(rec)
      expect(bodies[0], 'always 档：主循环也要发').toHaveProperty('response_format', { type: 'json_object' })
    } finally {
      await mock.close()
    }
  }, 120_000)

  it('★ structured ⇒ 主循环**不发**（旁路才发）：助手正文因此仍是人话', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const rec = join(await tempDir(), 'req.jsonl')
    const mock = await startMockLlm('text', rec)
    try {
      const r = runCliCapture(cwd, home, ['run', '把结果按 json 给我', '--trust'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
        DALUO_LLM_RESPONSE_FORMAT: 'structured',
      })
      expect(r.status, r.stderr.slice(-300)).toBe(0)
      const bodies = await readBodies(rec)
      expect(bodies[0], 'structured 档不该动主循环').not.toHaveProperty('response_format')
    } finally {
      await mock.close()
    }
  }, 120_000)

  it('★ 设置文件也能开（`llm.responseFormat`），且**压过** env（与 compaction.* 同一层级）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const rec = join(await tempDir(), 'req.jsonl')
    // 用户级设置：off 覆盖 env 的 always ⇒ 体里不该有 response_format。
    // 路径按 `userConfigDir` 的规则（XDG 未设 ⇒ `$HOME/.config/daluo/settings.json`），
    // **不是** `$HOME/settings.json`——第一版就写错在那里，判据当场红（这正是「别猜路径」的用处）。
    await mkdir(join(home, '.config', 'daluo'), { recursive: true })
    await writeFile(
      join(home, '.config', 'daluo', 'settings.json'),
      JSON.stringify({ version: 1, values: { 'llm.responseFormat': 'off' } }),
      'utf8',
    )
    const mock = await startMockLlm('text', rec)
    try {
      const r = runCliCapture(cwd, home, ['run', '把结果按 json 给我', '--trust'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
        DALUO_LLM_RESPONSE_FORMAT: 'always',
      })
      expect(r.status, r.stderr.slice(-300)).toBe(0)
      const bodies = await readBodies(rec)
      expect(bodies[0], '设置说 off 就是 off（设置优先于 env）').not.toHaveProperty('response_format')
    } finally {
      await mock.close()
    }
  }, 120_000)
})

/**
 * **每轮耗时与上游 `finish_reason`**（GitHub issue #9）。
 *
 * 判据的落点是**对外可观测面**（`--output-format stream-json` 的事件行），不是内部对象：
 * 宿主消费的就是这几行。两条各自钉一件事实：
 * ①`durationMs` 是**真量出来的**（> 0，且每次请求各有一次）——「恒 0 也能过」的判据等于没判；
 * ②`finishReason` 原样来自上游，`tool_calls` 与 `stop` 分别在两轮上出现 ⇒ 不是常量。
 */
describe('--output-format stream-json：message/assistant 带 durationMs 与 finishReason（issue #9）', () => {
  it('★ 每轮都有耗时（> 0，真量的）与上游 finish_reason（两种取值都出现过）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('tool-then-text') // 两轮：工具轮 tool_calls + 收尾轮 stop
    try {
      const r = runCliCapture(cwd, home, ['run', '写一句话', '--trust', '--output-format', 'stream-json'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `正常收尾（实际 ${r.status}）；stderr：${r.stderr.slice(-400)}`).toBe(0)
      const parsed = r.stdout.replace(/\n+$/, '').split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
      const 助手 = parsed.filter((e) => e.type === 'message/assistant')
      expect(助手.length, '两轮 ⇒ 至少两条 assistant 事件').toBeGreaterThanOrEqual(2)
      for (const e of 助手) {
        expect(typeof e.durationMs, `durationMs 必须是数字：${JSON.stringify(e).slice(0, 200)}`).toBe('number')
        expect(e.durationMs as number, '必须是真量出来的（> 0）；恒 0 的判据抓不到「没量」').toBeGreaterThan(0)
        expect(typeof e.finishReason, '上游的 finish_reason 要原样落下来').toBe('string')
      }
      const finish = 助手.map((e) => e.finishReason)
      expect(finish, '两种取值都要出现过 ⇒ 不是常量/mock 写死的').toEqual(expect.arrayContaining(['tool_calls', 'stop']))
    } finally {
      await mock.close()
    }
  }, 90_000)
})

/**
 * **截断 vs 采样手抖**（issue #9 指出的真缺陷）：两者的症状一样（tool 参数是坏 JSON），
 * 处置相反 —— 截断重跑还会断（`retryable: false`，要调 maxTokens），手抖重采样大概率就好（`true`）。
 * 判据把两条并排放在一起：`bad-tool-args`（`finish_reason=tool_calls`）与
 * `truncated-tool-args`（`finish_reason=length`）**只差这一个字段**，结论必须分叉。
 */
describe('--output-format json：finish_reason=length ⇒ code=truncated + retryable=false', () => {
  it('★ 截断不是「重跑一次就好」：code=truncated、宿主不该自动重试、hint 指向 maxTokens', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('truncated-tool-args')
    try {
      const r = runCliCapture(cwd, home, ['run', '写一句话', '--trust', '--output-format', 'json'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `一般错误档（实际 ${r.status}）；stderr：${r.stderr.slice(-400)}`).toBe(1)
      const lines = r.stdout.replace(/\n+$/, '').split('\n').filter((l) => l !== '')
      expect(lines, `stdout 必须恰好一行 error（实得 ${lines.length} 行）`).toHaveLength(1)
      const 载荷 = JSON.parse(lines[0]!) as Record<string, unknown>
      expect(载荷.type).toBe('error')
      expect(载荷.code, 'issue #9：截断要独立成档，不能混进 model-output').toBe('truncated')
      expect(载荷.retryable, '同配置重跑还会在同一个位置截断 ⇒ 宿主不该自动重试').toBe(false)
      expect(String(载荷.detail), 'detail 要说清是被截断').toContain('截断')
      expect(r.stderr, '人话要给出路：调大输出上限').toContain('maxTokens')
    } finally {
      await mock.close()
    }
  }, 90_000)
})
