/**
 * session_read 工具（`P0-5`，spec/session-search.md 演进「可寻址回查」）：**按 seq 读回会话原文**。
 *
 * 为什么需要：压缩（`compaction/summary`）与分级回收（`compaction/prune`）会让模型**看不到**原文，
 * 而摘要/裁剪标记只能说「原文还在日志里」——没有**可执行**的读回手段，那句话就是空承诺
 * （`summary-mark.ts` 此前对「用 session_search 找回」的措辞也过头了：检索面不含 tool result）。
 * 本工具补最后一跳：`session_search` 命中给出 `file#seq`，这里按**同一个 seq** 把那条事件原样取回。
 *
 * **安全边界（构造注入，不暴露路径给 LLM）**：会话目录由装配方给（`sessionsDirOf(cwd)`）；
 * `session` 参数只收**文件名**（拒绝 `/`、`\`、`..`），因此模型不能借它任意读文件。
 * 缺省 = **本会话**（runner 注册时注入 `currentFile` 闭包；`daluo tools` / MCP 这类无会话上下文
 * 的装配没有它 ⇒ 显式传 `session` 才行）。
 *
 * **只读派生**：不写日志、不改投影；读到的是 JSONL 里的**原始事件行**（同一份真相）。
 *
 * **分页**：一次最多 200 条事件 / 用户给的字符预算（缺省 12000、上限 16000）；超了在尾部给出
 * 「还有 #x–#y，用 from_seq 继续」——不静默截断。
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Tool } from '../tool.ts'
import { SESSION_READ, SESSION_SEARCH } from './names.ts'
import { loadEvents } from '../../session/storage/jsonl.ts'
import { 是会话日志名 } from '../../session/compress.ts'
import type { SessionEvent } from '../../session/event/schema.ts'

/** 一次最多取多少条事件（防「#1–#9999」把结果预算和内存一起打爆）。 */
export const SESSION_READ_MAX_EVENTS = 200
/** 单次结果字符预算的缺省值 / 上限（用户可调但夹在区间内）。 */
export const SESSION_READ_DEFAULT_CHARS = 12_000
export const SESSION_READ_MAX_CHARS = 16_000

export interface SessionReadToolOptions {
  /** 缺省会话（本会话）：只给 runner 这类**手里真有会话**的装配方注入。 */
  currentFile?: () => string | undefined
}

/** 把一条事件渲染成一行（JSON 单行，键序与落盘一致 ⇒ 原文可逐字复现）。 */
function renderEvent(e: SessionEvent): string {
  return `#${e.seq} ${JSON.stringify(e)}`
}

