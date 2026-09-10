/**
 * JSONL 事件日志存储层 v1（spec: spec/jsonl-store.md）。
 * 三原则①的落盘侧：append-only JSONL 是唯一事件日志。
 * 纯文件读写：事件 ↔ JSONL 文件，不管理 session 目录/不 mkdir/不写批。
 */
import { open, readFile } from 'node:fs/promises'

import { SessionEvent } from '../event/schema.ts'
import type { SessionEvent as SessionEventType } from '../event/schema.ts'

/** 当前 JSONL 文件格式版本。 */
export const DALUO_FORMAT_VERSION = 1

/** 版本头行（首行）：{ "$daluoFormat": N }，非事件。 */
function versionHeader(): string {
  return JSON.stringify({ $daluoFormat: DALUO_FORMAT_VERSION }) + '\n'
}

/** 试解析首行为版本头；非版本头返回 undefined。导出供 memory 存储层复用（同一格式版本契约）。 */
export function parseVersionHeader(line: string): number | undefined {
  try {
    const raw = JSON.parse(line) as { $daluoFormat?: unknown }
    if (typeof raw.$daluoFormat === 'number') return raw.$daluoFormat
  } catch {
    // 非 JSON，不是版本头
  }
  return undefined
}

/** 把事件序列化成一行 JSONL（末尾带换行）。 */
export function serializeEvent(event: SessionEventType): string {
  return JSON.stringify(event) + '\n'
}

/** 追加一个事件到 JSONL 文件末尾（append-only + fsync；空文件先写版本头；写失败回滚到写前）。 */
export async function appendEvent(file: string, event: SessionEventType): Promise<void> {
  const handle = await open(file, 'a')
  const before = await handle.stat()
  let success = false
  try {
    // 以 open 后 size===0 判「首次写入」而非预 stat：即使上次回滚留了 0 字节空文件，
    // 本次 append 也会补写版本头（避免 0 字节文件永久无头）。
    if (before.size === 0) await handle.write(versionHeader())
    await handle.write(serializeEvent(event))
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

/** 从 JSONL 文件重放全部事件（逐行 zod 校验；残行/损坏行/超版本 → throw；ENOENT → []）。 */
export async function loadEvents(file: string): Promise<SessionEventType[]> {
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
          `session log "${file}" has format version ${headerVersion}, but this build supports up to ${DALUO_FORMAT_VERSION} — 需升级以读取该文件`,
        )
      }
      // v1 无迁移（恒等于 DALUO_FORMAT_VERSION），仅跳过头行；迁移属后续 compaction 模块。
      startIdx = 1
    }
  }

  const events: SessionEventType[] = []
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]
    if (line === undefined || line.trim() === '') continue
    try {
      const raw = JSON.parse(line) as Record<string, unknown>
      events.push(SessionEvent.parse(raw))
    } catch (error) {
      throw new Error(
        `corrupt session log at ${file}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return events
}
