import { appendEventLocked } from '@daluo/core/internal'
/**
 * 引擎边界段（原 `core/src/agent/runner.ts` 的自动记忆提取段，2026-11-05 随 memory 引擎
 * 拆出 core——内核边界收敛第 5 刀的接缝反转）。
 *
 * **分工**：内核（runner）保「何时」——run 结束时机、turn 心跳看护、已中断跳过；
 * 引擎（本件）管「怎么做」——授权前置、LLM 提取、精华闸、写 `memory/extract` 事件、
 * 写 store、失败留痕。事件 schema 是内核契约（词汇表冻结，`vocabulary-freeze.test.ts`），
 * 这里只构造事件对象往内核的 EventLog 里 append。
 *
 * **闭包契约：保证不抛**。所有失败路径（LLM 错、解析失败、写盘失败）自己消化并留痕
 * （`recordExtractFailure`）；内核的 catch 只是兜底，不该被走到。
 */
import type { EventLog, LlmClient } from '@daluo/core/internal'

import { extractFlags, extractMemories, recordExtractFailure } from './auto-memory.ts'
import { DEFAULT_MAX_ANALYSES_PER_PROCESS, detectLearningSignal } from './learning-signal.ts'
import { applyEssenceGate } from './essence-gate.ts'
import { 是有效的人工条目, personaVisible, type MemoryLog } from './memory.ts'

/**
 * 边界段的运行上下文（runner 注入：会话日志、缺省 LLM、中断信号、会话 id）。
 * `personaId`（人格记忆隔离，master 线汇入第 5 刀）：人格会话的提取按它过滤 existingFacts、
 * 给写入签名；缺省人格（undefined）= 公共记忆口径。
 */
export interface AutoExtractContext {
  log: EventLog
  llm: LlmClient
  signal?: AbortSignal
  sessionId: string
  personaId?: string
}

/**
 * 装配引擎边界段：装配方（cli 的 run/chat/TUI、server 的 /chat）用它把「提取→闸→写事件→
 * 写 store」整个流程交给 runner 的 `RunInput.autoExtract`。
 *
 * `llm` 缺省复用 runner 的 `input.llm`（spec/a4-memory.md Phase 4/5 的既有语义）；
 * `authorization` 来自 `MemoryStores.authorization`（G4-04 后半：自动提取**也要过闸**——
 * 2026-09-22 自审严重项，此前闸只包住三个记忆工具，撤销后自动写入照旧，「撤销的是通路」不成立）。
 */
