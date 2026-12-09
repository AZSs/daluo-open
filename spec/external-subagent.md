# 外部 agent 委派（Claude Code / Codex 当子代理）

> 状态：**proposed（2026-11-13，刀 1 + 刀 2 均已落地并真验）**。
> 缘起：用户 2026-11-13「我想让 daluo 也继承这种能力，能够调用 codex 和 claudecode」——
> 参照 dsh 桌面端的两个实验插件（`dsh-subagent-codex` / `dsh-subagent-claude-code`）。

## Problem Statement

大罗只有自己接的那条模型链路。用户机器上装着 Claude Code 与 Codex，**各自有原生认证、原生设置、
原生工具面**（MCP / hooks / skills / 子代理都配好了）。要复用的是那份能力，不是再配一遍。

**不能顺手做的地方**：这两个产品的「能力」不在一个函数里，只有**进程边界**（`claude -p` / `codex exec`）
或它们各自的私有协议（`codex app-server --stdio`、`@anthropic-ai/claude-agent-sdk`）能拿到。
前者要大罗起子进程，后者要大罗持有它们的 SDK / app-server 会话状态。

## Solution

### 决策 1：形态是 **plugin 包**，不是能力包、不是新的 `subagent` 档

判据用的是本仓自己 2026-11-05 拍下的那条（记录在 `packages/lsp/src/index.ts:9-12`）：
**plugin 只适合「纯工具形态、无宿主面消费」的能力**。逐条对：

| 子判据 | 本能力 |
|---|---|
| 要往宿主面透 probe（诊断/面板读数） | 不要 |
| 有跨会话 manager 要 close | 没有（一次运行一个进程，跑完就没了） |
| 有 doctor 要直连探测 | 没有（探测只在装配期一次） |

所以它就是「给 agent 加一个工具」，`spec/plugin-tools.md` 的 `ctx.pluginTools.register` 正好够。
**曾误判过**：一度打算挂在 `subagent` 角色轴上，被用户一句「daluo 不是也支持插件吗」纠正——
`subagent` 轴管的是**内部**子运行（共享本会话的权限/工具/日志），外部产品这三样都不共享。

### 决策 2：走 **CLI 子进程**，不走 SDK / app-server

三条理由，按重要性：

1. **插件包的发布形态是零 `@daluo/*` 运行时依赖**（`plugin-codewave-gateway` 与
   `plugin-boot-animation` 都是），连类型也不引（见决策 7）。引 `@anthropic-ai/claude-agent-sdk`
   是外部依赖，不在这个约束的例外里。
2. **命令与用户手敲的那条逐字相同**：`claude -p ...` / `codex exec ...`，产品升级不需要大罗跟版本。
3. dsh 用 app-server / SDK 是因为它要做**进程池**（多个子代理复用一条连接）。本片是一次性的，
   池化收益为零而复杂度全在。

代价（明写）：拿不到结构化的推理与工具活动、拿不到准确用量。**这恰好是决策 3 要的**。

### 决策 3：一次性 = **一个全新进程、一个轮次**，只回最终答案

契约照搬 dsh 两个 provider 包（`README.zh.md` 与 `lib/types/run.d.ts` 的公开面），不自创：

- **不续接、不恢复、不池化**：`resume` / 会话 id 都不进契约。
- **只回最终答案**：推理/工具/stderr/用量/diff 不进父会话；stderr 只做本地判定且不外传。
  stdout 是**不可信输入**：单行 >1MB ⇒ `invalid-result` 并终止。
- **原生设置与认证是权威**：不注入自己的模型配置、不接管产品的配置文件。
- **刻意无人值守**：审批一律自动拒绝（`--permission-mode dontAsk`），不让子进程挂在一个没人能应答的
  提示上 —— 挂住的症状是「工具调用永不到头」，比失败更难查。
- **失败给固定类别**，细节可能是路径/命令/产品内部标识 ⇒ 一律不进模型可见文本。

### 决策 4：`Tool.cwdScoped`（**core 的一处真缺口**）

