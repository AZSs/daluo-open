/**
 * JSONL 事件日志存储层 v1（spec: spec/jsonl-store.md）。
 * 三原则①的落盘侧：append-only JSONL 是唯一事件日志。
 * 纯文件读写：事件 ↔ JSONL 文件，不管理 session 目录/不 mkdir/不写批。
 */
import { appendFile, mkdir, open, readFile, stat, type FileHandle } from 'node:fs/promises'
import { dirname } from 'node:path'

import { SessionEvent, SESSION_EVENT_TYPES, type SessionEvent as SessionEventType } from '../event/schema.ts'
import { 读会话文本, 是压缩会话 } from '../compress.ts'
import { safeSideChannel } from './side-channel.ts'
import { truncateForRollback } from './rollback.ts'
import {
  DALUO_FORMAT_VERSION,
  CorruptLogError,
  SessionFormatUnsupportedError,
  checksumOf,
  parseVersionHeader,
  requireRecord,
  stripBOM,
  verifyEventChecksum,
  type IgnoredEventInfo,
  type TornTailInfo,
} from './jsonl-lines.ts'

/** 行级基础（格式版本 / 版本头 / 校验和 / 行形状）在 `jsonl-lines.ts`——两种真相日志共用一份判据。
 * 反向读尾部在 `jsonl-tail.ts`（预算棘轮的理由里写死的那次拆分）。这里只**再导出**公开面，
 * 调用方（`packages/core/src/internal.ts` 是 `export *`）看到的符号一个不少。 */
export {
  DALUO_FORMAT_VERSION,
  CorruptLogError,
  SessionFormatUnsupportedError,
  parseVersionHeader,
  type IgnoredEventInfo,
  type TornTailInfo,
} from './jsonl-lines.ts'
export { TAIL_READ_CHUNK_BYTES, readTailEvents, type TailReadOptions } from './jsonl-tail.ts'

/** 版本头行（首行）：{ "$daluoFormat": N }，非事件。**三种真相日志共用这一份**——别在别处再写一份。 */
export function versionHeaderLine(): string {
  return JSON.stringify({ $daluoFormat: DALUO_FORMAT_VERSION }) + '\n'
}

/** 把事件序列化成一行 JSONL（末尾带换行）。 */
export function serializeEvent(event: SessionEventType): string {
  return JSON.stringify({ ...event, $sha256: eventChecksum(event) }) + '\n'
}