export function createSessionReadTool(sessionsDir: string, opts: SessionReadToolOptions = {}): Tool {
  return {
    name: SESSION_READ,
    readOnly: true,
    description:
      '按 seq 读回会话日志的**原始事件**（只读）。用途：压缩/裁剪后摘要里只剩「原文还在日志里」——'
      + `先用 ${SESSION_SEARCH} 按关键词命中拿到 file#seq，再用本工具按那个 seq 读回原文；`
      + '不给 session 时读**当前会话**。分页：from_seq/to_seq（一次最多 200 条），超预算会给出续读的起点。',
    parameters: {
      type: 'object',
      properties: {
        session: { type: 'string', description: '会话日志文件名（如 s-1795.jsonl；缺省 = 当前会话）' },
        from_seq: { type: 'number', description: '起始 seq（含；从 1 开始）', minimum: 1 },
        to_seq: { type: 'number', description: '结束 seq（含；缺省 = from_seq + 一步分页）', minimum: 1 },
        max_chars: {
          type: 'number',
          description: `本次最多返回多少字符（缺省 ${SESSION_READ_DEFAULT_CHARS}，上限 ${SESSION_READ_MAX_CHARS}）`,
          minimum: 500,
        },
      },
      required: ['from_seq'],
    },
    maxResultSizeChars: 20_000,
    async run(input) {
      const from = typeof input.from_seq === 'number' && Number.isInteger(input.from_seq) && input.from_seq >= 1 ? input.from_seq : undefined
      if (from === undefined) return { kind: 'error', message: `${SESSION_READ}: from_seq 须为 ≥1 的整数` }
      /**
       * **`to_seq` 缺省要走「一步分页」，不是「只读一条」**（`U-23`，2026-11-27 批测抓到的 P1）。
       *
       * 参数说明写着「缺省 = from_seq + 一步分页」（`:56`），而实现原来是 `: from` ——
       * 于是 `session_read({session, from_seq: 1})` **只回 #1**；更糟的是「续读点」只在
       * `[from, to]` 区间内计算（`:140`）⇒ **连「续读用 from_seq=2」都不给**。
       * 模型照说明省略 `to_seq`，拿到一条事件、没有下一步 —— 它只能猜。
       * 现在：缺省读到「一步分页」的边界（上限 `SESSION_READ_MAX_EVENTS`），续读点自然落在区间外判定里。
       */
      const toRaw = typeof input.to_seq === 'number' && Number.isInteger(input.to_seq) && input.to_seq >= 1
        ? input.to_seq
        : from + SESSION_READ_MAX_EVENTS - 1
      if (toRaw < from) return { kind: 'error', message: `${SESSION_READ}: to_seq（${toRaw}）不能小于 from_seq（${from}）` }
      const budgetRaw = typeof input.max_chars === 'number' && Number.isFinite(input.max_chars) ? Math.floor(input.max_chars) : SESSION_READ_DEFAULT_CHARS
      const budget = Math.min(SESSION_READ_MAX_CHARS, Math.max(500, budgetRaw))

      // —— 会话文件解析（只认文件名；目录由构造注入）——
      let file: string
      if (typeof input.session === 'string' && input.session.trim() !== '') {
        const raw = input.session.trim()
        if (raw.includes('/') || raw.includes('\\') || raw.includes('..')) {
          return { kind: 'error', message: `${SESSION_READ}: session 只接受文件名（不能含路径分隔符或 ..）` }
        }
        file = raw.endsWith('.jsonl') ? raw : `${raw}.jsonl`
        if (!是会话日志名(file)) return { kind: 'error', message: `${SESSION_READ}: ${raw} 不是会话日志文件名` }
      } else {
        const current = opts.currentFile?.()
        if (current === undefined) {
          return { kind: 'error', message: `${SESSION_READ}: 没有当前会话可用，请显式传 session（会话日志文件名）` }
        }
        file = current
      }
      /**
       * 存在的会话才算（`session` 可以来自检索命中，也可能是模型编的）：列一次目录比对，
       * 比「读文件失败再猜原因」更准确——不会把「路径越界」与「会话不存在」混成同一条。
       */
      let names: string[]
      try {
        names = await readdir(sessionsDir)
      } catch {
        return { kind: 'error', message: `${SESSION_READ}: 会话目录不存在（${sessionsDir}）` }
      }
      const base = file.split(/[\\/]/).pop() ?? file
      if (!names.includes(base)) return { kind: 'error', message: `${SESSION_READ}: 找不到会话 ${base}` }

      let events: SessionEvent[]
      const 残行: string[] = []
      try {
        // 末行物理残行**容忍并说出**（与 `spec/corruption-policy.md` 的登记一致）：
        // 中间行损坏 / 超版本头仍然抛 ⇒ 工具返回 error（这一次读不成，不假装读到）
        events = await loadEvents(join(sessionsDir, base), {
          onTruncated: (info) => 残行.push(`末行残行已忽略（第 ${info.line} 行）`),
        })
      } catch (error) {
        return { kind: 'error', message: `${SESSION_READ}: 会话 ${base} 读取/解析失败：${error instanceof Error ? error.message : String(error)}` }
      }
      const 选中 = events.filter((e) => e.seq >= from && e.seq <= toRaw && e.type !== 'assistant/delta')
      if (选中.length === 0) {
        const maxSeq = events.at(-1)?.seq ?? 0
        return { kind: 'success', output: `（${base} 在 #${from}–#${toRaw} 没有事件；该会话最大 seq = ${maxSeq}）` }
      }
      const lines: string[] = []
      let used = 0
      let last = from - 1
      let 超大截断 = false
      for (const e of 选中.slice(0, SESSION_READ_MAX_EVENTS)) {
        const line = renderEvent(e)
        if (used + line.length + 1 > budget) {
          // 单条就超预算（典型：40k 的 tool/result）：**不能**返回空串让调用方原地打转
          // （from_seq 还是 from），也不能假装完整——给头 + 如实标注「这条被截断了」。
          if (lines.length === 0) {
            const 留 = Math.max(200, budget - 200)
            lines.push(`${line.slice(0, 留)}…（本条事件超过本次预算，已截断；该 seq 单条 ${line.length} 字符）`)
            last = e.seq
            超大截断 = true
          }
          break
        }
        lines.push(line)
        used += line.length + 1
        last = e.seq
      }
      const 未完 = last < 选中[Math.min(选中.length, SESSION_READ_MAX_EVENTS) - 1]!.seq || 选中.length > SESSION_READ_MAX_EVENTS
      const 尾 = 超大截断
        ? `\n…（#${last} 单条超预算已截断——这是**唯一**取不到逐字节的情形；该事件原文仍在日志文件里）`
        : 未完 ? `\n…（预算/页大小用尽，续读用 from_seq=${last + 1}；本次到 #${last}）` : ''
      const 残行注 = 残行.length > 0 ? `\n（${残行.join('；')}）` : ''
      return { kind: 'success', output: `${base} 的事件原文（JSON 单行，逐字来自日志）：\n${lines.join('\n')}${尾}${残行注}` }
    },
  }
}
