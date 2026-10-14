/**
 * 项目状态目录的**回收**（`G8-32`，`spec/session-gc.md`）。
 *
 * **缺陷对象**：`.daluo/` 会长期长大，而**没有任何一处有保留期**。但「按龄删东西」在这个目录里是危险的：
 * `tool-results/*.txt` 是**被会话日志指向**的（日志里的 `<persisted-output>` stub 明写那个路径），
 * 按龄删它 = 打断旧会话的重放 —— 那不是清派生物，是删真相的一部分。
 *
 * **本片的口径（三档，全部是「引用驱动」或「声明驱动」，**不按龄删任何真相相关的东西**）**：
 * 1. `orphan-tool-result`：`.daluo/tool-results/*.txt` 里**不再被任何会话日志提到**的文件（引用驱动）；
 * 2. `disposable-index`：`.daluo/index/*.sqlite`(+`-wal`/`-shm`) —— `spec/derived-index.md` 明写**可丢弃**，
 *    且只在**够旧**时才算候选（缺省 30 天，重建有成本，不能见一次删一次）；
 * 3. `atomic-temp`：`.daluo/**` 下本仓原子写留下的 `*.{8hex}.tmp` 残骸 —— 只在**够旧**时才算候选
 *    （太新的可能是**正在写**的那一个，删了等于让那次写失败）。
 *
 * **绝不入候选**（判据钉住）：`sessions/`（真相）、`snapshots/`（回退数据）、`memory.jsonl`（项目记忆）、
 * `worktrees/`（真 git 工作树，用户可能正拿着它干活）。
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { daluoDirOf, sessionsDirOf, toolResultsDirOf } from './project-paths.ts'
import { 删目录并核实, type 删除器 } from '../workspace/delete.ts'
import { safeSideChannel } from './storage/side-channel.ts'
import { 读会话文本, 是会话日志名 } from './compress.ts'

export type GcKind = 'orphan-tool-result' | 'disposable-index' | 'atomic-temp'

export interface GcItem {
  kind: GcKind
  path: string
  bytes: number
  /** 为什么它是候选（给人看的；判据不看文案）。 */
  reason: string
  /**
   * **跟着主件一起走的侧车**（`G2-34` 的产物指纹 `<id>.txt.meta.json`）：主件被回收时一起删。
   * 为什么必须成对：指纹是**主件的属性**（`spec/result-budget.md` 演进节）——主件没了，它单独留着
   * 既没用、又会在下一轮被当成没形状的垃圾（`shapeOk` 会拒删）。
   */
  sidecars?: readonly string[]
}

export interface GcPlan {
  items: readonly GcItem[]
  totalBytes: number
  /** 扫描面（防「空扫永远绿」：判据要能看出到底扫了什么）。 */
  scanned: { sessions: number; toolResults: number }
}

/** 原子写残骸的最小年龄：比这新的**可能是正在写的那一个**，删了等于让那次写失败。 */
export const GC_TEMP_MIN_AGE_MS = 60 * 60_000

/** 可丢弃索引的保留期（天）：它是派生数据，但重建有成本 —— 只有够旧才值得推倒。 */
export const GC_INDEX_RETENTION_DAYS = 30

const ATOMIC_TEMP = /\.[0-9a-f]{8}\.tmp$/

/** 会话侧车后缀（不是真相本体的一部分，但**必须留着**：`.repairs` 是修复账、`.writer` 是写锁）。 */
const SESSION_SIDECARS = ['.repairs', '.writer']

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size
  } catch {
    return 0
  }
}

/** 会话日志（含侧车）的**引用宇宙**：溢出件只要在任一份里被提到，就不算孤儿。 */
async function referencedText(sessionsDir: string): Promise<{ text: string; sessions: number }> {
  let text = ''
  let sessions = 0
  let entries: string[] = []
  try {
    entries = await readdir(sessionsDir)
  } catch {
    return { text, sessions }
  }
  for (const name of entries) {
    if (!是会话日志名(name) && !SESSION_SIDECARS.some((s) => name.endsWith(s))) continue
    sessions += 1
    try {
      // 压缩件也要读（`G3-42`）：否则「被压缩日志提到的溢出件」会被当成孤儿 —— 那是**删错东西**。
      text += await 读会话文本(join(sessionsDir, name))
    } catch {
      // 读不动就**当它可能引用一切**（保守：读不到账时宁可不删）
      text += entries.join('\n')
    }
  }
  return { text, sessions }
}

