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
  由 exact 档在 **12** 次止停、「**同程序变参数**」由 class 档在 **16** 次止停，**都早于 denial 的累计 20**；
  denial 的止损因此成为**兜底**（被拒调用连程序都在换时才轮到）。先到者停、reason 报哪条先到——
  完整划界与「不调阈值」的理由见 spec/policy.md 的分工节。
- **不做「窗口峰值」**：那是为「换个信号判没进展」打的补丁；本闸判 **exact + class 两档**（决策 9），
  跨工具交替（read→grep→read→grep）仍不判、由 `budget`（轮次上限）兜住——两层分工见 spec/budget.md 决策 6。

### 9. 类指纹 + goal 放宽（2026-09-14 加入，跨项目审计产出）

**动机**（跨 5 个项目实读后的结论，见 spec/compat-guards.md）：exact 档只认**字节相同**的参数，
模型只要「换着参数撞同一件事」（`rm -rf /tmp/a` → `/b` → `/c`；`node test1.mjs` → `test2.mjs`）就绕过。
**Tianshu 是唯一覆盖这一形态的**——它的 `doom-loop` 明确分 **exact 与 class 双指纹**
（`src/agent/trace-store.ts:358-365`），源码注释给了理由（`:355-357`）：

> *Bash class fingerprints aggregate many different commands into one bin (e.g. all grep/rg/find
> patterns share `grep·error`), so the class thresholds must be higher to avoid making sequential
> debugging unusable.*

即「同类指纹必然更粗，故阈值必须更高」——这条设计约束我们照抄。

**决策**：

- **类指纹 `classOf(toolName, input)`**：`input.command` 是字符串时取**命令首个 token**（去目录前缀），
  形如 `bash:rm`、`bash:node`、`bash:grep`；其余工具取**工具名**（`read_file`、`grep`…）。
  **比 Tianshu 少一维**：它的 class bin 是「program + 错误类」（`grep·error`），我们**观测在执行之前**
  （决策 6），拿不到错误类，故只有 program。改观测点才能补——不做（会把 warn 延后一整轮）。
- **class 档阈值远高于 exact**（照抄上条约束）：`DEFAULT_CLASS_WARN = 12`（提醒）、`DEFAULT_CLASS_STOP = 16`（熔断）。
  参照系：Tianshu 的 class `blockConsec` 是 9–10、其 `exploration-stall` 硬阈 15
  （`src/agent/exploration-stall.ts:36-37`）。我们取 16，比 Tianshu 略松（宁可漏一次，也别在正常大范围探索上误停）。
- **goal 激活时只放宽 class 档**（16 → `GOAL_CLASS_STOP = 24`）：长自主任务里「连续同类操作」更正当
  （Tianshu 同样给 goal 模式放宽阈值，`trace-store.ts:367-372`）。
  **exact 档不放宽**——完全相同参数连调 12 次无论有没有目标都产生不了新信息（不随目标而变）。
- **exact 优先于 class**：两档同时到线时报 exact（更具体、更可解释）。
- **仍然是「可机检」判据**：两档都只看**调用形状**（工具名 + 参数/参数类），不猜语义进展——
  Out of Scope 里那条「语义进展推不出来」的结论不变。

### 9.1 修正：class 档**限定 shell 工具**（2026-09-14，真跑后收紧）

**触发证据**（真跑，见 spec/compat-guards.md 附录）：拿真需求在 `opencode`（6095 文件）上跑
「只读探索 + 出计划」，模型 60 轮里做了 **59 次 `grep` 工具调用**（不同 pattern）、29 次 read_file。
按实现同款判定重放：exact 最长连续 **1**（不触发），**class 最长连续 13 次**（`grep` 同名同类，
阈 12 提醒 / 16 熔断）。也就是说——**只要它再多连 3 次 grep（换个 pattern），就会被自己的闸
以「无进展死循环」停掉，而它明明在稳步推进**（ground truth 的 5 个关键文件命中 4 个）。

**根因**：决策 9 给非 shell 工具定了「class = 工具名」的兜底——于是「连续用同一**只读**工具
读不同东西」被当成了同类重复。但 `read_file`×N（不同路径）/`grep`×N（不同 pattern）**恰恰是进展**，
不是打转。

