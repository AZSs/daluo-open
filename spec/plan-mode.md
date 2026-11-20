# plan 模式（工具对齐批次 4）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 claudecode EnterPlanMode/ExitPlanMode、dsh & sirius-base plan/exit_plan_mode。契约演进加入 `plan/mode` 事件。

## Problem Statement

agent 面对复杂任务时，需要「先只读探索制定计划，用户/自身确认后再动手改」的两阶段工作流。需要一个 plan 模式：活跃时只读（不写文件不改代码），退出时提交计划。

## 关键决策

1. **plan/mode 必须进事件日志**（`plan/mode {active}` → `state.planMode`）：跨回合状态（「第1轮先出计划，第2轮批准」跨 run），同比 todo 理由（ctx 每 run 重建即丢；compaction 会擦「从 tool-call 反推」的路）。
2. **只读约束经决策点（非硬编码分支）**：`ToolPreExecution.mode`（dispatch 从 `log.state.planMode` 镜像）→ `policy` 的 plan 分支：只读工具放行、bash 仅 `SAFE_READONLY_PROGRAMS` 放行（余 ask）、其它有副作用工具 deny。**「只读」= 无外部世界副作用（不写文件/网络/进程）**——故仅 append 会话事件的元数据工具（goal/todo）也放行（在计划模式里照常产出 todo 步骤清单/目标），write/edit/multiedit/remember/subagent 仍 deny。**声明：护栏非安全边界**（bash 重定向等残余，真边界是沙箱/OS 权限）。
3. **工具对**：`enter_plan_mode` / `exit_plan_mode({plan})`（工厂注入 append plan/mode）。
   ~~exit 直接退出返回 plan 文本（不做 askQuestion 审批）~~ —— **2026-09-14 改判：exit 是「结束回合」的动作**。
   原设计的漏洞（实测暴露）：exit 只 append 事件 + 返回 tool_result，**回合照跑**，于是「交计划」
   在协议上没有任何后果（上游六家都是「阻塞问用户」或「结束回合」，没有一家是「翻状态继续跑」）。
   现定义：`exit_plan_mode` 声明 `Tool.concludesTurn`（`spec/tool-registry.md` 演进节）→
   **dispatch 命中即收尾**，`runner` 取该工具产出（计划文本）作为 `reply`，并置 `stopReason: 'plan-submitted'`。
   **仍不做 askQuestion 审批**（那是可选的下一步：有通道时问「按此计划执行吗」）——先做「结束回合」这一半，
   因为它**无交互通道也成立**（headless CLI 没有用户可问）。
4. **指引分两层**：主动引导走静态 system（`PLAN_PROMPT`，`capability: 'plan'` 装配——引导 agent「大改动先 enter_plan_mode」）；状态提醒走动态 context 块（kind `plan-mode`，`state.planMode` 活跃时才注入，不进静态 system——静态前缀字节稳定）。

## 契约影响

`plan/mode` 事件（schema + fold `state.planMode` + spec/session-event.md + 测试同 commit）。

## Testing 判据

enter→exit 投影翻转（含 exit 空 plan 默认文本）；plan 活跃时 write 被 deny（policy 挂载）、goal/todo 放行（会话元数据写非外部副作用）；跨轮 planMode 持久化。

## 演进：收敛压力（plan-guard，2026-09-14 真跑后加）

> 这一节已迁出（2026-11）：正文见 `plan-mode-history.md`（同名小节）。

## 演进：提示词拿来主义 + 一个我们缺的配套设计（2026-09-14，六家逐字实读后）

> 这一节已迁出（2026-11）：正文见 `plan-mode-history.md`（同名小节）。

## 演进：`--plan` 显式入口（2026-09-14，产品侧）

> 这一节已迁出（2026-11）：正文见 `plan-mode-history.md`（同名小节）。

## 演进：auto 档——进 plan 模式的**确定性判据**（2026-09-14，产品侧）

