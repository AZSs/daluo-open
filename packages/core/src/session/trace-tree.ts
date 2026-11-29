/**
 * 会话事件流 → **因果树**（`run → 工具批次 → 调用 / 子代理 / 工作流 → 节点`）。
 *
 * **为什么需要它**（`spec/trace-tree.md`）：事件流是 append-only 的事实，但「这条子代理是谁派出去的、
 * 这一批工具耗时多久、哪个 node 挂了」此前只能靠 `daluo log` 逐行读 seq。本仓不导出遥测（`G8-01`
 * 判「加 OTLP = 第二真相源」），但**因果不能因为不导出就不留**——导出的问题与身份的问题是两个。
 * 这里只做**纯投影**：一个函数、零外部依赖、不碰日志、不写盘。将来真要接 OTel/Jaeger，
 * 写 adapter 只消费本文件的结构，事件契约一个字不用动。
 *
 * **与 `trajectory.ts` 的分工**：轨迹是**给眼睛看的二维呈现**（回合 × 步 × 格，含正文摘要）；
 * 本文件是**给机器用的因果树**（父子、时长、状态、证据等级）。同一份事件、两种投影，互不引用语义。
 *
 * **证据分级（本刀的核心）**：每条边带 `evidence`——
 * - `'seq'`：只能按 append 顺序推断（当前**全部**如此，因为事件里没有引用字段）；
 * - `'data'`：事件自带 `parentSeq`（可选字段，老日志没有 ⇒ 零迁移），此时直接认它。
 * 实测（2026-11-09，138 个真实会话 / 5206 事件 / 270 run）：`tool/batch` 归属 833/833 可判、
 * 跨 run 的子代理 0 例、run 之外无编排事件 ⇒ **当前数据足以重建归属**，故本刀不加字段；
 * 一旦出现「跨 run 存活的后台子代理」这类顺序推断会错的情形，补 `parentSeq` 即可从 seq 升为 data，
 * 消费方零改动。
 */
import type { SessionEvent } from './event/schema.ts'
import { CORRECTION_PREFIX } from './trajectory.ts'
import { reportVerdict } from './subagent-report.ts'

/** 这条边怎么来的：`data` = 事件里有引用字段；`seq` = 按 append 顺序推断。 */
export type TraceEvidence = 'data' | 'seq'

/**
 * span 的结局：`unfinished` = 有开始、没等到收尾事件（**不猜**：不拿下一条同类事件当收尾）；
 * `inconclusive` = 收尾了但结论不明（目前只有 `verify/verdict` 的 inconclusive）。
 */
export type TraceStatus = 'ok' | 'failed' | 'unfinished' | 'inconclusive'

export type TraceSpanKind = 'run' | 'tool-batch' | 'tool-call' | 'subagent' | 'workflow' | 'workflow-node'

export interface TraceSpan {
  kind: TraceSpanKind
  /** 人可读的名字：run 取首句用户消息；批次取「N 个调用」；子代理 = subagentId；工作流 = workflowId。 */
  name: string
  fromSeq: number
  toSeq: number
  startedAt?: string
  endedAt?: string
  /** 实测跨度（毫秒）。取不到就不出现——不拿 0 冒充。 */
  durationMs?: number
  status: TraceStatus
  evidence: TraceEvidence
  /** 只在 `evidence === 'data'` 时出现：事件里声明的父节点 seq。 */
  parentSeq?: number
  /** 结构化事实（成败计数、模型、node 依赖…），原样取自事件，不改写。 */
  attrs?: Record<string, string | number | boolean>
  children: TraceSpan[]
  /** 未闭合的人话原因（CLI 直接印，不用调用方再翻译）。 */
  note?: string
}

export interface TraceTree {
  /** 根 = run（一次真实 user 消息起的一段）。 */
  runs: TraceSpan[]
  /** 第一个真实 user 消息**之前**的编排事件（如启动即起的 workflow）——单列，不为它们造空 run。 */
  preamble: TraceSpan[]
}

/** 与 `agent/tool-dispatch.ts` 的 `toolResultFailed` 同口径（一行判定）。**不 import** 是为了避免 session → agent 的反向依赖。 */
const 结果失败 = (output: unknown): boolean =>
  output !== null && typeof output === 'object' && 'error' in (output as Record<string, unknown>)

const 取字符串 = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)
const 取数字 = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const 取对象 = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {}

const 跨度 = (from: string | undefined, to: string | undefined): number | undefined => {
  if (from === undefined || to === undefined) return undefined
  const a = Date.parse(from)
  const b = Date.parse(to)
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return undefined
  return b - a
}

const 首句 = (text: string): string => {
  const 一行 = text.split('\n')[0]?.trim() ?? ''
  return 一行.length > 60 ? `${一行.slice(0, 60)}…` : 一行 === '' ? '（空消息）' : 一行
}

/** 事件里声明的父 seq（可选字段；当前 schema 无人写它，读它是为了**将来补上就自动生效**）。 */
const 声明父 = (e: SessionEvent): number | undefined => 取数字((e as unknown as Record<string, unknown>).parentSeq)

