/**
 * SSE 事件流（spec/web-transport.md §5）：把「按 seq 读会话日志」做成一条服务端游标。
 *
 * 为什么是 SSE 而不是 WebSocket：会话真相是 JSONL append-only + 纯函数 fold ⇒ **断线重连 = 重放**，
 * 不需要双向多路复用。整条流就是一个游标：先按 `since` 重放，再跟随追加。
 *
 * 三个必须写对的点（都配了测试）：
 * 1. **路径门**：`session` 是唯一由用户输入决定文件路径的参数 ⇒ 只接受会话目录下的 `.jsonl`，越界即拒。
 * 2. **帧安全**：`data` 用单行 JSON（换行会被转义）⇒ 事件正文里的换行不可能截断帧。
 * 3. **只读完整行**：写方 append 到一半时，半个 JSON **不能**当事件发出去。
 */
import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { basename, join, sep } from 'node:path'

import { isWithinDir } from '@daluo/core/internal'

/** 轮询间隔（本机场景够快；不用 fs.watch 是为了跨平台行为一致、且不会被编辑器原子替换搞乱）。 */
export const DEFAULT_POLL_MS = 250

/** 心跳间隔：对端没了就结束（本机场景的探活，不是为穿代理）。 */
export const HEARTBEAT_MS = 15_000

/**
 * 单次读取上限（内存与日志大小解耦的关键）：自审实测过反面——一次把「自上次读以来的增量」全读进来，
 * 首读就是整个文件大小（46MB 日志 → 每连接堆积 95MB）。现在每次最多 256KiB，
 * 队列没满才继续读下一块（每 tick 至多 `MAX_READS_PER_TICK` 块 ⇒ 追加快、内存有界）。
 */
export const MAX_READ_BYTES = 256 * 1024
const MAX_READS_PER_TICK = 16

/**
 * 把 `session` 参数解析成会话日志绝对路径；**越界/非 `.jsonl` 直接抛**（调用方转 400）。
 *
 * 三道，缺一不可（2026-09-15 独立自审证伪过前两道不覆盖的情况）：
 * 1. `basename`：参数**本来就不该含路径分隔符**——直接要求「传进来的就是纯文件名」，比「解析后比前缀」
 *    少一整类绕过（`..`、盘符、`\` 混用、双重编码）。
 * 2. `isWithinDir`：第二道（防将来有人放宽成允许子路径）。
 * 3. **`realpath` 后再判包含**（自审实测的洞）：`isWithinDir` 先做**字符串**包含判定就 `return true`，
 *    realpath 分支走不到 ⇒ 会话目录里一个指向 `/etc/...` 的 `x.jsonl` **软链**能读到目录外文件。
 *    存在则必须 `realpath(file)` 落在 `realpath(目录)` 之内；文件还不存在（UI 常在会话创建前订阅）
 *    则校验父目录——此时不存在软链，且 basename 已排除分隔符。
 */
export function resolveSessionFile(sessionsDir: string, name: string): string {
  if (name.trim() === '') throw new Error('session 必填（会话文件名，形如 s-123.jsonl）')
  if (name !== basename(name)) throw new Error(`session 只能是文件名（不含路径分隔符）：${name}`)
  if (!name.endsWith('.jsonl')) throw new Error(`session 必须是 .jsonl：${name}`)
  const file = join(sessionsDir, name)
  if (!isWithinDir(sessionsDir, file)) throw new Error(`session 越界：${name}`)
  const realDir = tryRealpath(sessionsDir)
  if (existsSync(file)) {
    const real = tryRealpath(file)
    if (realDir !== undefined && real !== undefined && !(real === realDir || real.startsWith(realDir + sep))) {
      throw new Error(`session 指向会话目录之外（符号链接？）：${name}`)
    }
  }
  return file
}