> 这一节已迁出（2026-11）：正文见 `plan-mode-history.md`（同名小节）。

## 演进：plan 模式的 bash 判据改为「OS 只读档 + 逃逸门」（2026-09-14）

> 这一节已迁出（2026-11）：正文见 `plan-mode-history.md`（同名小节）。

## 演进：交计划 → **实现指令**（2026-09-14，真跑驱动）

> 这一节已迁出（2026-11）：正文见 `plan-mode-history.md`（同名小节）。

## Out of Scope

~~计划文件持久化（.daluo/plans/*.md）~~ —— **2026-09-14 改判：接**（见下节「计划文件：从 Out of Scope 到收敛机制」）；
计划编辑器/UI；用户侧权限模式切换（/plan 斜杠）；自动接受档位；TUI plan 模式呈现。

## 演进：计划文件——从 Out of Scope 改判为「收敛机制」（2026-09-14）

> 这一节已迁出（2026-11）：正文见 `plan-mode-history.md`（同名小节）。

## 复测（2026-10-23）：收敛来自 `PLAN_PROMPT` 本身，`plan-guard` 只负责**提前**

**为什么要复测**：`TODO.md` 的 core 条目「plan 提示词收敛引导」还挂着，前提写的是「两次 `[system 纠正]`
提醒都被忽略，模型始终不拿计划收尾」+「`PLAN_PROMPT` 只引导『大改动先 enter_plan_mode』，没说何时该收敛」。
但那之后 `PLAN_PROMPT` 改为三段走（理解 / 设计 / 提交）、明写「够写出计划就进第 2 段，不要为完备无限探索」、
锚点要求与提交前五条自检，`plan-guard` 也加了 nudge / kick / 上限三层。**旧前提是否还成立，只能真跑。**

**协议**（同一条任务文本跑 3 次，`daluo run --plan --trust`，真端点）：任务取本仓自己的活
「`daluo usage` 加 `--json` 开关（只有显式传才输出 JSON，默认输出一字不变）+ 补判据」——跨
`usage.ts` / `run.ts` / 测试三处，够大但不至于失控。

| 臂 | nudge / kick / 上限 | 提交计划 | assistant 轮数 | `[system 纠正]` |
|---|---|---|---|---|
| A 默认（现行） | 8,14 / 16 / 20 | **3/3** | 10 / 11 / 10 | 各 **1** 次 |
| B 无外力 | 999 / 9999 / 999 | **3/3** | 18 / 9 / 15 | **0** |

**结论两条，都是硬的**：

1. **`PLAN_PROMPT` 自身够用**：把 nudge / kick 全推远（B 臂），模型仍然 3/3 自主提交计划，
   轮数 9–18、计划正文 2045–2836 字符（含锚点与「未核实」段）。⇒ 条目那句「没说何时该收敛」**已不成立**；
   条目判据「连续 3 次跑 ≥2 次自主提交」在 B 臂下是 **3/3**。
2. **`plan-guard` 的价值是提前，不是兜底**：A 臂在第 8 轮被提醒后 2–3 轮内提交（10–11 轮），
   比 B 臂最快的还早一点、比最慢的早 7 轮。⇒ 保留它，但要知道它**不是**「模型不肯交」的解药——
   那个病在 2026-09-14 之前就被 `PLAN_PROMPT` 的三段走治掉了。

**如实记的边界**：B 臂是**临时改常量 + `npm run build`** 跑的（`nudgeAt` / `kickTurns` / `planMaxTurns`
不是配置面；`plan-guard` 对空 `nudgeAt` 会 fail loud——`nudgeAt 不能为空`，这个防呆本身是对的，
所以 B 臂保留了一档 `[999]` 而不是空数组）。跑完源码已恢复、重新 build，`git status` 干净
⇒ 本节的改动**不含代码**，只是把复测数据写下来。样本是同一模型的 3+3 次，不是跨模型的普遍结论。

**条目附注同款过时**：那条说「要不要给个 CLI `--plan` 强制入口是产品决策，现行 spec 列为 Out of Scope」
—— `--plan` 早在 2026-09-14 就落地了（本文件「演进：`--plan` 显式入口」节，实测 3/3 进入 + 3/3 提交），
上面的复测正是**用它**跑的。

## 演进（2026-11-05）：用户手动开关（Web 模块 18）

> 这一节已迁出（2026-11）：正文见 `plan-mode-history.md`（同名小节）。

## 演进（2026-11-13）：外部工具（`external: true`）在 plan 期间一律拒，且拒得**可纠正**

来源：外部子智能体的一个真实使用设想——「先让 Claude Code 出计划、大罗再执行」。查下来它在
`agent/policy.ts:402-404` 就被挡了：plan 分支里 `external === true` **最先判**，一律 deny，
**即使工具自称只读**。这条规则本身对（「不改状态」不等于「不暴露数据」：抓一个 URL 就能把数据编码
带出来），本次**不改判**，只补两处：

1. **拒绝理由给出下一步**：原文只写「已拒绝」，模型读到会重试同一次调用。现在补成
   「…已拒绝（先 `exit_plan_mode` 提交计划，再调用）」——顺序反了才是它的真实错因。
2. **工具描述里只留边界事实**：外部子智能体的工具描述写「plan 期间派不了」并给出正确顺序。
   **不写「什么时候该派它」的触发引导**——初版写了「想要一份独立视角的计划就先派它」，当天否掉：
   工具描述是**每次请求前缀**的一部分，一句引导会摊在每一次请求上，长期把模型往「派外部」轻推，
   而「要不要第二意见」是用户的开关（装不装插件），不该由提示词替用户决定。

**为什么不开例外档**（有人会想「plan 里也能派」）：`external` 只是声明，外部产品**实际读不读、写不写
大罗证明不了**（它有自己的 bash 工具；`dontAsk` 只保证不弹确认，不保证不写）。真要做「只读派发」得先
给它套 OS 级只读围栏，那是另一件事。**声明式的开放是删护栏，不是加能力。**

判据（3 条，见 `packages/core/test/plugin/tools.test.ts` 与插件包 `test/external-subagent.test.ts`）：
外部声明的插件工具在 plan 期间**走到「外部世界」那条拒**（不是被「有副作用」那条兜住——只断 `deny`
会被后者满足，那是假绿）、正常模式**阳性前提**是放行、插件工具的 `external:true` 声明本身被钉住。
变异 3/3：删 external 分支 ⇒ 2 条红；把插件的 `external` 改 false ⇒ 声明面那条红；删掉理由里的下一步 ⇒ 红。

## 演进：网页空态的「计划模式」chip（2026-11-20）

用户走查：空会话页的「计划模式」chip 点了没效果。根因：`EmptyView` 没给 Composer 传
`onTogglePlan`，按钮是死的；且 `/chat` 只有宿主 `opts.planMode` 一个进程级档，**没有请求级入口**
给「新会话首轮」用。

- 前端：`EmptyView` 持**三态** `boolean | undefined`（没动过 / 开 / 显式关），Composer 的 chip 真的可切；
  发送时随 `/chat` 带 `planMode`（undefined 不带）。
- 服务端 `POST /chat`：`planMode?: boolean`——`true` ⇒ runner 的 `planMode:'always'`（循环前 append
  `plan/mode active:true`）；`false` ⇒ `'off'`（连 auto 判据都不跑）；不给 ⇒ `opts.planMode ?? 'auto'`。
  只对本轮生效；会话建好后的切换仍走 `POST /plan-mode`（同一事件、同一份 fold 投影）。
  非布尔 ⇒ 400，且拒在装配前（一次 LLM 都不调）。
- 判据：`packages/server/test/chat-plan-mode.test.ts`（true/false 的 `/thread` 投影 + 非布尔 400 零调用）。
