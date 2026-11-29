/**
 * 文件状态门（对齐上游 claudecode file_unchanged/读后 mtime 防陈旧）：dispatch 层统一文件门——
 * read 去重 stub、write/edit 的 read-first + 防陈旧（读后被外部/自身改 → 拒重读）。进程内**按会话**（可丢弃）。
 * 对齐上游 claudecode：Read file_unchanged 去重、Write/Edit 读后 mtime 变拒（code3/7）。
 * 纯逻辑 + fs.stat（mtime），可单测。真「语义层」在工具内（去重 stub 内容、错误文案），门决定放行/拒/去重。
 */
import { readFile, stat } from 'node:fs/promises'
import { READ_FILE } from './tools/names.ts'
import { 字节指纹 } from './content-hash.ts'

/** 内容基线快照上限：超过只存 hash（片段 diff 用不到整份大文件时不该把内存当缓存用）。 */
export const 内容基线上限 = 32 * 1024

/** 一次 read 的窗口（offset 1 基行 / limit 行数；整读两者皆缺省）。 */
export interface ReadSlice {
  offset?: number
  limit?: number
}

/** 文件戳：mtime/size/内容指纹（stale 判定）+ 上次 read 窗口 + dirty（我方 write/edit 后内容已非上次 read → 去重失效）。 */
export interface FileStamp {
  mtimeMs: number
  /**
   * 读时的字节大小。与 mtime 一起构成**乐观并发控制（S1）**的廉价判据：
   * 只比 mtime 会漏「mtime 回拨 / 同毫秒替换」（rsync/恢复工具/快速连续写都会）。
   * **必填**：可选会让未来新构造点漏填时静默跳过 size 判据。
   */
  size: number
  slice?: ReadSlice
  dirty: boolean
  /**
   * **完整读时**的磁盘字节指纹（issue #90 外部改动提醒的内容基线；局部读没有）。
   * 写入/编辑后**清掉**（那之后的内容变化是我方造成的，不该被报成「外部改动」）。
   */
  contentHash?: string
  /** 完整读时的 UTF-8 内容快照（≤ `内容基线上限`；用于变动片段 diff；大文件/非 UTF-8 只有 hash）。 */
  content?: string
  /**
   * 这一戳来自**shell 查看**（`cat <文件>`，`G2-10`），不是 `read_file`。
   * 用途：① 满足 write/edit 的 read-first（模型确实看过内容）；② 防陈旧照旧（mtime 比得上）；
   * ③ **不参与 read 去重** —— 一次 `read_file` 不该因为「之前 cat 过」而被换成「内容未变」的 stub
   *    （那是把 shell 输出当成 read_file 的窗口，会让模型以为读过、其实手里没有结构化结果）。
   */
  viaShell?: boolean
}

/** run 态文件状态表（ctx 装配，单 run 跨 tool 轮共享；跨 run 重置）。 */
export type FileState = Map<string, FileStamp>

/**
 * 一个**会话**的文件门状态（2026-10-22 改：跨 run 存活，不再按 run 新建）。
 *
 * **改判的依据在真实会话日志里**（79 份本仓会话，`daluo/.daluo/sessions`）：`edit 需先 read_file`
 * 一共出现 10 次，其中 **8 次是同路径之前确实读过**——只是那次 read 在**上一轮**（上一个 run），
 * 而 readSet 随 run 重建 ⇒ 拒。同一份日志里 `read_file` 调用 154 次，`cua-driver.ts` 被整份读了 36 次。
 * 模型的应对就是再读一遍：白烧 token、白等多一个来回，而文案还写着「需先 read_file」（它读过了）。
 *
 * **原裁定「跨 run 重新 read 更安全」（`spec/edit-tool.md:87`）不成立**：防陈旧靠的是下面这条
 * mtime/size/内容指纹比对（不一致 ⇒ 拒并要求重读），它**跟着 `fileState` 一起跨 run**，
 * 所以保留 readSet 并不削弱防陈旧——反而那条比对才不会因为「换了 run」被静默跳过。
 *
 * **仍然进程内、可丢弃**（`CLAUDE.md:34`）：进程死即灭，重启后模型手里也没有旧内容，重读是对的。
 */
export interface 会话文件态 {
  /** 读过、且内容仍在上下文里的路径 —— `write_file` 覆盖 / `edit` 的前置。 */
  readSet: Set<string>
  /** read 窗口 / mtime / dirty —— read 去重 + **防陈旧**（跨 run 仍逐次比对）。 */
  fileState: FileState
}

