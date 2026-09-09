/** CLI 共享 helper（run/chat 共用）：极简 .env 读取 + session 目录构造。 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 从 .env 读配置（极简 dotenv——core 不依赖 dotenv 包）。 */
export function loadDotEnv(file: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(file)) return out
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/)
    if (m && m[1] !== undefined && m[2] !== undefined) out[m[1]] = m[2]
  }
  return out
}

/** 生成新 session 的 logFile 路径（cwd/.daluo/sessions/s-<ts>.jsonl），确保目录存在。 */
export function makeNewSessionLogFile(cwd: string, ts: number): string {
  const sessionsDir = join(cwd, '.daluo', 'sessions')
  mkdirSync(sessionsDir, { recursive: true })
  return join(sessionsDir, `s-${ts}.jsonl`)
}

/** 项目记忆文件路径（cwd/.daluo/memory.jsonl——跨会话共享的项目知识真相日志），确保目录存在。 */
export function projectMemoryFile(cwd: string): string {
  const daluoDir = join(cwd, '.daluo')
  mkdirSync(daluoDir, { recursive: true })
  return join(daluoDir, 'memory.jsonl')
}
