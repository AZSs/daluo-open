import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../../core/test/helpers/posix-shell.ts'

/**
 * **run 收尾后进程不被后台任务吊住**（GitHub issue #48，`spec/bash-background.md` 决策 8）。
 *
 * 真机形状：模型 `bash run_in_background` 起一条长命令 ⇒ run 正常收尾（结果已打、日志已落）——
 * 但后台子进程是 `detached: true` 起的**活 libuv 句柄**，只要它还在，事件循环就不空 ⇒
 * 进程一直等到那条命令自然结束。实测（issue 正文 / `postmortem/logs/0011-issue48-probe-before.json`）：
 * `duration_ms=118` 的 run **墙钟 60388ms**（尾巴 60270ms = 后台 `sleep 60` 的剩余寿命）。
 *
 * 这条判据量的是**产品自报时长与进程寿命的关系**（宿主看到的就是墙钟，issue 的建议 4）：
 * - 修前：墙钟 ≈ 后台命令剩余时长（60s）⇒ 下面「`duration_ms` + 10s」的门当场红；
 * - 修后：墙钟 = `duration_ms` + 收尾开销，秒级。
 *
 * 覆盖两条真机路径：①`bash run_in_background`；②**前台超时自动转后台**（`G2-18`）—— issue 正文里
 * 那条真机证据走的正是 ②（`timeout 120 python …`）。两条的收尾都在**同一个 `children` 表**里，
 * 但「转后台」是 `adopt()` 接管的 child（不是自己 spawn 的），所以要用它自己的判据钉一遍。
 *
 * 同时钉住另外两件事（否则「退出快」可以靠「把尾巴变成孤儿」换到）：
 * ① 后台进程**真被终止**（用命令自己写下的 pid 验，而不是只看状态字段）；
 * ② 结构化输出把「收尾时还在跑几个」外化给宿主（`background_tasks_pending`；**没有就不出现**）。
 *
 * `skipIf(!有可用POSIX壳())`：这条要一条真能用的 POSIX 壳（spawn `sleep` 并收到 pid 文件），
 * 条件是机器能力而不是被测行为（理由见 `helpers/posix-shell.ts` 文件头；盲区登记表已认领该形态）。
 */

