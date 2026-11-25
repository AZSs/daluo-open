/**
 * **会话日志抢救读**（2026-11-25，`daluo log --salvage`）。
 *
 * 为什么单独一个入口而不是给 `loadEventsDetailed` 加一个「跳过坏行」开关：那个函数是**真相读入口**
 * （`EventLog.restore` / replay / usage 都走它），它的契约是「中间行坏了必须 fail loud，不许静默重构
 * 一个错的会话」。给它加一个开关，等于让所有调用方都能一键关掉完整性——那正是校验和存在的意义。
 * 所以：**真相读保持不变**，另给一条**只读、显式、带报告**的抢救通道，且它**绝不写盘**。
 *
 * 现场（2026-11-25）：本机 144 份会话里 15 份校验和不匹配（一次批量拷贝留下的），`daluo log` 直接
 * 报错、`--repairs` 也帮不上——用户既看不到内容，也查不出原因。这个模块回答「哪些行坏了、坏在哪、
 * 其余内容是什么」。
 *
 * 规则与 `loadEventsDetailed` **逐条对齐**（版本头 / 行级校验和 / schema / 未知 ignorable / seq），
 * 唯一差别：任何一行出问题都**记进 `skipped` 并继续**，由调用方把「跳过了几行、为什么」原样说给用户。
 */
import { readFile } from 'node:fs/promises'

import { SessionEvent, SESSION_EVENT_TYPES, type SessionEvent as SessionEventType } from '../event/schema.ts'
import { 读会话文本, 是压缩会话 } from '../compress.ts'
import {
  DALUO_FORMAT_VERSION,
  parseVersionHeader,
  requireRecord,
  stripBOM,
  verifyEventChecksum,
} from './jsonl-lines.ts'

/** 被跳过的一行：**绝对行号**（1 基，含版本头）+ 原因（人话）。 */
export interface SkippedLine {
  line: number
  reason: string
}

export interface SalvageResult {
  events: SessionEventType[]
  /** 跳过的行（按文件顺序）；空数组 = 整文件干净。 */
  skipped: SkippedLine[]
  /** 版本头声明（缺省 = 无版本头的老日志）。 */
  version?: number
}

/** 读一份可能损坏的会话日志：**坏行跳过、不抛**（除 ENOENT → 空结果）。**只读，不改文件。** */
export async function readEventsSalvage(file: string): Promise<SalvageResult> {
  let text: string
  try {
    // 压缩件与真相读同一口径（`G3-42`）：解压后按行走。
    text = stripBOM(await (是压缩会话(file) ? 读会话文本(file) : readFile(file, 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { events: [], skipped: [] }
    throw error
  }
  const lines = text.split('\n')
  const events: SessionEventType[] = []
  const skipped: SkippedLine[] = []
  let version: number | undefined
  let start = 0
  const first = lines[0]
  if (first !== undefined) {
    const v = parseVersionHeader(first)
    if (v !== undefined) {
      version = v
      start = 1
      if (v > DALUO_FORMAT_VERSION) {
        // 版本比代码新：整份都读不了（不是某一行坏）——如实回一个 skip 而不是假装读完。
        return { events: [], skipped: [{ line: 1, reason: `格式版本 ${v} 高于本版本支持的 ${DALUO_FORMAT_VERSION}（需升级）` }], ...(version === undefined ? {} : { version }) }
      }
    }
  }
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!
    if (line.trim() === '') continue
    let raw: Record<string, unknown>
    try {
      raw = requireRecord(JSON.parse(line), 'not an object')
    } catch (error) {
      skipped.push({ line: i + 1, reason: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}` })
      continue
    }
    try {
      verifyEventChecksum(raw, file, i + 1)
    } catch (error) {
      skipped.push({ line: i + 1, reason: error instanceof Error ? error.message.replace(/^corrupt session log at [^:]+:\d+: /, '') : String(error) })
      continue
    }
    const rawType = raw['type']
    if (typeof rawType === 'string' && !SESSION_EVENT_TYPES.has(rawType)) {
      if (raw['ignorable'] === true) {
        skipped.push({ line: i + 1, reason: `本版本不认识的事件类型 ${JSON.stringify(rawType)}（可跳过）` })
        continue
      }
      skipped.push({ line: i + 1, reason: `本版本不认识的事件类型 ${JSON.stringify(rawType)} 且未标 ignorable（需升级）` })
      continue
    }
    try {
      events.push(SessionEvent.parse(raw))
    } catch (error) {
      skipped.push({ line: i + 1, reason: `schema 校验失败：${error instanceof Error ? error.message : String(error)}` })
    }
  }
  return { events, skipped, ...(version === undefined ? {} : { version }) }
}
