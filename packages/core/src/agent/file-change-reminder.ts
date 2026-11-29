/**
 * **外部文件改动主动提醒**（GitHub issue #90，`spec/file-change-reminder.md`）。
 *
 * **缺陷对象**：模型完整读过一个文件后，文件被外部改（用户编辑器 / 另一会话 / `git checkout` / 云同步）
 * ——今天只有 `file-gate` 的**被动** mtime 拒（写的时候才拒，白烧一轮）；如果模型一直不写，就会基于
 * 旧内容继续推理。这里补「主动告知」那一半。
 *
 * **基线从哪来**：`file-gate.recordFileState` 在**完整读**时记 `contentHash`（磁盘字节指纹）与
 * `content`（≤32KB 的真 UTF-8 正文，供片段 diff）。局部读（`offset/limit`）没有基线；写入/编辑后
 * 基线被清掉（那之后的变化是我方造成的，不该报成「外部改动」）。
 *
 * **每轮判据**（由 `request-step` 在下一次请求前调用）：
 * 1. 只扫有 `contentHash` 的完整读；`mtime` 没变 → 跳过；
 * 2. `mtime` 变 → 读字节算指纹：**相同 ⇒ 只刷新基线、不提醒**（`git checkout`/空存/云同步的误报）；
 * 3. 不同 ⇒ 产出一条提醒（路径 + 变化片段/行号）；**报过即刷新基线**（同一次变化只说一次，且随后
 *    `edit` 不会被陈旧门拒）；
 * 4. 预算（`变动提醒预算`）：每份 ≤2048 字符、合计 ≤8192 字符、最多 10 个文件；**超预算的不刷新**，
 *    留到下一轮（不静默丢）；
 * 5. 删除 / 瞬时不可读：不动基线，跳过（issue 第 6 条）。
 *
 * **形态**：一个文件一条 `ContextPart`（`request-step` 逐条 push；单条 2048 < 单块 4000 上限），
 * 走 `context/injected` —— 模型可见 ⟺ 已记录，且不进静态 system 前缀（前缀字节稳定）。
 */
import { readFile, stat } from 'node:fs/promises'

import { 字节指纹 } from './content-hash.ts'
import { 内容基线上限, type FileState, type FileStamp } from './file-gate.ts'
import { READ_FILE } from './tools/names.ts'

/** 预算（issue #90 草案）：文件数 / 每份字符 / 合计字符。 */
export const 变动提醒预算 = {
  最多文件: 10,
  每份字符: 2048,
  合计字符: 8192,
} as const

/** 一次磁盘读取的结果；`null` = 不存在 / 不可读 / 非普通文件。 */
export interface 磁盘快照 {
  mtimeMs: number
  bytes: Uint8Array
}

export interface 扫描选项 {
  state: FileState
  /** 判据注入缝（默认 stat + readFile）；返回 `null` 表示跳过（删除/不可读）。 */
  读文件?: (path: string) => Promise<磁盘快照 | null>
}

/** 默认磁盘读取：只认普通文件；被删/无权限 → null（不猜）。 */
async function 默认读文件(path: string): Promise<磁盘快照 | null> {
  try {
    const st = await stat(path)
    if (!st.isFile()) return null
    return { mtimeMs: st.mtimeMs, bytes: await readFile(path) }
  } catch {
    return null
  }
}

/** 严格 UTF-8 解码；不是真 UTF-8 或超过基线上限 → `undefined`（片段 diff 不可信就不给片段）。 */
function 解码基线(bytes: Uint8Array): string | undefined {
  if (bytes.length > 内容基线上限) return undefined
  const text = Buffer.from(bytes).toString('utf8')
  return Buffer.from(text, 'utf8').equals(Buffer.from(bytes)) ? text : undefined
}

