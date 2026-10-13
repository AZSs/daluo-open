import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * `daluo run --debug`，**真子进程**（`G8-09`，`spec/b1-cli.md` 演进节）。
 *
 * 纯函数判据在 `debug-channel.test.ts`；这里只钉**接线与通道卫生**两条：
 * ① 诊断行真的出现在 **stderr**；② **stdout 一个 `[debug]` 都没有**（非交互路径的输出契约不被污染）。
 * 以及阴性对照：不带 `--debug` ⇒ 一行都没有（证明「拦住了」不是「本来就没有」）。
 */

const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-debug-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 起 mock LLM——**独立进程**（理由见 `exit-code-e2e.test.ts` 顶部：`spawnSync` 会阻塞本进程事件循环）。 */
async function startMockLlm(mode: 'text'): Promise<{ base: string; close: () => Promise<void> }> {
  const script = resolve(import.meta.dirname, 'fixtures', 'mock-llm.mjs')
  const child: ChildProcess = spawn(process.execPath, [script, mode], { stdio: ['ignore', 'pipe', 'pipe'] })
  const base = await new Promise<string>((res, rej) => {
    let buf = ''
    const timer = setTimeout(() => rej(new Error(`mock-llm 没在 10s 内就绪：${buf}`)), 10_000)
    child.stdout!.on('data', (c: Buffer) => {
      buf += c.toString()
      const m = /http:\/\/127\.0\.0\.1:\d+\/v1/.exec(buf)
      if (m) { clearTimeout(timer); res(m[0]) }
    })
    child.on('exit', (code) => rej(new Error(`mock-llm 提前退出：code=${code}`)))
  })
  return { base, close: () => new Promise<void>((r) => { child.once('exit', () => r()); child.kill() }) }
}

/** 真起一次 `daluo run`；**stdout 与 stderr 分开收**（本判据量的是通道卫生）。 */
function runCli(cwd: string, home: string, env: Record<string, string>, extraArgs: string[] = []): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [CLI, 'run', '写一句话', '--trust', ...extraArgs], {
    cwd,
    encoding: 'utf8',
    // env 白名单（不透传本进程的 DALUO_*；HOME 指到临时目录）——理由同 exit-code-e2e.test.ts
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, ...env },
    timeout: 60_000,
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

describe('daluo run --debug', () => {
  it('★ 诊断行只在 stderr（stdout 干净）；不带 --debug ⇒ 一行都没有', async () => {
    const mock = await startMockLlm('text')
    try {
      const env = { DALUO_LLM_API_KEY: 'k', DALUO_LLM_BASE_URL: mock.base, DALUO_LLM_MODEL: 'm-1' }

      const 带 = runCli(await tempDir(), await tempDir(), env, ['--debug'])
      expect(带.status).toBe(0)
      expect(带.stderr, '末轮 assistant 的模型与计数应出现在 stderr').toContain('[debug]')
      expect(带.stderr).toContain('m-1')
      expect(带.stderr).toMatch(/prompt 5/)
      expect(带.stdout, '调试通道不许污染 stdout').not.toContain('[debug]')

      const 不带 = runCli(await tempDir(), await tempDir(), env)
      expect(不带.status).toBe(0)
      expect(不带.stderr, '阴性对照：不要求调试就该一声不响').not.toContain('[debug]')
    } finally {
      await mock.close()
    }
  })
})