写插件时撞上的：`shell` 类由 policy 在 pre-execute 里改 input，`pathScoped` 类从自己的参数里取路径，
**两者都不是的插件工具没有任何路能拿到会话工作目录**，只能退 `process.cwd()`。
而 HTTP server 的 `opts.cwd` 与进程 cwd 可以不同 ⇒ 它会在**错的目录里干活且报错成功**（假绿：
活干完了，只是干错了地方）。

修法：`Tool.cwdScoped?: true` + dispatch 在 `executeCall` 里从**已存在**的那个 `工作目录` 参数注入
（同一个 fold 值，policy 也用它当执行基点 —— 两处各取一次会把「在哪跑」变成两份真相）。
**不给模型选**：`cwd` 不进 `parameters`，模型填了也被覆盖。

### 决策 5：子进程环境走**白名单**，不走黑名单

dsh 在宿主里做的是「洗掉已知敏感项」，大罗的插件拿不到 core 的 `scrubbedParentEnv`（零依赖），
所以反过来做：只放行 `PATH` / `HOME` / 语言与终端 / 代理 + 产品自己的认证前缀（`ANTHROPIC_` /
`CLAUDE_` / `OPENAI_` / `CODEX_`）。这样 `DALUO_*` 不是「被洗掉」而是**结构上到不了**——
将来大罗新增任何密钥变量都不需要回来改这里。

### 决策 6：探测不到就**不注册工具**

不注册一个「一调就报未安装」的假工具（那会让工具面说谎、还会被模型试），改为装配期一条 warn
说清试过哪些路径。

**没有配置 = 两个产品都启用**。这条是被真装配逼出来的：插件有两条装载路径，
`daluo.plugins.ts` 能带 `config`、`DALUO_PLUGINS` 这条 env **不能**（loader 给的条目只有
`{id, name}`）。第一版把「没配置」当「什么都不装」——真跑一遍 env 路径，审计说「已装载」而
工具面是空的，**最坏的一种形态**：装上了但一个工具都没有，还只有一条 warn 说。所以缺省改成
「装了哪个产品就用哪个」（探测不到的那个仍然不注册）。给了对象就逐键认：写了的才装，
`false` 显式关掉。

### 决策 7：宿主 ctx 用**自定最小结构类型**，不 import `@daluo/cordis`

与 `plugin-boot-animation` 同一做法（`BootAnimationHostContext`）：类型也属依赖，
引了就是幽灵依赖（`check:hygiene` 直接红，且消费者机器上能不能解析看侥幸）。
只声明真正用到的三样：`pluginTools` / `effect` / `logger`。

## 失败类别（固定集合，不许塞产品内部细节）

| 类别 | 触发 |
|---|---|
| `not-installed` / `too-old` | 探测面：PATH 上找不到 / 版本低于下限（Claude Code 2.0.0、Codex 0.168.0） |
| `limit` | 额度/速率（HTTP 429、`max_turns`/`budget`） |
| `access-policy` | 认证或权限被拒（HTTP 401/403、产品报 permission denied） |
| `service` | 上游 5xx |
| `transport` | 网络层失败 |
| `product-error` | 产品自己报的错（非以上） |
| `invalid-result` | 终态行说成功但答案是空白 / 终态行解析失败 |
| `process` | 没有终态就退出（含被信号杀死） |
| `timeout` | 墙钟上限（`SIGTERM` → 3s → `SIGKILL`） |
| `aborted` | 父会话取消（启动前就取消也走这条） |
| `unknown` | 兜底 |

**终态口径从严**：两个产品的形状不同，各自按自己的契约判：

- **Claude Code**：`type === 'result'` 且 `subtype === 'success'` 且 `is_error === false` 且 `result`
  非空白，四条全中才算成功。少一条都不算 —— 宽松判据会把「产品说我错了但答案是空的」报成成功。
- **Codex**：答案与终态**拆在两个事件里**（`item.completed{item:{type:'agent_message',text}}` 带文本、
  `turn.completed{usage}` 只带用量），所以解析器是有状态的：攒最后一条 agent 消息，等
  `turn.completed` 到了才判成功；没有 agent 消息 ⇒ `invalid-result`。
  **`item.completed{type:'error'}` 不是失败证据** —— 实测 0.168.0 把「config.toml 里有废弃键」这种
  **警告**也发成 error item，照它判失败会把能跑的运行判成失败。
  **退出码不参与判定**：`turn.failed` 实测退出码是 1，但那是产品实现细节；判定只看终态事件
  （判据里有一条真进程用例钉住「退出码 0 + `turn.failed` ⇒ 仍判失败」）。

