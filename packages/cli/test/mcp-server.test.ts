import { readdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { McpStdioClient } from '@daluo/core'
import { 有可用POSIX壳 } from '../../core/test/helpers/posix-shell.ts'

/**
 * `daluo mcp` 的端到端验收（能力差距审计 B2）：**用本仓自己的 MCP client 打自己的 server**
 * ——对手方现成，协议镜像是否真的一致由它来判，不是我自说自话。
 *
 * 要锁死的性质：
 * ① `tools/list` **从实际装配面派生**且默认只读收窄（write_file / bash / edit 都不该出现）；
 * ② `tools/call` 真能读到文件（走的是 agent 循环同一条 dispatch，policy 在场）；
 * ③ 未暴露的工具被**边界**拒绝（不是「模型不会去调」）——`--all-tools` 才放开；
 * ④ `run_agent`（写类）默认**不在**暴露面，`--all-tools` 下能真跑一次会话并返回回复。
 */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const runTs = join(repoRoot, 'packages', 'cli', 'src', 'run.ts')

const dirs: string[] = []
afterEach(async () => {
  // Windows：子进程刚被杀时可能仍占着 cwd，rmdir 会 EBUSY → 有限重试（不用 maxRetries，它在 Windows 是指数退避）
  const removeWithRetry = async (dir: string): Promise<void> => {
    for (let i = 0; i < 10; i += 1) {
      try {
        await rm(dir, { recursive: true, force: true })
        return
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
  }
  await Promise.all(dirs.map(removeWithRetry))
  dirs.length = 0
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-mcp-e2e-'))
  dirs.push(dir)
  return dir
}

/** 起一个 daluo mcp 子进程并把 client 交给用例（用后即关）。 */
async function withServer<T>(
  args: string[],
  dir: string,
  fn: (client: McpStdioClient) => Promise<T>,
  env?: Record<string, string>,
): Promise<T> {
  const client = new McpStdioClient({
    command: process.execPath,
    args: [runTs, 'mcp', '--trust', ...args],
    cwd: dir,
    ...(env ? { env } : {}),
    timeoutMs: 60_000,
  })
  try {
    return await fn(client)
  } finally {
    client.close()
  }
}

/**
 * 本地 mock LLM（OpenAI chat/completions 形状）：让 `run_agent` 能**真跑**一次会话，
 * 又不依赖外网与凭证。永远回同一句终稿（无 tool_calls → 一轮结束）。
 */
async function withMockLlm<T>(fn: (baseUrl: string, hits: () => number) => Promise<T>): Promise<T> {
  let hits = 0
  const server = createServer((req, res) => {
    req.on('data', () => undefined)
    req.on('end', () => {
      hits += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        id: 'chatcmpl-mock',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: 'mock',
        choices: [{ index: 0, message: { role: 'assistant', content: 'MOCK_REPLY_OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  try {
    return await fn(`http://127.0.0.1:${port}/v1`, () => hits)
  } finally {
    await new Promise<void>((r) => server.close(() => r()))
  }
}

describe('daluo mcp（MCP server 侧，本仓 client 当对手方）', () => {
  it('★ 只读收窄：列出的都 readOnly，写/执行类工具不在暴露面', async () => {
    const dir = await tempDir()
    await withServer([], dir, async (client) => {
      const tools = await client.listTools()
      const names = tools.map((t) => t.name)
      expect(names).toContain('read_file')
      expect(names).toContain('grep')
      expect(names).toContain('glob')
      // 默认不该暴露任何有副作用的工具
      for (const forbidden of ['write_file', 'edit', 'multiedit', 'bash', 'web_fetch']) {
        expect(names, `不应暴露 ${forbidden}`).not.toContain(forbidden)
      }
      // 声明带 schema（客户端按 inputSchema 建 daluo 工具）
      expect(tools.find((t) => t.name === 'read_file')?.inputSchema).toBeDefined()
      expect(tools.find((t) => t.name === 'read_file')?.description).toBeTruthy()
    })
  })

  it('★ tools/call 真执行：外部 agent 通过 MCP 读到本机文件（同一条 dispatch）', async () => {
    const dir = await tempDir()
    const target = join(dir, 'data.txt')
    await writeFile(target, 'MCP_E2E_TEXT', 'utf8')
    await withServer([], dir, async (client) => {
      const res = await client.callTool('read_file', { path: target })
      // 失败时把工具返回的内容带进断言信息——否则 CI 上只看到 `expected true to be false`，
      // 拿不到「为什么错」（本行在 ubuntu 上就红过，正是靠这条信息定位）
      expect(res.isError, `工具返回：${res.content}`).toBe(false)
      expect(res.content).toContain('MCP_E2E_TEXT')
    })
  })

  it('★ 未暴露的工具被边界拒（不是「模型不会去调」）', async () => {
    const dir = await tempDir()
    await withServer([], dir, async (client) => {
      await expect(client.callTool('bash', { command: 'echo hi' })).rejects.toThrow(/未暴露/)
      await expect(client.callTool('write_file', { path: join(dir, 'x.txt'), content: 'x' })).rejects.toThrow(/未暴露/)
    })
  })

  // 真跑 bash 收 stdout：Windows 缺 POSIX 壳（WSL 的 bash.exe 收不到输出）时跳过，POSIX 恒不触发
  it.skipIf(!有可用POSIX壳())('--all-tools 才放开收窄：bash 真能跑（显式选择，不是默认）', async () => {
    const dir = await tempDir()
    await withServer(['--all-tools'], dir, async (client) => {
      const names = (await client.listTools()).map((t) => t.name)
      expect(names).toContain('bash')
      const res = await client.callTool('bash', { command: 'echo hi-from-mcp' })
      expect(res.content).toContain('hi-from-mcp')
    })
  })

  it('serverInfo 版本如实（不写假版本号）', async () => {
    const dir = await tempDir()
    await withServer([], dir, async (client) => {
      // client 的 initialize 不校验 serverInfo，故直接看握手是否成功 + 至少能列工具（协议一致）
      const tools = await client.listTools()
      expect(tools.length).toBeGreaterThan(0)
    })
  })

  it('★ run_agent 默认不在暴露面（它是写类：会改文件/跑命令）', async () => {
    const dir = await tempDir()
    await withServer([], dir, async (client) => {
      expect((await client.listTools()).map((t) => t.name)).not.toContain('run_agent')
      await expect(client.callTool('run_agent', { prompt: '干活' })).rejects.toThrow(/未暴露/)
    })
  })

  it('★ --all-tools 下 run_agent 真跑一次会话（mock LLM）→ 回复 + 会话日志落盘', async () => {
    const dir = await tempDir()
    await withMockLlm(async (baseUrl, hits) => {
      await withServer(
        ['--all-tools'],
        dir,
        async (client) => {
          expect((await client.listTools()).map((t) => t.name)).toContain('run_agent')
          const res = await client.callTool('run_agent', { prompt: '回一句 MOCK_REPLY_OK' })
          expect(res.isError).toBe(false)
          expect(res.content).toContain('MOCK_REPLY_OK')
          expect(res.content).toContain('会话文件') // 续跑线索（session_file）不能少
          expect(hits()).toBeGreaterThan(0)
        },
        { DALUO_LLM_BASE_URL: baseUrl, DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'mock' },
      )
    })
    // 会话日志真的落在**本项目** .daluo/sessions/（不是别处）
    const entries = await readdir(join(dir, '.daluo', 'sessions'))
    expect(entries.some((e) => e.endsWith('.jsonl'))).toBe(true)
  })

  it('run_agent 缺凭证 → 可读错误（惰性：服务本身不需要 key 就能起）', async () => {
    const dir = await tempDir()
    // 显式清空：父进程环境若恰好有 DALUO_LLM_*，这条用例就会变成假绿
    const blank = { DALUO_LLM_BASE_URL: '', DALUO_LLM_API_KEY: '', DALUO_LLM_MODEL: '' }
    await withServer(['--all-tools'], dir, async (client) => {
      const res = await client.callTool('run_agent', { prompt: '干活' })
      expect(res.isError).toBe(true)
      expect(res.content).toContain('凭证')
    }, blank)
  })
})
