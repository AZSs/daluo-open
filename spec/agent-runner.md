# AgentRunner v1（真实单轮 agent 会话）

> 状态：**accepted（已实现，typecheck 0 错 + AgentRunner 单测 5 用例全绿 + 真实整链冒烟通过）**。把已落地的模块串成一次**真实 agent 会话**（真实 LLM + 真实落盘）——验证 CLAUDE.md「能真正运行」：真实 exec、真实持久化、真实协议。
> 实现落 `packages/core/src/agent/runner.ts`；CLI 落 `packages/cli`（薄壳，另 spec/随本实现）。

## Problem Statement

契约/fold/存储/EventLog/scheduler/LLM transport/决策点全部独立可跑，但**没有任何东西把它们串成一次会话**：用户一句话进去，真实 LLM 回应，会话落盘，能再恢复。需要一个 AgentRunner 编排这次真实单轮对话。

## Solution

AgentRunner：起 session（EventLog.create）→ append `session/created` + `message/user` → 用 scheduler 跑一个 request step（dispatch before/request 决策点 → 真调 LlmClient 非流式 → append `message/assistant`）→ 返回（回复 + 落盘路径）。单轮（transport 无 function calling，tool/多轮后续）。

### 领域语言

**AgentRunner**：一次真实会话的编排者——把 EventLog + scheduler + transport + 决策点接成可用闭环。
_Avoid_: runner 自己做逻辑分支（分支在 step/scheduler）；runner 只装配。

## User Stories

1. 作为用户，我想 `daluo run "帮我写个 hello.ts"` 让真实 LLM 回应并把会话落盘，以便看到一次真实 agent 会话跑通。
2. 作为用户，我想 run 输出回复文本 + 会话日志路径，以便知道发生了什么、在哪。
3. 作为核心，我想 run 前 dispatch before/request 决策点，以便 plugin 能在真实请求发出前拦截/改。
4. 作为核心，我想会话真实 append 进 EventLog（JSONL 落盘），以便能 restore 续跑。

## Implementation Decisions

### 1. StepContext 演进（接线点）

scheduler 的 `StepContext` 从「overflow 信号」扩展为 runner 装配上下文：
```ts
interface StepContext {
  overflow?: { triggered: true } | { triggered: false }
  llm?: LlmClient            // request step 用
  decision?: Context         // cordis Context：dispatch 决策点用
}
```
request step 从 `ctx.llm` 拿 transport、`ctx.decision` 派发 before/request。均 optional——scheduler 纯函数可测性保持（无 llm 时 request step 可 mock/跳过）。

### 2. AgentRunner（装配 + 编排，非分支）

```ts
export interface RunInput {
  prompt: string
  sessionId: string
  logFile: string
  llm: LlmClient
  decision: Context
  tools?: readonly Tool[]                 // 注册工具集（tool 循环）
  autoCompact?: { maxMessages: number; keepMessages: number }  // 每轮后超阈值自动 compact（长会话自愈，见 spec/compaction.md）
}
export interface RunOutput {
  reply: string
  logFile: string
}

export class AgentRunner {
  constructor() {}
  async run(input: RunInput): Promise<RunOutput>
}
```

- `run`：EventLog.create(logFile) → append session/created(seq1) + message/user(seq2, prompt) → 用 scheduler（request step）+ ctx 跑 → 取 fold 态最后 assistant 文本作 reply → 返回。
- **v1 单轮**：当时不做多轮/tool/overflow 编排，scheduler 机制已就位、留作后续 step。
  **2026-11-19 补正**：多轮 / tool 循环 / overflow 恢复均已落地，正文见 `spec/tool-loop.md`、`spec/scheduler.md`；本节保留 v1 语态，不复述后续实现。

### 3. request step（真实，落文件）

