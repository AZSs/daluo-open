/**
 * 大罗核心入口。
 *
 * 已实现能力：
 * - re-export @daluo/cordis 的 Context/Service（vendor 改名后跨包引用基座，smoke 验证）。
 * - 事件契约 SessionEvent v1（spec/session-event.md，zod 单一来源，schema 单测全绿）。
 * - 会话真相投影 fold v1（spec/fold.md，确定性纯函数，8 用例全绿）。
 * - JSONL 事件日志存储层 v1（spec/jsonl-store.md，append/load 纯读写，9 用例全绿）。
 * - 会话事件日志 EventLog v1（spec/event-log.md，append→落盘→fold 闭环，11 用例全绿）。
 * - 声明式 steps 调度器 v1（spec/scheduler.md，outcome 驱动游标 + textLoop/overflow 检测 step，19 用例全绿）。
 * - LLM transport v1（spec/llm-transport.md，env 配置 + 非流式 chat.completions，真实冒烟通过，11 用例全绿）。
 * - 决策点可插拔 v1（spec/decision-points.md，cordis 原生 waterfall 事件，8 用例全绿）。
 * - AgentRunner v1（spec/agent-runner.md，真实单轮 agent 会话，5 用例全绿 + 真实整链冒烟通过）。
 * - 多轮续跑 / tool 执行循环 / subagent·workflow 编排 / 记忆 / policy / compaction（见 TODO.md 已完成索引）。
 */
export { Context, Service } from '@daluo/cordis'

export * from './session/event/schema.ts'
export * from './session/fold.ts'
export * from './session/storage/jsonl.ts'
export * from './session/event-log.ts'
export * from './session/compaction.ts'
export * from './session/token-estimator.ts'
export * from './session/context-budget.ts'
export * from './session/scheduler/scheduler.ts'
export * from './session/search.ts'
export * from './session/project-paths.ts'
export * from './session/search-index.ts'
export * from './search/gram.ts'
export * from './search/derived-index.ts'
export * from './session/scheduler/steps/text-loop.ts'
export * from './session/scheduler/steps/detect-text-loop.ts'
export * from './session/scheduler/steps/recover-text-loop.ts'
export * from './session/scheduler/steps/completion-guard.ts'
export * from './session/scheduler/steps/overflow.ts'
export * from './llm/env.ts'
export * from './llm/client.ts'
export * from './hooks/decision-points.ts'
export * from './agent/runner.ts'
export * from './agent/assembly.ts'
export * from './agent/auto-memory.ts'
export * from './agent/guardian.ts'
export * from './agent/escalation.ts'
export * from './agent/repeat-reminder.ts'
export * from './agent/tool.ts'
export * from './agent/file-gate.ts'
export * from './agent/tool-registry.ts'
export * from './agent/tools/index.ts'
export * from './agent/tools/edit-core.ts'
export * from './agent/tools/multiedit.ts'
export * from './agent/tools/session-search.ts'
export * from './agent/tools/plan.ts'
export * from './agent/tools/goal.ts'
export * from './agent/tools/subagent.ts'
export * from './agent/tools/memory.ts'
export * from './agent/tools/todo.ts'
export * from './agent/tools/ask-user-question.ts'
export * from './agent/tools/skill.ts'
export * from './skill/provider.ts'
export * from './skill/registry.ts'
export * from './skill/fs-provider.ts'
export * from './agent/tools/web-fetch.ts'
export * from './agent/tools/verify.ts'
export * from './agent/tools/declare-unverifiable.ts'
export * from './net/ssrf.ts'
export * from './net/fetch.ts'
export * from './net/html.ts'
export * from './memory/memory.ts'
export * from './agent/to-llm.ts'
export * from './agent/request-step.ts'
export * from './agent/tool-dispatch.ts'
export * from './agent/policy.ts'
export * from './mcp/client.ts'
export * from './mcp/server.ts'
export * from './mcp/tools.ts'
export * from './mcp/http.ts'
export * from './mcp/env.ts'
export * from './mcp/assembly.ts'
export * from './lsp/client.ts'
export * from './lsp/tools.ts'
export * from './lsp/manager.ts'
export * from './lsp/env.ts'
export * from './lsp/diagnostics.ts'
