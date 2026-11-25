/**
 * **反向读尾部**（spec/session-log-inspect.md）：从文件尾部取最近 n 条事件，开销与 n 成正比、与文件多大无关。
 *
 * 为什么从 `jsonl.ts` 拆出来（2026-11-13）：`jsonl.ts` 已顶到源码预算上限（806 行），而入账理由里
 * 写死的治本路径就是「把 `readTailEvents` 那一段独立成模块，它自包含且已有自己的判据」。这一层确实
 * 自包含——它只依赖行级基础（`jsonl-lines.ts`）与 schema，不碰 append/身份校验/修复那几摊。
 * 调用方看到的公开面不变：`jsonl.ts` 仍按原名再导出（`packages/core/src/internal.ts` 是 `export *`）。
 */
import { open } from 'node:fs/promises'

import { SessionEvent, SESSION_EVENT_TYPES, type SessionEvent as SessionEventType } from '../event/schema.ts'
import { 读会话文本, 是压缩会话 } from '../compress.ts'
import {
  DALUO_FORMAT_VERSION,
  CorruptLogError,
  SessionFormatUnsupportedError,
  parseVersionHeader,
  requireRecord,
  stripBOM,
  verifyEventChecksum,
  type IgnoredEventInfo,
  type TornTailInfo,
} from './jsonl-lines.ts'

/** `readTailEvents` 的选项（见 `spec/session-log-inspect.md`）。 */
export interface TailReadOptions {
  /** 末行物理写一半（torn tail）被丢弃时的告知——与 `LoadOptions.onTruncated` 同形。 */
  onTruncated?: (info: TornTailInfo) => void
  /** 未知但标了 `ignorable` 的事件被跳过时的告知——**只经回调**（返回纯事件数组）；主干读入口不靠它（`EventLog.ignored` / `ReplayResult.ignored` 恒有）。当前生产零调用点（只有测试），将来有时先做成返回 `ignored`。 */
  onIgnored?: (info: IgnoredEventInfo) => void
}

/** 反向读的块大小（先读最后一块，数够 N 条即停；不够再往前扩）。 */
export const TAIL_READ_CHUNK_BYTES = 64 * 1024

/** 一轮「按已读字节切行 + 从后往前取事件」的产物。回调在**循环结束后**统一发，避免多轮重复。 */
interface 尾部窗口 {
  events: SessionEventType[]
  truncated?: TornTailInfo
  ignored: IgnoredEventInfo[]
}

/** 把一段连续字节切成行（不含 `\n`）。末尾那个元素是「无 `\n` 收尾的残段」，空串表示正好以 `\n` 收尾。 */
function 切成行(buf: Buffer): string[] {
  const 行s: string[] = []
  let 段起 = 0
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0x0a) {
      行s.push(buf.subarray(段起, i).toString('utf8'))
      段起 = i + 1
    }
  }
  行s.push(buf.subarray(段起).toString('utf8'))
  return 行s
}

/**
 * 从窗口末尾往前逐行取事件（纯逻辑，只收集、不发回调）。
 *
 * `含首行` = 本窗口是否从文件的**第 0 字节**开始。为假时窗口首段可能是被块边界切断的半行 ⇒ 丢弃它
 * （只可能让窗口少一条，不会让「最后 n 条」少——不够时上层会继续往前读）。只有含首行时才剥 BOM：
 * BOM 只可能在文件第 0 字节，块边界之外的「行首 U+FEFF」可能是载荷正文。
 *
 * **行号取舍（如实记）**：`TornTailInfo.line` / `IgnoredEventInfo.line` 给的是**本窗口内**的 1-based
 * 行号。窗口含文件首行（文件 ≤ 一块）时它等于文件绝对行号；更大的文件里要拿到绝对行号就得数完前面
 * 所有行——那正是本函数要省掉的开销。这两个字段是给「尾部被跳过/被忽略」用的提示，不是审计定位。
 */
