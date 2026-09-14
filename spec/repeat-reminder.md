# 重复工具调用提醒 + 熔断 repeat-tool-reminder（advisory → 有界熔断）

> 状态：**accepted（已实现，typecheck 0 错 + 单测/E2E 全绿）**。检测语义对齐 **dsh `@deepseek-ai/dsh-repeat-tool-reminder`**（sirius-base 是二次对齐，细节有出入——本实现以 dsh 原始实现为准）；**熔断档是本仓新增**（dsh 只有 advisory，无牙齿——实测事故见决策 8）。
> 补齐 compat-sirius 施工队列 #3「Guard：doom_loop 真实接入」。**注意：要做的是工具调用重复检测，不是文本重复（text-loop）**——后者才是依赖多段生成的那个。

## Problem Statement

agent 陷入循环时会用**完全相同的参数反复调用同一工具**（读同一文件、跑同一命令），每次拿到同样结果却不换方法——浪费往返、拖慢任务、最终可能空转收尾。需要一层检测：识别连续相同的调用链，在阈值处注入提醒，让模型自己换方法；**提醒不管用时还得有牙齿把它停下来**（2026-09-14 实测：纯 advisory 会让 run 崩掉）。

**关键**：daluo 的 tool loop 天然产生连续 tool 调用序列，正是该检测的输入——**不依赖多段文本生成**（此前误判 text-loop 与「单轮即停」冲突，混淆了两种能力）。

## Solution

纯逻辑追踪器 `RepeatCallTracker`（`agent/repeat-reminder.ts`）+ request-step/tool-dispatch 接线 + 熔断 step `repeat-guard`（决策 8）。

### 领域语言

**重复链（chain）**：连续的「同工具 + 规范化同参数」调用序列；链长度即连续重复次数。
**规范化（canonicalize）**：参数深层 key-sort 后 stringify——仅属性顺序不同的参数视为同一调用。
**advisory**：阈值档内只提醒、不否决、不改写调用（`[3,5,8]` 三档）。
**熔断（circuit-break）**：链长到 `stopAt` 仍不换方法 → 判定「无进展」，**停下整个 run**（不是提醒）。

## 关键决策（对齐 dsh）

1. **阈值 `[3,5,8]` 逐级升级**：命中 `thresholds[0]` → gentle（「你在重复同一调用，先分析上次结果」）；更高档 → detailed（点名工具 + 连续次数 + 规范化参数预览）。
2. **链 key = `JSON.stringify([toolName, canonicalize(input)])`**：工具或参数任一不同 → 链重置（count 回到 1）。
3. **`argumentsPreviewChars`（缺省 500）**：detailed 提醒引用参数截断 + 标注省略量——只约束**可见文本**，不约束检测（链 key 始终用全量 canonical）。
4. **`include`/`exclude` 通配 pattern**：`*` 通配，其余正则元字符按字面匹配。exclude 的工具对链**透明**（既不计数也不重置）；include 非空时只追踪匹配工具。
5. **fail loud 配置校验**：thresholds 空/非整数/<2/重复 → 构造时 throw（绝不静默兜底）。
6. **观测点 = tool-dispatch（执行时）**：dispatch 观测本轮将执行的 call（那才是「重复」发生处），命中 → push 到 `ctx.pendingReminders`；request step 下一轮消费注入（消费即清，避免重复注入）。**这与 dsh 的 post-execute 观测点等价**（都观测「刚执行的 call」，只是 daluo 的 call 执行在 dispatch step）。
7. **每 run 新 tracker**：用户介入即新 run → 链天然重置（等价 dsh 的 `agent/pre-step` 用户消息重置链）。

### 8. 熔断档：advisory 之上的硬闸（2026-09-14 新增，本仓偏离 dsh）

**为什么必须加牙齿**（2026-09-14 实测复现，不是推演）：mock LLM 永远回**同一个** tool_call
（同工具 + 同参数）、工具集只有 1 个非只读 stub、**无活跃目标、无预算** → 结果：

```
PROBE llmCalls=250  assistantTurns=250  thrown=Scheduler: 超过 1000 步仍未结束（疑似死循环）  result=undefined
```

即 LLM 被调 **250 次**后 `Scheduler` **抛异常**，整个 run 崩掉——**调用方拿不到 stopReason、用户看不到原因**。
（旁证：**有活跃目标也一样崩**——同场景加 `goal create` 后复现同样 250 次 + 抛错。因为完成契约只装在
**文本出口**，而永远只回 tool_call 的模型根本走不到文本出口。）

三条旧防线**射程都不在**这里（逐条实读确认）：

| 旧防线 | 为什么够不着 |
|---|---|
| 本模块 advisory `[3,5,8]` | 只提醒、不否决——提醒发了，模型不改，run 照样一路到 1000 步 |
| `denial-guard`（spec/policy.md） | 数的是**策略拒绝**（`POLICY_DENY_PREFIX`）；本场景零拒绝，计数恒 0 |
| `budget-guard`（spec/budget.md） | 要装配 `RunInput.budget` 才生效；产品入口当时**一个都没传**（budget.md 决策 6 已同步修正） |