const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-bg-exit-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 起 mock LLM——**独立进程**（理由见 `exit-code-e2e.test.ts` 文件头：spawnSync 会阻塞本进程事件循环）。 */
async function startMockLlm(mode: string, env: Record<string, string>): Promise<{ port: number; close: () => Promise<void> }> {
  const script = resolve(import.meta.dirname, 'fixtures', 'mock-llm.mjs')
  const child: ChildProcess = spawn(process.execPath, [script, mode], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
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
  return { port, close: () => new Promise<void>((r) => { child.once('exit', () => r()); child.kill() }) }
}

interface 实测 {
  status: number | null
  stdout: string
  stderr: string
  /** 从 spawn 到进程退出（**墙钟**——宿主看到的就是这个数，不是 `duration_ms`）。 */
  墙钟ms: number
}

/**
 * 真起一次 `daluo run`（**异步**：要量「进程什么时候退出」，`spawnSync` 只能量到返回，量不出尾巴）。
 * env 白名单 + HOME 指临时目录：`DALUO_LLM_*` / 用户级配置都不许掺进来（同 `exit-code-e2e.test.ts`）。
 */
async function runCli(cwd: string, port: number, timeoutMs = 90_000): Promise<实测> {
  const 起点 = Date.now()
  const child = spawn(process.execPath, [CLI, 'run', '起个后台任务', '--trust', '--output-format', 'json'], {
    cwd,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: cwd,
      DALUO_LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_MODEL: 'm',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout!.on('data', (c: Buffer) => { stdout += c.toString() })
  child.stderr!.on('data', (c: Buffer) => { stderr += c.toString() })
  const status = await new Promise<number | null>((res, rej) => {
    const 定时 = setTimeout(() => {
      child.kill('SIGKILL')
      rej(new Error(`daluo run 在 ${timeoutMs}ms 内没退出（被后台任务吊住？）\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }, timeoutMs)
    child.once('exit', (code) => {
      clearTimeout(定时)
      res(code)
    })
  })
  return { status, stdout, stderr, 墙钟ms: Date.now() - 起点 }
}

/** 从结构化 stdout 里取那一行 `result`（`json` 档 stdout 恰好一行；这里容忍 stream-json 的形态）。 */
function 取result(stdout: string): Record<string, unknown> | undefined {
  for (const line of stdout.split('\n')) {
    if (line.trim() === '') continue
    try {
      const o = JSON.parse(line) as Record<string, unknown>
      if (o.type === 'result') return o
    } catch {
      /* 非 JSON 行：`text` 档或调试行，跳过 */
    }
  }
  return undefined
}

/** 等 pid 文件出现并读出 pid（命令可能在 spawn 之后才写到盘；最多等 3s，读不到就抛——不猜）。 */
async function 读pid(pidFile: string): Promise<number> {
  for (let i = 0; i < 30; i += 1) {
    try {
      const pid = Number((await readFile(pidFile, 'utf8')).trim())
      if (Number.isInteger(pid) && pid > 0) return pid
    } catch {
      /* 还没写 */
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`后台命令没把 pid 写进 ${pidFile}（3s）`)
}

/** 这个 pid 还活着吗（signal 0 只探测）。 */
const 活着 = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('run 收尾后的进程寿命（issue #48）', () => {
  it.skipIf(!有可用POSIX壳())('★ 后台任务不再决定进程寿命：收尾后秒级退出，且真把它终止了（不是留成孤儿）', async () => {
    const dir = await tempDir()
    const pidFile = join(dir, 'bg.pid')
    // sleep 60 足够长：修前「墙钟 ≥ 60s」与修后「秒级」拉开一个数量级
    const mock = await startMockLlm('tool-background', { MOCK_LLM_BG_PID_FILE: pidFile, MOCK_LLM_SLEEP_S: '60' })
    try {
      const r = await runCli(dir, mock.port)
      const result = 取result(r.stdout)
      expect(r.status, `退出码应为 0；stderr:\n${r.stderr}`).toBe(0)
      expect(result, `stdout 应有 result 一行；stdout:\n${r.stdout}`).toBeDefined()
      // ① 主判据（issue 建议 4）：`duration_ms + 秒级` —— 不是后台命令的剩余寿命（修前 ≈60s）
      const 允许 = (result!.duration_ms as number) + 10_000
      expect(r.墙钟ms, `墙钟 ${r.墙钟ms}ms 超过 duration_ms(${result!.duration_ms}) + 10s：run 收尾后还在等后台任务`)
        .toBeLessThan(允许)
      // ② 宿主可见的尾巴读数：收尾时仍有 1 个在跑（**跑了才有**，见下一条负控）
      expect(result!.background_tasks_pending, '收尾时在跑的后台任务数要外化给宿主').toBe(1)
      // ③ 「退出快」不许靠把尾巴变成孤儿换：后台进程必须真没了
      const pid = await 读pid(pidFile)
      let 等 = 0
      // 窗口 15s（原 5s）：全量 vitest 并行 + 嵌套真进程时，shutdown/信号投递会被 load 拉长；
      // 本机单跑/仅 cli 套件一直是 <1s。这里放宽的是**等待窗口**，判据（最终必须死）不变。
      while (活着(pid) && 等 < 150) {
        await new Promise((r) => setTimeout(r, 100))
        等 += 1
      }
      expect(活着(pid), `后台进程 ${pid} 活过了 run —— 那只是把「吊住进程」换成「留成孤儿」`).toBe(false)
    } finally {
      await mock.close()
    }
  }, 120_000)

  it.skipIf(!有可用POSIX壳())('★ 前台超时**自动转后台**（`G2-18`）同一条纪律：收尾后同样秒级退出并终止它', async () => {
    const dir = await tempDir()
    const pidFile = join(dir, 'bg.pid')
    // issue 真机证据走的就是这条：前台命令跑超过 timeout ⇒ 交给后台接管（adopt，不是自己 spawn 的 child）
    const mock = await startMockLlm('tool-background', {
      MOCK_LLM_BG_PID_FILE: pidFile,
      MOCK_LLM_SLEEP_S: '60',
      MOCK_LLM_BG_TIMEOUT_MS: '500',
      MOCK_LLM_BG_CWD: dir,
    })
    try {
      const r = await runCli(dir, mock.port)
      const result = 取result(r.stdout)
      expect(r.status, `stderr:\n${r.stderr}`).toBe(0)
      expect(result, `stdout 应有 result 一行；stdout:\n${r.stdout}`).toBeDefined()
      const 允许 = (result!.duration_ms as number) + 10_000
      expect(r.墙钟ms, `墙钟 ${r.墙钟ms}ms 超过 duration_ms(${result!.duration_ms}) + 10s`).toBeLessThan(允许)
      expect(result!.background_tasks_pending, '转后台那条也要外化尾巴读数').toBe(1)
      const pid = await 读pid(pidFile)
      let 等 = 0
      while (活着(pid) && 等 < 150) {
        await new Promise((r) => setTimeout(r, 100))
        等 += 1
      }
      expect(活着(pid), `转后台的进程 ${pid} 活过了 run`).toBe(false)
    } finally {
      await mock.close()
    }
  }, 120_000)

  it.skipIf(!有可用POSIX壳())('没有后台任务 ⇒ `background_tasks_pending` 整块不出现（不写 0、不编造）', async () => {
    const dir = await tempDir()
    const mock = await startMockLlm('text', {})
    try {
      const r = await runCli(dir, mock.port)
      const result = 取result(r.stdout)
      expect(r.status, `stderr:\n${r.stderr}`).toBe(0)
      expect(result).toBeDefined()
      expect('background_tasks_pending' in result!, '没有尾巴时这个字段没有信息量（同 budget_ms 的口径）').toBe(false)
    } finally {
      await mock.close()
    }
  }, 60_000)
})
