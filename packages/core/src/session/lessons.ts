/**
 * 从**本仓自己的会话日志**里挖「反复踩的坑」（spec/tui.md 刀75，`/lessons`）。
 *
 * **为什么要有这个**（2026-10-20 用户点破）：我们就在用 daluo 改 daluo——`.daluo/sessions/` 里躺着
 * 76 份会话、8.6MB 工具调用现场记录。而这一整轮里反复出现的坑（改文件前没 `read_file`、没建目标就动手、
 * 本机没装 ripgrep……）**每一次都是靠人重新踩一遍才发现的**。同一条纪律我记在自己的记忆文件里、
 * 写进 spec 的「诚实边界」，仍然是会忘的——这说明「靠人维护的教训回路」是有损的。
 *
 * 本模块是那条回路的第一半：**只读**。扫会话日志、按失败签名归并、给出带证据的候选。写回（改
 * `AGENTS.md` / `.daluo/skills/`）是另一半，本刀不做——理由见 spec 那一条：那些文件会自动进模型视野，
 * 自动改写等于自动改自己的行为规范，必须先让人看懂挖掘质量再说落盘。
 *
 * **只认硬失败**：`tool/result.output` 是 `{ error }` 的那些。这是刻意窄的口径——「`npm test` 通过了但
 * 它不是本仓的真验证」这类**软纪律没有失败信号**，挖不出来（实测：76 份会话里 `npm test` 全成功）。
 * 谁想把软纪律也挖出来，得先有另一种信号（判分/变异验证的失败），不是调这里的分组规则能得到的。
 *
 * 三条纪律（都对应 Harness² 的 `has_experience` 形状：cue / lesson / evidence 缺一不可）：
 * ① **cue 是谁都能对上号的触发场景**，不是错误原文——原文进 evidence；
 * ② **lesson 必须是可执行的动作**（「先 read_file 再 edit」），不是「要注意」这类空话；
 * ③ **证据指回既有事件**（文件名 + seq），真相仍在 JSONL 里（三原则①：这是只读派生，不写任何日志）。
 */
import { readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { READ_FILE } from '../agent/tools/names.ts'
import { loadEvents } from './storage/jsonl.ts'
import type { SessionEvent } from './event/schema.ts'

/** 一处硬失败（证据的最小单位：指回某个会话日志里的某个事件）。 */
export interface LessonSignal {
  /** 会话日志 basename（`s-1792….jsonl`）。 */
  file: string
  /** `tool/result` 的 seq（真相就落在那条事件上）。 */
  seq: number
  /** 哪个工具失败的（拿不到就不给——不替日志发明）。 */
  tool?: string
  /** 失败原文首行（截断后）。 */
  error: string
}

/** 一条候选教训：三段式（cue / lesson / evidence）+ 归并键与计数。 */
export interface LessonCandidate {
  /** 触发场景（屏上第一行）。 */
  cue: string
  /** 该怎么做（可执行的动作）。 */
  lesson: string
  /** 出现次数（同一签名）。 */
  count: number
  /** 涉及几个会话（跨会话才说明是「本仓的坑」，而不是一次偶然）。 */
  sessions: number
  /** 归类（决定措辞；`other` 是兜底，排在最后）。 */
  kind: 'order' | 'env' | 'permission' | 'size' | 'other'
  /** 归并键（归一化后的失败首行）——排障时用，屏上不印。 */
  signature: string
  /** 证据（最多 `maxEvidence` 条）。 */
  evidence: LessonSignal[]
}

/** 扫了多少、丢了多少——**没挖到**时要能分清「本仓没有坑」与「没扫到」。 */
export interface MineReport {
  candidates: LessonCandidate[]
  scanned: { files: number; failures: number; sessionsSkipped: number }
}

export interface MineOptions {
  /** 至少出现几次才算「反复」（缺省 2——出现一次的是偶然，不该写进规范）。 */
  minCount?: number
  /** 最多扫几个会话文件（按 mtime 降序取最近的；缺省 200）。 */
  maxFiles?: number
  /** 每条候选最多带几条证据（缺省 3——面板一行放不下更多，全量在 JSONL 里）。 */
  maxEvidence?: number
  /** 最多给几条候选（缺省 8）。 */
  limit?: number
}

/**
 * 归一化失败文案（归并键）：**数字/十六进制/绝对路径都换成占位**——
 * 同一个坑在不同文件上重演时，原文只有路径不同（实测：`edit 需先 read_file：<路径>` 出现过两种路径，
 * 归一化前是两条各 1 次的候选，归一化后才是「这是一类坑」）。
 */
export function 失败签名(error: string): string {
  const 首行 = error.split('\n')[0] ?? ''
  return 首行
    .trim()
    .replace(/(?:\/[\w.\-+@%]+){2,}\/?/g, '<path>') // 绝对路径（先于数字替换：路径里常有数字）
    .replace(/[0-9a-f]{6,}/gi, '<hash>')
    .replace(/\d+/g, '<n>')
    .slice(0, 80)
}

/** 归类 + 措辞。**顺序敏感**：越具体的规则越靠前（`权限拒绝` 里也可能带路径）。 */
export function 归类(error: string, tool: string | undefined): Pick<LessonCandidate, 'kind' | 'cue' | 'lesson'> {
  const 谁 = tool === undefined ? '' : `\`${tool}\``
  if (/^goal[:：].*(尚未|先 create|未设定)/.test(error)) {
    return {
      kind: 'order',
      cue: '接活后想直接改文件',
      lesson: '先 `goal create` 立目标再动手——没有活跃目标时，改过文件的一轮会被 completion-guard 拦下',
    }
  }
  // 这两个字只在「工具自己报的那句话」里出现，用常量拼以免改名后规则静默失效
  if (new RegExp(`需先 ${READ_FILE}`).test(error)) {
    return {
      kind: 'order',
      cue: '要 edit 一个没读过的文件',
      // 工具名走单一来源（`names.ts`）：改名时这句给人看的话要跟着改，否则它教的动作已经不存在了
      lesson: `先 \`${READ_FILE}\` 它再 edit——工具拒绝对没读过的文件动手（防「凭记忆改」，不是拦你）`,
    }
  }
  if (/需安装|brew install|command not found|not found in PATH/.test(error)) {
    return {
      kind: 'env',
      cue: `要用 ${谁 === '' ? '某个命令' : 谁} 时`,
      lesson: '本机缺这个工具（原文里有安装提示）：先装上，或换一条不依赖它的路（别反复重试同一个调用）',
    }
  }
  if (/文件过大|too large|bytes >/.test(error)) {
    return {
      kind: 'size',
      cue: '要整读一个很大的文件',
      lesson: '别整读：先 `grep`/`glob` 定位，再用 `offset`/`limit` 分段读',
    }
  }
  if (/权限拒绝|逃逸工作目录|不在允许的工作目录/.test(error)) {
    return {
      kind: 'permission',
      cue: `在 ${谁 === '' ? '工具' : 谁} 里用了越界的路径`,
      lesson: '工作目录就是项目根：写相对路径，别 `cd <绝对路径> &&`——越界会被 policy 直接拒，重试没用',
    }
  }
  return {
    kind: 'other',
    cue: `用 ${谁 === '' ? '这个工具' : 谁} 时反复失败`,
    lesson: '同一处已经失败过：先读上一次的输出再决定（改参数/换工具），别原样重试',
  }
}

/** 一个会话里挖出来的信号（按文件一次过）。 */
function 扫一个会话(events: readonly SessionEvent[], file: string): LessonSignal[] {
  const 名字 = new Map<string, string>()
  const out: LessonSignal[] = []
  for (const e of events) {
    if (e.type === 'message/assistant') {
      for (const b of e.content) {
        if (b.type === 'tool-call' && typeof b.toolName === 'string') 名字.set(b.toolCallId, b.toolName)
      }
      continue
    }
    if (e.type !== 'tool/result') continue
    const o = e.output
    // 只认 `{error}` 形状：那是 dispatch 判定的**硬失败**（`exitSemantics`/`falseGreen` 是另一类事实，
    // 不属于「这个坑把人绊倒了」，别混进来）
    if (typeof o !== 'object' || o === null || !('error' in o)) continue
    const err = (o as { error: unknown }).error
    if (typeof err !== 'string' || err.trim() === '') continue
    const tool = 名字.get(e.toolCallId)
    out.push({ file, seq: e.seq, ...(tool !== undefined ? { tool } : {}), error: err.split('\n')[0]!.slice(0, 200) })
  }
  return out
}

/**
 * 扫一个会话目录，产出候选教训（**只读**：不写任何文件，真相仍在 JSONL 里）。
 *
 * 排序：**跨会话数优先**（4 个会话都踩过的坑 > 同一次会话里踩了 20 次的坑），其次次数；
 * `other` 兜底类排最后——它的措辞最泛，价值最低。
 */
export async function mineLessons(dir: string, opts: MineOptions = {}): Promise<MineReport> {
  const minCount = opts.minCount ?? 2
  const maxFiles = opts.maxFiles ?? 200
  const maxEvidence = opts.maxEvidence ?? 3
  const limit = opts.limit ?? 8
  let entries: { file: string; mtime: number }[] = []
  try {
    const all = await readdir(dir)
    for (const name of all.filter((n) => n.endsWith('.jsonl'))) {
      try {
        entries.push({ file: join(dir, name), mtime: (await stat(join(dir, name))).mtimeMs })
      } catch {
        // 单个文件 stat 失败（被删/权限）⇒ 跳过它，不炸整次挖掘
      }
    }
  } catch {
    // 目录不存在（这个 cwd 没跑过会话）⇒ 空报告，调用方如实说「没扫到会话」
    return { candidates: [], scanned: { files: 0, failures: 0, sessionsSkipped: 0 } }
  }
  entries = entries.sort((a, b) => b.mtime - a.mtime).slice(0, maxFiles)
  const 全部: LessonSignal[] = []
  let skipped = 0
  for (const { file } of entries) {
    try {
      const events = await loadEvents(file) // 容忍 torn tail（半行被丢弃，不当成崩溃）
      全部.push(...扫一个会话(events, basename(file)))
    } catch {
      skipped += 1 // 损坏/读不动：计数如实报，不让它消失
    }
  }
  const 组 = new Map<string, LessonSignal[]>()
  for (const s of 全部) {
    const key = 失败签名(s.error)
    const list = 组.get(key)
    if (list === undefined) 组.set(key, [s])
    else list.push(s)
  }
  const candidates: LessonCandidate[] = []
  for (const [signature, list] of 组) {
    if (list.length < minCount) continue
    const { kind, cue, lesson } = 归类(list[0]!.error, list[0]!.tool)
    const sessions = new Set(list.map((s) => s.file)).size
    candidates.push({ cue, lesson, count: list.length, sessions, kind, signature, evidence: list.slice(0, maxEvidence) })
  }
  const 序: Record<LessonCandidate['kind'], number> = { order: 0, env: 1, permission: 2, size: 3, other: 9 }
  candidates.sort((a, b) => 序[a.kind] - 序[b.kind] || b.sessions - a.sessions || b.count - a.count)
  return {
    candidates: candidates.slice(0, limit),
    // `files` 是**真读进来的**份数（读不动的那些只进 `sessionsSkipped`）——否则「扫了 5 份」里
    // 混着 2 份打不开的，这句计数就成了虚报
    scanned: { files: entries.length - skipped, failures: 全部.length, sessionsSkipped: skipped },
  }
}
