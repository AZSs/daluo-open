/**
 * subagent 工具（spec/a3-subagent.md）：主代理派独立子代理（独立 session + AgentRunner 复用）跑子任务。
 * 依赖注入（非纯工具——跑子代理需 llm/decision/主会话 log，由 AgentRunner.run 装配时工厂创建）：
 *  - runSubagent：跑子会话（装配方注入复用自身 run——解 subagent→runner 循环依赖；子 run 不 enableSubagent 天然单层）；
 *  - annotate：向主会话落 subagent/start·report（装配方注入——串行补 sessionId/seq/ts，
 *    防 executeCall 并行 tool-call 撞 EventLog seq 单调）。
 * v1 单层——子代理工具集由 subagentTools 限定（装配方保证不含 subagent，防递归爆炸）。
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Tool } from '../tool.ts'
import type { InboxMessage } from '../../session/inbox.ts'
import type { SessionEvent } from '../../session/event/schema.ts'
import type { RunOutput } from '../runner.ts' // type-only（解环：运行时不 import runner）
import { asyncAgentRegistry, SUBAGENTS_DIR } from '../async-agent.ts'
import { SUBAGENT, SUBAGENT_SEND, SUBAGENT_STOP, TASK_LIST } from './names.ts'

/** 分发 Omit：SessionEvent 是 discriminated union，须逐成员 Omit 才保各 variant（普通 Omit 塌成公共键，subagentId 会丢）。 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** 事件去掉装配字段（sessionId/seq/ts——装配方补齐）的形态。 */
export type EventBody = DistributiveOmit<SessionEvent, 'sessionId' | 'seq' | 'ts'>

export interface SubagentDeps {
  /** 跑子代理（装配方注入 AgentRunner 复用——独立 session/EventLog，工具不 self-spawn 防环）。sessionId 可注入（规范名）。signal = 外部取消。messageInbox = 运行中续写消息邮箱。 */
  runSubagent: (input: { prompt: string; logFile: string; tools?: readonly Tool[]; sessionId?: string; signal?: AbortSignal; messageInbox?: () => InboxMessage | undefined }) => Promise<RunOutput>
  /** 向主会话落 subagent 事件（装配方注入：补 sessionId/seq/ts + promise chain 串行化，防并行 tool-call 撞 seq）。 */
  annotate: (event: EventBody) => Promise<void>
  /** 子代理可用工具全集（缺省纯文本；装配方传主代理工具集，工具 run 内可按 input.tools 子集过滤）。 */
  subagentTools?: readonly Tool[]
}

export function createSubagentTool(deps: SubagentDeps): Tool {
  return {
    name: SUBAGENT,
    readOnly: false,
    capability: 'subagent', // 装配 subagent 行为指引（SUBAGENT_PROMPT，spec/a3-subagent.md 主动引导）
    description:
      `派一个独立子代理完成子任务（独立 session，继承系统指引与工具），返回其最终结果。用于并行探索不同文件/方案；长任务子代理用 run_in_background 异步（spawn 后用 ${TASK_LIST} task=subagent:<id> 查结果）。`,
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: '子代理要完成的任务（独立 agent 目标）' },
        tools: { type: 'array', items: { type: 'string' }, description: '子代理可用工具名子集（缺省全部）' },
        run_in_background: { type: 'boolean', description: `异步运行：立即返回 agentId，不阻塞；用 ${TASK_LIST} task=subagent:<agentId> 查结果、${SUBAGENT_STOP} 停止` },
      },
      required: ['task'],
    },
    async run(input) {
      const task = typeof input.task === 'string' ? input.task : ''
      if (!task) return { kind: 'error', message: 'subagent: 缺少 task 参数' }

      const subagentId = `sub-${randomUUID().slice(0, 8)}`
      // 主会话先落发起（子代理运行前——审计：发起即留痕，子代理中途失败也可重放，不必等结果才见 start）
      await deps.annotate({ type: 'subagent/start', subagentId, task })

      // input.tools 子集（名字过滤 subagentTools；缺省全 subagentTools）——LLM 自主限定子代理工具面
      const named = Array.isArray(input.tools) ? input.tools.filter((n): n is string => typeof n === 'string') : []
      const tools =
        named.length > 0 && deps.subagentTools ? deps.subagentTools.filter((t) => named.includes(t.name)) : deps.subagentTools

      // 异步 spawn（spec/async-subagent.md）：spawn 后立即返回 agentId，结果经 subagent_query 查。
      // 不 annotate subagent/report——后台完成时主 EventLog 可能已跨 run 过时（旧实例 seq 会撞新事件）。
      if (input.run_in_background === true) {
        asyncAgentRegistry().spawn(async (signal, logFile) => {
          try {
            // messageInbox：运行中续写——request step 每轮 request 前从 registry 取一条消息（中途改方向）
            const result = await deps.runSubagent({
              prompt: task,
              logFile,
              tools,
              sessionId: subagentId,
              signal,
              // registry 的队列是**进程内**的（子代理用；spec/input-queue.md 决策 3 的边界）——
              // 包成 InboxMessage 是因为它没有持久回执（registry 取出即消费，不需要 inboxId）
              messageInbox: () => {
                const message = asyncAgentRegistry().takeMessage(subagentId)
                return message === undefined ? undefined : { content: message }
              },
            })
            return { status: 'completed' as const, reply: result.reply }
          } catch (error) {
            return { status: 'failed' as const, reply: error instanceof Error ? error.message : String(error) }
          }
        }, subagentId) // registry 用 subagentId 作为 agentId + 生成持久 logFile（resume 续写用）
        return { kind: 'success', output: `已启动异步子代理 ${subagentId}（${TASK_LIST} task=subagent:${subagentId} 查结果 / ${SUBAGENT_STOP} ${subagentId} 停止 / ${SUBAGENT_SEND} ${subagentId} 续写）` }
      }

      try {
        // 子代理独立 session：持久 SUBAGENTS_DIR/<subagentId>.jsonl（子会话真相保留可审计，对齐异步）。
        // 不 mkdtemp+rm 丢弃——子代理完整事件流（读文件/tool/result/中间推理）是子会话真相的一部分。
        mkdirSync(SUBAGENTS_DIR, { recursive: true })
        const logFile = join(SUBAGENTS_DIR, `${subagentId}.jsonl`)

        const result = await deps.runSubagent({ prompt: task, logFile, tools, sessionId: subagentId })
        // 结果回主（subagent/report）→ 返回 reply 给主代理继续
        await deps.annotate({ type: 'subagent/report', subagentId, result: result.reply })
        return { kind: 'success', output: result.reply }
      } catch (error) {
        // 子代理灾难性失败：仍落 report（保 start/report 成对可审计），结果带错误摘要；回主 error result 由 LLM 决策
        const message = error instanceof Error ? error.message : String(error)
        await deps.annotate({ type: 'subagent/report', subagentId, result: `__subagent_error__: ${message}` })
        return { kind: 'error', message: `subagent: 子代理执行失败（${message}）` }
      }
    },
  }
}
