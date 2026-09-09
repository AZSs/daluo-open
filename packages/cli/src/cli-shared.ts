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

/** daluo 工作目录（cwd/.daluo——session 日志 + 项目记忆），确保存在。 */
export function daluoDirOf(cwd: string): string {
  const dir = join(cwd, '.daluo')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 会话日志目录（.daluo/sessions）。 */
export function sessionsDirOf(cwd: string): string {
  return join(cwd, '.daluo', 'sessions')
}

/** 生成新 session 的 logFile 路径（cwd/.daluo/sessions/s-<ts>.jsonl），确保目录存在。 */
export function makeNewSessionLogFile(cwd: string, ts: number): string {
  const sessionsDir = sessionsDirOf(cwd)
  mkdirSync(sessionsDir, { recursive: true })
  return join(sessionsDir, `s-${ts}.jsonl`)
}

/** 项目记忆文件路径（cwd/.daluo/memory.jsonl——跨会话共享的项目知识真相日志）。 */
export function projectMemoryFile(cwd: string): string {
  return join(daluoDirOf(cwd), 'memory.jsonl')
}
