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

**Problem**（缺口是**中间那一档**，不是"什么都没有"）。本仓已有的两层都只照顾一头：
①`[3,5,8]` 的**提醒**注入给**模型**（`repeat-reminder` step）——用户屏上什么都看不见，模型若不理会就继续打；
②**熔断**要到 exact 12 / class 16 才停——那时已经白跑十几趟（且是"停掉整个 run"，不是"问一句"）。
中间那段"模型在被提醒、用户还不知情、账单在涨"的时间里，**没有任何一扇门会问人**。
上游两家都有这一档：opencode 有独立的 `doom_loop` 权限项（`packages/opencode/src/session/processor.ts:29` 的
`DOOM_LOOP_THRESHOLD = 3`，`:352-378` 最近 3 个 tool part 同工具且 `JSON.stringify(input)` 全等 ⇒ `permission.ask`），
claudecode 把它放在"重复三轮相同工具调用"的启发式里。

**Solution**：`packages/core/src/agent/doom-loop.ts` + 一个 `tools/execute` listener（`doomLoopEntry`）。

| 口径 | 取值 | 理由 |
|---|---|---|
| 阈值 | `DOOM_LOOP_THRESHOLD = 3` | 与 opencode 同值。**略严一次**：opencode 是"前 3 次已跑完、第 4 次到达时问"，我们在**第 3 次执行前**就问——少白跑一趟，账单少一格 |
| 判据 | 同工具 + 入参**稳定序列化**全等，**连续**（中间换一个调用即清零） | 键序不同的 `{a,b}`/`{b,a}` 是同一份东西，不能算两件事 |
| 允许 | **记住该指纹**，本次连续重复里不再问 | 否则第 4、5、6 次各问一遍——它自己变成新的骚扰源 |
| 拒绝 | 记住拒绝，后续同指纹**直接回 error**（不再弹同一张条） | 同一件事问第三遍是骚扰；模型收到"换个思路"这句本身就是解药 |
| 无通道（`run`/`server`/headless） | **fail-closed 回 error** | 同 Guardian `review` 的口径：不问就放行 = 把死循环留给账单 |
| 挂载位置 | `tools/execute`，**排在 guardian 外层**（先注册） | 循环与风险无关：重复的 `read_file` 走不到 guardian（它只审高风险工具），排里层就永远拦不住 |

**为什么另开一个 listener 而不是复用 `RepeatCallTracker`**：那个 tracker 的观测点在 scheduler 的
`repeat-reminder` step，且它的语义是"链长 → 提醒/熔断"（一条单向的阈值阶梯），而这里要的是
**在 dispatch 链上 await 一个人**（`tools/execute` 是 async around）。两者判据不同、出口不同
（一个往消息里塞提醒，一个回 `ToolOutcome`），合成一个反而要在一个函数里塞两条语义。
两份计数各数各的，代价是两次 JSON 序列化——可接受。

**危险模式不松它**：`/danger` 绕过的是 Guardian 审查与权限档，而这条拦的是**白跑**（不改文件、只烧钱）。
批准过一次就记住指纹，因此它不会变成新的骚扰源。

**Testing Decisions**
- `packages/core/test/agent/doom-loop.test.ts`（10 条）：指纹键序无关 / 工具名与值不同即不同 / 记录器只数尾巴 /
  入参摘要压平有界 / 前 2 次不问第 3 次问 / 允许后不再问 / 拒绝后不反复问 / 中间打断清零 / headless fail-closed / 换入参即新调用。
- `packages/core/test/agent/doom-loop-loop.test.ts`（3 条，**真装配 + 真 runner + 真工具 + 真日志**）：
  连打 5 次只问 1 次且 5 次**都真执行**（"问"不等于"拦"）/ 拒绝 ⇒ 执行次数 = 2 且后 3 次都是 error / headless ⇒ 执行 2 次后 error。
  刻意**不给 `guardianLlm`**：证明这一层不依赖审查模型。