/** `realpathSync` 的可空包装（目录/文件还不存在时返回 undefined，不抛）。 */
function tryRealpath(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

/** 一帧 SSE：`id` 用事件的 **seq**（断线重连时浏览器带 `Last-Event-ID` 回来，据此续发，不重不漏）。 */
export function eventFrame(event: { seq: number } & Record<string, unknown>): string {
  // JSON.stringify 会把正文里的换行转义成 \n ⇒ data 永远是单行（注入面）
  return `id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`
}

/** 心跳（SSE 注释行）：对端关闭时 write 会失败 → 调用方据此收尾。 */
export const HEARTBEAT_FRAME = ': ping\n\n'

/**
 * 坏行的**可见**注释帧（SSE 注释行，EventSource 客户端会忽略，人/调试器看得见）。
 * 自审发现：跳过坏行原本是**完全静默**的——一行合法 JSON `null` 还会让整条流炸掉（见 emitLine）。
 * 静默丢事件与显式说明的差别很大，故坏行一律留一条注释（协议面不变，不影响客户端）。
 */
export function skippedFrame(reason: string): string {
  return `: skipped malformed line (${reason})\n\n`
}

/** 日志被截断/轮换（违反 append-only 假设）→ 游标重置，且必须**说出来**（否则客户端以为连上了却没数据）。 */
export const RESET_FRAME = ': log truncated or rotated; replaying from start\n\n'

export interface FollowOptions {
  /** 只发 seq **大于**它的帧（缺省 0 = 全量重放）。 */
  since?: number
  onFrame: (frame: string) => void
  /** 客户端断开时中止（适配器把 node 的 close 转成它）。 */
  signal: AbortSignal
  /**
   * **背压**：返回 false 时暂停读取（缺省恒 true）。消费者队列满时返回 false ⇒ 游标**不前进**，
   * 于是既不丢帧也不堆积（自审实测过反面：无视队列时一个不读的客户端堆积约 2× 文件大小，
   * 46MB 日志 → 95.7MB，三连接 → 286MB）。
   */
  canAccept?: () => boolean
  /**
   * **背压唤醒**：`canAccept()` 为 false 时等它——由载体在消费者腾出空间时触发
   * （ReadableStream 的 `pull`）。缺省 1ms 轻让。
   *
   * **绝不能用 `pollMs` 顶替**（自审实测的反面）：那会把重放限速到 ~4–8 帧/秒
   * （1000 事件 125 秒，而 `canAccept` 恒 true 时只要 2ms）——队列腾空没有任何唤醒源，
   * 只能等下一次轮询，于是「背压暂停」被错当成「没新数据」。
   */
  nextDemand?: (signal: AbortSignal) => Promise<void>
  /** 日志被截断/轮换、游标已重置时调用（载体发 `RESET_FRAME`；也让测试能断言）。 */
  onReset?: () => void
  pollMs?: number
}

/**
 * 从 `file` 重放（`since` 之后）并跟随追加，直到 `signal` 中止。
 *
 * 细节都是踩过才知道要的：
 * - **文件还不存在**也在等（UI 常在会话创建前就订阅）；不报错、不退出。
 * - **只读完整行**：尾部没有 `\n` 的部分留在 `carry` 里等下一次读（半个 JSON 不发）。
 * - **坏行跳过**：非 JSON / 半截被撕裂（`spec/jsonl-store.md` 的 torn tail）不能让整条流炸掉。
 * - **只读新增字节**：记字节偏移，每次只读增量（不在服务端累积整份日志）。
 * - **单调 seq**：`since` 过滤按事件自身的 seq（日志真值），不是自造的计数器。
 */
export async function followSession(file: string, opts: FollowOptions): Promise<void> {
  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS
  const since = opts.since ?? 0
  let offset = 0 // 已从文件**读走**的字节
  let pending = '' // 已解码、还没发出去的文本
  // **同一个流式解码器**：跨块被切开的多字节序列会留在解码器内部等下一块——
  // 用 `Buffer.toString('utf8')` 逐块解会在 256KiB 边界把汉字变成 U+FFFD（2026-09-15 自审实测）。
  let decoder = new TextDecoder('utf-8')

  const accept = (): boolean => opts.canAccept === undefined || opts.canAccept()
  const waitDemand = opts.nextDemand ?? ((signal: AbortSignal) => sleep(1, signal))

  const emitLine = (line: string): void => {
    const trimmed = line.trim()
    if (trimmed === '') return
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      opts.onFrame(skippedFrame('not-json')) // 坏行/撕裂行：跳过（不让一条坏行断了整条流）
      return
    }
    // `null` / 数字 / 字符串都是**合法 JSON**，但不是事件对象。自审实测：直接取 `parsed.seq` 会抛
    // `TypeError: Cannot read properties of null`，而 drain/主循环没有 catch ⇒ 整条流 reject、
    // 经端点又被 `.catch(()=>undefined)` 吞成**干净的 EOF**——`null` 之后的事件全丢且客户端无从察觉。
    // （`typeof null === 'object'`，故 null 必须显式判。）
    if (typeof parsed !== 'object' || parsed === null) {
      opts.onFrame(skippedFrame('not-an-event-object'))
      return
    }
    const event = parsed as { seq?: unknown } & Record<string, unknown>
    if (typeof event.seq !== 'number') {
      // 首行**格式头**（`{"$daluoFormat":N}`）是已知且预期的一行，静默跳过——
      // 它**不是**坏行（初版把它当坏行发了注释，于是每条流都以一条噪音开头，还被老用例抓到）。
      if (!('$daluoFormat' in event)) opts.onFrame(skippedFrame('no-seq'))
      return
    }
    if (event.seq <= since) return // seq 合法但已发过 → 静默（正常重连去重）
    opts.onFrame(eventFrame(event as { seq: number } & Record<string, unknown>))
  }

  /**
   * 把 `pending` 里的**完整行**尽量发出去；队列满就停在当前行（剩余留在 `pending`）。
   * 返回是否消费了任何东西——**关键**：排空不依赖「又读到了新字节」，
   * 否则文件读完后停在 `pending` 里的行永远发不出去（自审实测：100 事件只发出 1 帧）。
   */
  const drain = (): boolean => {
    let progressed = false
    for (;;) {
      const idx = pending.indexOf('\n')
      if (idx === -1) break // 没有完整行（半行不算，等写方补完）
      if (!accept()) break // 队列满：停在这行，下一轮继续
      const line = pending.slice(0, idx)
      pending = pending.slice(idx + 1) // 先消费再发（坏行/旧行也要前进，不然会卡死）
      emitLine(line)
      progressed = true
    }
    return progressed
  }

  let identity: string | undefined // 文件身份（dev:ino）——用来发现轮换

  while (!opts.signal.aborted) {
    // **队列满 ⇒ 等消费者腾空间，绝不睡时钟**（自审实测的反面：睡 pollMs 会限速到 8 帧/秒）
    if (!accept()) {
      await waitDemand(opts.signal)
      continue
    }
    let didWork = false
    // 每 tick 至多 16 个工作单元（排空一轮 或 读一块）——队列没满时能追上大日志，满了立刻停
    for (let i = 0; i < MAX_READS_PER_TICK; i++) {
      if (!accept()) break
      if (drain()) {
        didWork = true
        continue // 手上还有完整行 → 继续发，不必读新字节
      }
      const res = readChunk(file, offset, MAX_READ_BYTES, identity)
      if (res.identity !== undefined) identity = res.identity
      if (res.reset === true) {
        // 文件被截断或轮换（**违反 append-only 假设**）。不处理会有两种坏结局（自审实测）：
        // offset 越过新文件大小 → **永久停摆**；文件再长过旧 offset → 从旧偏移的字节中间续读、**静默丢帧**。
        // 故重置游标从 0 重放，并发一条注释帧说明（客户端按 seq 去重，重复收比静默丢好）。
        offset = 0
        pending = ''
        decoder = new TextDecoder('utf-8') // 换文件要换解码器（旧的可能存着残缺多字节序列）
        opts.onReset?.()
        didWork = true
        continue
      }
      if (res.chunk === undefined) break // 没有新字节（或文件还不存在）
      offset += res.chunk.length
      pending += decoder.decode(res.chunk, { stream: true })
      didWork = true
    }
    // 有进展就只**让出**事件循环（不睡时钟）；真没新数据才按 pollMs 轮询等 append。
    // 队列满的那条路在上面已经走了唤醒——三种「停」的原因分开对待，是这次自审的核心修法。
    if (didWork) await sleep(0, opts.signal)
    else await sleep(pollMs, opts.signal)
  }
}

