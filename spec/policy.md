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
