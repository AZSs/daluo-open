# repeat-reminder.md 的演进记录（2026-11 从 `spec/repeat-reminder.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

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
