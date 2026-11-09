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
import { applyEssenceGate } from './essence-gate.ts'
import { personaVisible, type MemoryLog } from './memory.ts'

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
}): { run: (ctx: AutoExtractContext) => Promise<void> } {
  return {
    run: async ({ log, llm, signal, sessionId, personaId }) => {
      // **授权闸前置**（2026-10-19）：撤销后连提取的 LLM 调用都不该发生——此前检查在提取之后，
      // 仍会烧一次调用并把会话内容发出去。撤销时也不落 `memory/extract`（那次提取根本没发生）。
      if (own.authorization?.('projects').allowed === false) return
      try {
        const 提取结果 = await extractMemories({
          llm: own.llm ?? llm,
          messages: log.state.messages,
          // **人格记忆隔离**：给 LLM 看的「已有事实」按人格过滤——否则人格会话会看到别人格的
          // 记忆、据此写重复/冲突条目（且提取结果可能反过来覆盖公共记忆）。
          existingFacts: [...own.store.state.facts.values()].filter((f) => personaVisible(f, { persona: personaId })),
          ...(signal ? { signal } : {}),
        })
        // **知识准入闸**（G4-01）：LLM 的 `admit` 只是**意见**，过闸才写（答不出「可迁移到哪」的降级为 reject）；
        // `supersede` 走 `forget(supersededBy)`——旧条目**封口不删**。**fail-closed**：解析失败 ⇒ 一条都不写，绝不回退原始产出。
        const { admitted, rejected } = applyEssenceGate(提取结果.memories)
        // **闸的裁决留痕**（G4-01 自审中项）：拒绝理由此前只在内存里，产物里看不出「为什么没记住」。
        // `ignorable: true`（纯诊断，不进 fold）；**空的三种成因各记各的**（2026-10-23，`extractFlags` 是唯一映射）。
        // **usage/model（`P1-39` 步一）**：提取是旁路 LLM 调用，此前它的账不在任何日志里 ⇒ `daluo usage` 系统性少算它。
        await log.append({
          sessionId,
          seq: log.nextSeq(),
          ts: new Date().toISOString(),
          type: 'memory/extract',
          ignorable: true,
          admitted: admitted.map((m) => m.key),
          rejected: rejected.map((r) => ({ key: r.key, reason: r.reason })),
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
            // **人格归属**：人格会话自动提取的记忆带该人格签名；缺省会话不带（公共记忆）。
            ...(personaId !== undefined ? { persona: personaId } : {}),
          })
          // 取代：把被取代的旧条目**封口**（正文保留、可审计）。旧 key 不存在时跳过（LLM 可能记错 key）。
          if (m.action === 'supersede' && m.supersedesKey !== undefined && own.store.state.facts.get(m.supersedesKey) !== undefined) {
            await own.store.forget({ key: m.supersedesKey, reason: 'resolved', supersededBy: m.key, ...(personaId !== undefined ? { persona: personaId } : {}) })
          }
        }
      } catch (error) {
        // 静默不阻断，但**不留零痕迹**（评审 P2）。留痕本身失败也要吞（闭包契约：保证不抛）。
        await recordExtractFailure(log, sessionId, error).catch(() => undefined)
      }
    },
  }
}