## 已知边界（不假装覆盖）

- **外部 agent 跑起来之后，大罗管不了它内部做什么**。大罗能管的只有两下：要不要派（`readOnly: false`
  + `external: true` 走 policy 档位）、跑多久（`signal` + 墙钟）。
- **成本可能很高**：子进程**继承宿主全部 MCP / hooks / skills**。实测一次「只回复两个字」的调用
  input_tokens 约 28 万（$1.4）。要隔离用 `args: ["--strict-mcp-config"]`，大罗不默认加
  （那会违背「原生设置是权威」）。
- **任务经 argv 传递**：任务文本里不会含模型驱动的东西（大罗自己拼的），但极长的任务会撞 execve 上限。
- **没有流式进度**：跑的过程中父会话只看到「工具还在跑」。
- **不能续接**：第二次调用是另一个全新进程，上一次的上下文不存在。Codex 那边多一件：
  `--ephemeral` 让会话不落盘，所以用户在 Codex 里也续不上（否则契约就是假的）——代价是本包的最低
  版本钉到 0.168.0（实测有该 flag 的版本），**没实测过的版本不假装支持**（原先抄 DSH 的 0.144.0 撤回）。
- **产品自己跑不通，本包也跑不通**：例如 Codex 的 `model_providers.*.wire_api` 只认 `responses`，
  自定义 `base_url` 若不提供 `/responses` 就会 404。这时本包给 `product-error`（原文丢弃），
  要救就用 `args` 逃生口，或者把产品自己配好。

## 验证记录（2026-11-13）

| 面 | 怎么验的 | 结果 |
|---|---|---|
| Claude Code 驱动 | 真产品 `claude` 2.1.220，`runClaudeCode({prompt:'只回复两个字：收到'})` | 4s、6 个活动行、`{ok:true, reply:'收到'}` |
| Codex 驱动（成功路径） | 真产品 `codex-cli` 0.168.0，`runCodexCode(...)`（本机网关不提供 `/responses`，故用 `--oss --local-provider ollama` 经 extraArgs） | 6s、14 个活动行、`{ok:true, reply:'收到'}` |
| Codex 驱动（失败路径） | 同一产品经其配置的端点 | `turn.failed` ⇒ `product-error`，退出码 1，原文（含 URL）未进模型文本 |
| 装配（`daluo.plugins.ts` 带 config / `DALUO_PLUGINS` 无 config） | 真跑 `assembleDecisionContext`，两条装载路径各一次 | 都出现 `subagent_claude_code` 且 `readOnly:false`/`external:true`/`cwdScoped:true` |
| 终态解析严口径 | Claude 24 条 + Codex 9 条单测（含 success+空答案 ⇒ `invalid-result`、多条 agent 消息取最后一条、error item 不判失败） | 全绿 |
| `Tool.cwdScoped` 注入 | 4 条单测，**每条换一个自变量**（未声明不注入 / 无会话目录不注入 / 模型填的被覆盖） | 4/4 |
| 判据有分辨力 | 变异：`dontAsk`→`bypassPermissions` 红 argv 那条；`DALUO_` 混进白名单红 env 那条；去掉 `cwdScoped` 条件红负例那条；只取第一条 agent 消息红「取最后一条」那条；argv 去掉 `--ephemeral` 红 argv 那条 | 五处各自精确命中 |
| **进程生命周期四缺陷** | 见下节；4 条新用例 + 6 处变异，每处只红预期那一条 | 4/4 修完转绿，6/6 变异命中 |
| 修完之后真产品复跑 | 真 `claude` 2.1.220 再跑一次（改了 spawn 与结算路径，必须证明正常路径没伤） | 6.9s、`{ok:true, reply:'收到'}` |
| 全仓闸 | `npm run check` | 15 道闸全绿，561 文件 / 6470 用例 |
| 包装形态 | `npm ci`（lock 同步）、根 `package-lock.json` 含新包 | 绿 |

