/**
 * **归档会话日志的压缩出口**（`G3-42`，`spec/session-compression.md`）。
 *
 * **缺陷对象**：`daluo session archive` 只改**可见性**（append 一条 `session/archived`），文件**一个字节不动**
 * ⇒ **归档 ≠ 省盘**。上游 dsh 的做法值得抄：`JsonlCompression = 'zstd' | 'none'`，物理后缀
 * `.jsonl.zstd` / `.jsonl` —— **编码与格式正交**，读侧**按后缀选解码**（格式本身不变）。
 *
 * **边界（动手前就定死）**：压缩与「真相可 append / 可 grep」冲突 ⇒
 * ① **只作用于已归档（不再 append）的日志**（活动日志保持明文；未归档就拒，并指路 `daluo session archive`）；
 * ② 压缩件**不可 append**（`openForAppend` 见到压缩后缀直接拒）——真想续跑先解压。
 *
 * **四条判据（codex 的 `compression.rs` 同款，逐条落）**：
 * 1. **换一层编码必须保身份**：压缩件保留原件的 `mtime` 与**权限位**；
 * 2. **替换前按 `(size, mtime, permissions)` 做身份 CAS**：不一致 ⇒ 不换（有人刚改过它）；
 * 3. **解码校验通过才删原件**：写完压缩件先解回来逐字节比对，通过才 unlink 原件；
 * 4. **残留 tmp 按龄回收**：写到 `<file>.zstd.tmp`，崩了就留下；`daluo gc` 的 `atomic-temp` 档按龄收它。
 *
 * **零运行时依赖**：用 Node 内置 `node:zlib` 的 zstd（Node ≥ 22.15 / 23.8；本仓实测 v26 有）。
 * 运行时没有 zstd ⇒ **fail-soft 不压缩**（如实报原因），而不是偷偷换个编码。
 */
import { readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'

/** 明文会话日志后缀（**单一来源**：全仓枚举都该用它，别再散落字面量）。 */
export const SESSION_LOG_SUFFIX = '.jsonl'
/** 压缩件后缀（编码在格式之外：`.jsonl.zstd` 里 `.jsonl` 仍是格式）。 */
export const SESSION_ZSTD_SUFFIX = `${SESSION_LOG_SUFFIX}.zstd`
/** 压缩写盘的临时件后缀（`daluo gc` 的按龄回收认得它）。 */
export const ZSTD_TEMP_SUFFIX = '.zstd.tmp'

export function 是压缩会话(path: string): boolean {
  return path.endsWith(SESSION_ZSTD_SUFFIX)
}

/** 名字是不是一个会话日志（明文或压缩件）——枚举侧一律用它，别用裸 `endsWith('.jsonl')`。 */
export function 是会话日志名(name: string): boolean {
  return name.endsWith(SESSION_LOG_SUFFIX) || name.endsWith(SESSION_ZSTD_SUFFIX)
}

export type 压缩结果 =
  | { ok: true; out: string; bytesBefore: number; bytesAfter: number }
  | { ok: false; reason: string }

function 支持zstd(): boolean {
  return typeof zstdCompressSync === 'function' && typeof zstdDecompressSync === 'function'
}

/** 读会话日志文本：明文直读，压缩件按后缀解压（**编码与格式正交**的那一半）。 */
export async function 读会话文本(file: string): Promise<string> {
  const raw = await readFile(file)
  if (!是压缩会话(file)) return raw.toString('utf8')
  return zstdDecompressSync(raw).toString('utf8')
}

/**
 * 把一份**已归档**的会话日志压成 `<file>.jsonl.zstd` 并删掉原件。四条判据见文件头。
 * 调用方负责「它确实已归档」这条业务前提（core 不读日志判断——那是 lifecycle 的事）。
 */
export async function 压缩已归档会话(file: string): Promise<压缩结果> {
  return 压缩已归档会话带钩子(file, {})
}

/** 判据注入缝（**只服务测试**）：`onBeforeCas` 在「重验身份」之前跑一次 —— 用来造「期间有人改了原件」的现场
 *  （不设这个缝，CAS 那条分支**造不出反例**，只能靠读代码相信它）。 */
export interface 压缩钩子 {
  onBeforeCas?: () => Promise<void>
}

/**
 * **压 + 校验**（判据 3 的落点，单独导出以便直测）：编码器给不出等价内容 ⇒ `ok:false`，
 * 调用方据此**一个字节都不动**。
 */
export function 压缩并校验(
  原: Buffer,
  压: (b: Buffer) => Buffer,
  解: (b: Buffer) => Buffer,
): { ok: true; 压后: Buffer } | { ok: false; reason: string } {
  const 压后 = 压(原)
  if (!解(压后).equals(原)) return { ok: false, reason: '解回来与原件不一致（编码器异常）——原件未动' }
  return { ok: true, 压后 }
}

export async function 压缩已归档会话带钩子(file: string, 钩子: 压缩钩子): Promise<压缩结果> {
  if (!支持zstd()) return { ok: false, reason: '本运行时没有 node:zlib 的 zstd（需要 Node ≥ 22.15 / 23.8）——不压缩，保持明文' }
  if (是压缩会话(file)) return { ok: false, reason: '已经是压缩件了' }
  if (!file.endsWith(SESSION_LOG_SUFFIX)) return { ok: false, reason: `不是会话日志（须以 ${SESSION_LOG_SUFFIX} 结尾）：${basename(file)}` }

  // ① 读原件 + 记身份（size / mtime / mode —— 判据 1 与 2 的依据）
  let 原: Buffer
  let 身份: { size: number; mtimeMs: number; mode: number }
  try {
    原 = await readFile(file)
    const st = await stat(file)
    身份 = { size: st.size, mtimeMs: st.mtimeMs, mode: st.mode & 0o777 }
  } catch (error) {
    return { ok: false, reason: `读不到原件：${error instanceof Error ? error.message : String(error)}` }
  }

  const 校验 = 压缩并校验(原, (b) => zstdCompressSync(b), (b) => zstdDecompressSync(b))
  if (!校验.ok) return 校验
  const 压 = 校验.压后
  const out = `${file}${'.zstd'}`
  const tmp = `${out}${ZSTD_TEMP_SUFFIX}`
  try {
    // 判据 1：权限位**显式**带上（默认 0644 会把「只有我能读的日志」变成人人可读）
    await writeFile(tmp, 压, { mode: 身份.mode })
    // 判据 3：解码校验**通过才**动原件 —— 上面校验过「内存里那份」，这里再解一遍**落盘的那份**：
    // 校验对象必须是「磁盘上的字节」，不是「内存里的字节」（否则写盘出错就静默漏过去了）。
    const 回 = zstdDecompressSync(await readFile(tmp))
    if (!回.equals(原)) {
      await unlink(tmp).catch(() => undefined)
      return { ok: false, reason: '落盘的压缩件解回来与原件不一致——原件未动' }
    }
    await 钩子.onBeforeCas?.()
    // 判据 2：CAS —— 期间有人改过原件就不换（否则会把新写的事件压丢）
    const 现在 = await stat(file)
    if (现在.size !== 身份.size || 现在.mtimeMs !== 身份.mtimeMs || (现在.mode & 0o777) !== 身份.mode) {
      await unlink(tmp).catch(() => undefined)
      return { ok: false, reason: '原件在压缩期间被改过（size/mtime/权限变了）——不替换，请重试' }
    }
    await rename(tmp, out)
    // 判据 1：mtime 承接（「换一层编码不改身份」）
    await utimes(out, 身份.mtimeMs / 1000, 身份.mtimeMs / 1000)
    await unlink(file)
  } catch (error) {
    await unlink(tmp).catch(() => undefined)
    return { ok: false, reason: `压缩失败：${error instanceof Error ? error.message : String(error)}` }
  }
  return { ok: true, out, bytesBefore: 原.byteLength, bytesAfter: 压.byteLength }
}

/** 把压缩件解回明文（**要续跑/要 grep 就得先解**）：同样保 mtime 与权限位。 */
export async function 解压会话(file: string): Promise<压缩结果> {
  if (!是压缩会话(file)) return { ok: false, reason: '不是压缩件' }
  if (!支持zstd()) return { ok: false, reason: '本运行时没有 node:zlib 的 zstd' }
  let 原: Buffer
  let st
  try {
    原 = await readFile(file)
    st = await stat(file)
  } catch (error) {
    return { ok: false, reason: `读不到压缩件：${error instanceof Error ? error.message : String(error)}` }
  }
  const 出 = zstdDecompressSync(原)
  const out = file.slice(0, -'.zstd'.length)
  try {
    await writeFile(out, 出, { mode: st.mode & 0o777 })
    await utimes(out, st.mtimeMs / 1000, st.mtimeMs / 1000)
    await unlink(file)
  } catch (error) {
    return { ok: false, reason: `解压失败：${error instanceof Error ? error.message : String(error)}` }
  }
  return { ok: true, out, bytesBefore: 原.byteLength, bytesAfter: 出.byteLength }
}
