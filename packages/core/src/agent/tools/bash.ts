/** bash 工具（spec/tools.md + sandbox.md）：execFile('/bin/bash', ['-c', cmd])，非 shell 字符串拼接。
 *  sandbox 可选：给定 workspace 且 darwin → sandbox-exec 黑名单（禁写破坏面+禁网）。失败 → error result。 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { writeFile, unlink } from 'node:fs/promises'
import type { Tool } from '../tool.ts'
import { buildSandboxProfile, sandboxProfilePath, isDarwin } from './sandbox.ts'
import { BASH } from './names.ts'

const execFileAsync = promisify(execFile)

/** 默认超时 30s。 */
const DEFAULT_TIMEOUT_MS = 30_000

/** 输出最大字符（回炉护栏：防长构建/长日志刷爆 LLM 上下文；完整输出可重定向到文件再 read）。 */
export const MAX_BASH_OUTPUT_CHARS = 200_000

/** 截断超长输出（保留头 + 尾部提示重定向到文件）。 */
function capOutput(text: string): string {
  if (text.length <= MAX_BASH_OUTPUT_CHARS) return text
  return (
    text.slice(0, MAX_BASH_OUTPUT_CHARS) +
    `\n…[输出超长截断：共 ${text.length} 字符，仅保留前 ${MAX_BASH_OUTPUT_CHARS}。如需完整输出，把命令改为重定向到文件（如 > out.log）再 read_file。]`
  )
}

/** 沙箱选项（装配方注入，非 LLM 填——不在 parameters schema 里暴露给 LLM）。 */
interface BashSandboxInput {
  sandbox?: { workspace?: string }
}

export const bashTool: Tool = {
  name: BASH,
  description: '在本地 shell 执行命令，返回 stdout/stderr/exit code。命令真实执行。cwd 指定执行目录（默认进程 cwd）。',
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
    // command 由 dispatch 层 schema 校验保证（tools.md 校验收敛，run 不重复 typeof）
    const command = input.command as string
    const timeoutMs =
      typeof input.timeoutMs === 'number' && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_TIMEOUT_MS
    const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined
    const sandboxWs = (input as unknown as BashSandboxInput).sandbox?.workspace
    const useSandbox = typeof sandboxWs === 'string' && sandboxWs.length > 0 && isDarwin()

    let profilePath: string | undefined
    try {
      let execPath = '/bin/bash'
      const execArgs = ['-c', command]
      if (useSandbox) {
        // macOS sandbox-exec：写 seatbelt 黑名单 profile 再执行（spec/sandbox.md）
        profilePath = sandboxProfilePath(sandboxWs!)
        await writeFile(profilePath, buildSandboxProfile(sandboxWs!), 'utf8')
        execPath = '/usr/bin/sandbox-exec'
        execArgs.unshift('-f', profilePath, '/bin/bash')
      }
      const { stdout, stderr } = await execFileAsync(execPath, execArgs, {
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024 * 10, // 10MB
        ...(cwd ? { cwd } : {}),
      })
      const output = [stdout.trim(), stderr ? `[stderr]\n${stderr.trim()}` : '']
        .filter(Boolean)
        .join('\n')
      return { kind: 'success', output: capOutput(output || '(无输出)') }
    } catch (error) {
      const e = error as { stderr?: string; code?: number | string; killed?: boolean }
      const detail = [
        e.stderr ? e.stderr.trim() : '',
        e.code !== undefined ? `exit code: ${e.code}` : '',
        e.killed ? 'killed (timeout)' : '',
      ].filter(Boolean).join(' | ')
      return { kind: 'error', message: capOutput(detail || (error instanceof Error ? error.message : String(error))) }
    } finally {
      if (profilePath) await unlink(profilePath).catch(() => {}) // 清理临时 profile
    }
  },
}

