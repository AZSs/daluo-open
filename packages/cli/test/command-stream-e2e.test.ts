import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../../core/test/helpers/posix-shell.ts'

/**
 * 命令输出回显的**端到端**判据（`G2-44`，spec/command-stream.md 呈现侧）。
 *
 * 为什么必须真子进程：这条功能的全部价值在「**进程的两个流出什么**」上 —— `--stream` 档要把
 * 命令增量刷到 **stderr**（stdout 留给 reply 与结构化数据），而 `run.ts` 里那段订阅是不是
 * 真的接上了，纯函数证明不了（`G9-03` 的老教训：分类器有单测，而退出码从没被真进程钉过）。
 */

const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cmdecho-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 起 mock LLM（独立进程；`spawnSync` 会阻塞本进程事件循环，所以它必须在外面）。 */
async function startMockLlm(mode: string): Promise<{ port: number; close: () => Promise<void> }> {
  const script = resolve(import.meta.dirname, 'fixtures', 'mock-llm.mjs')
  const child: ChildProcess = spawn(process.execPath, [script, mode], { stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolvePort, rejectPort) => {
    let buf = ''
    const timer = setTimeout(() => rejectPort(new Error(`mock-llm(${mode}) 没在 10s 内就绪：${buf}`)), 10_000)
    child.stdout!.on('data', (c: Buffer) => {
      buf += c.toString()
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(buf)
      if (m) { clearTimeout(timer); resolvePort(Number(m[1])) }
    })
    child.on('exit', (code) => rejectPort(new Error(`mock-llm(${mode}) 提前退出：code=${code}`)))
  })
  return {
    port,
    close: () => new Promise<void>((r) => { child.once('exit', () => r()); child.kill() }),
  }
}

function runCli(cwd: string, home: string, args: string[], port: number): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      DALUO_LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_MODEL: 'm',
    },
    timeout: 60_000,
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

describe.skipIf(!有可用POSIX壳()) ('命令输出回显（G2-44）', () => {
  it('★ `--stream`：命令的增量刷到 **stderr**（stdout 仍是 reply），且这一轮正常收尾', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('tool-then-text')
    try {
      const r = runCli(cwd, home, ['run', '跑一条命令', '--trust', '--stream'], mock.port)
      expect(r.status, `正常收尾（实际 ${r.status}）：${r.stderr.slice(-400)}`).toBe(0)
      // 只认**运行时才知道**的那一行（`命令输出-<pid>-尾`）：命令摘要里那串是 `$(echo 命令输出)-$$-尾`，
      // 分开得清，这条判据才不是「摘要里恰好有这几个字」
      const 真回显 = /命令输出-\d+-尾/u
      expect(r.stderr, `命令输出真回显到 stderr：${r.stderr.slice(-300)}`).toMatch(真回显)
      expect(r.stdout, 'stdout 只承载 reply（命令输出不许混进去）').not.toMatch(真回显)
      expect(r.stdout).toContain('干完了')
    } finally { await mock.close() }
  }, 90_000)

  it('★ 缺省档（不带 `--stream`）：命令照跑，但**不往外刷**过程（负控：别让回显变成默认噪音）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMockLlm('tool-then-text')
    try {
      const r = runCli(cwd, home, ['run', '跑一条命令', '--trust'], mock.port)
      expect(r.status, '缺省档同样正常收尾').toBe(0)
      expect(r.stderr, '不订阅就不刷命令输出（只有命令摘要那行，没有真输出）').not.toMatch(/命令输出-\d+-尾/u)
      expect(r.stdout).toContain('干完了')
    } finally { await mock.close() }
  }, 90_000)
})