**决策**：连续**完全相同**的调用达 `DEFAULT_REPEAT_STOP_THRESHOLD = 12` → 判定「无进展」→ 停。

- **形态是 Step**（原则③：分支不是 if）：`repeat-guard`（`session/scheduler/steps/repeat-guard.ts`）挂在
  `tool-dispatch` 之后、`denial-guard` 之前（每批工具结果看一次）；命中 → `{next:'end', reason:'repeat-loop-abandoned'}`。
- **优雅停**（对齐 budget/denial 的既有语义）：`RunOutput.stopReason = 'repeat-loop'` +
  `describeRepeatStop` 的说明**写进返回文本**（点名工具、连续次数、阈值、后续怎么办）。
- **档位取 12 的理由**：远高于任意正当用法（同工具 + **完全相同**参数连调 12 次不可能有进展），
  又远低于撞步数护栏的量级；低档 `[3,5,8]` 提醒的 advisory 语义**原样保留**（先给模型自纠机会）。
- **零误伤边界**：只在**同工具 + 规范化同参数**时计数，**参数一变即重置**——「换参数继续干」永远不触发。
- **与 `denial-guard` 的交集**：被拒的调用同样进链（观测在结果之前，不看下游成败）。故「**同参数**反复撞同一个拒绝」
  现在由本闸在 **12** 次止停（reason `repeat-loop`），快于 denial 的累计 20；「**换参数**撞同一类拒绝」
  仍是 `denial-loop` 的射程（spec/policy.md 动机段举的就是 `/tmp/a → /b → /c` 这种换参形态，
  `denial-loop-e2e.test.ts` 已按此形态用变参 LLM 固定）。
- **不做「窗口峰值」或跨工具泛化**：那是为「换个信号判没进展」打的补丁；本闸只判**完全相同**的重复，
  其余打转形态由 `budget`（轮次上限）兜住——两层分工见 spec/budget.md 决策 6。

## 契约影响

**无新 SessionEvent**——提醒是进程内动态 context 块（`[context:repeat-reminder]`），不落事件日志（同动态上下文的既有语义）；
熔断记录是进程内运行态（`ctx.repeatStop`，per-run），run 结束后读来生成 `stopReason` 与终止文本，同样不落日志。

## Testing 判据

- `canonicalize`：仅属性顺序不同（含嵌套）→ 一致；值不同 → 不同。
- `validateThresholds`：空/非整数/<2/重复 → throw；合法 → 升序归一。
- 链语义：连续相同达阈值 → gentle（thresholds[0]）再 detailed；参数/工具不同 → 重置；属性顺序不同 → 同链。
- exclude 透明（不计数不重置）；include 限定；reset 清链；detailed 预览截断。
- `lastChain`：连续相同 → 递增；换参数/换工具 → 重置（熔断判据的输入，直测）。
- `repeat-guard` step：无 tracker / 未到档 → 直通（不置 `repeatStop`）；到档 → `end` + `repeatStop`（工具名/次数/阈值）；
  非法 `stopAt` → 构造时 throw。
- E2E：连续 3 次相同 read_file → 第 4 轮 request 含 `[context:repeat-reminder]`，工具仍正常执行（不否决）。
- **E2E 事故回归**（`test/agent/repeat-guard.test.ts`）：同工具同参数永远重复 + 无预算 → **不抛异常**、
  `stopReason='repeat-loop'`、返回文本含工具名与次数、LLM 调用次数被熔断在阈值附近（不再是 250）。
- **零误伤**：参数每轮不同 → 熔断不误开（由预算兜住，reason 是 `budget-turns`）。
- **产品缺省预算 + 步数护栏序**：`DEFAULT_SESSION_BUDGET`（200 轮）下变参打转 → 优雅 `budget-turns`，
  不发步数护栏异常（保证业务闸先于背板开火）。

## Out of Scope

- 文本重复检测（text-loop）——需多段生成场景，与「单轮即停」设计取舍冲突（sirius 有 `refactor-loop-text-loop.md`，daluo 不接）。
- 跨 run 持久链（每 run 新 tracker，用户介入即重置——对齐 dsh）。
- 提醒内容的 LLM 生成（用固定模板，对齐 dsh）。
- **「无进展」的一般化判据**（换参数打转 / 跨工具交替 / 语义原地踏步）：不加——「进展」无法机检
  （每次调用都会 append 事件，日志恒变；语义进展推不出来），强行加只会误伤正当长任务。
  这类打转由 `budget` 的轮次上限兜住（spec/budget.md 决策 6）；本闸只判**可机检的那一种**：
  完全相同的重复。