## 进程生命周期：四个真缺陷（2026-11-13，由派给 Claude Code 的一次评审发现）

**缘起**：本包写完、42 条判据全绿之后，把 `src/run.ts` 派给真 `claude` 审了一遍（127s、15316 行活动、
约 $2–3）。它报回四条，我逐条回读 `run.ts` 核实——**四条全真**，其中一条是挂死级。这也是本包自身的
dogfooding：外部 agent 的价值就在这种「自己看不出来的盲区」。

| # | 缺陷 | 后果 | 修法 |
|---|---|---|---|
| 1 | 结算只挂 `'close'`，而 `'close'` 要求进程退出**且两条 stdio 都关** | 子孙进程若继承写端还活着，`'close'` 永不来 ⇒ Promise 永不 settle ⇒ **工具调用永久挂住** | `'exit'` 后再挂一个有界 drain（500ms），到点照样结算 |
| 2 | `child.kill()` 只杀直接子进程 | 产品的子孙（MCP server、bash 工具、hooks）变孤儿，继续跑命令/写文件/出网 | `detached: true` 建独立进程组 + `process.kill(-pid, sig)` 清整组 |
| 3 | `classify()` 里 `killedFor` 排在 `terminal` 之前 | 已收到终态但收尾慢被墙钟杀掉 ⇒ 报 `timeout`，**把到手的答案丢掉**（误判失败） | 顺序改成 `aborted` → `terminal` → `timeout` → 无终态 |
| 4 | Windows 上 `.cmd` 起不来：探测用 `shell: true` 能过，真跑不带 shell ⇒ 每次失败 | 「注册了但每次失败」是最坏形态 | 探测面就不列 `.cmd`/`.bat`（`usableCandidates`）；真跑前再明确拒，**不**改用 `shell: true`（那会把任务文本当命令行解析 ⇒ 命令注入） |

**为什么缺陷 1 是挂死级**：工具调用挂住时，用户看到的是大罗「卡住了」，没有任何错误可查；而 `settle`
从未被调用意味着 `signal` 取消也走不出去。**挂死比报错严重得多**，所以这条用了兜底而不是重构。

**为什么缺陷 4 选「降级」而不是「修好」**：`shell: true` 能让命令跑起来，但本包的任务文本走 argv，
交给 `cmd.exe` 解析就等于把模型给的任务当命令注入向量。安全的完整修法是把任务改走 stdin——那要改两个
产品的调用形状，而**我没有 Windows 机可验**。所以做安全降级，并把限制写进 README 与 `not-found` 的
detail（明确说「用原生 `.exe` 或 WSL」），而不是假装支持。

**变异**（拆掉修法 ⇒ 对应判据必须红，实测每处只红一条）：

| 拆掉什么 | 红的是 |
|---|---|
| `timeout` 判定挪回终态之前 | 「已收到终态但进程卡在收尾 ⇒ 报成功」 |
| `'exit'` 兜底结算 | 「孙进程占着 stdout ⇒ 有界结算」——**挂到 30s 墙钟**才结算，正是原缺陷 |
| `killTree` → `child.kill` | 「超时杀掉整棵进程树」 |
| spawn 去掉 `detached: true` | 同上（负 pid 不是组长 ⇒ 退化成单杀） |
| 启动前 `.cmd` 拒绝 | 「`.cmd` 形态在 spawn 前就明确拒」 |
| `usableCandidates` 的 win32 过滤 | 「win32 上不列 .cmd/.bat」 |

**判据形状**（为什么这样写才抓得住）：缺陷 1、2 都靠**真子进程**复现——脚本自己派生一个继承 stdout
的孙进程 / 一个写心跳的孙进程，不用替身。缺陷 2 的判据读**心跳文件长度不再增长**（不是读进程表：
进程表在容器里、在 pid 复用时都不可信）。缺陷 3 的判据是「答案在手里但进程不退出」，只变这一件事。


**注意**：`GET /` 那条 cli 测试在本 worktree 会红（500），因为 `packages/web/dist` 是 gitignored 构建产物、
worktree 里没有；从主仓拷过来即绿。与本次改动无关。