/** 只**看**、不动手：算出这一轮该回收什么。 */
export async function planSessionGc(cwd: string, opts?: { now?: number }): Promise<GcPlan> {
  const now = opts?.now ?? Date.now()
  const items: GcItem[] = []
  const { text: 引用, sessions } = await referencedText(sessionsDirOf(cwd))

  const toolDir = toolResultsDirOf(cwd)
  let toolResults = 0
  for (const name of await readdirOrEmpty(toolDir)) {
    const path = join(toolDir, name)
    const info = await statOrUndefined(path)
    if (info === undefined || !info.isFile()) continue
    // 指纹侧车（`<id>.txt.meta.json`）：**不单独成项**（它是主件的属性，见 `GcItem.sidecars`）——
    // 但如果它的主件已经不在（摘了一半），那它就是垃圾，单独收。
    if (name.endsWith('.meta.json')) {
      toolResults += 1
      const 主件 = name.slice(0, -'.meta.json'.length)
      const 主件还在 = (await statOrUndefined(join(toolDir, 主件))) !== undefined
      if (主件还在 || 引用.includes(name)) continue
      items.push({ kind: 'orphan-tool-result', path, bytes: info.size, reason: '指纹侧车的主件已不在（半截产物）' })
      continue
    }
    toolResults += 1
    if (引用.includes(name)) continue // 被任何一份日志提到 ⇒ 一个字节都不动
    const 侧车 = join(toolDir, `${name}.meta.json`)
    items.push({
      kind: 'orphan-tool-result', path, bytes: info.size, reason: '没有任何会话日志再提到它（旧会话已删/已归档）',
      ...((await statOrUndefined(侧车)) !== undefined ? { sidecars: [侧车] } : {}),
    })
  }

  const indexDir = join(daluoDirOf(cwd, { create: false }), 'index')
  for (const name of await readdirOrEmpty(indexDir)) {
    if (!/\.sqlite(-wal|-shm)?$/.test(name)) continue
    const path = join(indexDir, name)
    const info = await statOrUndefined(path)
    if (info === undefined || !info.isFile()) continue
    const 龄天 = (now - info.mtimeMs) / (24 * 60 * 60_000)
    if (龄天 < GC_INDEX_RETENTION_DAYS) continue
    items.push({ kind: 'disposable-index', path, bytes: info.size, reason: `派生索引（可丢弃）且已 ${Math.floor(龄天)} 天没动过` })
  }

  for (const path of await collectAtomicTemps(daluoDirOf(cwd, { create: false }))) {
    const info = await statOrUndefined(path)
    if (info === undefined || !info.isFile()) continue
    if (now - info.mtimeMs < GC_TEMP_MIN_AGE_MS) continue // 太新 ⇒ 可能在写
    items.push({ kind: 'atomic-temp', path, bytes: info.size, reason: '原子写残骸（进程崩在中途留下的临时文件）' })
  }

  return { items, totalBytes: items.reduce((n, i) => n + i.bytes, 0), scanned: { sessions, toolResults } }
}

/**
 * 动手删。**先校验后副作用**：每条都要**重新确认形状**（在 `.daluo/` 下、且与它那一类的后缀相符），
 * 不符的一律拒 —— 这样即使 plan 是别处来的（或手改的），也删不掉 `.daluo/` 之外的东西。
 */
export async function applySessionGc(
  plan: GcPlan,
  /** 删除器接缝（`G2-43`）：判据注入「返回了但没删掉」的假删除器，验「核实」那一步真的在。 */
  opts: { 删除?: 删除器 } = {},
): Promise<{ removed: number; bytes: number; refused: string[]; failed: string[] }> {
  let removed = 0
  let bytes = 0
  const refused: string[] = []
  const failed: string[] = []
  for (const item of plan.items) {
    if (!shapeOk(item)) {
      refused.push(item.path)
      continue
    }
    try {
      const size = await sizeOf(item.path)
      // **删完核实**（`G2-43`）：`rm` 有「静默不删」的坏法（上游实测：Windows + 中文路径），
      // 而这份报告是给人看的 —— 把「还在」计进 `removed` 就是假话。核不过 ⇒ 记 `failed`（路径如实列出）。
      const 删了 = await 删目录并核实(item.path, opts.删除 !== undefined ? { 删除: opts.删除 } : {})
      if (!删了) {
        failed.push(item.path)
        continue
      }
      // 侧车与主件**同批删**（各自仍要过一次形状门：`.daluo/` 下 + `.meta.json` 后缀）
      for (const 侧车 of item.sidecars ?? []) {
        if (!侧车形状Ok(侧车)) {
          refused.push(侧车)
          continue
        }
        const 侧车删了 = await 删目录并核实(侧车, opts.删除 !== undefined ? { 删除: opts.删除 } : {})
        if (!侧车删了) refused.push(侧车) // 同上：没删掉就如实报，不装作它走了
      }
      removed += 1
      bytes += size
    } catch {
      failed.push(item.path)
    }
  }
  return { removed, bytes, refused, failed }
}