/** 空态（新会话 / 已被淘汰后重建）。 */
export function 新建会话文件态(): 会话文件态 {
  return { readSet: new Set(), fileState: new Map() }
}

/**
 * **写工具锁内复核的期望指纹**（S1-B2）：dispatch 在锁外算好并注入 `input.__expectedFileStamps`，
 * 工具在**自己的同路径串行段里**、读到底稿之后调 `校验写前指纹`。
 *
 * 为什么必须下沉：gate 在 `tool.run` 之前（锁外）。两个 node 可以都通过 gate、再依次进锁写 ——
 * 后一个基于旧底稿整份覆盖，前一个的更新静默丢失（lost update）。锁内复核把「比较 + 写」放进同一临界区。
 */
export interface ExpectedWriteStamp {
  /** `true` = 读/通过 gate 时文件**不存在**（新文件创建）；拿锁后它出现了 ⇒ 有人抢先创建。 */
  absent?: true
  mtimeMs?: number
  size?: number
  contentHash?: string
}

/**
 * 写工具锁内复核注入的期望指纹（没有注入 / 该路径没有戳 ⇒ 放行）。
 * 返回错误文案（调用方转 error result）或 undefined。
 */
export async function 校验写前指纹(
  input: Record<string, unknown>,
  path: string,
  现字节?: Uint8Array,
): Promise<string | undefined> {
  const 表 = input.__expectedFileStamps
  if (表 === null || typeof 表 !== 'object') return undefined
  const 期望 = (表 as Record<string, ExpectedWriteStamp | undefined>)[path]
  if (期望 === undefined) return undefined
  const st = await statPath(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error // 权限/IO 错误不能当成「文件不存在」放行
  })
  if (期望.absent === true) {
    return st === null
      ? undefined
      : `文件在你写之前已出现（可能是另一个 node 刚创建），请先重新 ${READ_FILE} 再决定：${path}`
  }
  if (st === null) return undefined // 已被删除：交给工具按新文件处理（S1 只守「基于旧内容的覆盖」）
  if (st.mtimeMs !== 期望.mtimeMs) {
    return `文件已变化（拿锁后 mtime 与读时不一致），请先重新 ${READ_FILE} 再操作：${path}`
  }
  const bytes = 现字节 ?? new Uint8Array(await readFile(path))
  if (期望.size !== undefined && bytes.byteLength !== 期望.size) {
    return `文件已变化（拿锁后大小与读时不一致），请先重新 ${READ_FILE} 再操作：${path}`
  }
  if (期望.contentHash !== undefined && 字节指纹(bytes) !== 期望.contentHash) {
    return `文件已变化（拿锁后内容与读时不一致），请先重新 ${READ_FILE} 再操作：${path}`
  }
  return undefined
}

/** 同时挂着状态表的上限：一个长跑进程（`serve`）会见到很多会话，不设界就是只增不减。 */
const 最多会话 = 64

/**
 * 全部会话的文件门状态（**进程级**，`IN_PROCESS_STATE` 已登记）。
 *
 * 为什么在模块级而不是 `AgentRunner` 实例上：入口不止一处（`tui`/`chat` 复用一个 runner，但
 * `mcp-agent` / SDK 的 `createAgentSession` 是**每轮 new 一个**）——状态挂在 runner 上，那些入口
 * 就等于没改。会话级的事按会话键存，与「谁在跑这一轮」无关。
 */
const 会话文件态表 = new Map<string, 会话文件态>()

/**
 * 取（必要时建）某个会话的文件门状态。**Map 的插入序即淘汰序**：取一次把它挪到队尾，
 * 超过 `最多会话` 时淘汰最久没被取的那一个（被淘汰的会话下次真改文件时会要求重读——保守侧）。
 */
export function 取会话文件态(会话键: string): 会话文件态 {
  const 已有 = 会话文件态表.get(会话键)
  if (已有 !== undefined) {
    会话文件态表.delete(会话键)
    会话文件态表.set(会话键, 已有)
    return 已有
  }
  const 新 = 新建会话文件态()
  会话文件态表.set(会话键, 新)
  if (会话文件态表.size > 最多会话) {
    const 最旧 = 会话文件态表.keys().next().value
    if (最旧 !== undefined) 会话文件态表.delete(最旧)
  }
  return 新
}

/** read 去重 stub（对齐上游 FILE_UNCHANGED_STUB 语义：同窗口 + 文件未变 → 引用上文，不重读）。 */
export const FILE_UNCHANGED_STUB =
  `内容与上次 ${READ_FILE} 一致（同一 offset/limit 且文件未被修改）——直接引用上文结果即可，无需重读。`