`agent/request-step.ts`（依赖经 ctx 注入，与 detectOverflowStep 读 ctx 一致，无双通道）：
```ts
const requestStep: Step = {
  id: 'request',
  run: async (ctx, log) => {
    const llm = ctx.llm
    const decision = ctx.decision
    if (!llm || !decision) throw new Error('request step: ctx 缺 llm/decision 装配') // fail loud
    // dispatch before/request 决策点（可拦截 → 抛/短路）
    const pending = { messages: 从 fold 态提取, model: llm.model }
    const req = dispatchRequestPoint(decision, pending)
    const res = await llm.complete(req.messages, { model: req.model })  // complete 支持 model 覆盖
    // append message/assistant（content 仅 text；reasoning 不进日志）；sessionId 从 log.state 取
    await log.append({ ...assistant 事件, content: [{ type: 'text', text: res.content }] })
    return { next: 'end' }
  },
}
```
- 从 fold 态（log.state）取 messages 喂 LLM；reasoning_content 丢弃（契约决策）。**但流式下它会经 `onAssistantDelta({kind:'reasoning'})` 外发**（2026-09-16，spec/streaming.md 演进2）：丢弃说的是**日志**，不是显示。
- **complete 带 model 覆盖**：transport 的 `LlmClient.complete(messages, { model })` 支持按请求覆盖 model + `LlmClient.model` getter（before/request 决策点改 model 生效）——transport 的向后兼容增强，见 spec/llm-transport.md。
- 决策点 dispatch 失败/LLM 抛错 → step throw → scheduler 上抛 → **v1 runner 原样上抛**（测试④锁 run rejects）。on/error 决策点转错误输出是后续（RunOutput 当前无 error 通道）。

### 4. 持久化

- `run` 收到 logFile（调用方定路径，如 `.daluo/sessions/<id>.jsonl`）。
- 落盘真实 JSONL（EventLog append 即 fsync）。runner 返回 logFile 供 restore。
- CLI 层负责 mkdir 目录 + 传 sessionId/logFile——runner 不碰目录管理（沿用模块化边界）。

## Testing Decisions

- **测什么**：runner 编排行为（append 序列、回复提取、决策点接线）——LLM mock 注入。
- **好测试的样子**：①run 后 log 含 session/created + message/user + message/assistant 且 seq 连续；②回复 = fold 态最后 assistant 文本；③mock LLM 返回 → content append 正确、reasoning 不进日志；④before/request 拦截（decision ctx on listener throw）→ run 抛；⑤before/request 改 model → mock LLM 收到改后 model；⑥真实落盘文件可 restore（EventLog.restore 回同态）。
- **在哪测**：`packages/core/test/agent/runner.test.ts`（mock LLM + 真 EventLog 临时文件）。真实 LLM 冒烟属 CLI/手动（transport 已 smoke）。
- **seam 确认**：只测 runner 公共接口 run(input)；LLM 注入 mock、decision 用真 cordis Context、EventLog 用临时文件。

## Out of Scope

- CLI 包（`@daluo/cli`，薄壳读 env + 调 runner 打印——本实现配套建最小，或另 spec）。
- ~~tool 执行 / 多轮续跑 / overflow 恢复编排~~（v1 时 transport 无 function calling；**均已落地**，见上条补正）。
- on/error 决策点接入真实错误路径（后续）。
- session 目录管理（沿用：调用方传 logFile）。

## Further Notes

- **本模块是「串起来」的分水岭**：跑通 = 事件日志(①) + steps(③) + 决策点(②) + 真实 transport 第一次协同产出真实会话。
- 真实冒烟：CLI 或手动脚本用 .env 真 key 跑一次完整 run（非单测——单测 mock LLM 保持确定性）。

## 演进：承诺账本与断线检测（2026-09-21，G4-38 / H#5、H§2.3#1、H§4#9）

> 这一节已迁出（2026-11）：正文见 `agent-runner-history.md`（同名小节）。

## 演进：风格漂移的可计算指标（2026-09-21，G4-40 / H#6、H§2.3#3）

> 这一节已迁出（2026-11）：正文见 `agent-runner-history.md`（同名小节）。


## 演进：`RunOutput.sessionId` 必填 + `RunInput.onEvent`（2026-09-29，G9-02 / `C-competitors.md:70`、`:952`）

> 这一节已迁出（2026-11）：正文见 `agent-runner-history.md`（同名小节）。
