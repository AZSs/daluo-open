import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * `daluo run --workflow <流程名>` 的端到端判据（spec/workflow.md 演进「流程注册表」的 CLI 入口）。
 *
 * 这一片的全部价值在**两件事**上，都必须用真子进程钉：
 * ①**没有模型回合**——主控不发请求（mock LLM 收到的请求数 = node 数，而不是 node 数 + 1）；
 * ②**日志形状**——会话日志里是编排轨迹（`workflow/start` → `workflow/end`），**没有** `message/user`
 *   （直跑不存在「用户说了句什么」）。
 * 另三条是输入错误的退出码（缺值 / 与 prompt 互斥 / 名字未注册）——都属于「不许静默降级」。
 *
 * 起 mock LLM 的姿势照抄 `persona-e2e.test.ts`（`fixtures/mock-llm.mjs`，独立进程 + `MOCK_LLM_RECORD`）。
 */

const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-cli-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

async function startMockLlm(record: string): Promise<{ port: number; close: () => Promise<void> }> {
  const script = resolve(import.meta.dirname, 'fixtures', 'mock-llm.mjs')
  const child: ChildProcess = spawn(process.execPath, [script, 'text'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, MOCK_LLM_RECORD: record },
  })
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

/** 真起一次 `daluo <args…>`（env 白名单 + 隔离 HOME，同 persona-e2e）。 */
function runCliCapture(cwd: string, home: string, args: string[], extraEnv: Record<string, string> = {}): Captured {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home, ...extraEnv },
    timeout: 60_000,
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

/** 在临时项目里预置一条注册流程（直接写事件行——注册表的读侧就是「读 JSONL + fold」）。 */
async function 预置流程(cwd: string, name: string, task = 'say hi'): Promise<void> {
  await mkdir(join(cwd, '.daluo'), { recursive: true })
  const line = JSON.stringify({
    type: 'workflow-def/defined',
    definition: { name, nodes: [{ id: 'a', task }], dependsOn: {} },
  })
  await writeFile(join(cwd, '.daluo', 'workflows.jsonl'), `${line}\n`, 'utf8')
}

/** 读本次唯一的会话日志（直跑也落一份，路径在 stdout 的「日志: …」行）。 */
async function 会话日志(cwd: string): Promise<string> {
  const dir = join(cwd, '.daluo', 'sessions')
  const files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl'))
  expect(files.length, `应恰好一份会话日志，实得 ${files.join(',')}`).toBe(1)
  return join(dir, files[0]!)
}

describe('daluo run --workflow <流程名>：直跑注册流程（无模型回合）', () => {
  it('★ 真跑：日志里是编排轨迹（workflow/start→end）、没有 message/user；主控发起 0 次请求', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    await 预置流程(cwd, 'demo')
    const recordFile = join(cwd, 'requests.jsonl')
    const mock = await startMockLlm(recordFile)
    try {
      const r = runCliCapture(cwd, home, ['run', '--workflow', 'demo', '--trust'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      // node 正常完成 ⇒ 成功路径 exit 0；stdout 是 node 汇总（与模型自己调工具时同一份回显）
      expect(r.status, `stderr=${r.stderr}`).toBe(0)
      expect(r.stdout).toContain('✓ a [completed]')
      const 事件 = (await readFile(await 会话日志(cwd), 'utf8'))
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { type?: string })
        .filter((e) => e.type !== undefined)
      const types = 事件.map((e) => e.type!)
      expect(types, '编排轨迹要进日志').toContain('workflow/start')
      expect(types, '编排收尾要进日志').toContain('workflow/end')
      expect(types, '直跑没有模型回合 ⇒ 不该有 message/user').not.toContain('message/user')
      expect(types, '也不该有主控的 assistant 消息').not.toContain('message/assistant')
      // 主控不发请求：mock 收到的请求数 = node 数（1），不是 1 + 主控那一轮
      const 请求 = (await readFile(recordFile, 'utf8')).trim().split('\n').filter((l) => l !== '')
      expect(请求.length, '只有 node 的子会话发请求').toBe(1)
    } finally {
      await mock.close()
    }
  })

  it('流程名未注册 ⇒ 输入错误 42（装配期就报，不建会话、不去问模型）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliCapture(cwd, home, ['run', '--workflow', 'ghost', '--trust'], {
      DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_MODEL: 'm',
    })
    expect(r.status).toBe(42)
    expect(r.stderr).toContain('未注册')
  })

  it('--workflow 与 prompt 互斥 ⇒ 42（不猜也不静默丢一个）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    await 预置流程(cwd, 'demo')
    const r = runCliCapture(cwd, home, ['run', '你好', '--workflow', 'demo', '--trust'], {
      DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_MODEL: 'm',
    })
    expect(r.status).toBe(42)
    expect(r.stderr).toContain('互斥')
  })

  it('--workflow 缺值 ⇒ 42', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliCapture(cwd, home, ['run', '--workflow', '--trust'], {
      DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_MODEL: 'm',
    })
    expect(r.status).toBe(42)
    expect(r.stderr).toContain('--workflow')
  })
})
