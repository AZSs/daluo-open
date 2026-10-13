# 决策点可插拔体系（v1）

> 状态：**accepted（已实现，typecheck 0 错 + 决策点单测 8 用例全绿）**。三原则②「决策点可插拔」的落地：工具执行前、请求前、错误处理等决策点留拦截口，经 `@daluo/cordis` 的 ctx。
> **红线：不引入第二套 DI、不自实现分发器**——决策点 = cordis 原生事件（waterfall/bail），零自研。
> 实现落 `packages/core/src/hooks/`。

## Problem Statement

scheduler 的 step 是执行单元，但 step 内部要做的动作（发 LLM 请求、执行工具）需要**可插拔拦截点**——plugin 能在请求发出去前改消息/拦下、在工具执行前改参数/拒绝、在出错时改/吞错误。CLAUDE.md 三原则②要求这些拦截口经 ctx，但当前 step 是纯函数、没有宿主 context 承载拦截。

## Solution

**决策点 = cordis 原生事件**。step 执行到决策点时，用 `ctx.waterfall(name, ...)` 派发命名事件；plugin 用 `ctx.on(name, listener)` 挂拦截。cordis 已提供全部机制（waterfall 链式改值 / bail 短路 / 生命周期），我们只做两件事：
1. 定义 v1 三个决策点的事件名集合（request/tool/error）+ `Events` augmentation 类型化。
2. 让 step 拿到能派发决策点的 ctx（cordis Context）。

### 领域语言

**决策点（decision point）**：执行链上一个可拦截的命名点。v1 三个：before/request、before/tool、on/error。
_Avoid_: 决策点注册表/自研分发器（cordis 事件已是）。

**waterfall**：cordis 组合式派发——listener `(value) => modifiedValue`，**改值靠 return**（实测；`next` 是继续链/短路的哨兵，忽略传参）。末个 listener 的返回值生效。
_Avoid_: `next(modified)` 传参改值（会丢改值——cordis waterfall 的 next 不携带参数）；手写拦截链。

## User Stories

1. 作为 plugin 作者，我想 `ctx.on('before/request', (req) => ({ ...req, model: 'x' }))` 在请求发出前改模型（return 改值），以便无需改 step 代码即可注入偏好。
2. 作为 plugin 作者，我想 `ctx.on('before/request', () => { throw new Error('blocked') })` 短路请求，以便实现权限/门禁。
3. 作为 plugin 作者，我想 `ctx.on('before/tool', (call) => ({ ...call, input: 改写 }))` 在工具执行前改参数，以便实现沙箱/改写。
4. 作为 plugin 作者，我想 `ctx.on('on/error', (err) => ({ kind: 'handled' }))` 在错误上抛前吞掉（return handled 即不传播），以便实现重试/降级。
5. 作为核心，我想决策点经 cordis ctx.waterfall 派发，以便零自研分发器、plugin 挂载有生命周期。

## Implementation Decisions

### 1. 决策点 = cordis 事件，augmentation 类型化（Q1/Q3）

在 core 定义 `Events` augmentation（declare module '@daluo/cordis'），列出三个决策点签名：

```ts
declare module '@daluo/cordis' {
  interface Events {
    'before/request'(req: PendingRequest, next: () => PendingRequest): PendingRequest
    'before/tool'(call: PendingToolCall, next: () => PendingToolCall): PendingToolCall
    'on/error'(err: Error, next: () => ErrorDisposition): ErrorDisposition
  }
}
```

- 事件签名按 cordis 惯例**带 next 尾参**（同 internal/config(config, next)）——typed `ctx.waterfall` 的 `Parameters<Events[K]>` 即 `[value, next]`，故 dispatch 直调 `ctx.waterfall(name, value, () => value)` 无 cast。
- 类型：`PendingRequest = { messages, model }`、`PendingToolCall = { toolCallId, toolName, input }`、`ErrorDisposition = { kind: 'propagate'; error: Error } | { kind: 'handled' }`（判别联合——handled 分支无 error）。承载类型 shape 随真实 step 落地充实。
- listener **return 改值**生效（非 next 传参——见 Further Notes 实测）；throw 短路。
- 决策点宿主 = cordis Context（`new Context()`），step 经它派发。

### 2. 派发（薄封装 ctx.waterfall，非自研分发器）

```ts
dispatchRequestPoint(ctx, req): PendingRequest   // ctx.waterfall('before/request', req, () => req)
dispatchToolPoint(ctx, call): PendingToolCall
dispatchErrorPoint(ctx, err): ErrorDisposition   // fallback → propagate 原错误
```

每个 `ctx.waterfall(name, value, () => value)` 直调，零自研分发器。on/error 的"吞"由 listener return `{kind:'handled'}` 表达（不调 next → fallback 不跑）。

### 3. step 如何拿到 ctx（接线问题）

