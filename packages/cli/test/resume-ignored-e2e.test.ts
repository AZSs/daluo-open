import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * **续跑遇到「比代码新且可跳过」的条目 ⇒ 用户真的看得到**（`spec/session-lifecycle.md` 演进「续跑的一致性
 * 自检」，`G3-19`）——**真子进程**、真 `daluo run --resume`、真 mock LLM。
 *
 * 为什么非要有这一条：`runner.ts` 接上 `onIgnored` 只证明「信号到了接缝」（`core/test/agent/
 * resume-consistency.test.ts` 那 4 条），**不证明 CLI 真的把它说出来了**——`entry-wiring.test.ts` 的引用门
 * 也只证明「文件里出现了 `onIgnored` 这个词」。三者的关系是互补：这一条量的是**最终一句话**。
 *
 * 为什么这里**不需要**真 provider：`G3-19` 的判据落在「续跑入口把日志里那条不认识的条目说给使用者」，
 * 与模型说什么无关 ⇒ 用仓库既有的脚本化 mock（`fixtures/mock-llm.mjs`，独立进程）。
 * **踩过的坑（沿用 `exit-code-e2e.test.ts` 的教训）**：mock 必须在**独立进程**——`spawnSync` 会阻塞本进程
 * 事件循环，mock 若在本进程里就永远应答不了（表现为被 timeout 杀掉、而 mock 侧「收到 0 个请求」）。
 */

const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-resume-e2e-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 起 mock LLM（独立进程）；就绪由它 stdout 那行确定，不用 sleep 猜。 */
async function startMockLlm(): Promise<{ port: number; close: () => Promise<void> }> {
  const script = resolve(import.meta.dirname, 'fixtures', 'mock-llm.mjs')
  const child: ChildProcess = spawn(process.execPath, [script, 'text'], { stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolvePort, rejectPort) => {
    let buf = ''
    const timer = setTimeout(() => rejectPort(new Error(`mock-llm 没在 10s 内就绪：${buf}`)), 10_000)
    child.stdout!.on('data', (c: Buffer) => {
      buf += c.toString()
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(buf)
      if (m) {
        clearTimeout(timer)
        resolvePort(Number(m[1]))
      }
    })
    child.on('exit', (code) => rejectPort(new Error(`mock-llm 提前退出：code=${code}`)))
  })
  return { port, close: () => new Promise<void>((r) => { child.once('exit', () => r()); child.kill() }) }
}

const ISO = '2026-10-13T00:00:00.000Z'
function logText(sessionId: string): string {
  return [
    '{"$daluoFormat":1}',
    JSON.stringify({ sessionId, seq: 1, ts: ISO, type: 'session/created' }),
    JSON.stringify({ sessionId, seq: 2, ts: ISO, type: 'message/user', content: '第一问' }),
    // 第 4 行（1-based，含版本头行）：**更新的 harness** 写的、且声明了「可安全跳过」——旧版必须出声地跳过它。
    JSON.stringify({ sessionId, seq: 3, ts: ISO, type: 'telemetry/heartbeat', beat: 7, ignorable: true }),
    '',
  ].join('\n')
}

describe('续跑遇到「比代码新且可跳过」的条目 ⇒ CLI 出声（真子进程）', () => {
  it('★ daluo run --resume：stderr 说清「跳过了一条本版本不认识的事件」，且照常跑完（exit 0）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const sessionId = 's-resume-e2e'
    const sessionsDir = join(cwd, '.daluo', 'sessions')
    await mkdir(sessionsDir, { recursive: true })
    await writeFile(join(sessionsDir, `${sessionId}.jsonl`), logText(sessionId), 'utf8')

    const mock = await startMockLlm()
    try {
      const r = spawnSync(process.execPath, [CLI, 'run', '第二问', '--resume', `${sessionId}.jsonl`, '--trust'], {
        cwd,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: home,
          DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
          DALUO_LLM_API_KEY: 'x',
          DALUO_LLM_MODEL: 'm',
        },
        timeout: 60_000,
      })
      const stderr = r.stderr ?? ''
      // ① 说出了「哪一条、在哪一行、为什么」——不是一句含糊的「有东西被跳过」
      expect(stderr, `stderr 没提被跳过的事件：${stderr.slice(-400)}`).toContain('本版本不认识的事件')
      expect(stderr).toContain('telemetry/heartbeat')
      expect(stderr).toContain('第 4 行')
      // ② 这只是**告知**，不是失败：会话照常续跑完
      expect(r.status, `应当照常跑完；stderr：${stderr.slice(-400)}`).toBe(0)
    } finally {
      await mock.close()
    }
  }, 90_000)
})