**改判**（并承认这是照 Tianshu 的真实结构对齐——它的 class 分桶**本就是 bash 专属**，
其源码注释举的例子全是 shell：`all grep/rg/find patterns share grep·error`；「连续只读工具」
在 Tianshu 是**另一条闸** `exploration-stall`（`src/agent/exploration-stall.ts`，12 提醒/15 硬拦），
不是 class 指纹）：

- **class 档只对 `meta.shell === true` 的工具计数**（`classOf` 取命令 program → `bash:rm`）；
  非 shell 调用对 class 链**透明**（既不计数也不重置，与 `exclude` 同语义）。
- **exact 档不变**（所有工具）：`read_file` 同一路径连读 12 次仍是「无新信息」，照停。
- 于是分工变成：**exact 管「一模一样重复」（含只读），class 管「同一种副作用操作反复来」**
  （`bash:node test.mjs`×16、`bash:rm`×16…）。只读探索的边界交由**预算**兜（不另加
  `exploration-stall` 那类闸——本次证据里 13 连 grep 是正常探索，加 15 的硬拦反而会误伤）。
- 观测点因此需要**工具元数据**：`observe(toolName, input, meta?: { shell?: boolean })`
  ——由 tool-dispatch 从注册表注入（它本来就拿着 registry，不新增通道）。

> 这一条也修正了决策 9 里「照抄 Tianshu class 指纹」的说法：我们照抄的是它的**形态**
> （exact/class 双指纹 + 阈值分层），但它的 class 作用域是 shell——这一点先前漏了。

### 9.2 再修正：program 提取**不能只取命令首 token**（2026-09-14，第二次真跑后）

**触发证据**（真跑 trace `.scratch/plan-probe2`）：同一协议重跑，模型 17 次 bash 里 **16 次都以
`cd <绝对路径> && …` 开头**（不确定 cwd 时的自然写法）→ 首 token 全是 `cd` → **16 连 `bash:cd`
被判定同类打转、直接熔断**。而它明明在稳步推进（每条命令做的事都不同）。

用「跳过包装前缀后取 program」口径重放这 17 条真实命令：**最长同类连续 = 1**（不再误报）；
`cd /x && node test${i}.mjs` 这种**真同类**仍会累积到 `bash:node`（该抓的照抓）。

**改判**：`classOf` 的 program 提取规则（实现见 `agent/repeat-reminder.ts` 的 `programOf`）——

1. 先按 shell 分隔符（`&&` `||` `;` `|` 换行）切段，**最多看前 3 段**；
2. 每段跳过**包装前缀**（`cd`/`pushd`/`env`/`time`/`timeout`/`nohup`/`sudo`/`nice`/`exec`/`source`…——
   `cd X` 的 X 是**路径**不是程序，`timeout 30` 的 30 是数字）、flag、赋值；
3. 第一个剩下的词即 program（**允许绝对路径形态**，`/usr/bin/grep` → `bash:grep`）；
4. 段首就不是可信形态（引号/赋值/flag）或全段只有包装 → 该段无程序，继续看下一段；三段都取不到 → `undefined`（透明）。

**为什么用「切段 + 跳包装」而不是「整条命令的程序集合」**：后者要正确分词（引号/转义），
daluo 没有 shell parser；而「首段里第一个可信 program」对真跑里绝大多数形态（`cd X && grep …`、
`sed -n '…' f`、`grep … | head`）都够用，且**失效时退化为透明而非误熔断**。

**残留风险（诚实记档）**：仍是启发式。真正给出「同类」语义的是**错误类**（Tianshu 的 bin 是
`grep·error`），而我们观测在**执行之前**（决策 6）拿不到它——即**我们的 class 信号比参照实现弱一档，
却用了熔断档的阈值**。若日后再出现第三次真跑误报，正确的处置是**把 class 降为只提醒**（保留机制、
去掉熔断），而不是继续加提取规则；届时按「有证据再改判」处理（本闸的止损由 exact 档 + 预算兜底）。

## 契约影响

**无新 SessionEvent**——提醒是进程内动态 context 块（`[context:repeat-reminder]`），不落事件日志（同动态上下文的既有语义）；
熔断记录是进程内运行态（`ctx.repeatStop`，per-run），run 结束后读来生成 `stopReason` 与终止文本，同样不落日志。

## Testing 判据

