/**
 * tool-dispatch step（spec/tool-loop.md 决策 3 + spec/parallel-tools.md）：
 * 消费 fold 态 toolCalls map 中「待执行」的 call，dispatch before/tool → 执行 → append tool/result → 回 request。
 * 执行并行 + append 串行（工具 run 并发，tool/result 事件按 seq 顺序写——事件日志真相有序）。
 * 单一真相源：不反向扫描 messages（fold 已把 tool-call 提取进 toolCalls）——原则①。
 */
import type { Step, StepContext } from '../session/scheduler/scheduler.ts'
import type { EventLog } from '../session/event-log.ts'
import { join } from 'node:path'
import { dispatchToolPoint } from '../hooks/decision-points.ts'
import type { PendingToolCall } from '../hooks/decision-points.ts'
import { isPolicyDenied, isPolicyAsk } from './policy.ts'
import { parametersToZod } from './tool-schema.ts'
import { budgetTurn } from './tool-result-budget.ts'
import { gateFileAccess, recordFileState, type FileState, type ReadSlice } from './file-gate.ts'
import { EDIT, READ_FILE, WRITE_FILE } from './tools/names.ts'

/** 待执行的 call = fold toolCalls 里无 output 的 entry（刚声明未执行；历史已执行的都有 output）。 */
function pendingCalls(log: EventLog): { toolCallId: string; toolName: string; input: unknown }[] {
  return [...log.state.toolCalls.values()].filter((c) => !('output' in c))
}

/** 从已校验 input 取 path（文件工具）与 read 窗口。 */
function fileArgs(parseData: unknown): { path?: string; slice?: ReadSlice } {
  const d = (parseData ?? {}) as Record<string, unknown>
  const path = typeof d.path === 'string' ? d.path : undefined
  const offset = typeof d.offset === 'number' ? d.offset : undefined
  const limit = typeof d.limit === 'number' ? d.limit : undefined
  return { path, slice: offset !== undefined || limit !== undefined ? { offset, limit } : undefined }
}

/** 单 call 执行（决策点 + policy + ask 确认 + schema 校验 + 文件门 + tool.run）→ 最终事件 output。可并发。 */
async function executeCall(
  decision: import('@daluo/cordis').Context,
  tools: Record<string, import('./tool.ts').Tool>,
  call: { toolCallId: string; toolName: string; input: unknown },
  readSet: Set<string>,
  fileState: FileState,
  askUser?: (question: string) => Promise<boolean>,
  /** write/edit 成功后置诊断 probe（spec/c3-lsp.md 演进）：查 LSP 诊断并返回文本块（'' = 无）；尽力而为。 */
  afterEditDiag?: (path: string) => Promise<string>,
): Promise<{ toolCallId: string; toolName: string; maxResultSizeChars?: number; output: unknown }> {
  // dispatch before/tool 决策点：listener 可改/拦截（policy 拒绝返回 __policyDenied 标记）。
  // meta = 工具执行元数据（从注册工具提取），供 policy/file-gate 判别（非按名 if）。未注册 → undefined。
  const registered = tools[call.toolName]
  const pending: PendingToolCall = {
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    input: call.input,
    ...(registered
      ? { meta: { readOnly: registered.readOnly, pathScoped: registered.pathScoped, fileAccess: registered.fileAccess, shell: registered.shell, capability: registered.capability, maxResultSizeChars: registered.maxResultSizeChars } }
      : {}),
  }
  let approved = dispatchToolPoint(decision, pending)
  // 预算元数据（spec/result-budget.md）：policy 不改名，直接读注册工具声明；产物根在 ctx（run 处装配）
  const meta = { toolName: call.toolName, maxResultSizeChars: tools[call.toolName]?.maxResultSizeChars }

  if (isPolicyDenied(approved.input)) {
    return { toolCallId: call.toolCallId, ...meta, output: { error: `权限拒绝：${approved.input.__policyDenied}` } }
  }
  // ask 哨兵（spec/c1-permission-ask.md）：动作命中 ask 规则 → 问用户。无通道（run/server）fail-safe deny。
  if (isPolicyAsk(approved.input)) {
    const question = approved.input.__policyAsk
    if (!askUser) {
      return { toolCallId: call.toolCallId, ...meta, output: { error: `权限：${question}（无交互通道，已拒绝——fail-safe）` } }
    }
    const allow = await askUser(question)
    if (!allow) {
      return { toolCallId: call.toolCallId, ...meta, output: { error: `权限：用户拒绝（${question}）` } }
    }
    // allow → 清 ask 哨兵（哨兵不进 schema/工具，也不进日志）
    const { __policyAsk: _omit, ...rest } = approved.input
    approved = { ...approved, input: rest }
  }
  const tool = tools[approved.toolName]
  if (!tool) {
    return { toolCallId: call.toolCallId, ...meta, output: { error: `tool-dispatch: 未注册工具 '${approved.toolName}'` } }
  }
  // dispatch 层 schema 校验（tools.md 校验收敛）：缺参/错型 → error result，工具 run 不再重复 typeof 检查
  const input = approved.input as Record<string, unknown>
  const parse = parametersToZod(tool.parameters).safeParse(input)
  if (!parse.success) {
    const issues = parse.error.issues.map((i) => i.message).join('; ')
    return { toolCallId: call.toolCallId, ...meta, output: { error: `tool-dispatch: ${approved.toolName} 参数校验失败：${issues}` } }
  }
  // 文件门（spec/file-gate.ts）：read 去重 + write/edit read-first/防陈旧
  const { path: inputPath, slice } = fileArgs(parse.data)
  const fileTool: 'read_file' | 'write_file' | 'edit' | undefined =
    approved.toolName === READ_FILE || approved.toolName === WRITE_FILE || approved.toolName === EDIT
      ? (approved.toolName as 'read_file' | 'write_file' | 'edit')
      : undefined
  if (inputPath && fileTool) {
    const gate = await gateFileAccess({
      tool: fileTool,
      path: inputPath,
      slice: fileTool === READ_FILE ? slice : undefined,
      state: fileState,
      readSet,
    })
    if (gate.action === 'deny') return { toolCallId: call.toolCallId, ...meta, output: { error: gate.message } }
    if (gate.action === 'dedupe') return { toolCallId: call.toolCallId, ...meta, output: gate.output } // 跳过真读
  }
  const outcome = await tool.run(parse.data as Record<string, unknown>)
  // 工具成功 → 记 run 态：read 记窗口（同窗去重）；write/edit 置 dirty（内容已非上次 read，去重失效）+ 更新 mtime
  if (outcome.kind === 'success' && inputPath && fileTool) {
    readSet.add(inputPath) // 我方 read/创建/改写后视为「已知内容」，后续 edit/write 放行
    await recordFileState({ tool: fileTool, path: inputPath, slice: fileTool === READ_FILE ? slice : undefined, state: fileState })
  }
  let output: unknown = outcome.kind === 'success' ? outcome.output : { error: outcome.message }
  // write/edit 后置诊断注入（spec/c3-lsp.md 演进）：并入 tool/result.output = agent 决策真相，
  // 随 fold→to-llm 自动透传下轮 request、可重放。只拼 string output；probe 尽力而为绝不让 edit 失败。
  if (
    outcome.kind === 'success' && fileTool && (fileTool === WRITE_FILE || fileTool === EDIT) &&
    afterEditDiag && inputPath && typeof output === 'string'
  ) {
    try {
      const block = await afterEditDiag(inputPath)
      if (block) output = `${output}\n${block}`
    } catch {
      // probe 异常 → 丢弃诊断块（编辑结果不受影响）
    }
  }
  return {
    toolCallId: call.toolCallId,
    ...meta,
    output,
  }
}

