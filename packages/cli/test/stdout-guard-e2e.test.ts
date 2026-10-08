import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * **stdout 卫生守卫的端到端判据**（spec/cli-stdout-guard.md）。
 *
 * 为什么必须是**真子进程**：守卫改的是「`process.stdout` 长什么样」——纯函数单测证明不了
 * `run.ts` 真的把它装上了、也证明不了它真的改了 stdout 的路由。更关键的是：**本仓自家的两条行
 * 本来就是 JSON**，所以「只测合法行能透传」的用例在**守卫根本没装**时也会绿
 * ⇒ 必须有一个**真的会往 stdout 写非 JSON 的消费方**，这就是 `fixtures/stdout-noise.cjs`
 * （`NODE_OPTIONS=--require` 预载，模拟"依赖库在运行期打日志"）。
 *
 * 起 mock LLM 与收 stdout/stderr 的姿势照抄 `structured-output-e2e.test.ts`（**分开**收那两路——
 * 本片判据的全部意义就在于分清它们）。
 */

const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')
const NOISE_FIXTURE = resolve(import.meta.dirname, 'fixtures', 'stdout-noise.cjs')
/** 噪声 fixture 打印的那行里唯一稳定的标识（前半段）。 */
const NOISE_MARK = '[daluo-vendor]'
const GUARD_MARK = '[stdout-guard]'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-stdout-guard-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 起 mock LLM（独立进程）；就绪由它 stdout 那行确定。 */
async function startMockLlm(mode: 'text' | 'tool'): Promise<{ port: number; close: () => Promise<void> }> {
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

/** 真起一次 `daluo <args…>`，**预载噪声 fixture**；env 白名单（别把本机的 DALUO_* 掺进来）。 */
function runCliWithNoise(cwd: string, home: string, args: string[], extraEnv: Record<string, string> = {}): Captured {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      NODE_OPTIONS: `--require=${NOISE_FIXTURE}`,
      ...extraEnv,
    },
    timeout: 60_000,
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

/** 会话日志（`.daluo/sessions/*.jsonl`）——`stream-json` 档要与它逐行对账。 */
async function readOnlySessionLog(cwd: string): Promise<string[]> {
  const dir = join(cwd, '.daluo', 'sessions')
  const files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl'))
  expect(files, `期望恰好 1 个会话日志，实得 ${files.length}：${files.join(', ')}`).toHaveLength(1)
  const text = await readFile(join(dir, files[0]!), 'utf8')
  return text.replace(/\n+$/, '').split('\n')
}

const LLM_ENV = (port: number): Record<string, string> => ({
  DALUO_LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
  DALUO_LLM_API_KEY: 'x',
  DALUO_LLM_MODEL: 'm',
})

describe('守卫在结构化档真的改了 stdout 的路由（真子进程 + 预载噪声）', () => {
  it('★ `--output-format json`：噪声不进 stdout（仍恰好一行 result），改道 stderr 且带标记', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('text')
    try {
      const r = runCliWithNoise(cwd, home, ['run', '写一句话', '--trust', '--output-format', 'json'], LLM_ENV(mock.port))
      expect(r.status, `正常收尾必须是 0（实际 ${r.status}）；stderr：${r.stderr.slice(-500)}`).toBe(0)

      // ★ stdout 仍纯净：恰好一行、从 result 对象开头、可解析
      expect(
        r.stdout.startsWith('{'),
        `stdout 必须以 result 对象开头（噪声若漏进 stdout 会出现在它前面）：${r.stdout.slice(0, 300)}`,
      ).toBe(true)
      const lines = r.stdout.replace(/\n+$/, '').split('\n')
      expect(lines, `stdout 必须恰好一行 JSON（实得 ${lines.length} 行）：${r.stdout.slice(0, 400)}`).toHaveLength(1)
      expect(JSON.parse(lines[0]!)).toMatchObject({ type: 'result', is_error: false })
      expect(r.stdout, '噪声不许出现在 stdout').not.toContain(NOISE_MARK)

      // ★ 被改道的那行在 stderr，且带标记（＝守卫真的动了它）
      expect(r.stderr, '被改道的噪声行应出现在 stderr').toContain(NOISE_MARK)
      expect(r.stderr, '被改道的行必须带 [stdout-guard] 标记').toContain(GUARD_MARK)
    } finally {
      await mock.close()
    }
  }, 90_000)

  it('★ `--output-format stream-json`：噪声不改道事件流 —— 事件行仍与日志逐行相同', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('text')
    try {
      const r = runCliWithNoise(cwd, home, ['run', '写一句话', '--trust', '--output-format', 'stream-json'], LLM_ENV(mock.port))
      expect(r.status, `正常收尾必须是 0（实际 ${r.status}）；stderr：${r.stderr.slice(-500)}`).toBe(0)

      const lines = r.stdout.replace(/\n+$/, '').split('\n')
      // 每行都必须是合法 JSON —— 用 `expect(...).not.toThrow()` 而**不是** `throw new Error`：
      // 后者在变异下会以普通异常现形，而本仓的「真红」标准要求 **`AssertionError`**
      // （崩出来的红 / 普通抛出都不算「判据抓住人」）。
      for (const [i, l] of lines.entries()) {
        expect(
          () => JSON.parse(l),
          `第 ${i + 1} 行不是合法 JSON（噪声漏进 stdout 了吗）：${l.slice(0, 200)}`,
        ).not.toThrow()
      }
      const parsed = lines.map((l) => JSON.parse(l) as Record<string, unknown>)
      const last = parsed.at(-1)!
      expect(last.type, '末行必须是 result').toBe('result')

      // ★ 核心不变式（G9-02 §3）在本片之后依旧成立：事件行 ≡ 日志的事件行（跳过首行版本头）
      const logLines = await readOnlySessionLog(cwd)
      expect(logLines[0]).toBe('{"$daluoFormat":1}')
      const streamEvents = lines.slice(0, -1)
      expect(streamEvents.length, '流里至少有 created/user/assistant 三条事件').toBeGreaterThanOrEqual(3)
      expect(streamEvents).toEqual(logLines.slice(1))

      expect(r.stderr, '噪声被改道到 stderr').toContain(NOISE_MARK)
      expect(r.stderr).toContain(GUARD_MARK)
    } finally {
      await mock.close()
    }
  }, 90_000)

  it('★ 阴性对照（`text` 档）：噪声**留在 stdout** —— 证明"拦住了"不是"本来就没有"', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('text')
    try {
      // 不带 `--output-format` ⇒ text 档 ⇒ 守卫不装
      const r = runCliWithNoise(cwd, home, ['run', '写一句话', '--trust'], LLM_ENV(mock.port))
      expect(r.status, `text 档正常收尾仍是 0（实际 ${r.status}）；stderr：${r.stderr.slice(-400)}`).toBe(0)
      expect(r.stdout, 'text 档下噪声应原样留在 stdout（说明 fixture 真的写得出来）').toContain(NOISE_MARK)
      expect(r.stdout, 'text 档没有守卫 ⇒ 不该有标记').not.toContain(GUARD_MARK)
      // 顺手钉住：text 档的人读输出仍在 stdout（老档没被顺手改掉）
      expect(r.stdout).toContain('干完了。')
    } finally {
      await mock.close()
    }
  }, 90_000)
})