- `canonicalize`：仅属性顺序不同（含嵌套）→ 一致；值不同 → 不同。
- `validateThresholds`：空/非整数/<2/重复 → throw；合法 → 升序归一。
- 链语义：连续相同达阈值 → gentle（thresholds[0]）再 detailed；参数/工具不同 → 重置；属性顺序不同 → 同链。
- exclude 透明（不计数不重置）；include 限定；reset 清链；detailed 预览截断。
- `lastChain`（exact）：连续相同 → 递增；换参数/换工具 → 重置（熔断判据的输入，直测）。
- **`classOf`**：shell 工具不同参数的同类命令 → 同 class（`bash:rm`）；不同 program → 不同 class；带目录前缀
  （`/usr/bin/grep`）归一为 `bash:grep`；**非 shell 工具不参与 class 档（决策 9.1）**。
- **`lastClassChain`**：shell 同 program 变参连调 → 递增；换 program → 重置；**非 shell 调用透明**
  （不计数不重置）；exact 链被打断不影响 class 链（两者独立）。
- `repeat-guard` step：无 tracker / 未到档 → 直通（不置 `repeatStop`）；exact 到档 → `end` + `kind:'exact'`；
  class 到档（**shell**）→ `end` + `kind:'class'`（含 className）；**goal 激活 → class 档放宽到 24**（20 次不停、24 次才停）；
  两档同到 → 报 exact；非法 `stopAt`/`classStopAt` → 构造时 throw。
- **非 shell 只读探索零误停（决策 9.1 的回归用例）**：`read_file` 变参连调 20 次（超 classStop 16）→
  **不**触发 repeat-loop，由预算兜（`budget-turns`）。
- E2E：连续 3 次相同 read_file → 第 4 轮 request 含 `[context:repeat-reminder]`，工具仍正常执行（不否决）。
- **E2E 事故回归**（`test/agent/repeat-guard.test.ts`）：同工具同参数永远重复 + 无预算 → **不抛异常**、
  `stopReason='repeat-loop'`、返回文本含工具名与次数、LLM 调用次数被熔断在阈值附近（不再是 250）。
- **E2E 类指纹**：同工具**变参**永远重复 → 在 class 档（16）优雅停 + `kind:'class'`；**且活跃目标下放宽到 24**（对照用例）。
- **零误伤**：换**工具名**交替（read→grep→read…）→ 两档都不触发（由预算兜住，reason 是 `budget-turns`）。
- **产品缺省预算 + 步数护栏序**：`DEFAULT_SESSION_BUDGET`（200 轮）下打转 → 优雅 `budget-turns`，
  不发步数护栏异常（保证业务闸先于背板开火）。

## Out of Scope

- 文本重复检测（text-loop）——需多段生成场景，与「单轮即停」设计取舍冲突（sirius 有 `refactor-loop-text-loop.md`，daluo 不接）。
- 跨 run 持久链（每 run 新 tracker，用户介入即重置——对齐 dsh）。
- 提醒内容的 LLM 生成（用固定模板，对齐 dsh）。
- **跨工具交替 / 语义进展**：不加——「进展」无法机检（每次调用都会 append 事件，日志恒变；语义进展推不出来），
  强行加只会误伤正当长任务。这类打转由 `budget` 的轮次上限兜住（spec/budget.md 决策 6）。
  （**2026-09-14 修正**：原写「换参数打转也不加」——跨项目审计后改判，理由见决策 9；
  「同工具 + 参数类相同」是**可机检**的，与「语义进展」不是一回事，先前把两者混为一谈了。）
- **档内「频次」（滑动窗口内重复次数）**：Tianshu 另有 `warnFreq`/`blockFreq`；我们靠 class 链即可覆盖
  「同工具交替变参」（class 链不因参数变化而重置），不必再加一维。若将来出现「class 链也断、但窗口内高频」的
  真实形态再加。

---

## 演进（2026-10-19 刀63）：第 3 次就把**用户**也拉进来（对齐 opencode `doom_loop`）

> 这一节已迁出（2026-11）：正文见 `repeat-reminder-history.md`（同名小节）。

## 演进（2026-10-22，GitHub issue #1）：等待语义——自报「世界没变，我在等」不进重复链

> 这一节已迁出（2026-11）：正文见 `repeat-reminder-history.md`（同名小节）。

## 演进（2026-10-23）：收益递减早停——取证后不做（判据形态在本仓会误伤）

> 这一节已迁出（2026-11）：正文见 `repeat-reminder-history.md`（同名小节）。
