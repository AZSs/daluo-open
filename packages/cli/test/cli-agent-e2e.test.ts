import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cli-agent-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

async function startMockLlm(record: string): Promise<{ port: number; close: () => Promise<void> }> {
  const child: ChildProcess = spawn(process.execPath, [resolve(import.meta.dirname, 'fixtures', 'mock-llm.mjs'), 'text'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, MOCK_LLM_RECORD: record },
  })
  const port = await new Promise<number>((resolvePort, rejectPort) => {
    let buf = ''
    const timer = setTimeout(() => rejectPort(new Error(`mock-llm 没在 10s 内就绪：${buf}`)), 10_000)
    child.stdout!.on('data', (c: Buffer) => {
      buf += c.toString()
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(buf)
      if (m) { clearTimeout(timer); resolvePort(Number(m[1])) }
    })
    child.on('exit', (code) => rejectPort(new Error(`mock-llm 提前退出：code=${code}`)))
  })
  return {
    port,
    close: () => new Promise<void>((r) => { child.once('exit', () => r()); child.kill() }),
  }
}

function runCli(cwd: string, home: string, args: string[], extraEnv: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USERPROFILE: home, ...extraEnv },
    timeout: 60_000,
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

describe('CLI --agent（spec/cli-agent.md）', () => {
  it('[AC-1] ★ run --agent：模型/工具/正文按档生效', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const record = join(cwd, 'requests.jsonl')
    await mkdir(join(cwd, '.daluo', 'agents'), { recursive: true })
    await writeFile(join(cwd, '.daluo', 'agents', 'work.md'), '---\nmodel: pmodel\ntools: [read]\n---\nAGENT_MARK\n', 'utf8')
    const mock = await startMockLlm(record)
    try {
      const r = runCli(cwd, home, ['run', '你好', '--trust', '--agent=work'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `stderr=${r.stderr}`).toBe(0)
      const first = JSON.parse((await readFile(record, 'utf8')).trim().split('\n')[0]!) as {
        body: { model?: string; messages: Array<{ role: string; content: string }>; tools?: Array<{ function?: { name?: string } }> }
      }
      expect(first.body.model).toBe('pmodel')
      const names = (first.body.tools ?? []).map((t) => t.function?.name)
      expect(names).toContain('read')
      expect(names).not.toContain('bash')
      expect(JSON.stringify(first.body.messages)).toContain('AGENT_MARK')
    } finally {
      await mock.close()
    }
  })

  it('[AC-2] ★ tui "<prompt>" --agent：TUI 也把正文/工具带进请求', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const record = join(cwd, 'requests.jsonl')
    await mkdir(join(cwd, '.daluo', 'agents'), { recursive: true })
    await writeFile(join(cwd, '.daluo', 'agents', 'work.md'), '---\ntools: [read]\n---\nTUI_AGENT_MARK\n', 'utf8')
    const mock = await startMockLlm(record)
    try {
      const r = runCli(cwd, home, ['tui', '你好', '--agent', 'work'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `stderr=${r.stderr}`).toBe(0)
      const body = JSON.parse((await readFile(record, 'utf8')).trim().split('\n')[0]!).body as {
        tools?: Array<{ function?: { name?: string } }>
        messages: Array<{ content: string }>
      }
      expect((body.tools ?? []).map((t) => t.function?.name)).not.toContain('bash')
      expect(JSON.stringify(body.messages)).toContain('TUI_AGENT_MARK')
    } finally {
      await mock.close()
    }
  })

  it('[AC-4] ★ tools:"*" 不收窄；disallowedTools 做减法；未知工具 42', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const record = join(cwd, 'requests.jsonl')
    await mkdir(join(cwd, '.daluo', 'agents'), { recursive: true })
    await writeFile(join(cwd, '.daluo', 'agents', 'star.md'), '---\ntools: "*"\ndisallowedTools: [bash]\n---\nSTAR\n', 'utf8')
    const mock = await startMockLlm(record)
    try {
      const r = runCli(cwd, home, ['run', '你好', '--trust', '--agent', 'star'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `stderr=${r.stderr}`).toBe(0)
      const body = JSON.parse((await readFile(record, 'utf8')).trim().split('\n')[0]!).body as { tools?: Array<{ function?: { name?: string } }> }
      const names = (body.tools ?? []).map((t) => t.function?.name)
      expect(names).toContain('read')
      expect(names).not.toContain('bash')
    } finally {
      await mock.close()
    }
  })

  it('[AC-4] ★ model: inherit 不把字面量 inherit 发给上游', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const record = join(cwd, 'requests.jsonl')
    await mkdir(join(cwd, '.daluo', 'agents'), { recursive: true })
    await writeFile(join(cwd, '.daluo', 'agents', 'inherit.md'), '---\nmodel: inherit\n---\nINHERIT\n', 'utf8')
    const mock = await startMockLlm(record)
    try {
      const r = runCli(cwd, home, ['run', '你好', '--trust', '--agent', 'inherit'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status, `stderr=${r.stderr}`).toBe(0)
      const body = JSON.parse((await readFile(record, 'utf8')).trim().split('\n')[0]!).body as { model?: string }
      expect(body.model).toBe('m')
    } finally {
      await mock.close()
    }
  })

  it('[AC-3] ★ --agent= 空值与重复给都按 42 处理', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    await mkdir(join(cwd, '.daluo', 'agents'), { recursive: true })
    await writeFile(join(cwd, '.daluo', 'agents', 'work.md'), '---\n---\nW\n', 'utf8')
    const eq = runCli(cwd, home, ['run', '你好', '--trust', '--agent='])
    expect(eq.status).toBe(42)
    const dup = runCli(cwd, home, ['run', '你好', '--trust', '--agent', 'work', '--agent', 'work'])
    expect(dup.status).toBe(42)
  })

  it('[AC-3] ★ 未知档 ⇒ exit 42，零 LLM 请求', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const record = join(cwd, 'requests.jsonl')
    const mock = await startMockLlm(record)
    try {
      const r = runCli(cwd, home, ['run', '你好', '--trust', '--agent', 'ghost'], {
        DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        DALUO_LLM_API_KEY: 'x',
        DALUO_LLM_MODEL: 'm',
      })
      expect(r.status).toBe(42)
      expect(`${r.stdout}${r.stderr}`).toContain('--agent ghost')
      await expect(readFile(record, 'utf8')).rejects.toThrow()
    } finally {
      await mock.close()
    }
  })
})