/**
 * 把**一个会话**的事件派生成因果树（纯函数：同一输入任意次调用深比较相等，且不动输入）。
 * 非本会话的事件不在本函数职责内（调用方先按 `sessionId` 过滤）。
 */
export function buildTraceTree(events: readonly SessionEvent[]): TraceTree {
  const preamble: TraceSpan[] = []
  const runs: TraceSpan[] = []
  /** 当前 span 的挂载点：当前 run，还没有 run 时挂 preamble。 */
  let 当前run: TraceSpan | undefined
  /** 待闭合的 span（key = 身份串）：子代理按 id、批次按批次 seq、工作流按 workflowId。 */
  const 开着 = new Map<string, TraceSpan>()
  /** toolCallId → 它的调用 span（结果回来时闭合）。 */
  const 调用 = new Map<string, TraceSpan>()
  /** toolCallId → 工具名（名字在 assistant 的 tool-call 块里，tool/result 自己不带）。 */
  const 工具名 = new Map<string, string>()

  const 挂 = (span: TraceSpan): void => {
    const 声明 = span.evidence === 'data' ? span.parentSeq : undefined
    // 有数据声明的父 => 按 seq 找最近的容器挂上去（当前只可能是 run，将来扩到批次/子代理内部）
    if (声明 !== undefined) {
      const 目标 = [当前run, ...runs].find((r) => r !== undefined && r.fromSeq <= 声明 && r.toSeq >= 声明)
      if (目标 !== undefined) {
        目标.children.push(span)
        return
      }
    }
    if (当前run === undefined) preamble.push(span)
    else 当前run.children.push(span)
  }

  const 有序 = [...events].sort((a, b) => a.seq - b.seq)

  for (const event of 有序) {
    const seq = event.seq
    const ts = 取字符串(event.ts)
    /** 这条事件是不是「开新 run」（真实 user 消息——harness 的纠正注入不算）。 */
    const 新run = event.type === 'message/user' && !event.content.startsWith(CORRECTION_PREFIX)
    // run 的覆盖范围跟着事件走：一个 run 从它的 user 消息起，到下一个真实 user 消息**之前**为止
    if (!新run && 当前run !== undefined) 当前run.toSeq = Math.max(当前run.toSeq, seq)
    const 声明 = 声明父(event)
    const 证据: TraceEvidence = 声明 === undefined ? 'seq' : 'data'
    const 基础 = (kind: TraceSpanKind, name: string, status: TraceStatus = 'unfinished'): TraceSpan => ({
      kind,
      name,
      fromSeq: seq,
      toSeq: seq,
      status,
      evidence: 证据,
      children: [],
      ...(ts === undefined ? {} : { startedAt: ts }),
      ...(声明 === undefined ? {} : { parentSeq: 声明 }),
    })

    if (event.type === 'message/user') {
      if (新run) {
        const span: TraceSpan = { ...基础('run', 首句(event.content)), status: 'ok' }
        当前run = span
        runs.push(span)
      }
      continue
    }
    if (event.type === 'message/assistant') {
      // 工具名登记（供批次内的调用 span 取名）；assistant 本身不建 span（它是回复，不是操作）
      for (const part of event.content) if (part.type === 'tool-call') 工具名.set(part.toolCallId, part.toolName)
      continue
    }

    if (event.type === 'tool/batch') {
      const ids = event.toolCallIds
      const span: TraceSpan = {
        ...基础('tool-batch', `${ids.length} 个调用`),
        status: event.failed > 0 ? 'failed' : 'ok',
        toSeq: seq,
        endedAt: ts,
        attrs: { ok: event.ok, failed: event.failed },
      }
      const ms = 跨度(event.startedAt, ts)
      if (ms !== undefined) span.durationMs = ms
      for (const id of ids) {
        // 批次事件在**执行之后**落盘（`ts` = 结束时间），所以调用 span 的起点必须取 `startedAt`，
        // 否则「调用 → 结果」的墙钟差会被算成 0（测不到 ≠ 0ms，见文件头）。
        const 子: TraceSpan = {
          ...基础('tool-call', 工具名.get(id) ?? id),
          fromSeq: seq,
          ...(取字符串(event.startedAt) === undefined ? {} : { startedAt: 取字符串(event.startedAt) }),
        }
        调用.set(id, 子)
        span.children.push(子)
      }
      // **不进** `开着`：批次是自闭合事件（成败计数就在它身上），没有后续收尾事件——
      // 放进去会让收尾循环把它全标成 unfinished（第一版就是这么错的）。
      挂(span)
      continue
    }

    if (event.type === 'tool/result') {
      const 子 = 调用.get(event.toolCallId)
      const 失败 = 结果失败(event.output)
      if (子 !== undefined) {
        子.status = 失败 ? 'failed' : 'ok'
        子.toSeq = seq
        if (ts !== undefined) 子.endedAt = ts
        const ms = 跨度(子.startedAt, ts)
        if (ms !== undefined) 子.durationMs = ms
      }
      // 找不到对应批次（老日志被裁过 / 顺序异常）：仍然留一个调用 span，不漏事实
      else {
        const span: TraceSpan = { ...基础('tool-call', 工具名.get(event.toolCallId) ?? event.toolCallId), status: 失败 ? 'failed' : 'ok', toSeq: seq }
        挂(span)
      }
      continue
    }

    if (event.type === 'subagent/start') {
      const span = 基础('subagent', event.subagentId)
      span.attrs = { task: event.task }
      开着.set(`agent:${event.subagentId}`, span)
      挂(span)
      continue
    }

    if (event.type === 'subagent/report') {
      const span = 开着.get(`agent:${event.subagentId}`)
      if (span !== undefined) {
        // S10：status 是权威；老日志缺 status 时由 reportVerdict 按前缀回退（唯一派生点）
        const 裁决 = reportVerdict(event)
        span.status = 裁决.status === 'failed' ? 'failed' : 裁决.status === 'unverified' ? 'inconclusive' : 'ok'
        span.toSeq = seq
        if (ts !== undefined) span.endedAt = ts
        const ms = 跨度(span.startedAt, ts)
        if (ms !== undefined) span.durationMs = ms
        开着.delete(`agent:${event.subagentId}`)
      }
      continue
    }

    if (event.type === 'verify/verdict') {
      // 验证者的收尾是 verdict（不是 subagent/report）：跨字段名配对（start.subagentId ↔ verifierId）
      const span = 开着.get(`agent:${event.verifierId}`)
      if (span !== undefined) {
        span.status = event.verdict === 'verified' ? 'ok' : event.verdict === 'falsified' ? 'failed' : 'inconclusive'
        span.toSeq = seq
        if (ts !== undefined) span.endedAt = ts
        const ms = 跨度(span.startedAt, ts)
        if (ms !== undefined) span.durationMs = ms
        开着.delete(`agent:${event.verifierId}`)
      }
      continue
    }

    if (event.type === 'workflow/start') {
      const span = 基础('workflow', event.workflowId)
      span.attrs = {
        nodes: event.nodes.length,
        edges: Object.values(event.dependsOn).flat().length,
        ...(event.waves === undefined ? {} : { waves: event.waves.length }), // S12：进度条分母
      }
      for (const node of event.nodes) {
        const 节点 = 基础('workflow-node', node.id)
        节点.attrs = { task: node.task }
        span.children.push(节点)
      }
      开着.set(`wf:${event.workflowId}`, span)
      挂(span)
      continue
    }

    if (event.type === 'workflow/end') {
      const span = 开着.get(`wf:${event.workflowId}`)
      if (span !== undefined) {
        const 失败节点 = event.results.filter((r) => r.status === 'failed').length
        const 未核实节点 = event.results.filter((r) => r.status === 'unverified').length
        span.status = 失败节点 > 0 ? 'failed' : 未核实节点 > 0 ? 'inconclusive' : 'ok'
        span.toSeq = seq
        if (ts !== undefined) span.endedAt = ts
        const ms = 跨度(span.startedAt, ts)
        if (ms !== undefined) span.durationMs = ms
        for (const 结果 of event.results) {
          const 节点 = span.children.find((n) => n.name === 结果.nodeId)
          if (节点 === undefined) continue
          // skipped = 没跑但**不是失败**（编排决定跳过）；completed = ok
          节点.status = 结果.status === 'failed' ? 'failed' : 结果.status === 'unverified' ? 'inconclusive' : 'ok'
          节点.toSeq = seq
        }
        开着.delete(`wf:${event.workflowId}`)
      }
      continue
    }
  }

  // 收尾：仍未闭合的 span 保持 unfinished，并给人话原因（不猜）
  for (const span of 开着.values()) {
    span.note = span.kind === 'workflow'
      ? '日志里没有对应的 workflow/end（编排未收尾或被截断）'
      : `日志里没有对应的${span.kind === 'subagent' ? ' subagent/report（或 verify/verdict）' : '收尾事件'}`
    span.toSeq = Math.max(span.toSeq, span.fromSeq)
  }
  // 未闭合的 node 也跟着说清楚（工作流被截断时它们全无结论）
  for (const run of runs) {
    for (const child of run.children) {
      if (child.kind !== 'workflow' || child.status !== 'unfinished') continue
      for (const node of child.children) if (node.status === 'unfinished') node.note = '所属工作流未收尾'
    }
  }
  // 父的覆盖范围必须包含子：子事件可能在父的事件之后才落盘（实测 `tool/batch` 写在
  // `tool/result` 之前，父的 seq 反而更小）。只扩 `toSeq`（序区间），**不动** `endedAt` /
  // `durationMs`——那两个是事件自报的实测值，扩了就成了编造。
  const 归拢 = (span: TraceSpan): void => {
    for (const 子 of span.children) {
      归拢(子)
      if (子.toSeq > span.toSeq) span.toSeq = 子.toSeq
    }
  }
  for (const span of [...preamble, ...runs]) 归拢(span)
  return { runs, preamble }
}
