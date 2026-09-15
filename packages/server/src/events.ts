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
  const decoder = new TextDecoder('utf-8')

  const accept = (): boolean => opts.canAccept === undefined || opts.canAccept()

  const emitLine = (line: string): void => {
    const trimmed = line.trim()
    if (trimmed === '') return
    let event: { seq?: unknown } & Record<string, unknown>
    try {
      event = JSON.parse(trimmed) as { seq?: unknown } & Record<string, unknown>
    } catch {
      return // 坏行/撕裂行：跳过（不让一条坏行断了整条流）
    }
    if (typeof event.seq !== 'number' || event.seq <= since) return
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

  while (!opts.signal.aborted) {
    let didWork = false
    // 每 tick 至多 16 个工作单元（排空一轮 或 读一块）——队列没满时能追上大日志，满了立刻停
    for (let i = 0; i < MAX_READS_PER_TICK; i++) {
      if (!accept()) break
      if (drain()) {
        didWork = true
        continue // 手上还有完整行 → 继续发，不必读新字节
      }
      const chunk = readChunk(file, offset, MAX_READ_BYTES)
      if (chunk === undefined) break // 没有新字节（或文件还不存在）
      offset += chunk.length
      pending += decoder.decode(chunk, { stream: true })
      didWork = true
    }
    if (!didWork) await sleep(pollMs, opts.signal)
  }
}

/** 读 [offset, offset+max) 的字节；无新字节/文件不存在/读失败 → undefined。 */
function readChunk(file: string, offset: number, max: number): Buffer | undefined {
  try {
    const size = statSync(file).size
    if (size <= offset) return undefined
    const len = Math.min(max, size - offset)
    const buf = Buffer.allocUnsafe(len)
    const fd = openSync(file, 'r')
    let read = 0
    try {
      read = readSync(fd, buf, 0, len, offset)
    } finally {
      closeSync(fd)
    }
    return read > 0 ? buf.subarray(0, read) : undefined
  } catch {
    return undefined // 文件被删/轮换：下一轮重试，不炸流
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