/** 读文件 mtime（ENOENT → null；其它错误上抛 fail loud）。 */
export async function statMtimeMs(path: string): Promise<number | null> {
  try {
    return (await stat(path)).mtimeMs
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return null
    throw error
  }
}

/** stat 结果（mtime + size + 是否普通文件）；ENOENT → null。 */
async function statPath(path: string): Promise<{ mtimeMs: number; size: number; isFile: boolean } | null> {
  try {
    const st = await stat(path)
    return { mtimeMs: st.mtimeMs, size: st.size, isFile: st.isFile() }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return null
    throw error
  }
}

/**
 * 非普通文件（目录 / FIFO / 设备…）不可读写：`fs/promises` 的 read/write **不认 AbortSignal**，
 * 对 FIFO 读（无写端）/写（无读端）会**永久阻塞**（探针见 spec/compat-guards.md §3；写侧同样 3s 未返回）。
 * `Tool.timeoutMs` 就位后不会拖死主循环，但要等满 30s 才报错、且悬空读会拖住进程退出——
 * 故在门前**快速拒绝**（spec/tools.md「必须是普通文件」）。超时只作未知形态的兜底。
 */
export const NOT_A_REGULAR_FILE = '不是普通文件（目录 / FIFO / 设备等特殊文件不可读写——读取会永久阻塞）'

function sameSlice(a: ReadSlice | undefined, b: ReadSlice | undefined): boolean {
  return (a?.offset ?? undefined) === (b?.offset ?? undefined) && (a?.limit ?? undefined) === (b?.limit ?? undefined)
}

export type FileGateDecision =
  | { action: 'run' }
  | { action: 'dedupe'; output: string }
  | { action: 'deny'; message: string }

export interface FileGateOpts {
  op: 'read' | 'write' | 'edit'
  path: string
  slice?: ReadSlice
  state: FileState
  readSet: Set<string>
}

/**
 * dispatch 执行前的文件门：
 * - read：同窗口 + 文件未变 + 非 dirty → dedupe stub（跳过工具真读）；
 * - write_file（已存在）须 readSet 有该文件；edit 由 readSet 外门保证——两者共用防陈旧。
 * 新文件 write 无需先 read。返回 run / deny（拒，回 LLM error）/ dedupe（跳过执行直接产出 stub）。
 */
export async function gateFileAccess(opts: FileGateOpts): Promise<FileGateDecision> {
  const st = await statPath(opts.path)
  // 非普通文件（目录/FIFO/设备）：三态都拒——见 NOT_A_REGULAR_FILE 的理由
  if (st !== null && !st.isFile) {
    return { action: 'deny', message: `${NOT_A_REGULAR_FILE}：${opts.path}` }
  }
  const cur = st?.mtimeMs ?? null
  const curSize = st?.size ?? null

  if (opts.op === 'read') {
    const stamp = opts.state.get(opts.path)
    if (stamp && stamp.viaShell !== true && !stamp.dirty && sameSlice(stamp.slice, opts.slice) && cur !== null && cur === stamp.mtimeMs) {
      /**
       * **mtime 相同不代表内容没变**（S1-B1）：`rsync -t` / `cp -p` / `touch -r` 会保留 mtime 改内容。
       * 写门因此会拒绝，但若这里仍返回「内容未变」的 dedupe stub，模型按文案重读也拿不到新内容 ⇒
       * 拒绝变成不可恢复的死锁。判据用 size（廉价）+ 有完整读基线时的内容 hash（读一次文件；dedupe
       * 省的是 token，不是 I/O）。
       */
      if (curSize !== null && curSize !== stamp.size) return { action: 'run' }
      if (stamp.contentHash !== undefined) {
        const 现 = await 读内容基线(opts.path)
        if (现 === undefined || 现.hash !== stamp.contentHash) return { action: 'run' }
      }
      return { action: 'dedupe', output: FILE_UNCHANGED_STUB }
    }
    return { action: 'run' }
  }

  // write_file（存在）/ edit 共用 read-first + 防陈旧
  if (opts.op === 'write' && cur === null) return { action: 'run' } // 新文件，无需先 read
  if (!opts.readSet.has(opts.path)) {
    const label = opts.op === 'edit' ? 'edit' : '覆盖已存在文件'
    // 后半句是 2026-10-22 加的：真实日志里这条拒绝有 8/10 是「明明上一轮读过」（见 `会话文件态`），
    // 只写「需先 read_file」会让人以为模型没读——把「另两种同样要重读的情形」一并说清，它才知道重读不是白费。
    return { action: 'deny', message: `${label} 需先 ${READ_FILE}：${opts.path}（本会话没读过它，或读过的内容已被压缩出上下文）` }
  }
  const stamp = opts.state.get(opts.path)
  /**
   * **写前 CAS（S1）**：与读时记下的指纹不一致就拒，不只比「mtime 是否更新」。
   * 只比 `cur > mtime` 会漏两种真实形态：①mtime 被回拨（rsync/恢复/`utimes`）；②同一毫秒内替换。
   * 判据按代价从低到高：mtime → size → 内容 hash（整读时才有；局部读没有全文基线）。
   */
  /** 拒绝后把戳标脏：否则重读会命中 dedupe（`!stamp.dirty` 是去重条件）而拿不到新内容（S1-B1）。 */
  const 拒 = (message: string): FileGateDecision => {
    if (stamp) opts.state.set(opts.path, { ...stamp, dirty: true })
    return { action: 'deny', message }
  }
  if (stamp && cur !== null) {
    if (cur !== stamp.mtimeMs) {
      return 拒(`文件已变化（mtime 与读时不一致），请先重新 ${READ_FILE} 再操作：${opts.path}`)
    }
    if (curSize !== null && curSize !== stamp.size) {
      return 拒(`文件已变化（大小与读时不一致），请先重新 ${READ_FILE} 再操作：${opts.path}`)
    }
    if (stamp.contentHash !== undefined) {
      const 现 = await 读内容基线(opts.path)
      if (现 === undefined || 现.hash !== stamp.contentHash) {
        return 拒(`文件已变化（内容与读时不一致），请先重新 ${READ_FILE} 再操作：${opts.path}`)
      }
    }
  }
  return { action: 'run' }
}