**变异验证 2/2**（实跑并已还原）：① 去掉阈值判定（`次数 < 1`）⇒ 7 条红（单测 5 + 真闭环 2）；
② 拆掉 `decisionEntries` 里的 `entries.push(doomLoopEntry(...))` ⇒ 真闭环 3 条全红 + 装配顺序 3 条红。

**Out of Scope**
- **不做规则表**（"某些工具豁免 doom loop"）：先看真实形态；豁免需求出现时再加（届时按工具名进 policy 配置，不新造字段）。
- **不做"按参数类"的重复检测**：那是 class 档（16）的活，已经在（决策 9）。
- **不拦跨工具的交替打转**：无法机检"没有进展"，交预算兜（同本文 Out of Scope 的最后一条）。

---

## 演进（2026-10-22，GitHub issue #1）：等待语义——自报「世界没变，我在等」不进重复链

**Problem**（是**误杀**，不是漏判）。两道门（`doom-loop` 阈值 3、本文件的 exact 12 / class 16）判的都是
「同指纹连续」，而**合法的等待天然就是这个形状**：让模型跑一遍构建、然后
`bash("<poll>")` 一次一次打到部署完成为止，**入参一字不改**。旧行为：

- 第 3 次 → `doom-loop` 弹确认；`run`/`server`/headless 没有确认通道 ⇒ **fail-closed 回 error**。
- 第 12 次 → exact 熔断 `repeat-loop`，run 被一句「检测到无进展的死循环」收掉。

用户明明在等一件正确的事，却被自己的防盗链掐死。而且**模型没有任何办法自救**——
它不能改参数（改了就不是同一个查询），也不能不调（那就永远不知道部署完了没有）。

**Decision（10）：`重复 = 同指纹 且 未声明在等`。** 工具可以用 `ToolOutcome.success.unchanged = true`
自报「世界没有变，我在等」，这样的调用**不进任何一条重复链**。

| 项 | 取值 | 理由 |
|---|---|---|
| 谁说了算 | **工具自报**（`ToolOutcome.success.unchanged`），门不做推断 | 见下面「为什么不推断」 |
| 判据位置 | `ToolOutcome` 的**兄弟字段**（与 `exitSemantics` / `falseGreen` 同款），不进 `output` | `output` 会过结果预算（超限换 stub）。「这次是在等」是**判定事实**，挂在会被改写的正文上就会被冲掉 |
| 作用面 | **exact 与 class 两条链都豁免**（`observe` 里等待直接返回，不动 `classChain`） | 只豁免 exact 等于没修：`bash("<poll>")` 连打 20 次照样攒满 class 12 提醒 / 16 熔断，issue 的形态原样复发（**首轮实现就漏了这一条，测试当场红**） |
| 等待链上限 | `DEFAULT_WAIT_CAP = 60`，超了**落回普通判定** | 等待也得有个头，否则它只是把死循环改名叫等待。**不新开终态**：超限后由既有的 exact 12 / class 16 收尾，`stopReason` 仍是 `repeat-loop` |
| 等待提醒 | `WAIT_NOTICE = [30, 55]`，两档 | 等够久也该出声一次，但说的是「外部条件一直没动、告诉用户卡在哪」，**不是**「你在打转」 |
| 实现 | 一台状态机 `重复判定器`（`doom-loop.ts`），`doom-loop` 与 `RepeatCallTracker` **共用** | 两层门判的必须是同一件事；各写一遍的代价是它们迟早对不上（本文件历史上已经有过一次：决策 9.1） |
| 观测点 | 判据分两拍：`observe` 在执行**前**判「算不算重复」，dispatch 在执行**后**回喂 `记结果(在等)` | 提醒必须在下一轮 request 里可见（决策 6）⇒ 观测点不能挪到执行后；但「是不是在等」只有跑完才知道 |