/** 侧车的形状门（比主件更窄：只在 `.daluo/tool-results/` 下的 `.meta.json`）。 */
function 侧车形状Ok(path: string): boolean {
  const 规范化 = path.split('\\').join('/')
  return 规范化.includes('/.daluo/tool-results/') && 规范化.endsWith('.meta.json')
}

/** 形状校验：路径必须落在 `.daluo/` 下，且后缀与它声明的类别相符。 */
function shapeOk(item: GcItem): boolean {
  const 规范化 = item.path.split('\\').join('/')
  if (!规范化.includes('/.daluo/')) return false
  if (item.kind === 'orphan-tool-result') {
    return 规范化.includes('/.daluo/tool-results/') && (规范化.endsWith('.txt') || 规范化.endsWith('.meta.json'))
  }
  if (item.kind === 'disposable-index') return 规范化.includes('/.daluo/index/') && /\.sqlite(-wal|-shm)?$/.test(规范化)
  return ATOMIC_TEMP.test(规范化)
}

async function readdirOrEmpty(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch {
    return []
  }
}

async function statOrUndefined(path: string) {
  try {
    return await stat(path)
  } catch {
    return undefined
  }
}

/** 递归找出原子写残骸（只认本模块的 `.<8hex>.tmp` 命名，绝不碰别的临时文件）。 */
async function collectAtomicTemps(root: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdirOrEmpty(dir).catch(() => [])) {
      if (entry === 'node_modules') continue
      const path = join(dir, entry)
      const info = await statOrUndefined(path)
      if (info === undefined) continue
      if (info.isDirectory()) await walk(path)
      else if (ATOMIC_TEMP.test(entry)) out.push(path)
    }
  }
  await walk(root)
  return out
}

/** 自动清扫的节流间隔（`G8-32` 的「保留期」那一半）：24h 一次，对齐上游后台 housekeeping。 */
export const GC_AUTO_INTERVAL_MS = 24 * 60 * 60_000

/** 节流标记（`.daluo/gc-state.json`）：**派生书签**，丢了顶多早跑一次，不是会话真相。 */
function gcStateFileOf(cwd: string): string {
  return join(daluoDirOf(cwd, { create: false }), 'gc-state.json')
}

/**
 * **自动清扫**（缺省只在一次性 `run` 结束后由 CLI 调用）。三条纪律：
 *
 * 1. **让路**：只做**便宜的两类**（够旧的原子写残骸 + 够旧的派生索引）—— **不扫孤儿**：那要读全部会话日志
 *    （代价与历史总量成正比），不适合挂在每次运行后面。孤儿交给显式的 `daluo gc`。
 * 2. **节流**：24h 一次（标记写在 `.daluo/gc-state.json`）；标记读不出/坏掉 ⇒ 当作「该跑了」。
 * 3. **绝不抛**：这是尽力而为的后台动作，任何异常都吞掉并如实返回 `ran: true, removed: 0`（调用方不需要 try）。
 */
export async function maybeAutoGc(cwd: string, opts?: { now?: number }): Promise<{ ran: boolean; removed: number; bytes: number }> {
  const now = opts?.now ?? Date.now()
  try {
    const 上次 = await readLastGcAt(cwd)
    if (上次 !== undefined && now - 上次 < GC_AUTO_INTERVAL_MS) return { ran: false, removed: 0, bytes: 0 }
    const full = await planSessionGc(cwd, { now })
    const 便宜的 = full.items.filter((i) => i.kind !== 'orphan-tool-result')
    const r = await applySessionGc({ ...full, items: 便宜的 })
    await writeLastGcAt(cwd, now)
    return { ran: true, removed: r.removed, bytes: r.bytes }
  } catch {
    return { ran: true, removed: 0, bytes: 0 }
  }
}

async function readLastGcAt(cwd: string): Promise<number | undefined> {
  try {
    const raw = JSON.parse(await readFile(gcStateFileOf(cwd), 'utf8')) as { lastRunAt?: unknown }
    const t = typeof raw.lastRunAt === 'string' ? Date.parse(raw.lastRunAt) : Number.NaN
    return Number.isFinite(t) ? t : undefined
  } catch {
    return undefined
  }
}

async function writeLastGcAt(cwd: string, now: number): Promise<void> {
  // **旁路写**（`spec/side-channel-fail-safe.md`）：这只是节流书签 —— 写不进去顶多下次早跑一遍，
  // 绝不该因此打崩调用方（`maybeAutoGc` 的整体 try 之外，这里再走一次统一降级 seam）。
  await safeSideChannel('gc 节流书签', async () => {
    const dir = daluoDirOf(cwd)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'gc-state.json'), JSON.stringify({ lastRunAt: new Date(now).toISOString() }) + '\n', 'utf8')
  })
}