**入口矩阵**（`executeCall` 的生产调用点三处，逐个查过）：主链路
（`tool-dispatch.ts` 的批执行，run / chat / serve 都走它）与 TUI 直跑（`tui.ts` 的 `!` 前缀）都传了
`工作目录`；`daluo mcp`（`mcp.ts`）没传 —— 但那里的 `cwd` 就取自 `process.cwd()`，一问一答没有会话
fold，「会话工作目录」这个概念不存在，插件侧的 fallback 恰好是唯一正确答案。**不是漏检**，记在这里
是因为下一眼看过去像漏了一处。

## 与计划模式的关系：想「它规划、我执行」时的正确顺序

**结论：能，但顺序是「先派、再进计划模式」，不是反过来。**

| 事实 | 位置 |
|---|---|
| plan 期间 `external === true` 的工具**一律拒**（即使自称只读） | `packages/core/src/agent/policy.ts:402-404` |
| 拒绝理由带下一步（先 `exit_plan_mode` 提交计划再调用） | 同上（2026-11-13 补） |
| 工具描述里**只留边界事实**（plan 期间派不了），不写「该不该派」的触发引导 | `src/index.ts` 的 `descriptionOf` |

**工具描述为什么不写触发引导**（2026-11-13 改判）：初版在描述里写了「想要一份独立视角的计划就先派它」，
复核时否掉了——描述是**每轮常驻的请求前缀**，那句话会摊在每一次请求上，长期把模型往「派外部」轻推。
什么时候想要第二意见该由模型判断、由用户决定（**装不装这个插件才是那个开关**，默认不装）。描述里留的只有
模型猜不出来的东西：plan 期间会被拒、以及正确的顺序。

**为什么不开「plan 期间可派」的例外**：外部产品实际读不读、写不写，本包**证明不了**——它有自己的
bash 工具，`dontAsk` 只保证不弹确认、不保证不写。声明式的开放等于删护栏。真要做「只读派发」得先给
外部产品套 OS 级只读围栏，那是另一件事。

**为什么不推荐「它规划、daluo 照做」**：计划的质量取决于第一手事实。让它规划，daluo 就退成转发器——
外部计划里编一个不存在的路径，daluo 没读过那些代码就**没有能力发现**（与
`spec/verifier.md` 那条「验证者拿不到任务原文」同一个坑）。**推荐反向形状**：daluo 自己探索出草案
→ 派它挑刺 → daluo 自己核每条意见。挑刺不需要第一手探索，而失败模式是安全的（它说错了，核一遍就否掉）。

**这条推荐有实证**：本包 `run.ts` 加 42 条判据全绿之后派它审，它挑出 4 个真缺陷（一个挂死级）——
正是「我写、它挑」这个形状，不是「它写、我照做」。

## 演进

- 2026-11-13：刀 1 落地（插件包 + Claude Code 驱动 + `Tool.cwdScoped`）。
- 2026-11-13：刀 2 落地（Codex 驱动）。契约与失败类别不变，多的三处都是 §「终态口径从严」里
  那三条 Codex 特有的事实（事件拆两半 / error item 是警告 / 退出码不参与判定）。真验时撞到
  **产品自己跑不通**这一档：它的 `wire_api = "responses"` 配到一个不提供 `/responses` 的
  `base_url` 就 404——本包如实报 `product-error` 并丢弃原文，救法写进了 README。
- 2026-11-13：刀 3 落地（进程生命周期四缺陷修复）。来源是**把 `run.ts` 派给真 Claude Code 评审**
  并逐条复核（四条全真，一条挂死级）：有界 drain / 整树击杀 / 终态优先于超时 / Windows `.cmd`
  安全降级。新增 4 条真子进程判据、6 处变异验证，并复跑真产品确认没伤正常路径。
- 2026-11-13：刀 4 落地（与计划模式的边界）。`external: true` 在 plan 期间被拒是**既有规则**，本次
  不开例外，只补两处：拒绝理由给出下一步、声明面与护栏各自有判据钉住（变异 3/3）。工具描述里**只留**
  「plan 期间派不了」这条边界事实；初版写的触发引导当天就被否掉（常驻前缀不推偏，见上节）。