/** 按行切（与 read_file 的 `lineModel` 同口径：末行换行不算额外一行）。 */
function 切行(text: string): string[] {
  if (text === '') return []
  const lines = text.split(/\r?\n/)
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

export interface 变化片段结果 {
  /** 带行号的当前内容片段（变化行前缀 `>`，其余为上下文；超预算已截断并说明）。 */
  text: string
  /** 片段第一行对应的文件行号（1 基）。 */
  起始行: number
  /** 变化区的首/末行号（1 基；闭区间）。 */
  变化首行: number
  变化末行: number
}

/**
 * 变化片段：新旧内容**去公共前后缀**，只保留变化区 ±2 行上下文，按当前文件行号渲染。
 * 新内容没变（逐行相等）→ `undefined`（不该走到这里：调用方先用指纹判过）。
 */
export function 变化片段(旧: string, 新: string): 变化片段结果 | undefined {
  const 旧行 = 切行(旧)
  const 新行 = 切行(新)
  let 首 = 0
  const 短 = Math.min(旧行.length, 新行.length)
  while (首 < 短 && 旧行[首] === 新行[首]) 首 += 1
  let 旧末 = 旧行.length - 1
  let 新末 = 新行.length - 1
  while (旧末 >= 首 && 新末 >= 首 && 旧行[旧末] === 新行[新末]) {
    旧末 -= 1
    新末 -= 1
  }
  if (首 >= 新行.length) return undefined // 新内容为空或与旧内容逐行相同
  const 变化末 = Math.max(首, 新末)
  const 起 = Math.max(0, 首 - 2)
  const 止 = Math.min(新行.length, 变化末 + 1 + 2)
  const rows: string[] = []
  for (let i = 起; i < 止; i += 1) {
    const 变 = i >= 首 && i <= 变化末
    rows.push(`${变 ? '>' : ' '}${String(i + 1).padStart(4, ' ')}| ${新行[i] ?? ''}`)
  }
  let text = rows.join('\n')
  if (text.length > 变动提醒预算.每份字符) {
    text = `${text.slice(0, 变动提醒预算.每份字符)}\n…（片段已截断；完整文件请重新 ${READ_FILE}）`
  }
  return { text, 起始行: 起 + 1, 变化首行: 首 + 1, 变化末行: 变化末 + 1 }
}

/** 一条提醒的渲染（不带 `[context:…]` 头；那层由 `buildContextBlock` 加）。 */
function 渲染提醒(path: string, 片段: 变化片段结果 | undefined): string {
  const 头 = `[外部文件变动] ${path} 在你读过之后被外部修改了（不是你这轮写的）。`
  if (片段 === undefined) {
    return `${头}\n（读后磁盘内容已变化；旧内容没有可用基线，请重新 ${READ_FILE} 看全文）`
  }
  return `${头}第 ${片段.变化首行}–${片段.变化末行} 行有变化（以下是当前内容片段）：\n${片段.text}`
}

/** 刷新一个文件的外部改动基线（报过之后调用；保留窗口与 dirty 等其它字段）。 */
function 刷新基线(state: FileState, path: string, 种子: FileStamp, mtimeMs: number, bytes: Uint8Array): FileStamp {
  const 内容 = 解码基线(bytes)
  // `size` 必须一起刷新：它是 S1 写前 CAS 的一级判据；只刷 mtime/hash 会让「提醒已把当前内容展示给
  // 模型、它照着改」仍然被大小判据拒掉（file-change-reminder-runner 的真实用例抓到的）。
  // `dirty: true`：提醒已经把新内容展示给模型，但上一次 `read_file` 的正文是旧版 ——
  // 若下次 read 命中 dedupe 会回「内容与上次 read_file 一致」（假话）。标脏强制它真读一次。
  const 新: FileStamp = { ...种子, mtimeMs, size: bytes.byteLength, dirty: true, contentHash: 字节指纹(bytes) }
  if (内容 === undefined) delete 新.content
  else 新.content = 内容
  state.set(path, 新)
  return 新
}

/**
 * 扫一遍：返回**本轮要注入的提醒文本**（每个文件一条，已按预算截断/限量）。
 *
 * 副作用（有意的）：把「内容没变只碰 mtime」与「已报过」的文件的基线刷新到当前盘面状态——
 * 这是「同一次变化只说一次」「只碰 mtime 不误报」两件事的实现方式。
 */
export async function 扫描文件变动(opts: 扫描选项): Promise<string[]> {
  const 读 = opts.读文件 ?? 默认读文件
  const 提醒s: string[] = []
  let 合计 = 0
  for (const [path, 种子] of [...opts.state.entries()]) {
    if (种子.contentHash === undefined) continue // 没完整读过（局部读 / 写后已清）
    if (种子.slice !== undefined) continue
    const 盘 = await 读(path)
    if (盘 === null) continue // 删除 / 瞬时不可读：不动基线（issue 第 6 条）
    const mtime = 盘.mtimeMs
    /**
     * **mtime 相同不代表没变**（S1-B1）：`rsync -t` / `touch -r` 会保留 mtime 改内容。
     * 只比 mtime 会让「写门拒绝 → 提示重读 → 重读却仍是未变 stub / 无提醒」的死锁继续存在。
     * 这里已经读了 bytes，size 与 hash 是现成的。
     */
    const size变了 = 盘.bytes.byteLength !== 种子.size
    // 本轮已经读了 bytes ⇒ hash 基本免费；mtime/size 相同但内容变了（rsync -t / cp -p）也要报
    const hash = 字节指纹(盘.bytes)
    if (mtime === 种子.mtimeMs && !size变了 && hash === 种子.contentHash) {
      种子.mtimeMs = mtime // 完全未变：刷新基线、不提醒
      opts.state.set(path, 种子)
      continue
    }
    if (hash === 种子.contentHash) {
      种子.mtimeMs = mtime // 只碰 mtime：刷新基线、不提醒
      opts.state.set(path, 种子)
      continue
    }
    // 内容真变了：先算片段，再判预算。
    const 新内容 = 解码基线(盘.bytes)
    const 片段 = 种子.content !== undefined && 新内容 !== undefined ? 变化片段(种子.content, 新内容) : undefined
    const 文本 = 渲染提醒(path, 片段)
    if (提醒s.length >= 变动提醒预算.最多文件) break
    if (文本.length > 变动提醒预算.每份字符) {
      // 单条超预算：截断后仍报（不静默丢），但本条不刷新基线？——截断的片段仍指向这次变化 ⇒ 刷新。
      // 剩余文件留到下一轮由「合计」与「文件数」继续约束。
    }
    const 本 = 文本.length > 变动提醒预算.每份字符
      ? `${文本.slice(0, 变动提醒预算.每份字符)}\n…（提醒已截断；完整文件请重新 ${READ_FILE}）`
      : 文本
    if (合计 + 本.length > 变动提醒预算.合计字符) break // 超总预算：**不刷新**，留到下一轮
    提醒s.push(本)
    合计 += 本.length
    刷新基线(opts.state, path, 种子, mtime, 盘.bytes)
  }
  return 提醒s
}
