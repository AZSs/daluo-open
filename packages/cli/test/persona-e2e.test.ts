import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * **人格入口的端到端判据**（`spec/system-prompt.md` 决策 9）：
 * `--persona <file>` 的全部价值在「**真子进程发出的 system 首段长什么样**」上——
 * `persona-core-system.test.ts` 那层证明的是组装函数与 runner 透传，
 * 证明不了 CLI 真的把文件读进来、也没证明 flag 层真的把 `--persona` 的值接住（缺值不许静默吞掉）。
 *
 * 起 mock LLM 的姿势照抄 `structured-output-e2e.test.ts`（`fixtures/mock-llm.mjs`，独立进程 +
 * `MOCK_LLM_RECORD` 落每次请求体）；缺值/文件不存在/空文件三条用**真进程的退出码**钉住。
 */

const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-persona-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 起 mock LLM（独立进程）；就绪由它 stdout 那行确定。 */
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

/** 真起一次 `daluo <args…>`。env 白名单（别把本机的 DALUO_* 掺进来）+ 隔离 HOME。
 *
 * Windows 上 `os.homedir()` 读 `USERPROFILE` 而不是 `HOME`——两个都指到隔离目录，
 * 否则「用户级设置」会读**真实**的 `~/.config/daluo/settings.json`（默认人格测试会因此静默失效）。 */
function runCliCapture(cwd: string, home: string, args: string[], extraEnv: Record<string, string> = {}): Captured {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home, ...extraEnv },
    timeout: 60_000,
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

const PERSONA = '你是大罗的「机器人助手」人格：自称小罗，回答极简，不主动改代码。'

describe('--persona <file>：真子进程把文件读成 system 首段', () => {
  it('★ run --persona：mock LLM 收到的 system 首段 = 人格文本，缺省「编程 agent」身份被替换', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const personaFile = join(cwd, 'robot.md')
    await writeFile(personaFile, `${PERSONA}\n`, 'utf8')
    const recordFile = join(cwd, 'requests.jsonl')
    const mock = await startMockLlm(recordFile)
    try {
      const r = runCliCapture(cwd, home, ['run', '你好', '--trust', '--persona', personaFile], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `run 应 exit 0；stderr=${r.stderr}`).toBe(0)
      const lines = (await readFile(recordFile, 'utf8')).trim().split('\n')
      expect(lines.length, '至少要有一条请求').toBeGreaterThan(0)
      const first = JSON.parse(lines[0]!) as { body: { messages: Array<{ role: string; content: string }> } }
      const system = first.body.messages.find((m) => m.role === 'system')
      expect(system?.content.startsWith(PERSONA), `system 首段应是人格文本，实得开头：${system?.content.slice(0, 120)}`).toBe(true)
      expect(system?.content).not.toContain('你是 daluo（大罗）编程 agent')
    } finally {
      await mock.close()
    }
  })

  it('缺值（`--persona` 后没跟值）⇒ 输入错误 42，不静默开新会话', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliCapture(cwd, home, ['run', '你好', '--trust', '--persona'], {
      DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_MODEL: 'm',
    })
    expect(r.status).toBe(42)
    expect(r.stderr).toContain('--persona')
  })

  it('文件不存在 ⇒ 输入错误 42（不是「静默退回编程 agent 身份」）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = runCliCapture(cwd, home, ['run', '你好', '--trust', '--persona', 'no-such.md'], {
      DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_MODEL: 'm',
    })
    expect(r.status).toBe(42)
    expect(r.stderr).toContain('--persona 文件不存在')
  })

  it('空文件 ⇒ 输入错误 42（空人格等于让模型丢掉身份）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const empty = join(cwd, 'empty.md')
    await writeFile(empty, '  \n\n', 'utf8')
    const r = runCliCapture(cwd, home, ['run', '你好', '--trust', '--persona', empty], {
      DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_MODEL: 'm',
    })
    expect(r.status).toBe(42)
    expect(r.stderr).toContain('--persona 文件为空')
  })
})

/**
 * **默认人格文件**（`spec/settings.md` 演进「默认人格文件」+ `spec/system-prompt.md` 决策 9）：
 * 装法是「设置里配 `agent.personaFile`，`--persona` 按次覆盖」。这里钉住三件 users 能感知的事：
 * ①不传 flag 也生效；②flag 覆盖设置；③设置的路径坏了同样 fail loud（不静默退回缺省身份）。
 */
describe('默认人格文件（settings `agent.personaFile`）：不传 --persona 也生效，--persona 覆盖', () => {
  async function writeSettings(home: string, values: Record<string, unknown>): Promise<void> {
    const dir = join(home, '.config', 'daluo')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ version: 1, values }), 'utf8')
  }

  function firstRequest(recordFile: string): Promise<{ body: { messages: Array<{ role: string; content: string }> } }> {
    return readFile(recordFile, 'utf8').then((text) => JSON.parse(text.trim().split('\n')[0]!) as {
      body: { messages: Array<{ role: string; content: string }> }
    })
  }

  it('★ 设置里配 agent.personaFile：run 不带 --persona，system 首段 = 该人格文件', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const personaFile = join(cwd, 'robot.md')
    await writeFile(personaFile, `${PERSONA}\n`, 'utf8')
    await writeSettings(home, { 'agent.personaFile': personaFile })
    const recordFile = join(cwd, 'requests.jsonl')
    const mock = await startMockLlm(recordFile)
    try {
      const r = runCliCapture(cwd, home, ['run', '你好', '--trust'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `run 应 exit 0；stderr=${r.stderr}`).toBe(0)
      const first = await firstRequest(recordFile)
      const system = first.body.messages.find((m) => m.role === 'system')
      expect(system?.content.startsWith(PERSONA), `system 首段应是设置里的人格，实得开头：${system?.content.slice(0, 120)}`).toBe(true)
      expect(system?.content).not.toContain('你是 daluo（大罗）编程 agent')
    } finally {
      await mock.close()
    }
  })

  it('★ --persona 覆盖设置里的默认人格', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 默认 = join(cwd, 'default.md')
    await writeFile(默认, '你是默认人格，回答要长。\n', 'utf8')
    const 覆盖 = join(cwd, 'override.md')
    await writeFile(覆盖, '你是覆盖人格，回答极短。\n', 'utf8')
    await writeSettings(home, { 'agent.personaFile': 默认 })
    const recordFile = join(cwd, 'requests.jsonl')
    const mock = await startMockLlm(recordFile)
    try {
      const r = runCliCapture(cwd, home, ['run', '你好', '--trust', '--persona', 覆盖], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `run 应 exit 0；stderr=${r.stderr}`).toBe(0)
      const first = await firstRequest(recordFile)
      const system = first.body.messages.find((m) => m.role === 'system')
      expect(system?.content.startsWith('你是覆盖人格')).toBe(true)
      expect(system?.content).not.toContain('你是默认人格')
    } finally {
      await mock.close()
    }
  })

  it('设置里的默认人格文件不存在 ⇒ 输入错误 42（不静默退回编程 agent）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    await writeSettings(home, { 'agent.personaFile': join(cwd, 'no-such.md') })
    const r = runCliCapture(cwd, home, ['run', '你好', '--trust'], {
      DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      DALUO_LLM_API_KEY: 'x',
      DALUO_LLM_MODEL: 'm',
    })
    expect(r.status).toBe(42)
    expect(r.stderr).toContain('--persona 文件不存在')
  })
})
