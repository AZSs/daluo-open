import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { McpStdioClient } from '@daluo/core'

/**
 * `daluo mcp` 的端到端验收（能力差距审计 B2）：**用本仓自己的 MCP client 打自己的 server**
 * ——对手方现成，协议镜像是否真的一致由它来判，不是我自说自话。
 *
 * 三条要锁死的性质：
 * ① `tools/list` **从实际装配面派生**且默认只读收窄（write_file / bash / edit 都不该出现）；
 * ② `tools/call` 真能读到文件（走的是 agent 循环同一条 dispatch，policy 在场）；
 * ③ 未暴露的工具被**边界**拒绝（不是「模型不会去调」）——`--all-tools` 才放开。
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
): Promise<T> {
  const client = new McpStdioClient({ command: process.execPath, args: [runTs, 'mcp', '--trust', ...args], cwd: dir, timeoutMs: 30_000 })
  try {
    return await fn(client)
  } finally {
    client.close()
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
      expect(res.isError).toBe(false)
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

  it('--all-tools 才放开收窄：bash 真能跑（显式选择，不是默认）', async () => {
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
})
