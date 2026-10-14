/**
 * 文件状态门（对齐上游 claudecode file_unchanged/读后 mtime 防陈旧）：dispatch 层统一文件门——
 * read 去重 stub、write/edit 的 read-first + 防陈旧（读后被外部/自身改 → 拒重读）。进程内 run 态（可丢弃）。
 * 对齐上游 claudecode：Read file_unchanged 去重、Write/Edit 读后 mtime 变拒（code3/7）。
 * 纯逻辑 + fs.stat（mtime），可单测。真「语义层」在工具内（去重 stub 内容、错误文案），门决定放行/拒/去重。
 */
import { stat } from 'node:fs/promises'
import { READ_FILE } from './tools/names.ts'

/** 一次 read 的窗口（offset 1 基行 / limit 行数；整读两者皆缺省）。 */
export interface ReadSlice {
  offset?: number
  limit?: number
}

/** 文件戳：mtime（stale 判定）+ 上次 read 窗口 + dirty（我方 write/edit 后内容已非上次 read → 去重失效）。 */
export interface FileStamp {
  mtimeMs: number
  slice?: ReadSlice
  dirty: boolean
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

/** stat 结果（mtime + 是否普通文件）；ENOENT → null。 */
async function statPath(path: string): Promise<{ mtimeMs: number; isFile: boolean } | null> {
  try {
    const st = await stat(path)
    return { mtimeMs: st.mtimeMs, isFile: st.isFile() }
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

  if (opts.op === 'read') {
    const stamp = opts.state.get(opts.path)
    if (stamp && stamp.viaShell !== true && !stamp.dirty && sameSlice(stamp.slice, opts.slice) && cur !== null && cur === stamp.mtimeMs) {
      return { action: 'dedupe', output: FILE_UNCHANGED_STUB }
    }
    return { action: 'run' }
  }

  // write_file（存在）/ edit 共用 read-first + 防陈旧
  if (opts.op === 'write' && cur === null) return { action: 'run' } // 新文件，无需先 read
  if (!opts.readSet.has(opts.path)) {
    const label = opts.op === 'edit' ? 'edit' : '覆盖已存在文件'
    return { action: 'deny', message: `${label} 需先 ${READ_FILE}：${opts.path}` }
  }
  const stamp = opts.state.get(opts.path)
  // 读后被改（外部或我方另一路径写）：mtime 新于记录 → 拒重读（防基于陈旧内容覆盖/替换）
  if (stamp && cur !== null && cur > stamp.mtimeMs) {
    return { action: 'deny', message: `文件已变化（读后 mtime 更新），请先重新 ${READ_FILE} 再操作：${opts.path}` }
  }
  return { action: 'run' }
}

/** 记录文件状态（dispatch 在工具成功后调用）：
 *  read → 记窗口 + dirty=false（可去重）；write/edit → dirty=true（内容已非上次 read，去重失效）+ 更新 mtime。 */
export async function recordFileState(
  opts: { op: 'read' | 'write' | 'edit'; path: string; slice?: ReadSlice; state: FileState; viaShell?: boolean },
): Promise<void> {
  const cur = await statMtimeMs(opts.path)
  if (cur === null) return // 刚被删/不存在：不记（下次 read 自然 miss）
  const prev = opts.state.get(opts.path)
  if (opts.op === 'read') {
    opts.state.set(opts.path, { mtimeMs: cur, slice: opts.slice, dirty: false, ...(opts.viaShell === true ? { viaShell: true } : {}) })
    return
  }
  opts.state.set(opts.path, { mtimeMs: cur, slice: prev?.slice, dirty: true })
}