export function createToolDispatchStep(): Step {
  return {
    id: 'tool-dispatch',
    run: async (ctx: StepContext, log: EventLog) => {
      const tools = ctx.tools ?? {}
      const decision = ctx.decision
      if (!decision) throw new Error('tool-dispatch: ctx 缺 decision 装配')
      if (Object.keys(tools).length === 0) throw new Error('tool-dispatch: ctx 未装配任何工具')

      const sessionId = log.state.sessionId
      if (!sessionId) throw new Error('tool-dispatch: 日志无 sessionId')

      const calls = pendingCalls(log)
      if (calls.length === 0) {
        // 无待执行 tool-call（异常状态，fail loud——tool-dispatch 不应在无 call 时被调到）
        throw new Error('tool-dispatch: 日志中无待执行的 tool-call')
      }

      // 段1：执行并行（Promise.all 保 calls 顺序）；readSet/fileState 跨轮（read-first + 文件门，ctx 装配）
      const readSet = ctx.readSet ?? new Set<string>()
      const fileState = ctx.fileState ?? new Map<string, import('./file-gate.ts').FileStamp>()
      const executions = await Promise.all(
        calls.map((call) => executeCall(decision, tools, call, readSet, fileState, ctx.askUser, ctx.afterEditDiag)),
      )

      // 段1.5：统一结果预算（spec/result-budget.md）——A 级单结果 + B 级每批聚合，append 前落到有界 stub/省略。
      // 产物根按 sessionId 嵌套（ctx.toolResultsDir/<sessionId>）：防跨会话同名 toolCallId 覆盖溢出文件。
      // 无根 → 内联省略 fallback（每项自限；批聚合需产物根，spec §7 诚实语义）。
      const budgetDir = ctx.toolResultsDir
        ? join(ctx.toolResultsDir, sessionId.replace(/[^a-zA-Z0-9._-]/g, '_'))
        : undefined
      const outputs = await budgetTurn(executions, budgetDir)

      // 段2：append 串行（tool/result 按 seq 顺序写——事件日志真相有序，EventLog.append 校验 seq 单调）
      let seq = log.snapshot().length + 1
      for (let i = 0; i < executions.length; i++) {
        const { toolCallId } = executions[i]!
        await log.append({
          sessionId,
          seq,
          ts: new Date().toISOString(),
          type: 'tool/result',
          toolCallId,
          output: outputs[i], // executeCall 已产原始产物 → budgetTurn 预算后的事件形态（full ≤ 限额 / stub / 省略）
        })
        seq += 1
      }
      return { next: 'request' } // 游标回归：LLM 看 result 继续
    },
  }
}