scheduler 当前 `Step.run(ctx: StepContext, log)`——StepContext 是空壳。决策点需要 cordis Context。
- **方案 A**：StepContext 增 `cordis?: Context` 字段，step 从 ctx.cordis 派发；scheduler.run 传入。
- **方案 B**：决策点是独立于 scheduler 的层，真实 request/tool step 自己持有 cordis Context，调度时注入。
- v1 倾向：StepContext 只加**可选** cordis 引用（若无决策点需求则不建 cordis Context，保持 scheduler 纯函数可测）。具体接线随真实 step 接入时定，本 spec 定「决策点本身」+ 类型。

### 4. 实现边界

v1 定义三个决策点**存在**（before/request、before/tool、on/error 的事件签名 + dispatch 派发），**不含任何内置拦截行为**。权限/沙箱/重试等是 plugin 的事（后续按需实现 plugin 样例）。

**消费现状（2026-10-13 更正 —— 上面那句是 v1 的形态）**：v1 的 `before/tool` 已在下面 §演进里**拆成三阶段**，
所以现在实际是**五个命名点**，`Events` augmentation 是它们的**单一来源**（`packages/core/src/hooks/decision-points.ts:71-84`）：
`before/request`（request-step 消费）· `tools/pre-execute`（policy 挂这，`agent/policy.ts`）·
`tools/execute`（guardian 挂这，`agent/guardian.ts`）· `tools/post-execute`（后置诊断挂这）·
`on/error`（request-step 消费：LLM 调用错误经 `dispatchErrorPoint`——plugin 吞错 handled 结束本轮 / 默认 propagate 上抛；见 `spec/scheduler.md` §5）。
**工具执行期的错误不进 `on/error`**（工具错误是**结果**，不是上抛的异常）。

## Testing Decisions

- **测什么**：决策点事件能被 on/waterfall 挂载与链式改值、短路、错误处理。
- **好测试的样子**（8 用例）：①before/request listener return 改 model 生效；②无拦截返回原值；③listener throw → 短路；④listener identity 保留；⑤before/tool listener 改 input 生效 + 无拦截原 call；⑥on/error 无拦截默认 propagate、listener 决定 handled 吞错误；⑦Events augmentation 让 ctx.on('before/request', cb) 有类型（typecheck 验证）。
- **在哪测**：`packages/core/test/hooks/decision-points.test.ts`（8 用例）。
- **seam 确认**：cordis Context 是现成总线（vendor），我们只测决策点事件的 on/waterfall 行为 + 类型可用。

## Out of Scope

- 具体拦截行为（权限/沙箱/重试 plugin 样例——后续）。
- request/tool step 真实接入（把决策点接到 scheduler 循环——随真实 step 落地）。
- 决策点注册表/自研分发器（红线禁）。
- 更多决策点（after/xx、权限单独点——按需长）。

## Further Notes

- **三原则②与①③的接缝**：决策点是 cordis 事件（②的载体），scheduler step 派发（③），实际拦截发生在真实 agent 循环（request/tool step）——本 spec 定义点本身，接入随 step。
- 决策点与「进程内运行态豁免」一致：拦截是运行态，不落事件日志（决策点不是会话真相）。
- **cordis waterfall 的确切形态（实测）**：`ctx.events.waterfall(name, value, fallback)`，listener 签名 `(value) => modifiedValue`——**改值靠 return，不是 next(modified) 传参**；`next` 是继续链/短路的哨兵。无 listener 返回原值；listener throw 短路。v1 只用了单 listener return 改值 + throw（多 listener 链式顺序是 cordis 内部行为，测试不锁死 vendor 细节）。

## 演进：工具执行生命周期三阶段（2026-09-10，spec/tool-registry.md 批E）

`before/tool` 升级为三阶段 cordis waterfall（对齐 dsh tools/pre-execute·execute·post-execute）：

- **`tools/pre-execute`**（同步）：policy 挂这，返回 `PreExecuteOutcome`——`{allow,input}`（放行可改 input）/`{deny,reason}`/`{ask,question,input?}`（允许后 input 含 cwd/sandbox 注入）/`{complete,output}`（短路带结果，如文件门 dedupe stub）。**替代 `__policyDenied/__policyAsk` 哨兵**（哨兵契约删除）。
- **`tools/execute`**（async around）：innermost = schema 校验 + tool.run；listener 可 around 拦截。
- **`tools/post-execute`**（async around）：innermost = accept 原 output；后置诊断（LSP diag）挂这，检查 `meta.fileAccess.op ∈ {write,edit}` 追加诊断块。**替代 ctx.afterEditDiag 注入**。

`before/request`、`on/error` 不变。waterfall 改值靠 return（非 next 传参），next() 是继续链/短路哨兵。

### 3. 与观察面的二分（2026-10-08，`spec/extension-surface.md`）

本文件管的是扩展面的**执行半边**（可改）；另外半边是**事件的只读观察**（`EventLog.snapshot()` /
`onAppend` / `AgentSession.subscribe` / SSE）—— 两者**是两个不相交的面**，且观察面不得改变任何行为
（总契约见 `spec/extension-surface.md`，`G9-16`）。本文件的所有决策点仍然是**唯一可变缝**：要改执行只能经
`ctx.waterfall`。