export function autoExtractBoundary(own: {
  store: MemoryLog
  llm?: LlmClient
  authorization?: (scope: 'projects' | 'global') => { allowed: boolean; reason?: string }
  /**
   * **每进程沉淀分析上限**（`P1-f`，缺省 6）：上限收在闭包里 ⇒ CLI / server / TUI 共用同一份语义，
   * 不散落在各装配点（否则「同一个进程两个入口两套上限」）。只约束**真发 LLM 的分析**——
   * 被成本闸跳过的不占额度（没花钱的不算「分析」）。
   */
  maxAnalysesPerProcess?: number
}): { run: (ctx: AutoExtractContext) => Promise<void> } {
  /** 本进程（本闭包实例）已真发过几次提取分析（进程内运行态，豁免进日志：进程死即灭）。 */
  let 已分析 = 0
  const 上限 = own.maxAnalysesPerProcess ?? DEFAULT_MAX_ANALYSES_PER_PROCESS
  /** 成本闸跳过也留痕（可复盘「这轮为什么没学」）——不写调用账（这次根本没发）。 */
  const 记跳过 = async (log: EventLog, sessionId: string, reason: 'no-evidence' | 'analysis-limit', detail: string): Promise<void> => {
    await appendEventLocked(log, {
      sessionId,
      ts: new Date().toISOString(),
      type: 'memory/extract',
      ignorable: true,
      admitted: [],
      rejected: [],
      gate: { reason, detail },
    })
  }
  return {
    run: async ({ log, llm, signal, sessionId, personaId }) => {
      // **授权闸前置**（2026-10-19）：撤销后连提取的 LLM 调用都不该发生——此前检查在提取之后，
      // 仍会烧一次调用并把会话内容发出去。撤销时也不落 `memory/extract`（那次提取根本没发生）。
      if (own.authorization?.('projects').allowed === false) return
      try {
        /**
         * **沉淀前的成本闸 + 每进程上限**（`P1-f`，spec/a4-memory.md 演进「沉淀成本」）。
         * 提取是**每个 run 一次旁路 LLM 调用**，而多数 run 没有任何值得学的证据（闲聊/顺做/只读探索）。
         * 先判证据（纠错线索 / 验证结论 / 工具失败）再决定发不发；上限则给成本一个可预测的边界
         * （对齐若存每启动 6 次）。两者都**零 LLM 成本**，跳过时写一条 `gate` 留痕。
         */
        const 学证据 = detectLearningSignal({ messages: log.state.messages, events: log.snapshot() })
        if (学证据 === undefined) {
          await 记跳过(log, sessionId, 'no-evidence', '本轮没有纠错/验证/工具失败等学习证据——不发提取调用')
          return
        }
        if (已分析 >= 上限) {
          await 记跳过(log, sessionId, 'analysis-limit', `本进程已完成 ${已分析} 次沉淀分析（上限 ${上限}）——本次跳过；重启进程或换会话不再受限`)
          return
        }
        已分析 += 1
        /**
         * **工具输出证据**（`P0-7`）：从 fold 态取最近几条已完成的工具结果，编号进证据包——
         * 技术结论（「跑 check 用这条命令」）凭工具输出可核，不只凭用户一句话。
         */
        const toolResults = [...log.state.toolCalls.values()]
          .filter((c) => 'output' in c)
          .slice(-4)
          .map((c) => ({ toolCallId: c.toolCallId, toolName: c.toolName, text: JSON.stringify(c.output) ?? String(c.output) }))
        const 提取结果 = await extractMemories({
          llm: own.llm ?? llm,
          messages: log.state.messages,
          ...(toolResults.length > 0 ? { toolResults } : {}),
          // **人格记忆隔离**：给 LLM 看的「已有事实」按人格过滤——否则人格会话会看到别人格的
          // 记忆、据此写重复/冲突条目（且提取结果可能反过来覆盖公共记忆）。
          existingFacts: [...own.store.state.facts.values()].filter((f) => personaVisible(f, { persona: personaId })),
          ...(signal ? { signal } : {}),
        })
        // **知识准入闸**（G4-01）：LLM 的 `admit` 只是**意见**，过闸才写（答不出「可迁移到哪」的降级为 reject）；
        // `supersede` 走 `forget(supersededBy)`——旧条目**封口不删**。**fail-closed**：解析失败 ⇒ 一条都不写，绝不回退原始产出。
        // 无用户依据的候选在 `extractMemories` 里已被摘掉（自我强化回路兜底），这里并进同一份裁决留痕。
        const { admitted, rejected } = applyEssenceGate(提取结果.memories)
        const 全拒 = [...rejected.map((r) => ({ key: r.key, reason: r.reason })), ...(提取结果.dropped ?? [])]
        // **闸的裁决留痕**（G4-01 自审中项）：拒绝理由此前只在内存里，产物里看不出「为什么没记住」。
        // `ignorable: true`（纯诊断，不进 fold）；**空的三种成因各记各的**（2026-10-23，`extractFlags` 是唯一映射）。
        // **usage/model（`P1-39` 步一）**：提取是旁路 LLM 调用，此前它的账不在任何日志里 ⇒ `daluo usage` 系统性少算它。
        await appendEventLocked(log, {
          sessionId,
          ts: new Date().toISOString(),
          type: 'memory/extract',
          ignorable: true,
          admitted: admitted.map((m) => m.key),
          rejected: 全拒,
          ...(admitted.some((m) => m.action === 'supersede') ? { superseded: admitted.filter((m) => m.action === 'supersede').map((m) => m.supersedesKey ?? '') } : {}),
          ...extractFlags(提取结果.形状),
          ...(提取结果.usage === undefined ? {} : { usage: 提取结果.usage }), ...(提取结果.model === undefined ? {} : { model: 提取结果.model }),
        })
        // 出处 = **提取那一刻的最后一条事件**（不是 run 开头算一次的数：那样新会话恒为 1、续跑是上轮末条）
        const 来源 = { kind: 'session' as const, sessionId, seq: log.snapshot().at(-1)?.seq ?? 1 }
        for (const m of admitted) {
          // **来源**（G4-19）：自动提取是 `auto` 渠道 ⇒ 必须指向会话证据（会话 id + 提取时的游标位）。
          // 闸在 `remember` 里：给它一个 `{kind:'user'}` 会被拒（模型自己总结的东西不能借用户的名义过关）。
          await own.store.remember({
            key: m.key, content: m.content, memoryType: m.memoryType as never, confidence: m.confidence,
            source: 'auto',
            origin: 来源,
            // `P0-7`：适用条件与证据引用随记忆入库（quote 已在 extractor 里机器校验过）
            condition: m.condition,
            evidence: m.evidence,
            // **人格归属**：人格会话自动提取的记忆带该人格签名；缺省会话不带（公共记忆）。
            ...(personaId !== undefined ? { persona: personaId } : {}),
          })
          // 取代：把被取代的旧条目**封口**（正文保留、可审计）。旧 key 不存在时跳过（LLM 可能记错 key）。
          //
          // **但不许封用户亲口记的条目**（`G4-52` 的第二形态）：同 key 覆盖已经被 `pickMemoryWinner`
          // 拦住了，可 LLM 还能换个 key 再加一句 `supersede` 把用户的原话**封口**——正文没被改，
          // 但它不再是 current，效果与覆盖相同。用户说过的话只能由用户自己撤回（`forget` 工具）。
          // 新 key 那条照写（它是自己独立的机器记忆，不违反「不覆盖」），于是两条并存、都可见。
          const 取代键 = m.action === 'supersede' ? m.supersedesKey : undefined
          const 被取代 = 取代键 === undefined ? undefined : own.store.state.facts.get(取代键)
          if (取代键 !== undefined && 被取代 !== undefined && !是有效的人工条目(被取代)) {
            await own.store.forget({ key: 取代键, reason: 'resolved', supersededBy: m.key, ...(personaId !== undefined ? { persona: personaId } : {}) })
          }
        }
      } catch (error) {
        // 静默不阻断，但**不留零痕迹**（评审 P2）。留痕本身失败也要吞（闭包契约：保证不抛）。
        await recordExtractFailure(log, sessionId, error).catch(() => undefined)
      }
    },
  }
}
