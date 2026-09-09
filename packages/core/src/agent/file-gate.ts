/**
 * 文件状态门（spec/refactor-plan 回炉2 地基 + edit-tool.md/tools.md 演进）：dispatch 层统一文件门——
 * read 去重 stub、write/edit 的 read-first + 防陈旧（读后被外部/自身改 → 拒重读）。进程内 run 态（可丢弃）。
 * 对齐上游 claudecode：Read file_unchanged 去重、Write/Edit 读后 mtime 变拒（code3/7）。
 * 纯逻辑 + fs.stat（mtime），可单测。真「语义层」在工具内（去重 stub 内容、错误文案），门决定放行/拒/去重。
 */
import { stat } from 'node:fs/promises'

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
}

/** run 态文件状态表（ctx 装配，单 run 跨 tool 轮共享；跨 run 重置）。 */
export type FileState = Map<string, FileStamp>

/** read 去重 stub（对齐上游 FILE_UNCHANGED_STUB 语义：同窗口 + 文件未变 → 引用上文，不重读）。 */
export const FILE_UNCHANGED_STUB =
  '内容与上次 read_file 一致（同一 offset/limit 且文件未被修改）——直接引用上文结果即可，无需重读。'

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

function sameSlice(a: ReadSlice | undefined, b: ReadSlice | undefined): boolean {
  return (a?.offset ?? undefined) === (b?.offset ?? undefined) && (a?.limit ?? undefined) === (b?.limit ?? undefined)
}

export type FileGateDecision =
  | { action: 'run' }
  | { action: 'dedupe'; output: string }
  | { action: 'deny'; message: string }

export interface FileGateOpts {
  tool: 'read_file' | 'write_file' | 'edit'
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
  const cur = await statMtimeMs(opts.path)

  if (opts.tool === 'read_file') {
    const stamp = opts.state.get(opts.path)
    if (stamp && !stamp.dirty && sameSlice(stamp.slice, opts.slice) && cur !== null && cur === stamp.mtimeMs) {
      return { action: 'dedupe', output: FILE_UNCHANGED_STUB }
    }
    return { action: 'run' }
  }

  // write_file（存在）/ edit 共用 read-first + 防陈旧
  if (opts.tool === 'write_file' && cur === null) return { action: 'run' } // 新文件，无需先 read
  if (!opts.readSet.has(opts.path)) {
    const label = opts.tool === 'edit' ? 'edit' : '覆盖已存在文件'
    return { action: 'deny', message: `${label} 需先 read_file：${opts.path}` }
  }
  const stamp = opts.state.get(opts.path)
  // 读后被改（外部或我方另一路径写）：mtime 新于记录 → 拒重读（防基于陈旧内容覆盖/替换）
  if (stamp && cur !== null && cur > stamp.mtimeMs) {
    return { action: 'deny', message: `文件已变化（读后 mtime 更新），请先重新 read_file 再操作：${opts.path}` }
  }
  return { action: 'run' }
}

/** 记录文件状态（dispatch 在工具成功后调用）：
 *  read → 记窗口 + dirty=false（可去重）；write/edit → dirty=true（内容已非上次 read，去重失效）+ 更新 mtime。 */
export async function recordFileState(
  opts: { tool: 'read_file' | 'write_file' | 'edit'; path: string; slice?: ReadSlice; state: FileState },
): Promise<void> {
  const cur = await statMtimeMs(opts.path)
  if (cur === null) return // 刚被删/不存在：不记（下次 read 自然 miss）
  const prev = opts.state.get(opts.path)
  if (opts.tool === 'read_file') {
    opts.state.set(opts.path, { mtimeMs: cur, slice: opts.slice, dirty: false })
    return
  }
  opts.state.set(opts.path, { mtimeMs: cur, slice: prev?.slice, dirty: true })
}
