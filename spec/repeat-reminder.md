# 重复工具调用提醒 repeat-tool-reminder（advisory guard）

> 状态：**accepted（已实现，typecheck 0 错 + 单测/E2E 全绿）**。对齐 **dsh `@deepseek-ai/dsh-repeat-tool-reminder`**（sirius-base 是二次对齐，细节有出入——本实现以 dsh 原始实现为准）。
> 补齐 compat-sirius 施工队列 #3「Guard：doom_loop 真实接入」。**注意：要做的是工具调用重复检测，不是文本重复（text-loop）**——后者才是依赖多段生成的那个。

## Problem Statement

agent 陷入循环时会用**完全相同的参数反复调用同一工具**（读同一文件、跑同一命令），每次拿到同样结果却不换方法——浪费往返、拖慢任务、最终可能空转收尾。需要一层 advisory 检测：识别连续相同的调用链，在阈值处注入提醒，让模型自己换方法。

**关键**：daluo 的 tool loop 天然产生连续 tool 调用序列，正是该检测的输入——**不依赖多段文本生成**（此前误判 text-loop 与「单轮即停」冲突，混淆了两种能力）。

## Solution

纯逻辑追踪器 `RepeatCallTracker`（`agent/repeat-reminder.ts`）+ request-step/tool-dispatch 接线。

### 领域语言

**重复链（chain）**：连续的「同工具 + 规范化同参数」调用序列；链长度即连续重复次数。
**规范化（canonicalize）**：参数深层 key-sort 后 stringify——仅属性顺序不同的参数视为同一调用。
**advisory**：只提醒、不否决、不改写调用。

## 关键决策（对齐 dsh）

1. **阈值 `[3,5,8]` 逐级升级**：命中 `thresholds[0]` → gentle（「你在重复同一调用，先分析上次结果」）；更高档 → detailed（点名工具 + 连续次数 + 规范化参数预览）。
2. **链 key = `JSON.stringify([toolName, canonicalize(input)])`**：工具或参数任一不同 → 链重置（count 回到 1）。
3. **`argumentsPreviewChars`（缺省 500）**：detailed 提醒引用参数截断 + 标注省略量——只约束**可见文本**，不约束检测（链 key 始终用全量 canonical）。
4. **`include`/`exclude` 通配 pattern**：`*` 通配，其余正则元字符按字面匹配。exclude 的工具对链**透明**（既不计数也不重置）；include 非空时只追踪匹配工具。
5. **fail loud 配置校验**：thresholds 空/非整数/<2/重复 → 构造时 throw（绝不静默兜底）。
6. **观测点 = tool-dispatch（执行时）**：dispatch 观测本轮将执行的 call（那才是「重复」发生处），命中 → push 到 `ctx.pendingReminders`；request step 下一轮消费注入（消费即清，避免重复注入）。**这与 dsh 的 post-execute 观测点等价**（都观测「刚执行的 call」，只是 daluo 的 call 执行在 dispatch step）。
7. **每 run 新 tracker**：用户介入即新 run → 链天然重置（等价 dsh 的 `agent/pre-step` 用户消息重置链）。

## 契约影响

**无新 SessionEvent**——提醒是进程内动态 context 块（`[context:repeat-reminder]`），不落事件日志（同动态上下文的既有语义）。

## Testing 判据

- `canonicalize`：仅属性顺序不同（含嵌套）→ 一致；值不同 → 不同。
- `validateThresholds`：空/非整数/<2/重复 → throw；合法 → 升序归一。
- 链语义：连续相同达阈值 → gentle（thresholds[0]）再 detailed；参数/工具不同 → 重置；属性顺序不同 → 同链。
- exclude 透明（不计数不重置）；include 限定；reset 清链；detailed 预览截断。
- E2E：连续 3 次相同 read_file → 第 4 轮 request 含 `[context:repeat-reminder]`，工具仍正常执行（不否决）。

## Out of Scope

- 文本重复检测（text-loop）——需多段生成场景，与「单轮即停」设计取舍冲突（sirius 有 `refactor-loop-text-loop.md`，daluo 不接）。
- 跨 run 持久链（每 run 新 tracker，用户介入即重置——对齐 dsh）。
- 提醒内容的 LLM 生成（用固定模板，对齐 dsh）。