**为什么不按 `readOnly + 结果相同` 推断**（这是本刀最要紧的一条）：那个启发式恰好会放走
2026-09-14 那次事故的**整类形态**——mock LLM 永远回同一个只读 `tool_call`、结果一字不差，
三道旧防线都够不着，最后是 250 轮后 `Scheduler` 抛异常崩掉 run。推断法会把它判成「在等」⇒ 无限豁免。
所以只认**自报**：工具自己说「我在等」，那是工具的知识；门去猜，就是把自己的判断换成巧合。

**如实记两处边界**（判据本身的性质，不是待修项）：
1. 豁免看的是**上一次**的结果——门在执行前判，这次跑完才知道它是不是在等。故「世界刚动的那一次」
   仍按上一次的「在等」豁免，重新计数从下下次开始（多给一次机会）。
2. 因此实际豁免窗口是 `cap + 1` 次而非 `cap` 次：第一次调用时门还没有「上次结果」，必然按普通计数走（连 1）。
   想要精确 `cap` 只能去读结果推断——不做，理由同上。

**契约影响**（`spec/session-event.md` 的 `tool/result` 多一个字段）：
`unchanged: z.literal(true).optional()`。与 `exitSemantics` / `falseGreen` 同款分工（判定事实不过结果预算）。
可选 ⇒ 既有日志零迁移；不喂 LLM。

**MCP 侧**：server 用 `structuredContent.unchanged === true` 自报（`spec/mcp-client.md` 演进节）——MCP 的轮询工具
只能走结构化字段，靠正文措辞判事实等于让 server 的文案决定宿主行为。**只认严格 `true`**
（`"true"` / `1` / `{}` 一律不算：server 的 schema 写错时宁可不豁免，也别放走真实打转）。

**提醒文案的出路**（第 4 条落地项）：`doom-loop` 的确认条与提醒都要说「如果这是等待，让工具返回
`unchanged: true`」——模型收到「换个思路」却不知道该换什么，等于没说。

**Testing 判据**
- `test/agent/doom-loop.test.ts`：自报在等连打 10 次 ⇒ 一次不问、headless 也不掐（**事故回归**）；
  结果相同但**没自报** ⇒ 第 3 次照旧问（不放走事故形态）；世界动了一次 ⇒ 从 1 重新数（含那一拍偏移）；
  `waitCap` 到顶 ⇒ 落回既有门收尾；**拒绝之后不许因为「上次在等」把已拒的调用重新放行**（`不执行` 分支必须记 false）；
  `是等待结果` 只认 `success + unchanged === true`；默认 `DEFAULT_WAIT_CAP` 下等满一轮仍豁免、超限后跑满阈值才停。
- `test/agent/repeat-reminder.test.ts`：回喂「在等」后同参 20 次**不出提醒、不留链**；
  **不回喂 ⇒ 旧判据一字不变**（exact 第 3 次提醒，对照）；等待中断后链从 1 重新数；
  `WAIT_NOTICE` 两档各说一次、文案含「告诉用户」且**不含**「死循环」；`reset` 清等待态。
- `test/agent/repeat-guard.test.ts`（**真装配 + 真 runner**）：同参永远重复但每次自报在等 + `maxTurns:20`
  ⇒ `budget-turns`（不是 `repeat-loop`，对照组是不自报的同场景 ⇒ `repeat-loop`）；
  `unchanged` 真的落在 `tool/result` 事件上（不挂在会被预算换掉的 `output` 里）。
- `test/mcp/mcp.test.ts`：`structuredContent.unchanged === true` ⇒ outcome 带 `unchanged`；
  字符串 `"true"` ⇒ 不带；`isError` + `unchanged` ⇒ 不带。

**变异验证 4/4**（实跑后逐个 `cp` 还原，`md5` 核对与备份一致）：
① 删掉 dispatch 里的 `记结果` 回喂 ⇒ E2E「同参永远重复但每次自报在等」红（`repeat-loop` 而不是 `budget-turns`），
   等待语义退化成「只认第一次」；
