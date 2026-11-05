/**
 * JSONL 事件日志存储层 v1（spec: spec/jsonl-store.md）。
 * 三原则①的落盘侧：append-only JSONL 是唯一事件日志。
 * 纯文件读写：事件 ↔ JSONL 文件，不管理 session 目录/不 mkdir/不写批。
 */
import { appendFile, mkdir, open, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'

import { SessionEvent, SESSION_EVENT_TYPES, type SessionEvent as SessionEventType } from '../event/schema.ts'
import { 读会话文本, 是压缩会话 } from '../compress.ts'
import { safeSideChannel } from './side-channel.ts'
import { truncateForRollback } from './rollback.ts'

/** 当前 JSONL 文件格式版本。 */
export const DALUO_FORMAT_VERSION = 1

/** 版本头行（首行）：{ "$daluoFormat": N }，非事件。**三种真相日志共用这一份**——别在别处再写一份。 */
export function versionHeaderLine(): string {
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
  return JSON.stringify({ ...event, $sha256: eventChecksum(event) }) + '\n'
}

/**
 * 事件行校验和（sha256 前 16 位十六进制）。
 *
 * **为什么不用 CRC32**：CRC 只防随机位翻转，防不了「合法 JSON 的有意/工具性改写」（重新排版、
 * 字段顺序调整、语义替换后仍可能碰撞）；sha256-64 足以把这类改动判成不同。
 * 取前 16 位十六进制（64 bit）是为了控制日志体积：每事件固定 +27 字节，碰撞概率对本仓
 * 的「读侧防篡改/防工具静默改写」足够；它不是密码学签名，不防有能力的攻击者重算。
 */
export function eventChecksum(event: SessionEventType): string {
  return createHash('sha256').update(JSON.stringify(event), 'utf8').digest('hex').slice(0, 16)
}

/** 校验已解析的原始事件行（老日志无 `$sha256` → 通过；有则必须匹配）。 */
function verifyEventChecksum(raw: Record<string, unknown>, file: string, line: number): void {
  const checksum = raw['$sha256']
  if (checksum === undefined) return
  if (typeof checksum !== 'string') {
    throw new Error(`corrupt session log at ${file}:${line}: $sha256 不是字符串`)
  }
  const { $sha256: _ignored, ...event } = raw
  const expected = createHash('sha256').update(JSON.stringify(event), 'utf8').digest('hex').slice(0, 16)
  if (checksum !== expected) {
    throw new Error(
      `corrupt session log at ${file}:${line}: 事件校验和不匹配（记录 ${checksum}，实际 ${expected}）——` +
        `该行 JSON 合法但内容与写入时不一致`,
    )
  }
}

/**
 * 事件日志文件身份（dev + inode + 预期大小）。
 *
 * **为什么需要它**：`EventLog` 在内存里累积事件，`appendEvent` 每次重新 `open`——
 * 若文件被**外部删除或替换**，`open` 会新建一个空文件，于是从零重写。后果是
 * 内存态与磁盘态**静默分叉**，且磁盘那份残缺的反而成为「真相」（`restore` 会把它当完整日志读回）。
 *
 * 实证（2026-09-11）：append 2 条 → 外部 `unlink` → 再 append 1 条 →
 * **内存 3 条、磁盘 1 条（seq=3）**，前两条永久丢失、无任何检测。违反原则①。
 *
 * dev+ino 能识别「同一路径但换了文件」（删除后重建的 inode 必不同），
 * size 兜住「同文件被截断」。两者都不符才拒——正常单进程续写恒等。
 */
export interface FileIdentity {
  dev: number
  ino: number
  size: number
}

/** 读取文件身份（不存在 → undefined）。 */
export async function fileIdentity(file: string): Promise<FileIdentity | undefined> {
  try {
    const handle = await open(file, 'r')
    try {
      const st = await handle.stat()
      return { dev: st.dev, ino: st.ino, size: st.size }
    } finally {
      await handle.close()
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * 以 append 模式打开（`a+`：读以检测结尾换行，见 torn tail 隔离）。
 *
 * **父目录缺失自愈**：`restore` 对不存在的文件静默返回空会话，**首次 `append` 才 `open`**——
 * 若父目录不存在，这里会抛 `ENOENT`，而错误发生在「写第一个事件」这种与目录无关的地方，
 * 极难归因（真实组队审查中 3 个成员全部这样失败，报错只有一句 ENOENT）。
 * 故 open 失败且原因为 ENOENT 时补建父目录重试一次。
 *
 * 这不违反本层「不管理 session 目录」的约定：它不决定目录**布局**（命名/列举仍在上层），
 * 只保证「给我一个路径，我就能写进去」。
 */
/**
 * 新建文件用的权限位：**只有本进程能读**。
 *
 * 为什么不用缺省：`open(path,'a+')` 新建时按 `0o666 & ~umask`（通常 0644）落盘 ⇒ 会话日志（**真相**）
 * 与旁路账本（`.repairs`）会变成**同机其他用户可读**，而同仓的 `atomic-file.ts:73` 与
 * `writer-lock.ts:32` 早就是 `0o600`（`spec/jsonl-io-discipline.md` 的口径）—— 同一种数据两条口径。
 * **边界（如实记）**：mode 只在**建文件**那一刻生效 —— 修复前已经写成 0644 的老日志**不会**被追溯 chmod
 * （不静默改用户已有文件）。
 */
const FILE_MODE = 0o600

export async function openForAppend(file: string) {
  // **压缩件不可 append**（`G3-42`）：混排两种编码 ⇒ 读侧必坏。要续跑先解压。
  if (是压缩会话(file)) {
    throw new Error(`会话日志是压缩件（${file}）——不能往压缩文件里追加；先解压：daluo session decompress <文件>`)
  }
  try {
    return await open(file, 'a+', FILE_MODE)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    await mkdir(dirname(file), { recursive: true })
    return await open(file, 'a+', FILE_MODE)
  }
}

/**
 * 追加一批行到 JSONL 文件末尾（append-only；**整批拼成一次 write + 一次 fsync**）。
 *
 * 为什么整批一次写：单条路径（appendEvent）每次 open+fsync 是为「事件即真相」的逐条持久化；
 * 但 fork 前缀这种**成批已知合法**的事件（来自已 parse 的源日志）逐条 append 是每事件一次
 * fsync——3000 事件会话的 fork 会慢到不可用（spec/session-lifecycle.md 决策 2）。
 * 拼接成一次 write 后：中断的后果至多是「写了一半的批」（torn tail 纪律照常兜住），
 * 与逐条 append 的崩溃面相同，不引入新的原子性承诺。
 *
 * 版本头 / torn-tail 隔离 / 身份校验 / 失败回滚：与单条 append 完全同一套纪律（见 appendLines）。
 */
export async function appendEvents(
  file: string,
  events: readonly SessionEventType[],
  expected?: FileIdentity,
): Promise<FileIdentity | undefined> {
  if (events.length === 0) return fileIdentity(file) // 空批 no-op（连版本头都不写——没内容就没头）
  return appendLines(file, events.map((e) => serializeEvent(assertEventSize(e))), expected) // 逐条过体积上限（G3-34）：批内任一条超限 ⇒ 整批 reject、一个字节都不写（不是绕过口）
}

/**
 * 追加一个事件到 JSONL 文件末尾（append-only + fsync；空文件先写版本头；写失败回滚到写前）。 */
export async function appendEvent(
  file: string,
  event: SessionEventType,
  /**
   * 预期文件身份（由 EventLog 持有）。给了就校验——不符 → fail loud，**不静默重建**。
   * 防的是「文件被外部删除/替换后继续 append」导致的**内存态与磁盘态分叉**（见 FileIdentity）。
   */
  expected?: FileIdentity,
): Promise<FileIdentity> {
  // 非空批保证有返回身份（appendLines 的返回即此）
  return (await appendLines(file, [serializeEvent(event)], expected))!
}

/** 把若干**已序列化**的行一次性追加到文件末尾（单次 write + 单次 fsync；`stat` 也在 try 里 ⇒ open 之后任何失败都会 close）。 */
async function appendLines(
  file: string,
  lines: readonly string[],
  expected?: FileIdentity,
): Promise<FileIdentity | undefined> {
  if (lines.length === 0) return fileIdentity(file)
  const handle = await openForAppend(file)
  let 写前 = -1 // <0 = 还没决定写盘（没写就不回滚）
  let success = false
  try {
    const before = await handle.stat()
    if (expected && (before.dev !== expected.dev || before.ino !== expected.ino || before.size !== expected.size)) {
      throw new Error(
        `EventLog: 日志文件 "${file}" 已被外部改动（预期 dev=${expected.dev} ino=${expected.ino} size=${expected.size}，` +
          `实际 dev=${before.dev} ino=${before.ino} size=${before.size}）——` +
          `继续写入会静默丢失已有历史并造成内存/磁盘分叉，故拒收`,
      )
    }
    // 以 open 后 size===0 判「首次写入」而非预 stat：上次回滚留的 0 字节空文件也会补写版本头（避免永久无头）。
    let payload = ''
    if (before.size === 0) payload += versionHeaderLine()
    else {
      // torn tail 隔离（G3）：上次崩溃留下的残行**无结尾换行**，直接 append 会与之拼成一行
      // → 新事件被写坏（既非合法残行也非合法事件，且是静默的）。先补一个换行把它隔成独立残行。
      const lastByte = Buffer.alloc(1)
      await handle.read(lastByte, 0, 1, before.size - 1)
      if (lastByte[0] !== 0x0a) payload += '\n'
    }
    写前 = before.size // 到这里才置位：只有真会写盘，才记「写前 size」给 finally 回滚
    // 整批一次 write（批内行已在调用方保证合法）：单次落盘调用，配合下方单次 sync。
    await handle.write(payload + lines.join(''))
    await handle.sync()
    success = true
    // 回传写完后的身份，供 EventLog 更新预期值（下次 append 据此校验）
    const after = await handle.stat()
    return { dev: after.dev, ino: after.ino, size: after.size }
  } finally {
    if (!success && 写前 >= 0) {
      await truncateForRollback(file, 写前, handle)
    }
    await handle.close()
  }
}

/** 截断通知（spec/agent-complete.md G3）：末行物理写一半被容忍时的信号——不静默吞。 */
export interface TornTailInfo {
  file: string
  /** 1-based 行号（含版本头行）。 */
  line: number
  reason: string
}

export interface LoadOptions {
  /**
   * 末行 torn tail（进程被强杀/断电写一半）→ 截断容忍，保留其前已落盘的事件。
   * 缺省 **true**——崩溃可恢复是日常需求（此前一律 throw 会让整个会话弃档）。
   *
   * 容忍范围**严格限定**：仅「最后一个有内容的行」且**JSON 解析失败**（=物理写一半）。
   * 中间行损坏、或末行 JSON 合法但 schema 非法（=逻辑脏数据）→ 仍 fail loud。
   */
  tolerateTornTail?: boolean
  /** 截断发生时的回调（供上层提示/记录）。 */
  onTruncated?: (info: TornTailInfo) => void
  /**
   * 未知但**标了 `ignorable: true`** 的事件被跳过时的回调（P0-6）——**附加通道**，不是唯一出路：
   * 跳过的事实同时进 `loadEventsDetailed` 的返回值（`ignored`），所以「调用方忘了传回调」不再等于静默丢。
   */
  onIgnored?: (info: IgnoredEventInfo) => void
}

/** 被跳过的未知事件（P0-6）：它是**更新版本**写的、且声明了「可以安全跳过」。 */
export interface IgnoredEventInfo {
  file: string
  /** 1-based 行号（含版本头行）。 */
  line: number
  /** 那条事件的 type（非字符串时给占位说明）。 */
  type: string
  /** 那条事件的 seq（拿得到就给——seq 空档要靠它保持连续，见 EventLog.lastSeq）。 */
  seq?: number
}

/**
 * 未知事件类型（很可能来自**更新的 harness**）——**具名错误**，与「文件损坏」区分开（P0-6）。
 *
 * 为什么要单独一个类：此前未知类型会落到 `SessionEvent.parse` 失败 → 被包成 `corrupt session log`。
 * 那是最误导的诊断——**文件没坏，是比代码新**；使用者会去"修"一份健康的日志。
 * 对齐 dsh `SessionFormatUnsupportedError`（`session-persistence/src/storage-contract.ts:66-78`）。
 */
export class SessionFormatUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionFormatUnsupportedError'
  }
}

/**
 * 截掉文件末尾的 torn tail 残行（G3）：只保留到最后一个 `\n` 为止。
 * 由 `EventLog.restore` 在检测到截断后调用——否则残行会在下次 append 时变成「中间损坏行」，
 * 使会话在下一次启动时彻底不可读（本次容忍反成陷阱）。
 *
 * 安全前提：调用方已确认末行是物理残行（JSON 解析失败且前面有完整事件）。
 */
export async function repairTornTail(file: string): Promise<void> {
  const handle = await open(file, 'r+')
  try {
    const { size } = await handle.stat()
    if (size === 0) return
    const buf = Buffer.alloc(size)
    await handle.read(buf, 0, size, 0)
    const lastNewline = buf.lastIndexOf(0x0a)
    if (lastNewline === size - 1) return // 已以换行结尾，无残行
    await handle.truncate(lastNewline + 1)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** 从 JSONL 文件重放全部事件（逐行 zod 校验；ENOENT → []）。
 *
 * 损坏处理（spec/jsonl-store.md 演进）：
 * - **中间行**任何损坏 → throw（fail loud，真相不可静默损坏）。
 * - **末行** 物理写一半（JSON 解析失败）→ 容忍截断（`tolerateTornTail`，缺省开）+ `onTruncated` 信号。
 * - **末行** JSON 合法但 schema 非法 → throw（那是脏数据，不是崩溃残行，必须暴露）。
 * - 超版本头 → throw「需升级」。
 */
/**
 * 读事件的**全部信息**版（P0-6）：除事件数组外，还给「**见到过**的最大 seq」。
 *
 * 为什么必须给：被跳过的 `ignorable` 事件**占着一个 seq**。若上层只按 `events.length` 算下一个 seq，
 * 跳过一条就会造出**重复 seq** ⇒ 下次读日志报「seq 非单调」，会话「能读不能续写」。
 * 故 `EventLog` 用 `lastSeenSeq` 做分配（`nextSeq()`），而不是数组长度。
 */
export async function loadEventsDetailed(
  file: string,
  opts: LoadOptions = {},
): Promise<{ events: SessionEventType[]; lastSeenSeq: number; records: Record<string, unknown>[]; ignored: IgnoredEventInfo[] }> {
  const tolerate = opts.tolerateTornTail ?? true
  // 跳过的事实**默认收进返回值**（不只走 `onIgnored` 回调）：上层两个主干读入口直接透传它，
  // 于是「调用方忘了传回调」不再等于静默丢（`G1-04` 自审 L5）。
  const ignored: IgnoredEventInfo[] = []
  let text: string
  try {
    // 压缩件按后缀解压（`G3-42`）：编码与格式正交 —— 下面这套「格式」解析一个字不用改。
    text = await 读会话文本(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { events: [], lastSeenSeq: 0, records: [], ignored: [] }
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

  // 最后一个「有内容」的行索引（torn tail 只可能出现在这里；末尾空行不算）。
  let lastContentIdx = -1
  for (let i = lines.length - 1; i >= startIdx; i--) {
    const l = lines[i]
    if (l !== undefined && l.trim() !== '') {
      lastContentIdx = i
      break
    }
  }

  const events: SessionEventType[] = []
  /** 与 `events` 逐条对齐的原始记录（`$sha256` 已剔除）：**复制语义**用（`forkSession` 保真本版契约不认识的
   * 字段——`SessionEvent.parse` 会 strip 掉它们）。对齐靠**同一个循环**同时 push，不是第二次解析。 */
  const records: Record<string, unknown>[] = []
  // 「见到过」的最大 seq（含被跳过的 ignorable 事件）——下一个 seq 由它推，不由数组长度推（见函数头注释）。
  let lastSeenSeq = 0
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]
    if (line === undefined || line.trim() === '') continue
    let raw: Record<string, unknown>
    try {
      raw = JSON.parse(line) as Record<string, unknown>
    } catch (error) {
      // JSON 解析失败 = 物理写一半。仅**末行**且**前面已有成功解析的事件**才容忍——
      // 崩溃残行必然追加在完整日志之后；整个文件都不是 JSON（如 `not-json`）是真损坏，必须暴露。
      if (tolerate && i === lastContentIdx && events.length > 0) {
        opts.onTruncated?.({
          file,
          line: i + 1,
          reason: error instanceof Error ? error.message : String(error),
        })
        break // 截断至此（其后不可能有完整事件）
      }
      throw new Error(
        `corrupt session log at ${file}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    verifyEventChecksum(raw, file, i + 1)
    // **未知事件类型**：在 schema parse **之前**判（parse 会把「不认识」和「脏数据」混成同一个错）。
    //
    // **诊断必须收窄到「type 是字符串、且不在已知集合里」**：`type` 缺失/非字符串**不是**「更新的
    // harness 写的」——任何版本都不会写出那种记录，那是**脏数据**，得继续走 parse 报 `corrupt`
    // （本笔第一版把两者混成一个方向感知错误，被 `torn-tail.test.ts` 的既有夹具当场抓到）。
    // 只有「认得格式、但这个 type 本版本不认识」才是方向问题：标了 `ignorable` ⇒ 跳过并如实报告；
    // 没标 ⇒ 具名拒绝。
    const rawType = raw['type']
    if (typeof rawType === 'string' && !SESSION_EVENT_TYPES.has(rawType)) {
      const rawSeq = raw['seq']
      const seq = typeof rawSeq === 'number' && Number.isInteger(rawSeq) ? rawSeq : undefined
      if (raw['ignorable'] === true) {
        const 项 = { file, line: i + 1, type: rawType, ...(seq !== undefined ? { seq } : {}) }
        ignored.push(项)
        opts.onIgnored?.(项)
        if (seq !== undefined && seq > lastSeenSeq) lastSeenSeq = seq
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
      // JSON 合法但 schema 非法 = 逻辑脏数据（非崩溃残行）——末行也不容忍，必须暴露。
      throw new Error(
        `corrupt session log at ${file}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    // seq 单调唯一校验（审计 B10）：并发写坏（如 1,2,1,2）或重复 append 的日志，
    // 若在此静默放行，restore 后**每条 append 都会抛 seq 不单调**——会话「能读不能续写」，
    // 且故障延后到下一次交互才爆。故在读取时 fail loud。
    // seq 单调校验按「见到过」的 seq 比（不是数组末条）：跳过 ignorable 事件后仍有空档，
    // 按末条比会把**合法日志**误判成损坏（空档是设计允许的）。
    if (lastSeenSeq > 0 && parsed.seq !== lastSeenSeq + 1) {
      throw new Error(
        `corrupt session log at ${file}:${i + 1}: seq 非单调（上一条 ${lastSeenSeq}，本条 ${parsed.seq}，须 === ${lastSeenSeq + 1}）`,
      )
    }
    lastSeenSeq = parsed.seq
    events.push(parsed)
    records.push(raw)
  }
  return { events, lastSeenSeq, records, ignored }
}

/** 读**原始记录**（与 `loadEventsDetailed` 同一套校验）：**复制语义**用（fork 前缀保字节）。
 * 理由、边界与判据见 `spec/session-lifecycle.md` 决策 2 与 `spec/session-event.md`。 */
export async function loadRawRecords(file: string, opts: LoadOptions = {}): Promise<Record<string, unknown>[]> {
  return (await loadEventsDetailed(file, opts)).records
}

/**
 * 读事件（策展面 API，形状不变）：`loadEventsDetailed` 的薄包装——只要事件数组的调用方（会话检索、
 * 派生索引）继续用这个；需要 seq 累计信息的上层（`EventLog`）用 detailed 版。
 */
export async function loadEvents(file: string, opts: LoadOptions = {}): Promise<SessionEventType[]> {
  return (await loadEventsDetailed(file, opts)).events
}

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
 * （只可能让窗口少一条，不会让「最后 n 条」少——不够时上层会继续往前读）。
 *
 * **行号取舍（如实记）**：`TornTailInfo.line` / `IgnoredEventInfo.line` 给的是**本窗口内**的 1-based
 * 行号。窗口含文件首行（文件 ≤ 一块）时它等于文件绝对行号；更大的文件里要拿到绝对行号就得数完前面
 * 所有行——那正是本函数要省掉的开销。这两个字段是给「尾部被跳过/被忽略」用的提示，不是审计定位。
 */
function 取尾部事件(行s: readonly string[], 含首行: boolean, file: string): 尾部窗口 {
  const 起 = 含首行 ? 0 : 1
  const events: SessionEventType[] = []
  const ignored: IgnoredEventInfo[] = []
  let truncated: TornTailInfo | undefined
  let 已见seq = 0
  let 首次非空 = true
  let 残行行号 = -1
  let 残因 = ''
  for (let i = 行s.length - 1; i >= 起; i -= 1) {
    const line = 行s[i]!
    if (line.trim() === '') continue
    let raw: Record<string, unknown>
    try {
      raw = JSON.parse(line) as Record<string, unknown>
    } catch (error) {
      const 原因 = error instanceof Error ? error.message : String(error)
      // 反向读的第一条非空行 = 文件的**最后一个有内容行**：它若解析不了就是崩溃残行（torn tail）。
      // 「它前面有没有完整事件」要等这一轮走完才知道 ⇒ 先记账，最后定夺（见本轮末尾）。
      if (首次非空) {
        首次非空 = false
        残行行号 = i + 1
        残因 = 原因
        continue
      }
      throw new Error(`corrupt session log at ${file}:${i + 1}: ${原因}`)
    }
    首次非空 = false
    // 版本头只可能在文件首行（`jsonl-store.md` 决策 1）：它不是事件，且高于当前版本要**具名拒绝**。
    if (含首行 && i === 0) {
      const 版本 = parseVersionHeader(line)
      if (版本 !== undefined) {
        if (版本 > DALUO_FORMAT_VERSION) {
          throw new Error(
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
      throw new Error(
        `corrupt session log at ${file}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    // seq **严格递增**（不是「+1」——窗口的第一条没有上一条可比；见 spec 的「边界」2）：
    // 反向遍历 ⇒ 后遇到的那条在文件里更靠前，它的 seq 必须**更小**。
    // 用「已见的最大 seq」比（含被跳过的 `ignorable` 的 seq），与 `loadEventsDetailed` 的 lastSeenSeq 同口径。
    if (已见seq > 0 && parsed.seq >= 已见seq) {
      throw new Error(
        `corrupt session log at ${file}:${i + 1}: seq 非递增（文件中更靠后的那条是 ${已见seq}，本条 ${parsed.seq}）`,
      )
    }
    已见seq = parsed.seq
    events.push(parsed)
  }
  if (残行行号 !== -1) {
    // 整个日志连一条完整事件都没有（如单行 `not-json`）⇒ 那是真损坏，不是崩溃残行。
    if (events.length === 0) throw new Error(`corrupt session log at ${file}:${残行行号}: ${残因}`)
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
    const 窗口 = 取尾部事件(切成行(Buffer.from(全文, "utf8")), true, file)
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

// ── 单事件体积上限（spec/event-size-limit.md，G3-34 + 同源 P0-29）──
//
// 为什么在**这一层**：上限的参照物是「落盘那一行」= `serializeEvent` 的产物，而它就在本文件；
// 判定直接量那份字符串（决策 4：不重算、不估算）⇒「量的数」与「写的数」字面同源。

/** 控制型事件的默认上限（字节）：实测全仓控制型 max = 978 B ⇒ 本档留 67× 余量。 */
export const DEFAULT_EVENT_MAX_BYTES = 64 * 1024

/** 载荷型事件的上限（字节）：与 fetch/snapshot 的 2 MB 档一致（载荷型事件的上游 cap 最高就是它）。 */
export const PAYLOAD_EVENT_MAX_BYTES = 2 * 1024 * 1024

/**
 * 载荷型事件（内容长度由**用户/模型数据**决定）→ 覆盖默认上限。
 *
 * 为什么不给用户配置开关（决策 3）：一个能把上限调高/关掉的开关**本身就是绕过口**。
 * 差异只由**事件类型**决定 —— 类型是代码里的事实，不是运行时可变的输入。
 * 漏入本表的新类型落 `DEFAULT_EVENT_MAX_BYTES`（安全方向：漏 = 收紧，不是放宽）。
 */
export const EVENT_MAX_BYTES_BY_TYPE: Readonly<Record<string, number>> = {
  'tool/result': PAYLOAD_EVENT_MAX_BYTES,
  'prompt/system': PAYLOAD_EVENT_MAX_BYTES,
  'context/injected': PAYLOAD_EVENT_MAX_BYTES,
  'message/user': PAYLOAD_EVENT_MAX_BYTES,
  'message/assistant': PAYLOAD_EVENT_MAX_BYTES,
  'assistant/delta': PAYLOAD_EVENT_MAX_BYTES,
  'compaction/summary': PAYLOAD_EVENT_MAX_BYTES,
  'subagent/report': PAYLOAD_EVENT_MAX_BYTES,
  'session/branch-summary': PAYLOAD_EVENT_MAX_BYTES,
  'team/message/queued': PAYLOAD_EVENT_MAX_BYTES,
  'team/message/delivered': PAYLOAD_EVENT_MAX_BYTES,
  'team/task/result': PAYLOAD_EVENT_MAX_BYTES,
}

/** 某事件类型的上限（查表 ?? 默认）。 */
export function eventMaxBytes(type: string): number {
  return EVENT_MAX_BYTES_BY_TYPE[type] ?? DEFAULT_EVENT_MAX_BYTES
}

/**
 * 事件超过单事件体积上限（spec/event-size-limit.md）。
 *
 * 三字段齐全是为了**如实报告**（对齐本仓 `snapshot.ts` / `tool-images.ts` 的「超限 ⇒ 拒 + 说清」风格）：
 * 消费方（CLI / 日志检视 / 未来的 HTTP 面）据此能指出「哪类事件、多大、上限多少」。
 */
export class EventTooLargeError extends Error {
  readonly type: string
  readonly bytes: number
  readonly limit: number
  constructor(type: string, bytes: number, limit: number) {
    super(
      `事件体积超限：type=${type} 实际 ${bytes} 字节 > 上限 ${limit} 字节 —— 拒收该事件（真相不可被悄悄改写）。` +
        `若确属合法大载荷，请在 jsonl.ts 的 EVENT_MAX_BYTES_BY_TYPE 里给该类型定上限并写明理由。`,
    )
    this.name = 'EventTooLargeError'
    this.type = type
    this.bytes = bytes
    this.limit = limit
  }
}

/**
 * 断言事件未超上限（**fluent**：通过时原样返回 `event`，便于嵌进调用链 —— 见两处入队点）。
 *
 * 口径（决策 1）= **落盘那一行**的内容字节：`serializeEvent(event)` 去掉末尾 `\n`
 * （含 `$sha256`、不含行分隔符）。直接量那份字符串 ⇒ 与真正写下去的字节**字面同源**
 * （同型先例：`G9-15` 的「唯一组合点」）。
 *
 * 防御：`event` 可能是绕过编译期的脏数据（见 `EventLog.append` 的注释）——`type` 非字符串时按空串
 * 走默认上限，让后续 schema 校验去报「哪里脏」，本函数只负责体积这一件事。
 */
export function assertEventSize(event: SessionEventType): SessionEventType {
  const raw = (event as { type?: unknown } | null)?.type
  const type = typeof raw === 'string' ? raw : ''
  const bytes = Buffer.byteLength(serializeEvent(event), 'utf8') - 1
  const limit = eventMaxBytes(type)
  if (bytes > limit) throw new EventTooLargeError(type, bytes, limit)
  return event
}

// ── 崩溃修复的可观测性（spec/repair-observability.md，G8-25）──
/** 一条修复账（**旁路元数据**，不是会话真相 —— 不进 fold / 不被 loadEvents 读回）。 */
export interface RepairNote {
  /** ISO 8601 时刻。 */
  at: string
  /** 判别式：将来加第二种修复动作用新变体，既有字段不动。 */
  kind: 'torn-tail-repaired'
  /** 1-based 行号（含版本头）。 */
  line: number
  /** 本次截掉的字节数。 */
  droppedBytes: number
  /** 原残行的 JSON 解析失败原因。 */
  reason: string
}

/** 修复账本路径：会话日志旁的**兄弟文件** `<file>.repairs`（对齐 `writerLockFile` 的 `<file>.writer`）。
 *
 * **后缀不落 `.jsonl`**（有意）：全仓 6 处按 `endsWith('.jsonl')` 枚举会话 —— 账本若叫 `*.repairs.jsonl`
 * 会被当成会话，`daluo ls` / `daluo usage` 立刻多出假会话。 */
export function repairLedgerPathOf(file: string): string {
  return `${file}.repairs`
}

/** 追加一条修复账到 `<sessionFile>.repairs`（append-only；父目录缺失自愈，同 `openForAppend`）。
 *
 * **不做 fsync**（有意）：账本是旁路审计材料，不是「事件即真相」那条路 —— 它丢了顶多少一条备注，
 * 不该按会话日志的持久化代价（每次 open+fsync）来收。**写失败也只降级 + 出声、绝不抛**（`spec/side-channel-fail-safe.md`）。 */
export async function recordRepair(sessionFile: string, note: RepairNote): Promise<void> {
  const ledger = repairLedgerPathOf(sessionFile)
  const line = `${JSON.stringify(note)}\n`
  await safeSideChannel('repair-ledger', async () => {
    try {
      await appendFile(ledger, line, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      await mkdir(dirname(ledger), { recursive: true })
      await appendFile(ledger, line, 'utf8')
    }
  })
}

/** 读回修复账（账本不存在 → `[]`；**行损坏 → fail loud**）。
 *
 * 为什么不静默跳过坏行：账本是**审计材料** —— 它的损坏若被当成「没修过」，就正好抹掉了本片要披露的那件事。 */
export async function readRepairs(sessionFile: string): Promise<RepairNote[]> {
  const ledger = repairLedgerPathOf(sessionFile)
  let text: string
  try {
    text = await readFile(ledger, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const notes: RepairNote[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line === undefined || line.trim() === '') continue
    try {
      notes.push(JSON.parse(line) as RepairNote)
    } catch (error) {
      throw new Error(
        `corrupt repair ledger at ${ledger}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return notes
}

/** `repairTornTail` 的**记账版**：截断残行 + 如实留账。
 *
 * 只在**真发生物理修复**时写账（截前/截后 size 相等 ⇒ 无残行可截 ⇒ 不写）—— 干净文件零痕迹。
 * `at` 可注入（epoch ms，缺省 `Date.now()`），供判据做确定性断言。 */
export async function repairTornTailRecorded(file: string, info: TornTailInfo, at?: number): Promise<void> {
  const before = await fileIdentity(file)
  await repairTornTail(file)
  const after = await fileIdentity(file)
  if (before === undefined || after === undefined) return
  const droppedBytes = before.size - after.size
  if (droppedBytes <= 0) return // 没有残行可截 ⇒ 不写账
  await recordRepair(file, {
    at: new Date(at ?? Date.now()).toISOString(),
    kind: 'torn-tail-repaired',
    line: info.line,
    droppedBytes,
    reason: info.reason,
  })
}
