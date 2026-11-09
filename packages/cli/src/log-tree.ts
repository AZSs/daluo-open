/**
 * `daluo log --tree` 的出口实现（`spec/trace-tree.md`）：**全量**读会话日志 → 因果树投影 → 终端行。
 *
 * **为什么单独一个文件**（不是塞进 `log.ts`）：本仓的损坏策略注册表
 * （`core/src/session/corruption-policy.ts`）以**文件**为登记粒度，而这里与 `log.ts` 的读法是
 * **两种不同的损坏策略**——`log.ts` 走 `readTailEvents`（`windowed`：有意看不到窗口外的损坏），
 * 树必须走 `loadEvents` 全量（`tolerate-last-line`：裁掉头部那条就等于换了根）。两种策略挤在一个
 * 文件里，登记表就只能二选一 —— 那是把「如实声明」换成「挑一个说得过去的」。拆开各自登记。
 *
 * 渲染是纯函数（`渲染树`），读盘与退出码收在 `打印因果树`——测试可以只要前者。
 */
import { basename } from 'node:path'

import { buildTraceTree, loadEvents } from '@daluo/core/internal'
import type { SessionEvent, TraceSpan, TraceTree } from '@daluo/core/internal'

import { EXIT } from './exit-codes.ts'

/** 出口只需要这两条通道（结构上兼容 `LogCommandIO`，不反向依赖 `log.ts`）。 */
export interface TreeCommandIO {
  out: (line: string) => void
  err: (line: string) => void
}

/** 树里所有 span（含后代）—— 用来在表头汇总证据等级与未收尾数。 */
function 扁平(spans: readonly TraceSpan[]): TraceSpan[] {
  return spans.flatMap((s) => [s, ...扁平(s.children)])
}

/** 属性值太长就截断（子代理的 `task` 常有整段判据，一行几百字会把树压成散文）。 */
const 属性值 = (v: string | number | boolean): string => {
  const s = String(v)
  return s.length > 60 ? `${s.slice(0, 60)}…` : s
}

/** 单个 span → 若干行（缩进两空格一级；`← 说明` 只在未闭合时出现）。纯函数。 */
function 渲染span(span: TraceSpan, depth: number): string[] {
  const 时长 = span.durationMs === undefined ? '' : `  ${(span.durationMs / 1000).toFixed(1)}s`
  const 属性 = span.attrs === undefined || Object.keys(span.attrs).length === 0
    ? ''
    : `  ${Object.entries(span.attrs).map(([k, v]) => `${k}=${属性值(v)}`).join(' ')}`
  const 说明 = span.note === undefined ? '' : `  ← ${span.note}`
  const 行 = `${'  '.repeat(depth)}${span.kind}  #${span.fromSeq}→#${span.toSeq}  ${span.status}${时长}  ${span.name}${属性}${说明}`
  return [行, ...span.children.flatMap((子) => 渲染span(子, depth + 1))]
}

/**
 * 因果树 → 终端行（纯函数，测试直接喂 `buildTraceTree` 的结果）。
 *
 * 表头**必须**说清归属证据（`spec/trace-tree.md` 的证据分级）：`seq` = 按 append 顺序推断、
 * `data` = 事件自带 `parentSeq`。把「这是推断出来的父子关系」藏在实现里，等于让读的人
 * 误以为日志里真的记了父子——本仓禁止这种默认。
 */
export function 渲染树(tree: TraceTree): string[] {
  const 全 = 扁平([...tree.preamble, ...tree.runs])
  const 有data = 全.some((s) => s.evidence === 'data')
  const 未收尾 = 全.filter((s) => s.status === 'unfinished').length
  const 头 =
    `${tree.runs.length} 个 run` +
    (tree.preamble.length === 0 ? '' : ` + ${tree.preamble.length} 条 run 之前的编排`) +
    `  ·  归属证据：${有data ? 'data（事件自带 parentSeq）' : 'seq（事件未带 parentSeq，按 append 顺序推断）'}` +
    (未收尾 === 0 ? '' : `  ·  未收尾 ${未收尾} 个`)
  return [头, ...tree.preamble.flatMap((s) => 渲染span(s, 0)), ...tree.runs.flatMap((s) => 渲染span(s, 0))]
}

/**
 * 打印一个会话的因果树，返回进程退出码（0 成功；4 日志损坏）。
 *
 * **全量读**（`loadEvents`）而不是尾部读：一个 run 从它的 user 消息起到下一个真实 user 消息之前
 * 为止，裁掉头部那条就等于换了根。末行残行与「不认但标了可跳过」的事件都经 stderr 说出来
 * （本仓禁止静默丢），中间行损坏 ⇒ 退出码 4。
 */
export async function 打印因果树(file: string, io: TreeCommandIO): Promise<number> {
  let events: readonly SessionEvent[]
  try {
    events = await loadEvents(file, {
      onTruncated: (info) => io.err(`  ⚠ 日志末行损坏（第 ${info.line} 行），已忽略该残行`),
      onIgnored: (info) => io.err(`  ⚠ 跳过本版本不认识的事件（${info.type}，第 ${info.line} 行）`),
    })
  } catch (error) {
    io.err(`daluo log: ${error instanceof Error ? error.message : String(error)}`)
    return EXIT.corrupt
  }
  io.out(`${basename(file)}  ·  ${events.length} 条事件`)
  for (const line of 渲染树(buildTraceTree(events))) io.out(line)
  return EXIT.ok
}
