/**
 * 事件日志的 JSONL 落盘/读取原语（**同一 IO 纪律的单一来源**）。
 *
 * 为什么存在：会话日志、记忆日志、工作区注册表是**三种独立的真相日志**（各自的 schema 与 fold 分离），
 * 但「首行版本头 + append-only + fsync + 写失败回滚不留半行 + torn tail 隔离（append 前补尾换行）」与
 * 「读侧：ENOENT → 空、超版本 fail loud、损坏行 throw、末行物理残行容忍丢弃」这两段纪律是同一套。
 * 此前记忆日志自带一份私有拷贝，其注释自述
 * 「memory 事件 schema 独立故 IO 独立」——**schema 独立是对的，IO 纪律不该各自一份**：
 * 错误文案 / fsync / 回滚任何一处漂移都是难查的静默 bug（同一模式的第三处出现时就该抽，本文件即此）。
 */
import { mkdir, open, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { DALUO_FORMAT_VERSION, parseVersionHeader } from './jsonl.ts'
import type { TornTailInfo } from './jsonl.ts'

/** JSONL 首行版本头（空文件 append 时自动写）。 */
export function versionHeaderLine(): string {
  return JSON.stringify({ $daluoFormat: DALUO_FORMAT_VERSION }) + '\n'
}

/** append 一行 JSONL（空文件先写版本头；fsync 后返回；写失败回滚到写前大小，不留半行）。
 * 父目录缺失自愈：open 遇 ENOENT 则补建目录重试（同 session 存储层——见 jsonl.ts openForAppend）。
 * torn tail 隔离（与 jsonl.ts appendEvent 同纪律）：末字节非换行（上次崩溃留的残行）先补一个换行，
 * 否则新行与残行拼成一行——新事件被写坏（既非合法残行也非合法事件，且是静默的）。 */
export async function appendEventLine(file: string, line: string): Promise<void> {
  let handle
  try {
    // 'a+' 而非 'a'：要读末字节判断残行（纯 'a' 句柄在 Windows 上读会抛）
    handle = await open(file, 'a+')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    await mkdir(dirname(file), { recursive: true })
    handle = await open(file, 'a+')
  }
  const before = await handle.stat()
  let success = false
  try {
    if (before.size === 0) await handle.write(versionHeaderLine())
    else {
      const lastByte = Buffer.alloc(1)
      await handle.read(lastByte, 0, 1, before.size - 1)
      if (lastByte[0] !== 0x0a) await handle.write('\n')
    }
    await handle.write(line)
    await handle.sync()
    success = true
  } finally {
    if (!success) {
      try {
        await handle.truncate(before.size)
      } catch {
        // 回滚失败时仍把原始写错误抛给调用方。
      }
    }
    await handle.close()
  }
}

export interface LoadEventLinesOptions {
  /** 错误文案里的日志种类（如 `memory` / `workspace`）——损坏或超版本要指得出是哪份日志。 */
  label: string
  /**
   * 末行 torn tail（进程被强杀/断电写一半）→ 丢弃容忍，缺省 **true**——与 jsonl.ts loadEvents 同纪律
   * （此前一律 throw 会让整个日志弃档）。容忍范围**严格限定**：仅「最后一个有内容的行」且
   * **JSON 解析失败**（=物理写一半）且前面已有成功解析的事件（崩溃锚点）；
   * 中间行损坏、或末行 JSON 合法但 schema 非法（=逻辑脏数据）→ 仍 fail loud。
   */
  tolerateTornTail?: boolean
  /** 截断发生时的回调（供上层提示/记录——不静默吞）。 */
  onTruncated?: (info: TornTailInfo) => void
}

/** 读全部事件行（版本头剥离 + 宽容空行 + 超版本 fail loud；ENOENT → []；损坏行 → throw）。 */
export async function loadEventLines<T>(
  file: string,
  parse: (raw: Record<string, unknown>) => T,
  options: LoadEventLinesOptions,
): Promise<T[]> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const lines = text.split('\n')
  let startIdx = 0
  const firstLine = lines[0]
  if (firstLine !== undefined) {
    const headerVersion = parseVersionHeader(firstLine)
    if (headerVersion !== undefined) {
      if (headerVersion > DALUO_FORMAT_VERSION) {
        throw new Error(
          `${options.label} log "${file}" has format version ${headerVersion}, but this build supports up to ${DALUO_FORMAT_VERSION} — 需升级以读取该文件`,
        )
      }
      startIdx = 1
    }
  }
  // 最后一个「有内容」的行索引（torn tail 只可能出现在这里；末尾空行不算）。
  let lastContentIdx = -1
  for (let i = lines.length - 1; i >= startIdx; i--) {
    const l = lines[i]
    if (l !== undefined && l.trim() !== '') {
      lastContentIdx = i
      break
    }
  }
  const tolerate = options.tolerateTornTail ?? true
  const events: T[] = []
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]
    if (line === undefined || line.trim() === '') continue
    let raw: Record<string, unknown>
    try {
      raw = JSON.parse(line) as Record<string, unknown>
    } catch (error) {
      // JSON 解析失败 = 物理写一半。仅**末行**且**前面已有成功解析的事件**（崩溃锚点）才容忍——
      // 崩溃残行必然追加在完整日志之后；整个文件都不是 JSON（如 `not-json`）是真损坏，必须暴露。
      if (tolerate && i === lastContentIdx && events.length > 0) {
        options.onTruncated?.({
          file,
          line: i + 1,
          reason: error instanceof Error ? error.message : String(error),
        })
        break // 截断至此（其后不可能有完整事件）
      }
      throw new Error(`corrupt ${options.label} log at ${file}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      events.push(parse(raw))
    } catch (error) {
      // JSON 合法但 schema 非法 = 逻辑脏数据（非崩溃残行）——末行也不容忍，必须暴露。
      throw new Error(`corrupt ${options.label} log at ${file}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return events
}