function 取尾部事件(行s: readonly string[], 含首行: boolean, file: string): 尾部窗口 {
  const 首行 = 含首行 ? 行s[0] : undefined
  const 行s2 = 首行 !== undefined ? [stripBOM(首行), ...行s.slice(1)] : 行s
  const 起 = 含首行 ? 0 : 1
  const events: SessionEventType[] = []
  const ignored: IgnoredEventInfo[] = []
  let truncated: TornTailInfo | undefined
  let 已见seq = 0
  let 首次非空 = true
  let 残行行号 = -1
  let 残因 = ''
  for (let i = 行s2.length - 1; i >= 起; i -= 1) {
    const line = 行s2[i]!
    if (line.trim() === '') continue
    let raw: Record<string, unknown>
    try {
      raw = requireRecord(JSON.parse(line), `corrupt session log at ${file}:${i + 1}`)
    } catch (error) {
      const 原因 = error instanceof Error ? error.message : String(error)
      // 「JSON 解析失败」才可能是崩溃残行（物理写一半）。**非对象行不是残行**——`null` / `[]` 是能
      // 完整写出来的字节序列，那是逻辑脏数据，必须当场暴露（issue #21：它此前塌成 TypeError）。
      if (!(error instanceof SyntaxError)) throw error
      // 反向读的第一条非空行 = 文件的**最后一个有内容行**：它若解析不了就是崩溃残行（torn tail）。
      // 「它前面有没有完整事件」要等这一轮走完才知道 ⇒ 先记账，最后定夺（见本轮末尾）。
      if (首次非空) {
        首次非空 = false
        残行行号 = i + 1
        残因 = 原因
        continue
      }
      throw new CorruptLogError(`corrupt session log at ${file}:${i + 1}: ${原因}`)
    }
    首次非空 = false
    // 版本头只可能在文件首行（`jsonl-store.md` 决策 1）：它不是事件，且高于当前版本要**具名拒绝**。
    if (含首行 && i === 0) {
      const 版本 = parseVersionHeader(line)
      if (版本 !== undefined) {
        if (版本 > DALUO_FORMAT_VERSION) {
          // 与 `jsonl.ts` 的 `loadEventsDetailed` 同一档：文件比代码新 ⇒ `SessionFormatUnsupportedError`
          // （服务端映射 `409 unsupported-format`，issue #28）。文案不动——CLI 按那句原文认这一档。
          throw new SessionFormatUnsupportedError(
            `session log "${file}" has format version ${版本}, but this build supports up to ${DALUO_FORMAT_VERSION} — 需升级以读取该文件`,
          )
        }
        continue
      }
    }
    verifyEventChecksum(raw, file, i + 1)
    // 未知事件类型的方向感知（与 `loadEventsDetailed` 同一口径）：标了 `ignorable` 的跳过（**占 seq**），
    // 没标的具名拒绝——「文件比代码新」与「脏数据」是两种病。
    const rawType = raw['type']
    if (typeof rawType === 'string' && !SESSION_EVENT_TYPES.has(rawType)) {
      const rawSeq = raw['seq']
      const seq = typeof rawSeq === 'number' && Number.isInteger(rawSeq) ? rawSeq : undefined
      if (raw['ignorable'] === true) {
        ignored.push({ file, line: i + 1, type: rawType, ...(seq !== undefined ? { seq } : {}) })
        if (seq !== undefined && seq > 已见seq) 已见seq = seq
        continue
      }
      throw new SessionFormatUnsupportedError(
        `session log "${file}:${i + 1}" 含本版本不认识的事件类型 ${JSON.stringify(rawType)}（seq ${String(rawSeq)}）` +
          `且未标 ignorable——拒读：它很可能由**更新的 harness** 写出，静默跳过可能重构出一个错的会话。` +
          `请升级，或让写入方给该事件标 ignorable: true。`,
      )
    }
    let parsed
    try {
      parsed = SessionEvent.parse(raw)
    } catch (error) {
      throw new CorruptLogError(
        `corrupt session log at ${file}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    // seq **严格递增**（不是「+1」——窗口的第一条没有上一条可比；见 spec 的「边界」2）：
    // 反向遍历 ⇒ 后遇到的那条在文件里更靠前，它的 seq 必须**更小**。
    // 用「已见的最大 seq」比（含被跳过的 `ignorable` 的 seq），与 `loadEventsDetailed` 的 lastSeenSeq 同口径。
    if (已见seq > 0 && parsed.seq >= 已见seq) {
      throw new CorruptLogError(
        `corrupt session log at ${file}:${i + 1}: seq 非递增（文件中更靠后的那条是 ${已见seq}，本条 ${parsed.seq}）`,
      )
    }
    已见seq = parsed.seq
    events.push(parsed)
  }
  if (残行行号 !== -1) {
    // 整个日志连一条完整事件都没有（如单行 `not-json`）⇒ 那是真损坏，不是崩溃残行。
    if (events.length === 0) throw new CorruptLogError(`corrupt session log at ${file}:${残行行号}: ${残因}`)
    truncated = { file, line: 残行行号, reason: 残因 }
  }
  events.reverse() // 收集时是从后往前 ⇒ 还原成文件顺序（调用方要看「按发生顺序长什么样」）
  return { events, ...(truncated !== undefined ? { truncated } : {}), ignored }
}

/**
 * 从文件尾部读**最近 n 条**事件（按文件顺序返回，最早的在前）。
 *
 * **开销与 n 成正比、与文件多大无关**：从 `size` 往前按块读，攒够 n 条有效事件即停。它**不承诺**
 * 「整文件无损坏」——窗口之外的中间损坏行看不到（这正是省下开销的来源）；要那个结论用 `loadEvents`
 * / `EventLog.restore`（全量）。要「尾部这几行彼此一致」是承诺的：版本头、行级校验和、torn tail、
 * 未知事件四条纪律一条不少（见 `spec/session-log-inspect.md`）。
 *
 * 撞上 torn tail 只**丢弃并告知**，不调 `repairTornTail`——读侧修文件是不可接受的副作用（那是写操作）。
 */
export async function readTailEvents(
  file: string,
  n: number,
  opts: TailReadOptions = {},
): Promise<SessionEventType[]> {
  try {
    return await 反向读(file, n, opts)
  } catch (error) {
    // **行号要绝对**（2026-11-25 真机）：窗口内的 1-based 行号在长文件里会报成「:12」，而坏行其实在
    // 第 84 行——用户照它去修只会改错行。错误路径上付一次全量扫描的代价（正常读不受影响）。
    if (error instanceof CorruptLogError || error instanceof SessionFormatUnsupportedError) {
      const 绝对 = await 定位首个坏行(file).catch(() => undefined)
      if (绝对 !== undefined) throw 绝对
    }
    throw error
  }
}

/** 全量扫描，定位**首个**坏行并给出绝对行号（只在 `readTailEvents` 错误路径上调）。 */
async function 定位首个坏行(file: string): Promise<Error | undefined> {
  let text: string
  try {
    text = stripBOM(await 读会话文本(file))
  } catch {
    return undefined
  }
  const lines = text.split('\n')
  let start = 0
  const first = lines[0]
  const v = first === undefined ? undefined : parseVersionHeader(first)
  if (v !== undefined) {
    if (v > DALUO_FORMAT_VERSION) {
      return new SessionFormatUnsupportedError(
        `session log "${file}" has format version ${v}, but this build supports up to ${DALUO_FORMAT_VERSION} — 需升级以读取该文件`,
      )
    }
    start = 1
  }
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!
    if (line.trim() === '') continue
    let raw: Record<string, unknown>
    try {
      raw = requireRecord(JSON.parse(line), `corrupt session log at ${file}:${i + 1}`)
    } catch (error) {
      return new CorruptLogError(`corrupt session log at ${file}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      verifyEventChecksum(raw, file, i + 1)
    } catch (error) {
      return error instanceof Error ? error : new CorruptLogError(String(error))
    }
  }
  return undefined
}

/** 原实现（窗口内相对行号）；行号对外由上面的 `readTailEvents` 在错误路径上校正成绝对值。 */
async function 反向读(
  file: string,
  n: number,
  opts: TailReadOptions = {},
): Promise<SessionEventType[]> {
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new RangeError(`readTailEvents: n 必须是 ≥ 1 的整数（收到 ${String(n)}）`)
  }
  // 压缩件（`G3-42`）：随机访问读不了编码后的字节 ⇒ 整体解压后走同一条 `取尾部事件`（代价 O(全文)，如实记）。
  if (是压缩会话(file)) {
    let 全文: string
    try {
      全文 = await 读会话文本(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const 窗口 = 取尾部事件(切成行(Buffer.from(stripBOM(全文), 'utf8')), true, file)
    if (窗口.truncated !== undefined) opts.onTruncated?.(窗口.truncated)
    for (const 项 of 窗口.ignored) opts.onIgnored?.(项)
    return 窗口.events.slice(-n)
  }
  let handle
  try {
    handle = await open(file, 'r')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [] // 与 `loadEvents` 的「新会话」同口径
    throw error
  }
  try {
    const { size } = await handle.stat()
    if (size === 0) return []
    let 起点 = size
    let buf = Buffer.alloc(0)
    for (;;) {
      const 新起点 = Math.max(0, 起点 - TAIL_READ_CHUNK_BYTES)
      const 新块 = Buffer.alloc(起点 - 新起点)
      if (新块.length > 0) {
        const { bytesRead } = await handle.read(新块, 0, 新块.length, 新起点)
        if (bytesRead !== 新块.length) {
          throw new Error(`readTailEvents: 读 "${file}" 的 [${新起点}, ${起点}) 只拿到 ${bytesRead} 字节`)
        }
      }
      buf = Buffer.concat([新块, buf])
      起点 = 新起点
      const 窗口 = 取尾部事件(切成行(buf), 起点 === 0, file)
      if (窗口.events.length >= n || 起点 === 0) {
        // 回调只在**窗口定稿**后发一次：多轮重跑同一批行不能让「告知」重复。
        if (窗口.truncated !== undefined) opts.onTruncated?.(窗口.truncated)
        for (const 项 of 窗口.ignored) opts.onIgnored?.(项)
        return 窗口.events.slice(-n)
      }
    }
  } finally {
    await handle.close()
  }
}