/** 读一份完整读的内容基线：字节指纹必得；正文只在 ≤ 上限且是真 UTF-8 时留（否则 None）。 */
async function 读内容基线(path: string): Promise<{ hash: string; content?: string } | undefined> {
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch {
    return undefined
  }
  const hash = 字节指纹(bytes)
  if (bytes.length > 内容基线上限) return { hash }
  const text = bytes.toString('utf8')
  // 严格 UTF-8：解码后再编码必须逐字节相等（否则是 GBK/UTF-16 等，diff 片段只会是乱码）。
  if (!Buffer.from(text, 'utf8').equals(bytes)) return { hash }
  return { hash, content: text }
}

/** 记录文件状态（dispatch 在工具成功后调用）：
 *  read → 记窗口 + dirty=false（可去重）；write/edit → dirty=true（内容已非上次 read，去重失效）+ 更新 mtime。 */
export async function recordFileState(
  opts: { op: 'read' | 'write' | 'edit'; path: string; slice?: ReadSlice; state: FileState; viaShell?: boolean; truncated?: boolean },
): Promise<void> {
  const meta = await statPath(opts.path)
  if (meta === null) return // 刚被删/不存在：不记（下次 read 自然 miss）
  const cur = meta.mtimeMs
  const prev = opts.state.get(opts.path)
  if (opts.op === 'read') {
    // 完整读才留内容基线（局部读的窗口内容不等于文件内容；issue #90）。
    // 截断的整读（read_file 的 TruncatedReadEnvelope）不算「完整读过」：模型只看到前一段，
    // 拿全文做基线会在它没看过的区域上比对 ⇒ 不建基线（它重读补全后自然会建）。
    const 基线 = opts.slice === undefined && opts.truncated !== true ? await 读内容基线(opts.path) : undefined
    opts.state.set(opts.path, {
      mtimeMs: cur,
      size: meta.size,
      slice: opts.slice,
      dirty: false,
      ...(opts.viaShell === true ? { viaShell: true } : {}),
      ...(基线 === undefined ? {} : { contentHash: 基线.hash, ...(基线.content === undefined ? {} : { content: 基线.content }) }),
    })
    return
  }
  /**
   * 写入/编辑后**保留内容基线**（S1 复审 N2）：旧实现把 contentHash 清掉，于是「自己写完之后」
   * 再遇到外部等长改写 + mtime 保持时，CAS 只剩 mtime+size 可判。这里读一次刚写下的内容建基线；
   * 提醒扫描比的是「当前盘面 vs 这次写下的内容」，不会把我方改动误报成外部改动（mtime 已同步）。
   */
  const 基线 = await 读内容基线(opts.path)
  opts.state.set(opts.path, {
    mtimeMs: cur,
    size: meta.size,
    slice: prev?.slice,
    dirty: true,
    ...(基线 === undefined ? {} : { contentHash: 基线.hash, ...(基线.content === undefined ? {} : { content: 基线.content }) }),
  })
}