② `是等待结果` 改成「success 且有字符串输出」的推断形态 ⇒ 9 条红（含「只认自报」那条，事故形态被放走）；
③ `DEFAULT_WAIT_CAP` 改 `Infinity` ⇒ 等待上限用例红；
④ 只豁免 exact、不挡 class ⇒ 2 条红（20 连打出现 class 12 提醒）——**这一条是首轮实现真漏的**。

M3 第一次跑**挂死**而不是红：判据里 `for (let i = 1; i <= DEFAULT_WAIT_CAP; i++)` 用常量当循环边界，
常量一变 Infinity 就成了死循环。「变异改崩」不算证据 ⇒ 判据改成**独立来源**的 `const CAP = 60` +
先 `expect(DEFAULT_WAIT_CAP).toBe(CAP)`，再拿它当边界；重跑后当场红。这条记在这里：
**拿被测对象自己的常量当循环边界/期望值，等于让变异绕过判据**。

**未做（留给后续，按需要再做）**
- 等待期的**用户可见提示**（TUI 状态栏显示「在等」）——现在只有模型侧提醒。需要先定读数口径（记忆：一次/累加/估算要分字段）。
- `sleep` 型工具的专门豁免表——不必：`unchanged` 已经覆盖，且不需要认工具名。

## 演进（2026-10-23）：收益递减早停——取证后不做（判据形态在本仓会误伤）

`TODO.md` 有一条「收益递减早停（软性无进展判据）」，依据是 claudecode `query/tokenBudget.ts`
（`COMPLETION_THRESHOLD=0.9` / `DIMINISHING_THRESHOLD=500`）与 sirius `agent/token-budget.ts`
（`USAGE_THRESHOLD=0.9` / `DIMINISHING_CONTINUATIONS=3` / `DIMINISHING_INCREMENT=500`）：
「连续 3 次续跑且相邻增量 < 500 token ⇒ 判原地打转」。**先量，再判**：

1. **判据形态不对**：扫本仓 85 份真会话（1121 个带 usage 的助手轮），「连续 ≥3 轮
   `completionTokens < 500`」出现在 **37 份（43.5%）**，最长连续 **39 轮**——而这些轮**每轮都在调工具
   推进**（例：`70/1工具 → 100/2工具 → 105/1工具 → 452/1工具 → 94/1工具 …`）。原因是本仓是
   **工具密集循环**：助手每轮只写几行话 + 一两个调用，长内容在 `tool/result` 里。**输出增量小 ≠ 没进展**，
   这条判据在本仓会把将近一半的正常会话当场判停。
2. **那条机制的前置也不在跑**：claudecode / sirius 的形态是「预算快用完（0.9）→ 让模型收尾 → 它还在续跑」，
   而本仓 CLI/TUI **没有任何地方设 `maxTokens`**（`packages/cli` 里 0 处），真实会话里 `budget-tokens`
   停因**只出现 1 次**（85 份日志、6 种预算停因合计 21 次）。

候补信号也量了一眼：「连续 ≥6 次**只读**调用且出现重复 input」有 11 段（最长 58 次），但样本里混着
`terminal`（持久终端轮询）与 `task_list`（后台任务轮询）——**那些正是在等外部进展**，拿调用次数或
token 判停会把「等」当成「转」。而真·同工具同参重复（可机检的那半）已由 class 链覆盖（决策 9 / 9.1）。

**结论**：不做。理由与本文 Out of Scope 那条同源（「进展」无法机检），但补上量化——不是「理论上会误伤」，
是**实测 43.5% 会误伤**。**重估条件**（两条之一）：
① 出现「跨工具、工作区零变化、工具结果各不相同但都没信息」的具体会话（能贴日志段）——那时先给
「进展」一个**可机检的定义**（工作区快照哈希 / 工具结果内容熵），再谈判停；
② 产品真的开始卖 `maxTokens` 预算（CLI/TUI 有入口、`budget-tokens` 停因变成常态）——那时
claudecode 那套才有意义，且形态应是「预算余量可见 + 让模型收尾」，不是静默判停。
