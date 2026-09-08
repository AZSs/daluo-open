/** bash 工具（spec/tools.md）：execFile('/bin/bash', ['-c', cmd])，非 shell 字符串拼接。失败 → error result。 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Tool } from '../tool.ts'

const execFileAsync = promisify(execFile)

/** 默认超时 30s。 */
const DEFAULT_TIMEOUT_MS = 30_000

export const bashTool: Tool = {
  name: 'bash',
  description: '在本地 shell 执行命令，返回 stdout/stderr/exit code。命令真实执行（v1 不沙箱）。cwd 指定执行目录（默认进程 cwd）。',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '要执行的 shell 命令' },
      timeoutMs: { type: 'number', description: '超时毫秒（默认 30000）', minimum: 100 },
      cwd: { type: 'string', description: '执行目录（默认进程 cwd；policy 可注入工作目录）' },
    },
    required: ['command'],
  },
  async run(input) {
    const command = typeof input.command === 'string' ? input.command : ''
    if (!command) return { kind: 'error', message: 'bash: 缺少 command 参数' }
    const timeoutMs =
      typeof input.timeoutMs === 'number' && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_TIMEOUT_MS
    const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined
    try {
      const { stdout, stderr } = await execFileAsync('/bin/bash', ['-c', command], {
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024 * 10, // 10MB
        ...(cwd ? { cwd } : {}),
      })
      const output = [stdout.trim(), stderr ? `[stderr]\n${stderr.trim()}` : '']
        .filter(Boolean)
        .join('\n')
      return { kind: 'success', output: output || '(无输出)' }
    } catch (error) {
      const e = error as { stderr?: string; code?: number | string; killed?: boolean }
      const detail = [
        e.stderr ? e.stderr.trim() : '',
        e.code !== undefined ? `exit code: ${e.code}` : '',
        e.killed ? 'killed (timeout)' : '',
      ].filter(Boolean).join(' | ')
      return { kind: 'error', message: detail || (error instanceof Error ? error.message : String(error)) }
    }
  },
}