/** 事件行校验和（为什么是 sha256 前 16 位：见 `jsonl-lines.ts` 的 `checksumOf`）。 */
export function eventChecksum(event: SessionEventType): string {
  return checksumOf(event)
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

/** `EventLog.create` 撞上已存在的非空日志时的**唯一**一句人话（两处判据共用，免得口径漂）。 */
function 已存在日志(file: string, size: number): Error {
  return new Error(
    `EventLog.create: 日志 "${file}" 已存在（${size} 字节）——create 只用于**新建**；` +
      `续写已有会话请用 EventLog.restore（create 会把 seq 从 1 重写，把一份健康日志写坏）`,
  )
}

/**
 * `EventLog.create` 撞上**0 字节**空壳时的文案。
 *
 * 为什么空壳也拒（不是省事，是必需）：空壳有两种来源——**上次写失败回滚留下的**，和
 * **另一个 create 刚 `wx+` 建出来、还没把版本头写下去**。这两种在磁盘上**一模一样**，而放行第二种
 * 的代价是实测到过的：两边都判 `size === 0` ⇒ 各写一次版本头 ⇒ 日志中间多出一行非事件记录，
 * 读回报「corrupt」而不是「被并发写」。所以 create 只认「路径上什么都没有」这一种新建形态。
 * （空壳不会因此变成死路：`EventLog.restore` 照常读它，首次 append 会补版本头。）
 */
function 空壳冲突(file: string): Error {
  return new Error(
    `EventLog.create: 日志 "${file}" 已存在（0 字节空壳：上次写失败留下的，或另一个 create 正在建）` +
      `——create 只用于**新建**；这份路径请用 EventLog.restore 续写（空壳会在首次 append 时补写版本头），或删掉它再新建`,
  )
}

/**
 * `EventLog.create` 的**早退检查**（issue #23）：路径上已经有任何东西 ⇒ 立刻抛。
 *
 * 为什么早退和有 `wx+` 独占建（见 `openForAppend`）**两条都要**：早退管「一路顺风的错用」——
 * `create` 撞上已有日志时，调用方往往在 `create` 之后就把内存态当空会话用、第一条 seq=1 才炸，
 * 报错点离原因很远；独占建管**并发**——两个 create 同时过这道检查、同时想建，内核只会让一个赢。
 */
export async function assertFreshCreateTarget(file: string): Promise<void> {
  let size: number
  try {
    size = (await stat(file)).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  throw size > 0 ? 已存在日志(file, size) : 空壳冲突(file)
}

/**
 * 以 append 模式打开文件；`新建: true` 时用 **`wx+`（O_CREAT|O_EXCL）独占建**（issue #23）。
 *
 * 为什么要独占建：`EventLog.create` 此前不查磁盘 ⇒ 两个 create 并发 append 同一路径时**两个都成功**，
 * 各自写一次版本头（磁盘上出现非事件行），读回报的是 zod 错而不是「文件被并发写」。
 * 独占建把「谁是第一个」交给内核判：第二个拿到 `EEXIST`，进而报一条人话。
 *
 * `EEXIST` **一律拒**（非空 ⇒ 已有日志；0 字节 ⇒ 不知道是谁的空壳，见 `空壳冲突`）——半吊子的
 * 「空壳就复用」正是上面那个竞态：实测两轮读数 `1/2` 与 `2/2`（2 个版本头）。
 */
export async function openForAppend(file: string, opts: { 新建?: boolean } = {}) {
  // **压缩件不可 append**（`G3-42`）：混排两种编码 ⇒ 读侧必坏。要续跑先解压。
  if (是压缩会话(file)) {
    throw new Error(`会话日志是压缩件（${file}）——不能往压缩文件里追加；先解压：daluo session decompress <文件>`)
  }
  if (opts.新建 === true) return openExclusively(file)
  try {
    return await open(file, 'a+', FILE_MODE)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    await mkdir(dirname(file), { recursive: true })
    return await open(file, 'a+', FILE_MODE)
  }
}

/** `openForAppend({ 新建: true })` 的实现：`wx+` 独占建，父目录缺失补建后重试一次。 */
async function openExclusively(file: string, 重试 = 0): Promise<FileHandle> {
  try {
    return await open(file, 'wx+', FILE_MODE)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (重试 < 2 && code === 'ENOENT') {
      // 父目录不存在（`restore` 对不存在的文件静默返回空会话，目录可能压根没建过）
      await mkdir(dirname(file), { recursive: true })
      return openExclusively(file, 重试 + 1)
    }
    if (code !== 'EEXIST') throw error
    let 大小: number
    try {
      大小 = (await stat(file)).size
    } catch (statError) {
      // 刚被删掉（另一个进程的清理）：再抢一次，抢不到就如实报错
      if (重试 < 2 && (statError as NodeJS.ErrnoException).code === 'ENOENT') return openExclusively(file, 重试 + 1)
      throw statError
    }
    throw 大小 > 0 ? 已存在日志(file, 大小) : 空壳冲突(file)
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
  // 逐条过体积上限（G3-34）：批内任一条超限 ⇒ 整批 reject、一个字节都不写（不是绕过口）。
  // 顺序有意：**先过体积、再整批校验**——超限的夹具常常本身就不是完整事件，
  // 先跑 schema 会把「这条太大」报成「这条不合契约」（错的归因，判据也会先红在别的断言上）。
  const lines = events.map((e) => serializeEvent(assertEventSize(e)))
  await 整批校验(file, events) // issue #24：schema / 批内连续 / 与文件衔接，全部在落盘之前
  return appendLines(file, lines, expected)
}

/**
 * 批量写的**写前校验**（issue #24）：批内任一条不合法 ⇒ 整批拒收，一个字节都不写。
 *
 * 为什么单条路径（`EventLog.append`）有校验、批量路径却曾经没有：`appendEvents` 是「成批已知合法」
 * 的假设成立的快捷通道（fork / 摘要 / 导入），调用方是内部代码 ⇒ 只过了体积上限。但它是**公开的
 * 落盘入口**（`@daluo/core/internal` 导出，`spec/jsonl-io-discipline.md` 的写面清单里有它）：
 * 调用方给一批「seq 乱序 / 重复 / 从 3 起」的事件，此前会**原样写进日志**，然后在下次 `restore`
 * 时才炸——那时代码早就离开了现场，日志已经坏了（要人工修）。
 *
 * 三条判据，都只读不写：
 * ① 每条过 `SessionEvent.safeParse`（与 `EventLog.append` 同一条 zod 单一来源）；
 * ② 批内 seq 逐条 +1；
 * ③ 首条 seq === 文件的 `lastSeenSeq + 1`（空/不存在 → 1）。
 * 判据③用的是**读侧那份** `loadEventsDetailed`：seq 的「真相」只在这里算一次，写侧不另写一套口径
 * （否则两侧对「首条必须为 1」「torn tail 之后从哪接着写」会各说一套）。
 */
async function 整批校验(file: string, events: readonly SessionEventType[]): Promise<void> {
  events.forEach((event, i) => {
    const 结果 = SessionEvent.safeParse(event)
    if (!结果.success) {
      throw new Error(
        `appendEvents: 第 ${i + 1} 条事件不合契约（${结果.error.issues.map((issue) => issue.message).join('; ')}）` +
          `——整批拒收，一个字节都不写`,
      )
    }
    const 前一条 = events[i - 1]
    if (前一条 !== undefined && event.seq !== 前一条.seq + 1) {
      throw new Error(
        `appendEvents: 批内 seq 不连续（第 ${i} 条 seq=${前一条.seq}，第 ${i + 1} 条 seq=${event.seq}）` +
          `——整批拒收，一个字节都不写`,
      )
    }
  })
  // 判据③要读文件：空批已在调用方返回，这里 lines 非空。
  const { lastSeenSeq } = await loadEventsDetailed(file)
  const 首条 = events[0]!
  if (首条.seq !== lastSeenSeq + 1) {
    throw new Error(
      `appendEvents: 首条 seq=${首条.seq} 与文件 "${file}" 不衔接（已有最大 seq=${lastSeenSeq}，` +
        `须从 ${lastSeenSeq + 1} 起）——整批拒收，一个字节都不写`,
    )
  }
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
  /** `新建: true` ⇒ 这次写必须**独占建**文件（`EventLog.create` 的首次 append，见 openForAppend）。 */
  opts: { 新建?: boolean } = {},
): Promise<FileIdentity> {
  // 非空批保证有返回身份（appendLines 的返回即此）
  return (await appendLines(file, [serializeEvent(event)], expected, opts))!
}

/** 把若干**已序列化**的行一次性追加到文件末尾（单次 write + 单次 fsync；`stat` 也在 try 里 ⇒ open 之后任何失败都会 close）。 */
/**
 * **一次 write 不一定写完**（`2026-12-04` 外部只读审计 `session-truth.md` 第 1 条）。
 *
 * POSIX `write(2)` 允许少写：磁盘满、被信号打断、单次写入量超过实现上限。Node 的
 * `FileHandle.write(string)` **不替调用方重试**，只把真实落了几个字节放在 `bytesWritten` 里。
 * 原来这里把返回值整个丢掉、紧跟 `sync()` 就置 `success = true` —— 于是「写了一半」被当成成功：
 * 残行进日志、回滚不触发，下次加载才发现末行是半截，而那时那行**已经没法恢复**。
 *
 * 做法：按 `bytesWritten` 往前推，直到写完。`bytesWritten === 0` 且还有剩余 ⇒ 立刻抛
 * （继续循环会变成死等；抛了才会走 `finally` 的回滚把这次 append 的字节撤掉）。
 */
export async function 写完全(
  句柄: { write(数据: Buffer, ...其余: never[]): Promise<{ bytesWritten: number }> },
  数据: string,
  /** 每次成功写入后回调**累计已写字节**（给回滚用：只有「写前 + 已写」等于当前大小才敢截断）。 */
  进度?: (已写: number) => void,
): Promise<void> {
  /**
   * **按字节推进，就必须按字节切片**（2026-12-04 第三轮对抗自查抓到的真 bug）。
   * 第一版写的是 `数据.slice(已写)` + `已写 += bytesWritten` —— 把**字节数**当**UTF-16 码元**索引用，
   * 纯 ASCII 时两者相等所以判据全绿，一遇中文就错：`"中A"`（2 码元 / 4 字节）首轮落 3 字节 ⇒
   * `已写=3 >= length=2` ⇒ 当场判「写完了」，而 `"A"` 一个字节都没出去。
   * 现在统一在 `Buffer` 上做：`Buffer.from(...)` 之后 `length` 与 `bytesWritten` 是同一把尺子。
   */
  const 全部 = Buffer.from(数据, 'utf8')
  let 已写 = 0
  while (已写 < 全部.length) {
    let bytesWritten: number
    try {
      ;({ bytesWritten } = await 句柄.write(全部.subarray(已写)))
    } catch (错误) {
      // **写入本身抛**（可能已经落了一部分字节，但落了多少我们不知道）⇒ 打标记，
      // 让回滚知道「这次的字节数不可知」，退回无条件截断（那些字节只能当是我们自己的）。
      const 标记 = 错误 instanceof Error ? 错误 : new Error(String(错误))
      ;(标记 as Error & { 写入中断?: true }).写入中断 = true
      throw 标记
    }
    if (!(bytesWritten > 0)) {
      throw new Error(`EventLog: 写入返回 0 字节（已写 ${已写}/${全部.length}）——磁盘满或写入被拒，拒绝把残写入当成功`)
    }
    // 契约违约（句柄/桩说谎）：越过剩余长度会让循环直接退出，等于把残写当成功 —— 正是本函数要治的病。
    // 不 clamp：clamp 会把「库在说谎」变成静默残写。
    if (bytesWritten > 全部.length - 已写) {
      throw new Error(`EventLog: 写入返回 ${bytesWritten} 字节但只剩 ${全部.length - 已写}（已写 ${已写}/${全部.length}）——句柄违反了 write 契约`)
    }
    已写 += bytesWritten
    进度?.(已写)
  }
}

async function appendLines(
  file: string,
  lines: readonly string[],
  expected?: FileIdentity,
  opts: { 新建?: boolean } = {},
): Promise<FileIdentity | undefined> {
  if (lines.length === 0) return fileIdentity(file)
  const handle = await openForAppend(file, opts)
  let 写前 = -1 // <0 = 还没决定写盘（没写就不回滚）
  let 已写 = 0 // 本次**确认**落盘的字节（回滚判据：写前 + 已写 必须等于当前大小）
  let 写入中断 = false // 写调用自己抛 ⇒ 落了多少不可知（见 `写完全` 里的标记）
  let success = false
  try {
    const before = await handle.stat()
    if (expected && (before.dev !== expected.dev || before.ino !== expected.ino || before.size !== expected.size)) {
      // **具名错误**（2026-12-02）：裸 `Error` 在 HTTP 面只能被兜成 500 `internal`，而这是「别的写者正在写」
      // 的并发冲突——等那一轮结束就能重试。服务端据此映射 409 `busy`（见 `error-classify.ts`）。
      throw new LogExternallyModifiedError(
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
    // 整批落盘（批内行已在调用方保证合法）：**按返回值补写**，写全了才 sync —— 见 `写完全`。
    try {
      await 写完全(handle, payload + lines.join(''), (n) => {
        已写 = n
      })
    } catch (错误) {
      写入中断 = (错误 as Error & { 写入中断?: true }).写入中断 === true
      throw 错误
    }
    await handle.sync()
    success = true
    // 回传写完后的身份，供 EventLog 更新预期值（下次 append 据此校验）
    const after = await handle.stat()
    return { dev: after.dev, ino: after.ino, size: after.size }
  } finally {
    if (!success && 写前 >= 0) {
      // 只在「写前 + 本次已写」等于当前大小时才截：否则说明有别的写者在窗口里追加过，
      // 无条件截会把**别人成功写下的行**一起吃掉（不可恢复，比留残行糟）。
      // 写调用自己抛 ⇒ 落了多少不可知，退回无条件截断（那些字节只能当是我们自己的）；
      // 否则只在「写前 + 已写」等于当前大小时才截：对不上说明有别的写者在窗口里追加过。
      await truncateForRollback(file, 写前, handle, 写入中断 ? undefined : 写前 + 已写)
    }
    await handle.close()
  }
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

/**
 * 截掉文件末尾的 torn tail 残行（G3）：默认保留到最后一个 `\n` 为止。
 *
 * 由 `EventLog.restore` 在检测到截断后调用——否则残行会在下次 append 时变成「中间损坏行」，
 * 使会话在下一次启动时彻底不可读（本次容忍反成陷阱）。
 *
 * **`残行行号`（1-based，含版本头）给了就按它截**（issue #33）：`lastNewline + 1` 只对「末字节不是
 * 换行」的残行成立；残行**带结尾换行**（编辑器/同步脚本/手工 `echo >>` 写出）时，最后一个换行之后
 * 什么都没有，于是旧实现什么都不截 —— 该行留在文件里，下一笔 append 追在它后面就把它变成中间损坏行。
 * 判据改成「截到那个**不完整事件行的起始字节**」，两种残行走同一条修复路径。
 *
 * 安全前提：调用方已确认那一行是物理残行（JSON 解析失败且前面有完整事件）。
 */
export async function repairTornTail(file: string, 残行行号?: number): Promise<void> {
  const handle = await open(file, 'r+')
  try {
    const { size } = await handle.stat()
    if (size === 0) return
    const buf = Buffer.alloc(size)
    await handle.read(buf, 0, size, 0)
    /**
     * **给了行号就只按行号截，且该行已不是残行时直接放弃**（P1，2026-11-29 最终对抗审查）：
     * 调用方读到的残行可能已被别的进程修好、并在同一行号上追加了一条**完整事件**（文件无尾换行时，
     * 「最后一个换行+1」正好是这条事件的起点）。旧实现会 fallback 到 lastNewline+1 ⇒ **删掉一条
     * 已成功返回 `ok` 的事件**，还把这次丢失记进 `.repairs`。行号是「读时快照」，不能凭它删当前文件。
     * 只有没给行号的旧调用才保留 lastNewline 口径（它们只用于「末字节不是换行」的残行）。
     */
    let 截到: number
    if (残行行号 === undefined) {
      截到 = buf.lastIndexOf(0x0a) + 1
    } else {
      const 起 = 残行起始(buf, 残行行号)
      if (起 === undefined) return // 该行已不存在/已是合法事件：stale 修复，什么都不删
      截到 = 起
    }
    if (截到 === size) return // 没有残行可截（干净文件零痕迹）
    await handle.truncate(截到)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** `line`（1-based）那一行在 `buf` 里的**起始字节偏移**；行号越界 → `undefined`（调用方退回旧口径）。 */
function 行起始字节(buf: Buffer, line: number): number | undefined {
  if (line <= 1) return 0
  let 已见 = 1
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] !== 0x0a) continue
    已见 += 1
    if (已见 === line) return i + 1
  }
  return undefined
}

/** 那一行**确实是残行**（非空且 JSON 解析失败）时给它的起始字节；否则 `undefined`。
 *
 * 为什么在截断前还要复核一次：`repairTornTail` 是公开的低层原语，调用方传错行号（或文件已经
 * 被别的进程修好）时**不能凭一个数字就删掉一行合法事件**。判据就是 torn tail 自己的定义
 * （物理写一半 ⇒ JSON 解析失败），与 `loadEventsDetailed` 的容忍判据同一份。 */
function 残行起始(buf: Buffer, line: number): number | undefined {
  const 起 = 行起始字节(buf, line)
  if (起 === undefined) return undefined
  const 换行 = buf.indexOf(0x0a, 起)
  const 文本 = buf.subarray(起, 换行 < 0 ? buf.length : 换行).toString('utf8')
  if (文本.trim() === '') return undefined
  try {
    JSON.parse(文本)
    return undefined // 合法事件行：不截
  } catch {
    return 起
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
    // 剥首行 BOM（issue #26）：Windows 侧写的 `\uFEFF` 会让 `JSON.parse` 把**健康**日志判成损坏。
    text = stripBOM(await 读会话文本(file))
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
        // 版本比本 build 新 = 「文件没坏，是比代码新」——用 `SessionFormatUnsupportedError`（同未知事件类型），
        // 服务端据此映射成 `409 unsupported-format`，而不是让人以为日志坏了（issue #28）。文案逐字不动：
        // CLI 的 `errors.ts` 按 `/format version|需升级以读取/` 认这一档（判据依赖那句原文）。
        throw new SessionFormatUnsupportedError(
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
  // **首条 seq 必须是 1**（issue #15）：此前 `lastSeenSeq > 0` 这个前置条件让「截头日志」静默通过 ——
  // 首条 seq=5 的日志 restore 出来是个「少了前 4 条」的会话，谁也看不出来，续写还从 8 接着写。
  // 和版本头判据（`jsonl-lines.ts` 的 `parseVersionHeader`，#16）组合起来就是**静默少一整轮**：
  // 首事件被当版本头吞掉，剩下那条 seq=2 又因本项缺失被放行。两条都得堵。
  const 断言首条seq = (seq: number, 行号: number): void => {
    if (lastSeenSeq !== 0 || seq === 1) return
    throw new CorruptLogError(
      `corrupt session log at ${file}:${行号}: 首条事件 seq 必须是 1（收到 ${seq}）——` +
        `日志被截头了：前 ${seq - 1} 条已丢失，在空洞上续写会造出看不见的缺口`,
    )
  }
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]
    if (line === undefined || line.trim() === '') continue
    let raw: Record<string, unknown>
    try {
      // `null` / `123` / `[]` 都能被 `JSON.parse` **成功**解析出来，而下游按对象取字段 ⇒ 曾经塌成
      // `TypeError: Cannot read properties of null`（issue #21）。非对象 = 逻辑脏数据，不是崩溃残行。
      raw = requireRecord(JSON.parse(line), `corrupt session log at ${file}:${i + 1}`)
    } catch (error) {
      // 只有 **JSON 解析失败**（SyntaxError）才是「物理写一半」。上面那条非对象错误要原样抛出去，
      // 不能落进「末行容忍」——`null` 是能完整写出来的字节序列，它坏在形状不在截断。
      if (!(error instanceof SyntaxError)) throw error
      // 仅**末行**且**前面已有成功解析的事件**才容忍——
      // 崩溃残行必然追加在完整日志之后；整个文件都不是 JSON（如 `not-json`）是真损坏，必须暴露。
      if (tolerate && i === lastContentIdx && events.length > 0) {
        opts.onTruncated?.({
          file,
          line: i + 1,
          reason: error instanceof Error ? error.message : String(error),
        })
        break // 截断至此（其后不可能有完整事件）
      }
      throw new CorruptLogError(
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
        if (seq !== undefined) {
          断言首条seq(seq, i + 1)
          if (seq > lastSeenSeq) lastSeenSeq = seq
        }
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
      throw new CorruptLogError(
        `corrupt session log at ${file}:${i + 1}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    // seq 单调唯一校验（审计 B10）：并发写坏（如 1,2,1,2）或重复 append 的日志，
    // 若在此静默放行，restore 后**每条 append 都会抛 seq 不单调**——会话「能读不能续写」，
    // 且故障延后到下一次交互才爆。故在读取时 fail loud。
    // seq 单调校验按「见到过」的 seq 比（不是数组末条）：跳过 ignorable 事件后仍有空档，
    // 按末条比会把**合法日志**误判成损坏（空档是设计允许的）。
    断言首条seq(parsed.seq, i + 1)
    if (lastSeenSeq > 0 && parsed.seq !== lastSeenSeq + 1) {
      throw new CorruptLogError(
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
/**
 * 日志文件在本次写入前**已被别的写者改动**（`dev/ino/size` 与预期不符）。语义是「并发写者冲突」而不是
 * 「内部错误」：等那一轮结束就能重试，所以 HTTP 面映射 409 `busy`（与 `WriterBusyError` 同一处置）。
 */
export class LogExternallyModifiedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LogExternallyModifiedError'
  }
}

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
  // 按 `info.line` 截（不是按「最后一个换行」）：残行**带结尾换行**时两者才分得开（issue #33）
  await repairTornTail(file, info.line)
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
