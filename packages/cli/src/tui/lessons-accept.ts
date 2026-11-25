/**
 * 采纳一条教训的**编排层**：重新挖一遍 → 按签名找回那条候选 → 读规范文件 → 算新内容 → 原子写回
 * （spec/tui.md 刀77）。纯逻辑（块怎么算）在 `lessons-doc.ts`，这里只负责「找文件、读写、如实报错」。
 *
 * **为什么不把候选对象从面板一路传下来**：面板上的行是**一次扫描的快照**，采纳可能发生在几十秒后
 * （用户读完了才决定）。传快照就有两种错法：①快照里的证据已经过期（这中间又踩了一次，计数与证据
 * 都变了）；②面板被换过、光标落在别的行上，`value` 指的东西对不上。改成**按签名重挖一次**：
 * 签名（`失败签名()` 归一化后的失败首行）是这条坑的稳定身份，重挖拿到的计数与证据是**当下**的。
 * 找不到 = 这条已经不在列表里（日志变了、或候选被删），如实说，不凭快照硬写一条进去。
 *
 * **写盘用临时文件 + rename**：这个文件每轮会话都要整份注入模型视野，写一半崩掉会留下半截规范
 * （`rename` 在同一目录内是原子的）。写失败如实报，不留下 `.tmp`（失败时尽力删掉）。
 */
import type { LessonCandidate, MineReport } from '@daluo/core/internal'
import { 写入教训 } from './lessons-doc.ts'
import { dirname } from 'node:path'

export type 采纳结果 = { ok: true; 回执: string } | { ok: false; error: string }

/** 注入面：全部 IO 由调用方给，于是这一层能在单测里不碰真盘（也不必起 TUI）。 */
export interface 采纳依赖 {
  /** 重挖一遍（`mineLessons(目录)`）。 */
  mine: (目录: string) => Promise<MineReport>
  /** 读文件全文（不存在就抛——由这里判「还没建」）。 */
  read: (路径: string) => Promise<string>
  /** 整份覆盖写（调用方负责原子性：临时文件 + rename）。 */
  write: (路径: string, 内容: string) => Promise<void>
  /** 文件存在？（决定写哪个规范文件） */
  exists: (路径: string) => Promise<boolean>
  /** 工作区根（规范文件都在这里）。 */
  cwd: string
  /** 会话目录（`/lessons` 扫的那一处）；`undefined` = 这个会话没有日志路径。 */
  sessionsDir: string | undefined
  /**
   * **同时写进长期记忆**（`P2`，spec/tui.md 演进「教训闭环进记忆库」）：缺省不写（判据/嵌入方零回归）。
   * 返回「已存在」也是成功（同一条教训重复采纳不该重复写）——编排层把它原样拼进回执。
   */
  记进记忆?: (条: LessonCandidate) => Promise<{ ok: true; 回执: string } | { ok: false; error: string }>
}

/**
 * 规范文件的候选次序——**只在这里出现一次**：
 * ① `CLAUDE.md`：**团队文件**里它最后（冲突以它为准，见 `renderProjectDocsSection`）。注意 `M-01` 之后
 *    后面还排着本机个人文件 `AGENTS.local.md` / `CLAUDE.local.md`——那些**不进 git**，教训不能写进去
 *    （别人 clone 下来就丢了），所以这里仍只认团队文件；
 * ② `AGENTS.md`：跨工具事实标准的兜底（没有 CLAUDE.md 的仓）。
 * 两个都没有就报错——**不擅自新建**：凭空在工作区根造一个 `CLAUDE.md`，等于让 daluo 从此按一份
 * 自己编出来的规范干活，而这正是本刀要防的事（规范会被注入模型视野）。
 */
const 规范文件候选 = ['CLAUDE.md', 'AGENTS.md'] as const

/**
 * 采纳一条教训（按签名）：成功给回执（含路径、行号、怎么回滚），失败给原因。
 *
 * 一条纪律在这里落地：**任何一步出错都不许动文件**。所以先算完新内容、确认它变了，才写。
 */
export async function 采纳教训(签名: string, d: 采纳依赖): Promise<采纳结果> {
  // ① 重挖（拿当下的计数与证据）
  if (d.sessionsDir === undefined || d.sessionsDir === '') {
    return { ok: false, error: '当前会话没有日志路径（`--no-log`？）⇒ 没有会话目录可扫，挖不到证据就不能写进规范' }
  }
  let report: MineReport
  try {
    report = await d.mine(d.sessionsDir)
  } catch (error) {
    return { ok: false, error: `扫会话日志失败：${error instanceof Error ? error.message : String(error)}` }
  }
  const 条: LessonCandidate | undefined = report.candidates.find((c) => c.signature === 签名)
  if (条 === undefined) {
    return { ok: false, error: '这条候选现在不在列表里了（会话日志变了？）——重新 `/lessons` 看看' }
  }

  // ② 定落点
  let 相对: string | undefined
  for (const 名 of 规范文件候选) {
    if (await d.exists(`${d.cwd}/${名}`)) { 相对 = 名; break }
  }
  if (相对 === undefined) {
    return {
      ok: false,
      error: `这个工作区没有 ${规范文件候选.join(' / ')}——先建一个（那是这个项目的规范文件，我不擅自新建）再采纳`,
    }
  }
  const 路径 = `${d.cwd}/${相对}`

  // ③ 读 + 算
  let 原文: string
  try {
    原文 = await d.read(路径)
  } catch (error) {
    return { ok: false, error: `读不动 ${相对}：${error instanceof Error ? error.message : String(error)}——没动它` }
  }
  const 写 = 写入教训(原文, 条)
  if (!写.ok) return { ok: false, error: 写.error }
  /** 规范文件那半的回执拼上记忆那半；记忆失败**如实说**（规范已写 ≠ 全部成功）。 */
  const 拼记忆 = async (基础: string): Promise<采纳结果> => {
    if (d.记进记忆 === undefined) return { ok: true, 回执: 基础 }
    try {
      const r = await d.记进记忆(条)
      return { ok: true, 回执: r.ok ? `${基础}；${r.回执}` : `${基础}；但长期记忆没写成：${r.error}（规范那半已生效）` }
    } catch (error) {
      return { ok: true, 回执: `${基础}；但长期记忆没写成：${error instanceof Error ? error.message : String(error)}（规范那半已生效）` }
    }
  }
  if (写.动作 === '已在') {
    return 拼记忆(`这条已经在 ${相对} 里了（第 ${写.行} 行），没重复写——要更新计数就删掉那行后再采纳`)
  }

  // ④ 写（只有内容真的变了才落盘）
  try {
    await d.write(路径, 写.content)
  } catch (error) {
    return { ok: false, error: `写不进 ${相对}：${error instanceof Error ? error.message : String(error)}——原样没动` }
  }
  const 动作 = 写.动作 === '新建' ? '新建了「本仓教训」块' : '追加了一条'
  return 拼记忆(`已采纳进 ${相对}（第 ${写.行} 行，${动作}）——git diff ${相对} 就是这次改动；删掉 start/end 之间那段即回滚`)
}

/** 会话日志路径 → 会话目录（与 `/lessons` 的 `lessons()` 同一口径：目录 = 日志的 dirname）。 */
export function 会话目录Of(日志路径: string): string | undefined {
  return 日志路径 === '' ? undefined : dirname(日志路径)
}