/**
 * 读 [offset, offset+max) 的字节。
 * （导出供单测：`max` 被尊重是「内存与日志大小解耦」的唯一保证，自审的变异记录显示它此前没有被任何用例钉住。）
 *
 * - `chunk` 有值 = 读到新字节；都无 = 无新字节/文件不存在/读失败（下一轮重试，不炸流）。
 * - `reset: true` = **文件被截断或轮换**（`dev:ino` 变了，或大小缩到 offset 之前）→ 调用方重置游标。
 *   没有这一条时，跟随中的文件一旦被截断就会永久停摆或静默丢帧（自审实测）。
 */
export function readChunk(
  file: string,
  offset: number,
  max: number,
  lastIdentity: string | undefined,
): { chunk?: Buffer; identity?: string; reset?: boolean } {
  try {
    const stats = statSync(file)
    const identity = `${stats.dev}:${stats.ino}`
    if (lastIdentity !== undefined && identity !== lastIdentity) return { identity, reset: true }
    if (stats.size < offset) return { identity, reset: true }
    if (stats.size <= offset) return { identity }
    const len = Math.min(max, stats.size - offset)
    const buf = Buffer.allocUnsafe(len)
    const fd = openSync(file, 'r')
    let read = 0
    try {
      read = readSync(fd, buf, 0, len, offset)
    } finally {
      closeSync(fd)
    }
    return read > 0 ? { chunk: buf.subarray(0, read), identity } : { identity }
  } catch {
    return {} // 文件被删：下一轮重试，不炸流
  }
}

/** 可被 signal 提前唤醒的 sleep（否则断连后最长要等一个 poll 周期才收尾）。 */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
