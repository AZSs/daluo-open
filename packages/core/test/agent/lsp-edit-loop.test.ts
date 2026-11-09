import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { createDiagnosticsProbeFromManager } from '@daluo/lsp'
import { applyPostExecuteDiag } from '../../src/plugin/post-edit-diag.ts'
import { LspServerManager } from '@daluo/lsp'
import { editTool, readFileTool, writeFileTool } from '../../src/agent/tools/index.ts'
import { DEMO_LSP_SERVER } from '@daluo/lsp/test/demo-server.ts'

/** write/edit 后置诊断 E2E 闭环（spec/c3-lsp.md 演进）：真 demo LSP server + 真 probe + mock LLM——
 *  write 含错文件 → tool/result 带诊断块；edit 修复后 → 诊断清空（块消失）→ 空 → '' 语义。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-lspedit-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant', content: r.content ?? null,
          ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

async function outputOf(logFile: string, toolCallId: string): Promise<unknown> {
  const log = await EventLog.restore(logFile)
  const e = log.snapshot().find((x) => x.type === 'tool/result' && x.toolCallId === toolCallId)
  return e?.type === 'tool/result' ? e.output : undefined
}

describe('write/edit 后置诊断 E2E（真 demo LSP server）', () => {
  it('write 含 BROKEN → result 带诊断块；edit 修复 → 诊断清空块消失', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-lsp.cjs')
    await writeFile(server, DEMO_LSP_SERVER, 'utf8')
    const file = join(dir, 'target.ts')
    const manager = new LspServerManager([{ command: process.execPath, args: [server], extensions: ['.ts'] }])
    const probe = createDiagnosticsProbeFromManager(manager, { timeoutMs: 5000 })
    // mock LLM：r1 新建含 BROKEN 文件 → r2 edit 修复 → r3 收尾
    const llm = sequencedLlm([
      { toolCalls: [call('call_w', 'write_file', { path: file, content: 'const BROKEN = 1;\n' })] },
      { toolCalls: [call('call_e', 'edit', { path: file, old_string: 'BROKEN', new_string: 'OK' })] },
      { content: '写完并修复' },
    ])
    const decision = new Context()
    applyPostExecuteDiag(decision, probe)
    const logFile = join(dir, 's.jsonl')
    try {
      const result = await new AgentRunner().run({
        prompt: '创建 target.ts 含 BROKEN，然后修复它',
        sessionId: 's1', logFile, llm, decision,
        tools: [writeFileTool, editTool, readFileTool],

      })
      expect(result.reply).toContain('修复')

      // write 的 tool/result：编辑成功 + 诊断块（error: demo syntax broken）
      const writeOut = await outputOf(logFile, 'call_w')
      expect(String(writeOut)).toContain(`已写入 ${file}`)
      expect(String(writeOut)).toContain('<lsp-diagnostics')
      expect(String(writeOut)).toContain('demo syntax broken')

      // edit 修复后的 tool/result：内容无 BROKEN → server 推空 → 块为空 → output 仅「已替换」（不加塞）
      const editOut = await outputOf(logFile, 'call_e')
      expect(String(editOut)).toContain('已替换 1 处')
      expect(String(editOut)).not.toContain('<lsp-diagnostics')
      expect(String(editOut)).not.toContain('error')

      // 文件确实被修复（磁盘真写）
      await expect(readFile(file, 'utf8')).resolves.toBe('const OK = 1;\n')
    } finally {
      await manager.close()
      await decision.fiber.dispose()
    }
  }, 15000)
})
