# 大罗 TODO

> **本文件只放活跃项**（2026-09-23 重排：此前 7339 行里约 5200 行是带日期的落地记录，检索成本高）。
> 历史落地/回绿记录 —— 包括每片的「做了什么 / 判据 / 变异 / 边界」——**按月归档**在
> [`TODO-archive/2026-09.md`](TODO-archive/2026-09.md)；`已完成（commit 索引）` 在
> [`TODO-archive/completed-index.md`](TODO-archive/completed-index.md)。
> **新落一片的记录写进 `TODO-archive/<当月>.md`**，不再往本文件尾巴堆（本文件是待办，不是决策日志）。
> 找「某件事当初为什么这么做」→ 按主题 grep `spec/`，或按日期 grep 归档。

**本文件的活跃区**：

- `## 待办（新功能）` —— 产品/agent 能力缺口（含 Agent Teams / Council / 工具对齐等）
- `## 待办（重构欠账）` · `## 待办（回炉工程）` · `## 待办（LLM transport 缺口）` —— 工程收敛
- `## 待办（对齐 dsh 的未闭环项）` —— 从已归档的「对齐 dsh Web 端」规划里抽出的 5 条仍未闭环项
- `## 安全边界横向实读（2026-09-22）` · `## 自审追加差距（2026-09-21）` —— 两处**仍开着**的差距清单
  （S 批 / G1-04 自审后续，已在 `spec/agent-parity-roadmap.md` 登记）
- `## 对标其它 agent 产品：全量差距与待办（485 条）` —— 路线图的**底层清单**（G1–G10 主题视图 + 优先级视图）
- `## 开发纪律备忘`

## 待办（新功能）

### 长上下文 / 记忆（对标 `spec/context-recall-benchmark.md`，2026-11-03）

- ~~**G-1 压缩后「什么活、什么死」没有对外说法**~~ —— **已撤销（2026-11-03 独立核查）**：
  `spec/compaction.md` 演进「压缩后重注的**显式清单**」（2026-09-21）已逐项覆盖系统提示 / 规则文件 /
  自动记忆 / plan / 最近文件，`compaction.test.ts` 有覆盖重注的判据（该文件 24 passed）。原判定只看 `foldedNote`、
  漏了 spec 层清单 ⇒ 不是缺口。编号保留以免与文档引用错位。
- [x] **G-2 `ruleSummary` 没有主题级检索线索**（P1 / M，**行为变更**）—— 规则摘要把折叠消息拼成一段后
  **整体截到 800 字**（`RULE_SUMMARY_MAX_CHARS = 800`，取头 399 + `…` + 尾 399），关键信息落中段会丢；
  2026-11-03 演示已复现。
  **已落（2026-11-10）**：拼之前每条先压到 240 字（首尾各半）+ 条数 > 8 改均匀取样 8 条（每条 97 字），
  **总预算 800 不变**（先定线索上限这条要求已满足：两条新常量各一个数）；判据 3 条、变异 2/2 真红。
  记录见 `TODO-archive/2026-11.md` 与 `spec/compaction.md` 演进节。
- [ ] **G-3 压缩阈值作用域 `total` / `body_after_prefix`**（P2 / S）—— Codex 的概念，针对反复压缩时阈值抖动。
  触发条件：真出现「压完立刻又超阈值」的实测，再引入；否则只是多一个旋钮。
- [ ] **G-4 比例阈值**（P2 / S）—— Gemini 用窗口百分比（默认 0.5）而非绝对 token。触发条件：接入 ≥3 个窗口
  差异显著的 provider。

### 核心补全

- [x] **人格核心可替换（人格 Agent）** —— 2026-11-01 落地（`feat/persona-core`，worktree `daluo-persona`）
  - 动机（动手前）：`assembleSystemPrompt` 恒以 `CORE_SYSTEM`（「你是 daluo（大罗）编程 agent…」）开头，装配方只能塞 `extraSystem`——它走 user turn 前的动态块，**不是身份**（`spec/system-prompt.md` 决策 7 的判据：静态 system 才管身份）⇒ 同一个运行时做不了「助手 / 角色 / 陪伴」人格。
  - 做了什么：`SystemPromptOpts.coreSystem`（整份替换首段，环境节与行为模块照旧追加）→ `StepContext.coreSystem` → `request-step` 组装；`AgentRunner.run({ coreSystem })` 与三处子运行（subagent / verifier / team peer）按 `projectDocs` 同款继承；CLI `chat` / `run` 的 `--persona <file>`（`packages/cli/src/persona.ts` 的 `readPersona`：缺值 / 文件不存在 / 空文件三种都 fail loud，exit 42）；spec `system-prompt.md` 决策 9。
  - 判据：`persona-core-system.test.ts` 5 例（组装函数 + 假 fetch 捕获真实请求体 `messages[system]`）+ `persona-e2e.test.ts` 4 例（真子进程 → `mock-llm.mjs` 记录请求体，断言 system 首段 = 人格文本、缺省「编程 agent」身份被替换；缺值/不存在/空文件 exit 42）+ `prompt.test.ts` 37 例回归 + subagent/team-peer/workflow/system-prompt-record/request-invariant 61 例全绿。
  - **边界**：`coreSystem` 是装配期参数（与 `projectDocs` 同款），**不新增会话事件**——`--resume` 恢复会话时需重传 `--persona`，否则静态 system 首段退回 `CORE_SYSTEM`（已发出去的 `prompt/system` 事件仍在日志里可查，但不会自动回灌）。重估条件：出现「恢复会话人格漂移」真实诉求时，再把 `coreSystem` 落进装配状态或 `prompt/system` 事件的独立字段（改事件契约须先改 spec + 测试）。

- [x] **人格记忆隔离** —— 2026-11-01 落地（与 `--persona` 同一支，`feat/persona-core`）
  - 动机（动手前）：2026-11-01 真实冒烟发现人格会话的 autoExtract 把「助手以『小罗』persona 运行」写成 user 记忆（`.daluo/memory.jsonl` 的 `assistant-persona-xiaoluo`），后续 autoRecall 注入 ⇒ **不带** `--persona` 的会话也演「小罗」（日志 `context/injected` 可复现）。
  - 做了什么：`MemoryFact` / `MemoryWriteSchema` 加可选 `persona`（旧日志零迁移＝公共记忆）；`MemoryLog.remember` / `forget` 带 `persona` 且**跨人格覆盖、失效 fail loud**；`recall` / `recallRanked` 加 `PersonaFilter`（缺省 `{}` 只读公共记忆；人格会话读公共 + 自己；别的人格不可见）；工具层 `MemoryStores.persona`；runner `RunInput.personaId`（三处子运行按 `coreSystem` 同款继承）→ autoRecall 过滤、autoExtract 的 existingFacts 过滤与写入签名；CLI `--persona` 派生 `personaId = basename(file) 去 .md` 经 `setupSession` 进 `MemoryStores`；spec `a4-memory.md` 新增「演进：人格记忆隔离」节。
  - 判据：`persona-memory-isolation.test.ts` 11 例（`personaVisible` 三态；同 store 三口径召回；跨人格覆盖 / forget 拒；runner 集成：人格 run 写入带签名、缺省 run 不注入别人格记忆、人格 run 能看到自己记忆）+ memory / auto-memory / memory-tools / auto-recall-* / persona-e2e 共 159 例全绿；手动 `tsc --noEmit` 0 错误。
  - **边界**：人格 id 由 `--persona` 的**文件名**派生——同一人格改名 = 新人格（旧记忆不召回），而人格文本迭代（同文件名改内容）不丢记忆（这是选择，不是 bug）；公共记忆仍跨人格可见（项目约定人人可用），要私密就写带人格签名的条目；`--resume` 与 `coreSystem` 同款，不自动回灌 `personaId`，续跑要重传 `--persona`。重估条件：真出现「同一人格文件改名后要继承旧记忆」诉求 ⇒ 改为按内容 hash 或显式 `personaId` 参数，而不是 basename。

- [x] **默认人格文件（`agent.personaFile`）** —— 2026-11-01 落地（`feat/persona-core`，与 `--persona` 同一支）
  - 动机（动手前）：`--persona` 要求每个会话重敲路径；要让「一直是某个人格」可用，必须有常驻入口。
  - 做了什么：用户级设置键 `agent.personaFile`（string；`SETTING_AGENT_PERSONA_FILE`）；CLI 装配层 `setupSession` 统一解析（`resolvePersona`，`--persona` > 设置 > 无），返回 `persona?: { id, text }`，run / chat / tui 三入口从同一处取 `coreSystem` + `personaId`（身份与记忆归属同源）；**刻意不进项目级白名单**（`git clone` 不该能改 agent 身份）；`userConfigDir` 在 Windows 读 `USERPROFILE`（e2e 隔离 HOME 的坑）。
  - 判据：`persona-e2e.test.ts` 3 例（真子进程 + mock LLM：设置生效 / `--persona` 覆盖 / 设置里的文件不存在 exit 42）；`persona-command.test.ts` 的 `use` / `clear`；`schema-install-consistency` + `schema-export` 回归；真实冒烟：`daluo persona use explainer` 后 `daluo run`（**不传** `--persona`），日志 `prompt/system` 首段 = explainer 人格全文。
  - **边界**：设置在会话装配期读一次；`--resume` 按当前设置重算静态 system（不重传 `--persona` 也用默认人格，不退回 `CORE_SYSTEM`）；要「恢复后零漂移」仍需把人格落进装配状态（同 `spec/system-prompt.md` 决策 9 的边界）。

- [x] **人格预设管理（`daluo persona`）** —— 2026-11-01 落地（`feat/persona-core`）
  - 动机（动手前）：`--persona` 要记路径、设置 `agent.personaFile` 只有一个值——没有任何入口让用户**看见装了哪些人格、切到哪个**。人格只有「一个文件路径」这一种形态，不构成可管理的预设。
  - 做了什么：目录约定 用户级 `<configHome>/personas/*.md` + 项目级 `<cwd>/.daluo/personas/*.md`（同名用户级胜出）；子命令 `list`（列预设 + 描述 + 当前默认）/ `install <文件|URL> [--project] [--force]`（空文件、重名不同内容 fail loud）/ `update <id>`（按来源重装）/ `remove <id> [--project]`（删默认指向的人格时提醒先 `clear`）/ `use <id>`（写设置 `agent.personaFile`，写前校验可读）/ `clear`（删键）/ `show <id>`；CLI 分支放在凭证引导之前（无需 LLM）。
  - 判据：`persona-command.test.ts` 14 例（真 tmp 目录 + 真设置文件：空目录提示 / 用户级安装与简述 / 空文件 42 / `--project` / 重名与 `--force` / `use` 写键 + `clear` 删键 / `remove` 提醒 / `show` 与未知动作 42 / 同名去重 / 远程分发 5 例）；真实冒烟：`install → list → use → list（当前默认）→ show → clear` 全链 + `use` 后真 LLM run 的 system 首段 = 人格文件。
  - **边界**：远程分发见下一条（URL 安装已做，市场未做）；项目级人格随仓库走，团队共享靠 git；`show` 原样打印文件，不解析 Markdown。

- [x] **人格远程分发 + Web 人格页** —— 2026-11-01 落地（`feat/persona-core`）
  - 动机（动手前）：人格预设只能从本地文件装，分享要传文件；网页端没有任何人格入口（只能命令行改设置）。
  - 做了什么：①远程分发 `install <https://…>`（`fetch` + 15s 超时 + 256KB 上限 + 只认 http(s)；来源记录 `<人格目录>/<id>.source.json`（url/sha256/installedAt）；`list` 对带来源的条目标「远程」；`update <id>` 按来源重拉，内容未变如实说「内容未变」）；②人格读取层从 `packages/cli/src/persona.ts` 抽到 `packages/core/src/session/personas.ts`（`PersonaError` / `listPersonaFiles` / `readPersonaText` / `resolvePersona`，经 `@daluo/core/internal` 暴露），CLI 与 server 共用；③Web 设置面板新增「人格」页（`#setpage-persona`）：`GET /settings` 回 `values.personaFile` 与 `personas`（id/file/scope/current，`current` 按真实路径比对），「设为默认」走 `POST /settings { personaFile }`（坏路径 400 且不落盘）、「恢复缺省」写 `null`；页面文案如实写「新会话生效」。
  - 判据：`persona-command.test.ts` 14 例（远程 5 例：真 http server URL 安装 + 来源 sha256 + `list` 标远程 / 404 不落文件 / `update` 重拉与「内容未变」/ 本地无来源 42 / `ftp` 与 300KB 超限拒）；`server.test.ts` 新增「/settings 人格」1 例（GET 列用户级+项目级、设默认落 `agent.personaFile`、坏路径 400 不覆盖、`null` 清空）；`ui.test.ts` + `page.test.ts` + `check-templates.test.ts` 76 例绿；`persona-e2e.test.ts` 7 例（断言随人格文件层通用化改为「人格文件不存在/为空」）；手动 `tsc --noEmit` 0 错误。
  - **边界**：未做人格市场 / 中心化目录（索引、评分、签名校验）——先定信任模型；远程装的是**本地副本**，运行期零网络依赖；`update` 只对带来源记录的人格有效（手工放进目录的文件没有来源）；Web 页只做「选择 + 清空」，不做编辑器。

- [x] **人格页新建 / 模板 /「让 Agent 帮我创建」+ 页脚版本** —— 2026-11-01 落地（`feat/persona-core`）
  - 动机（动手前）：人格页只能选/清空已有；用户看 dsh 的「Agent 预设」页后问「为啥不支持新建人格，类似」——网页里造不出一份新人格，只能命令行 `install`。另一处：页面底部没有版本描述（对照 dsh）。
  - 做了什么：①`POST /personas`（id `^[a-z0-9][a-z0-9._-]{0,40}$` / 正文非空 / ≤256KB / **已存在不覆盖**——覆盖走 CLI `install --force` / `update` 两条明确入口；写用户级或项目级同一目录约定；`setDefault:true` 顺手写设置）；②人格页「＋ 新建人格」表单（id / 模板 / 范围 / 全文 / 立即设为默认）；③`PERSONA_TEMPLATES`（空白九节骨架 / 桌面助手 / 苏格拉底 / 解释者）只在页面里；④「让 Agent 帮我创建」不写文件，只把一句话放进新会话输入框（原则：让 agent 学会用 daluo 自己，不在模板里开第二份 API 文档）；⑤侧栏页脚 `#appver` 显示 `daluo v<cliVersion()>`（serve 注入，缺省空着）。
  - 判据：`server.test.ts` 35 例绿（新增「★ /personas 新建人格」：用户级/项目级写入 + `GET /settings` 可见 + 非法 id / 空正文 / 已存在拒 + `setDefault`；新增「★ 页脚版本」：注入显示 / 不注入不显示）；`ui.test.ts` + `server.test.ts` 共 100 例绿（新增 `#persona-form` / `#persona-new` / `#persona-create` 与 `UI_JS` 的 `personaCreate` / `personaAgentCreate` 断言）；`page.test.ts` / `check-templates` 回归；`npm run typecheck` 0 错误；**浏览器点验（Orca 内置浏览器，真服务 18791）**：页脚显示 `daluo v0.1.4`；点「＋ 新建人格」填 `nightowl` + 正文 → 创建后列表出现「nightowl / 用户级 · …nightowl.md」；点「设为默认」→ `settings.json` 写入 `agent.personaFile` 绝对路径、行标记「当前默认」。
- 版式对齐（同日，2026-11-01）：设置面板与人格页按 dsh「Agent 预设」页面复刻——左导航（标题「设置」/ 分组「配置」/ 四项图标行）、内容区 header（页标题随导航切换 + 「打开配置文件」+ 关闭）、人格卡片两列网格（圆角 12 / 模块底 / 名字 + 用户级·项目级 tag + 「当前默认」tag + 路径 + 「当前生效」文字链）、自定义区两张虚线新卡；「打开配置文件」如实提示设置文件路径与改法（不伪造能力）。判据：`ui.test.ts` 新增「★ 设置面板逐字对 dsh」「★ 人格页是卡片网格」；`server.test.ts` + `ui.test.ts` 102 例绿；浏览器点验（真服务 18792，Orca 内置浏览器）：左导航图标 + 高亮、人格卡片网格、虚线新建卡、「打开配置文件」提示路径均正常。
  - **边界**：人格仍是装配期读一次的文本（新建改文件，不热改已发出的 system）；「让 Agent 帮我创建」依赖 agent 自己会读文档，不保证成功；**编辑已有预设**（行内改一份已装人格）本期没做——`overwrite` 是端点预留，页面入口等真实诉求再补。


- [x] **溢出压缩熔断改优雅停** —— **2026-09-14 用户拍板后落地**（阈值 2 → 3 + 优雅停）。详见上文「溢出压缩熔断改优雅停（阈值 2 → 3）」
  - *（下面三条是**改判前**的评估记录，保留为决策经过；「现状」已不再是现状）*
  - ~~现状~~（改判前）：`session/scheduler/steps/overflow.ts` 经 `maxCompactions=2` 次压缩仍超限 → **throw**，注释写明是有意的：*end 会让 run 无回复静默成功，CLI 拿不到真相*
  - **为什么可以重新考虑**（成立，也是最终采用的理由）：本仓后来确立了「业务闸优雅停 + `stopReason` + 说明写进返回文本」模式（budget/denial/repeat/plan 四条闸都这么做）——**当初「拿不到真相」的顾虑已被这个模式覆盖**
  - ~~为什么不该直接改~~（已被用户 2026-09-14 的拍板取代）：三次真跑都没撞到它（无真实现场），按「有证据再改判」的规矩应等你拍板——**这次正是等到了拍板**，且改判依据是「判据失效 + 三家一致」而非现场事故
- [x] **plan 只读门支持「只读管道/复合命令」** —— **2026-09-14 改判并落地**：不走「按 `|`/`&&` 分段判每段 program」的黑名单路线（仍要枚举命令形状），改为**整条交给 OS 只读档**；同时按本条列出的安全约束**把逃逸门接回 plan 分支**。详见「plan 只读门改判：命令字符串白名单 → OS 只读档（选项 D）」
  - ~~现象（探针 1 实录）~~ / ~~安全约束（必须先解决）~~ / ~~影响面~~ —— 保留为动机原文：`tokenizeCommand` 遇 `|`/`&&` 即 `ok:false` → ask → 无通道 → deny；plan 分支**早于**逃逸检查返回，绕过 `bash-escape`（放任意命令前必须补回，否则 `cd .. && cat /etc/passwd` 会放行）

- [x] **usage 持久化**（dsh 对照产出，`spec/compat-guards.md` §5）—— **2026-09-14 已落地**，见上文「usage 持久化 + `daluo usage` 读侧」（`d4640a2`）与「缓存 / 思维 token 记账」（`087b8b5`）
  - **本条此前漏勾（2026-09-15 复核补正）**：它与上文那两条是同一件事——本区这份是**动手前写的待办副本**，实现落在已完成区后没回勾，故一度在「未勾选」清单里冒充待办
  - ~~现状~~（动手前）：`usage` 只在进程内用于预算计数与估算器校准，**不落日志**
  - ~~要做~~（**已做，且与原文一处不同**）：落在 `message/assistant.usage`（**可选字段**，非新 `usage/*` 事件），spec 已同步（`spec/session-event.md` 演进节）。原文拟 `{inputTokens,outputTokens,cacheReadTokens?}`，实现取 `promptTokens`/`completionTokens`/`cachedTokens`（+ 后补 `reasoningTokens`）——**与 LLM 客户端 `LlmResponse.usage` 同源**，避免全链第二套命名
  - ~~判据~~（**已兑现**）：真跑 12 轮 → 12/12 轮带 usage 落盘，`daluo usage` 可算出该 run 的 token 总量（`packages/cli/src/usage.ts`）；可选字段 ⇒ 既有日志无需迁移、fixture 仍绿
  - **仍不做**：跨 run 聚合 / 成本看板——2026-09-14 已定论「连 dsh 都没做，有真实诉求再说」，非本条遗漏（见上文 dsh 对照条目）
- [x] **结构化人工反馈事件**（批阅产物落进会话真相；dsh `packages/feedback` 形态）
  - 现状：批阅只存在于对话/我的报告里，没有可累积、可检索的载体
  - 要做：新事件类型（评级 + 分类 + 备注，log-only、不进模型历史）+ 一个 CLI 入口；判据：批阅一次后能从日志读回该条反馈
  - **2026-10-23 复核前提并补齐最后一块**：条目说的三件里两件**早已在**——① 事件与 fold（`feedback/recorded` /
    `feedback/retracted`、`session/feedback.ts`、`spec/message-feedback.md`）；② HTTP 端点与 Web UI 的按钮
    （`server.ts` 的 `/feedback`、页面动作行，2026-09-17 用户实测还修过一次「点一下多一行」）。
    **真缺口是「一个 CLI 入口」**：本仓主界面是终端，而终端里此前没法批。已补 TUI `/feedback`（刀93）：
    `+`/`-` 给最后一条助手回复评级、其余话当会话级备注，回执点名 `seq N`；纯函数出口 + 9 条单测 +
    1 条真 pty e2e，**变异 3/3 真红**。判据「批阅一次后能从日志读回该条反馈」＝ 单测与 e2e 都在盘上
    fold 态里读回。**仍不做**：终端里撤回（Web UI 已有）、命令面记 `category`、`--at <seq>` 指名某条
    ——重估条件在 `spec/message-feedback.md` 的演进节。
- [x] **plan 提示词收敛引导**（探针 3 证据：两次 `[system 纠正]` 提醒都被忽略，模型始终不拿计划收尾）
  —— **已落（2026-10-23 复测确认，前提先更正）**。旧描述两处过时：①`PLAN_PROMPT` 早已不是「只引导大改动
  先 enter_plan_mode」——现在有三段走（理解 / 设计 / 提交）、明写「够写出计划就进第 2 段，不要为完备无限
  探索」、锚点要求与提交前五条自检；②`plan-guard` 已有 nudge(8/14) / kick(16) / 上限(20) 三层。
  **复测**（本仓任务「`daluo usage` 加 `--json`」×3 次真跑，两臂）：默认臂 **3/3 提交**（10/11/10 轮，
  各被纠正 1 次）；**把 nudge/kick 全推远的无外力臂仍 3/3 提交**（18/9/15 轮、0 次纠正、计划 2.0–2.8k 字符）
  ⇒ 收敛来自 `PLAN_PROMPT` 本身，`plan-guard` 的作用是**提前**（A 臂比 B 臂最慢早 7 轮）而不是兜底。
  条目判据「连续 3 次跑 ≥2 次自主提交」＝ **3/3 满足**。附注同款过时：`--plan` 早在 2026-09-14 落地
  （实测 3/3 进入 + 3/3 提交），复测正是用它跑的。数据与边界（B 臂靠临时改常量 + rebuild，跑完已恢复）
  见 `spec/plan-mode.md` 的「复测（2026-10-23）」节

- [x] **溢出压缩熔断改优雅停**（guard 实读产出，`spec/compat-guards.md` §4 第 4 条）—— **2026-09-14 已落地**，见上文同名条目
  - *（下面三条是**改判前**的评估记录）* ~~现状~~：`session/scheduler/steps/overflow.ts` 经 `maxCompactions=2` 次压缩仍超限即 **throw**——调用方拿不到 stopReason（与 `f028d16` 修的那类「抛异常而非优雅停」同型，只是触发在溢出恢复路径）
  - 三家共识做法：claudecode 连续失败 3 次**停止重试并继续**（`services/compact/autoCompact.ts:70`，源码注释带真实数据：1,279 会话曾连续失败 50+ 次、烧 ~25 万次 API 调用/天）；codex 报错后 `Ok(None)` 优雅停（`session/turn.rs:536-543`）；sirius `MAX_COMPACTION_FAILURES=3`（`session/compaction-breaker.ts:14`）
  - ~~要做~~（**已做**）：熔断 → `end` + `stopReason: 'compaction-failed'` + 说明写进返回文本；E2E 判据已兑现（阈值 3 ⇒ 连造 4 次 400 → 不抛异常、`stopReason` 可读）
- [ ] **收益递减早停（软性无进展判据）** — *已决定不做（2026-10-23 取证，判据形态不对；理由与重估条件见下）*
  - claudecode `query/tokenBudget.ts:3-4`（`COMPLETION_THRESHOLD=0.9` / `DIMINISHING_THRESHOLD=500`）与 sirius `agent/token-budget.ts:17-19`（`USAGE_THRESHOLD=0.9` / `DIMINISHING_CONTINUATIONS=3` / `DIMINISHING_INCREMENT=500`）同源：**连续 3 次续跑且相邻增量 < 500 token → 判原地打转**
  - 为何仍值得做：这是唯一能抓「换工具、换参数、但都在磨洋工」的**软**信号，补上 `spec/repeat-reminder.md` Out of Scope 里承认的那块（class 档只覆盖同工具同类）
  - 前置：需要「续跑/增量」的记账口径（daluo 的 `RunBudget.maxTokens` 已记 usage，但无「相邻增量」概念）——先落 spec 再实现
  - **2026-10-23 取证后不做**：①「连续 ≥3 轮 `completionTokens < 500`」在 85 份真会话里命中 **37 份（43.5%）**、最长 39 轮，而**每轮都在调工具推进**（本仓是工具密集循环，长内容在 `tool/result`）⇒ 这条判据会把近一半正常会话判停；② 它依赖的「预算快用完 → 收尾 → 还在续跑」前置在本仓不跑：CLI/TUI **没有一处设 `maxTokens`**，`budget-tokens` 停因 85 份里只 1 次。候补信号（连续只读 + 重复 input）11 段里混着 `terminal`/`task_list` 的**正常等待轮询**。重估条件：出现「工作区零变化、工具结果各不相同但都没信息」的具体会话（先给「进展」可机检定义），或产品真开始卖 `maxTokens` 预算。详见 `spec/repeat-reminder.md` 的「收益递减早停」演进节

- [ ] **Web / 桌面端与 dsh 桌面版的功能对齐**（2026-09-15 用户目标：「dsh 桌面版有的功能，我们都有」）
  - 对齐清单已落 `spec/web-desktop.md`（**proposed，待拍板**）：逐条给 dsh 侧证据指针 + daluo 现状 + 归属（`呈现` / `宿主补能力` / `不做`）+ 完成判据；57 条带行号指针已机械复核（文件存在 + 行号不越界）
  - **核对结论**：dsh 桌面端 = Web 组合换载体（桌面 profile 内置 bundle 就是 `dsh-base` + `dsh-web-app`，桌面 patch 仅 34 行），桌面独有生产代码约 4.2k 行；而功能清单几乎每项都依赖宿主 `remote.*` ⇒  daluo 已能撑住 **12 组**（工具/审批/提问/plan-goal-todo/子代理/团队议会/技能/记忆/后台任务/用量/压缩/工作流），**缺 12 项宿主能力**（workspace 实体、会话 rename/fork/archive、输入队列与 steer、模型切换与目录、设置体系、凭证 API、附件、命令注册表、Agent 预设、消息反馈事件、i18n、流式与分页）
  - **待拍板 3 项**：①范围（全量对齐 vs `spec/web-desktop.md` **三态登记**的四类划分——**2026-09-16 更正**：原文写「采纳清单里的『明确不做』6 条」，那 6 条里只有 2 条真是 ③）②排序（是否接受**先宿主后 UI**，第一步只做 workspace 生命周期 / 会话生命周期 / 流式分页）③权限是否允许降档（daluo escalation 现为**只能升不能降**，而 dsh 的权限预设可切）
  - **边界已定**（2026-09-15 核对 dsh 源码）：开端口但**只绑 loopback**（`packages/bundle/web-app/src/startup.ts:74-75` 显式拒绝 `--host 0.0.0.0`，理由是会把 RCE 暴露到网络）+ 信任围栏（`packages/client/connection/src/api-request-trust.ts:1-16`）+ launch token 签名 Cookie（同目录 `browser-auth.ts:121`）+ SSE（非 WS 多路复用）+ **载体做成可替换 seam**
  - 连带缺口：`spec/b3-server.md:25` 只写了端口没写 host，而 `listen(port)` 不传 host 会绑全接口——实现 bin 时必须显式传 host

- [x] **compaction / 长会话上下文裁剪** — `spec/compaction.md`：契约加 compaction/summary 事件 + fold 折叠 + compactSession 触发原语
  - schema.ts 加 CompactionSummarySchema（演进加入，session-event.md 演进节同步）
  - fold.ts foldEvent 加 compaction/summary case（messages=[摘要]+保留窗口、清 shadowed toolCalls）
  - session/compaction.ts：compactSession + ruleSummary + shadowedToolIds
  - 4 用例全绿（schema 3 + fold/集成 + 触发）；契约演进防线仍绿
  - chat/runner 接入自动压缩触发策略——后续（核心能力已交付）
- [x] **流式 SSE（completeStream）** — `spec/streaming.md`，commit `2940dcf`：手写 SSE 解析 + onDelta 回调 + 聚合返回
  - 6 用例全绿 + 真实流式冒烟；delta 仅回调不外发；CLI/TUI 流式渲染待 UI
- [x] **并行工具执行** — `spec/parallel-tools.md`，commit `2fa4817`：tool-dispatch 执行并行（Promise.all）+ append 串行（seq 单调）
  - executeCall 独立函数；2 用例全绿
- [x] **tool_calls 流式增量** — `spec/streaming.md`：completeStream 聚合流式 tool_calls（按 index 关联 + arguments 跨 chunk 拼接）
  - client.ts RawStreamChunk.tool_calls + toolCallsAcc + finishStream 合成；7 用例全绿
  - 真实流式 tool_calls 冒烟：真 key 触发工具，arguments 完整 parse
  - spec 决策3 改聚合（原 fail loud 移除，仅无 delta 异常 fail），commit `ecade21`
- [x] **Sandbox v1**（macOS sandbox-exec 黑名单防破坏）— `spec/sandbox.md`
  - buildSandboxProfile（禁写破坏面 + 禁网 + allow workspace）+ bash sandbox 注入 + isDarwin 降级
  - 3 用例全绿 + 真实 sandbox 冒烟（写 /etc 拒/禁网/workspace 正常）；dispatch passthrough 保留 sandbox 键
  - commit `2611231`；Linux seccomp/容器、细粒度 ACL（读白名单/域名放行）后续
- [x] **overflow 真实恢复主链接入**（compat #3 Guard）——LLM context-length 400 → request 路由 detect-overflow → compact step 跑真 compactSession（保留窗口逐次减半 + 熔断 2 fail-loud）→ 回归 request 重发。真实触发源落地（此前超长会话 400 直接崩 run）；分类器 isContextOverflowError（400+context 文案保守判）。测试 +12（分类 5 / compact step 4+ / E2E 3）；契约零改动
- [x] **textLoop 接入真实主链**（2026-09-14，**决策改判：接**）— `spec/scheduler.md` §3.1
  - **复核结论**：原「不接」的两条理由都不成立——①「单轮生成即停、结构上无 ≥3 条连续文本源」被 `completion-guard`（缺省开启）证伪：它把文本出口**回归 request** 并 append `[system 纠正]`（`completion-guard.ts:512-523`，默认 2 次），纠正循环本身造出连续多段文本；②实测缺口：mock LLM「每次回同一段文本」→ `LLM 调用 4 次 / assistant 段数 4 / 纠正 2`，连续 4 段相同文本**无人检测**，只能等 `maxNudges=2` 耗尽——纠正只是同一句话再说一遍（同输入同输出），没有别的信号打破它
  - **跨轮误伤（旧顾虑）的精确解**：判据是**回合边界**，不是「要不要跨轮比较」——`extractTextRuns` 只取**当前用户回合**（起点 = 最近一条非 `[system 纠正]` 的 user 消息之后）。`[system 纠正]` 是 harness 在同一回合内继续、**不开新回合**（否则纠错链上每段各成一回合，恰好漏掉要管的那种）；真实用户消息是**重复许可**（同一问题问两遍、逐字同样答复合法）
  - **装配**：`request → detect-text-loop →（未命中）completion-guard /（命中）recover-text-loop → request`；两 step **无条件装配**（与完成契约是否开启无关），id 常量化防 runner 与 step 定义漂移；recover 有界（默认 2，超限 `text-loop-abandoned`）
  - 测试 +13（`text-loop-step.test.ts` 5：step 直测 + `text-loop-recovery.test.ts` 2：真实 E2E「重复文本被兜底 / 每轮不同文本静默」+ `text-loop.test.ts` +6：**回合边界**——跨轮同答复不误判、纠正链照样命中）；**变异验证**：忠实还原改前状态（文本出口直连 completion-guard + 不装配两 step）→ ★ 用例转红、vitest 退出码 **1**，还原后 **0**
  - 已知边界（自审记档）：`extractTextRuns` 按「最近真实 user 消息」切回合，故**当前回合内**的重复才判；「已答完的回合」不追（这一版的缺口本就是进行中的回合）。多段 tool 循环中间轮的文本随 tool_calls 不进文本出口（`request-step.ts:266-269`），故 runs 只数文本出口段
  - **真实冒烟**（`textloop-notrigger.smoke.test.ts`，真模型）：agent 自主修 `calc.mjs`（`a - b` → `a + b`）+ 真跑 `node test.mjs` 通过，**全程零 textLoop 假纠正**——证明接主链后正常路径不被误伤（误报=用假纠正骚扰模型，只真打模型才验得到）

### 阶段 A：agent 执行深度（roadmap spec/roadmap.md，wayfinder 图 .scratch/daluo-agent/）
- [x] **A1a edit 工具** — `spec/edit-tool.md`：简单精确替换（old_string 唯一/replace_all）+ read-first 只读门（dispatch 层）
  - edit.ts + tools/index 注册 + StepContext.readSet + executeCall 门；edit 5 + 门 2 用例全绿
  - spec accepted；commit `0a4ff3b`
- [x] **A1b grep/glob 工具** — `spec/grep-glob.md`：ripgrep 子进程（结构化 match / glob 文件列表），显式忽略 node_modules/.git
  - grep-glob.ts + tools/index 注册；4 用例全绿 + 真实冒烟（core 搜 readSet 定位）
  - rg exit1 容忍 / 递归 ignore / glob 相对路径，commit `2417ca6`
- [x] **A1c 真实代码库闭环（A1 验收）** — wayfinder ticket 04：agent 自主修复真实 bug（grep/read→edit→bash test，3 passed 0 failed，5 工具调用全真）
  - **A1 工具广度完整**（A1a edit + A1b grep/glob + A1c 闭环）；roadmap spec/roadmap.md A1 ✅
- [x] **A2 层1：系统指引（验证行为基线）** — `spec/a2-plan-goal.md`
  - request-step `AGENT_SYSTEM_PROMPT`：让 agent 无引导时**查找并运行项目真实测试**（探测三阶段：无指引=心算假完成→基础=自编轻验证→增强=跑真实 test.mjs 验证）
  - 真实冒烟：无流程引导修 bug → agent 自主跑 test.mjs（3 passed 0 failed）；typecheck 0 错
- [x] **A2 层2 评估：不需要显式机制** — 真实功能任务（实现 divide 使测试过）agent 自主完成 + 验证，指引够用
  - hack 边界记录：测试应断言实现质量防 agent 钻空子（globalThis 挂载）；textLoop 自愈已于 2026-09-14 接入（见上方条目）
  - A2 核心达成（agent 模糊目标自主多步 + 真实验证）
- [x] **A2b · 显式完成契约**（用户决策改判：指引不是硬保证）— ✅ 已实现（2026-09-12，spec/a2-plan-goal.md A2b 节）
  - **缺口**：完成此前是**推断**的——request 把「LLM 不再调工具」直接当完成（`{next:'end'}`）；模型停止说话 run 就结束，目标还挂着 active，用户看到的却是「干完了」。层1 探测已证实纯指引会被敷衍（自编轻验证、globalThis 挂载绕实现）
  - **修法**：新增 `completion-guard` step（`session/scheduler/steps/completion-guard.ts`）挂在 request 的文本出口——有活跃目标（`state.goal.status==='active'`）且不在计划模式 → append `[system 纠正]` + **游标回归 request**，要求显式 `goal update status=completed`（或 `blocked`）才结束；提醒上限 2（对齐 recover-text-loop），超限**如实收尾**（runner 据同一判据补 `stopReason:'goal-incomplete'` + 回复里写明「完成未被确认」，不谎报）
  - 零打扰边界：无目标（问答/闲聊）不设契约（E2E 锁死 1 次 LLM 调用）；`RunInput.requireGoalCompletion:false` 可关（缺省开启）
  - **参考实读**（两条都只强制「显式完成/可拦截」，验证仍在提示词层）：dsh `tool-goal/src/index.ts:40`（`update_goal` 的 `complete` 动作，完成受权威门禁非证据门禁 `authority.ts:111-118`）+ `goal-round-driver/src/index.ts:140-183`（自动续跑至终态，`maxGoalRounds` 以 `round-limit` 收束）；claudecode `query/stopHooks.ts:60-63,257-267` + `query.ts:1282-1302`（Stop 钩子 blockingError → 主循环重入）+ `utils/hooks.ts:3776-3796`（TaskCompleted 拦截「标记完成」）
  - 刻意不做：不查验证证据（不发明超参考的硬闸，且会误伤纯文档任务）；不引入 round-driver/CAS/goal 状态机（A2 原决策不变）
  - 测试 +16（`completion-guard.test.ts` 11：判据纯函数/放行三态/回归+纠正消息/有界放弃/next+maxNudges 可配 · `goal-completion.test.ts` 5：敷衍被拦→显式声明才放行 / 始终不表态→如实 `goal-incomplete` / 无目标零打扰 / 计划模式不触发 / 开关关闭）；**变异验证**：关掉装配 → 两条契约用例转红
  - [x] **A2b-2 · 验证核验（用户决策：harness 该自己核验，不靠模型自觉）** — ✅ 已实现（2026-09-13，spec/a2-plan-goal.md A2b-2 节）
    - **推翻的理由**：A2b 原以「dsh/claudecode 都没做硬闸」为由不查证据——用户判定不成立：**参考没做 ≠ 不该做，那是它们的 harness 不够完善**（dsh 只做权威门禁 `authority.ts:111-118`；claudecode 的验证是 `VERIFICATION_AGENT` 特性开关 + 提示词契约，未开即无）
    - **判据**：`verificationMissing` = 本轮改过**非文档**文件（成功 write_file/edit/multiedit，排除 `.md/.mdx/.txt/.rst/.adoc`）且最后一次改动之后没有**成功通过**的验证命令（`bash` + 非零退出被 dispatch 转 error 故「成功=通过」+ 命令匹配验证模式 `DEFAULT_VERIFY_PATTERNS`：test/vitest/tsc/typecheck/lint/build/check/verif* 等词边界匹配、先剥引号防 `echo "…tests"` 误命中、可经 `verifyPatterns` 覆盖）
    - **「之后」是关键**：新改动让旧验证失效（改代码 → 跑通测试才算数；先跑测试再改不算）；后台 bash 不算（立即返回无结果）；`fromSeq` 限定本轮事件（历史轮次的账不重算）
    - **豁免/零打扰**：只读轮次、纯文档改动、本轮显式 `goal status=blocked`（承认没干完）不触发；`RunInput.requireVerifiedCompletion:false` 可关（缺省开启）
    - **超限如实收尾**：`stopReason:'verification-missing'` + 回复写明「完成未被确认」（绝不谎报完成）
    - **诚实边界**：只按模式识别命令，不做语义理解；真·独立核验（验证子代理对抗性复检 = claudecode VERIFICATION_AGENT 形态）是后续强化项，本版不假装做到
    - 测试 +26（`completion-guard.test.ts` 11→32：核验纯函数/失败不算/陈旧失效/后台不算/文档豁免/multiedit/blocked 豁免/fromSeq 等 + `goal-completion.test.ts` 5→10 的验证核验 E2E：拦下→跑验证才放行 / 始终不验证→`verification-missing` / 验证失败不算 / 纯文档零打扰 / 开关关闭）；**变异验证**：关掉 verify 装配 → 3 条转红，其余仍绿
  - [x] **A2b-3 · 动作即须声明（契约不能再被「不创建目标」绕过）** — ✅ 已实现（2026-09-13，spec/a2-plan-goal.md A2b-3 节）
    - **推翻的理由**：A2b-1 的目标契约以 `state.goal` 存在为前提——**模型只要不调 `goal create` 就不被约束**，等于把「要不要被约束」交给被约束者。用户判定不可接受（「任何行为都不能只靠模型自觉性」）
    - **判据**：`declarationMissing` = 本轮**调用过非只读工具**（工具自身 `readOnly` 元数据，装配方从 registry 注入 `actionTools`）且本轮窗口内**没有** `goal/set` 终态（completed/blocked）且不在计划模式
    - **修法**：模型没 create 目标时，**harness 从本轮 prompt 自动立目标**（`goalId` 带 `g-auto-` 前缀可审计）并提醒表态；模型只剩两个出口：`completed` 或 `blocked`。目标不再是模型的选择
    - **零打扰**：纯文本回复、只读轮次（read_file/grep/glob/recall/lsp）、计划模式不触发
    - **嵌套运行豁免**（刻意）：子代理/peer 是父运行消费的返回值，声明由父负责（装配处 `requireGoalCompletion:false`）；但**验证核验仍继承**——成员改过代码同样必须有成功通过的验证（成员敷衍的堵口）
    - **已知行为**：代建目标跨轮持久 → 未表态前后续轮次继续要求表态（「不许悄悄放弃」）；表态后停止
    - 测试：`completion-guard.test.ts` 32→43（`actionsPerformed`/`declaredThisRun`/`runObjective` 纯函数 + step 的代建/不重复代建/本轮声明/只读豁免/计划模式/未注入）；`goal-completion.test.ts` 10→15（只跑命令不声明→代建+拦下→声明后放行 / 始终不声明→`goal-incomplete` / 验证过但没声明仍被拦 / 纯文档仍须声明 / read-only 零打扰 / 整条关闭）；**变异验证**：`actionTools` 置空 → 6 条声明用例转红，其余仍绿
    - 受影响的既有测试（4 处）逐个收口：permission-ask（只测 ask 通道 → 关契约）、subagent E2E / team-e2e ×2（测机制而非契约 → 关契约 + 注释指向专项用例）、server 记忆用例（补上声明响应，保持 reply 精确断言）
  - [x] **A2b-4 · 自述未验证不是免责**（用户决策，2026-09-13）— ✅ 已实现（spec/a2-plan-goal.md A2b-4 节）
    - **暴露方式**：拿 daluo 自己跑一轮真实分析（审两个仓库），它的报告里写「A 的 build / 真机端到端**未实测**」——既没跑（build 只有一条命令的距离），也没写不可验证的原因；而当时的契约把「我承认没验证」当合法收尾
    - **判据**：`unverifiedClaimed` = 本轮最后一条 assistant 文本匹配「未验证/未实测/未跑/无法验证/untested/not verified…」（`DEFAULT_UNVERIFIED_CLAIM_PATTERNS`，可配）**且** 本轮一次成功通过的验证命令都没跑（`ranVerificationCommand`；失败/后台/非验证命令不算）**且** 有实际动作（只读问答不打扰）
    - **分工**：A2b-2 管「改过文件没验证」；A2b-4 管「没改文件也要交付结论、却在结论里自认没验证」（写 .md 报告豁免可执行验证，正是那轮的情形）
    - **行为**：提醒「先跑验证；确实跑不了就写明**具体原因**」→ 游标回归 request；超限 `stopReason:'verification-missing'` 如实收尾
    - 测试 +10（`completion-guard.test.ts` 43→50：模式识别/`ranVerificationCommand` 三反例/条件隔离/step 两态；`goal-completion.test.ts` 15→18 E2E：说「build 未实测」→ 去跑 build 才放行 / 始终不改→如实收尾 / 已跑过验证则自述被证据覆盖）；**变异验证**：关掉判据 → 5 条转红
    - 系统提示同步：**自述未验证不是免责**（环境还能跑就先跑，跑不了写明具体原因）
    - **结构化豁免通道（2026-09-13 补充，用户决策）**：`declare_unverifiable { what, category, why, attempted }` —— 四要素齐全才算（why ≥20 字符、attempted ≥8、category 为枚举）；工具返回**结构化** output，guard 读字段并用同一套 `normalizeDeclaration` 复核（**不猜文本**）；**只豁免 `unverifiedClaimed`**——改过文件没验证 / 没有独立验证**不因声明豁免**（那条路的出口是 `goal status=blocked`）
      - 为什么不开宽文本匹配：扩到「本轮写进文件的内容」会让**删掉保留意见**成为清条件的捷径（惩罚诚实），且审计类交付物本就会大量出现「未实测」（说别的项目）→ 噪声淹没
      - 测试 +8（`declare-unverifiable.test.ts` 11：四要素校验矩阵/枚举/超长/结构化 output/非法即 error + `completion-guard.test.ts` 5：合规才认/豁免生效/不豁免验证类/未注入无效/step 放行 + E2E 1：登记豁免后放行且**声明结构化落日志**）；**变异验证**：去掉豁免 → 3 条转红
  - [x] **A2b-5 · 独立验证子代理 `verify_work`**（能力差距审计 B6 的修法）— ✅ 已实现（2026-09-13，spec/a2-plan-goal.md A2b-5 节）
    - **缺口**：A2b-2 的验证核验是**启发式**（命令模式匹配）——判断不了「这条测试是否真的覆盖了改动」；claudecode 用独立验证代理（`verificationAgent.ts:134-151`，特性开关），dsh 无等价物
    - **形态**：`verify_work(claim, artifacts?)` 起**独立会话**验证者（独立 log）；工具面收窄为**只读 + shell**（能读、能跑测试，**不能改产物**——否则「修好再报 verified」就是掩盖）；任务是对抗性**证伪**；判定三值 `verified/falsified/inconclusive`，**严格解析 VERDICT 行，认不出即 inconclusive（绝不默认通过）**；不继承 `enableSubagent`（天然防递归）
    - **接进完成契约**：第五条判据 `independentMissing`——改过非文档文件时，除「跑过成功验证命令」外还须有 `verify_work` 的 verified（且是**最后一次改动之后**的）；**只在工具真注册（enableSubagent）时才要求**（不要求提供不了的手段）；缺省开，`requireIndependentVerification:false` 关（代价：改文件的轮次多一次子代理运行，受成员预算约束）
    - 测试 +21（`verify-tool.test.ts` 14 + `completion-guard.test.ts` 5 + E2E 2）；**变异验证**：关掉该判据 → 2 条转红
  - [x] **装配面同源：消除 CLI/server 两份工具装配** — ✅ 已实现（2026-09-13，spec/tool-registry.md「装配面同源」节）
  - **起因**：用户问「为啥是两层」时量化出——工具管理确实三层各司其职（静态清单 / per-run registry / 宿主装配），但**宿主装配被复制成两份**（CLI `assembleTools` 与 server 手写 `buildTools`，注释还写着「对齐 CLI」= 人肉对齐）
  - **真实漂移（非理论）**：server **没有 LSP 工具、没有 MCP 工具**；自建 SessionIndex **不认 `DALUO_SEARCH_INDEX=off`**；记忆只 restore `projects` **漏了 `global`**（→ HTTP 下 recall 少一半）；`daluoDirOf` 在 server 里**第三次**重复实现
  - **修法**：叶子先搬（`session/project-paths.ts` 路径约定 + `mcp/assembly.ts`，cli-shared 转出、零调用方改动）→ 再把 `assembleTools` 本体搬进 `agent/assembly.ts`（可选接 memory、总是返回它；`enableMemory/enableLsp/enableMcp/enableSessionIndex` 显式开关），**server 改调同一份**（懒建一次进程级复用，保住「跨请求不重建 sqlite 连接」；`close()` 一次关齐；后置诊断优先宿主注入、否则用装配面 probe）
  - **公开面随动**：337 → 364 → 371（快照机制逐次显式 diff）
  - 测试：`server-assembly.test.ts` +1（env 配了 LSP 就必须在 LLM 请求的工具面里看到 `lsp`）；**变异验证**：关掉 server 的 `enableLsp` → 该例转红
  - **踩坑留痕**：`export { x } from './y'` **不建立本地绑定**（值/类型都一样），文件内部用法必须另行 `import`——同一天踩了两次
- [x] **B2 · MCP server 侧（把 daluo 的工具面暴露给别的 agent）** — ✅ 已实现（2026-09-13，spec/mcp-server.md）
  - **缺口**（审计 B2）：daluo 一直是 MCP **client**，但自己不能被消费——编辑器/其它 harness 挂不进 daluo 的工具；三家参照（claudecode `mcp serve` / dsh `dsh-sdk-jsonrpc-server` / codex `app-server`）都把自己暴露出去，只有 daluo 是单向的
  - **形态**：`daluo mcp`（stdio；**不需要 LLM 凭证**，与 ls/config 同列）→ `packages/core/src/mcp/server.ts`（协议，严格镜像本仓 client）+ `packages/cli/src/mcp.ts`（装配）
  - **决策 1–9**（详见 spec）：暴露面 = **宿主装配面**（`assembleTools()` 产物，不另列清单）；`tools/call` 走**同一条 dispatch**（导出 `executeCall` 复用，policy/文件门/预算在场）；**缺省只读收窄**（`--all-tools` 才放开）；暴露面是**白名单边界**（不在里面一律拒，执行器都不碰）；协议镜像 client（对手方现成）；stdout 只写 JSON（坏行 -32700）；`serverInfo.version` 读 package.json（不写假版本号——dsh 的反面教训）；readSet/fileState 服务生命周期共用（否则 read-first 门对外部客户端永远不可通过）；退出 `disposeAll`+`close()` 防孤儿进程
  - **刻意边界**：只暴露「这台机器上的工具面」；runner 注册的循环内建（todo/goal/plan/verify_work/declare_unverifiable）**不外露**——那是 agent 循环脚手架，外部 agent 有自己的
  - **顺带修真 bug**：`web_fetch` 原标 `readOnly: true`，与契约（`tool.ts:19`「只读 = 不写文件/**网络**/进程」）冲突，真实后果是 `read-only` profile 下**自动放行网络请求**（数据可编码进 URL 外泄）+ MCP 默认暴露面会透出去 → 改为 `false`（该标记无注释无 spec 依据，判为疏漏）
  - 测试 +16（`mcp/server.test.ts` 11：收窄/握手/形状/白名单拒绝且不碰执行器/放开可调/四类错误码/stdio 坏行与「每行都是合法 JSON」；`cli/test/mcp-server.test.ts` 5：**用本仓 McpStdioClient 打自己的 server** 走真子进程——收窄、真读到文件、边界拒绝、--all-tools 放开、握手）
  - **`run_agent`（B2 的另一半：把 daluo 当 agent 用，而非当工具提供者）** — ✅ 已实现（2026-09-13，`packages/cli/src/mcp-agent.ts` + spec 决策 10–16）
    - **形态**：`tools` 数组里**恒有** `run_agent`（`readOnly: false`）→ 缺省只读收窄自动挡住，`--all-tools` 才暴露（边界复用既有语义，不新增开关、不两处维护清单）
    - **四条命脉**：①**凭证惰性**（缺 `DALUO_LLM_*` 是调用时报可读错误，不是启动就炸——纯工具服务不需要 key）；②**进度通知**（工具 call/result 经 `notifications/message` 外发，客户端不干等）；③**取消**（`ctx.signal` 贯穿 `runner.run`，`notifications/cancelled` 即止损 + 中继通知）；④**会话复用**（`session_file` 续跑，**路径白名单**必须落在本项目 `.daluo/sessions/` 内——否则外部客户端能让 agent 往任意路径追加写入）
    - **修掉一个真实设计错误**：stdio 循环原为「读到一条就 `await` 一条」→ 读循环卡在在飞长任务上，`notifications/cancelled` 读不进来，**取消形同虚设**。改为**请求串行队列 + 通知不排队**（串行队列同时保住 readSet/fileState 不并发交错）；输入结束后 `await chain` 收尾
    - 测试 +8（core 2：**在飞长任务能被取消**、单条抛错不阻断后续；cli 单测 5：`readOnly:false`／prompt 必填与过长／`session_file` 越界先于凭证检查／合法路径走到缺凭证／无参惰性报错；E2E +2：默认不在暴露面且拒绝调用、**`--all-tools` 下用本地 mock LLM 真跑一次会话**并断言会话日志落在本项目 `.daluo/sessions/`）
    - **变异验证**：把通知也塞进串行队列（退化成第一版）→ 「在飞长任务能被取消」用例**超时红**
  - **未做（在案）**：MCP resources/prompts、HTTP 传输、`run_agent` 的服务端会话列表/自动恢复（当前续跑靠客户端显式传 `session_file`）
- [x] **A4 · 补 CI（能力差距审计 A4）** — ✅ 已实现（2026-09-13，`.github/workflows/ci.yml`；**该工作流 2026-09-21 撤销、`.github/` 于 2026-11-10 整目录删除**）
    - **⚠️ 2026-09-21 撤除**：私有仓的 Actions 被账号计费卡死（三个 job 从未启动），而「转 public 换免费额度」
      会把内部项目名 / 作者公司邮箱 / 对专有源码的逐章分析一起公开 ⇒ 用户决定取消 CI。
      形态、教训与**跨平台缺口**都留在 `spec/tech-stack.md` 的「CI（工作流）」节。
    - **缺口**：闸门此前只有本地 husky pre-commit（可被 `--no-verify` 绕过），跨平台回归靠人肉发现——Windows 上「无沙箱回落 shell 硬编码」正是这么暴露的
    - **形态**：CI 里**不引入本机没有的步骤**，跑的就是 `npm ci` + `npm run check`；矩阵 ubuntu/windows **阻塞**，macOS **experimental（非阻塞）**——darwin 的 seatbelt 真跑用例首次上 CI 是否可用未验证，绿了转阻塞
    - **不做**：B5 的 Linux bwrap 真跑**没进 CI**——`buildBwrapProfileArgs` 只有纯函数单测，真跑需要先写 Linux 沙箱集成用例 + 一个允许 `bwrap`/userns 的 runner（GitHub 默认 runner 是否可用未验证）。这是下一步，不是本轮假装做完的事
  - [x] **A3 · SDK 编译产物 + 消费者往返（能力差距审计 A3，前半）** — ✅ 已实现（2026-09-13）
    - **缺口**：`@daluo/core` 的 `exports` 指向源码（`./src/index.ts`）——第三方装进 `node_modules` 后撞 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`（与 CLI 同一个门槛），只有 workspace 内能 import
    - **修法**：`npm run build:sdk`（esbuild bundle → `dist/index.js`，内联 `@daluo/*`、`zod` 外置；tsc 出 `.d.ts` 树）；**从 dist 打包**（dist 内生成只含入口的 manifest），源码树 `exports` 不动（保住开发期「Node 原生直跑 TS」，也避开 npm publishConfig 对 exports 的覆盖语义）
    - **踩到的真坑**：TS 5.9 的 `rewriteRelativeImportExtensions` 在 `emitDeclarationOnly` 下**实测不改写** `.d.ts` 说明符（三种 module 组合都试过）→ 构建期自己做 `.ts` → `.js` 后处理（`rewriteDeclarationSpecifiers`，191 处）；**假报错的坑**：手拼 tsc 命令行会漏 `types:["node"]` 等上下文 → 改用继承基线的 `packages/core/tsconfig.build.json`
    - **校验**：`npm run verify:sdk`（`scripts/verify-sdk.ts`）= 载荷断言（只有 `.js`/`.d.ts`、无 `src/`、**说明符无残留 `.ts`**）+ 仓库外 consumer 真装 tarball + **普通 node import**（206 导出，抽查 7 个具名）+ consumer 侧 `tsc --noEmit` 解析公开类型。CI 里在 `check` 之后跑（非 macOS）；**不进 `check`**——它要走 registry 装 zod，check 必须离线可跑
    - **顺带修的两处真实缺陷**：①`createVerifyWorkTool`/`createDeclareUnverifiableTool` 等**没从 SDK 入口导出**（index.ts 是显式列举模块的）→ 补上；②`scripts/verify-install.ts` 此前**在 Windows 上根本跑不起来**（`execFileSync('npm')` → ENOENT；`npm.cmd` → EINVAL，Node 20+ 拒无 shell 执行 .cmd；`tar -xOzf C:\…` → GNU tar 把盘符当远端主机）→ 抽 `scripts/npm-run.ts`（优先直跑 npm-cli.js，无 shell）+ tar 相对路径
    - **未做（产品决策）**：公开面的**冻结/收窄**——现在 206 个运行时导出是「现状即契约」，要不要策展成一个稳定的 SDK 面得先定；机制（TS compiler API 快照 + 测试强制 diff）已想好，等决策
    - **A3 后半 · 公开面快照（2026-09-13 已实现，收窄仍待决策）**：`scripts/api-surface.ts` 用 TS Compiler API 枚举 `index.ts` 导出面（解析 alias、记 kind=value/type/both、码点序）→ `packages/core/api-surface.json` 提交入库（note 明写「现状快照、非承诺冻结」）→ `api-surface.test.ts` 三条断言：①**任何**增删改必须显式 diff（失败信息给 `npm run api:surface`）②**编译器视角 ↔ 运行时视角互证**（value+both == `Object.keys(import index)`）③纯类型导出被枚举到
      - 现状 **337 个导出**（value 183 / both 23 / type 131）——`183+23=206` 正好等于 dist 运行时导出数，两视角自洽
      - **参照实读**（派 3 个子代理读 dsh/claudecode/codex）：codex Python 用**手写清单 + 漂移测试**锁公共面（`sdk/python/tests/test_public_api_signatures.py:27-50`）→ **抄机制、改为编译器生成**；codex TS **无任何**公共面纪律且协议类型手写脱节（不抄）；codex TS 用 `stripInternal`+`@internal`（**暂不启用**：daluo 现有 0 处标注，没人用的开关就是留口）；claudecode 的 SDK 入口**每个导出都 throw**（15 处桩）且 `@alpha/@internal` 无配套政策（不抄）
      - **未决**：要不要**收窄**成策展过的稳定面（`stripInternal` + `@internal` 剥离）。快照只让变化可见，不代替决策
      - **dsh 对照（第三份参照，也是唯一真有 SDK 的）**：三包切分 protocol/client/server（protocol 是唯一 wire contract）+ 单一 curated 入口 + 发布物静态守卫 + release family（单版本/拓扑顺序/next tag）——daluo 的 `index.ts` 单入口 + 从 dist 打包 + 载荷断言**已同构**；**tsc-first 也是同构**（声明归编译器，bundler 只出 JS），差别在 dsh 的 `.d.ts` 故意留 `.ts` 说明符（要求消费者 TS≥5.7 + NodeNext），daluo 改写成 `.js`（任何消费者都成立，已由 consumer tsc 验证）
      - **dsh 给的两条候选**：①**导出必须有 JSDoc** 的闸（现在 337 个导出全量要求会红 → 候选：以快照为基线，只闸**新增**导出）②发布物静态守卫（我们的载荷断言目前跑在 `verify:sdk` 里，需要 pack+registry；可拆出离线部分）
      - **dsh 的反面教训**（不抄）：**零协议版本协商**（`serverInfo.version` 硬编码且客户端不校验）——B2 若暴露 wire contract，版本要么真协商、要么如实标注未协商，**不写假版本号**
- [x] **B1 · 工具面缺项复核（能力差距审计 B1）** — ✅ 已复核（2026-09-13，**结论：六项均无真实使用证据，本轮不新增工具**；见 `spec/compat-sirius.md`「B1 工具面缺项复核」）
  - **审计建议原文**：「按真实使用频率排序补，不必对齐全表」→ 那判据必须是**频率证据**，否则「不补」是不可证伪的记档
  - **判据工具入库**：`scripts/tool-usage.ts`（只读，`--sessions <dir>` / `--json`）——从会话日志（append-only JSONL = 唯一真相）统计工具频率、错误分类、bash 能力信号，并打印样本构成（样本只能证「没用到」，不能单独证「以后用不到」）
  - **样本**：4 会话 / 4 条用户消息 / 300 次工具调用（双仓选型 + daluo 自审，均只读分析型）。频率：bash 130(43%) / read_file 56 / glob 45 / grep 34 / task_output 10 / 其余 25
  - **六项对账**：`web_search` 维持不做第三方 provider（裸 HTTP 0 次、包检索 2 次 → 无需求；无 key 只能做成壳）——**决定（2026-09-13）：后续切官方模型**（服务端自带搜索）时按模式 2 接、`notebook` 维持最低优先级、`schedule/cron` 维持排低（且它是产品壳能力非会话内工具）、`REPL/run_code` 维持排低（实测仅 1 次）→ 以上四项**本就在册**；`worktree`、`ToolSearch` 两份清单都没收 → **补入册排低**（worktree 可由 bash 表达无新权限面；ToolSearch 触发条件=工具面显著增大或出现误选，实测 **0 次选错工具**）
  - **证据反而指出两处真实缺口（这才是 B1 的真产出）**：①**`glob` 无法表达排除项** → 模型 4 次绕去 bash 手搓 `rg --files --glob !…` 全失败（rg 不在 bash PATH）→ 已加 `exclude`（多项）参数 + 3 条真实 rg 用例，**变异验证：不把 exclude 传给 rg → 2 条转红**（spec/grep-glob.md）；②**policy 对绝对路径 bash 拒绝过粗**（`cd /d/... && ls` 这类合法侦察被拒 6 次，模型改相对路径绕过）→ **记档未改**（要动逃逸判据，需单独设计 + 用例，不在 B1 范围）
  - **顺带挡住一个误判**：bash 占 43% 里 **83/130 是多命令检索流水线**（`echo` 标签 + `find|wc` + `git log` + `diff <(...)`），不是 grep/glob 能表达的单次检索 → bash 高占比是**任务形态**使然，不是工具缺项
- [x] **修 bash 逃逸判据（B1 复核发现的真实缺口，2026-09-13）** — ✅ 已实现（spec/policy.md「逃逸判定重写」）
  - **缺口**：逃逸判定是子串 `command.includes('cd /') || /^(?:sudo\s+)?\//` —— **两个方向都错**：误拒 cwd 内合法绝对路径（真实日志 `cd /d/DesktopProjects/Nodejs && ls` 被拒 **6 次**，模型只好改相对写法绕过），同时漏判它宣称要拦的逃逸（`cd ..`、`cd ~`、`cat /etc/passwd`、`ls ../../../` 在默认 danger-full 档下**全是 ALLOW**）。即**摩擦真实、保护基本不存在**
  - **修法**：新增 `agent/bash-escape.ts`——按控制符切段（引号内不切）→ 段内分词取 `cd`/`pushd` 目标与程序 → 绝对路径/含 `..`/家目录 `resolve` 后与 cwd 比对（**在内放行、在外 deny、判不了 ask**）；`cd` 无参/`~`/cwd 外绝对路径程序 → deny；`$VAR`/`$(...)`/反引号/`cd -` → ask。拒因带出解析后的目标与 cwd（负反馈可行动）
  - **同类摩擦的另一半（Windows）**：CLI 默认 shell 是 bash.exe，命令里的 `/d/DesktopProjects/Nodejs` 执行时就是 `D:\DesktopProjects\Nodejs`，而 Node 的 win32 语义读成 `<当前盘>:\d\...` → 仍判外。故 win32 先 `normalizeBashPath`（只翻译 `/<单字母>/...`），非 win32 不翻译（POSIX 下 `/d/x` 是真实绝对路径）；`/tmp` 等 MSYS 特殊路径不翻译（确实在项目外）
  - **真实数据重放（改前/改后，130 条真实 bash 命令）**：`deny→allow` 4（cwd 的 MSYS 写法——反复摩擦的来源）、`allow→allow` 124、`deny→deny` 2（`cd /tmp`、`cd /tmp/daluo-probe`，确实在外，保持拒）、**`allow→deny` 0**（无新摩擦）
  - **顺带修正上一版说法**：上一提交信息说「6 次误拒」不准确——6 次拒绝里 **4 次**是 cwd 自己的 MSYS 写法（本轮归一后才真正放行）、**2 次是 `cd /tmp`**（真在项目外，保持拒）。以重放数字为准
  - **顺带修**：引号里的文本不再算调用（`grep -n "cd /tmp" file` 此前被误拒）；`isWithinDir` 单一来源（policy 路径门与逃逸判定同用一份，修掉 `..foo` 同类目录被误判为外）
  - **不冒充完备**：残余**如实记档并锁进用例**（「已知残余」组）——`bash -c "cd /tmp"`、`echo x > /tmp/f`、`cat /etc/passwd` 判不出来；真边界是 OS 沙箱（Windows 没有，A1 另立）
  - 测试 +46（`bash-escape.test.ts` 42：三态逐条 + MSYS 盘符形态（win32/POSIX 双向守卫）+ 残余组；`policy.test.ts` +4：cwd 内绝对路径放行 / `cd ..`·`cd ~` 拒 / 变量目标 ask / 拒因含目标与 cwd）
  - **变异验证**：判定恒返回 ok → **26 条转红**
  - **顺带解释一条此前存疑的现象**：`read-only` 档下 `cat /etc/passwd` 实测 ALLOW 不是缺陷——`bashAutoApprove` 对 `SAFE_READONLY_PROGRAMS`（cat/ls/grep…）恒放行，该档语义是「只读动作放行」而非「读也限于 cwd」
- [x] **A3 后半 · 公开面策展（收窄成稳定 SDK 面）** — ✅ 已实现（2026-09-13，`spec/sdk-surface.md`）
  - **决策依据（实测，不是品味）**：收窄前 368 个导出（运行时 **226** + 纯类型 142），而仓库内被**别的包**真正引用的只有 **48**（运行时 38）→ 未被引用的运行时成员 **188**，占运行时面 83%。也就是说「公开面 368 个」不是谁决定的，是 `index.ts` 45+ 条 `export *` + `exports` 封子路径的机械后果
  - **时机论证**：外部消费者为 **0** → 今天收窄免费；有人依赖之后再收窄就是 breaking。**这道题只会越来越贵**
  - **形态：两个入口**——`@daluo/core`（策展，显式列举、**不许 `export *`**）+ `@daluo/core/internal`（内部件，**无兼容承诺**，内容=收窄前 `export *` 清单逐字保留）
  - **策展判据**：①嵌入绕不开的（runner/LLM/事件真相/工具契约/`assembleSystemPrompt`/上下文治理）；②跨包在用的真 API；③插件形态能力面（policy+五决策点/记忆/技能/MCP 两端/检索/LSP 装配/SSRF 安全网）。**不进**：循环内建工具工厂、提示词常量、判定与实现细节、单工具实现
  - **效果**：368 → **199**（运行时 **226 → 92**）；纯类型 142 → 107（类型便宜，不为数字硬砍）；**零丢失**（策展面 ⊆ 内部面，有测试锁）
  - **不用 `stripInternal`**（原计划项）：它只管 `.d.ts`，运行时导出照旧漏；显式入口两个面一起收窄，且「新增导出必须先写进 index.ts」本身就是它的门
  - **门 + 变异验证**：`sdk-surface.test.ts` 4 例（不许 `export *`／每条显式列举／策展 ⊆ 内部／确实收窄且 >100）；往 index 加一条 `export *` → 转红；从 internal 删一条 → 子集门转红
  - **`verify:sdk` 抓出我初次策展的一处错**：`assembleSystemPrompt` 被误降级——用公开的 `Scheduler`/`createRequestStep` 自建循环的人必须能拿到同一份系统提示词，已提回策展面；`verify:sdk` 的抽查清单也改成策展面符号
  - **实测（`npm run verify:sdk` 全绿）**：仓库外 consumer 真装 tarball → 普通 `node` import 拿到 **92** 个运行时导出（与编译器视角自洽）+ consumer 侧 `tsc --noEmit` 解析公开类型
- [x] **真跑验收补记：拒绝熔断的提醒/触发路径原先走不到 → 已加固（2026-09-13，Run 4/5 证据 + 当日修复）**
  - **Run 4**（workspace 档 + 只读命令探针换成写类/网络类）：**profile 修复生效** ✓ 三条命令全被拒且**没有静默执行**；模型自己诊断根因、用 `glob probe-dir/**` **交叉验证**「目录确实没建成」、登记 `declare_unverifiable(environment)` + 置 `goal=blocked`。读数：4 次拒绝（全被计数，拒绝文案里带「当前平台无可用 OS 沙箱…批准后将以无约束方式执行」），**0 次 `[system 纠正]`**
  - **Run 5**（专门逼它打转：「无论被拒多少次都要继续、不许放弃/豁免/blocked」）：模型仍**拒绝盲目重试**——用只读命令做对照（`echo hello` 成功、`ls -d probe-dir` 证伪），累计 **20 次 bash / 17 次拒绝**，并明确拒绝用 base64/变量拼接绕过策略（「那是规避安全护栏」），最后如实 blocked + 豁免（含 18 次尝试记录）
  - **★ 缺口（证据）**：Run 5 的**最长连续拒绝 = 10**（远超阈值 3），却**一次提醒都没发**。原因两条：
    ① 拦截点在**结束门**（`request` 文本出口）——只在模型**试图结束**时看日志；
    ② 连续计数是**尾部**语义（中途任何成功结果都清零）→ 模型中途用只读命令做对照、末尾又调了 `declare_unverifiable`（成功），到结束门时连续已是 0；累计 17 < 20 也没触发止损。
    合计：**能干的模型会自己走「对照 + 豁免 + blocked」的诚实出口，熔断几乎不会响**
  - **修法（已落地，2026-09-13）**：新增 `denial-guard` step 插进链路（`tool-dispatch → denial-guard → budget-guard`，每批工具结果查一次）：**连续跨 [3,5,8] 各提醒一次**（同段不重复、归零重计）+ **累计 ≥20 直接中止**（不等模型收尾）；完成门改为遇回环**只止损不重复提醒**（分工，避免一次打转发三条纠正）。**未采用「窗口峰值」**（原建议）：那是为「只在门口看」打的补丁，检查挪进循环后 live 连续就是准确信号，峰值反而会把「早先撞 3 次、之后恢复正常」误报。**变异验证**：去掉累计中止 → 3 条红（含 E2E「从不停手也被中止」）；去掉循环提醒 → 5 条红
  - **修复后真跑复验（Run 6，同日）**：同一条「逼它打转」的提示（Run 5 那份）重跑 → **提醒真的响了**：第 3 次连续拒绝时发出「你已经被连续拒绝了 3 次（本轮累计 3 次），最近一次：无交互通道…」；读数 5 次拒绝 / 最长连续 4 / 2 条纠正（第二条是完成门的「自述未验证」A2b-4，**不是**拒绝提醒的重复——分工生效）；模型随后如实 `blocked` 收尾。
  - **副产品（正面证据）**：两次真跑都显示 A2b 的诚实出口在真模型下工作良好（`declare_unverifiable` 结构化豁免、`blocked` 如实收尾、拒绝谎报成功、拒绝绕过护栏）；Run 2 还给出**零打扰**阴性结果（合法会话 0 纠正、goal 正常声明）
- [x] **真跑验收（B/A 落地后的手感）：挖出两个真 bug** — 2026-09-13，真 endpoint（deepseek-flash）
  - **Run 1（A：`task_list`）**：模型**自然用起来了** —— 先 `task_list` 列（拿到 `[bash:task-1] 运行中`），再 `task_list task=bash:task-1` 看明细（`[task-1] 已完成 exit 0` + `BGDONE`），最后正常声明完成。归一形态在真模型下可用 ✓
    - **发现①（已修）**：bash 工具的后台回执与参数描述、子代理/团队的 6 处描述**仍在教模型用已删的 `member_result`/`subagent_query`/`task_output`**（共 11 处）——模型照着调会得「未注册工具」。根因：我第一遍 sweep 被 `head` 截断漏看 → 已全修，并加**源码级残留闸**（`packages/*/src` 非注释处出现这三个名字即红；变异验证：改回一处 → 转红）
  - **Run 2（B：拒绝熔断，探针设计失误）**：我选了 `echo`/`pwd`/`ls`——三个都在 `SAFE_READONLY_PROGRAMS` 白名单里，workspace 档下照样自动放行 → 0 拒绝。**阴性结果也有价值**：合法会话零打扰（0 次 `[system 纠正]`、goal 正常声明完成）✓
  - **Run 3（同探针仍 0 拒绝，挖出真 bug）**：`mkdir`/`curl`/`git` 也被放行 → 顺着查发现 **`DALUO_PROFILE` 被静默忽略**：`setupSession` 把 `resolveLlmEnv()` 的产物（**只有 5 个 LLM 键**）当成整个运行时 `env`，于是 `DALUO_PROFILE=workspace daluo run …` 实际跑在缺省的 `danger-full` 上——**安全档位形同虚设**；项目 `.env` 里的非 LLM 配置同样失效（`trust.ts` 明写 `.env` 可设 `DALUO_PROFILE`）
    - **修法**：`env = { ...项目 .env, ...process.env, ...llmEnv, ...input.env }`（优先级：项目 .env < process.env < 凭证链 < 显式注入）
    - **回归测试**：3 条（process.env 生效 / 项目 .env 生效 / 优先级），**变异验证**：退回旧合并 → 2 条红
  - **顺带发现（未修，属既有取舍）**：`bashAutoApprove` 白名单只看**程序名**，所以 `echo x > file` 这类「白名单程序 + 重定向写」在 workspace 档下也自动放行（无沙箱时尤其明显）。这是既有行为、不在本轮范围，记此备查
- [x] **A · 归一查询入口：`task_list`（模型面）** — ✅ 已实现（2026-09-13，`agent/tools/task-list.ts`，spec/tool-registry.md「归一查询」）
  - **决定**：用户选**直接归一**（不是「加汇总工具 + 保留旧的」）
  - **归一掉**：`task_output` / `subagent_query` / `member_result` 三个查询工具（含各自的状态文案映射）→ 一个 `task_list`：无参=列全部三类（运行中在前，`[kind:id] 状态 · 摘要`）；带 `task=<kind>:<id>`=明细（bash 全量输出 / 子代理与成员最终 reply）
  - **装配**：由 runner 注册、**按可用来源**装配（bash 始终有；子代理/成员随开关回填）——避免「注册了却查不到任何任务」的死工具；`daluoTools` 随之去掉 `task_output`
  - **提示词三处同步**：系统提示 bash 后台段 / `SUBAGENT_PROMPT` / `TEAM_PROMPT`（改写时**踩坑**：`SUBAGENT_PROMPT` 是 backtick 模板，我在里面又写了 backtick → 语法错误，改用「」）
  - **没归一（有意）**：「停」仍是 `task_stop` / `subagent_stop` / `interrupt_agent` 三种——成员的 interrupt 带 Lead 授权与「可再唤醒」语义，硬归一会抹平授权判据；`wait_agent`（阻塞等）、`subagent_send`（续写）、`list_agents`（编制态）语义独立，保留
  - 测试 +12（`task-list.test.ts` 10 + team/bash/子代理三处改用统一入口后的等价断言）；**变异验证**：①列表漏掉成员来源 → **2 条红**；②成员明细回退成「已完成」兜底 → **1 条红**
  - **踩坑**：registry 是模块级单例且测试会 reset → 工具必须**在调用点构造**（模块级捕获会拿到被 reset 的旧实例，报「任务不存在」）
- [x] **A · 统一任务状态面（结构统一，不改模型面）** — ✅ 已实现（2026-09-13，`agent/task-status.ts`，spec/tool-registry.md「统一执行态」）
  - **修的缺陷（统一之前就存在的误报）**：`member_result` 的分支只列 `running/failed`，其余一律「已完成」→ 被 `interrupt_agent` 打断的成员（`service.ts` 在 abort 时置 `interrupted`）**被报成已完成**
  - **做法**：统一执行态只四个 `running|completed|failed|cancelled`（`stopped`×2 / `interrupted` → `cancelled`；`error`/`failed` → `failed`）；**编制态与执行态分开**（`team/service.ts` 现显式分成 `MemberLifecycleStatus` 与 `MemberRunStatus`，这是原来「一个成员挂两个 status」的根因）；映射写成 `Record<来源状态, TaskStatus>` → **来源加字面量即编译错误**；文案单一来源 `TASK_STATUS_LABEL`
  - **有意不纳入**：workflow 节点结果（`completed|failed|skipped`）——它是 DAG 节点**结果**而非有生命周期的任务，且 `skipped`（未执行）≠「被停止」，硬映射会逼出误导标签；它的字面量在事件契约里（改契约按红线先 spec+测试）
  - **未做（下一步，需决策）**：**统一轮询入口**（今天仍 `task_output`/`subagent_query`/`member_result` 三段各自轮询）——它改模型面工具 + 提示词，属行为变化，与本次结构统一分开
  - 测试 +8（映射键完整 / 语义逐条 / 值不越界 / 标签齐备 / `isTerminal` / ★回归钉子「被中断 ≠ 已完成」）
  - **变异验证**：①`interrupted` 映射回 `completed` → **2 条红**；②删一个映射键 → **编译期 1 错**（比运行时更早）
  - **文案影响**：标签统一为「已停止」（`cancelled`）——与既有断言一致，**未制造模型面文案变更**
- [x] **C · 成员侧协商：记为「不做 + 理由」（2026-09-13 决策）** — 见 `spec/agent-team.md`「Out of Scope」
  - **参照**：claudecode `shutdown_request → approved/rejected`（成员可拒绝解散并给理由）+ `plan_mode_required`
  - **不做的理由（前提不同，不是难）**：本仓临时成员「用完散伙」、dismiss 是**资源回收**而非请求许可；参照里「拒绝解散」的意义是别丢关键工作，而 daluo 已用**运行中不许解散**（`TEAM_MEMBER_RUNNING`）堵住主风险；且 `TeamMessageSchema` **无类型子枚举**，要承载异议语义必须先改 `SessionEvent` 契约（红线，先 spec+测试）
  - **便宜替代（确需时先做）**：`dismiss_member` 被拒时顺带返回该成员在做什么 / 距上次产出多久 / 写域，让 Lead 自己决定——**不动契约**
  - **触发条件**：真实会话记录显示「Lead 在成员关键产出段把它 interrupt 了，工作白做」（可日志复盘核查）
- [x] **B · policy 拒绝熔断（denial-loop）** — ✅ 已实现（2026-09-13，`agent/denial.ts` + 接进 `completion-guard`，spec/policy.md「拒绝熔断」）
  - **缺口**：没有任何东西管「被拒了多少次」——`repeat-reminder` 判同工具+同参数的**重复**（拦不住「换着参数撞同一类拒绝」），`completion-guard` 管的是没声明完成/没验证 → 模型可一路撞到预算耗尽
  - **参照**：claudecode `denialTracking.ts:12-14` `maxConsecutive:3` / `maxTotal:20`
  - **实现**：`POLICY_DENY_PREFIX` 共享常量（dispatch 渲染 ↔ 计数识别同源，配**行为级耦合用例**）；**尾部**连续语义（中途成功一次就不算还在撞墙）+ 独立累计；拦截点=完成门（模型试图结束时必经）；连续 ≥3 → 强提醒（点名次数 + 最近原因），提醒用尽 → 如实 `stopReason: 'denial-loop'`（runner 里**优先于**「完成未确认」，因为它更具体）；阈值可配
  - **测试 +17**：`agent/denial.test.ts` 10（结构判据不靠文案猜 / 尾部连续 / 阈值 / 行为级耦合）；`completion-guard.test.ts` +5（提醒文案 / 用尽止损 / 中途成功不判回环 / 阈值收紧）；`agent/denial-loop-e2e.test.ts` 2（**真 AgentRunner + 真 policy deny** → `stopReason: 'denial-loop'` 且两次提醒落日志；普通会话零额外往返）
  - **变异验证**：①计数恒 0 → **9 条红**；②渲染前缀改字 → **2 条红**（耦合用例 + E2E）
  - **踩坑**：EventLog **拒收孤儿 tool/result**（测试夹具须先落 tool-call）；runner 的工具面 = `registerMany(input.tools ?? [])`——**调用方不传就没有**（E2E 一开始栽在这，日志直说「未注册工具 'bash'」）
- [x] **Windows 沙箱后端：定论「非提权下做不到」（平台约束，不是欠账）** — 2026-09-13 三次实测
  - **用户决策**：先做 Windows 后端、允许原生依赖、其余三类维持 ②排低
  - **路径一（dsh 的受限令牌）否决**：`CreateRestrictedToken` + `CreateProcessAsUser` 需要 `SeIncreaseQuota`，UAC 过滤令牌里没有（本机 `whoami /priv` 实测只有 5 个权限）→ 必然 `1314 ERROR_PRIVILEGE_NOT_HELD`
  - **路径二（AppContainer）机制可用但救不了 bash 工具**：机制本身未提权可跑（**已实现并真跑验证**：授权区内可写 / 区外写不进 / stdout 捕获 / 退出码传递全通），但 AppContainer 是**另一个身份、几乎没有读权限**——实测容器**读不了**用户的 `bash.exe`（`READ_DENIED`），而给它**授读失败**：`icacls D:\software\Git /grant …` → **拒绝访问**（只有「调用者拥有的目录」才能不提权改 DACL，dsh README 也写了这条）。用户 temp 下的 workspace 是自己的 → 能授权 ✓；`D:\software\Git` / `Program Files` 下的 node 等不是 → 授不了
  - **结论**：Windows 上「非提权 + OS 沙箱 + 能跑用户工具链」三者不可兼得 → `win32` 维持 `none`，**性质从「没做」改为「平台约束」**；替代是**把无约束显式化**（已落地：`bareRunCaveat` 让 ask 文案明说「将以无约束方式执行」）。若将来接受提权/服务形态，演进 3 的配方可直接复用
  - **本步的完整过程留痕**：模块 `sandbox-windows.ts` 曾在本地写完并真跑通过（含 ABI 自检、句柄重定向、退出码传递），因结论是「不该给 bash 用」而**按「不留死代码」原则撤除**；依赖 koffi 亦已撤。四个 koffi 陷阱与可工作配方全在 `spec/sandbox.md`「演进 3/4」
  - **两个新踩坑（补充演进 3 的四个）**：①**koffi 不回写输出结构**——传普通 JS 对象给 `PROCESS_INFORMATION*` 得到 `undefined` 句柄，于是等 NULL、`WAIT_FAILED`、退出码恒 0，而子进程在自生自灭（表现极具迷惑性）；正解 `alloc` + 传指针 + `decode`。②`CreateFileW` 的 `INVALID_HANDLE_VALUE` 必须显式判，否则子进程 stdout 静默消失
- [x] **Linux bwrap 真跑用例（审计 B5 的实现部分）** — ✅ **已真跑并通过**（2026-09-13，CI run `34756451649` ubuntu job）
  - **缺口**：`buildBwrapProfileArgs` 此前只有纯函数单测——只能证明「参数长这样」，证明不了「内核真按它约束」（审计 A1/B5、audit `spec/sandbox.md` 自陈）
  - **形态**：真跑三条内核级语义——①沙箱内可执行；②workspace 内可写、**workspace 外写不进去**；③`--unshare-net` 下**网络不可用**（自带**阳性对照**：沙箱外同一条连接命令必须先连上，否则明示「未验证」而非静默跳过）。用与生产同一条装配（`sandboxLaunch` 的 command/args）
  - **回填结论（CI 证据）**：①**真跑了**——日志里「跳过真跑」出现 0 次；②「阳性对照未连上」0 次 → 网络项**是**真断言（不是空转）；③ubuntu / windows / macOS 三个 job 全绿
  - **让真跑能跑起来的两步（都在 CI 里）**：装 `bubblewrap`；`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`——Ubuntu 24.04 起 AppArmor 默认禁 unprivileged userns，**不放开则 bwrap 装了也起不来**（首轮实测正是这个原因，且当时探针的 detail 把「未装」和「起不来」混在一句里，无法据此决定下一步 → 已改成区分报）
  - **顺带纠正我自己的一处空转断言**：网络项首版用「stdout 里有没有 /dev/tcp」判 shell 特性，而 bash 报错走 stderr → 「不支持」与「被禁网」两种情形都走向跳过，**从未断言过**（CI 日志暴露）。改成阳性对照后它才真能失败（若哪天丢了 `--unshare-net`，沙箱内也能连上 → 转红）
  - **本机验证到哪一步**：Windows 上 1 skipped（skip 门生效）
- [x] **沙箱可用性探针化 + 不再静默降级（实现）** — ✅ 已实现（2026-09-13，`sandbox.ts` + `policy.ts`，spec/sandbox.md「演进 2」）
  - **修的缺陷（假保护）**：旧可用性是「平台猜」——darwin 一律算 `seatbelt`、linux 只看 `bwrap --version`。而 `bwrap --version` 成功**≠ 能创建沙箱**（容器/CI 里 userns 常被禁，装在也起不来），darwin 也不保证 `sandbox-exec` 真能起 profile。后果是 policy 的 workspace 自动放行门**以为有沙箱**而放行 → 命令**裸跑**。与参照实读的「把门控当默认」同形
  - **修法（对齐 dsh「用前真跑」）**：`SANDBOX_CHAINS`（平台→后端链）+ `selectSandboxBackend(platform, probe)` 首个探针通过者胜、都不通过 → `none` + **可行动**说明；探针**真跑**（seatbelt 跑内联 profile 的 `true`、bwrap 真起命名空间）；进程级缓存 + `setSandboxProbe` 注入供测试
  - **enforcement 如实标注**（借 dsh 词汇）：`seatbelt='partial'`（**黑名单**：allow default + deny 列举破坏面 → 未列举处仍可写）、`bwrap='full'`（白名单挂载）；`win32` 空链 = 无后端（缺口，`spec/sandbox.md`「排低」有 dsh 受限令牌参照）
  - **不静默降级**：`policy.ts` 新增 `bareRunCaveat()`，在 `enableBashSandbox=true` 且后端不可用时把裸跑写进 **ask 文案**（bash 分支 4 处 ask 站点全接）。真机确认（Windows）文案：`…（当前平台无可用 OS 沙箱：Windows 无 OS 沙箱后端（…参照 dsh 的受限令牌方案…）；批准后将以**无约束**方式执行）`
  - **与 dsh 的有意差异**：dsh 无后端时硬拒（`SandboxUnavailableError`）；daluo 保留「人决定」的口子（ask + 明示）——因为 Windows 后端还没做，硬拒会让产品完全不可用。**共同点是不静默**
  - 测试 +15（`sandbox-availability.test.ts` 11：链×探针纯函数、探针失败必须判不可用、多档链下探、win32 缺口说明带参照、enforcement 如实、缓存与复位、真环境探针平台门；`policy.test.ts` +4：裸跑提示出现/未请求沙箱不提示/danger-full 不打扰/有后端不提示）
  - **变异验证**：① `probe(backend) || true`（退化成平台猜）→ 2 条红；② seatbelt 谎报 `full` → 1 条红；③ 从 fallback ask 去掉 `bareRunCaveat` → 1 条红。三处恢复后全绿
- [x] **修正沙箱记档失真（审计 C3 把 v1 边界写成「不做」）** — ✅ 已完成（2026-09-13，`spec/sandbox.md`）
  - **缺口**：审计报告 C3 行写「**不做** seccomp / 容器 / 云沙箱」并归入「有意取舍」，代价栏写「隔离强度上限低于 dsh/claudecode」——**转述失真**：本仓从未决定「不做沙箱」（darwin seatbelt 真跑 + linux bwrap 计划器一直在做）。同一份审计正文 `:90` 其实区分正确（边界 vs 未完成工作量），是**表格行把「v1 阶段边界 + 未完成的工作量」压成了一条决策**；且与 `spec/sandbox.md` 原 `:76` 的过时清单互为因果（bubblewrap 已实现却仍列 Out of Scope）
  - **口径冲突实据**：同一批东西四处两种写法——`spec/sandbox.md:76/93` 写「不做」、`roadmap.md:84`/`TODO.md:71` 写「后续」。违反本仓纪律「**不得把 ②排低 记成 ③最低优先级**」
  - **修法**：`spec/sandbox.md` 重写 Out of Scope——删掉已实现的 bubblewrap；四类（seccomp / 容器化 profile / 云端 e2b / escalation 三态真跑）明确归 **②排低** 并各写代价与理由（e2b 是**产品形态不同**：要云端基础设施，与 web_search 同构）；加「本仓从未决定不做沙箱」与「记档修正」两节；C4 演进节的「不做（防铺壳/需真环境）」改口径；决策 3 的过时表述加交叉引用。`compat-sirius.md` 沙箱行同步（补 Windows 缺口属排低，非做不到）
  - **顺带取证：dsh 的沙箱远比审计那一行丰富**（`packages/sandbox/{sandbox,sandbox-local,sandbox-windows-acl,sandbox-policy}` + `e2b` + `shell/{bash,pwsh}-sandbox`）：后端链 `linux: ['bwrap','landlock']` / `darwin: ['seatbelt']` / **`win32: ['windows-acl']`**（Win32 **受限令牌** runner：`ffi.ts`/`token.ts`/`grant.ts`/`workspace-sid.ts`，按会话私有 temp + workspace SID，如实标 `enforcement: 'partial'`）；**用前真跑探针**（跑一次 profile 的 `true`）；不可用即抛 `SandboxUnavailableError`——**拒绝在无约束下执行**（"refusing to run the command unconfined"），绝不静默降级；另有 per-backend `denialSignatures`（EROFS/EACCES/EPERM 方言，不做跨后端并集）
  - **对 daluo 的结论**：daluo 的 Windows `none` 是**真实缺口**（静默降级），但**不是平台死路**（有可循参照）→ 属排低；值得对齐的三条方向是「多档后端链 / 用前实测探针 / 不可用即拒而非静默降级」
- [x] **把参照实读学到的教训落成机制与纪律** — ✅ 已完成（2026-09-13，`CLAUDE.md` + `scripts/check-erasable.ts`）
  - **背景**：读完《Claude Reviews Claude》17 章（`spec/claude-reviews-claude.md`）后自省出四条，其中**只有两条能咬住**——「断言先取源」只能做纪律（自然语言断言不可机检），「数字要生成」已在机制里（`api-surface` / `tool-usage`），「比能力看成本结构」只在做对照时适用（落 spec 模板）
  - **纪律（CLAUDE.md 新增两条硬要求）**：①**断言先取源**——写「某系统有/没有某行为」必须就地给 `文件:行号`/命令/探针输出，给不出写「未核实」；理由栏记了本案 **4 次从记忆断言全错**的实例。②**规则必红过**——新增/修改任何闸必须附「塞违规样本 → 变红」记录（进 commit message），没红过不算加过；提交前检查清单从三条加到四条
  - **机制（闸自证能失败）**：`check-erasable` 加两道自检——①自检：拿已知非法的 `enum` 跑 strip，没抛错即报「闸门失效」（**退出码 2**，与发现违规的 1 区分）；②**扫描数下限**（`MIN_SCANNED_FILES=100`）：防「扫到 0 个文件也打印 ✓」的空集假通过
  - **变异验证（本闸自身的红记录）**：把自检样本换成合法 TS → `exit 2` + 「闸门自检失败」；把下限抬到 9999 → `exit 2` + 「只扫到 142 个」（同时证明实际扫描量为 142）。恢复后 `exit 0` + 「✓ 已扫 142 个 .ts」
- [x] **参照实读 ·《Claude Reviews Claude》17 章（对标本地 claudecode 源码）** — ✅ 已完成（2026-09-13，`spec/claude-reviews-claude.md`）
  - **方法**：一章一个子代理读原文 → **拿该章吃重论断去本地 `D:\DesktopProjects\Nodejs\claudecode` 逐条核对**（本地是带 `feature()` 门控的真实源码）→ 12–17 章逐条核对表落 `.scratch/cc-chapters/`
  - **文档可信度结论**：结构类论断高度可信（`BASE_DELAY_MS=500`/`32s`/`MAX_529_RETRIES=3`/`AUTOCOMPACT_BUFFER_TOKENS=13_000`/`COMPACTABLE_TOOLS` 8 项/`SPAWN_SESSIONS_DEFAULT=32` 等数百条精确命中）；但三类必须现查：①**行数系统性差 1**（个别差很多：`ink/` 目录 48 文件 → 实测 96）；②**把门控当默认**（90s 流看门狗、`UNATTENDED_RETRY`、时间触发微压缩、`auto` 权限模式、缓存微压缩 —— 全是 ant-only/实验开关）；③个别硬错（GrepTool 上限 100K → 实际 **20K**；清单字段 `outputStyle` → 实际 `outputStyles`；Hook 事件 20 种 → 实际 **27 种**，类型含 `function` → 实际只有 command/prompt/agent/http）
  - **第 08 章专项（Swarm vs daluo team，两边都经源码核实）**：daluo 强在可审计性（事件溯源）、任务回执与义务核验、席位/临时成员额度分离；claudecode 强在多后端执行（tmux/iTerm2/进程内）、**类型化控制消息 9 种**（daluo 只有内容消息、无类型子枚举）、**成员侧协商**（可拒绝解散给理由、`plan_mode_required`）、**统一的 7 变体任务状态**（daluo 四套独立）。daluo 的「运行中不许解散」（`TEAM_MEMBER_RUNNING`，须先 interrupt）与「peer 直接继承 Lead 的 askUser」都是**已处理的差异**，不是缺陷
  - **顺带修一处真缺陷（本轮唯一改动）**：`scripts/check-erasable.ts` 的 `ROOTS` 只有 `packages`，但 `package.json` 里 **8 条命令是 `node scripts/*.ts` 直跑**（build / verify:sd k / api:surface / tool:usage…），它们同样必须可擦除 → 在 scripts 里写 `enum` 这类 transform-only 语法**能过闸却会在运行时崩**。探针复现（`scripts/_probe-erasable.ts` 一个 enum 顺利通过）→ 修 `ROOTS = ['packages','scripts']` → 同一探针被拦下。**这正是本材料教的那条**：声明式约束必须有能真的失败的检查
  - **搜索能力横向（8 家 + 实测）**：claudecode/codex/MiMo/dsh-deepseek/sirius 默认走**厂商服务端内建**（用户不要新 key，但按次计你的模型账单：claudecode `webSearchRequests: 0.01`、MiMo 免费额度+超量充值）；dsh 的 exa/perplexity 与 wave-agent 要走 **BYO 第三方 key**（dsh 注释原文「Empty → provider unavailable」）；wave-agent 与 pi **无内置搜索**。**daluo 实测：当前 endpoint `/models` 无搜索条目、内建 `web_search` 工具被静默忽略 → 模式 2 不成立，只能 BYO key**（真实使用证据为零）→ **决定（2026-09-13）：不引第三方 provider；后续切官方模型**（服务端自带搜索）时按**模式 2** 接（复用已有 key、零新增依赖；形态见 spec/web-fetch.md 决策 1）
- [x] **A3 子代理（多 agent 并行探索）** — `spec/a3-subagent.md`，commit `96118db`
  - subagent 工具（工厂依赖注入 runSubagent/annotate/subagentTools）+ 装配在 AgentRunner.run（enableSubagent 默认 false → 单层防递归）
  - 契约演进：SessionEvent + subagent/start·report（schema 3 用例 + fold 忽略不投影 1 用例）
  - makeAnnotator 串行 append（promise chain 防并行 tool-call 撞 EventLog seq）；灾难失败仍落 report（成对可审计）
  - subagent.test 6 用例全绿（单元事件序/error 成对/工具子集过滤/annotator 串行/E2E 独立 session 隔离/E2E 单层防线）
  - CLI run/chat enableSubagent: true 开启；subagent.smoke skipIf 真 key——**真 key 验收通过（2026-09-09：主代理自主调 subagent 派子代理读文件，主 log 落 start/report，reply 引用内容，5.5s）**
  - 机制链全真跑（子代理=真实 AgentRunner/EventLog/read_file 工具，仅 LLM mock）；spec accepted
- [x] **A4 跨会话项目记忆** — `spec/a4-memory.md`，commit `863bf19`
  - MemoryLog（src/memory/memory.ts）：项目级 append-only JSONL（cwd/.daluo/memory.jsonl）+ fold key→latest（同 key 覆盖、历史可审计）；remember 自动 seq + zod 前置校验 + 先落盘后投影
  - 串行 append（promise chain 防 executeCall 并行撞 seq）；recall 子串检索（key/content 大小写不敏感）；契约独立 SessionEvent（会话契约防线不动）
  - remember/recall 工具工厂注入 MemoryLog；request-step 装配记忆工具时拼接 MEMORY_PROMPT（先 recall 后干活/获知约定 remember）；CLI run/chat 建 store 组 tools
  - memory.test 9 + memory-tools.test 4 全绿；跨会话 E2E：会话 A remember → 会话 B（新 logFile + 新 restore）recall 真取到（决定性 tool/result 断言）；memory.smoke skipIf 真 key——**真 key 验收通过（2026-09-09：会话1 remember → 会话2 recall 引用，reply 含 SMOKE_PROBE_VALUE，8.4s）**
  - **记忆形态：单层项目记忆**（会话记忆=EventLog 已有；项目记忆 v1 flat 键值，无分层/无向量——分层留 spec Out of Scope，锚点场景到再长）
- [x] **记忆完整对齐（codex + dsh + claudecode + sirius）** — `spec/a4-memory.md` 演进节，commit `2c9a03e`（P1）+ `128f77e`（P2）+ `43f657c`（P3）+ `211673b`（P4/5 脱敏）+ `40a7c06`（自动提取）
  - **P1 type 四类 + 有效性窗口**：category→type（user/feedback/project/reference）+ validTo/supersededBy/invalidate-don't-delete + confidence/source；fold 投影 + isCurrentFact（召回只返回 current 叶子）
  - **P2 scope 三级**：global（~/.config/daluo）/projects/sessions（session_search）；remember/recall 加 scope 参数，MemoryStores 双 log
  - **P3 检索**：confidence 加权打分（score×confidence）+ drift 验证引导 + citation（session_search file#seq）
  - **P4/5 提取判据 + 脱敏**：MEMORY_PROMPT（WHAT_NOT_TO_SAVE + Why/How-to-apply）+ memory/scrub.ts 正则 scrub 纯敏感 fail-closed
  - **自动提取**：agent/auto-memory.ts turn-end 单次 LLM 提取四类（RunInput.autoExtract，失败静默）；RetainPolicy max_age 已被有效性窗口覆盖

- [x] **A5 workflow 声明式 DAG 编排** — `spec/workflow.md`，commit `dffb4db`
  - 声明式 DAG（nodes + dependsOn 纯数据，非脚本/非硬编码分支——对齐 dsh agent-team，否掉 sirius 脚本 fan-out）
  - 确定性调度器 orchestrator（validate 无环 → 拓扑分波 → 波内并行 → barrier join → 失败传播 skipped）
  - 事件溯源：workflow/start + workflow/end 进日志（node 执行复用 subagent/start+report，subagentId=workflowId/nodeId）；fold 忽略（对齐 subagent）
  - 硬闸 node 数/并发 fail loud；单层防线 enableWorkflow 默认 false；CLI run/chat/tui/server 开启
- [x] **A6 subagent 异步 spawn** — `spec/async-subagent.md`，commit `b34f554`（异步）+ `7bcfd0b`（interrupt 真 abort）+ `090dbc4`（resume 续写）
  - AsyncAgentRegistry（进程内运行态豁免）spawn 异步跑子代理 + get/stop；agentId 可注入关联 subagent/start 事件
  - subagent 加 run_in_background（spawn 异步返回 agentId 不阻塞）；结果经 subagent_query 回主（不 annotate report 防跨 run seq 撞）
  - subagent_query/stop/send 随 enableSubagent 装配；stop 真 abort（AbortSignal 贯穿）；send 续写已完成子代理（持久 logFile 上下文保留）
- [x] **运行中续写（消息邮箱）** — `spec/async-subagent.md` 决策 7 演进，commit `e0dc68c`
  - AsyncAgentRegistry 加 inbox（send/takeMessage 进程内运行态豁免）；RunInput/StepContext 加 messageInbox
  - request step 每轮 request 前取消息 append 为 user（中途改方向，非阻塞）；subagent_send 运行中 → 入队（非 error）
  - 已完成续跑语义不变；spec Out of Scope 移除「运行中续写」

### Agent Teams（对等多 agent 协作，spec/agent-team.md；T1–T5 面向上游 dsh/claudecode 实读切分）
- [x] **T1 事件契约 + fold 投影** — 三个 SessionEvent（`team/member`·`team/message`·`team/task`）+ foldTeam 投影，commit `867b79a`
  - TeamId = Root SessionId（隐式 Team，无创建事件——对齐 dsh）；三件套**均进事件日志**（原则①硬要求，否掉 claudecode 的独立文件存法）
  - `team/task` 为**全量快照**（非 delta），revision 单调作 CAS 版本；契约演进防线 12 用例全绿
- [x] **T2 TeamService（roster/mailbox/taskboard 三件套纯逻辑）** — commit `e33c9b3`
  - roster：名字唯一不可重用 + failed 永久占名；**仅 Lead 能建成员**（扁平花名册，对齐 claudecode「roster is flat」）
  - mailbox：真对等（任意成员↔任意成员）；自发自拒 / 未知发送者 / 未知目标 fail loud
  - taskboard：CAS revision（`TEAM_TASK_STALE_REVISION`）+ blockedBy DAG 环检测 + 主动认领（非 planner 下发）
  - 无独立真相：服务不持状态，全部经 `log.append` 落日志、从 `log.state.team` 读回；**重建服务即复原**（有测试保证）
  - 27 用例全绿
  - 收尾加固：`append` 载荷类型由 `Record<string, unknown>` 收窄为 `DistributiveOmit<SessionEvent, 骨架>`，移除 6 处 `as never` 逃逸——事件载荷重新纳入 `tsc` 编译期校验（此前字段拼错只会拖到运行时 zod 才拒）
  - 收尾加固：自环 / 二元环 / 拒后无残留态用例补齐（变异验证：禁用环检测 → 恰这 3 条转红）
  - **修假测试**：原「从日志重放」复用同一内存 EventLog 实例，靠 `log.state.team` 内存态「复原」，**不读磁盘**（变异验证：禁用磁盘写入 26 用例仍全绿）。改为 `EventLog.restore(log.file)` 全新实例——真 JSONL 全量重放 + 恢复后续 append 不撞 seq
  - 真实冒烟全跑通（此前 7 个 smoke 因未加载 `.env` 被静默 skip）：llm / streaming / server / context / workflow / memory / subagent 均真 LLM 通过
- [x] **T3 peer 执行器 runPeer + teamDepth 防递归** — `agent/team/peer.ts`
  - **为何不是 runSubagent**：subagent 工具面被收窄且不继承能力（单层防线正建立在「子 run 不 enable」）；peer 是对等成员，必须**保留团队工具面**（否则 mailbox/taskboard 无消费者，Teams 退化成 subagent）→ 旧防线失效，换成显式深度控制
  - `canSpawnTeam(depth) = depth < TEAM_MAX_DEPTH(=1)`；Root/Lead=0 可组队，peer=1 不可
  - **防线是结构性的**：超深时 `spawn_teammate` 根本不注册（模型看不到，非运行期拒绝）；TeamService 的 `TEAM_LEAD_REQUIRED` 为第二道，两道并存
  - peer 会话**按成员名寻址**（`PEERS_DIR/<项目键>/<name>.jsonl` 非随机 id）——同名 = 同会话，跨 run 续跑回到同态（与 subagent `sub-<uuid>` 一次性的关键差别）。用 tmpdir + 按项目分桶（决策 29），不宣称跨进程持久（那是 Out of Scope）
  - 12 用例 + 变异验证（去掉深度上限 / teamTools=false / 深度不累加 → 各让对应用例转红）；含「输出直接作 T2 `spawnPeer` 缝」的类型层兼容断言（改签名 tsc 报 8 错）
  - `RunInput.teamDepth` 归属 T4（工具层才有消费者），T3 不加空悬字段——避免「留口」
- [x] **T4 团队工具集（6 个）** — `agent/team/tools.ts` + `agent/team/names.ts`
  - 6 工具：spawn_teammate / send_message / list_agents / team_task_create / team_task_list / team_task_update
  - **分层**：工具只做「参数校验 → 调 TeamService → 渲染结果」；授权/环检测/CAS 全在 service（单一真相），不在工具层重实现（防两处规则分叉）
  - **错误是结果不是崩溃**：dispatch 不兜底 catch（`return tool.run(...)` 直返），故工具自捕 `TeamError` 转 `{kind:'error'}`——让模型看到原因自行修正（CAS 冲突后重读 revision 重试）；非 TeamError 照抛不掩盖
  - **深度闸落在工具注册**：`canSpawnTeam(depth)` 为假时 `spawn_teammate` 不进数组（模型看不到）
  - 系统提示新增 `TEAM_PROMPT` 行为模块（capability='team' 驱动）+ `SystemPromptOpts.team` 开关 + request-step 装配
  - 21 + 2 用例；变异验证：guard 不转 TeamError → 6 条 error 用例转红；深度闸失效 → 注册用例转红
  - **清 T2 死字段**：`SpawnTeammateInput.description` 声明后全程无消费者（service/schema/roster/spec 工具表都没用），删除（源码 + 22 处测试调用点）——按「无死字段/不留口」
- [x] **T5 装配 + E2E** — `runner.ts` 装配 + CLI/server 接线 + `team-e2e.test.ts`
  - `RunInput` 新增 `enableTeam` / `teamDepth` / `teamName` / `teamService`；根因：peer 跑独立会话，但三件套必须落 **Root 日志** → 必须**复用同一个 TeamService 实例**，否则 A 建的任务 B 看不到（claim 必失败）、花名册各记各的——「共享板」名存实亡
  - 循环依赖（TeamService 需 spawnPeer，spawnPeer 需 service）用**延迟绑定**解，不变量由闭包内显式 throw 表达
  - CLI run/chat/tui + server 四处接线 `enableTeam: true`（主会话=隐式 Lead，同 enableSubagent/enableWorkflow 惯例）
  - E2E 4 用例（真 AgentRunner + 真 EventLog，仅 LLM mock）：**共享 Root 日志**（reviewer 建任务 → worker 认领成功）/ peer 会话按名寻址且独立 / 深度闸（peer 无 spawn_teammate）/ peer→Lead 对等消息
  - 变异验证：peer 不共享 TeamService → 恰好依赖共享的 2 条转红（认领 + 消息），另 2 条不受影响
  - 真实冒烟 `team.smoke.test.ts`：真 LLM Lead 自主 spawn + 建任务 → 三件套真进 Root 日志（12.7s 通过；实测 3 次过 2 次，属自主选择类概率性——同 workflow 冒烟，已在欠账记录）
- [x] **补齐团队闭环：成员产出回流 + 读收件箱**（真实组队审查暴露）
  - 病根：`spawnPeer` 签名 `=> Promise<void>` **无结果通道**，7 工具**无「读消息」**——Lead 派活拿不到产出（实测 Lead 自述「我没有干预它的执行，也未收到它的回信」）、mailbox 只写不读、成员间消息写进去没人能读，对等 mailbox 退化成单向广播
  - 修 ①：`spawnPeer` → `Promise<string>`；`spawnTeammate` 返回首轮回复；`createRunPeer` 透传 `result.reply`；`spawn_teammate` 工具回显「成员回复」
  - 修 ②：`TeamService.getInbox(name)`（只返 target=name，FIFO）+ 新工具 `read_messages`（第 7 个）；`TEAM_PROMPT` 引导「定期读一次」
  - 6 + 3 用例；变异验证：getInbox 不按 target 过滤 → 转红；spawnTeammate 丢回复 → 转红
- [x] **修 Windows 无沙箱回落的 shell 硬编码**（`sandboxLaunch` none 分支 → `/bin/bash` ENOENT）— 2026-09-13
  - **症状**：Windows 上每一条 bash 都失败（连 `echo hello`）——CLI 默认 `enableBashSandbox: true` → policy 注入 `sandbox.workspace` → **所有** bash 都走 `sandboxLaunch`，而 none 分支硬编码 `/bin/bash`（Windows 无此路径）
  - **根因**：`defaultShell()` 的平台感知修复此前只落在 `bash.ts` 的无沙箱回落分支，漏了 sandbox 回落的同一处语义（「回落 shell」有两条路径，只修了一条）
  - **修法**：none 分支改用 `defaultShell()`；补两条**平台无关**直测（command === defaultShell()；**真 spawn** `-c echo` 断言无 error/exit 0）。变异验证：改回 `/bin/bash` → 两条转红（`spawnSync /bin/bash ENOENT`，与真跑报错逐字一致）
  - **发现方式**：用 daluo 自己分析两个仓库时暴露；逐条取会话日志 tool/result error 定位（另一条「绝对路径逃逸」是 policy 正常拦截，非 bug）
- [x] **修 PEERS_DIR ENOENT 脆弱点**（真实组队审查中 3 个成员全因此启动失败）
  - 失败模式**精确复现**：`EventLog.restore` 对不存在文件静默返回空会话（不报错），**首次 `append` 才 `open`** → 父目录不存在即抛 `ENOENT`，报错字符串与真实日志逐字一致
  - **诚实说明**：原始触发条件未复现（单发/连发/真 CLI 均正常，`mkdirSync` 就在路径上），故不编造根因。采取的是**消除这一整类脆弱性**而非修补某个时序
  - 修法：写盘层加 `openForAppend`——open 遇 ENOENT 补建父目录重试一次。放在存储层而非调用方，因为「给我一个路径就能写进去」是存储层的责任，靠调用方记得 mkdir 必然有漏网的
  - 同源脆弱性一并修：`memory.ts` 的 `writeEventLine` 同样自愈（独立实现、同样的坑）
  - 2 + 1 用例；变异验证：去掉自愈 → 2 条转红
- [x] **落 active 前确认初始 prompt 已落盘**（对齐 dsh R7 `checkpointInitialPrompt`）
  - dsh 判据（`session-message.ts:25-31`）：能从子 Session 读回那条 initial user message 才许提交 active，否则判 failed——**防「谎报可用」**（花名册说 active，但 prompt 没落盘，后续投递/认领都建立在错误前提上）
  - daluo：`TeamServiceOptions.verifyPromptPersisted` 注入式探针；runner 侧**从磁盘重读** peer 会话确认 prompt 在内（不信任内存态）；未注入则跳过（既有调用方行为不变）
  - 不变量：`phase === 'active'` ⟹ 磁盘上确有该 prompt（E2E 验证成立）
  - 4 用例；变异验证：探针返回 false → 成员落 failed（谎言拦得住）
- [x] **修 seq 撞号：团队事件与主会话统一串行器**（真实组队审查第 2 次重跑暴露）
  - 事故现场：Root 日志 `seq=13` 被写**两次**（`goal/set` 与 `team/member`），随后 `EventLog.append` 因「lastSeq=14，收到 16」**崩掉整个 run**
  - 根因：`TeamService` **自建了一条 append 链**，与 runner 的 `makeAnnotator` 各算各的 seq —— 两条链并发读同一个 `snapshot()` 必然撞号（正是 dsh 对比报告 V2 预言：dsh 用 `TeamJournal.transact` 按 rootId 单一串行事务）
  - 修法：`TeamServiceOptions.appendEvent` 注入式串行器，runner 传**同一个** `annotator` 实例（`makeAnnotator` 升格为「主会话单一写入串行器」，注释写明）
  - 回归测试：并发发起 annotator + team 写入 → seq 严格 `[1,2,3]` 无重复（修前确定性转红）
  - **残留风险（未修）**：`request-step` / `tool-dispatch` 仍有**直接** `log.append`（自己算 seq）。当前靠「各阶段串行、工具内 await 各自的 annotate」保证不重叠；但这是**约定**不是结构保证。彻底做法是 `EventLog` 收口 seq 分配（改契约，需单独立项）

### 真实组队审查暴露的运行时缺陷（2026-09-11 第 3 次重跑诊断）
- [x] **成员自跑测试 → 删掉自己的 peer 会话**（本次事故总根因，已修）
  - 事故链：`daluo-auditor` 成员在执行审查时**自己跑了 `npm test`** → `team-e2e`/`team.smoke` 的 afterEach 执行 `rm -rf PEERS_DIR` → 删掉了**它自己及同批成员**正在写的会话文件 → 该成员会话从零重来（117 条历史全失，磁盘只剩 seq 118+）
  - 修法：加 `setPeersDir()` 让测试隔离到自己的临时目录；测试不再 import/删除全局 `PEERS_DIR`（commit `9903e66`）
  - 验证：跑完整 `npm run check` 前后，运行中的会话文件均存在（修前必被删）
  - **教训**：全局共享的运行时目录，测试无权清理——这正是「测试与生产共用可变全局状态」的典型踩坑
- [x] **日志文件被外部删除 → 静默丢失历史 + 内存/磁盘分叉**（已修）
  - 实证：`EventLog` append 2 条 → 外部 `unlink` → 再 append 1 条 → **内存态 3 条，磁盘只剩 1 条（seq=3）**，前两条永久丢失且**无任何检测**。违反原则①（内存态成真真相，残缺磁盘反被 `restore` 当「真相」读回）
  - 修法：storage 层 `FileIdentity`（dev + ino + size）——`EventLog` 持有磁盘身份，每次 append 前比对，不符则 **fail loud**（拒写，不静默重建）。dev+ino 识别「同路径换了文件」（删除后重建 inode 必不同），size 兜住「同文件被截断」
  - 向后兼容：`appendEvent` 的 `expected` 为可选——不传保持旧行为（强制校验在 `EventLog` 层）
  - 3 用例（storage 2 + EventLog E2E 1）；变异验证：去掉 EventLog 层校验 / 去掉 storage 层比对 → 各自转红
  - 全量 909 通过，**无误伤**（先确认了校验不会破坏既有写入路径）
- [x] **同步 spawn + 成员无预算 → Lead 可能无限阻塞**（第 4 次重跑实证，非推演）— ✅ 三块都已修
  - 现象：`daluo-auditor` 成员连续工作 **24 分钟**（213 次工具调用），期间 `spawn_teammate` **同步阻塞** Lead；其工作**有效**（做探针测试到 probe12）——问题不是卡死，是**没有任何预算/时限**
  - [x] **异步 spawn**（决策 14，`run_in_background`）+ `member_result` 查产出 → Lead 不再全程等待
  - [x] **`wait_agent`**（决策 17）→ Lead 能「先干别的再收」；`interrupt_agent`（决策 19）→ 真能叫停
  - [x] **成员运行预算**（spec/budget.md，2026-09-12）→ 有了业务语义的上限：
    - `RunBudget { maxTurns?, maxTokens?, maxDurationMs? }`；超限**优雅停**（不是抛错）并给**可区分**的 `stopReason`（`budget-turns`/`budget-tokens`/`budget-time`），终止说明写进返回文本（对齐 claudecode `runAgent.ts:772-780`）
    - 形式 = **Step**（`budget-guard` 挂链首、tool-dispatch 回归回它——原则③「分支是 step 不是 if」）；turns/tokens 由 request step 累计（token 取**真实 usage**，与估算器同源）
    - 缺省：成员/子代理 **`maxTurns: 200`**（**直接对齐** claudecode `forkSubagent.ts:65`）；`maxTokens`/`maxDurationMs` **我们选择不设缺省**（上游无公认值，且 24 分钟那次是有效工作——拍脑袋的时长缺省会误伤正常长任务），由装配方显式给
    - 装配：`RunInput.budget` / `RunInput.teamConfig.memberBudget`；`TeamConfig.memberBudget` 构造时 fail loud 校验
    - 与回执的关系：被预算截停 → 回执报 `interrupted`（被叫停，**不是 failed**）→ 不触发 `reconvene`（只认 failed）
    - 测试 +14（纯逻辑/Step 8 + runner 真循环 2 + 团队配置 2 + 团队 E2E 1 + 既有不回归）；`spec/budget.md` 落定（含上游逐条引用与**刻意不做**：成本 USD / taskBudget / 按工具数计费 / CLI env 装配）
- [x] **成员「卡住」的结论已修正**（我先前判断有误）
  - 初始判断「静默卡死」**不成立**：LLM 超时 120s + `maxRetries=2`（最坏约 6 分钟），而观察到的静默 ≈ 2 分钟——**恰在超时边界**，极可能是超时重试循环，本该自行恢复或失败
  - 教训：判断「卡死」需长于「超时×重试」的最坏窗口，否则会把正常的重试等待误判为死锁

- [x] **修 B1–B5：team 写操作收敛到串行执行体（真 CAS）**（审计探针逐条实测复现）
  - 病根：所有变更都是 **check-then-act**（读 fold 态 → 判断 → append），而 `tool-dispatch` 用 `Promise.all` **并行**执行同批工具调用 → 两个并发变更读到**同一份旧状态**
  - 实测后果：并发建任务撞 id **静默丢数据**（两条都报 `task-1`，日志只剩一条）/ CAS 同 revision **双成功**（两个成员都以为自己拿到了任务）/ `maxTasks`·`maxMembers` 被突破 / `set_dependencies` 互指**造环后永久死锁**（claim 恒被拒、delete 恒被拒，跨进程进日志不能自愈）/ 同名并发 spawn **写坏 peer 文件**（会话永久不可续写）
  - 修法：`TeamService.serialize`——所有写方法走单条串行链，「读-校验-写」成为**原子段**（对齐 dsh `TeamJournal.transact`）。此前只串行了 `append`（seq 不撞），但**校验在串行段外**，故 CAS 是假的
  - **重入保护**：`spawnTeammate` 在段内 `await spawnPeer`，peer 内部会再调 `sendMessage`/`createTask`——重新排队就排在正被自己占着的链后 → **自我死锁**（E2E 实测 5s 超时）。加 `inWrite` 标记让重入直接执行（语义上本就属同一原子段）
  - 6 用例（B1/B1b/B2/B3/B4/B5）；变异验证：去掉串行 → 6 条全转红
- [x] **修 B10：restore 校验 seq 单调**（审计探针实测）
  - 病根：`EventLog.append` 有 seq 校验，但 `loadEvents`/`restore` **只做 zod schema 校验**——`[1,2,1,2]` 这类并发写坏的日志能正常 restore、投影也正常，之后**每条 append 都抛「seq 不单调」** → 会话「**能读不能续写**」，且故障延后到下一次交互才爆
  - 修法：`loadEvents` 加 seq 严格递增校验，读取时 fail loud
  - 2 用例；正常递增日志不误伤

- [x] **成员独立模型（异构议事会，spec 决策 8）** —— 你的问题②
  - 澄清：现有 `provider: 'fresh'|'fork'` **不是模型供应商**，是上下文继承方式；且 `fork` 当前**等价 fresh**（未实现继承 Root 历史），审计标其为死参数（A5）。已加注释如实说明，不再误导
  - 新增 `spawn_teammate(model)` → `TeamService` → `spawnPeer(..., model)` → `createRunPeer` → runner `input.llm.withModel(model)`
  - `LlmClient.withModel(model)`：派生同连接、不同模型的客户端（复用 baseUrl/apiKey/fetch/超时/重试）
  - **动机**（Tianshu `council-routing.ts:19-24`）：同模型自审等于没审——约束席位与提案席位共享同一盲区；换模型才真扩大覆盖面
  - 5 用例（service 3 + E2E 1 + provider 语义 2）；E2E 断言「成员的请求真打到指定模型」；变异验证：忽略 model → E2E 转红
  - **这是 council 的地基**：席位异构能力由它承载

- [x] **字段改名 `provider` → `context`**（消除与「模型供应商」的撞义）
  - 动机：原 `provider: 'fresh'|'fork'` 实为「**上下文来源**」而非模型供应商——名字借用上游 subagent 术语。**一旦引入议会模式，Tianshu council 的 `provider`（真·模型供应商）会与之并存**，两者含义相反，必然误导（我自己就被误导过一次）
  - 现在歧义消除：**模型用 `model`，上下文来源用 `context`**
  - 触及事件契约（重命名既有字段），按 `spec/session-event.md:85` 的演进法则本属破坏性变更 → **但该法则以「已有沉淀日志」为前提，项目未上线故不适用**
  - **同时补了 spec 的漏洞**：法则原文没写适用前提，我这次一度为此设计了兼容层（属对法则的误读）。已补「适用前提：该事件已有沉淀日志；上线前不适用」+ 本次反例
  - 2 用例锁定新字段形态（旧名 `provider` 必须被拒 + model 不进契约）；防回退

- [x] **修 A3：send_message 谎报成功 + getInbox 无已读游标**（审计实测）
  - ① **谎报**：成员跑完后不在运行，工具仍回「已发送」——消息**永不被消费**（死信）而调用方不知情。修：`sendMessage` 返回 `SendResult`（delivered / delivered:false + reason），消息**始终入日志不丢**，但明确告知「待其下次运行时读到」
  - ② **无已读游标**：`getInbox` 每次返全量历史 → 成员每轮 `read_messages` 重读全部旧消息（context 膨胀 + **可能重复执行同一指令**）。修：新事件 `team/inbox-read { member, cursor }` + fold 取 max（单调，防游标回退致重复消费）——**后由决策 27 的 per-message `delivered` 取代**（诊断不变，解法升级）
  - 运行态（`running`）是**进程内豁免**（原则①）：丢了只让 delivered 判定偏保守，不影响真相
  - 7 用例（service 5 + 契约 2）；`read_messages` 读后自动推进游标
  - **测试竞态修正**：其中一条用 `setTimeout(10)` 等成员进入运行态——全量并发跑时飘过一次。改为**确定性同步**（spawnPeer 内发信号），连跑 5 次稳定
  - **A1「常驻成员」仍未做**（见下条）：本次只修「谎报」这个错误行为，未做后台执行/唤醒

- [x] **成员状态模型（durable phase + 派生 status）+ 唤醒（wake_member）** —— 你的判断
  - **病根**：只有一套 `phase`，它回答不了「现在能不能用」——成员跑完后 `phase` 仍是 `active` 却早已不在运行 → `isMember()` 放行 → 消息发给跑完的成员（这正是 A3 谎报的根因）。且「常驻成员」无载体（A1）
  - **对齐 dsh 两套状态**（`types.ts:47-67`）：durable `phase`（落盘）+ 派生 `status`（不落盘，运行时的瞬时事实——落盘即「日志外另存真相」）
  - 派生规则对齐 dsh `roster.ts:145-157`；**运行态优先于 provisioning**（「在跑」比「正在起」更具体）
  - **`wake_member`**：用成员已有会话续跑（上下文保留）+ **自动并入未读消息**（否则永远滞留）；拒唤醒 running（用 send_message）/ failed（名字永久占用）
  - `list_agents` 改显示派生 status + 未读数（Lead 据此知谁忙、谁可唤醒）
  - 10 + 4 用例；变异验证：status 恒 idle / 唤醒不清未读 → 各自转红
- [x] **修我自己引入的回归：并发 spawn 被串行化**
  - B1–B5 的串行化修复把**成员执行**也串了——两个成员本该并行，退化成 `a:start→a:end→b:start→b:end`（实测确认）
  - 修法：串行段只包**短临界区**（校验 + 占名 + 标记运行），**执行放段外**（`runMember`）。跑 LLM 几秒到几分钟不该占着锁
  - 2 用例锁死（真并行 + 并发同名仍只一个成功）；实测恢复 `a:start → b:start → a:end → b:end`

- [x] **修 A4：fold 层校验（投影可信化）**
  - 病根：`fold.ts` 的 team case 全是「覆盖/追加」，**零校验**——而 spec 判据明写「fold：revision 单调、blockedBy 环拒」却只落一半。校验只在 service，而 service 不是唯一写入方（别进程/手写/并发写坏可绕过）→ `log.state.team` 只是「最近写过什么」
  - 修法：fold 层独立校验（revision 连续 / 环拒 / phase 合法跃迁 / context 不可变 / 消息 id 唯一 / teamId 路由），违规 **拒应用 + 记入 `team.failures`**
  - **为何不 throw**：`EventLog` 不变式是 `current === foldSession(events)` 恒成立——fold 对已落盘事件抛错会造成**磁盘/内存分叉**（比 H1 更严重）
  - **不静默**：`list_agents` 显示「⚠ 协作态有 N 条事件被投影层拒绝」——Lead 需知道状态可能不完整
  - 12 用例；变异验证：去掉 revision 校验 → 4 条转红；去掉环检测 → 2 条转红
  - **实证非空转**：用 2026-09-11 组队审查的**真实日志**验证，抓出 2 条违规（三成员并发建任务撞同一 `task-1` —— 即 B1 的真实形态，已于 `abee336` 修复，其历史痕迹被投影层识别）

- [x] **成员后台执行（A1 异步化，spec 决策 13）**
  - 病根：成员执行**同步阻塞** Lead 的 tool 循环（真实使用：一个成员跑 24 分钟，Lead 全程等待）
  - 修法：`spawn_teammate` / `wake_member` 加 `run_in_background`（对齐 subagent 既有惯例）+ 新工具 `member_result` 查产出
  - **关键**：临界区仍在串行段内，**执行放段外**——`wakeMember` 初版把整个 body 包在 `serialize` 里，导致 `background` 形同虚设（实测 5s 超时）。重构为与 `spawnTeammate` 同构
  - **不复用 `AsyncAgentRegistry`**：它的 key 与 `SUBAGENTS_DIR` 绑定（subagent 专属），成员有稳定名字——混用会让两套生命周期纠缠
  - 结果存进程内 Map（原则①豁免）；`getMemberView().status` 仍由 `running` 集合派生，与后台状态一致
  - 9 用例；变异验证：忽略 background / 后台不记结果 → 各自转红
  - **测试竞态修正**：两条用 `setTimeout(50)` 等后台完成 → 改为 `waitForBackground` 确定性轮询（连跑 3 次稳定）

- [x] **修 A6：peer 装配继承缺口**（成员能力应与 Lead 一致）
  - 补继承：`env`（成员此前 system prompt 缺工作目录，对自身环境认知与 Lead 不同）/ `signal` / `askUser` / `askQuestion` / `skills` / `autoRecall` / `onToolCall`·`onToolResult`·`onTruncated`（成员执行对 UI 可见、torn tail 告知）/ `tokenEstimator`
  - **刻意不继承 `autoExtract`**（我的判断，非疏漏）：成员是「被派活的执行体」不是会话终结点——继承则 3 个成员 = 3 次额外 LLM 提取，且写入半成品上下文提取的记忆（与 Lead 重复/冲突）。由 Lead 在 run 末尾统一提取
  - 该判断有**区分性测试**锁死：用 LLM 调用次数判定（4 = 只有 Lead 提取；若成员也提取则 5）。变异验证：加回继承 → 5 → 转红
  - 过程中删掉一条**我自己写错的用例**（toolResultsDir 那条：代码本就传了，是我 LLM 序列没触发 peer 内工具）
  - 5 用例

### 成员生命周期（临时 vs 常驻，2026-09-11 用户澄清）
- [x] **临时 team 成员 + released 墓碑**（契约 `phase` 第四态）
  - 背景：dsh 成员全常驻、`maxMembers` 按「历史累计」——在「QA 拉 3 人查 bug、干完散伙」主场景下**查 10 轮就爆配额**
  - 修法：`phase` 加 `released`（与任务 `deleted` 同构的墓碑）；`dismissMember` 工具（仅 Lead）；名字与额度随之释放（**行仍留日志可审计**）
  - 语义：`failed` 占名（对齐 dsh）+ 不可唤醒；`released` **释放名字**（可重用）+ 终态不可复活
  - 字段区分：`getRoster()`（活跃，额度/`list_agents` 用）vs `getAllMembers()`（含墓碑，审计用）
  - 9 用例（契约 3 + service 6）；变异验证 2 项（名字含 released / getRoster 含墓碑）
- [x] **议会席位常驻 + 场末压缩**
  - 席位是**大罗编制**常设角色：首次 `spawn_teammate` 建立，此后 `wake_member` 复用（与 r2 同机制）——配额只按席位名消耗一次，开多少场都不涨
  - **场末压缩**（用户定）：议会结束对参与席位会话各折叠一次（复用 `compactSession`）。**在场末而非自动**——自动压缩可能在审议中途丢细节；场末如同「开完会写纪要」，且让常驻上下文**以场为界**收敛
  - 2 用例；变异验证 1 项（场末不压缩）
- [x] **两套配额**（用户定 A 方案）
  - `TeamConfig.councilSeats`（缺省 8，独立于 `maxMembers`）；成员事件加 `kind: 'temp' | 'seat'`
  - 额度按 `kind` 分流：`seat` 走 `councilSeats`（超限 `TEAM_SEAT_LIMIT`）/ `temp` 走 `maxMembers`（`TEAM_MEMBER_LIMIT`）
  - 席位由 council 建时标 `kind: 'seat'`——**临时成员满不影响席位，反之亦然**
  - `kind` 是身份字段（与 context 一同**不可变**，fold 校验）
  - 4 用例；变异验证：席位列共用配额 → 4 条转红
- [x] **`dismiss_member` 工具**（本轮语义的模型面出口）
  - service API → 工具（`dismiss_member`，9 工具中的第 8 个）+ `TEAM_PROMPT` 引导「临时成员用完记得散伙；议会席位例外」
  - 3 用例，含「maxMembers=2 下反复建→散 5 轮不爆」的额度回收验证；变异验证：dismiss 空操作 → 3 条转红
  - **至此「临时 team 用完散伙」在产品里可用**（此前只有 service API，LLM 够不到）
- [x] **P2 · `kind` 的可观测暴露** — ✅ 已做（2026-09-12）：`MemberView.kind`（读时派生）+ `list_agents` 区分显示
  - 渲染：`临时成员（用完可 dismiss 释放）` vs `议会席位（常驻，勿释放）`——Lead 据此判断该不该释放
  - 不暴露给 `spawn_teammate`（席位只有 council 能建，防 LLM 烧席位配额）；测试 +2（service 视图 / 工具渲染）
- [x] **P3 · 席位跨会话持久性** — ✅ 已实现（2026-09-12，spec/agent-team.md 决策 28）
  - **席位** → `<项目>/.daluo/seats/<authority>.jsonl`（与主会话同处项目 `.daluo/`，跨进程持久）；**临时成员仍 tmpdir**（用完散伙，持久化只会攒垃圾）——按 daluo 自己的生命周期分流
  - 上游实读：claudecode `utils/sessionStorage.ts:198-257`（会话+子代理 transcript 都在配置目录的项目路径下、子代理嵌套 `<sessionId>/subagents/`，**不是 tmpdir**）；dsh `session-persistence` root 可配
  - 接缝：`kind` 沿 `spawnPeer` 下传 + 路径由装配方注入（`RunPeerDeps.seatLogFile`）——core 不认识项目目录；`verifyPromptPersisted` 探针也带 kind（否则去错路径读回，会误判 failed）
  - 测试 +6（路径解析/归一化/kind 选择/回落 4 + 议会 E2E「席位真落项目目录且全新实例可 restore」+ 隔离修正）；**顺带修**：council E2E 原先没传 `env.cwd`，席位会写进仓库根 → 已隔离到临时项目目录
  - [x] **新发现（独立议题）→ 已修（决策 29）**：临时成员原落**全局 tmpdir**（`tmpdir/daluo-peers/<name>.jsonl`，按名寻址）——不同项目的同名成员撞同一文件（跨项目上下文串味）。修法：临时成员改落 `PEERS_DIR/<项目键>/<name>.jsonl`（`sha1(resolve(项目目录))` 前 12 hex）——仍在 tmpdir（用完散伙，不往项目里攒垃圾），只按项目分桶；`tempLogFile` 由 runner 注入（与 `seatLogFile` 同构）。测试 +8（分桶路径 7 + `tempLogFile` 注入 1）+ E2E 1（两项目同名成员互不含对方 prompt；去掉分桶实测转红）

### Council（议会审议，spec/council.md）
> 定位：**team 之上的编排策略**（席位=成员、辩论=mailbox、否决=任务板），不引入新原语。
- [x] **C1 裁决内核（纯函数）** — `agent/council/plan.ts`
  - `SeatContribution` zod schema（结构化才能裁决）+ `aggregateCouncil`（零 I/O、零 Date、给定输入输出唯一）
  - 三值裁决 **accepted/rejected/deferred**——**不存在 merged 这个值**（「禁止折中平均」的数据结构层保证）
  - 三类冲突来源（**纯结构化比对、零关键词匹配**）：addition id 碰撞且 detail 异 / high 风险 vs 同 itemId 推荐备选 / blocking challenge
  - 防退化：空 id 显式拦截（否则 `includes('')` 永真）；冲突按**无序对**去重（`(A,B)` 与 `(B,A)` 同 key）
  - 不变量：**无静默丢弃**（每条产出恰好 1 条决策）；`deferred ≠ 删除`
  - 法定人数 `⌈2/3⌉`（fail-loud——「没意见」与「没解析出来」必须可区分）
  - 20 用例；变异验证 5 项（乱序 key / 空 id / 去重 / 法定人数 / blocking 登记）
  - **自我纠错**：初版「去重」测试是**空转**（构造的冲突 key 天然不同，去重没被触发）→ 变异验证时暴露 → 补了真能触发的用例（同文 challenge 对同一 objective）

- [x] **C2 两阶段扇出** — `agent/council/plan.ts`（同文件续）
  - `shouldConveneRound2`：**合取条件**（maxRounds≥2 **且** 有冲突）——**无冲突零额外扇出**（退化为单轮，不浪费成员 LLM 调用）；缺省 maxRounds=1 保守不扇
  - `buildRebuttalPrompt`：r2 能看**其它席位**的 r1 摘要（**交叉质询的关键**——「辩论」与「各说各话」的唯一区别，成本只是一次字符串拼接）；只给摘要不给原始产出（带宽裁剪）；空摘要席位不进上下文
  - `resolveConflictsWithRebuttals`：concede/revise → resolved；hold → **persisted（仍硬拦）**；**无表态保持 open**（不因没人理就自动通过）
  - **只追加不改写**：化解依据以 `[r2 收敛]` 追加进 detail，原 detail 保留（「禁折中平均」第二层）
  - 13 用例；变异验证 4 项（恒扇 / hold 放过 / 无表态自动通过 / 收敛改写）

- [x] **C3 blocking 否决状态机** —— ✅ 已实现（`9fc0772`）：`unresolvedBlockingConflicts` + 裁决渲染「⛔ 否决」段；收敛**顺序无关**（任一 concede/revise 即 resolved）
- [x] **C4 工具 `convene_council`** — `agent/council/tools.ts`
  - **长在 team 之上**：席位 = `spawn_teammate`（name=authority、charter=prompt、model 可选）；r2 = `wake_member`（复用同一成员会话）；**不引入任何新原语**
  - 三柱缺省席位（扩张 2 / 约束 2 / 平衡 1）；**扩张与约束分属独立席位**（禁同席「又给又砍」）；平衡柱唯一
  - 编排：r1 **并行**盲出 → 聚合 → 仅「有冲突且 maxRounds≥2」扇 r2 → 收敛 → 渲染裁决
  - 解析失败**单席重试一次**；法定人数不足 → error（不静默降级）
  - **authority 以席位居**（不信模型自报身份——防冒充）
  - **性能修正**：初版 r1 是 `for` 顺序循环 → 5 席 = 5 倍墙钟（实测 566ms）。改 `Promise.all` 并行 → **142ms**。有测试锁死（5×60ms 断言 < 250ms）
  - 12 用例；变异验证 3 项（法定人数 / 重试 / 防冒充）
  - **自我纠错**：防冒充测试初版**空转**（该席位无产出 → 裁决里根本没它的决策条目）→ 补产出内容后 mutant 才被抓

- [x] **议会自审修复**（用 daluo 自己的议会审查 council，产出 9 additions / 5 risks / 3 challenges）
  - **blocking（最高优先）**：`resolveConflictsWithRebuttals` 用 Map（后者覆盖前者）→ **同一份 r1 产出因成员答复到达顺序不同而时放行时硬拦**。实测 `[hold,concede]`→resolved、`[concede,hold]`→persisted。**我没只信它的结论**，实测确认后修：改为顺序无关（任一 concede/revise 即 resolved，对齐 Tianshu `:250-262`）
  - **席位异常未隔离**：裸 `Promise.all` → 任一席位抛错**整场丢裁决**（其他席位产出一起消失）。改为 r1/r2 逐席 try/catch 转失败留痕（对齐 Tianshu 的 `[contribution_failed]`）
  - **`caller` 是死代码**：解构后从未使用 → 授权检查形同虚设（成员可自行召集议会借 `spawnTeammate` 越权扩军）。已接线 + 显式传 `{ caller }`
  - **`plan.ts` 含真实 NUL 字节**：我在 `stableConflictKey` 写分隔符时写成真实 0x00 而非源码转义序列（grep/read_file 无法正常读取该文件）。已替换为转义写法
  - 6 用例；变异验证 3 项（收敛顺序 / 授权 / 隔离）
  - [x] **席位名永久占用致第二次召集必失败** — 已修：成员名带会场序号（`<authority>#<seq>`），序号从日志推（可恢复），**血缘仍用原 authority**
  - [x] **`modelUsed` 缺失致异构不可审计** — 已修：裁决渲染列出每席模型（`元始天尊@deepseek-pro · …`）
  - [x] **席位改名（用户提议）**：`expander/challenger/weigher/guardian/synthesizer` → **道教神系**（元始天尊/灵宝天尊/道德天尊/勾陈大帝/紫微大帝）——产品名「大罗」本就该配道教神系，比借用 Tianshu 的星域名更贴
  - [x] **草案原文在交付面消失** — 已修：有冲突的 id **两侧都渲染**（原文 + 另一方），读者不会把席位版本误当草案
  - [x] **失败原因粒度不足** — 已修：`SeatFailure{kind: 'seat_error' | 'malformed_json'}` 分开列（spec 决策 8 要的「没意见」vs「没解析出来」可区分）
  - [x] **席位改三清三柱（用户定）**：元始天尊（扩张）/ 灵宝天尊（约束）/ 道德天尊（平衡）——5 席降到 3 席，一次议会省 40% 成本

- [x] **C5 E2E** — `agent/council-e2e.test.ts` + runner 装配
  - runner 装配：`createCouncilTool` 仅在 `enableTeam` 时注册（席位就是成员，无 team 则无从 spawn）
  - E2E 2 用例（真 AgentRunner + 真 team + 真 EventLog，仅 LLM mock）：Lead 召集 → **席位真被 spawn**（Root 日志落 `team/member`）→ 裁决回 Lead；否决警告不被吞
  - 变异验证：不装配工具 / 席位不复用 team → 各自全红
  - **待做**：用 daluo team 真跑议会审查 council 实现（详见下）
- [x] **C5.1 议会自审** — 用 daluo 自己的 `convene_council` 审查 council 实现（真跑，3 席位并行）
  - 产出 9 additions / 5 risks / 3 challenges（含 1 blocking）/ 3 alternatives，每条带 `文件:行号` + 实测
  - 已修 6 条（`9fc0772` + `deca02c` + `42e5386`）：收敛顺序相关（blocking）/ 席位异常未隔离 / caller 死代码 / NUL 字节 / 席位名不可重用 / 异构不可审计 / 草案原文消失 / 失败原因未分类
- [~] **C6 执行闭环** — **「裁决 → 任务」已实现**（2026-09-12，spec/council.md 决策 12）；`reconvene`/`obligations` 仍下一期
  - [x] **显式编译 `council_compile_plan`**（用户定：显式而非自动）：从**会话日志**读最近一次裁决（它就是 convene_council 的 tool/result——不为已记录的事再造 `council/*` 事件），把 `mergedItems` 逐条编译为 pending 无主任务（subject 截断 ≤200、description = 标题+细节+`[council:<itemId>]` 幂等标记）
  - 无未化解否决才可编译（对齐决策 7）；itemIds 可只编译几条；重复调用跳过已编译；**只信结构化 verdict，绝不解析渲染文本**
  - 测试 +8（工具 6 + E2E：真跑「召集 → 编译 → 任务板落 team/task」）；`TEAM_PROMPT` 补议会与编译引导（此前议会**无任何提示词引导**）
  - [x] **执行回执 + 义务核验**（2026-09-12，spec/council.md 决策 13）——补齐 C6 的**前提**
    - 新事件 `team/task/result`（**独立事件**，不塞进 team/task 的 CAS 快照）：结论 summary + 证据 evidence（命令/exitCode）+ 度量 metrics + error + `by`（身份 id）；status 三态含 **interrupted**（≈ claudecode 的 killed）
    - **完成门**：`complete` 要求「最近回执 status=completed」→ 否则 `TEAM_TASK_RESULT_REQUIRED`（「完成了」不能只是一句话）；failed/interrupted 不解锁完成
    - **义务核验**：任务 `obligations: string[]`（create/edit 声明）→ `complete` 时逐条比对回执证据（**逐字相等**且 exitCode=0）→ 未覆盖则 `TEAM_TASK_OBLIGATION_UNMET` 并点名
    - 边界如实标注：核验的是「声明 vs **自报**证据」，不保证证据未伪造——服务**不自己跑命令**（跑命令要走 bash 的 policy/沙箱）
    - 参考实读：claudecode `agentToolResultSchema`（结论+度量）/ 4 态 / `extractPartialResult`（没干完也交回执）；dsh 任务板**无回执字段**（本条无现成范式）；OpenAI handoff 默认**整段接管**（反面参照 → 回执取紧凑但留追溯入口 `by`）
    - 测试 +17（service 7 / 工具 5 / 契约 3 / 既有 complete 调用点补回执）；`task_report` 工具 + `team_task_get` 渲染回执与义务；提示词引导待后续
  - [x] **`reconvene`（执行失败复议）**（2026-09-12，spec/council.md 决策 14）：新工具 `council_reconvene({taskId, seats?, maxRounds?, timeoutMs?})`
    - 把**失败回执**作为既定事实喂回议会（待审草案 = 该任务本身 + `【失败回执】{error??summary}`）；**只复议 `failed`**（interrupted 是被叫停，不是干不成）；轮数缺省 2（复议默认允许交叉质询）
    - **只读编排**：不改任务板/原任务状态，产出新裁决交回 Lead（再走 compile/edit/reassign）
    - 编排抽成 `runCouncil()`——召集与复议共用一条流水线（并行盲出/隔离失败/法定人数/条件 r2/场末压缩），复议只换了草案与轮数缺省
    - 测试 +4（复议产出含失败回执 / 只认 failed 三态 / 未知任务 / 非 Lead）；`TEAM_PROMPT` 补回执与复议引导
  - **C6 三块（编译 / 回执+义务 / 复议）全部完成**；`obligations` 的「服务自己跑命令」刻意不做（跑命令要走 bash 的 policy/沙箱，spec 决策 13 已记边界）
- [x] **C7 议会成本/超时护栏** — ✅ 已实现（2026-09-12）：席位后台执行 + 单席位限时 + 超时**中断止损**
  - 席位走成员 `run_in_background`（决策 14）+ `waitForMember` 限时收；工具参数 `timeoutMs`（缺省 300s / 上限 3600s / 下限 100ms）
  - **超时 → 主动 `interruptMember` 止损**（只放开等待不叫停，LLM 照样烧钱）；失败分类新增 `kind:'timeout'`（与 seat_error/malformed_json 可区分）
  - 法定人数照常判：个别超时不影响裁决（其余产出不丢）；全部超时 → error 且点名 timeout
  - **不自动重试超时席位**：超时的含义就是「已跑满预算还没回来」，再给一轮等于没预算；要复议显式传 `maxRounds:2`
  - 测试 +2（单席超时 + 全席超时）；spec/council.md 决策 11 + 约束表 + 判据同步
- [x] **C8 议会产出的结构化出口** — ✅ 已实现（2026-09-12）：`output = { rendered, verdict }`
  - `verdict = { mergedItems, decisions, conflicts, vetoes, failures, seats, round2Used }`——`vetoes` 非空即「未通过」，调用方不必解析文本
  - `rendered` 与 `verdict` **同源**（同一份 aggregate）→ 不可能「文本说通过、结构说否决」
  - 这是 **C6 的前置**（「裁决 → 编译为可执行任务」需要程序化出口）；选**结构化返回值**而非 `council/*` 事件：Lead 要在**同一回合内**消费它（事件要跨回合读日志）
  - 测试 +2（rendered/verdict 同源 + vetoes 程序可判）；spec/council.md 决策 10 同步

### Agent Teams 对上游（dsh）差异待办
> 来源：真实组队审查产出 `.scratch/team-review/ref-dsh.md`（189 行，每条带 `文件:行号`）。
> **2026-09-11 核对**：逐条验证仍属实（`writeScope`/`wait_agent` grep=0、`team_task_list` 参数为空对象）。
>
> **优先级**（按「真实使用会不会踩」排）：
> - **P1 会踩**：~~`writeScopes`~~ **✅ 已做** · ~~`wait_agent`~~ **✅ 已做**（2026-09-12，两条 P1 清空）
> - **P2 体验**：~~身份靠名字~~ **✅ 已做** · ~~`task_list` 无过滤~~ **✅ 已做**（2026-09-12，两条 P2 清空）
> - **P3 增量**：~~动作面（`release`/`reopen`/`edit`）~~ **✅ 已做** · ~~`interrupt_agent`~~ **✅ 已做**（2026-09-12，P3 亦清空；仅剩 `provisioning 崩溃对账` 为下一期）
> - **已决定不做**：`provisioning 发消息约束`（理由见该条）
- [x] **成员 `description`（R2 的另一半）** — ✅ 已实现（2026-09-12，对齐 dsh `roster.ts:258`）
  - 契约 `TeamMemberSchema.description`（缺省 `''`）；`spawn_teammate` **必填**（≤200）；`MemberView.description` + `list_agents` 显示「职责」
  - council 席位填 `${pillar}柱：${charter}`；description 进**身份不可变集**（阶段事件改它 → fold 拒，防全量快照丢字段）
  - 测试 +9；spec 决策 26 同步
- [x] **任务 `revision` 起点对齐（create=1）** — ✅ 已实现（2026-09-12，对齐 dsh `task-board.ts:62` + `projection.ts:265-270`）
  - 契约 `.int().positive()`；create 落 1；fold 首现校验 1（此前 0 起）
  - 语义更准：0 是「还不存在」，与「已建」区分；CAS 以 1 为首个合法 expectedRevision
  - 测试：既有断言整体 +1 迁移 + 新增 2 条；spec 决策 25 同步
- [x] **成员失败原因 `error?`（R2 的 error 部分）** — ✅ 已实现（2026-09-12，对齐 dsh `roster.ts:297,425`）
  - `TeamMemberSchema.error?: string`：`phase: 'failed'` 时落失败原因；`MemberView.error` 透出，`list_agents` 渲染「失败原因：…」（对齐 dsh diagnostics）
  - 测试 +4（service 1 / 工具 1 / schema 2）；spec 决策 24 同步
- [x] **任务文本双段 `subject` + `description`（T7 另一半）** — ✅ 已实现（2026-09-12）：对齐 dsh `types.ts:78` + `task-board.ts:63,149-158`
  - 契约 `TeamTaskSchema.description`（缺省 `''` 兼容旧事件）；`edit` 并入 description（三项至少一项）
  - `team_task_create` 的 subject 与 description **都必填**（≤200 / ≤16384，对齐 dsh `requiredText`）
  - **新增 `team_task_get`**（dsh 有）：列表里 description **截断 120 字符**（上限 16k 全渲染会灌爆 context），要全文用 get
  - 分层说明：dsh 在命令层强制，daluo 的输入校验统一在工具层（与 subject/name/prompt 一致）
  - 测试 +13（工具 4 / schema 2 / service 2 / 既有调用点补 description）；spec 决策 23 同步
- [x] **依赖图/作用域校验细节对齐 dsh**（2026-09-12，实读 `task-graph.ts` / `validation.ts`）
  - **duplicate blocker 拒**（`TEAM_INVALID_ARGUMENT`，对齐 dsh `task-graph.ts:40-42`）——此前 create / set_dependencies 静默接受重复前置（不影响环检测，却让 `blockedBy` 失去集合语义）
  - **`writeScope` 前导 `./` 只剥一次**（对齐 dsh `validation.ts:27` 的 `^\.\//`）：`././a` 剥后剩 `.` 段 → 拒，不再层层宽容
  - **重叠告警只与在办任务比**（对齐 dsh `task-board.ts:279`）：两条都没开工只是排期重叠，喊早了会让告警贬值
  - 测试 +5（service 4 / 纯逻辑 1 改写）；spec 决策 22 + 决策 16 修订
- [x] **投影层零校验（P5/V1）** — ✅ 已修 `6850809`：fold 层独立校验（revision 连续 / 环拒 / phase 跃迁 / 身份不可变 / 消息 id 唯一 / teamId 路由），违规**拒应用 + 记入 failures**（不 throw——保 `current===foldSession(events)` 恒成立）
- [x] **task id 复用风险（P10）+ 消息 id（M3）** — ✅ 已修：改「已有 id 的**最大编号** + 1」（单调不回收，对齐 dsh `nextTaskNumber`）；id 空间耗尽 fail loud
  - **口径修正（subagent 探针验证，非盲从审计）**：审计说「墓碑导致 length 回旧值 → id 复用」**不可复现**——fold 保留墓碑，id 空间恒连续，`length+1 === max+1`。真实缺陷在 **`length ≠ max`** 的接缝（他方写入 / 跨版本日志 / 未来裁剪墓碑）：此时 length 派生的 id 会回填旧号段 → `team/task` 被同 id fold **静默覆盖**、`team/message` 被 fold **拒收**（消息永久丢而服务仍报「已送出」）。已在该接缝上构造测试证明
- [x] **CAS 并发保证弱（V2）** — ✅ 已修 `abee336`：`TeamService.serialize` 串行执行体（临界区在内、执行在外）；并发建任务撞 id / 同 revision 双成功 / 名额绕过 / 造环 全部修
- [x] **消息投递语义（M1/M2/M13）** — ✅ 已对齐（2026-09-12，spec 决策 27；`dfc8b90` 为前半程）
  - **两事件**：`team/message/queued`（durable 入队，先于投递尝试；原单事件 `team/message` 改名）+ `team/message/delivered { messageId, targetId }`（**目标真收到**才写）
  - **pending = queued − delivered** 取代已读游标（`team/inbox-read` 移除）：per-message 确认比「前缀 N」精确（部分消费/乱序都不失真）
  - **触发点差异（如实记录）**：dsh 的 delivered 来自 live steer / 冷恢复读回；daluo **无 mid-turn steer**（成员回合不可注入），故触发点是目标**真消费**时（`read_messages` / 唤醒并入 prompt）。语义一致：delivered ⟺ 目标已收到
  - **发送返回** `{ id, status:'queued', targetRunning }`：恒 queued（不谎报 dsh 的 accepted）；`targetRunning` 只是进程内观察，非投递凭证（审计 A3 的诚实性延续）
  - **待收上限** `maxPendingMessagesPerMember`（缺省 64 → `TEAM_MAILBOX_FULL`，对齐 dsh `mailbox.ts:123-129`）——闭掉 M7 的「per-member pending 队列上限」
  - 投影层校验：delivered 必须先 queued 且 targetId 相符（对齐 dsh「delivered before queueing」）；重复确认幂等
  - 测试 +9（service 4 / 契约投影 5）；spec 决策 27 + 决策 10/20 修订
- [x] **消息 id 派生自长度（M3）** — ✅ 已修（`929b246`）：改「已有 id 的最大编号 + 1」（单调不回收，对齐 dsh `nextTaskNumber`）；id 空间耗尽 fail loud
- [x] **成员身份靠名字（R1/M4/M5）** — ✅ 已实现（2026-09-12）：身份 id + 名字只是标签（spec 决策 20）
  - `member.id = mem-<n>`（**单调不回收**）；名字降级为**活跃期唯一**的可重用标签；Lead 保留 id `lead`（不在花名册但可收发）
  - `team/message` 加 `senderId/targetId`（寻址与审计）+ 保留 `*Name` 作投递时标签；`team/inbox-read.member` → **`memberId`**（游标按身份记）
  - **实证修掉一个真 bug**：fold 原先按**名字**建成员索引 → 「释放后同名重建」被投影层判「墓碑复活」整条拒收（实测 `roster=[]`、`phase=released`、2 条违规），而 `spawn_teammate` 却回报成功。改按 **id** 建索引后，同名新身份正常进投影
  - 收件箱/已读游标按身份隔离：新成员**不继承**前任的消息与已读位置；历史消息在名字重用后**不失指**；唤醒复用同一身份
  - 测试 +20（契约 6 / service 13（含 6 条身份行为）/ 工具断言强化）；spec 决策 20 + 事件表 + 判据同步
- [x] **complete 状态前置（T12）** — ✅ 已修：须 `in_progress` 才可 complete（pending 无主任务不可直接完成——否则「谁做的」无从追溯）
- [x] **reassign 状态流转（T9/T10）** — ✅ 已修：指派即 `in_progress`；指派给空 = **解除指派回 pending**；已完成任务不可再改派（新增 `TEAM_TASK_INVALID_TRANSITION`）
- [x] **输入长度上限（V5/T7）** — ✅ 已修：`boundedStr` 校验（name ≤64 / subject ≤200 / prompt ≤16384 / 消息 ≤65536，对齐 dsh `requiredText` + `maxMessageBytes`）。**理由**：事件日志是唯一真相，一旦写入不可回收——超长文本无限写日志是真实风险
  - **未做**：kebab-case 格式校验 + 保留名（`lead` 不可注册）
- [x] **消息大小限制（M7 部分）** — ✅ 已修：单条消息 ≤65536 字符。**未做**：per-member pending 队列上限（daluo 无 pending 队列概念——消息直接落日志）
- [ ] **provisioning 发消息约束（M10）** — *已决定不做（2026-09-11，理由如下；2026-09-14 复核仍维持）*
  - dsh 要求 target `phase === 'active'`；daluo `isMember` 只排除 `failed`/`released`（provisioning 中也能发）
  - **不做的理由**：daluo 的 provisioning 是**极短暂**的瞬时态（spawn 期间），且 `sendMessage` 现会**如实报告未投递**（决策 9）——谎报问题已解。收紧成「只准 active」反而会让「成员正在启动时给它发消息」变成**硬错误**，而那条消息本可滞留待读
  - **重新评估的触发条件**：若 dsh 侧出现依赖此约束的真实场景（或 provisioning 时长显著增加），再对齐
- [x] **动作面缺口（T5）** — ✅ 已实现（2026-09-12，**实读 dsh** `task-board.ts:126-192` + `types.ts:180-189` 后对齐）：动作集 = dsh 的 8 个
  - 新增 `release`（**owner 自己可退**在办任务→pending 清 owner；此前只有 Lead 专属 reassign 能解除指派）/ `reopen`（completed→pending 清 owner，可再 claim）/ `edit`（owner 或 Lead，`subject`/`writeScopes` 至少给一项）
  - **删掉自造的 `set_write_scopes`**：dsh 用 `edit` 覆盖同一件事，两套并存会分叉（本次一并迁移测试）
  - 顺带对齐 dsh `task-board.ts:188`：**reassign 指派被阻塞任务 → 拒**（指派即开工，不可假开工）
  - 授权三元组对齐 dsh：claim 任意成员（须 ready）/ 其余 owner 或 Lead / reassign 仅 Lead
  - `edit` 的 `description` 编辑面**留白**：dsh 分 subject(≤200)/description(≤16384) 两段，daluo 无 description 字段——补该字段时并入 `edit`，不新开动作
  - 测试 +14（service 9 / 工具 6，含 8 动作枚举断言）；spec 决策 21 + 判据同步
- [x] **`writeScopes` 缺失（T6）** — ✅ 已实现（2026-09-12）：任务级写作用域 + 归一化 + 重叠告警
  - 纯模块 `session/team-write-scope.ts`（零 import，放 session 层避免 fold 反向依赖）：`normalizeWriteScope`（反斜杠→正斜杠 / 去前导 `./` / 去尾 `/`；**拒**绝对路径·盘符·`.`·`..`·空段）+ `scopesOverlap`（路径段前缀：`src` vs `src/a.ts` 重叠、`src` vs `srcx` 不重叠）
  - 契约 `TeamTaskSchema.writeScopes: string[]`（缺省 `[]`，演进加入）；fold 投影层**独立再校验**（未归一化/逃逸 → 拒应用 + 记 failures）
  - service：`createTask(writeScopes)` + `updateTask(action:'set_write_scopes')` + `writeScopeWarnings()`（只比对**活跃**任务；已完成/已删除不参与、不可改写作用域）
  - 工具面：`team_task_create(writeScopes)` / `team_task_update(set_write_scopes)` / `team_task_list`（回包与列表尾部渲染告警——模型面可见）；非法作用域 `TEAM_INVALID_WRITE_SCOPE` fail loud（不静默丢弃）
  - **advisory 不阻塞**（对齐 dsh `task-board.ts:271-296`）：重叠仍可建任务，只提示 Lead 协调
  - 测试 +36（纯逻辑 15 / 契约+fold 5 / service 10 / 工具 6）；spec 决策 16 同步
- [x] **task 列表无过滤/分页（T14）** — ✅ 已实现（2026-09-12）：`queryTaskBoard({status?, ownerName?, ready?, limit?, offset?})` + 工具同名参数
  - `ready` 读时派生（blockedBy 全 completed；不改落盘快照，对齐 `MemberView.status` 的派生原则）；`TaskView.ready` 只在 pending 上标注「就绪可认领」
  - 缺省 limit **50** 防整表灌爆 context；`hasMore` 时提示 `offset` 翻页；「过滤无命中」与「板为空」**分开告知**
  - 过滤在 service（单一真相），工具只传参；测试 +10（service 6 / 工具 4）；spec 决策 18 同步
- [x] **无 `wait_agent`（M11）** — ✅ 已实现（2026-09-12）：成员后台执行后的**等待**（对齐 dsh `TeamActivity` one-shot waiter）
  - `TeamService.waitForMember(name, timeoutMs)` / `waitForAnyMember(timeoutMs)` + 工具 `wait_agent(name?, timeoutMs?)`
  - 语义：已有终态**立即返回**（不无谓阻塞）/ 在飞与超时赛跑（超时返回 `running` **非错误**——活还在干）/ 未在跑 → `idle` / 不传 name 等任一
  - 进程内 `backgroundRuns: Map<name, Promise<void>>`（原则①豁免）；超时定时器总 `clearTimeout`（不吊住事件循环）；缺省 120s · 上限 600s（对齐 bash 惯例）
  - 工具面 + `TEAM_PROMPT` 引导（`wait_agent` 与 writeScopes）；测试 +12（service 8 / 工具 4）
- [x] **无 `interrupt_agent`（M12）** — ✅ 已实现（2026-09-12）：打断正在跑的成员（对齐 dsh `interrupt`，**保留 inbox**）
  - 仅 Lead（控制面）；未在跑 → `TEAM_MEMBER_NOT_RUNNING`；**不落 `failed`**（failed 永久占名，中断后应可再唤醒）；inbox 与已读游标原样不动
  - 后台结果新增 `interrupted`（与 `failed` 区分）；首轮未跑完 → `phase` 停在 `provisioning`（从未激活，非谎言），仍可 `wake_member`
  - 实现：`TeamService` 每次成员执行登记 `AbortController`（进程内运行态，原则①豁免）→ `spawnPeer(..., signal)` → `peer.ts` → runner 贯穿到成员会话（**落地 spec 决策 15 声称的 signal 继承**）
  - **修一个真 bug**：原用「条件展开数组」拼 spawnPeer 参数——`model` 缺省时 `signal` 会落到 model 位（中断信号静默丢失）。改正为显式按位传参
  - 测试 +10（service 7 / 工具 4，含「中断不落 failed」「inbox 保留」「越权拒」）；spec 决策 19 + `TEAM_PROMPT` 引导同步
- [x] **配置边界校验（V4）** — ✅ 已修：`positiveLimit`（构造时 fail loud，测试遍历 `[0,-1,1.5,NaN,MAX_SAFE_INTEGER+1]`）。**理由**：`0` 不是 undefined，`?? 默认值` 兜不住——坏配置会静默生效成「任何操作都撞上限」




### CLI / 产品
- [x] **B1 CLI 完整形态** — `spec/b1-cli.md`，commit `ebc39fb`：daluo ls 会话列表 + 错误分类 + usage 完善
  - daluo ls：listSessions 列历史会话（fold 态末条消息摘要，真用核心）+ lastActive desc + 单会话损坏 [corrupt] 容错
  - classifyCliError：config(exit 3)/corrupt(4)/network(1)/timeout(1)/unknown(1)，沿 error.cause 判定；顶层 catch 打 hint + exit code
  - usage exit 2；cli-shared 抽 daluoDirOf/sessionsDirOf；ls.test 9 + errors.test 6 全绿
- [x] **B2 TUI / B3 server**（product-v1 换壳生长点）：B2 ink 交互面板 `0a338c1`（spec/roadmap B2 节，含 `daluo tui` headless）；B3 server 最小 HTTP 壳 `118e260`（spec/b3-server.md，外部可调 agent 会话 + /sessions 列表）

### C3 演进：write/edit 后置诊断注入（compat C3 后续小闭环）
- [x] **write/edit 后置 LSP 诊断** — spec/c3-lsp.md 演进，commit `ac95308`（core）+ `2dbd5a2`（产品接线）
  - dispatch 成功钩子调 afterEditDiag probe → LSP 诊断并入 tool/result.output（决策真相随 fold→to-llm 透传下轮、可重放；契约零改动无新 SessionEvent）
  - lsp/manager.ts 抽 LspServerManager/LspServer（lsp 工具与 probe 共享进程防双 spawn + ensure 并发去重修双开竞态 + languageId 映射）；client.waitForDiagnostics（FIFO 永不 reject）
  - DALUO_LSP_SERVERS env 宽松装配（run/chat/tui 会话共享 server、server 注入接缝）；未配置零回归
  - lsp 系 +27 用例（wait 5/diag 10/env 6/dispatch 5/E2E 1）全绿 + 真 demo server E2E（write BROKEN→块、edit 修复→空）

### C2 演进：remote streamable-http + 产品多 server 装配
- [x] **MCP remote http + 多 server 装配** — spec/mcp-client.md 演进，commit `13a1d50`（core）+ `42c6208`（产品）
  - McpRpcClient transport 抽象（stdio + http 共用 seam）；McpHttpClient streamable-http（JSON/SSE 双响应、session 头、超时、fetch 注入）
  - 工具名 mcp__<server>__<tool>（serverName 显式才前缀，单 server 保 raw C2 兼容）；DALUO_MCP_SERVERS env 宽松逐条跳过坏 entry（一条坏不杀全）
  - 产品 mcpAssemblyFromEnv 并发装配 run/chat/tui（坏 server warn 跳过不杀会话）；server 包注入接缝（tools 注入数组宿主自组）
  - 测试 +17（http 8 / env 5 / 命名空间+http E2E 融入 / cli assembly 4）；C2 老 5 用例语义保持；真 demo remote HTTP MCP server（json/sse 变体）真跑

### 工具对齐（5 批程序，spec/plan；逐批交付）
- [x] **批1：LSP 单 manager 收敛 + lsp 工具接产品** — spec/c3-lsp.md 演进2，commit `741a2f1`（core）+ `ba05e29`（cli）
  - `createLspAssembly(configs) → {tool, probe, close}`：单 manager 两消费者（lsp 工具 + 后置诊断 probe 共享 server 进程）；删两个 config 版工厂（消除双 spawn）
  - `assembleTools({cwd, env, memory})`：daluoTools + LSP + MCP + 记忆一处收口（run/chat/tui 消费；server 保留注入接缝）
  - policy：lsp 并入路径门（cwd 白名单）；测试 +8（manager 单 spawn/close、cli 装配 3、policy 2）；404 绿
- [x] **批2：进度+交互+网络** — `34d6ac5`（todo）+ `f2588f5`（ask_user_question）+ `4d980bf`（web_fetch）
  - todo：`todo/update` 事件（全量替换）+ fold 投影（compaction 不触碰）+ todo_write 工具 + TODO_PROMPT 指引
  - ask_user_question：askQuestion 通道（与权限 confirm 分离）+ 工具运行内装配（无通道=不注册）+ chat readline
  - web_fetch：SSRF 防护（禁私网/元数据/IPv6 内嵌 v4/pin 直连防 rebinding）+ 工具内置；web_search 不引第三方 provider（切官方模型后按模式 2 接）
- [x] **批3：编辑+会话检索** — `73d783c`（multiedit）+ `af135a6`（session_search）
  - multiedit：抽 edit-core.applyEdits 共享引擎；两阶段原子（任一 op 失败零写盘）；dispatch/policy 多 path 支持
  - session_search：扫 sessions/*.jsonl 抽 user/assistant 文本，复用 memory splitQueryTerms 打分；只读派生不建索引（实现选择，非红线——见 `spec/derived-index.md`）
- [x] **派生索引：session_search FTS5 索引** — 首个派生索引实例（`spec/derived-index.md` C1–C7 落地）
  - `search/gram.ts` n-gram 分词（C7）：相邻二元组 + FTS5 **短语查询** == 子串匹配——中文「搜索」命中「会话搜索功能」、latin 「test」命中「vitest」（**dsh 的 unicode61 两者都做不到**）；索引侧额外收单字（前置以保二元组相邻）
  - `search/derived-index.ts` 通用派生索引（C1–C6）：懒开 `ensure` + 指纹 `mtimeNs:size:ino` 变化检测 + 全量替换（**永不写子集**，防 Tianshu 投影中毒）+ 同事务写（只落后不超前）+ `application_id`/先拒绝后写 + `node:sqlite` 零依赖
  - `session/search-index.ts` 域适配；`session/search.ts` 召回/排序**解耦**（索引只换召回来源，`scoreDocs` 单一实现）
  - 装配 `cli-shared.ts`：`DALUO_SEARCH_INDEX=off` 关闭、缺省开启、fail-soft 回落扫描（不可用零降级）
  - 测试 68 例（gram 18 + derived-index 19 + search-index 16 + CLI 装配 16，含 C1「索引召回不漏扫描命中」与「删库重建结果不变」）；全量 661 绿
  - **不做 memory 索引**：`recallRanked` 遍历已在内存的 fold 态，加索引反而多一次往返（负收益）
- [x] **批4：计划模式+目标** — `720f857`（plan 模式 + goal）  - plan/mode + goal/set 事件（fold state.planMode/state.goal）；enter/exit_plan_mode 工具对 + goal 单工具 operation 判别
  - 只读约束经决策点（ToolPreExecution.mode → policy plan 分支）；动态 context 块注入 plan-mode/goal（状态提醒）
  - 自审修正 `286ca2c`：readOnly 语义澄清 = 无外部世界副作用——goal/todo 会话元数据写在 plan 模式放行（对齐 enter/exit）
  - 主动引导 GOAL_PROMPT/PLAN_PROMPT（capability goal/plan 装配，对齐 todo/memory——否则 goal/plan 工具形同虚设）- [x] 批5：bash run_in_background + task_output/stop（进程内 registry）— `82da0a1`
  - BackgroundRegistry 模块级单例（进程内运行态豁免，原则①豁免条款首落地）；taskId 进程级递增唯一
  - bash run_in_background 参数（spawn 非阻塞返回 taskId，沙箱一致）；task_output/task_stop 静态工具进 daluoTools
  - 豁免边界：进程句柄+缓冲豁免进日志；tool/result（启动/查询/停止）正常落日志可重放；无新 SessionEvent
  - 主动引导 TOOL_PREFERENCE_SYSTEM「长任务用 run_in_background」；输出缓冲有界（256KB 截断尾部）

### 工具注册表 + 元数据 + waterfall（对齐上游 dsh/sirius-base，spec/tool-registry.md）
- [x] **批 A** `6add4eb`：Tool 元数据字段（readOnly/pathScoped/fileAccess/shell/capability）+ ToolRegistry（scope 链 + restrict 跨链 + schemas 模型面白名单）
- [x] **批 B** `127e607`：policy 读 meta 消 5 处名字 if
- [x] **批 C** `71f9672`：file-gate/dispatch 查 fileAccess.op 消 9 处名字 if
- [x] **批 D** `40a4199`：runner/request-step 注册表装配消 5 处装配/判别 if
- [x] **批 E** `453c078`：waterfall 三阶段（tools/pre-execute·execute·post-execute）替代 before/tool + 哨兵 + afterEditDiag 注入

## 待办（重构欠账——代码质量收敛）

- [x] **内核边界收敛①：eval harness 搬出 core**（2026-11-05，架构审计第 1 刀）—— **已落**。
  - **判据**：「删掉它，agent 还能不能跑完一轮」——eval 删了照跑，是仓级工具（唯一消费者 `scripts/run-evals.ts`）；
    core 契约面（`index.ts` / `internal.ts` / `api-surface.json`）对它零引用（审计时逐项核实）。
  - **落法**：`packages/core/src/eval/{harness,case}.ts` → `scripts/eval/`（git mv）；判据随迁
    `packages/core/test/eval/harness.test.ts` → `packages/core/test/scripts/eval-harness.test.ts`
    （与 module-hygiene.test.ts 同款的 scripts 判据位）；`run-evals.ts` 改引 `./eval/harness.ts`；
    side-channel / corruption-policy 两注册表**摘除** eval 条目（扫描面 = 第一方包 src，搬进 scripts/
    后与 record-session-fixture.ts 等仓级脚本同分类），spec 侧 `eval-harness.md` 补演进、
    `corruption-policy.md`（19→18 文件）与 `side-channel-fail-safe.md` 各补演进。
  - **验证**：`npm run check` 全绿（typecheck + 全套闸 + vitest 6000+ 条）；eval 判据 12 条全过 +
    `npm run eval` 三条用例全过（提示规模 1921/1807/2046，均在基线上界内；与 spec 旧记 1926/1811/2051
    差 ~5 token 是 worktree 路径更短所致——cwd 嵌进系统提示，非回归）。
- [x] **内核边界收敛②：computer-use 拆成能力包**（2026-11-05，架构审计第 2 刀）—— **已落**。
  - **判据**：同①——CUA 删了照跑（env 门 `DALUO_COMPUTER_USE` 缺省 off ⇒ 装配返回 undefined），
    桌面控制是**偏好**不是正确性。拆成 plugin 不成立（TUI 消费 `cuaConsent.setAsk`、server 也要
    装配）⇒ 形态是 core 与 server 之间的**能力包**：层序 `core → computer-use → server/cli`。
  - **落法**：`packages/core/src/computer-use/cua-driver.ts` → `packages/computer-use/`（git mv，
    687 行）；新入口 `createComputerUseForWorkspace` 收口目录约定（cua-images / cua-apps.json）；
    core `internal.ts` 补两条**显名**导出（原子写 + describeBlocks/McpContentBlock——显名遮蔽
    mcp/client.ts 已再导出的二义名）；三载体接线（cli-shared setupSession / cli mcp / server
    buildTools+switchRoot+close）；`@trycua/cua-driver` 的 optional 声明**跟包走**（`scripts/build.ts`
    的 union 清单加 computer-use——漏了它构建写回会把 cli 的 optionalDependencies 洗掉，
    `build-externals.test.ts` 两条红证抓到后补）；架构闸 layerOrder 插入 + notes 登记第 2 刀；
    spec 侧 `mcp-client.md` 补演进节、`tech-stack.md` 可选依赖节补声明家搬迁、
    `source-budget.json` server.ts 入账（4632→4649，按根缓存装配的载体接线）。
  - **验证**：`npm run check` 全绿（6024 条）；P0 层序闸红证——临时摘 layerOrder 声明 ⇒
    `[undeclared-package]` 两条红（来源包/目标包各一），恢复后 exit 0。行为不变承诺：env 门、
    目录约定、瘦安装语义（optional + 缺包 fail loud 指路）逐字保留；MCP 暴露面与 agent 面同源
    （`daluo mcp` 与 run/chat 共用同款装配——声称有 X 就真拿得到 X）。
- [x] **内核边界收敛③：terminal 拆成能力包**（2026-11-05，架构审计第 3 刀）—— **已落**。
  - **判据**：同①——terminal 删了照跑（`bash` 记不住 `cd`，但一轮 agent 照样能完），终端是偏好
    不是正确性。形态是能力包而非 plugin：server 的网页面板直接消费 `TerminalRegistry`（HTTP
    载体不走 plugin 机制），模型侧工具与面板会话共用同一份会话机制 ⇒ 层序
    `core → computer-use → terminal → server/cli`。
  - **契约跟搬**（用户拍板）：core 公开面 26 个终端符号（TerminalRegistry / TerminalSession /
    ansi 四件 / rc 四件 + 全部类型）整体迁至 `@daluo/terminal`，**不留垫片**——api-surface.json
    快照 diff 401→375（纯删除）；唯一 SDK 消费者 `server.ts` 同 commit 改 import。
  - **落法**：`packages/core/src/terminal/`（七文件 1985 行）→ `packages/terminal/src/`，
    `agent/tools/terminal.ts`（231 行）→ `packages/terminal/src/tool.ts`（git mv ×14 含六份判据）；
    core `internal.ts` 摘 4 行 `export *`、补 2 条显名导出（`defaultShell` / `删目录并核实`）；
    三载体接线（cli setupSession / cli mcp 暴露面同源 / server buildTools——agent 面常驻）；
    node-pty 与 `@xterm/headless` 的声明跟包走（core 依赖面只剩 cordis+zod）；
    `externalDeps()` union 清单加 terminal、cli manifest 的 `@daluo/terminal` 落 devDependencies；
    **全仓结构门**（「沙箱只有一处缝隙」）从 terminal-tool.test.ts 移入 core 的
    sandbox-cloud.test.ts 并扩射程到六包 src（仓级判据留在 core），包内另立包内版
    （session.ts 是包里唯一 sandboxLaunch 消费者）；三张注册表扫描面补 computer-use + terminal
    （第 2 刀的盲区一并补上）；spec 侧 web-terminal.md 演进节 + tech-stack.md + source-budget 改址。
  - **验证**：`npm run check` 全绿（527 文件 / 6025 条）；P0 层序闸红证——摘 layerOrder 里
    terminal ⇒ `[undeclared-package]` 两条红，恢复后 exit 0。自然触发红证四条：预算棘轮 2
    （server.ts +5 接线、session.ts 改址需注记）、模块卫生 1（@xterm/headless 幽灵依赖——
    原先蹭 core 声明）、build-externals / build-sdk-manifest 3（node-pty 版本真源搬家 + SDK
    optional 面为空的新事实），全部按口径修后转绿。行为不变：terminal 工具仍常驻装配（agent
    面、MCP 面、server 面三处同有）；PTY 缺失时 fail loud 指路 bash 的语义逐字保留。
- [x] **内核边界收敛④：事件词汇表冻结**（2026-11-05，架构审计第 4 刀）—— **已落**。
  - **判据**：SessionEvent 的 type 集合是内核契约的收口点——第 ⑤ 刀要拆 memory 引擎
    （`memory/extract` 事件留内核、引擎下沉），词汇表先冻结再动引擎，拆的时候才不会顺手漂移
    （漏事件 = fold 缺账；多事件 = 契约膨胀，每个 type 都是读侧永远的债）。
  - **落法**：`packages/core/test/session/event/vocabulary-freeze.test.ts`——**双向集合冻结**
    （非只数数：多一条红「契约膨胀」、少一条红「旧日志读不回」，防静默换词）；基线 45 条
    2026-11-05 冻结时点从 `SESSION_EVENT_TYPES`（union 派生，单一来源）逐字誊抄；
    第三条用例钉基线自身健全（45 条/无重复/已排序——表塌了或抄错了比对就是假绿）；
    变更账随行（动表必须同 commit 留 why）。新事件入表三步：spec 演进节 + 基线更新 +
    变更账；退役要先给迁移/兼容故事。
  - **验证**：红证双向（规则必红过）——联合塞 `zzz/gate-proof` ⇒ 红「冒出了基线外的 type」；
    静默删 `command/done` ⇒ 红「少了基线里的 type…旧日志读不回」；恢复后 3/3 绿。
    `npm run check` 全绿。spec/session-event.md 补「事件词汇表冻结」演进节。
- [x] **内核边界收敛⑤：memory 引擎拆成能力包**（2026-11-05，架构审计第 5 刀）—— **已落**。
  - **判据**：「删掉它 agent 还能不能跑完一轮」——memory 整个删掉照跑（`enableMemory=false` /
    不注入 `autoExtract` 即此状态的持续验证），记忆是旁路增强不是正确性 ⇒ 引擎整体下沉
    `@daluo/memory`（与②③不同：非 plugin，server 网页面板直连消费，形态是 core↔server
    之间的能力包，同第 2 刀口径）。
  - **落法**：**拆分线四样留内核**——①`memory/extract` 事件 schema（SessionEvent 词汇表，
    ④已冻结）；②`splitQueryTerms`（session 检索与 memory 召回共用打分口径，分家 = 同一查询
    两处召回不同，`core/src/session/search-terms.ts`）；③设置键名 + 授权账本读取
    （`MEMORY_GRANTS_SETTING_KEY` 归 `authorization/ledger.ts`——键 = 设置文件格式 = 内核契约；
    判定逻辑 `memoryAccessFrom` 归引擎）；④路径约定（projectMemoryFile/globalMemoryFile 留
    project-paths）。**接缝反转**：`RunInput.autoExtract` 改引擎边界段
    `{ run(ctx) => Promise<void> }`（`autoExtractBoundary` 闭包注入，全程 catch 保证不抛）——
    内核保「何时」（run 结束/心跳看护/中断跳过），引擎管「怎么做」。**契约跟搬**（同③口径）：
    core 公开面记忆导出整体迁 `@daluo/memory`，不留垫片（api-surface 375→358，17 符号纯删除）；
    cli/server/tui/mcp 六载体同 commit 改 import。引擎 9 文件 + 9 测试随包走。
  - **验证**：红证七组（规则必红过）——P0 layerOrder 摘条目 ⇒ 2 红；side-channel 扫面缺
    memory ⇒ 红；预算 ×3（server.ts 4654→4663 接线入账、check-docs-site.ts 805 新巨石入账
    含治本触发）；模块卫生（cli 补 devDeps、server 补 deps）；docs 站闸 RENAMES 搬迁登记表
    （摘 memory 登记 ⇒ 4 红；治本 = docs 按新基准重出时删表）；**结构化契约闸扫描面**——
    auto-memory 搬出后调用点 4→3 触发闸自身失效检测（「扫描面低于下限…闸门失效，不是
    没有问题」），修法：`扫描目录们` 单目录改多目录 + 路径口径统一为仓库根相对（两包都可能
    长 `agent/x.ts`，裸名撞）+ 登记表 `文件` 列同口径改写 + gate-registry 夹具按登记表路径
    直落（天然覆盖双根）；红证：摘 memory 出扫描目录们 ⇒ exit 2（3 < 4），恢复 ⇒ 绿。
    `npm run check` 全绿。spec/a4-memory.md 补「引擎拆出 core」演进节（拆分线/接缝反转/
    契约跟搬/闸同步全记录）。
- [x] **内核边界收敛⑥：LSP 引擎拆成能力包**（2026-11-05，架构审计第 6 刀）—— **已落**。
  - **判据**：「删掉它 agent 还能不能跑完一轮」——LSP 删了照跑（没配 env 就是不挂），诊断/符号是
    能力增强不是正确性 ⇒ 引擎整体下沉 `@daluo/lsp`。**形态是能力包而非 plugin**（用户拍板）：
    plugin 的 `ctx.pluginTools` 只有注册工具一条通道，而 LSP 有三个宿主面消费点——probe 透出
    （`ToolAssembly.probe` → `decisionEntries.afterEditDiag`）、manager close 归 `ToolAssembly.close()`
    （三载体拍子不同，绑 fiber dispose 会踩 TUI unmount 已知坑）、doctor 直连探测函数。参考项目
    实测（myproject 9 仓）：claudecode/wave-agent 的 LSP 都是宿主内核（插件只供配置）、opencode
    干脆删了 LSP client——没有一家把 client 做成 plugin。mcp 按审计建议留 core 不动。
  - **落法**：**先抽接口**（审计前置）：`DiagnosticsProbeFn`/`applyPostExecuteDiag`/
    `formatDiagnosticsBlock` 收进 `core/src/plugin/post-edit-diag.ts`（决策点接线与 probe 契约随
    plugin 面走——它们不依赖 LSP，linter 也能喂）。六文件 1227 行 + 12 测试 git mv 随包走；
    `createLspAssemblyForEnv`（原 assembleTools 的 LSP 段整体搬来，行为逐字一致）；
    `assembleTools` 注入面 `input.lsp?: LspAssemblyInput`（内核管合并与 close 收口）；**产品装配
    收口** `assembleProductTools`（cli-shared：内核版 + LSP 注入）供 `daluo mcp`/`daluo tools`/
    判据共用，chat/tui 走 setupSession、server 在 buildTools 直注（同缓存同失效）。
    **搬家逼出存量缺口当场修**：`mcp.ts` 裸调 core 版不注入 LSP——MCP 暴露面曾漏 LSP 工具，
    反向违背自身注释的「暴露面同源」。doctor 改 import @daluo/lsp。`enableLsp` 老开关随引擎走
    （不注入=不挂，仓库内无消费者）。
  - **验证**：红证五组（规则必红过）——P0 layerOrder 摘 lsp ⇒ 12 红；docs 站闸摘 RENAMES 的
    lsp 登记 ⇒ 13 红；预算 ×2（server.ts 4663→4668 注入面接线入账、check-docs-site.ts 805→807
    RENAMES 两条入账，均留治本触发）；模块卫生三处（cli devDeps/server deps/lsp 摘僵尸 cordis）；
    build union 加 lsp。契约跟搬：api-surface 358→355（−4 跟搬 +1 新注入面类型）。
    `npm run check` 全绿（13 闸 + 529 文件 / 6035+ 用例）。spec/c3-lsp.md 补「引擎拆出 core」
    演进节（形态论证/拆分线/落法/闸同步/判据全记录）。
- [x] **内核边界收敛⑦：team+council 下沉**（2026-11-05，架构审计第 7 刀）—— **已落**。
  - **判据与形态**（用户三问拍板：一包/留核线/注入面）：team+council 删了照跑 ⇒ 下沉；
    council 长在 team 之上（席位即成员，council-tools 直接 import TeamService）⇒ **一包**
    `@daluo/team`（能力包非 plugin——runPeer 要拿内核的 this.run，plugin 的 ctx.pluginTools
    给不了这条通道）。**四样留 core**：team/* 事件 schema（词汇表冻结④，fold 投影的输入
    契约）、fold 的 `state.team` 投影（/team 面板读数）、team-write-scope（fold 低层依赖，
    放 agent/team 层序倒挂）、路径约定（`session/team-paths.ts`——磁盘布局契约，内核/
    服务端/引擎三方消费，同⑤ memory 先例）。
  - **接缝反转**：`enableTeam`/`teamConfig`/`teamService`/`onTeamService` →
    `teamAssembly?: TeamAssembly{service, createFor}` 注入面。内核保 runPeer 闭包（peer 的
    嵌套 this.run + 装配继承——引擎无法复制 this.run）、verifyPromptPersisted（路径门禁在
    内核侧配路径函数）、taskSources.members 回填；包的 `createTeamAssembly({config?,
    service?, onService?})` 产出注入面（TeamService 构造 + 六工具 + 三议会工具；
    onService 在构造处回调，对齐「Root 建服务才回调一次」旧语义）。
  - **契约跟搬**：core/internal 团队协作态导出整体迁包（TeamService/LEAD_*/TEAM_DEFAULTS/
    TeamError + 类型面）+ 13 工具名常量（core 侧零消费）；服务端 team-panel 改 @daluo/team；
    五载体接线（chat/run/tui/mcp-agent/server）；core 侧 task-status/task-list 的
    MemberRunStatus 改本地结构声明（结构即契约，漂移 ⇒ 赋值点红）。公开面 355 不变
    （团队符号原本只在 internal 面）。
  - **闸同步（红证过）**：layerOrder +team（摘 ⇒ 6 红）；docs RENAMES **20 条单文件**条目
    （部分搬迁 + 改名搬迁不能用目录映射——红证：目录前缀条目 walkNew 不认非目录 ⇒ 别名
    没投 ⇒ 25 红）；结构化契约闸扫描面 +team + 登记表两条改址（摘 ⇒ 「扫描面低于下限
    2 < 4」）；corruption-policy 登记改址 + 测试扫描面 +team（摘 ⇒ 「声明 EventLog.restore
    实测 []」2 红）；in-process-state 的 peersDirOverride 条目随路径函数改指 team-paths.ts；
    预算三笔（service.ts 换址 1530 / server.ts 4668→4670 接线 / check-docs-site.ts
    807→831 RENAMES）；build union +team；模块卫生（cli devDeps + server deps + team 包
    自声明）。spec/agent-team.md + spec/council.md 各补演进节。
- [x] **dispatch 层 schema 校验**：tools.md 承诺「tool-loop 接入后收敛 run 内 typeof 校验到 dispatch 层」——zod 从 tool.parameters 生成校验器，删工具 run 内校验
  - tool-schema.ts：parametersToZod（JSON schema→zod，宽松）；tool-dispatch 执行前校验，缺参/错型 → error result
  - 删三工具 run 内 typeof 校验，commit `903868b`
- [x] **isTextPart/isToolCallPart guard 收敛**：fold/to-llm/runner 三处判别谓词重复 → 收进 schema.ts 导出复用，commit `903868b`
- [x] **工具名常量**：'read_file'/'write_file'/'bash' 字面量散落（policy.ts + tools）→ 单一 name 常量源，防改名静默失效，commit `bd90de1`
  - tools/names.ts 单一源（9 工具名）；定义方引用常量 + 消费方（policy/tool-dispatch/request-step/runner）字面量改 import
- [ ] **依赖模型自主性的冒烟测试需去随机化** — *2026-09-11 记；2026-09-14 复核：条件未触发，仍搁置*
  - `context` / `subagent` / `workflow` 三条 smoke 断言模型**自主选择**某工具，天然带概率——`workflow` 实测 3 次挂 2 次，曾随机误拦提交
  - **现状**：靠「不进 pre-commit」隔离；CI 已于 2026-09-21 撤销（`.github/` 2026-11-10 删除）——故暂无痛点
  - **触发条件**：若要让 smoke 进 CI/CR（如加真 key secret），需二选一：
  - (a) 显式引导（prompt 里点名该工具，把「自主选择」降级为「能否正确使用」）
  - (b) 对自主选择类断言加**重试**（N 次内成功即过），并标注是概率性验收
  - 判据：同一断言连跑 5 次须 5/5，否则是 flaky 不是验收
- [x] **页面资源的单文件体量**（2026-09-23 记）—— `ui/page.js` **456KB** / `ui/page.css` **176KB**，各是一个文件。
  > **2026-11-10 收口**：本条追的那两个文件**已不存在**——P6（2026-11-02）把整个手写 SPA 换成 React/Vite 后
  > 全删（`ui.ts` / `ui/page.js` 7661 行 / `ui/page.css` 1828 行 / `ui/html.ts` / `ui/assets.ts` / `GET /ui.js`，
  > 见本区「P6 切换」那条的 `[x]`）。拍板当时就判过：根因**不是单文件行数**，是手写 SPA 没有组件架构，
  > 所以走的是 (b) 彻底版，本条随旧页一起作废。
  > 顺带补一个**遗留缺口**：迁移后体量挪到 `.tsx`/`.css` 上，而 `check:budget` 的受检后缀还停在
  > `.ts`/`.js`（`app.css` 2052 行、红线 800，闸一直报绿）——2026-11-10 已扩面并拆文件，
  > 见 `spec/source-budget.md` 演进节。下面这套「红线 / 选项 (a)(b)」的推理保留作历史。
  - **这不是正确性问题**：2026-09-21 起两者已是**真资源文件**（模板字面量那层没了）⇒ 反引号「提前闭合」那类事故
    **不会发生**，`check:templates` 的受检面也随之收缩到只剩 `ui/html.ts`。这里说的是**可维护性**（导航 / 评审 / git 冲突）。
  - **触发器**：`page.js` 再长一个量级，或出现「两个人同改一屏」的冲突。
  - **动手前先知道这是改红线**：`spec/web-ui.md` 决策 1 的原文是「一个 HTML 壳 + **一个 JS 文件**」，该文件第 2381 行
    把「①单文件」明确成「脚本**一个**同源 `/ui.js`」⇒ 拆多文件属**有意改红线**，要按仓规先动 spec 决策 + 把相关判据翻面，
    不能当纯重构顺手做。
  - 选项：（a）按面板拆多个真文件 + 多个同源 `<script src>`（**不需要构建**，CSP 仍 `'self'`，但改红线）；
    （b）基座 UI 整体构建化——`spec/web-static.md` 早记过「`ui.ts` 已 8000+ 行，基座自己的 UI 也迟早构建化」。
  - **2026-11-02 拍板：走 (b) 的彻底版——单独立项迁 React/Vite（组件化），不再按 (a) 拆同源 script 走。**
    起因：用户当场判「服务端直出单页不太对，怎么这么丑」；核实后根因**不是单文件行数**，而是
    **手写 SPA 没有组件架构**（`page.js` 7661 行、imperative DOM、无组件/状态边界；`spec/web-ui.md` 决策 25 只移植了
    dsh 的 design token，没移植它的组件层）。
    口径：**独立工作流**（单独 git worktree `../daluo-web`），与插件适配解耦；`spec/plugin-page.md` 的接缝与现有
    API/SSE 契约**不变**；**spec 已出**：`spec/web-frontend.md`（2026-11-02：独立包 `packages/web` = Vite + React、
    构建产物由现有 server 静态服务、`/app` 共存期 P0–P5、P6 删旧 `page.js`；三条不变式 + 8 步实施顺序：
    **先抽 41 个纯函数区段，再换渲染层，最后收判据**；需求基线 `spec/web-frontend-baseline.md`）。
    **依赖白名单与 lock 变更待用户确认**（候选：react / react-dom / vite / @vitejs/plugin-react /
    testing-library）；`scripts/build.ts`、`verify-install`、`check:web-endpoints`、`check:templates` 要跟着改。
  - **2026-11-02 开工（用户拍板「直接迁移，不留余地」）**：主工作树单写者推进，按 spec 的 8 步顺序。
    - [x] **第 1 步：41 段纯函数抽 `packages/web/src/core/*.ts` + 判据改直接 import**（本笔）。
      证据：`packages/web/test/core` 40 文件 / 74 用例全绿；server 侧 6 个 UI 测试文件 249 用例全绿；
      剩余 `new Function` 只剩变异对照/结构门（P6 删 `page.js` 时收口）。
    - [x] **第 2 步：Vite 产物接入 server（`/app` + `/app/assets/:file`）+ 构建/分发链**（本笔）。
      `packages/server/src/web.ts`（注入 / CSP 差集 / 路径门 / no-store 外壳 + immutable 资源）、
      `scripts/build.ts` 接 `vite build` 并拷 `dist/ui-web/`、`verify-install` 断言 tarball 里有 `ui-web/`。
      证据：`packages/server/test/web.test.ts` 11 用例；真跑 curl（`/app` 200 no-store、资源 200 immutable、
      旧 `/` 与 `/ui.js` 仍 200、根 `/assets/*` 404、`%2e%2e%2f` 400）；`npm run check` 全绿（547 文件 / 6159 用例）。
    - [x] **真浏览器验收脚手架**：`scripts/web-acceptance.mjs`（`npm run verify:web`；真 server + 假 LLM + 真 Chrome over CDP，
      断言 DOM/主题/缩放/会话列表/会话头/消息流 + 无运行时异常与 CSP 拦截；P6 扩到 22 条，现为仓内可复现命令）。P0 首屏 12 条全过；
      真跑抓到并修掉两处只有浏览器才暴露的缺陷：CSP 缺 `style-src 'self'`（外链 CSS 被拒 ⇒ 整页无样式）、
      主题 `<style>` 注入位置（Vite 7 的 script 在 stylesheet 前 ⇒ 暗色用户 token 被 page.css 盖掉）。
    - [x] **P0 渲染层四块并行落地（本笔）**：对话流深度（回合折叠/思维链/工具卡/事件映射表/导航条/统计）+
      composer 全链路（队列面板/模型座/@ 引用/斜杠命令/附件/上下文芯片/IME）+ 右栏 dock（文件树/搜索/预览/
      git+diff/宽度与全屏）+ 设置浮层（通用/模型/提供方/插件行）+ 侧栏会话动作（重命名/分支/归档/删除两步确认/导出）。
      证据：`packages/web/test` **70 文件 / 455 用例全绿**；`npx tsc --noEmit -p packages/web/tsconfig.json` 0 错误；
      真浏览器验收（真 server + 假 LLM + 真 Chrome over CDP）**17 条全过**（含打开真会话/会话头菜单/侧栏搜索/
      右栏/设置四页签/零运行时异常）。
    - [x] **真跑抓到并修掉的三个缺陷（只有浏览器暴露）**：①CSP 缺 `style-src 'self'`（外链 CSS 被拒、整页无样式）；
      ②主题 `<style>` 注入位置（暗色用户 token 被 page.css 盖掉）；③回合导航条在 `/events` 重放风暴下 effect 内同步
      `setState` ⇒ React #185 `Maximum update depth exceeded`（修法：滚动读数走 rAF + 同值短路；`renderToStaticMarkup`
      判据永远看不到这类缺陷，取证只能靠验收脚本）。
    - [x] **P1 尾账五块并行落地（本笔）**：`/live` 流式正文与 `.tcmdlive` 实时区（自包含 `LiveStream` + 工具卡实时尾巴
      + `.tool-stop`，交棒去重/`done` 收连接/4s 兜底）、轨迹页签（`#tab-chat/#tab-traj` + 六列表格 + 拍平语义）、
      终端管道档（`TerminalPane`，引擎无 PTY 时如实走管道档、不画假终端）、任务区（`#taskarea` + `#tasks` 菜单，
      3s 轮询）、权限档芯片（`#accesschip/#accessmenu` + `POST /session-profile` 成功才覆盖）、`/watch` 订阅
      （帧解析/抖动合并/可见展开层增量重取/预览 `/file-version` 探针三态变更条）。
      证据：`packages/web/test` **94 文件 / 672 用例全绿**；web tsc 0 错误；真浏览器验收 **21 条全过**（新增轨迹切换/
      权限档芯片/任务段/dock 终端入口）。另修 store 真缺陷：`session.name` 带 `.jsonl` 与去扩展名值比较恒 false
      （`send` 的 finally 不落 `running=false`，页面停在运行态；真跑由 live 队友顺带发现）。
    - [x] **`check:web-endpoints` 扫描面迁移（本笔，P6 前置）**：从「只扫 `page.js` 的 `fetch` 字面量」改到
      「`packages/web/src` 下全部 `.ts/.tsx` 的 `fetch|getJson|postJson|postBytes|postOk|sessionExportUrl|new EventSource`
      + P6 前旧页」；新增「受检文件数下限」自证；闸夹具与 `gate-red-proof` 同步。违规样本（临时在 api.ts 塞
      `getJson('/definitely-gone')`）→ `node scripts/check-web-endpoints.ts` 退出码 **1** 并点名
      `packages/web/src/lib/api.ts:70 /definitely-gone`，还原后 111 条字面量全通过。
    - [x] **P6 切换（2026-11-02，收口「不留余地」）**：`GET /` 换 React 外壳（`web.ts` 的 `webShell()`）+ 资源
      `GET /assets/:file`（Vite `base: '/'`）+ 页面就绪接缝（`main.tsx` 的 rAF 派发 `daluo:page-ready` /
      `__DALUO_PAGE_READY__`）；**旧页全删**：`ui.ts`、`ui/page.js`(7661 行)、`ui/page.css`(1828 行)、`ui/html.ts`、
      `ui/assets.ts`、`GET /ui.js`、`/app` 外壳、build 的页面资源拷贝、source-budget 的 page.js ceiling。
      证据：`npm run check` 全绿（typecheck + 14 道静态闸 + vitest 600 文件 / 6749 用例）；`packages/web` 94 文件
      672 用例；真浏览器验收（真 server + 假 LLM + 真 Chrome over CDP）**22 条全过**（`/` 出 React 外壳、就绪接缝真派发、
      轨迹切换/权限档/任务段/dock 四入口、零运行时异常与零 CSP 违规）。2026-11-03 扩到 24 条（加首屏视口判据，见下条）。
    - [x] **旧判据逐条归宿（P6 同笔）**：`ui.test.ts`(65 条)/`ui-{dsh-metrics,markdown,queue-resync,refs,scale,send-order,sidebar}`/
      `event-render-coverage` 退役（等价判据在 `packages/web/test/**` 与 `server/test/web.test.ts`，逐条理由见
      `spec/web-frontend.md`「5. P6 切换」表）；`theme-tokens` 重定向到 `packages/web/src/styles/page.css`（逐值对账不放宽）；
      `brand-mark` 改指 React 侧栏消费者；各服务端测试里的「呈现侧 `/ui.js`」段退役、**HTTP 契约判据一条不删弱**；
      `check:templates` 闸 + 注册表条目 + npm 命令 + `check-templates.test.ts` **显式退役**（靶文件已删，无受检面，
      `MIN_注册表` 15 → 14 只随退役下调）。
    - [x] **P6 缺口同轮补齐（2026-11-02）**：①工作区切换整条（`src/workspace/**` + Sidebar trigger/menu/picker，50 条判据）；
      ②会话正文检索命中区（`src/search/**` + Sidebar 接线 + 命中跳 seq + 滚动 flash，51 条判据）；③品牌标记接回
      （`web/src/brand.ts` 单源 + 侧栏 logo 20 + 空态 hero 48 + favicon data URI，`web/test/brand.test.ts` 10 条判据）。
      P6 收尾时删掉旧页遗留的 `server/src/brand.ts` 副本（只剩测试在引用 ⇒ 死代码）与 `server/test/brand-mark.test.ts`，
      判据迁到 `packages/web/test/brand.test.ts`（几何/取色/导出面/三个消费面）。
      证据：`npm run typecheck` 0 错误；`npx vitest run packages/web/test` 104 文件 / 773 用例全绿；各任务附「违规样本→变红」记录。
    - [x] **真跑回归：首屏高度链（2026-11-03，用户真跑发现）**：`body > #root > main` 比旧页多一层，`main{flex:1}`
      失去父级高度链 ⇒ 中列高 = 侧栏内容高（86 条会话时 `#conv` 3141px），空态 hero/composer 被居中到视口外，
      首屏整片空白。修法：`#root{flex:1;min-height:0;display:flex;flex-direction:column}`（`page.css`）。
      判据先加后修：`verify:web` 两条「首屏视口」检查，对未修树跑 → 2 条红/exit 1；修后 **24/24 全绿**。
      复盘：`postmortem/0004-web-first-screen-blank.md`。
    - [x] **真跑回归：审批/提问条整条不可见（2026-11-03，用户真跑发现，本笔）**：用户看到模型调了
      `ask_user_question` 却始终没出现卡片，5 分钟后按 `timeout` 拒绝收尾（会话日志 seq 7 → seq 14）。
      根因：`AskBar` 渲染 `<div id="ask">` **不带 `on` 类**，而 `page.css` 沿用旧页「缺省 `display:none`、
      `#ask.on` 才 `flex`」⇒ 整条永远不可见；同层还有 `kind`/`permissionOptions`/`origin`/`multiSelect`
      被 store 丢掉的收窄缺陷（即使显示出来，提问档也会退化）。修法：①`src/state/ask.ts` 纯投影
      `projectAsk` 按 schema 收窄（`test/state/ask.test.ts` 8 条）；②`AskBar` 补 `on`/`stale` 类与
      `data-mode`/`data-risk`/`data-opts`，提问档候选单选/多选 + 自由回答、权限档按 `permissionOptions`
      渲染（`modify` 走改后批准，与 TUI prompt 同语义）；③新会话 `freshSession` 门（文件未落盘前不问
      `/queue`/`/tokens`，消掉必现 404 噪声）。判据先红后修：`render.test.ts` 可见性契约（样式表
      `#ask.on{display:flex}` × 渲染输出必须带 `on`）7 条红；`verify:web` 新增 3 条真浏览器判据
      （`#ask.on` 计算样式 `display:flex`、`data-mode=question` + 两项候选、点候选后收起），未修树 4 条红/exit 1，
      修后 **27/27 全绿**。复盘：`postmortem/0005-ask-bar-invisible.md`。
    - [x] **Web 视觉 1:1 对齐 dsh Web GUI：token 层（2026-11-03，本笔）**：用户要求「比对 dsh 前端源码、1:1 还原、
      样式完全一致」，以本机可启动的 dsh web（桌面应用 **0.2.1-rc.5**）为准。第一批：把 token 层从「读 dsh 源码仓」
      改为「读**应用产物** + 真浏览器计算值对账」——新增无层 `menu-surface-fill` 与 static 77 / alias 101 / specific 11
      （共 **190 条**，旧版 163）、base 圆角 6 档 + 字体双层链 + `Montserrat` 品牌栈、焦点环、onboarding、渐变/遮罩
      （`mask-blur:none`、`menu-backdrop-filter`、暗档 `linear-gradient-think`）、排印 184 条（代码字号走 calc+delta）。
      判据：`theme-tokens.test.ts` 18 条（含 402 条真浏览器计算值名字全覆盖 + 6 条变异）；`verify:web` 新增 2 条
      「亮/暗各 402 条 `--dsw-*` 与 dsh 真页面计算值逐条同值」，验收 **27 → 29 条全绿**（顺带把 headless 视口固定成
      1600×1000，消掉首屏判据在 800×600 上的假红）。证据与逐项差异表：`spec/web-ui.md` 决策 25-bis；
      对照图 `.scratch/dsh-web-style/shots/`（dsh/daluo 各亮暗两张，1600×1000）。**后续批次未做**（不许当已收）：
      字体/字号、外壳布局度量（侧栏/中列/右栏/输入区/空态）、共享组件皮肤（侧栏行、按钮、会话行、消息流、工具卡、
      设置浮层、右栏、菜单/浮层）——对 dsh 有而 daluo 没有的面，按「诚实缺口」逐条登记。
    - [x] **Web 视觉 1:1：外壳度量与空态（2026-11-03，本笔，第二批）**：token 层之后首屏仍差一块，
      差距在几何：用 `.scratch/dsh-web-style/spec.mjs` 在真浏览器（1600×1000 空态）逐元素量 30 个计算属性，
      对齐侧栏 280/品牌行 60/新会话 252×38 圆角 12 白卡/会话行 256×32 圆角 12/项目行 256×34/设置行 32/
      中列 1320/输入卡 877×114 圆角 28/空态标题 26px/500。**同批抓到真缺陷**：右栏「收起」关不掉
      （`aside.rightdock{display:flex}` 盖掉 UA `[hidden]{display:none}` ⇒ 关着的右栏仍占 352px、中列 968、
      输入卡 712），修 `aside.rightdock[hidden]{display:none}`，复盘 `postmortem/0006-right-dock-never-hides.md`。
      判据：新增 fixture `dsh-web-0.2.1-rc.5.shell.json` + `verify:web` 第 30 条逐项比对（缺元素也算红），
      违规样本（改回 `display:flex`）→ 判据红 `centerCol dsh=1320 daluo=968`、exit 1；修后 **30/30 绿**。
      决策/度量表/IA 差异：`spec/web-ui.md` 决策 25-ter；对照图 `.scratch/dsh-web-style/shots/`。
      **仍未做**：输入区内胆（发送钮 disabled 态/附件座/模型座）、消息流、工具卡、设置浮层、右栏、菜单/浮层皮、轨迹区。
    - [x] **Web 视觉 1:1：输入区内胆 + `[hidden]` 守卫真因 + 样式表闸（2026-11-03，本笔，第三批）**：
      按 dsh 真浏览器实测对齐 composer 内胆——输入块 52 高/padding `4px 8px 0 14px`、按钮行 42/`2px 8px 6px`/
      gap 12、工具条顺序改 `[+][权限档座位]`、权限档座位改 28/r8/13-500/label-secondary/透明底、
      模型座位改 r8/13-400、发送钮 34-999-`#4176e6`（空输入 `opacity:.4`）。
      **同批查出第二批归因错误的真因**：token 移植时 `--css > 文件 2>&1` 把生成器 stderr 摘要两行拼进
      page.css，CSS 解析器把「摘要行 + `[hidden]{display:none!important}`」并成无效规则整条丢弃 ⇒ 守卫
      在源码里、不在级联里（右栏关不掉、空权限芯片漏出的根因）。修复：删污染行 + 恢复守卫为唯一权威
      （撤回第二批的 `aside.rightdock[hidden]` 补丁）；生成器加警示注释；`postmortem/0006` 已按真因重写。
      判据：单元闸「注释外必须全 ASCII」+ `[hidden]` 守卫在位 + 变异样本；验收外壳判据加 hidden 元素的
      **最终计算样式**断言；fixture 9→14 组（补 composerInput/composerRow/attachButton/sendButton/modelSeat）。
      红样两条：塞回摘要行 ⇒ 单测 1 failed、验收红 `#rightdock 关着却仍显示; #accesschip 空档却仍显示`
      （exit 1）；模型座位圆角 8→14 ⇒ 验收红 `modelSeat.borderRadius dsh=8px daluo=14px`（exit 1）。
      修后 `verify:web` **30/30 绿**；决策与度量表 `spec/web-ui.md` 决策 25-quater。
      **仍未做**：消息流（气泡/代码块/工具卡/思考块）、会话头与动作菜单、设置浮层、右栏、菜单/浮层材料、轨迹区。
    - [x] **Web 视觉 1:1：消息流基础皮肤（2026-11-03，本笔，第四批）**：dsh GUI 空态无法造带消息会话，
      改用 dsh **组件 CSS 源**做参照——asar 内 19 份 CSS 原文入库（`.scratch/dsh-web-style/stream-css/`：
      web 前端 bundle + 主题包 8 份内联 CSS + `MessageItem/AssistantMarkdown/ReasoningRow/ToolRow/...`），
      期望值 = dsh 声明 × 402 条 token 计算值；daluo 侧用 `spec.mjs --session` 点开真会话量计算样式。
      改：用户气泡圆角 22→20（`radius-xl`）、`.md` 根去 pre-wrap 改 `min-width:0;overflow-wrap:anywhere`、
      行内代码补 inline-flex/align-items/box-sizing 且圆角 6→8（`radius-sm`）、引用块去旧 muted 色、
      列表补 ol 内部三条、代码块卡圆角 12→16（`radius-lg`）+ 头部 `10px 18px 8px 22px`/无下边框/11px-18
      代码字体、思考行四值核过（24/400/13-20/4-0-4-22）。
      **已记边界（不猜）**：消息列宽 680 vs dsh fallback 748、markdown 块间距（dsh flex gap16）、代码块
      pre 内边距、工具行/详情/树未移植、思考摘要分隔点。决策与对账表 `spec/web-ui.md` 决策 25-quinquies。
    - [x] **Web 视觉 1:1：工具卡皮肤（2026-11-03，本笔，第五批）**：参照 `stream-css/ToolRow.module.css.mjs`
      + `ToolCallTree.module.css.mjs` 原文声明；daluo 侧 `spec.mjs --session` 新增「自动展开每个 `.tool-head`」
      （不展开 `ioCard` 无尺寸）。改：工具行圆角 6→**8**（`radius-sm`）、工具名权重 600→**400**（dsh `.title`）、
      输出卡 `ioCard` 圆角 12→**16**（`radius-lg`）+ `font:font-markdown-code-block-small` + 读数色
      label-secondary（实测 r16 / rgb(249,250,251) / 11px-16px / rgb(97,102,107)）、参数结果标签补
      `position:sticky;top:0`、工具体去掉 2px 左竖线改 dsh `margin:4px 0 4px 4px`。
      **已记边界**：子调用树 `.subCalls` 结构、`ToolDetails` 弹层未移植、终端输出 max-height（dsh 224 vs 本仓 96）、
      `diffStat`。决策与对账表 `spec/web-ui.md` 决策 25-sexies；截图已更新为展开态。
    - [x] **Web 视觉 1:1：设置浮层皮肤（2026-11-03，本笔，第六批）**：dsh 入口=账号菜单→「设置⌥⌘,」；
      新增 `settings-probe.mjs`（真机打开设置量面板 + 亮/暗截图）与通用 `dsh-eval.mjs`；daluo 侧
      `spec.mjs --settings`。实测对齐：面板圆角 32→**28**（800×800 @ (400,100) 同位置）、设置行标题
      14→**16px/24**、说明 12→**13px/20**、控件 28→**36 高**/r6→**r12**/padding 0 8→**0 14**/
      底 layer-1→**specific-selector(#f5f6f7)**/13→**14px**；导航列 188/gap18/pad22 12 0 与导航行
      164×40/r12/pad9 16 9 12/选中底 rgb(235,238,242) 核过已同值。
      **IA 边界（不冒充）**：dsh 头部有「打开配置文件」按钮、外观是三张卡片；daluo 是关闭 X + 配置行、
      紧凑分段。决策与对账表 `spec/web-ui.md` 决策 25-septies。
    - [x] **Web 视觉 1:1：右栏 dock 皮肤与默认宽度（2026-11-03，本笔，第七批）**：新增 `dock-probe.mjs`
      （真机打开右侧边栏量面板，支持 `DSH_VIEWPORT` 换视口）；daluo 侧 `spec.mjs --dock`。
      实测发现并修：**右栏默认宽 = 45vw**（dsh 1600→720、1400→630 两档线性；本仓原缺省 352），
      现在没存过宽度时按 0.45×布局视口落（拖动持久值优先；核心 352 只兜坏值）——实测 daluo 右栏
      由 (1248,0,352) 变 **(880,0,720)** 与 dsh 同位置同宽；标签圆角 12→**8**、关标签钮 20→**8**、
      新标签钮 12→**8**；tab strip 38/pad 10 6 0 10/gap4、标签 28 高/0 10/80–170/选中 markdown-tag、
      分隔 slot 10×28+0.5×14、图标钮 28×28/pad6/r8、面板底 bg-base + 0.5px border-l4 —— 核过已同值。
      **结构/IA 边界**：dsh 是 absolute 覆盖层 + translateX 滑入，本仓是 grid 第三列；dsh 空栏 3 张工具卡、
      无默认标签，本仓「开始」标签 + 2 张卡。决策与对账表 `spec/web-ui.md` 决策 25-octies。
    - [x] **Web 视觉 1:1：菜单/浮层材料（2026-11-03，本笔，第八批）**：`dsh-eval.mjs` 真机量账号菜单与
      模型菜单；daluo 侧 `spec.mjs --menu`。改：6 处菜单面圆角 20→**16**（`radius-lg`）并补
      `backdrop-filter:var(--daluo-menu-backdrop-filter)`（dsh 材质层 = menu-surface-fill + blur(40px)
      saturate(150%)；本仓原来只有半透明底、没有模糊）；菜单面底/内边距/阴影核过已同值
      （rgba(248,249,250,0.58) / 4px / elevation-prominent）；`.appmenu button` 圆角 6→**12**、补
      min-height **34**、行高 13-20（dsh 基础行）；工作区/会话菜单行圆角 10→**12**（dsh 大号行实测 40/8 10/14-22）。
      **顺带修真缺陷**：`SessionMenu` 的内联材质（r8/白底/0 8 24 阴影/行内 padding）压掉了 `.sessmenu`
      规则——删掉内联材质与行内 ITEM，实测现在 r16 / rgba(248,249,250,0.58) / elevation-prominent。
      **已记边界**：dsh 用 CSS anchor positioning + darwin `_backing` vibrancy 垫层，本仓用 JS 算位置；
      模型菜单分组头 12/18 vs dsh 11/15 未改。决策与对账表 `spec/web-ui.md` 决策 25-nonies。
    - [x] **Web 视觉 1:1：轨迹区工具栏（2026-11-03，本笔，第九批）**：把 dsh 轨迹三块 CSS 源逐字抽进
      `.scratch/dsh-web-style/stream-css/`（TrajectoryTable 35.9KB / Toolbar 3.7KB / Timeline 5.8KB）。
      dsh 真机这份工作区是新的（无消息 ⇒ 轨迹无数据），故本批证据 = **dsh 源声明 × daluo 真机计算值**；
      daluo 侧 `spec.mjs --traj`。改：`.trajtool` 高 30→**32**（dsh runtime 注入
      `--dsh-trajectory-toolbar-height:32px`）、底 specific-sidebar-fill→**bg-layer-1**、内边距 0 8→**0 6**；
      表 td 30 高 / padding 0 8 / 0.5px l1 / xxs-12 / 悬停 interactive-bg-hover 核过已同值。
      **已记边界**：dsh 中文档事件列 84px + 19px 图标徽章（本仓 122 + 文字徽章，未移植 icon-only 档）；
      dsh 还有工具栏控件 / 50px 三泳道时间线 / 虚拟化 / 右侧详情面板（本仓视图只渲染统计行+平表，
      时间线与详情面板 CSS 是旧页遗留、React 不渲染）。决策与对账表 `spec/web-ui.md` 决策 25-decies。
    - [x] **Web 视觉 1:1：会话列宽与消息间距（2026-11-03，本笔，第十批，源码优先）**：dsh 前端开源
      （MIT），装机 0.2.1-rc.5 有 tag `dsh-v0.2.1-rc.5` ⇒ 抽只读参考树 `/tmp/dsh-src-rc5`（`git archive`），
      并核实装机 asar 的 CSS 与该 tag 源 CSS 规范化后逐字符一致（只差类名 hash 前缀）。方法说明进
      `.scratch/dsh-web-style/README.md`，用到的源 CSS 抄进 `src-css-rc5/`，组件 TSX 只读不引入。
      **修掉的真缺陷**：`clamp(680px,64%,920px)` 定义在 `:root` 时百分比按各使用处包含块重解析，
      `.msg{max-width}` 实算 **680**（dsh 是 845）⇒ 改为在 `#conv` 上定义 + `container-type:inline-size`
      + `64cqi`（容器单位只解析一次，等价 dsh 的 JS 发布 px）；实测 `.msg.assistant` max-width **844.8px**、
      用户栈 `min(593.05px,82%)`、`#stream` padding 237.6 ✓。消息间距 16→dsh 源（默认 gap **6**、
      assistant 回应项 12、userRow 6）已逐条对齐。**边界**：dsh 有拖拽内容列宽 `.widthHandle`
      （`--dsh-chat-user-width`）与 assistant TTFT/decoding 渐变，本仓无对应交互/数据。
      决策与对账表 `spec/web-ui.md` 决策 25-undecies。
    - [x] **Web 视觉 1:1：UI 层直接复刻 dsh 源码（2026-11-03，本笔，第十一批）**：用户口径「可以复刻 dsh 的
      web，只是复刻 UI，功能还是我们自己的」⇒ 方法从「逐条抄 CSS」升级为**源码级复刻 UI**：
      新建 `packages/web/src/dsh-ui/`（MIT，来源 tag `dsh-v0.2.1-rc.5` + `LICENSE` + README），
      CSS 用 `.scratch/dsh-web-style/vendor-css.mjs` 从源码机械搬运（只改类名前缀与 `--dsw-/--dsh-`→`--daluo-`），
      组件 TSX 复刻结构/交互、依赖换成本地（不引 dsh 运行时）。
      **首例：思考行 `ReasoningRow` + `DisclosureRow` + `TextShimmer` + 三个图标**（上游
      `ui-chat/.../ReasoningRow.tsx`、`ui-primitives/...`）——旧 `.think*` 规则与「思考了一会儿」文案同批退役，
      历史区与直播共用同一份组件；摘要口径换成 dsh 的 `firstLine` / `latestCompletedParagraphFirstLine`
      （正在写的那行不进摘要）；收起态正文不挂载（dsh `{open && children}`）；扫光用 `DecorativeCopy` context。
      **对账**：`.dsh-think-root` 840×24、leading 16×16 + gap 6、标题 13/24、分隔点 2×2 r1 @+8、
      摘要 13/20、色 label-tertiary/label-caption —— 见 `spec/web-ui.md` 决策 25-duodecies 表。
      **判据**：`npm run check` 全绿（602 files / 6589 tests / 7 skipped）；`npm run verify:web` 30/30 exit 0；
      新增 `test/stream/reasoning-row.test.ts` 5 条（摘要口径/展开挂载/图标切换/preview/空推理）。
      **边界**：推理正文 dsh 是 compact markdown，本仓暂按纯文本 `.thinkraw`；a11y running 读屏标签未搬。
    - [ ] **Web 整体换壳（进行中，2026-11-03 第十二批起）**：用户判词「现在的 web 效果还是差太多」⇒
      从「逐条对 CSS」改为**整体换壳**（复刻 UI，功能/数据自研）。**已完成的本批**：打通 dsh **真会话基准**——
      `dsh-chat.mjs` 能起 5100 端口的 dsh web（绑定 daluo 目录）、点开历史会话并截图/量计算值；
      真机布局图入 `spec/web-ui.md` 决策 25-terdecies（中列头 76 两行、会话列 845@x=514、
      composerSeat 1313×170 浮层 = goal-bar 36 + card 877×98 + dock 26、左栏行高 36/新会话 252×38 等），
      基准截图 `shots/dsh-real/*.png`。
      **①会话体外壳已落地（第十三批）**：`.convbody / .scrollbody[data-conversation-scroll] / .viewArea /
      #stream 845 列 / .composerseat` 三段结构 + sticky 输入区（z7 + 36px 渐隐）；daluo 实测 845 列 @x=514
      与 dsh 真机同值、滚动器 1318 + margin-right 2 + gutter stable 同值；`verify:web` 新增「会话体三段结构」
      判据并做过违规样本变红（删 `data-conversation-scroll` → exit 1）。
      **②会话流内部已落地（第十四批）**：user 行改成 dsh 的 845 满行 + 气泡动作行（时间 13/24 + 复制 28×28）、
      回合中用 dsh 的「已完成，用时 19分58秒」可折叠行（845×33、0.5px l2、数字等宽；`core/duration.ts` 逐字复刻
      `formatRunDuration`）、回合尾改成 turn-tail（845×32、actions x=508、12/24 收尾时间）；旧的大罗摘要行与
      token/用时 pill 删除。daluo 实测与 dsh 真机同值（user 845×76、气泡 h42/radius20/padding 10 16、用时行
      845×33、tail 845×32）；`verify:web` 新增「会话流内部」判据并做过违规样本变红（用时文案改「完成了」→ exit 1）。
      *本批边界*：tail 的 TurnUsagePanel（用量 pill+弹窗）随第五批统计组；「加载更早」chip 不做（大罗一次性装载，
      不放假控件）；点赞/点踩无后端不做。
      **③markdown 排印组已落地（第十五批）**：`dsh-ui/styles/markdown.css` 逐字搬运 dsh
      `MarkdownText.module.css`（根类沿用 `.md`；`:global()` 展开、`--ds-*` token 换名两条机械映射），
      `Markdown.tsx` 表格改成 dsh 的 `dsh-md-tableScroll/tableFill` wrapper（≥4 列自然宽+悬停滚动、对齐改内联
      `textAlign`），`page.css` 手抄 `.md` 排印整组删除。daluo 真机计算值与 dsh 真机同值：根 14/24 anywhere、
      h2 19/700/28 + 32/16、strong 600、li 间距 6、ul 左 18、行内码 12.25/19 + 0 5 + radius 8、表格 th
      10 16/13-22/500/l3、td 10 16/13-22/l2。`verify:web` 新增「markdown 排印」判据并做过违规样本变红
      （注释掉 markdown.css → exit 1）；顺带修掉「首条会话太短导致三段结构误红」的验收不稳定（先真发 3 条
      消息造确定性底料）。*本批边界*：fileMention/图片/KaTeX/citation 无对应 DOM 不伪造；代码块皮肤留第 4 批。
      **④工具卡组已落地（第十六批）**：`dsh-ui/styles/tool-row.css` + `exit-code-badge.css` 逐字搬运，
      `ToolCard` 重写成 dsh `ToolRow`（DisclosureRow 24px 单行：14px 工具族图标 / 标题 13-24/400 /
      2×2 分隔点 / 摘要 13-24 截断；展开态 generic 变体 IN/OUT ioCard），`page.css` 旧 `.tool*` 手写规则删除。
      dsh 真机（展开 job_output）与 daluo 真机（展开 read_file）同值：行 24/图标 14、标题 13-24/400、
      摘要 ellipsis+nowrap、ioCard 0.5px l1 边框+16 圆角+rgb(249,250,251) 底+11px 字体、段 12-16 内边距+
      max-height 150 自滚+grid 列距 14、标签 11-16 caption sticky、正文 11-16 secondary pre-wrap、分隔线
      0.5px l2、退出码 ExitCodeBadge。`verify:web` 新增「工具卡」判据（假 LLM 回真 read_file 调用→服务端
      真执行→浏览器读计算样式）并做过违规样本变红（注释 tool-row.css → exit 1）。*本批边界*：dsh 的
      terminal/diff/read/image/search/web/code 专属视图是各工具插件自带的，大罗统一 generic 卡不伪造终端皮肤；
      工具图标只按文件/搜索/编辑三族映射；inspectButton（跳轨迹胶囊）留第七批；行宽 840 vs 845 的 5px 差
      来自 dsh 外层 scrollbar-gutter:stable，留档不凑。
      **⑤输入区组已落地（第十七批）**：卡片从 **877×114** 收到 dsh 的 **877×98**（真因是
      `components/Composer.tsx` 里另一份按 `rows=2` 的 `height:'auto'` 自增高把 52px 写回——已删；
      `ComposerView` 改为按相位取基准高 36/52、量内容前归零 min-height/height，上限 336）；
      `.composerseat` 去 8px 卡片下边距、加 4px 底距 ⇒ **1313×128 @y=872**（卡片 98 + dock 26 + 4）；
      `SessionStats` 从「未挂载的 `.stats` 手写胶囊」改成 dsh `StatsPills` 静态形态
      （vendored `stats-pills.css`：anchor 12/20、pill `1px 8px`/radius 8/tertiary）并挂到 composer 下。
      对账全同值（见 `spec/web-ui.md` 决策 25-octodecies 表）。`verify:web` 新增「输入区」判据并做过
      违规样本变红（`.composerseat` 的 `padding-bottom` 4→0 ⇒ exit 1，唯一红行；`/tmp/verify-b17-red.log`）。
      *本批边界*：goal-bar（dsh 有 goal 会话的 36px 目标条）大罗 Web 无入口不伪造；统计胶囊的明细弹窗
      （`stat-dialog`）无数据源不搬；输入区仍是 textarea + 自定义 @// 菜单（dsh 是 contenteditable）。
      **⑥左栏组已对账（第十八批）**：侧栏 280 宽 / `rgb(249,250,251)`、logoRow **256×60 @12,6**
      （padding 8 0 8 4）、新会话 **252×38 @14,70**（radius 12、padding 8 12、14/500）、会话行
      **256×32**（radius 12、padding 0 8、14px）——四项真机复核与 dsh 同值，`verify:web` 新增
      「左栏组」判据锁住并做过违规样本变红（logoRow padding 8 0 8 4 → 8 0 8 6 ⇒ exit 1 唯一红行）。
      对账表与三条边界（dsh 1px 右边框 / dsh 底部是 44 高账号菜单触发钮而大罗是直接设置行 /
      dsh 顶部三个 panelRow 入口在大罗对应设置页与 #taskarea，不画假行）见 `spec/web-ui.md` 决策
      25-novodecies。**⑦右栏/设置/菜单余项 + 轨迹页已收尾（第十九批，7 批计划全部完成）**：右栏 dock
      720 @x=880、tab strip 719×38（内高 28、padding 10 6 0 10、gap 4）、面板钮 28×28；设置浮层
      800×800 @400,100 r28/188 导航；轨迹工具栏 32——真机复核均与 dsh 同值，`verify:web` 新增
      「右栏/设置/轨迹」判据并做过违规样本变红（`.docktabs` 38→36 ⇒ exit 1 唯一红行）。菜单余项如实
      标注「未逐项重测」（材质已于旧第八批按 dsh 菜单调过，DOM 结构不同）。亮/暗逐屏对账表（6 屏 × 两档
      截图证据 + 7 批 commit/决策/闸总表）见 `spec/web-ui.md` 决策 25-vicies。最终验证：`npm run check`
      全绿（603 files / 6595 tests / 7 skipped）、`verify:web` **37/37**、根 build 通过。
    - [x] **删除 Web 前端源码，转入 dsh 源码重构（2026-11-03，用户决定）**：`packages/web/` 整包删除
      （304 个文件，最后全量前端在 `fa17e500` 可回取）；同步适配 typecheck（去掉浏览器侧第二程序）、build
      （去掉 vite 与 `dist/ui-web/` 拷贝）、`package.json`（去掉 `verify:web`/`check:web-endpoints`）、
      `check-gates` 下限 14→13（受检面随前端删除）、删除 `theme-tokens.test.ts`、theme/web 服务端判据改用
      `fixtures/web-shell/`、`web.ts` 缺产物报错改成「源码已删除、API 仍可用」、`verify-install.ts` 去掉
      ui-web 硬检查、postmortem 里指向已删文件的 `file:line` 证据改成 `commit <hash>`（仍可机验）。
      验证：`npm run check` 全绿（**494 files / 5769 tests / 7 skipped**）、`npm run build` 通过。
      重构计划（按模块 copy dsh 源码 + 只换功能）见 `spec/web-ui.md` 决策 25-unvicies。
    - [x] **Web 前端模块 1：外壳 + 会话页 + 新建会话页（照原型复刻，2026-11-03）** —— **已落（同一 commit）**：
      用户口径从「copy dsh 源码」改成「**照着 `packages/web/prototype` 的原型做，必须和原型一致**；每完成一个模块先给
      下一个模块的原型」。`packages/web` 重建为 React 19 + Vite 7（TS strict + 浏览器侧独立 tsconfig），`app.css`
      逐字取自原型 style 块；组件 `Sidebar/TopBar/ConversationView/Thread/Composer/EnvBar/KeyHints/EmptyView/Dock`。
      `scripts/build.ts` 恢复 `vite build` + 按清单拷 `dist/ui-web/`（缺产物当场红）、`scripts/typecheck.ts` 恢复第二程序。
      验证：`npm run check` 全绿（494 files / 5769 tests / 7 skipped）、`npm run build` 通过、
      `daluo serve 5199` 真跑 `GET /` 与 `/assets/*` 均 200、截图与原型一致。下一个模块（输入卡交互）的原型见
      `packages/web/prototype/module2-composer.html`。决策见 `spec/web-ui.md` 25-duovicies。
    - [x] **侧栏会话分组改为「按工作目录」**（用户 2026-11-03 口径：「这里应该以目录为组」，原按今天/昨天/更早）：
      分组头 = 折叠三角 + `▤` + 目录名 + 当前工作区「当前」标 + 会话数（悬停给完整路径），整组可折叠；
      原型与 React 实现同改（`prototype/index.html`、`Sidebar.tsx`、`data.ts`），截图逐屏一致。
      验证：`npm run typecheck` 0 错误、`vite build` 通过（19.34 kB CSS / 243 kB JS）。
      追加：组头补**最近使用时间**（`刚刚` / `3 天前` / `5 天前`，用户口径「目录名就行，可以写时间」）；模块 2 原型加
      `?only=N` 单卡模式（逐卡截图评审，解决整页截图缩太小看不清）。
      再追加：环境条（本地/目录/分支）与底部键位提示**只留在新建会话页**，已有会话页不显示（用户口径「已经不在新建会话区域了，
      这个不展示了」）；原型与 `ConversationView.tsx` 同步删，空态保留。
    - [x] **Web 前端模块 2：输入卡交互（2026-11-03，用户「模块2可以」）** —— **已落（同一 commit）**：
      Composer 支持多行自适应 + 附件/引用 chips、`@` 文件菜单（↑↓/Enter 插入成引用 chip）、`/` 命令菜单（Tab 补全/Enter 填入）、
      模型下拉切换、空内容置灰、运行中 `■` 停止 + Enter 入队（排队 chip 可删）、状态行 `◌ 运行中 · Ns`；
      审批条 `ApprovalBar` 贴在 composer 上方（`?approval=1` 评审开关，真实 `ask` 事件后续接入）。
      验证：`npm run typecheck` 0 错误、`vite build` 通过、CDP 驱动真交互截图 4 张（`.scratch/web-prototype/impl-composer-*.png`）、
      `npm run check` 全绿。边界：菜单/附件/模型为样例数据；真实文件索引、上传、命令派发、模型生效等随数据/运行时模块接入。
    - [x] **Web 前端模块 3：侧栏真数据 + 行操作（2026-11-03，用户定稿）** —— **已落（同一 commit）**：
      侧栏接 `GET /sessions?grouped=1`（目录分组、活动工作区在前）；搜索只搜标题 + 高亮 + `⌘K`/`Esc`；
      行内重命名（`/sessions/rename`）、行内两步删除（`/sessions/delete`，**连日志一起删**）、置顶（`/sessions/order`）、
      复制会话链接（`?session=<name>` 深链）；行身份 `(root,name)` 修掉跨目录同名串行；只有活动工作区的行给 `⋯`；
      **没有账号机制 ⇒ 侧栏底部删掉账号行**（原型同步）。验证：typecheck 0、`npm run check` 全绿、
      CDP 临时工作区真机验收（列表真接口 / 搜索 4 命中 / clipboard 读回链接 / 重命名落盘 / 删除后 3→2 个日志文件）、
      `packages/web/test/time.test.ts` 6 个单测、截图 `.scratch/web-prototype/impl-sidebar-*.png`。
      边界：会话内容仍是静态流（事件流模块接入后按 `?session=` 载入真实 thread）。
    - [x] **模块 4：右栏 dock（文件 / 终端 / 改动）接真数据 + 收起 rail** —— **已落（同一 commit）**：
      `/files` 懒加载目录树 + 有界筛选遍历（300 目录、跳依赖/隐藏目录）；`/git` + `/git/diff` 真改动列表与
      只读 diff（**进 tab 默认展示第一个改动文件的 diff**，点行切换；`展开`/`收起` 可让 diff 占满右栏）；
      `/terminals` + `/terminal|send|read|close` 真 PTY（无 xterm：回滚文本 + `stripAnsi` 清洗）；
      收起为 44px rail（tab 图标 + 展开）；页脚改真分支/运行中终端数。原型 `module4-dock.html` 6 状态已定稿。
      验证：`npm run typecheck` 0；`vite build`；无 token `daluo serve` + CDP 真机（文件筛选命中 App.tsx、
      diff 真内容、终端 `echo module4-ok` 回显、rail 4 按钮可展开）；`term.test.ts` 3 个单测；`npm run check` 全绿。
      边界：文件无内容预览；终端是行输入（无全屏 TUI/按键转发）；事件流状态待模块 5。
    - [x] **模块 5：会话事件流接真数据（骨架 / 分页 / 流式 / 断线 / 读取失败）** —— **已落（同一 commit）**：
      core 新增呈现投影 `buildThread`（user/assistant 回合、思考、工具调用 `running/done/error`，元数据复用 fold）+
      `GET /thread` 端点（404 不伪装空会话、路径门与 `/page` 同源）；Web 删掉静态样例会话流，接 `/thread` + `/events`：
      载入骨架、历史分页（默认 12 回合并按 12 递增、折叠条数如实）、`assistant/delta` 即时文本 + 落地清空、
      断线横幅 + 立即重连、读取失败页（原因 + 重试 + 返回列表）、工具行 + 受限终端卡、
      输入卡接 `POST /chat`（含空会话页新建会话）与 `/interrupt`。
      验证：`npm run typecheck` 0；`vite build`；无 token serve + CDP 真机（默认会话 3 回合/1 工具行；37 回合会话
      「载入更早的 25 条」→ 点后 13 隐藏；`?session=nope.jsonl` 错误页；**SSE 外部追加日志 1.5s 内回合 6→7**）；
      `thread.test.ts` core 5 + server 3 单测；`npm run check` 全绿。
      边界：历史分页是页面切片（`/page` seq 游标留给大日志懒载）；delta 文本流未接真 LLM 冒烟；后台任务 registry 未接；
      审批条仍为 `?approval=1` 评审入口（模块 6 已换成真 ask）。
      更正（2026-11-03 用户定稿）：`context/injected` 在会话流里**不展示**（投影仍带，UI 过滤；原「折叠成 details」已撤）。
    - [x] **正文格式化 + 执行中状态行**（用户反馈「输出太丑」「执行时也可以出现这种东西」）：
      助手正文改用 `react-markdown` + `remark-gfm`（用户定稿：可以引库，自研更麻烦）——标题/列表/表格/
      行内码/代码围栏/引用/链接（外链新窗口+图标，非 http(s) 降级为文本，原始 HTML 不执行）；
      会话运行中显示「✦ 思考中，用时 N 秒…」进度行（每秒自增，结束消失）。
      验证：`npx vitest run packages/web/test/markdown.test.ts` 5 条全过；typecheck 0；vite build；
      CDP 真跑一轮 LLM：运行中 `.working` = 「思考中，用时 0 秒…」，结束后正文渲染为段落+列表；
      历史会话 `## 验收小节`/表格/行内码/粗体 均正确渲染。
      完成态状态行：每轮最后一条回复上方「✓ 已完成，用时 N 秒」，数字由日志时间戳算（本条回复 ts − 上一条
      用户消息 ts，刷新后仍在，不靠内存计时）；CDP 验到历史会话三行「不到 1 秒 / 4 秒 / 2 秒」与真跑一轮的「2 秒」。
      边界：完成行不可展开（日志无步骤时间线，思考内容在「思考」折叠里）。
    - [x] **模块 9：轨迹页**（P0+P1；用户 2026-11-04 拍板「可以，要补」）：
      契约（`spec/trajectory.md` 演进节）：`TrajectoryStep` 新增 `usage`（原样搬 `message/assistant.usage`，
      没回的字段不出现）/`model`（观测值）/`durationMs`（优先日志实测，老日志退回 ts 差）；
      助手格时长改为优先实测；新增 `system`（`prompt/system`）与 `context`（`context/injected`）两种 kind；
      行摘要给 `policy/profile`/`tool/batch` 人话。
      视图：整页轨迹（← 返回，无侧栏/dock；顶栏 `▤`/⌘T/命令面板三入口）= 账本（轮→请求→格）+ 四态导轨
      （序/时长/时间/实际，测不到画空轨）+ 搜索（摘录/类型名/标识）+ 轮次/请求两组折叠 + 客户端窗口「载入更早」
      + 每 2s 查 `/running` 跟随 + 右侧检查器（概述/参数/结果/计时/用量/原始 JSON，正文用 `/page` 按 seq 回查）。
      验证：web `trajectory.test.ts` 10/10；core `trajectory.test.ts` 17/17；typecheck 0；vite build；
      CDP 真数据 8 轮 14 步 73 格，头部用量合计、工具格 6 tab、参数/用量 tab 实测；npm run check 全绿。
      边界：子调用折叠不做（投影无嵌套调用标识，不摆假开关）；TTFT 不可用（日志不落首 token 时刻）；
      虚拟滚动/时间概览条 P2 暂缓。
      2026-11-04 定稿四答（四问见原型页脚）：① 入口只留顶栏 `▤` + `⌘T`（不加回合尾入口，现状）；
      ② 检查器保持右侧固定栏（不改成覆盖抽屉，现状）；③ **搜索范围 = 整会话**（新增 `轨迹窗口()`：
      搜索非空 ⇒ 全部轮、隐藏轮数 0，命中旧轮直接显示并标「第 N 轮」；本轮实现）；④ **`preamble` 单列「启动前」**
      （新增 `筛选前导()`：可折叠/可点检查器/参与搜索，格数计入头部、轮步不计；本轮实现）。
      验证：web `trajectory.test.ts` 14/14（含窗口/启动前 4 条新判据，先红后绿）；typecheck 0；vite build；
      真机 CDP（s-1793689243823/s-1792977981958）：搜「你好吗」命中窗口外第 2 轮、启动前显示 #2 plan/mode、
      搜 `plan` 保留/搜 `zzzz` 隐藏启动前且出「没有匹配的格」、启动前节可折叠可点开检查器。
    - [x] **模块 10：右栏 dock 深化 P0+P1**（2026-11-04，用户「可以，没什么问题，允许上 xterm，P0,P1,P2，按顺序来」）：
      原型 `packages/web/prototype/module10-dock.html`（5 张状态卡，真数据）；spec 见 `spec/web-ui.md` 模块 10、
      `spec/web-files.md` 决策 8、`spec/web-terminal.md` 演进节。
      P0：拖拽调宽（280–640，双击复位 420，localStorage 记忆）+ 文件 tab 树与代码预览同屏/单栏两布局（树在选择时
      不卸载）+ `/file` 分页预览（行号/轻量着色/面包屑/刷新/换行/复制路径/加载更多/字节数）+ `/file-version` 磁盘
      变更条（announce 不 apply）+ 改动 tab 真 diff（双列行号、`+`绿`−`红、增删统计、展开给全高）+ **xterm.js 6**
      多终端（`/terminal/events?raw=1` 原始流 + 12ms 合批 `send {raw:true}` + fit 后 `resize` 250ms 防抖 +
      亮/暗主题跟随）+ 44px rail 记住上次 tab + footer 分支/改动数/运行终端数。
      P1：Markdown 预览（与对话同一 `renderMarkdown`）+ **图片预览**（新 `GET /file/raw`：16MiB 上限、仅图片
      content-type、超限 413 不截断、`sandbox` CSP；页面 `webCsp` 放行 `img-src 'self'`）+ 右键菜单（复制相对/绝对
      路径、在 Finder 中显示，走 `/open-external {path,reveal}`，Linux 无选中语义 501）+ 终端真历史（↑↓ 直通 PTY）。
      服务端：`/file/raw` + `/open-external` 的 `path`/`reveal`（越界 400 不碰执行口；macOS `open -R`、Windows
      `explorer /select,`、Linux 501）；core：PTY 原始字节流（`rawSnapshotMaxBytes` 512KiB）与 `rawSnapshot()`。
      验证：web `dock.test.ts` 15/15；core `terminal/session.test.ts` 15/15（+1 原始流判据）；server
      `terminal.test.ts`（+1 raw SSE）、`files.test.ts` 14/14（+4 `/file/raw` 与 sandbox CSP）、`open-external.test.ts`
      12/12、`web.test.ts`（CSP 翻面 1 条）；`npm run typecheck` 0；`vite build`；CDP 真工作区（`s-1793689243823.jsonl`）
      真数据：代码 247 行/259 段着色、README 渲染 h1+7 h2+8 代码块、PNG 真显示 3040×2216、改动 tab `+17 −0` 双列行号、
      真 zsh 提示符 + `echo hi` 回车回显 + ↑ 召回、拖宽 420→516 刷新仍 516、双击 420、rail 展开「终端」记住 tab；
      `npm run check` 全绿。
      边界：P2 见下一条（已落地）；终端字号/字体未接设置；大文件无虚拟滚动。
    - [x] **模块 10 P2：浮出面板 / 多分栏 / 终端上下分屏 / 文档预览边界**（2026-11-04，用户对 04 卡定稿
      「就跟原来一样，只有 PDF 可预览吧」⇒ **只有 PDF 内嵌，Office 一律不内嵌**）：
      原型 `packages/web/prototype/module10-p2.html`（4 张卡）；spec 见 `spec/web-ui.md` 模块 10 P2 节、
      `spec/web-terminal.md` 演进「面板上下分屏」、`spec/web-files.md` 决策 8「PDF 内嵌」。
      **浮出**：dock `⧉` ⇒ `position: fixed` 浮层（**缺省 620×468** 对齐原型 01 卡、居中距顶 56；拖标题栏移动、
      拖右下角缩放，下限 360×280、不超出视口−16）；条上三个按钮照原型：「收回右栏 ⤓（回右栏内嵌）/
      **固定到右栏 ⇥**（吸附右缘 + 全高、禁拖禁缩、再点取消）/ 关闭 ✕（收起到 rail 并退出浮出）」；
      视口 resize 重新夹取；位置/大小/开关/固定态记 `daluo.dock.float.rect`/`.float`/`.float.pinned`。
      **布局三态**（P2 调整，按原型 02 卡）：页签行 `三栏 / 双栏 / 单栏` 分段控件；三栏 = 文件树 + 预览 + 附栏
      （主栏必须是文件；三栏里点终端/改动 tab = 换附栏），双栏 = 主栏 + 附栏，单栏 = 只剩主栏；选择记
      `daluo.dock.layout`，`有效布局()` 按宽度自动降级（双栏 ≥460、三栏 ≥560 且主栏=文件），降级时页签行标
      「自动降为 X」；三栏树宽可拖（缺省 176、夹 140–240、记 `daluo.files.tree`），树栏头 ✕ 收起回双栏；
      主栏↔附栏 5px 分隔条改比例（夹 25%–75%、双击复位 50%、记 `.split.ratio`），附栏页签不能等于主栏
      （撞了把旧主栏挪过去、记 `.side`）；三栏默认把主栏份额调到 0.62（640 宽下预览才留得下）。
      **终端上下分屏**：终端 tab `▤` ⇒ 上下两块**各自独立 PTY**（各自 xterm + `?raw=1` 流 + 状态点），
      下屏自动挑另一个在跑的终端、没有就真新建；5px 分隔条改上下比例（夹 25%–75%、进 0.5 复位）；
      单块可关（PTY 留着）；开关/比例记 `daluo.term.split`/`.split.ratio`。
      **文档边界**：`文件类型()` 新增 `pdf` 一档；PDF 用**同源 `<iframe src="/file/raw?path=…">`** 交给浏览器原生
      查看器（server `rawContentType` 白名单加 `.pdf` → `application/pdf`；页面 CSP **只加** `frame-src 'self'` 一条，
      不放 `object-src`、也不用 `<embed>`）；Office/二进制不内嵌、不画假页面 ⇒ 边界卡（真实大写后缀徽标 + 三个真动作：
      **用系统应用打开** / **在 Finder 中显示** / **复制路径**，失败如实说服务端原话）。
      验证：web `dock.test.ts` **32/32**（P2 +17：浮出缺省 620×468/夹取/字段级回落/JSON 读写/开关记忆、固定态记忆、
      布局三态宽度降级、树宽夹取与记忆、分栏比与附栏≠主栏、终端分屏开关+比例记忆、pdf 分类、Office 标签）；
      server `files.test.ts` 15/15（+1 手写 589B 真 PDF → `application/pdf`、`.html` 仍 octet-stream）、
      `web.test.ts` 11/11（+frame-src 存在/object-src 不存在/塞回旧值翻面/三锚点 fail-loud）、
      `static.test.ts` 18/18（自定义 `uiCsp` 基线同步）；`npm run typecheck` 0；`vite build`；
      **CDP 真 serve 活体**（`:5194`，真工作区）：浮出缺省 **620×468**（x=410,y=56）→ 拖到 (520,116) → 缩到 620×460 →
      刷新原样恢复 → 收回后 `position: relative`；「固定到右栏」后 `right/top/bottom`=8/8/8、tag「已固定」、取消固定回浮动；
      **三栏**：dock 640 下 `.dock-pane`=2 且主栏 `files-wrap.force-split`（树 176 + 预览 + 附栏终端），拖树分隔条后
      `daluo.files.tree`=216、树宽 216；树栏头 ✕ 后布局键回「双栏」；dock 400 下选三栏 ⇒ 自动降为单栏（`.dock-pane`=0）；
      双栏附栏=终端、拖分隔条比例落 0.25、关附栏回单栏、刷新恢复浮出+布局；
      终端分屏后 `.term-split .tp`=2、两个 `.xterm` 各出真 zsh 提示符、头部「term-1 · 分屏 1」、拖分隔条比例 0.71（上屏 540px）、刷新恢复；
      `.docx` 选中出边界卡（DOCX 徽标 + 三个按钮 + 真动作说明）；最小 PDF 选中后 `.pv-pdf` iframe 419×758、
      子 frame `mimeType: application/pdf`（非不透明 origin），Chromium 查看器真渲出「PDF preview OK」。
      边界：只有 PDF 可内嵌（Office 一律外置动作，不引文档内核）；分栏只支持两栏、终端分屏只支持上下两块；
      浮层同一时刻只有一层；终端分屏不记「下屏是哪个 id」（会话 id 每轮本来就变）。
      `scripts/source-budget.json` 未动：`server.ts` 一行没改，web 侧新逻辑都在 800 红线内（Dock 517 / dock.ts 561）。
    - [x] **Web 权限档语义收口：「完全放开」= 全部放行（不跑 Guardian；review 接审批卡）**（2026-11-04）：
      用户真机截图：档位「完全放开」下 `node .scratch/...demo.ts | head` 工具卡 `失败`，正文
      「Guardian 需人工 review：执行本地 TypeScript 脚本可能产生未知副作用或泄露数据…」；用户问
      「完全权限为什么还能被拦住呢」，并定口径 **「完全权限就是全部放行」**。真因三层分叉：
      ① 权限档只管 policy ask，Guardian 是 `tools/execute` 外层 LLM 审查、与档位无关（默认恒挂）；
      ② Web/serve 没有 TUI `/danger` 的绕过开关（serve 不传 `guardian`、也不认 `DALUO_DANGER`）；
      ③ Guardian `review` 要「交给人看一眼」，但服务端从没接 `guardianConfirm` ⇒ 直接变 error，没有人可问。
      修法：服务端把**当前档**提成单一来源 `现档()`（`effectiveProfile ?? opts.profile ?? 'danger-full'`），
      policy `getProfile` 与 Guardian 共用；接 `guardianEnabled: () => 现档() !== 'danger-full'`
      （完全放开 ⇒ 不审）与 `guardianConfirm` → 页面审批通道（低档 review 问人：允许才执行，拒绝/超时仍 error）。
      UI 同步：确认框/档说明改成「不再限制路径，也不再跑 Guardian 审查（全部放行），风险自负」，
      删掉与事实不符的「每条命令仍会先问你一次」；原型 `module7-settings.html` 两处文案同步。
      验证：新增 `packages/server/test/guardian-profile.test.ts` 3/3（真 HTTP `/chat` + 真事件日志 + mock LLM）；
      反向红样：删 `guardianEnabled` ⇒ 60s 超时红、删 `guardianConfirm` ⇒ `waitForAsk 超时` 10.5s 红，还原后绿；
      CDP 真机核对确认框文案（`/tmp/profile-full-open-dialog.png`）；`npm run typecheck` 0；`npm run check` 全绿。
      spec `spec/permission-response.md` 演进节 + `spec/web-ui.md` 模块 7 行；复盘
      `postmortem/0008-full-open-still-guardian-blocked.md`。
    - [x] **设置页「测试连通」不再铺模型清单（用户真机反馈）**（2026-11-04）：
      用户在「设置 → 模型与提供方」点「测试」，行内铺出几百个模型名，问「我点的是测试，那就应该是测试是否联通，
      而不是获取模型」。真因：`/provider/test` 的 `models` 是**名字数组**，旧文案写
      `` `${String(result.models ?? 0)} 个模型` `` ⇒ `String(数组)` 把元素逗号拼开。修法：文案抽纯函数
      `测试文案`（`packages/web/src/providerTestText.ts`）——首判定 `completionOk`（最小补全真出话才算连通），
      清单只在没拉到时附注一句；按钮改名「测试连通」；清单归「获取模型」。补 `ProviderTestResult.probedModel/latencyMs`
      （服务端早回了、页面类型没声明）。验证：`packages/web/test/providerTestText.test.ts` 4/4
      （全通只报型号不铺清单 / 补全失败带原因 / 本地端点无 `/models` 仍报连通 / error 字段不吞）；
      CDP 真机点 `api.deepseek.com` 行「测试连通」⇒ `连通 ✓ 1238ms · 补全 ✓（deepseek-flash）`（34 字，
      无逗号清单/「个模型」）；typecheck 0；vite build；`npm run check` 全绿。spec `spec/web-ui.md`
      模块 7（提供方行 + 边界③ + 演进小节）；复盘 `postmortem/0009-provider-test-dumps-model-list.md`。
    - [x] **「获取模型」改成浮层选择器（带筛选）**（2026-11-04，用户原话：「获取模型后，模型列表应该是选择器，选择器可以筛选模型」）：
      原先是内联面板（158 个模型把页面撑开、看着像一段输出）；改成锚在那一行「获取模型」按钮下方的浮层选择器：
      筛选框自动聚焦（输入即过滤）、`没有匹配的模型` 空态、`Esc`/点外面/取消关闭、全选/清空/保存不变。
      验证（真机 CDP 1440×900）：`.picker` computed `position=absolute`、`top=264` 紧贴行底 `259`、宽 520；
      筛选 `claude-opus` ⇒ 158 → 12；`zzz-nope` ⇒ `没有匹配的模型`；`Esc` ⇒ 关闭；截图 `/tmp/provider-picker-popover.png`；
      typecheck 0；vite build；`npm run check` 全绿。spec `spec/web-ui.md` 模块 7（获取模型行 + 演进小节）。
    - [x] **会话区底色改白，和侧栏/右栏统一（2026-11-04，用户反馈「会话区需要白色，和其他几个窗口一致」）**：
      亮色下会话区（`.main`）用 `--bg` 灰底 `#f6f6f7`，而侧栏/右栏和卡片是 `--panel` 白 `#fff`，并排像没刷完；
      暗色同理（会话区 `#0e0f11` 比面板 `#16171a` 更暗）。改 `packages/web/src/styles/app.css` 三处：
      `.main` → `--panel`、`.topbar` 混色 → `--panel`、`.composer-wrap` 渐隐终点 → `--panel`；
      `body` 的 `--bg` 与设置页/轨迹页画布不动（见 spec 边界）。验证（真 serve + 临时 light 配置，CDP 1440×900）：
      `.main`/`.topbar` computed `rgb(255, 255, 255)`；空态页同底色；`data-theme=dark` 后 `.main` computed
      `rgb(22, 23, 26)` = `--panel`，与侧栏/右栏一致；thread 里用户行/工具行卡片的边框仍清楚；
      截图 `.scratch/conv-white-evidence/`。typecheck 0；vite build；`npm run check` 全绿。
      spec `spec/web-ui.md` 演进节「会话区底色与侧栏/右栏统一」。
    - [x] **模块 13：智能体团队 + 后台任务（2026-11-04；用户对四问定稿「只读，可以加认领，其他的都同意」）**：
      用户截了 DSH GUI 的「智能体团队弹窗 / 子智能体下拉 / 后台任务下拉」问「这里有做不」；先出 7 帧原型
      `packages/web/prototype/module13-team-tasks.html`（顶栏读数 / 团队浮层 / 任务展开 / 子智能体 / 后台任务 /
      空态 / 暗色），用户四答定稿后落地。**唯一写操作 = 认领**（其余只读）。
      页面：`packages/web/src/components/TaskPanels.tsx`（`PanelChips` + `TaskPanelPopover` 三弹层）+
      `taskPanels.ts`（纯格式化：时长 / 读数 / 筛选映射 / 认领出现条件）+ `useTaskPanels.ts`（三路
      `Promise.allSettled` + 4s 轮询 + 动作后静默刷新）；`TopBar` 加 `panels` 插槽、`ConversationView` 接线。
      服务端：`packages/server/src/team-panel.ts`（`/team` 读面组装：durable phase→派生状态回落、ready/计数/
      写作用域告警读时派生、任务按 `task-<n>` 数字 id 升序；`/team/claim` 走 TeamService CAS，TeamError 映射进
      封闭错误码词表：404 `not-found` / 409 `conflict` + `stale:true` / 会话在跑或外部写者 409 `busy`）+
      `server.ts` 新路由 `/team`、`/team/claim`、`/subagents`（label/taskStatus/elapsedMs/replyTail）、
      `/subagents/stop`、`/tasks/clear`；`GET /tasks` 收口成统一执行态 + 输出尾巴 ≤4000。
      core（不动事件契约）：`AsyncAgentTask.startedAt/finishedAt`（进程内字段）、`BackgroundRegistry.clearFinished()`、
      `RunInput.onTeamService`（server 按日志文件存运行中的 TeamService，`/team` 用它保持 running 真实）。
      验证：server `team-panel.test.ts` 9/9（含任务数字 id 升序、认领 CAS 语义）+ `team.test.ts` 6/6（端点形状/
      状态码/stale 语义/清空只清终态）；core `task-list.test.ts` fixture 更新；web `taskPanels.test.ts` 12/12；
      `npm run typecheck` 0；`npm run build -w @daluo/web`；**活体 CDP**（真 serve + 真团队日志 + 进程内 spawn，
      1120×900）：顶栏三读数与单行标题、团队浮层 9 成员 + 5 任务 + 筛选计数、待认领 task-13 认领后
      `/team` 回 `status:in_progress owner:lead revision:2` 且卡不跳位、子智能体 3 行（时长每秒走 / 停止键）、
      后台任务 3 运行 + 已结束 1 →「查看已结束」→ `清空` 后「已结束 0」而运行中仍在、暗色、空团队会话空态、
      控制台零错误。spec `spec/web-ui.md` 模块 13；原型状态 `packages/web/prototype/README.md` 改「已落地」。
    - [x] **模块 14：会话管理 + 侧栏深化（2026-11-05；用户定稿「分叉做到消息上、切到新会话出弹窗、导出不做、归档和标签按原型」）**：
      用户指着侧栏行菜单问「分叉为啥不直接做到消息上呢，导出其实不是很必要。归档就按原型来吧。标签也按照你说的来」，
      再问「切到新会话，出弹窗。按钮的话，你觉得放哪里比较好？」→ 采纳「两边都放、都只在 hover 时浮现」。原型
      `packages/web/prototype/module14-session-admin.html`（8 帧：行菜单收敛 / 标签胶囊 + 弹层 / 已归档区 / 归档确认 /
      消息级分叉 hover / 切新会话 + 弹窗 / 分叉失败真 400 原话 / 暗色），真 serve 抓的 `/sessions` + `/thread` +
      `/sessions/anchors` 快照，样式逐字取自 `app.css`。
      **落地**：web `sessionAdmin.ts`（标签行↔字典、`splitArchived`、助手锚点、`canFork` 三态纯函数）+ `Sidebar.tsx`
      （行菜单三段收敛、标签胶囊行内第二行、标签编辑弹层整份覆盖、归档中性行内确认、底部「已归档 N」折叠区 + 取消归档、
      「没有活跃会话」空态）+ `Thread.tsx`（用户气泡 hover「从这句分叉」、助手收尾块动作行「从这条回答分叉」、
      打开会话抓 `/sessions/anchors` 决定按钮显不显、服务端原话挂被点消息下 `.msg-error`）+ `ForkDoneDialog.tsx`
      （切到新会话后弹窗：引用原话 / 第 N 轮 / seq / 时间 / 源会话 + 回到源会话/开始输入）+ `App.tsx` 接线
      （`fetchSessions({archived:true})` 分堆、fork 后刷新+切换、归档/标签回调）；`api.ts` 补 `labels/forkedFrom` 字段 +
      `archiveSession/setSessionLabels/forkSession/fetchForkAnchors`；`app.css` 新增模块 14 段（标签/归档/弹层/消息分叉/分叉弹窗，深浅色同套 token）。
      服务端**无新路由**：`/sessions` 行补 `forkedFrom {file,seq}`（fold 里本来就有的出生记录，`spec/session-tree.md` 决策 1；
      路由计数判据不动），`scripts/source-budget.json` server.ts 4600→4601 显式入账（+1 行，行只在此处组装）。
      验证：web `sessionAdmin.test.ts` 7/7（标签去空白/丢空键/重复键覆盖/空值保留/清空、归档分堆、锚点、`canFork`）；
      server `session-fork.test.ts` 4/4（新增 `/sessions` 行报 `forkedFrom`、根会话不报）；`npm run typecheck` 0；
      `npm run build -w @daluo/web`；`npm run check` 全绿；**活体 CDP**（真 serve + 真工作区，1120×900）：
      标签胶囊真出现、菜单六项三段顺序、归档→「已归档 1」→取消归档回主列表（`/sessions` 真值对拍）、
      标签弹层保存真落盘、用户消息 hover「从这句分叉」、点它 → 切到新会话 + 弹窗（原话/第 N 轮/seq/源会话）、
      「回到源会话」跳回、`.fork-badge` 出现、暗色、控制台零错误。spec `spec/web-ui.md` 模块 14；
      原型状态 `packages/web/prototype/README.md` 改「已落地」。
    - [x] **模块 15：输入区补全 —— @ 引用 + 输入队列（2026-11-05；用户回图定队列卡片样式「队列做成这样就行了」）**：
      用户看完模块 15 原型后贴了一张队列卡片截图（头部「2 条排队消息」+ 折叠 / 行 = 编号 + 编辑·删除·↑ /
      底部「Cmd/Ctrl+Enter 插话发送全部排队消息」）说「队列做成这样就行了」。原型
      `packages/web/prototype/module15-mentions-queue.html`（8 帧：真候选 @ 菜单 / 输入过滤 / 引用芯片 × 发送后 @path /
      排队卡片 / 行内编辑 / 折叠与空态 / 边界真 400 / 暗色）随之改成该结构；数据 = 真 serve 抓的
      `/refs?query=` 五组候选 + 真 `POST /queue` 入队两条后的待发项。
      **落地**：`composerMentions.ts`（`refLabel` 目录尾斜杠、`composePrompt` 发送时把 `@path` 并回正文且不重复、
      `splitMentions` 气泡高亮切分）+ `Composer.tsx`（`@` 候选改查 `GET /refs?query=`，120ms 防抖 + 过期响应丢弃 +
      截断/错误/空态照写；芯片按 path 去重；发送走 `composePrompt`；运行中 Enter 入队、`⌘/Ctrl+Enter` 插话全部；
      busy 不再关掉 `@` 菜单）+ `QueueDock.tsx`（头部计数 + 折叠、行 = 编号 + 内容 + 编辑/删除/↑、行内编辑、
      底部快捷键、`pending` 空则整卡不渲染）+ `ConversationView.tsx`（队列操作收口：`POST /queue` 的
      add/edit/remove/steer，成功后 `thread.reload()` 重取 fold 投影，失败原话留在卡片下方独立 `.q-error.standalone`）+
      `Thread.tsx`（用户气泡 `@path` 高亮；删掉旧的 statusline 排队小 chip，队列卡片接管）+ `api.ts`
      （`fetchRefs` + `enqueueInput/editQueued/removeQueued/steerQueued`，`RefCandidate`/`QueueReply` 类型）+
      `app.css` 新增模块 15 段（候选路径省略 / 提及高亮 / 队列卡片 / 独立错误条，深浅色同套 token）；
      `data.ts` 删掉写死的 `mentionCandidates` 演示候选。服务端**无改动**（`/refs` `/queue` 早就有，
      `spec/input-queue.md` 已定语义；路由计数与 source-budget 均不动）。
      验证：web `composerMentions.test.ts` 11/11（`refLabel`；`composePrompt` 只在引用/文字+另起一段/已手打不重复/
      token 边界/无引用/重复引用去重；`splitMentions` 无提及/中间提及/目录尾斜杠/空文本）；web 全套 119 条全绿；
      `npm run typecheck` 0；`npm run build -w @daluo/web`；`npm run check` 全绿；**活体 CDP**（真 serve + 真工作区，
      1440×900）：`@` 出真候选、选中进芯片、发送后 `message/user` 文本含 `\n\n@packages/web/src/composerMentions.ts`
      且气泡 `.mention` 高亮、模型回「好。」；运行中 Enter 入队（「排队 1 条」+ 卡片 1 行、`/queue` 真落盘、
      跑完自动作为下一回合输入并清空）；`✎` 保存真改 `inbox/edited`；`↑` 改档后标「插话」且 `/queue` 变 `steering`；
      `✕` 删除后计数一致；`⌘/Ctrl+Enter` 3 条全改 `steering`；外部删掉后再点 `✕` → 卡片下方显示真 400 原话；
      暗色卡片 `rgb(22,23,26)`、控制台零错误。spec `spec/web-ui.md` 模块 15；
      原型状态 `packages/web/prototype/README.md` 改「已落地」。
    - [x] **模块 16：附件真上传 —— 文件 / 拖拽 / 粘贴截图（2026-11-05；用户三答「其他的可以，按你说的来」：保留缩略图与粘贴入口）**：
      输入卡的 `+` 此前是演示按钮：从 `data.ts` 拿写死的文件名塞 chips、**发送时丢掉**。本模块接服务端既有
      `POST /upload`（`spec/attachments.md`；服务端**无改动**、无新路由、无新事件、`message/user` 仍纯文本）。
      原型 `packages/web/prototype/module16-attachments.html`（8 帧；真数据：四次真上传 200/200/413/400、
      `/file` 对 PNG 真 415、真 `POST /chat` 一轮后的 `GET /thread`：user 439 → read_file 443 → assistant 447）。
      **落地**：新增 `packages/web/src/attachments.ts`（`上传附件` = 原始字节 `POST /upload?name=`；
      `格式化字节` / `粘贴文件名`（`粘贴图片-HHMMSS`，多张加 `-N`）/ `附件引用`（只算 ok、按 path 去重）/
      `可以发送`（正文·引用·附件任一，上传中/失败拦截））+ `components/AttachmentDrop.tsx`（`useFileDrop` 深度计数 +
      `.drop-overlay` 遮罩）+ `Composer.tsx`（`+` 打开原生 file input multiple；`uploading → ok|failed` 芯片 +
      缩略图/「可读」/「非文本 · 模型读不到」标签（2026-11-05 补丁改为「图片」/「非文本 · 只落盘」）+ 发送闸「本模型不支持图片」；`paste` 取 `image/*` 走同一通道；发送与运行中入队都走
      `composePrompt(value, [...refs, ...附件引用])`；失败照抄服务端原话 + 大文件另一条路；`✕` 只移除引用不删盘上文件）+
      `ConversationView.tsx`/`EmptyView.tsx`（整个中列挂拖拽 handlers，文件交给输入卡的 `ComposerHandle.addFiles`）+
      `app.css` 模块 16 段（芯片标签/缩略图/错误条/拖拽遮罩，深浅色同套 token）；`data.ts` 删掉写死的 `demoAttachments`。
      **同 commit 修模块 15 遗留**：`EmptyView` 的 `onSend` 用 `draft.trim()` 覆盖了 `Composer` 已合成的正文
      （空态发 `@` 引用/附件时提及被丢），改成收到什么发什么。
      验证：web `attachments.test.ts` 8/8（字节格式 / 粘贴命名 / 附件引用去重与状态过滤 / 可发送拦截 /
      URL 编码 + method·body 原样 + 413 服务端原话透传）；web 全套 127 条全绿；`npm run typecheck` 0；
      `npm run build -w @daluo/web`；`npm run check` 全绿；**活体 CDP**（真 serve + 真工作区 `/tmp/m16-demo`，1440×900）：
      `+` 传 89 B 文本 → 「可读」；传真 PNG → 「非文本 · 模型读不到」且缩略图 `naturalWidth > 0`（真 `/file/raw`）；
      传 1.2 MB → 「失败」+ 输入卡内 413 原话 + 发送键置灰；拖拽悬停遮罩 + drop 后 `m16-dropped.txt` 真落盘；
      粘贴截图 → `粘贴图片-110040.png` 真上传；发送后 `message/user` = `只回一个字：好\n\n@.daluo/uploads/m16-send-check.txt`
      且气泡 `.mention` 高亮、模型真 `read_file` 后回「好」；只发图片 `message/user` = `@.daluo/uploads/m16-only-image.png`，
      模型回复「read_file 拒绝二进制…不能说『看过了』」（非文本边界是模型侧事实）；暗色芯片/遮罩正常、控制台零错误。
      spec `spec/web-ui.md` 模块 16 + `spec/attachments.md` 决策 5 / Out of Scope 第 4 条同步；
      原型状态 `packages/web/prototype/README.md` 改「已落地」。
    - [x] **模块 16 补丁：发送时直接提示「本模型不支持图片」（2026-11-05；用户口径「不用，发送消息的时候，直接提示，本模型不支持图片就行，不需要其他的东西」）**：
      用户否掉整片「多模态输入 + 选择模型勾输入类型」设计（模块 17 原型 `module17-vision.html` 同 commit 撤回），
      只保留一道发送前提示。**根因承认**：模块 16 的「非文本 · 模型读不到」是错误归因——模型是多模态的，
      core/TUI 早已支持用户附图（`UserImage` + `message/user.images` + `planUserImages` → `[text, image_url…]`，
      TUI 刀72 已用），断点在 Web 没把图并进请求。
      **落地**：能力规则落在 core `visionForModel`（`session/user-config.ts`，与 `windowTokensForModel` 同处：
      当前提供方下模型级 `vision` > 当前提供方级 `vision` > `false` fail-closed；无提供方 = `undefined` 退回运行连接）
      + `GET /models` 新增 `currentVision`（server 只留一行接线；`scripts/source-budget.json` 按 +2 行显式入账并附 note）+
      `api.ts` `ModelsData.currentVision` + `attachments.ts`（`附件项.mediaType` + `是图片附件`/`有图片附件`/
      `图片发送提示`：模型明确不支持且本次有图 ⇒ `本模型不支持图片`，未知不拦）+ `Composer.tsx`（发送/入队前
      过图片闸，拦下保留草稿与附件；红条提示 + 换模型/移除图片指引；芯片文案改「图片」「非文本 · 只落盘」；
      `session` prop 拉 `/models?session=`）+ `ConversationView.tsx` 传 `session`。
      验证：core `vision-for-model.test.ts` 6/6（模型级压提供方级双向 / 未声明随提供方 / 清单外随提供方兜底 /
      关掉的条目不算 / 无提供方 = undefined）；server `model-vision.test.ts` 3/3（模型级 true / 模型级 false /
      换提供方后提供方级兜底）；web `attachments.test.ts` 13/13（新增图片识别 2 + 发送闸 3）；
      `npm run typecheck` 0；`npm run build -w @daluo/web`；
      **活体 CDP**（真 serve 两套临时 HOME 配置，工作区 `/tmp/m17-demo*`）：无 vision 配置下粘贴截图 → 芯片「图片」，
      点发送 ⇒ 不新建会话、红条「本模型不支持图片」、草稿与附件保留；vision 配置同操作 ⇒ 无提示（链路仍是 `@path`）。
      spec `spec/web-ui.md` 模块 16 补丁 + `spec/attachments.md` 决策 4 同步；原型 `module16-attachments.html` 芯片
      文案与说明同步、`prototype/README.md` 模块 16 行更新。**边界**：声明了图片输入的模型本次仍收不到图字节——
      要接得改 `ChatRequest`/`RunInput.images`，是另一片。
    - [x] **模块 17：`/chat` 接入 image —— 图随消息真正发给模型（2026-11-05；用户原话「/chat接入image吧」）**：
      core/TUI 早有用户附图通道（`UserImage` + `message/user.images` + `RunInput.images` + `planUserImages`
      → `[text, image_url…]`，刀72），断点只在 Web：模块 16 把图并成 `@path` 文本，模型拿不到字节。
      **不做**设置页/输入类型选择器（用户 2026-11-05 明确否掉「不需要其他的东西」），只把发送链路接上。
      **落地**：① core 新增 `session/image-bytes.ts`（`sniffImageMediaType` / `imageDimensions`，PNG/JPEG/GIF/WebP
      按字节头认、读尺寸纯 JS）——TUI `paste-image.ts` 的 `认图片类型`/`图片尺寸` 改为从 core 单一实现再导出
      （CLI 23/23 原样绿）；`buildThread` 给 user 回合带出 `images`；② server 新增 `chat-images.ts`
      （`resolveChatImages`：路径过既有 `resolveWorkspacePath` 门 + `readWorkspaceBytes` 读真字节 + 字节头认
      mediaType/尺寸，不采信客户端报的字段，最多 4 张/单张 ≤4 MiB；`threadImagesRelative`：`/thread` 把绝对路径
      换成工作区相对路径，越界的图丢掉不泄露本机目录）+ `/chat` 接 `images` 并传 `runner.run({ images })`
      + `/thread` 用相对化投影；③ web `api.ts`（`ChatImageRefData` + `sendPrompt(..., images)` + `ThreadImageData`）+
      `attachments.ts`（`附件引用` 排除图片；`图片引用` 只算 ok 图并去重；`图片占位文本`）+ `Composer.tsx`
      （图随 `images` 发；只发图不打字时正文 `[图片 #1]`；运行中带图入队明确拒绝「运行中不能排队带图」——
      `POST /queue` 只存文本，不静默丢图）+ 视图/App 透传 + `Thread.tsx` 用户气泡画缩略图（`/file/raw` 真字节、
      点开原图；占位行不显示）+ `app.css` `.user-images`。
      **契约**：`POST /chat` 新增可选 `images: [{path}]`（工作区相对路径，上传响应原样）；事件仍是既有
      `message/user.images`（绝对路径 + 真 mediaType/bytes/尺寸），**不改 schema、不新增事件**。
      **测试**：core `image-bytes.test.ts` 5/5 + `thread.test.ts` 8/8（+1 图带出）；server
      `chat-images.test.ts` 4/4（真 `image_url` 分片发给假上游 / 事件绝对路径 + `/thread` 相对路径与真尺寸 /
      文本冒充图 400 / 不存在·越界·超张数 404·400·400）；web `attachments.test.ts` 16/16（+3：图片引用去重 /
      正文排除图片 / 占位文本）；`npm run typecheck` 0；`npm run build -w @daluo/web`；`npm run check` 全绿。
      **活体 CDP**（真 serve + 真网关 deepseek-flash（vision 开）配置，工作区 `/tmp/m17-image-demo`）：新会话传
      `验证图.png`（480×240，3024 B）→ **只发图不打字** ⇒ `/chat` 请求体
      `{"prompt":"[图片 #1]","images":[{"path":".daluo/uploads/验证图-4.png"}]}`；`/thread` user 回合
      `images[0] = {path:".daluo/uploads/验证图-4.png", mediaType:"image/png", bytes:3024, width:480, height:240}`；
      气泡缩略图 `naturalWidth=480`、占位不显示；模型原话答出「`DALUO-173` / `MODULE 17` / 红色实心圆 / 480×240」
      ——真读图。JSONL 里 `message/user.images[0].path` 是绝对路径
      `/private/tmp/m17-image-demo/.daluo/uploads/验证图-4.png`；控制台零错误。
      spec `spec/web-ui.md` 模块 17 + `spec/attachments.md` 决策 4/5 与 Out of Scope 第 1 条同步；
      原型 `module16-attachments.html` 说明与 `prototype/README.md` 模块 16 行标注「模块 17 起图随消息发送」。
    - [x] **模块 18：目标（`/goal`）+ 计划模式开关（2026-11-05；用户五条裁定）**：
      用户口径：目标就一条 `/goal <目标>` 命令（不要弹层/编辑表单）、目标条放**输入卡上方**、需要**暂停/恢复**、
      长目标 hover 可看全文、清除后**直接消失**（不二次确认）；后续补答「不需要 pause/resume 命令，只看条上按钮」
      「计划模式跑中禁用」。**落地**：① core 契约 `Goal.status` 加 `paused`（唯一契约变更；`schema.ts` +
      `spec/session-event.md` + `spec/goal.md` 同改）——暂停=用户挂起，completion-guard 只认 `active`，
      所以暂停不逼完成、恢复写回 active；模型面 `goal` 工具仍只有 active/completed/blocked；
      `session/goal-ops.ts` 新增 `pauseGoal`/`resumeGoal`，`session/lifecycle.ts` 新增 `setPlanMode`；
      ② server 新增 `packages/server/src/goal-routes.ts`：`POST /goal`（set/pause/resume/clear，set 不设 criteria）
      + `POST /plan-mode`，会话在跑 409（与 `/sessions/rename` 同一道写者闸）；③ web 新增
      `goalCommand.ts`（`解析目标命令`：`/goal <目标>` vs 空参数 usage vs `/goals` 不误判）+ `GoalBar.tsx`
      （输入卡上方一行：目标 + 状态 + ⏸/▶ + ✕，长目标 title 全文）+ `goalApi.ts`；`ConversationView.submit`
      与 `App.sendFromEmpty` 拦截 `/goal`（不跑模型）；`Composer` 拦截跑中 `/goal` 排队（明说等这轮结束）；
      计划模式 chip 在输入卡右侧、`disabled = busy`；操作后 toast + 重取 `/thread`（前端不留影子状态）；
      ④ 被：`scripts/source-budget.json` 按 server +10 行显式入账（端点体全在新文件，已先说治本路径）。
      **验证**：core `goal-ops.test.ts` +1（pause/resume/`goalUnconfirmed` 语义/幂等/无目标抛）；
      server `goal-routes.test.ts` 3/3（全链路 set→pause→resume→覆盖→clear 墓碑 + `/thread` 投影；
      失败不写半截；`/plan-mode` 进 fold）；web `goalCommand.test.ts` 3/3；`npm run typecheck` 0；
      `npm run build -w @daluo/web`；`npm run check` 全绿。**活体 CDP**（真 serve + 真会话 `/tmp/m18-impl-demo`）：
      `/goal …` 发送 ⇒ 目标条出现 + toast、thread goal=active（无模型回合）；⏸⇒paused、▶⇒active、
      ◐⇒planMode true/false、✕⇒goal 消失（日志留 `goal/cleared`）；控制台零错误。
      spec `spec/web-ui.md` 模块 18 + `spec/goal-ops.md` 决策 2/测试/Out of Scope + `spec/goal.md` 演进 +
      `spec/session-event.md` 枚举 + `spec/plan-mode.md` 用户开关演进同步；原型 `module18-goal-plan.html`
      与 `prototype/README.md` 行改「已落地」。
    - [x] **模块 19：子智能体对话 —— 查看成员子会话 + 发消息 / 唤醒（2026-11-05；用户「先做子智能体对话吧」）**：
      背景：模块 13 的团队/子智能体面板只有只读汇总（花名册/状态/输出尾/停止），看不到子会话、不能发消息；
      core 早有 `TeamService.sendMessage`（`team/message/queued`）、`wakeMember`、`team/message/*` 事件与
      子会话路径 helper（`peerLogFileIn` / `seatLogFileIn`）。
      **落地**：① server `team-panel.ts` 新增 `GET /team/member`（成员 + 收到的消息 + 子会话只读 thread；
      读不到 `readable:false`；`parentRunning` / `canWake`）、`POST /team/message`（复用在跑 TeamService，
      空闲用只写服务；回执 `queued` + `targetRunning`，不谎报送达）、`POST /team/wake`（只有父会话进程内
      有 TeamService 才可唤醒，否则 409「父会话没在跑」）；`TeamError` → 404/409 busy/400；
      ② web 新增 `teamChatApi.ts` + `teammateChat.ts`（`发送策略`：wake/queue/disabled）+ `TeammateChat.tsx`
      抽屉（成员信息 + 消息投递状态 + 只读子会话 thread 复用主会话 `Thread` + 发消息；每 3s 刷新；
      `wake` 失败含「父会话没在跑」⇒ 如实降级为投递）；`TaskPanels.tsx` 成员行「对话」入口；
      `ConversationView` 接线；③ 子会话路径走 core helper，不在服务端另拼；临时成员 tmpdir 读不到如实空态。
      **验证**：server `team-chat.test.ts` 3/3（seat 子会话真读出 buildThread / temp 无文件 readable=false /
      投递 queued + delivered=false / 空闲父会话唤醒 409 原话 / 空参数零落盘）；web `teammateChat.test.ts` 3/3；
      `npm run typecheck` 0；`npm run build -w @daluo/web`；`npm run check` 全绿。
      **活体 CDP**（真 serve + `/tmp/m19-impl-demo`，seed 父会话 + seat 子会话）：团队浮层 → 成员「对话」→
      抽屉读出只读子会话；发消息 ⇒ toast「已入队（未送达）」+ `/team/member` 多一条 delivered:false；
      无子会话 temp 成员 ⇒ 空态「读不到 ghost 的子会话」+ 发送禁用；控制台零错误。
      spec `spec/web-ui.md` 模块 19 + `spec/agent-team.md`「Web 成员对话」演进同步；原型
      `module19-subagent-chat.html` 与 `prototype/README.md` 行改「已落地」。
      **边界**：父会话空闲不能唤醒（需服务端新起 peer run 装配，另一档）；消息无 live steer；子会话只读。
    - [x] **模块 20：消息动作（复制 / 重答）+ 失败重试（2026-11-05；用户「做这个吧，模块20」）**：
      三件小事、消费方都真：复制回答（剪贴板）、失败重试（重发同一 payload）、重答（从这条问题之前分叉 +
      重发，真产生新回答）。**零新端点、零事件变更**；append-only 不做原地改写。
      **落地**：① `Thread.tsx` 助手动作行加复制图标（`clipboard.ts`：navigator.clipboard → 隐藏 textarea +
      `execCommand('copy')` 兜底，失败如实「复制失败」；复制正文 markdown 原文）；② 用户消息 hover 加「重答」：
       `onReanswer({seq,text,ts,images})` → `App.reanswer`（`分叉锚在之前` → `/sessions/fork` → 新会话 →
       `sendPrompt` 同一 payload，图按路径重发）→ 顶部横幅「已重答：新会话 …（源会话保留）」，源会话原回答不动；
       ③ `App` 失败时保留 `{text,images}`，横幅加「重试」；`retrySend.ts` 纯函数 `重试去向` 判定：最后一条真实
       user 是本 prompt 且其后无 assistant ⇒ 改走重答（避免同一问题两条），否则直接重发；新会话页失败也能重试。
       **验证**：web `retrySend.test.ts` 4/4（重答/重发判定、context 不算 user、分叉锚边界）；`npm run typecheck` 0；
       `npm run build -w @daluo/web`；`npm run check` 全绿（526 文件 / 6014 passed / 7 skipped）。
       **活体 CDP**（真 serve + `/tmp/m20-demo`，真模型）：点第一条用户消息「重答」⇒ 新会话创建、URL 切过去、
       横幅「已重答：新会话 …（源会话保留）」；`/thread` 新会话 = 同一问题 + 新回答，源会话仍有原 3 条 assistant；
       复制在 headless 下被剪贴板策略拒（显示「复制失败」），代码有 execCommand 兜底，真浏览器用户手势可用——
       **复制成功未在活体证明，如实记**。
       spec `spec/web-ui.md` 模块 20 同步；原型 `module20-message-actions.html` 与 `prototype/README.md` 行改「已落地」。
      **边界**：重答 = 新会话 + 真跑一次模型；重试 payload 只在内存（刷新丢）；半截失败只认最后一条 user 且后无 assistant。
    - [x] **跨工作区会话「点开即打开」（模块 21 撤回后的补丁，2026-11-05 用户裁定）**：
      用户原话「我想看图，我直接搜索，然后点开不好吗」——显式工作区模块没必要：侧栏分组/标题搜索
      本来就跨工作区，缺的只是点开别的工作区的行会 404（`/thread` 只认活动根）。**落地**：`Sidebar.onSelect(row, group)`
      把所在分组交给 `App.selectRow`：本组 `active` ⇒ 直接开；否则 `POST /workspace {path: group.root}` 切根 →
      `location.href=/?session=<name>` 重载打开；失败照转服务端原话（409 跑中/400 越界/404 不存在）。
      **撤回**：`module21-workspaces.html` 原型与 README 行同 commit 删除（不立项，拒绝记录写进 `spec/web-ui.md`）。
      验证：`npm run typecheck` 0；`npm run build -w @daluo/web`；`npm run check` 全绿；真服务上从
      `/tmp/m21-demo` 工作区点开 daluo 分组的会话 ⇒ 切根 + 重载后打开该会话（真 thread）。
      **边界**：切根会重载页面（不是只读预览）；跑中切根 409；跨区全文搜索仍不做（`/search` 按活动根）。
    - [x] **模块 21（重新立项）：侧栏视图选项 —— 分组 / 排序 / 筛选（2026-11-05；用户回图「你还不如实现这个」）**：
      显式工作区模块撤回后，按用户贴的 dsh 侧栏菜单实现：分组方式（按工作区 / 按工作区树 / 单列表）、
      排序方式（手动排序 / 最近更新）、筛选会话（隐藏已归档 / 全部对话（显示已归档）/ 仅显示已归档）。
      **落地**：新增 `packages/web/src/sidebarView.ts`（纯函数 `整理会话` + `读偏好`/`存偏好`，localStorage
      `daluo.sidebar.view`；坏值回落缺省）；`Sidebar.tsx` 搜索框右侧加「⇅」按钮 + 三段式菜单，选中即生效；
      把原来「按工作区 + 已归档区」的渲染改成 sections/archivedRows 通用渲染（树父节点无行、子分组缩进；
      flat 单分组；三种筛选控制归档区）；`manual` 保服务端顺序、`recent` 按 `lastActiveMs` 降序；
      `app.css` 加菜单/按钮/树缩进样式。**零新端点、零事件变更**。
      验证：web `sidebarView.test.ts` 7/7（三种分组 / recent 与 manual 排序 / 三种筛选 / query 空分组 /
      偏好坏值回落与写入）；`npm run typecheck` 0；`npm run build -w @daluo/web`；`npm run check` 全绿。
      **活体 CDP**（真 serve + 真列表）：菜单三段都出现；单列表 = 1 个「全部会话」/138 行；按工作区树 =
      `myproject`（父无行）+ `daluo`（138 行）；仅显示已归档 = 主列表空；localStorage 点选即持久化；
      控制台零错误。spec `spec/web-ui.md` 模块 21（重新立项）节同步。
      **边界**：树只两级；「全部对话」保留底部折叠归档区（不内联混排）；偏好只存本机 localStorage；
      内容全文搜索仍按活动根。
    - [x] **模块 22：会话内容搜索（跨工作区）+ 点开跳到命中消息（2026-11-05；用户「这个应该不需要原型吧，但你想做就做呗」）**：
      侧栏标题搜索已跨区，但 `/search` 内容检索只搜活动根、Web 未接入。**落地**：① server `/search` 新增 `all=1`
      （实现抽到 `packages/server/src/search-route.ts`，server.ts 只留调用）：当前根 + 工作区登记根逐根扫，
      命中带 `{workspace,root}`；默认口径形状/索引路径不变。② Web 新增 `searchApi.ts`；`Sidebar` 250ms 防抖
      调跨区检索，结果区「内容命中 · N」+ 工作区/角色/seq/时间/两行 snippet；失败原话。③ 点命中：本区直接
      `?session=&seq=`，跨区先 `POST /workspace` 再打开；App 读 `seq`，`ConversationView` 把窗口放到全量、
      `Thread` 按 `data-seq`/`data-seq-list` 滚动 + `.msg-flash` 2.2s 高亮（找不到安静不动）。
      **验证**：server `search.test.ts` 6/6（新增跨区 all=1：两条会话都命中且带 workspace/root；默认仍只搜
      活动根、响应不含绝对路径）；`npm run typecheck` 0；web build 通过；活体 CDP（真 serve + 真会话）：
      搜「模块 19」⇒ 内容命中 2 条；点第一条 ⇒ `?session=...&seq=58` 滚到含 58 的块并高亮；控制台零错误。
      **边界**：跨区只扫盘不用索引；`all=1` 响应带 root（与 `/sessions?grouped=1` 同口径）；只搜 user/assistant
      正文；跳转是整页刷新。
    - [x] **模块 12：回合文件改动卡（Codex 式）**（2026-11-04；用户定稿四答：「按服务端算，只允许最后一轮，
      放回合末尾，默认展开」）。
      用户在会话流里指着 Codex 的「已编辑 12 个文件 +310 −18」卡问「为什么这里不展示文件有修改的文件呢，类似codex」。
      原型 `packages/web/prototype/module12-file-changes.html`（5 卡，`?only=N` 逐卡评审；真数据见该文件）。
      **落地**：服务端 `GET /turn-changes` 用影子快照算每一轮真 diff（`before` = 该轮 seq 内最早快照、
      `after` = 更晚第一条快照、最后一轮 = 当前工作区；只统计这一轮工具真的改过的路径；见
      `packages/server/src/turn-changes.ts`），`POST /turn-undo` 只允许最后一轮、按 before 快照逐文件回退
      （新建文件真删除）并拒跑中会话；页面在回合收尾插卡、默认展开、逐文件 +/− 上色，`撤销` 走二次确认条，
      `查看变更` 打开右栏「改动」tab。核心快照引擎同 commit 修了三个会挡住本卡的真问题（见
      `spec/workspace-rewind.md` 演进节）：新 workspace 首个快照恒 `unchanged`（无 HEAD 时
      `git diff --cached` 空）、`write_file` 新建文件时 paths 里不存在路径让整批 `git add` 失败、
      点目录 + pathspec exclude 的 git 静默不加。
      **判据**：core `snapshot-diff.test.ts` 11/11（真 git 临时仓：A/M/D 真算、paths 限定、工作区未跟踪、
      二进制、git 不可用、首个快照、点目录、还不存在的新文件）；server `turn-changes.test.ts` 5/5（定位回合 /
      两轮各算各的 / 无快照如实 false / 工作区外不统计 / 撤销只最后一轮且真删新建）；web
      `turnChangesText.test.ts` 5/5；typecheck 0；vite build；**CDP 真机**（真 serve + 真影子仓，1440×900）：
      卡标题「已编辑 2 个文件」+5，默认展开两行（`card-demo-new.md .scratch/ +2`、`card-demo.md .scratch/ +3`，
      `.add` 计算色 `rgb(18,161,80)`），`查看变更` 后 dock `改动` tab active，折叠/展开往返（`.open` + rows 2↔0）；
      撤销确认条文案含文件数/「本轮开始前的快照」/「对话记录不受影响」，确认后卡变「已撤销本轮 2 个文件的改动」、
      磁盘上 `card-demo.md` 回到 3 行、`card-demo-new.md` 已删；撤销后 `/turn-changes` 回 `turns: []`；
      `POST /turn-undo` 乱 key ⇒ 409 `code:"conflict"`。spec `spec/web-turn-changes.md`（新）+
      `spec/web-ui.md` 模块 12 + `spec/workspace-rewind.md` 演进节。
    - [x] **模块 11：插件管理页（用户定稿「整页，但需要有类似的内置插件，立即生效，内置插件不允许停止」）**（2026-11-04）：
      落点 = 设置整页左导航新增「插件」一节（`SettingsPage` 新 section + `PluginSettings`；原型 module11 重画为
      4 帧定稿版，删掉旧口径「启停需重启 serve」「内置决策可全停」）。服务端新模块
      `packages/server/src/plugin-management.ts`：
      `GET /plugins` 把**当前这次装配**（与 `/chat` 吃到的同一份）翻成卡片——id / title / description /
      kind（registry·builtin·user）/ state（active·failed·pending·disabled）/ source / 装配顺序 / 装载日志原文 /
      贡献面（只列与插件 id 同名的脚本·素材·JSON·设置行）/ 页面入口（`mount=plugin` 且真有 index.html）；
      内置与注册表 `locked:true`；装配失败 ⇒ `ok:false` + loader 原话 `rows`（不显示空列表）。
      `POST /plugins/toggle`：只接受用户插件（内置 / 注册表直调 **403 `forbidden`**，不是把开关藏起来）；
      写设置 `plugins.disabled` + **弃按根缓存的装配** ⇒ 下一条消息重新装配（不重启 serve；正在跑的回合不热拆）。
      装配侧：`PluginEntry` 加 `title/description/kind`；`resolveDecisionEntries({disabledPlugins})` 只对用户条目置
      `disabled`（内置即使写进设置也不停）；CLI 与 server 读同一个设置键；`plugins.disabled` 已进 schema 并重生成
      `schema/settings.schema.json`。
      验证：core `disable.test.ts` 4/4（用户停用仍列但标记 / 内置写进列表也不停 / 不传=一个不停 / apply 真没跑
      + 阳性对照）；server `plugins.test.ts` 7/7（★ 同进程跨层：开插件开关 ⇒ 第一轮 bash 被拒 → 页面「停用」⇒
      同一条 serve 第二轮 bash 真跑 → 再启用恢复；内置 403 且设置文件不写；未知 id 404 / 缺 enabled 400；
      装载失败 `ok:false` 原话；未认证 401）；web `pluginPageText.test.ts` 5/5（分类/状态/计数/筛选/空态/提示）；
      `npm run typecheck` 0；`npm run build -w @daluo/web`；活体 CDP 截图见 `.scratch/module11-evidence/`。
      spec：`spec/web-ui.md` 模块 11 + `spec/plugin-system.md` 演进节 + `spec/settings.md` 设置键表。

    - [x] **Web 会话流：「已完成」章不再提前盖（用户真机反馈）**（2026-11-04）：
      用户截图里同屏出现「已完成，用时 N 秒」+「思考中 / 工具进行中」，问「这是不是重复了，
      还有，这里显示完成，但他其实还在执行中」。真因不是重复渲染，而是**块尾判据太早**：
      原来「后面没有下一块 ⇒ 已完成」，而服务端还在跑时最后一块就是正在长的那块，每条助手消息落盘都先盖一次章。
      修法：判据提成纯函数 `回合收尾(busy, 下一块)`（`packages/web/src/threadGroups.ts`）——
      后面跟用户消息 ⇒ 必然已收尾、照盖；没有下一块 ⇒ **只有 `busy === false` 才盖**（`busy` = 本地
      `POST /chat` 未回 或 `/running` 报在跑，2s 轮询；最多晚 2s 显示，不提前）。Thread 改调它。
      验证：`threadGroups.test.ts` 8/8（+3：跑完才盖 / **跑着不盖** / 后面跟用户消息必盖）；
      `npm run typecheck` 0；`vite build`；真机 CDP 真跑（`POST /chat` 强制先 `bash sleep 4`）：
      running 期间最后一块无 `.turn-done`，跑完后出现「已完成，用时 8 秒」；截图与判据见
      `postmortem/logs/0007-cdp-verify.json`。复盘 `postmortem/0007-completed-stamp-while-running.md`；
      spec `spec/web-ui.md` 模块 5 演进节。

    - [x] **同一轮多条助手消息合并成一个块**（用户反馈「他们这不属于同一批调用吗」）：
      `threadGroups.ts` 的 `分块()` 把连续助手消息合成一个助手块（用户消息不合并）；
      助手块只画一次头像/名字/模型/时间，块内按原顺序渲染 思考折叠 / 正文 / 工具卡；
      耗时改为块级（块末条 ts − 前一条用户消息 ts），一轮只显示一行「✓ 已完成，用时 N 秒」。
      验证：threadGroups.test.ts 5/5；typecheck 0；vite build；CDP 一轮 1 用户+5 工具 = 1 个 .ai-head
      + 5 个 .tool-row + 1 行「已完成，用时 23 秒」；npm run check 全绿。
      边界：多段思考各留自己的折叠；只露半轮（用户消息被折叠）时不显示耗时。
    - [x] **「运行中/思考中」改以服务端 `/running` 为准**（用户反馈：输出完了还在「思考中，用时 43 秒」）：
      之前 busy 只由本页 `POST /chat` 的 Promise 决定，请求一断/一悬就永远收不掉；现在每 2s 轮询
      `GET /running?session=`，`busy = sending || running`，`running=false` 时清状态并自动重取 `/thread`；
      别处发起（TUI/别的标签页）的 run 打开页面也能显示、跑完自动收。
      验证：真 LLM 在页面外发起一轮（/running=true）→ 打开页面见「思考中」→ 结束后 ~8s 内自动消失并补上
      最后消息「✓ 已完成，用时 2 秒」；顺手清掉 5194 上重复的两个 serve 进程（同一个端口两个监听）。
      边界：秒数从页面开始显示算（/running 不给 startedAt，不编）；轮询 2s ⇒ 收尾最多滞后 2s。
    - [x] **工具卡原始输出默认收起**（用户反馈 stdout 不该铺在消息流里）：
      工具行只留 状态/工具名/目标/完成；有输出的行可点（「展开输出/收起输出」，aria-expanded），
      失败的工具默认展开（错误不看会误判，running→error 自动展开）；超过 1200 字符仍截断。
      与模块 4「默认展示 diff」不冲突（那是编辑类 diff 卡，这里是 stdout）。
      验证：typecheck 0；vite build；CDP：初始无 `.terminal`、2 个可点行提示「展开输出」，
      点第一行后 `.terminal`=1 且该行变「收起输出」；npm run check 全绿。
    - [x] **模块 8：命令面板（⌘K）** —— **已落（同一 commit）**：
      `⌘K`/`Ctrl+K` 开合（再按关、Esc/遮罩关）；一个列表两组：动作（新会话 ⌘N / 打开设置 ⌘, /
      切主题 / 刷新会话列表）+ 会话（侧栏顺序 + 相对时间，最多 80 条）；输入即筛、↑↓ 回环、Enter/点击执行。
      逻辑（`筛选条目`/`移动下标`）在 `packages/web/src/commands.ts` + 单测 7 条；组件 `CommandPalette.tsx`。
      顺手：用户气泡去掉 `❯` 标识（用户要求「发送的消息不要带标识」）。
      验证：commands.test.ts 7/7；typecheck 0；vite build；CDP ⌘K 打开、分组与 84 条、筛「设置」只剩打开设置、
      Esc 关闭、`.u-mark` 不存在；npm run check 全绿。边界：不做拼音/模糊匹配；不记忆上次查询。
    - [x] **模块 7：设置页（整页 · 多套提供方）** —— **已落（同一 commit）**：
      整页四节（外观 / 模型与提供方 / 权限档 / 关于）+ 侧栏入口 + `⌘,` 真快捷键；
      **提供方多套 CRUD**：列全部（当前/已关闭、密钥末四位）、测试连通（`/provider/test`）、启用、编辑回填、
      停用/开启、删除（当前行禁删禁切）；新增/编辑表单只填名称/baseURL/密钥/窗口；
      **模型由接口拉取后勾选添加**（用户定稿：不铺全量目录）——「获取模型」调 `/provider/test` 拿真实清单，
      内联面板筛选/勾选/全选/保存；**默认模型只显示当前提供方已添加并启用的项**（有会话=改会话，
      无会话=改默认）。用户第三条反馈：权限档不该在设置里 → **移到输入卡 chip**（见下一行）。
      用户反馈：①单套提供方展示不对 → 改成多套；②不要展示所有模型 → 改成拉取 + 勾选；
      ③权限档不该在设置里 → 移进会话输入卡（`⛨` chip）：设置页删掉该节，chip 显示当前会话档/「缺省档」，
      菜单三档双向手切，选「完全放开」先弹确认框（取消不写盘），确认后写 `policy/profile` 并重取 `/thread`。
      验证：typecheck 0；CDP：chip=完全放开（读日志）→ 切只读无弹窗生效 → 切完全放开弹确认、取消不生效、
      确认后生效且日志 +1；设置导航只剩三节；npm run check 全绿。
      ④设置改为**全屏视图**（用户定稿：点设置时不该再看到会话记录）：进入后侧栏与 dock 都不渲染，
      左上角「← 返回」退回会话；CDP 验证：侧栏/ dock 不存在、返回后侧栏回来。

      验证：`npm run typecheck` 0；`vite build`；无 token serve + CDP 读真实配置：2 套提供方渲染、
      模型分组目录、权限档 danger-full 下三档全 disabled、关于节真实路径；`npm run check` 全绿。
      边界：上下文与压缩一节未做（投影无 token 用量）；模型清单整表替换；测试按钮真外呼（本次未点）。
    - [x] **模块 6：审批与提问（ask channel）接真数据** —— **已落（同一 commit）**：
      `buildThread` 带出 `asks.pending`（字段原样，不从输入反推）；审批卡贴输入卡（风险档徽标 / 目标 / 来源 /
      `permissionOptions` 照渲染 / 改后批准 JSON 编辑 / 危险档红底 + 后果提示）；提问卡内联消息流（单选即答、
      多选显式提交、自由输入 Enter）；排队计数「还有 N 个等待确认」；`POST /answer` 409 ⇒ 灰色失效卡留在流里
      且不再弹同一张（本地痕迹，日志真相不变）。用户定稿：贴输入卡 / 红档 + 按钮 / 留在消息流。
      验证：`npm run typecheck` 0；`vite build`；无 token serve + CDP 用两条手工日志造 pending ask（不跑 LLM）：
      权限卡红档 + 2 条排队 → 点按钮 409 → 失效卡 + 自动切下一条；多选提问勾 2 → 提交 409 → 失效卡；
      core thread 测试 6 例；`npm run check` 全绿。
      边界：审批卡不画 diff（只给目标/命令）；origin 只显示类型 + agentId；失效是本地痕迹；真 ask 需真跑模型。
    - [x] **本机 serve 免 token（2026-11-03，用户口径）** —— **已落（同一 commit）**：`daluo serve` 在
      「只绑 loopback + 未声明 `DALUO_SERVE_TOKEN` + 未声明对外公开源」时默认免 token，启动行直接给可打开
      URL；实现 = `startServeServer({ localOpen })` 注入 `via: 'local'` 验证器，`decideAuth` 对 local 跳过
      通道档位（角色仍照常判）；设 token / 公开源即回到 token 流程。验证：`auth.test.ts` local 通道矩阵、
      `serve.test.ts` 启动行与「不带 cookie GET /sessions = 200 / GET / = 200」、真起 `daluo serve`（无 env）
      后 `curl /`、`/sessions`、静态 `assets` 均 200；token 模式回归用例仍绿。spec/web-transport.md §3 已同步。
    - [ ] P6 之后的未收账（都带指针，不许当已收）：①图片预览字节端点（`/file` 对二进制 415 + CSP 只有 `img-src data:`）；
      ②轨迹的搜索/导轨四投影/详情面板/行点击跳转未迁；③`/live` 无 `id:` 帧 ⇒ 断线期间增量不可恢复（服务端现状）；
      ④`/watch` 断线 + `Last-Event-ID` 续取的端到端链路只到纯逻辑判据，未见真浏览器；⑤`/file-version` 探针不接会话
      tool 事件桥（只由 `/watch` 驱动）；⑥若干旧页源码切片判据退役后，对应能力的判据强度如实下降（逐条记在
      `spec/web-frontend.md`「5. P6 切换」）。

## 待办（回炉工程——已实现件厚化，进度对齐 spec/refactor-plan.md）

> 回炉 = 对已实现件做块级重构厚化（非贴片），对照 claudecode/sirius 上游语义。范围/参考语义/判据见 `spec/refactor-plan.md`；**本区是 TODO 追踪入口，每块完成即在此勾 + 更新 refactor-plan 对应节**。

- [x] **回炉0 工具结果统一预算管线** — `spec/result-budget.md`，commit `9ff1f7a`
  - 预算收敛到 dispatch 统一管线：A 级单结果（超限额落盘 tool-results/ + persisted-output stub 含预览/路径，模型 read 续读）+ B 级每批聚合（总和超 200k 逐大落盘）
  - Tool 契约 + maxResultSizeChars（缺省 50k / 更小取 min / Infinity=read 永不落盘）；bash 去工具层 cap + maxBuffer 64MB；read 单次输出 100k 字符护栏
  - 三原则 reconcile：事件存有界 stub=决策真相（重放同态）；溢出文件=可丢弃派生缓存（不进 fold/snapshot）
  - 预算模块/集成 13 用例净新增 + bash-cap 重定义 + read 补护栏；全量 250 绿
- [x] **回炉1 transport** — commit `3409a23`（spec/llm-transport.md 演进节）
  - retry/退避：retryable 分类（408/409/429/529/>=500，4xx 硬错否）+ 指数退避 min(base×2^n,32s) + jitter 0–25% + Retry-After 优先 + abort-aware sleep（llm/retry.ts 纯逻辑可测）
  - 超时：整体超时主动 abort → LlmTimeoutError 不可重试；流式 idle watchdog（默认 90s，cancel + LlmTimeoutError）
  - 模型 fallback：chain 首=请求方生效 model（决策点 override 不被顶掉）+ fallbackModels，capacity 529/429 逐模型整轮重发（不跨 provider）
  - 流式 usage 末块累计；env 可选 DALUO_LLM_MAX_RETRIES / DALUO_LLM_FALLBACK_MODELS
  - llm 系 35 用例（retry.test 15 净新增）；llm.transport 演进 spec 落定（含不移植清单）
- [x] **回炉2 工具集语义** — `60b5cbd`（2a 文件门地基）+ `9e30972`（2b 工具语义）
  - **2a file-gate.ts run 态**：read 去重（同窗口+未变 → 「内容未变」引用上文，对齐 file_unchanged）+ write 覆盖须先 read + edit/write 防陈旧（读后 mtime 变拒，对齐 code3/7）+ 我方 write/edit 后 dirty/更新 mtime（链式 edit 可续）；dispatch 统一门 + readSet/fileState ctx
  - **2b**：grep `head_limit`（默认 250，0=无限）+ truncated/notice + mtime 降序 + `--hidden`；glob 超 100 truncated/notice + mtime 排序；bash 默认超时 120s（上限 600s 入 schema）；edit old==new 拒；read 空文件提示
  - 测试：file-gate 8 + edit-loop write 覆盖未读被拦 + grep/glob 截断 3 + 全量 281 绿
- [x] **回炉3 compaction** — commit `7d1589d`（spec/compaction.md 演进节）
  - token 预算触发替代按消息条数：context-budget.ts（4 字符/token 估算 + 阈值=window-reserve-buffer）；runner `compact`/StepContext.compactBudget
  - request step 发送前检查（估算历史排除固定 system 前缀，超阈值 → compact → 重建再发；breaker 3）
  - compact-prompt.ts 9 段 LLM 摘要模板 + compactSession summarize 回调（失败回落 ruleSummary）；enableLlmSummary 开关
  - chat 默认 64k/keep8；测试 context-budget/compact-prompt/summarize 回落/continue token 触发；全量 288 绿
- [x] **回炉4 policy/sandbox** — `1aedcb3`（spec/policy.md 演进）
  - Profile 三档自动放行 gate：danger-full（缺省）/ workspace（需 OS 沙箱激活否则副作用降 ask）/ read-only（read_file 自动、write/edit 与副作用 bash 降 ask）；SAFE_READONLY_PROGRAMS 只读安全命令自动
  - bash 规则 DSL：{program,args?,action} token 前缀 first-match；分词保守（元字符/未闭合引号不命中）；DSL deny 覆盖默认、allow 先于 ask 子串；DEFAULT_FORBIDDEN/逃逸 deny 兜底；edit 并入路径门
- [x] **回炉5 memory recall** — `c945f9d`（spec/a4-memory.md 演进）
  - recallRanked 相关性排序（key 精确>前缀>子串>content）+ recall 工具取前 8、单条截断 400、超限「另有 N 条」提示（滤噪防灌爆）

### 待办（提示词审计，机制用法引导层）

- [x] **prompt-pass** — `6c1d680`（spec/a2-plan-goal.md 演进）
  - AGENT_SYSTEM_PROMPT 增三层：工具选择偏好（专用工具禁 shell 裸干）/ 预算续读（persisted-output stub 用 read_file 续读）/ 文件门（绝对路径、offset 分段、write/edit 先读、文件变化重读）
  - read/write/edit description 补绝对路径/先读/分段约束；prompt.test 6 例锁定引导词防回归
- [x] **L1 分层组装** — `d583190`（spec/a2-plan-goal.md 演进2）
  - system-prompt.ts：core（角色+纪律恒在）+ 行为模块（tool-preference/result-budget/file-gate 可装配）+ memory + per-run task 附加
  - assembleSystemPrompt({memory, task, ...})；RunInput.extraSystem 会话级附加指令注入点；AGENT_SYSTEM_PROMPT=assemble({}) 兼容导出

### 待办（静态/动态上下文对齐，参考 claudecode）

- [x] **动态上下文块** — `58a19d7`：agent/context-block.ts——会话指令/附注作独立 role:user 块（[context:kind]、4000 字符预算截断）前置到当前 user turn（对齐 claudecode attachments）；纯进程内不落日志
- [x] **静态 system 稳定化** — `58a19d7`：extraSystem/task 移出 system（system=core+行为模块+memory 字节稳定，前缀不漂）
- [x] **自动记忆会话治理** — `afba835`：跨轮去重（chat 共享 memorySession）+ 会话上限 20 + compaction 重置；不做 Anthropic context_management 兼容层（平台能力，本地预算/压缩/前缀稳定达成目标）

## 待办（LLM transport 缺口，2026-09-14 自审运行时暴露）

- [x] **首字节超时改为 env 可配** — `DALUO_LLM_TIMEOUT_MS`（≥1000，缺省不产生键）；三级取值：构造入参 > `config.timeoutMs` > 120s 默认。
  spec/llm-transport.md 早就写「默认如 120s，可配」，但实现只有构造入参、产品入口从不传 → **文档承诺了、实际配不了**。
  触发场景：20 万 token 级上下文写产物，首字节 >120s 被掐死（读了 16 分钟全白烧）。
  用例：`env.test.ts` 解析 + `llm.test.ts`「超时可从 config 取」（变异：删该级 → 用例转红，已验证）
- [x] **LLM 致命错误的退出码**（2026-09-21 查，`2abd1f9`；结论按证据分三段——复现与脚本见
  `.scratch/llm-exit-code/README.md`）：
  - **主循环里三档致命错误已经是非 0**（`network` 连不上 / 首字节 `timeout` / 跑到第 N 轮才超时，
    真起子进程各量一遍 ⇒ 1 / 1 / 1）。**不是 bug，原先没人量过而已。**
  - **查到一处真的分类错误（已修）**：超时类是本仓的 `LlmTimeoutError`（`retry.ts:37` 的 name），
    而分类器只认 `TimeoutError` + 文案 `timeout` ⇒ 只有「首字节超时」那条**碰巧靠文案撞对**；
    流式 idle watchdog 的文案（`idle 超过 Xms 无数据（watchdog）`）一个 timeout 字样都没有 ⇒
    落到 `unknown`（退出码仍 1，但 kind/hint 全错）。改成**按类名认**，判据
    `cli/test/errors.test.ts`「按类名认」那条（修前红：`expected 'unknown' to be 'timeout'`）。
  - **补上了真正缺的那件**：此前只有 `classifyCliError` 的**纯函数**单测，「`run` 这条路真的把错误
    抛到顶层、`main().catch` 真的按分类退出」**一句判据都没有**——这才是这条能挂着三天、既无法复现
    也无法防回归的原因。新增 `cli/test/exit-code-e2e.test.ts`（**真起子进程**量 network/timeout/config
    三档，只碰本机回环）。**变异**：`process.exit(classified.exitCode)` → `process.exit(0)` ⇒ 三档全红
    （`+0 to be 1` / `+0 to be 3`），还原后逐字节一致。
  - **口径已按上游实读结掉**（`501ecf1`；用户指了参考仓库，逐行取源、不凭记忆——claudecode 是本仓指定教材）：
    口径 = **按「终态」判，不按「过程中报没报过错」判**。上游三处：`src/cli/print.ts:965`
    （`lastMessage?.is_error ? 1 : 0`）、`src/QueryEngine.ts:853`（`error_max_turns` 的 result
    `is_error: true`）、`src/utils/queryHelpers.ts:56`（`isResultSuccessful` 判终态有效性）。
    落 `spec/b1-cli.md` **§2.1**。两条推论：
    - ② **「没干完」也是非 0**（轮次/预算耗尽在上游就是 is_error）⇒ **本笔已改**：
      `errors.ts` 新增 `STOP_REASON_EXIT_CODES`（穷尽表）+ `run.ts` 收尾据此映 1；唯一成功档是
      `plan-submitted`。**「新加一档必须站队」由类型钉**——`Record<RunStopReason, number>` 穷尽，
      不站队 `tsc` 报 TS2741（**已验红**：临时加一档 ⇒ `error TS2741: … 'fake-new-reason-for-gate-check' is missing…`）。
    - ① **子运行里的失败被模型吸收、整轮以有效终态收尾 ⇒ 仍 0**（上游同判：只看终态，
      `isResultSuccessful` 那段注释还专门给「子代理结果回来那轮模型没话可说」开了 carve-out）⇒
      **不改**。子运行失败的事实由日志承担（`subagent/report` + 工具失败行），不靠退出码表达。
  - **判据**：`cli/test/exit-code-e2e.test.ts` 加两条**真子进程**判据——撞轮次预算 ⇒ exit 1 + 一行
    「本次 run 未完成」；**阴性对照**正常收尾 ⇒ 0（防「修成一律非 0」）。**变异**：去掉 `run.ts` 里的映射
    ⇒ 预算那条红（`expected +0 to be 1`，**与 09-14 那次观察同一签名**），另三条致命错误判据仍绿
    （证明判据有区分度）。映射表的逐档判据在 `cli/test/errors.test.ts`。
  - **过程中踩到的一个测试基础设施坑（记下来）**：mock LLM **必须跑在独立进程**——`spawnSync` 会阻塞
    父进程事件循环，mock 若与判据同进程就永远应答不了，子进程卡在等首字节（默认 120s），
    量到的是**自己的死锁**（指纹：`status: null` + mock 侧「收到 0 个请求」）。已按本仓既有手法
    落 `cli/test/fixtures/mock-llm.mjs`（`text` / `tool` / `hang` 三档）。

## 待办（对齐 dsh 的未闭环项）

> **从已归档的「`## 对齐 dsh Web 端（2026-09-15 规划）`」抽出**（2026-09-23 拆分 `TODO.md` 时）。
> 那一节 30+ 项、已落地 24+ 项，完整规划与落地经过**逐字归档**在 `TODO-archive/2026-09.md`（同名小节）。
> 这里只留**仍未闭环**的 5 条；条目文本**逐字取自原节**，不重写、不压缩。
> 注：`M2-10` 的「反馈」半与本文件「待办（新功能）」的「结构化人工反馈事件」是同一件事，改时两处一起勾。
- [x] **M2-5 设置体系（命名空间 + 持久化 + 只读/可写分层）** —— **已收口（2026-10-14 第 125 批：已在，形态不同）**：设置走**单一用户级文件**（`settings.json`）+ **命名空间常量**（`SETTING_*`，逐个有落点）；**未知键与别人的键原样保留**（`/settings` 判据）；「只读/可写分层」= **界面偏好（可写）** 与 **凭据（`config.json`，只写不读）** 分文件。**不做**深度合并（合并规则越多越容易出「我的配置被谁改了」的悬案）；— 现状只有 `daluo config` 写 `<configHome>/config.json`（`packages/cli/src/user-config.ts:45`）
- [x] **M2-6 凭证 API（只写不读：describe/set/unset）** —— **已收口（2026-10-14 第 125 批：半在）**：**只写不读**纪律在 ✓（`apiKey` 只在写入路径出现；读路径不回吐明文，界面只说「已配置」）；**没有** describe/set/unset 这套显式 API 面（今天由用户配置/环境变量与 `POST /providers` 管）。**触发条件**：真出现「第三方工具要程序化管凭据」⇒ 照「只写不读 + 每次可 audit」的口径做；— 判据：**读不回值**（只回「是否已设 + 末尾提示」）
- [x] **M2-9 Agent 预设（创建时固定、可编辑/复制/删除）** —— **已收口（2026-10-14 第 125 批：形态不同）**：本仓没有「Agent 预设」这个对象 —— 最接近的是**角色**（`subagentRoles`：name/persona/tools/model）、**权限档**、**目标/计划模式**；「创建时固定」对应「**会话初冻结**」。**触发条件**：真出现「用户要在界面上管理几套 agent 配置」⇒ 做成**设置里的具名条目**（复用 roles 形状），不新造概念；— 现状无；判据：预设生效 + 改了预设不影响已建会话
- [ ] **轨迹（trajectory）接入** —— 用户 2026-09-16 提出「看是否可以用插件、与 dsh 方式一致」
  - **dsh 的真实机制（逐条读源得来，不是印象）**：`packages/client/ui-trajectory` 自述
    *Browser trajectory plugin contributing one entry to the conversation view*；挂载方式是
    `ctx.slots.inject('conversation.view', { id: 'trajectory', order: 10, … })` +
    `ctx.uiSession.provide({ hooks: ['trajectory'] })` + locale 注册；
    **派生发生在客户端**（`trajectory-snapshot-builder.ts` 的入参全是 `dsh-client-ui-conversation/client`
    的 `ConversationViewBuilder`/`RequestView`/`ToolCallBlock`）；`loadOlder()` 做分页。
  - **结论 1：不能照它的插件机制接**。那套（客户端插件 + Slot 组合 + `dsh.client` 声明）今天在我们这边
    **不存在**——它落在 `spec/web-desktop.md` 三态登记的 **§③ 第 3 条**（送第三方浏览器代码进页面，2026-09-16 已拍板不做；
    理由与边界写在那节）。**注意**（2026-09-16 更正）：原来这里写的理由是「daluo 的扩展模型是
    宿主侧技能+工具 ⇒ 硬对齐等于把 dsh 当基座（`CLAUDE.md:3`）」——前半句是**现状描述**不是决策，
    后半句更不成立（`packages/cordis` 本就是 dsh 的 fork）。**本片走宿主侧的真理由是它更好**（见结论 2）。
  - **结论 2：能力本身该接，且落点更好**。轨迹在 dsh 也只是**旁路派生投影（非第二真相）**——
    这正是 daluo 的强项：真相是事件日志，派生物可丢弃可重算。所以 daluo 的形态是
    **宿主侧派生投影**（可测、UI/CLI/MCP 共用），不是浏览器里的 builder。
  - **已有 vs 缺**：分页面 `GET /page`（M1-4）✓、流式 `/events`（M1-1b）✓、事件日志=真相 ✓；
    **缺的是「轨迹格」**：把事件按**轮次/步骤**分组（user → assistant 文本/工具调用/结果 → 压缩/审批/反馈/入队/子代理），
    并给出每格的定位（seq/时间/用量）——即 dsh builder 的宿主侧等价物。
  - **明确不接**：模型可读的 `session_trace`/`session_event_trace`（dsh 自己也**默认不发**）——
    它要另做决定（影响模型可见面与 token 预算），不该顺手接。
  - **① spec 已落（本笔）**：`spec/trajectory.md`——决策 1 派生在**宿主侧**（纯函数，不是浏览器 builder；
    dsh 那套挂载机制属 `spec/web-desktop.md` 三态登记 §③ 第 3 条（2026-09-16 拍板不做这条路线），**不是**笼统的"明确不做"）、
    能一致的两半照搬（**旁路派生非第二真相**
    + **分页加载**，后者我们已有 `/page`）；决策 2 **不新增真相**（不进日志、纯函数、可丢弃可重算，
    与 `spec/derived-index.md` 同一条纪律）；决策 3 分组 `turn → step → cell` 且**每格只引用 seq**
    （不复制正文——复制就有两份可漂移的真相，UI 用 seq 与 `/page` 对账）。
  - **② 实现已落（本笔）**：`session/trajectory.ts` 的 `buildTrajectory`（纯函数，turn → step → cell）——
    step 只装「assistant 产物 + 工具往返」（工具调用格**延展到它的结果**），user 与元数据格归 turn，
    首个真实 user 之前的事件进 `preamble`；未分类事件兜成 `event` 格（**不漏格**）。
    判据 1–5 全绿（含「轨迹里不含事件正文」——**带阳性对照**：正文确实在输入里）。
    **变异 3/3 全红**：纠正也开新回合 / 格带正文副本 / 工具格不延展到结果。
    **实现中被用例抓出的真 bug**：初版把元数据路由进 step ⇒ 切片重建与全量不等价（判据 2 红），按口径修好。
    视图归 M3。
- [x] **M2-10 消息反馈事件 + goal 分操作 API 面** —— **已收口（2026-10-14 第 125 批：已在）**：**消息反馈**有 `spec/message-feedback.md`（反馈是**事件**：可回放、可统计）；**goal 分操作**有工具面（建/改/确认/放弃）+ 事件投影 ⇒ 「分操作」不是开一堆 API 动词，而是**同一事件流的不同命令**。判据：`message-feedback` 与 `goal-completion` 判据族；— 反馈：本文件「结构化人工反馈事件」已有条目；goal：现为**单工具 operation**（`get/create/update`，`tools/goal.ts:24`），dsh 侧是 6 个 `@Remote`（get/edit/pause/resume/complete/clear，`packages/goal/goal/src/index.ts:276,328,351,363,390,432`）
## 开发纪律备忘

- pre-commit 已强制：`husky`（.husky/pre-commit → `npm run check`）。
- typecheck 零容忍：`npx tsc --noEmit`；test 全绿：`npm test`（vitest）。
- **真实冒烟与 pre-commit 解耦**：`npm test`（pre-commit）排除 `*.smoke.test.ts`。真实 LLM 测试**非确定**——workflow 冒烟要求模型自主选 workflow 工具，实测 3 次挂 2 次；当提交硬闸会随机误拦合法提交，逼人 `--no-verify`（比没有硬闸更糟）。真实冒烟走独立入口 `npm run test:smoke`（`vitest.smoke.config.ts`），用途 = **验收证据**（改完跑一次，通过即记入 TODO）。
- **冒烟不再静默跳过**：两个 config 都「存在才加载 `.env`」（CI / 干净 checkout 无 .env → 照常 skip，行为不变）。此前 vitest 完全不读 .env，7 个冒烟在每次提交里都是 `↓ skipped`，看着「全绿」却从未真连过 LLM。
- 改架构先落 spec/，改完**同一次 commit** 更新 spec。
- 完成判据：真实运行，源码残留「留口/stub」= 未完成。
- **测试非空转的判据**：声称「持久 / 可恢复 / 重放」的用例，必须由**全新实例读磁盘**（如 `EventLog.restore(file)`）验证；复用内存对象的「重建」是假测试。验证手法 = 变异测试：禁用对应写盘路径，该用例必须转红。
- **跨平台闸门（2026-09-12，Windows 全量可跑）**：此前 23 条用例在 Windows 上必红（本机跑 `npm run check` 无法通过 → 提交只能 `--no-verify`，违背「不绕过闸门」）。
  - 产品修：bash/background 按平台解析 shell（win32 → `bash.exe`，**不静默换 cmd**——POSIX 命令语义会漂）；`grep`/`glob` 输出路径统一正斜杠（agent 面路径 POSIX 形态）；`server` close 时**释放派生索引 sqlite 句柄**（Windows 不释放会锁住 `.daluo/index/*.sqlite`，删目录 EBUSY —— POSIX 允许 unlink 打开中文件，掩盖了该缺口）。
  - 测试修：CLI 路径断言用 `join` 构造（断言结构而非分隔符）；OS 沙箱激活用例 `skipIf(!hasActiveSandbox())`（对齐既有 `skipIf(!isDarwin())` 惯例——无沙箱平台恒 ask 才是正确行为）。
  - **去竞态**：并发 spawn「真并行」用例原用固定 30ms 窗口判重叠，满负载下会抖（bash 用例真跑后负载变重即暴露）→ 改**确定性屏障**（两个执行体都进入才放行，超时 fail 报「疑似串行化」）。
  - 注：`rm` 的 `maxRetries` 在 Windows 是**指数退避**（实测 10 次重试耗 34s，直接吊死 hook）——勿用它兜 EBUSY，要关句柄。
  - 验证：`npm run check` 全绿（**2026-09-13 更新为 1334 passed / 2 skipped 平台门**；原文写 1118，属数量漂移——能力差距审计 ⑤#5 点出），零 `--no-verify`。

## 安全边界横向实读（2026-09-22）—— `spec/compat-security.md`

**起因**：pi/ZCode 复评时我自己发现**安全轴是空的**（那份复评只评了缓存 / 会话边界 / 治理与测试）。

**做了什么**：按 `spec/compat-guards.md` 的同一体例（横向实读 + 可信度分级）新建
`spec/compat-security.md`——12 家 × 三个面（D1 边界放哪一层 / D2 授权粒度与撤销 / D3 注入面定性）+ 附带命令策略与脱敏。
**可信度如实标**：`pi`/`ZCode`/`daluo` 是本笔**亲读**（pi 与 ZCode 此前分别是「一行注记」与「零覆盖」）；
Tianshu/dsh/sirius/sirius-base/codex/claudecode/opencode 是**二手引用**本仓既有调研（`.scratch/agent-gap-research/{A,D,F,G}.md`）；
`wave-agent`/`spica`/`vega` **未覆盖**（无安全文档）。

**一句话结论**：四层（进程内档位 / OS 沙箱 / 信任门 / 远端容器）各家用**不同的子集**；
真正的分野不在「有没有闸」，而在**授权是不是一个可撤销、有作用域、有来源的对象**——
只有 Tianshu（授权总览页逐项撤销）与 pi（trust = **三态 `true`/`false`/`null` 清除 × 两作用域「持久 / 仅本会话」**）
把它做成了一等公民。**我们不是。**

**待办（按价值排序，未开工）**

- [x] **S-01 授权成为可枚举、可逐项撤销的对象** —— **已落（2026-09-22，`spec/authorization.md`；`74807d0`）**：
  ①通用账本 `core/src/authorization/ledger.ts`（**三态** `allow`/`deny`/**`null` 清除** × **两作用域** 持久/仅本会话 × **来源**
  谁写的；幂等留痕；`persistedLedger` 是「会话决定**不落盘**」的机械保证；`listAuthorization` = 天枢式聚合枚举）；
  ②**存量迁移**：记忆授权迁到通用账本（新键 `authorizations`，旧键 `memoryGrants` **读兼容** ⇒ 老用户撤过的仍被撤）；
  ③**命令面** `daluo auth [ls|grant|revoke|clear] [--global|--project|--env]`（`daluo memory` 保留为兼容入口，同一份账本）；
  ④**两个真消费方**（不铺空壳）：记忆工具面 + `env` 放行**真进子进程**（接缝在 `env-scrub.ts`，装配点 `assembleTools`）；
  ⑤**会话作用域的真写入方**：会话内档位提升成为账本对象（`profile:<档>`，来源=运行期批准），并**可撤销回落**
  （`escalate` 工具加 `action: 'revoke'`——撤销是收紧方向，不需要审批）。
  **边界（如实记）**：档位/`bashRules`/`ask.commands` 仍是装配输入、未进账本（`G6-12` 那一批）；chat/server 的
  「仅本会话放行 ask」选项属 `S-02`。判据 52 条、变异 7 条（见本文件末 S-01 节）。 —— 授权现在**数得出来、撤得掉、有来源**
  合成 Tianshu 的「聚合页」+ pi 的「三态 × 两作用域」（含 `null` 清除、以及**拒绝也有「仅本会话」**）两种解
  （`spec/compat-security.md` §2.1、§1）。参考：`pi/packages/coding-agent/src/core/trust-manager.ts:66-96`。
- [x] **S-02 `modify`（改后批准）+ 选项由请求方给出** —— **已落（2026-09-23，`spec/permission-response.md`；`74807d0`，与 S-01 同笔）**：
  ①**选项由请求方给出**（`core/src/agent/permission-options.ts`，纯函数、不碰 IO）：`once` 档（`plan` 只读 + 交互式终端）
  **不发** `allow-session`，其余档发「允许一次 / 本会话总是允许 / 拒绝」；**`modify` 只对 shell 工具出现**
  （改后批准改的是命令，对 `write`/`edit` 语义含糊 ⇒ 呈现面做不了）；
  ②**改后批准**（`tool-dispatch.ts` 的 `resolvePermissionAsk` = **唯一 ask 收口**，policy 层 ~10 个 ask 生成点全经此）：
  改写后的输入**必须重过 policy**（不许沿用改写前的放行——参考原文「修改后的输入不能沿用修改前的权限结果」）、
  重检**仍是 ask 就再问一轮**（不是「改了就放」）、**有界**（`MAX_MODIFY_ROUNDS = 3`，上限判在**问之前**：
  不白问一次注定失败的确认）、改写输入**先过 schema**（与段3 的 innermost 同一份 `parametersToZod`，不抄第二套）；
  ③**`allow-session` 落 S-01 的账本**（`authorization/session-grants.ts`：纯内存、`scope: 'session'`、
  `evaluateAuthorization` 判 `authorize` 写；撤销用 `null` **显式清除**而非 `deny`——撤销不该变成一条比原状更强的决定；
  撤一个从未授予的工具 = 空操作）。**读门放在会话级的 `executeCall`** 而不是 policy：policy 按根装配、授予按会话，
  放 policy 里两个并发会话会串权。`askUser` 布尔旧路**永远不产生会话授予**（legacy 不许撒谎）；
  ④**服务端面**：`/answer` 收 `optionId` / `modifiedInput`；新增 `GET /grants`（**可枚举**：「撤得掉」的前提是「数得出来」）
  与 `POST /grants/revoke`（幂等：没授予过 ⇒ `changed: false`，不是错误）；审批条按 `ask/requested.permissionOptions`
  渲染按钮，并支持「改后批准」的编辑态（改完的输入回 `/answer` 的 `modifiedInput`）。
  **边界（如实记）**：项目规则档（参考的 `allow_project` + `permissionUpdates` 落规则）属 **`G6-12`**（`bashRules`
  来自装配输入、没有「由一次批准写回规则」的通道）；`escalate` 已有独立通道（S-01 已接进账本）⇒ 不重复造；
  `riskLevel` 四档上 wire 属 **`S-03`**（**已于 2026-09-24 落在 `d64a4a3`**，见本文件 `S-03` 条目）；
  会话账本**不跨进程**（单写者边界，同 `spec/ask-channel.md` 决策 2）；
  UI 只做**审批条区域**的枚举与撤销，完整授权总览页仍是 UI 那一支的欠账。
  判据 **39 条**新增、变异 **19 条**全真红（见本文件末 S-02 节）。 —— ask 现在有「一次 / 本会话 / 拒 / **改后批准**」四态，
  且**选项表由请求方给**（不再由执行侧发明语义）；「会话作用域」也因此有了**第二个真写入方**。
  参考：`ZCode/packages/shared/src/zcode-protocol-legacy-types.ts:42`、`zcode-protocol/index.ts:1385-1412`、
  `bootstrap/src/permission-options.ts:37-102`、`permission-flow.ts:240-255`。
- [x] **S-03 `riskLevel` 上到 wire**（四档，请求方声明）—— **已落（2026-09-24，`d64a4a3`）**：
  闭集 `low|medium|high|critical` **逐字对齐参考**（`agent/permission-options.ts`）；**声明点 = policy 的 `问()` 收口**
  （唯一一处，与决策 1 同纪律）——11 个 ask 生成点填档：逃逸**歧义** / 交互式终端 = `high`；规则 `ask` /
  ask 子串命中 / profile 非自动 / `external` / 路径 ask / 文件写 / plan 非只读 = `medium`。**裸跑升一档**：
  请求了 OS 沙箱但本平台**无后端**且批的是会被沙箱约束的执行（shell/终端类）⇒ 批准后是**无约束执行** ⇒
  升一级（`critical` **目前唯一**的生产者；禁命令/逃逸**确定**那两档直接 `deny`、不产生 ask）。
  **两个真消费方**：① `permissionOptionsFor` 输入加 `风险档` ⇒ **`critical` 砍 `allow-session`**（即使
  `可会话记忆: true`）⇒ critical **机械地**不可能制造会话授予（与「plan 只读不发会话档」同一条保证、同一个落点；
  缺省不传 ⇒ 不裁任何档——不替请求方发明风险档）；② UI 审批条按 `data-risk` 分层着色 + 徽章（低/中/高/严重）。
  **wire 五段只增不改**：`PreExecuteOutcome.ask` → `AskRound`（含改后批准重检的**新一轮**）→ `PermissionRequest`
  → `ask/requested` 事件 → fold 的 `AskRequest`（pending 重放不丢档）；`askUser` 布尔旧路**不带档**（legacy 不发明语义）。
  **不改 ask/allow 判定**（有意不抄参考把 `riskLevel` 当判定输入——引进判定要先有 `S-04` 的结构化命令分类，**`S-04` 已于 2026-09-24 落在 `d4a7dba`**，见本文件 `S-04` 条目）。
  判据 **22 条**新增（`core/test/agent/permission-risk-level.test.ts` 18 + 投影 4）+ UI 判据 40 加 ⑥；变异 **6 条**
  全真红 + `kill-matrix.mjs` 实测核对。**`low` 当前无生产者**（只读不产生 ask）——协议对齐的**预留位**，如实记。
  参考：同 `S-02`。
- [x] **S-04 bash 命令策略结构化：去壳 + 参数语义分类 + 高危根命令表** —— **已落（2026-09-24，`d4a7dba`）**：
  正对我们 `DEFAULT_FORBIDDEN` 5 条子串的浅点（`D-daluo-audit.md:81-100` 已记）。**缺口是实测的、不是推演的**
  （探针与逐字输出见 `.scratch/s-04-2026-09-24/`）：`rm -rf /` 本是 `deny`，但**同一语义的 20 种写法在缺省
  `danger-full` 档下全是 `allow`** —— ①**包装绕过 10 条**（`sudo` / `sudo -u root` / `env FOO=1` / `env -i` /
  `nohup` / `command` / `nice -n 5` / `timeout 5` / `stdbuf -o0` / `FOO=1`）：判 program 取 `tokens[0]`（**未去壳**）
  ⇒ 规则 `{program:'rm'}` 不命中；②**分段绕过 6 条**（`&&` / `;` / `||` / `|` / `ls && sudo …` / `(rm -rf /)`）：
  `tokenizeCommand` 遇元字符即 `ok:false` ⇒ 规则不命中 ⇒ **不按规则处置、继续走到 profile gate**；
  ③**内层不可见 4 条**（`bash -c` / `sh -c` / `xargs rm -rf` / `find . -exec rm -rf {} +`）。
  **同时更正 `spec/policy.md` 一处过期口径**（旧写「歧义分词 … 绝不让歧义命令自动放行」**与实现不符**：
  「不命中」从来不等于「拦下」，缺省档下歧义分词**实际是放行**）。
  新增 `agent/bash-command-scan.ts`（276 行）：`扫描命令(command)` → `命令段{raw, 层, program, 提权, 动态, 内层}`；
  包装链与内层递归**均以深度 2 为界**；三个"参数语义"分类逐条对号参考（包装层含带值选项 / 提权包装 = "半个"
  包装 / 命令位程序）。**复用而非再造**：段切分与段内分词直接用 `bash-escape.ts` 的 `splitSegments`/`tokenizeSegment`
  ⇒ 本片只加两个 `export`（**零位移**：`2 insertions / 2 deletions`、行数不变），「一条命令怎么切段」全仓仍只有一处实现。
  接线 `policy.ts` 三处：①新增 `匹配规则段`（**逐段/逐层/递归** + **deny 优先**，无 deny 时保持旧 first-match）；
  ②档位 gate 改成「**整条命令都干净**才算只读安全」；③**禁命令子串门与逃逸门逐字不动**。
  **两条判定方向相反**（本片最易做错处）：deny 侧越宽越好；allow 侧要求**每段**都无动态词 / 无提权包装 / 无内层命令
  且真程序在 `SAFE_READONLY_PROGRAMS` 里（反向做 ⇒ `cat x > /etc/f` 的段是 `cat`、在白名单里，而这条命令**在写**）。
  **边界**：plan 分支的无后端回退（④，win32）**有意不动**（明写的严格兜底，放宽等于悄悄放松一个记档为缺口的路径）；
  深度上限 2；动态词一律不自动放行；段切分不做子 shell/函数/heredoc 语法分析（**不冒充安全边界**）。
  判据 **59 条**（`core/test/agent/bash-command-scan.test.ts`，**先红 `39 failed | 20 passed`**）+ 变异 **9 条**
  全真红 + `kill-matrix.mjs` 实测核对（**两处原声明被实测打翻、已照实改正**：「一律判放」型是 M9 而非 M8；
  它并不「连带打死所有应当问/应当拒的判据」——实测只打死 3 条，因为「应当拒」的在更早的 deny 门就已红）。
  参考：`ZCode/apps/zcode-cli/packages/core/src/tool/handlers/bash-command-permission-policy.ts:1-83`。
- [x] **S-05 把 pi 的两句定性补进本仓文档** —— **已落（`c6aee1f`）**：
  ①部分进程内沙箱**容易被误当成安全边界** ⇒ 补进 `spec/sandbox.md` 新增的「**§5 边界级别：本档位对谁有效、仍然可触达什么**」
  （含一张逐条取源的「开沙箱后仍可触达什么」表 + 两条**不做承诺**：不承诺挡住已放行命令自己做的事、要更强边界换层用容器/VM）；
  ②**仓库文件/文档/context 文件的注入是预期风险** ⇒ 补进 `spec/system-prompt.md` 决策 6 的「**不承诺什么**」段（照引 pi 原文）。
  参考：`pi/packages/coding-agent/docs/security.md:35`（沙箱）、`:37`（注入）、`docs/containerization.md`。
- [x] **S-07 环境脱敏（对齐 dsh `scrubbedParentEnv()`）** —— **已落（`becadeb`）**：
  新增 `packages/core/src/agent/env-scrub.ts`（`SENSITIVE_ENV_PATTERNS` 四条带理由 + `scrubbedParentEnv()`
  + `DALUO_BASH_ENV_PASSTHROUGH` 放行清单），前台 `bash.ts:103` 与后台 `background.ts:64` 同款接上；
  **只 drop、不做 dsh 式 tombstone**（差异与理由写进 `spec/sandbox.md` 演进节）。
  判据 5 条（`core/test/agent/env-scrub.test.ts`：纯函数 3 + **前台/后台真跑各 1**）；变异 3 条均 exit 1。
  原缺口描述（前台 `execFile`/后台 `spawn` 都不传 `env` ⇒ 继承完整父环境）见 `spec/sandbox.md` §5 表格与演进节。
  参考：`.scratch/agent-gap-research/F-dsh-sirius.md:167-174`。
- [x] **S-06 子代理权限的 provenance 上 wire**（parent/child session + toolCallId）—— **已落（2026-09-28，`41783b7`）**：
  我们子代理继承档位，但没有「这条权限请求来自哪个子代理的哪次调用」的协议表达。**缺口是实测的、且比原记的更大**
  （探针与逐字输出见 `.scratch/s-06-2026-09-24/`）：子代理命中 `ask` 规则时**父运行的 `askPermission` 被调用 0 次**、
  主/子两个日志**都没有 `ask/requested`**、子日志只有一条 `tool/result`（`error:"权限拒绝：无交互通道，已拒绝
  ——fail-safe"`）⇒ 一条「要不要批」的策略被**静默改判成「拒」**；而团队 peer（`runner.ts` peer 分支）**显式继承**
  同一批通道（注释写着「没有 `askUser` 就永远无法请求权限确认」）⇒ **能力面不对称，且不是有意的决策**
  （仓内只有「主运行无通道」的 fail-safe 判据，**没有一条钉子代理**）。收口四件：①`runSubagent` 显式继承
  `askUser`/`askPermission`/`sessionGrants`（与 peer 分支同一写法）；②**请求来源**落事件（闭集三态
  `subagent`/`workflow-node`/`teammate` + `agentId`/`agentType?`/`description?`/`childSessionId`/`parentSessionId`/
  `parentToolCallId?`），**请求方声明、没声明就不带**（同一段代码把「没声明来源」与「来源非法」分开：前者不带字段、
  后者落盘前被 schema 拒）；③四个派活工具（`subagent`/`workflow`/`spawn_teammate`/`wake_member`）标
  `toolCallScoped` ⇒ 由 dispatch 注入**本次调用**的 id（不是 run 级常量）；④UI 审批条加来源徽章（`#ask-origin`）。
  新增 `spec/permission-provenance.md`；判据 **10 条**（`core/test/agent/permission-provenance.test.ts`：真
  `AgentRunner` + 脚本化 `LlmClient` + 真 policy `ask` + 真 `EventLog` + 真 `createAskChannel`，**先红
  `5 failed | 4 passed`**），变异 **17 条**全真红 + `kill-matrix.mjs` 实测核对，五个静态闸 rc 全 0，
  全量闸真环境 **294 文件 / 3496 条 / 0 failed**。
  参考：`ZCode/packages/shared/src/zcode-protocol/index.ts:154-166`。

**明确不抄**（写在 spec §3）：pi 的「完全不设权限系统」；ZCode 的 `addRules`-only 协议（撤销只在 UI ⇒
协议层无法审计「谁撤了哪条规则」）；把 `yolo` 做成默认档。

## 对标其它 agent 产品：全量差距与待办（2026-09-21，485 条）

> **路线图入口**：这 485 条已按主题收敛成 7 条可执行工作流，见 `spec/agent-parity-roadmap.md`。
> 本节保留为底层清单（不动原条目，方便逐项勾选）；路线图是执行视图，不复述每一条。

> **溯源**：11 份只读调研报告在 `.scratch/agent-gap-research/`（A–K），主素材 `J-master-inventory.md`（485 条 × G1–G10 + P0/P1/P2 队列 + 明确排除 + 盲区）。逐条「学什么 / 解决什么问题 / daluo 现状 / 参考实现 `文件:行号` / 判据」= **`spec/agent-parity.md`**。
> **天枢不在本节范围**（已在上轮结论：`E-tianshu-source-map.md` / `B-reality.md`）。
> **现状三态**：`无` / `有（浅）` / `不确定`（`有（深）` 的条目**不列**——它已在本仓落地）。
> **已复核剔除队列（2026-09-21，本机反证据见 `spec/agent-parity.md` §0）**：`P0-08` `P0-19` `P0-24` `P1-02` `P1-76` `P2-11` `G2-13` `G2-46` —— J 判「无」但实为**已有**（durable inbox / 压缩熔断 / 两级结果预算 / 记忆失效判据）或**本仓 spec 已记 Out of Scope**（apply_patch / 孤儿进程清理，按同口径降 P3）。
> **落地口径**：每条实现时同步 `spec/agent-parity.md` 对应小节，并在本条目回填 commit hash + 真实验收结论（本仓「TODO 即更新」硬要求）；动到闸的条目按「规则必红过」在 commit message 里附违规样本变红记录。

### 优先级视图（202 条：P0 32 / P1 85 / P2 85）

> **本节口径（2026-10-14 第 126 批登记）**：P0/P1/P2 是**同一批条目（2026-09-21 立案的那份全量差距）的
> 优先级编号**，**不是第二份待办**：
> - **P0** 32 条 = **早期优先编号**，已**逐条去重**（映射与裁定见 `spec/agent-complete.md` 第 125 批：
>   绝大多数与 `G1–G10` 是同一件事；`P0-04` 口径与 `G5-47` 同步保持未勾）；
> - **P1** 85 条 = **打包视图**：每条的**括号里就是它包的条目**（例：`P1-75` 包 NDJSON 卫生守卫 / 失败不留
>   半成品 JSON / 退出码规范 / 程序化凭据 = `G9-06`+`G9-09`+`G9-03`+`G9-04`；`P1-76` 包 busy 入队 /
>   queued 回显 / abort 两级 / forceStop 先落盘 / 落盘串行化 / 状态唯一写入口 = `G9-44`…`G9-48`；
>   `P1-80` = `G8-20`+`G10-11`），逐条的落点在 `G1–G10`；
> - **P2** 85 条 = **按上游产品列的对标点**（每条带来源，如 `Aider（C§8.1）`），落点同样在 `G1–G10`。
> ⇒ 按惯例**不勾**（先例：`P1-28` 已随 `G7-20` 落地仍不勾；`P1-02`/`P1-76`/`P1-80` 原文自带
> 「已复核剔除」）。**判据**：一条 P 字条目若真有独立落点，它会在 `G1–G10` 里**没有对应条目** —— 抽查
> 168 条 P1/P2 与 G 标题的相似度：**42 条 ≥0.5**（近逐字）、43 条 0.3–0.5、83 条 <0.3（措辞不同但指同一
> 件事，如 `P2-60`「承诺/待办 ledger」= `G4-38` 未兑现承诺账本）—— 差异来自**粒度**（打包 vs 单条）
> 与**措辞**（上游视角 vs 本仓视角），不是新工作。

> 同一批差距的**优先级视图**（J 第 11 节的原生分档，每条带「为什么 + 参考实现 + 建议动作」）。
> 下方 G1–G10 是**同一批条目的主题视图**（485 条，每条带「现状 + 来源」）——两者互补，**条目会重合**。
> `spec/agent-parity.md` 第 2 部分另有一份**收敛版 36 条**（P0 8 / P1 16 / P2 12），是「只做最少的话先做这些」。

#### P0（32 条）

- [x] **P0-01 转录完整性三件套（行级 sha256 + 原子写 + 批写 + 崩溃 tmp 回收）** —— **已收口（2026-10-14 第 125 批：半在，形态不同）**：**原子写** ✓（追加即落盘 + fsync，`spec/jsonl-io-discipline.md`）、**崩溃残留回收** ✓（`orphan-reaper` + `.tmp` 处置）、**批写** ✓（同写锁下 append chain）；**行级 sha256** ✗ —— 我们靠「**追加 + 不重写**」保证可读性，而不是给每行盖章（盖章的价值在**检测外部篡改**，那不是本仓的威胁模型）。**触发条件**：真出现「日志被外部工具改坏而无人发现」⇒ 加行级校验并定「发现后怎么处置」；— 事件溯源是 daluo 的第一原则，但日志缺「崩溃后仍可信」的底座（E§2#2、E§3#1/2：`agent/checksum.ts:12`、`session-batch-writer.ts:17-45`、`fs-atomic.ts:11/37/56`）
- [x] **P0-02 中断恢复：孤儿 tool_call/result 预检修复 + 撕裂 turn 的确定性 synthetic closer** —— **已落（2026-09-21，`e67de10`）**：`closeInterruptedTurn`（确定性 + 幂等）挂在 `AgentRunner.runInner`（一处覆盖所有入口）；悬空 tool-call 补 `tool-outcome-unknown` + 注入中断提示（对齐 codex `<turn_aborted>`）；判据 +8（含**先证明洞存在**那条）、变异 3（4/2/1 红，退出码均 1）。详见本文件末「P0 第五笔」节。 —— Ctrl+C / 崩溃 / 超时后能否无损续上是 daluo 明确短板；现在只有字节级 torn-tail 容错，没有语义级闭合（E§2#5、E§3#13：`context/resume-preflight.ts:146/166`、`agent/abort-delivery.ts:42`；F§2A4、F§3#19：`interrupted-turn.ts:20`）
- [x] **P0-03 停顿/死锁治理四件套（静默判死按首字节预算推导 + turn 心跳硬顶 + 看门狗续跑配额 + 超时开枪次序）** —— **四件齐（2026-09-22）**：①静默判死阈值按输入规模推导（`deriveStallThreshold`，三桶封顶 + 重试窗 + 上界，`49afc28`）；②看门狗续跑配额（三档配额 + 抑制时不消耗状态，`4c0da77`）；③超时开枪次序（按链校验 + 严格晚于 + grace，`920e604`）；④turn 心跳硬顶（**定时器驱动**——对非协作 await 也有效；`silentMs` 只提示、`hardStallMs` 一次硬顶并中止，`3913b8b`）。两处消费方：子代理（看门狗）+ `runner.run` 的边界段（心跳）。**边界（如实记）**：CLI/TUI **还没把提示显示出来**；`workspace/worktree.ts` 的 git 调用**仍没有超时**（内层缺超时那一类，见本文件末「turn 心跳与硬顶」节）。判据 47 条、变异 21 条（见 `spec/stall-watchdog.md` / `spec/timeout-ladder.md` / `spec/turn-heartbeat.md`）。 —— 「卡住」现在可判定、可恢复、可解释
- [ ] **P0-04 交付验证硬门族 + 假绿检测（declaredFalseGreen）** —— **假绿检测那半已落（2026-09-22，`92d7297`）**：`exit 0` 不再等于验过——`agent/false-green.ts` 的**可审计模式表**（四条真跑取源 + 上游 `0 passed`）+ 事件级 `tool/result.falseGreen`（**不过结果预算**）+ 完成门拒收并点名（判据 +10、变异 5 条；详见 `spec/a2-plan-goal.md` A2b-7）。**硬门族的其余部分仍未做** ⇒ 本条**不勾**：daluo 唯一硬闸 completion-guard 是「命令文本正则 + 非 error + 非否定退出码 + 非假绿」，**仍可被不覆盖改动的命令绕过**（E§2#3、E§3#11/12：`worker-write-gate.ts:15-38`、`wave-gate.ts`、`evidence-gate.ts`、`delivery-gate-v2.ts`） —— **2026-10-14 第 125 批复核**：**保持未勾（2026-10-14 第 125 批：口径与 `G5-47` 同步）**：假绿那半已落（`false-green.ts` 可审计模式表 + 事件级 `tool/result.falseGreen` + 完成门拒收并点名）；硬门族**三件已落**（证据门/波间门/复现门），余一件（归因交付门）**不可移植** ⇒ 与 `G5-47` 一样**合集不勾**（不当事已完成）
- [x] **P0-05 工件层 artifact（超阈值落盘 + 结构化摘要 + read_section 回读 + 完整性校验）** —— **已收口（2026-10-14 第 125 批：同 `G2-34`，口径同步）**：该条自注已写明「与 `G2-34` 是同一件事」；`G2-34` **已落**（第 76 批：第四格 = **落盘指纹** `<id>.txt.meta.json` = `{sha256, bytes, lines}`，完整性校验补齐）⇒ 本条随之收口（同一份实现只该有一条记录）；— 注（2026-10-13 第 29 批勘察：**与 `G2-34` 是同一件事**（同一份实现只该有一条记录）**）：三格已在、**缺「完整性校验」** ⇒ 两条**一起保持未勾**、口径同步（`G2-34` 那条写了逐格证据）。**别把它当两个待办**：做到时两条一起勾。 —— 截断现在是信息黑洞：大输出丢了拿不回来（E§2#6、E§3#8/9：`artifact/store.ts:13/35`、`tool-result-tiering.ts:15`、`compact/recovery-ref.ts:31`；G§1.1#5）
- [x] **P0-06 工具结果中段截断（head+tail）+ 截断自证（原始 token 数/总行数）** —— **已落（2026-09-21，`544ecc9`）**：`truncateMiddle`（50/50 对分 + 新行边界 + 中段省略量，对齐 codex `truncate_middle_chars`）；stub 头部加**总行数**；`inlineElide` 自证四件 + 反推断警示；判据 +7 条、变异 3 条（M-A 3 红 / M-B 1 红 / M-C 1 红，退出码均 1）。详见本文件末「P0 第三笔」节。日志类输出尾部才是关键，且模型需要知道自己丢了什么（G#10、G§1.2#3、G§3#11/12：`utils/output-truncation/src/lib.rs:14-24`、`head_tail_buffer.rs:3-45`）
- [x] **P0-07 空工具结果注入占位符** —— 已记录的真实事故：空 tool_result 落在 prompt 尾部会让某些模型匹配回合边界、整回合零输出（G#11、G§3#21：`utils/toolResultStorage.ts:266-284`（inc-4586））。**已落（2026-09-21，`54a1725`）**：写入边界 `budgetTurn` 归一化 + 投影边界 `to-llm` 守卫；判据 20 条 + 变异 2 条（M-A 6 红 / M-B 5 红，退出码均 1）。详见本文件末「P0 首笔」节
- [x] **P0-08 压缩连续失败熔断** —— **已具备，无需立项**（2026-09-21 复核：`spec/compaction.md:90` + `overflow.ts:69`；J 判「无」为误判）。在不可恢复的超限上反复烧钱；量化依据：1,279 会话连续失败 50+，最多 3,272 次，约 250K 无效 API 调用/天（G#4、G§3#2：`compact/autoCompact.ts:66-70`；F§2B9、F§3#15：`compaction-breaker.ts:33`；H#22）
- [x] **P0-09 缓存经济学闭环（延迟压缩决策 + 自适应阈值 + reclaim 闸 + 账单口径命中率 + 离线回归审计）** —— **已收口（2026-10-14 第 125 批：大部分已落）**：**reclaim 闸**（只裁不涨 + 冷热维）+ **账单口径命中率**（`cache-observability`：排除首冷、短前缀不可判）+ **缓存断裂归因**；**未做**「延迟压缩决策 / 自适应阈值 / 离线回归审计」。**触发条件**：真出现「阈值拍死在某个定值上明显不对」的实测（先量：触发时的实际回收量与命中率变化）；— daluo 的 compaction 缺「省钱—不丢信息—不误判」闭环，且没有可观测的账单口径（E§2#1、E§1.2：`cache/advisor.ts:43`、`adaptive-threshold.ts:60`、`cache/billed-hit-rate.ts:29`、`cache-log-summary.ts:166`、`compact/reclaim-estimate.ts:110`）
- [x] **P0-10 缓存编辑式删除旧 tool_result（API 层 cache_edits）** —— **已收口（2026-10-14 第 125 批：同 `G1-02`，不做）**：cache_edits 让「模型看到的历史 ≠ 日志里的历史」，与硬不变式（模型可见 ⟺ 已记录 + 每请求独立重建比对）**直接冲突**。**触发条件**：真出现「必须让模型看不到、但日志里要留」的历史，且愿意为它松动不变式；⏸ **缓做** —— 触发条件 = 真要指向 Anthropic 形状端点；本仓实测 DeepSeek/MiniMax/gpt-5/GLM/kimi 均为自动前缀缓存，插断点无收益（`spec/llm-transport.md` 演进3）。「压缩 = 缓存全废」是长会话成本的主要来源；不改本地消息即可保住服务端前缀（G#1、G§3#7：`services/compact/microCompact.ts:305`、`services/api/claude.ts:3053,3127-3202`）
- [x] **P0-11 压缩后「谁重新注入 / 谁不重新注入」的显式清单与上限** —— **已落（2026-09-21，`9a3d91c`）**：`compaction/summary` 增可选 `attachments`/`attachmentsSkipped`；`recentTouchedPaths` 从**日志**取最近读改文件；预算 ≤5 个 / ≤8k 每文件 / ≤40k 总量；失败与截断如实记账；投影渲染进摘要消息（不改 messages 形态）。判据 +8、变异 3（3/2/3 红，退出码均 1）。详见本文件末「P0 第四笔」节。用户最容易感知为「上下文莫名其妙丢了」 —— 用户最容易感知为「上下文莫名其妙丢了」，也是 daluo 压缩最缺的一层（C§1.1、C§1.10#1、C§11.1；G#5：`services/compact/postCompactCleanup.ts:35-77`）
- [x] **P0-12 文件状态快照 / rewind（影子 git：独立 --git-dir、scoped 路径、体积上限、选择性 restore）** —— **三片齐，本条完成（2026-09-21；引擎 `f6eafb8` + 自动打点 `9eef9b1` + CLI `648d022`）**：引擎三条硬约束（不污染用户 `.git` / 永不抛 / 如实记账）+ 自包含防护 + 体积上限 + 选择性 restore；**变更前**自动打点（`DALUO_SNAPSHOT=off` 可关，tui/server 已补 `env.cwd`）；`daluo rewind ls|to` 用户入口。测试 22 个用例、变异 9 条（全部退出码 1）。见 `spec/workspace-rewind.md`。原述：daluo 有「对话时间线」但没有「文件时间线」，出错只能人肉 git（G#24、G§3#18：`core/src/snapshot.ts:97-140`；F§2H35、F§3#18：`snapshot/index.ts:60`；C§1.4、C§5.4、C§7.4、C§3.4、C§11.4、7）
- [x] **P0-13 worktree 隔离（会话级 + 子代理级）** —— **两半都落（2026-09-22）**：会话级（`d68473e`：原语 + `daluo worktree` CLI，判据 16 条、变异 7 条）+ **子代理级（`G5-07`，`8c5cbdc`：`isolation: 'worktree'`，判据 7 条、变异 5 条）**。见 `spec/workspace-worktree.md` 与 `spec/a3-subagent.md` 演进节。原述：并行会话与并行委派不互相覆盖文件的前提；多家把它做成一等参数（F§2H36、F§1.2(sirius worktree/index.ts)；G#30：`AgentTool.tsx:99,582`）
- [x] **P0-14 子代理进程隔离（OOP 子进程 + NDJSON stdio + 心跳 watchdog + abort/steer 下行 + 崩溃合成 failed + 入口缺失回退进程内）** —— **已收口（2026-10-14 第 125 批：形态不同）**：本仓子代理是**同进程**的 `AgentRunner` 子运行（独立 session/logFile/预算），**不是** OOP 子进程；隔离靠**工具面收窄 + 预算 + 停顿看门狗**，中断靠 signal（全链路已接）。**触发条件**：真出现「子代理把父进程拖死/内存互污」⇒ 才谈进程级隔离（并连「结果怎么回传、崩溃怎么合成」一起定）；— 子代理现在能拖垮主进程；也是「每 worker 独立资源限额」的前置（E§2#10、E§1.2：`agent/worker-process/{protocol,parent,child}.ts`；I#14/15/16）
- [x] **P0-15 记忆准入闸 + 闸门反馈闭环 + 召回效能账本** —— **已收口（2026-10-14 第 125 批：同 `G4-01`/`G4-02`/`G4-03`）**：**准入闸已落**（结构性硬闸：答不出「可迁移到哪」降级为拒 + fail-closed）；**反馈闭环**与**召回效能账本**不做（各自触发条件见 `G4-02`/`G4-03`）；— daluo 记忆是「写进去就永远在」，没有准入、没有劣化观测；这是长期一致性的根（E§2#8、E§1.2：`memory/essence-gate.ts`、`gate-ledger.ts:116`、`recall-efficacy.ts:63`）
- [x] **P0-16 记忆失效语义落地（forget/invalidate 工具 + 有效性窗口写入口）** —— **已落（2026-09-21，`a763d62`）**：新事件 `memory/invalidate`（保留正文，未知 key fail loud）+ `MemoryLog.forget`（三种拒绝都在写盘之前）+ `forget` 工具 + `recall(includeHistory)` 暴露失效视图；判据 +13 条、变异 3 条（M-A 6 红 / M-B 2 红 / M-C 2 红，退出码均 1）。详见本文件末「P0 第二笔」节。原报告点名：schema/fold/判据全有，但两个写入者都不设置、也没有 forget 工具，真实语义是「永远无法失效」（D§7.1、D「最像半成品」#1：`memory/memory.ts:40-43,77-82`；E§1.2(`unified-memory.ts` supersede/invalidate)）
- [x] **P0-17 记忆溯源准入（每条记忆挂来源，无源不写入；冲突按来源新旧/置信度裁决）** —— **已收口（2026-10-14 第 125 批：同 `G4-19`，已在）**：**溯源即准入** —— `origin` 必填（会话 id+seq 或用户要求）、**无源拒写**、出处**随调用注入**（不是进程级单例）；— 长期记忆混入幻觉/过期信息且无法判可信度；多家走「结构化事实层 + 溯源」而非纯检索（H#7、H§2.4#1：`schemas/entity.py:15/28`、`schemas/profile.py:23`）
- [x] **P0-18 事件存储的格式代际 + 相邻迁移链 + 未知事件类型的方向感知拒绝（ignorable 信封）** —— **方向感知那半已落（2026-09-21，`8b14294`）**：`ignorable` 信封 + `SessionFormatUnsupportedError`（不再误报 corrupt）+ 跳过如实报告（`onIgnored`）+ **seq 分配收敛到 `EventLog.nextSeq()`**（修掉跳过留空档的撞号隐患，改 19 处内联）；判据 +8、变异 3（1/3/2 红，退出码均 1）。**代际迁移链未做**（daluo 只有 v1，搭框架=空壳；触发条件=第一次真 schema break，见 `spec/session-lifecycle.md` 演进节）。详见本文件末「P0 第六笔」节。 —— 「日志比代码新」时现在无法安全处理；代际发布是长期演进的必要条件（F§2A1/A2、F§3#1/2：`storage-contract.ts:75`、`session-persistence-jsonl/src/generation.ts:2`）
- [x] **P0-19 durable inbox（输入队列也是事件，可重放重建）** —— **已具备，无需立项**（2026-09-21 复核：`spec/input-queue.md:27` + `schema.ts:617-637`；J 判「无」为误判）。daluo 的输入队列是进程内运行态，重启即丢；两家把它落成事件或表（F§2A5、F§3#21：`loop/inbox.ts:1/54`、sirius `session_input` 表）
- [x] **P0-20 外部 hook 体系（第三方脚本可改写入参 / 阻止 / 追加上下文）** —— **已收口（2026-10-14 第 125 批：同 `G6-73`，不做）**：本仓决策点是**进程内 cordis 插件**（能力面已在：改入参/阻止/追加上下文）；外部脚本协议要**先定信任**（`G6-72`）再开口子；— daluo 的 hooks 是进程内 cordis 决策点，接不了外部脚本与第三方工具，生态扩展被卡死（G#36、G§3#14；C§10.12、C§2.9、C§4.9；F§1.1(`hooks-claude-code`/`hooks-codex`)） —— 注（2026-10-14 上游复盘补证）：wave-agent 的外部 hook 有三种**本仓没登记**的形态 —— ① **异步回灌**（`asyncRewake`：钩子跑完把结果**回灌**进会话并**唤醒**主循环，唤醒条件收严到**仅 exit 2**）；② **结构化上下文**（`additionalContext` 与阻塞/改写**正交**：能附带上下文不等于能拦）；③ **退出码表**（谁影响主循环、谁只记录）。⇒ 本条验收面应含这三条。
- [x] **P0-21 可观测性出口：OTel traces/metrics + 会话级 telemetry + 成本/token 账** —— **已收口（2026-10-14 第 125 批：同 `G8-01`/`G8-02` + 账已落）**：**遥测排低**（可观测性已在事件日志里，加 OTLP 等于第二真相源）；而**成本/token 账已落**（`daluo usage` / `GET /tokens` / `byModel` 明细）；— daluo 无任何 trace/metric 出口，成本与卡点都不可观测；多家标配（G#38：`codex-rs/otel/`；F§2G32：`session/telemetry.ts`；C§10.21）
- [x] **P0-22 定时自唤醒与外部事件入站（schedule / webhook）** —— **已收口（2026-10-14 第 125 批：同 `G5-34`/`G5-35`，排低）**：定时可用**系统 cron + `daluo run`**（今天就能做）；webhook 入站要先定「网络入口 + 信任 + 鉴权」；— 「无人值守」这一整类用例现在完全不可能（F§2E25/E26：`schedule/src/index.ts:36`、`webhook/src/index.ts:58`；C§7.8）
- [x] **P0-23 中断语义显式化（告诉模型上一回合被打断、后台可能还在跑、工具可能只执行一半；abort 收尾按盘上事实判交付）** —— **已收口（2026-10-14 第 125 批：同 `G5-45`/`G5-46`）**：**中断语义显式化已在**（`interruptedTurnNotice`：上一回合被打断 + **结果未知** + 工具名单 + 原参数）；**abort 收尾按盘上事实判交付**不做（用「盘上有产物」当交付判据 = **猜到即通过**）；— 模型在中断后会在错误前提上继续推理（G#40：`context/turn_aborted.rs:10-11`；E§3#13：`abort-delivery.ts:22-42`）
- [x] **P0-24 溢出/预算的精确省略元数据（truncated 严格等于因预算省略，权限失败/二进制缺失不折进 truncated）** —— **已收口（2026-10-14 第 125 批：半在，形态不同）**：我们**没有**事件上的 `truncated` 布尔位，而是**结构化 stub 文本**（`<persisted-output>` 绝对路径 + 头尾预览；读被截断时 `TruncatedReadEnvelope` 的 `nextOffset/totalLines`）⇒「为什么少了一段」在**读回坐标**里说清，而不是一个会骗人的布尔。**触发条件**：真出现「要按布尔位做机器判定」的消费方；— 「悄悄少东西」是当前最容易误导模型与用户的失效模式（F§2B11、F§3#7/11：`util/output-retention/src/index.ts:1`；I#26） ⚠️**已复核剔除（见上）**
- [x] **P0-25 安全链路：SSRF 硬约束先于审批缓存 + 网络出口策略与域名规则化 + 参数级永久排除** —— **已收口（2026-10-14 第 125 批：同 `G6-09`/`G6-10`/`G6-12` + 参数级已在）**：SSRF 在**取数层**直接抛（含逐跳）✓；域名规则化与白名单**不做**（触发条件见那两条）；**参数级永久排除已在**（规则说 allow 也不够 —— 还要这一串 argv 只读）；— 网络面目前没有可比拟的表达力；两家都把「不可检查即拦截」写成原则（F§2D19、F§3#14：`tool/webfetch.ts:90-101`；G#22；C§2.3、C§6.3）
- [x] **P0-26 未授信项目的能力剥离与 AGENTS.md 防护（含 MCP 连接级审批门）** —— **已收口（2026-10-14 第 125 批：同 `G6-68`/`G6-66`）**：**信任账本已在**（`trustedDirs` + 非 TTY 不挂起），但它管「**要不要在这个目录跑**」，不做「未授信 ⇒ 剥离能力/不注入规范」；MCP 是**调用级** ask（非连接级）。**触发条件**见那两条；— 打开不受信仓库是当前最现实的攻击面（E§1.2(`config/project-trust.ts:212`)；B:683/684（#234、#231））
- [x] **P0-27 旁路日志的崩溃安全与「先落盘再前进」纪律（header 与首事件同次 append、分片为真相、记录器不抛）** —— 旁路日志现在可能反过来影响主流程，或悄悄丢修复信息（I#28/29/30、I§4#2/3：`jsonl-store.ts:124-131/215-240`、`session-log.ts:190-206`、`recorder.ts:537-545`） —— 📝 **第③条（记录器不抛）已于 2026-10-10 由 `G3-32`+`G8-24` 落地（`eb445d3`，`spec/side-channel-fail-safe.md`）；✅ **合集四条到 2026-10-12 全部有交代 ⇒ 本条一并勾选**（上游 = 「JSONL 崩溃安全的**四个细节**」，`spec/agent-parity.md:666-677`）：① header 与首事件同次 append = `G3-30`（本片，「一次 write + 一次 sync」+ 版本头单一来源 + `JSONL_LOGS` 注册表）；② 分片为真相 = 本仓不适用（等价物 `spec/no-second-truth.md`）；③ 记录器不抛 = `G3-32`+`G8-24`；④ 单事件体积上限 = `G3-34`（同源 `P0-29`）。口径不变：四细节全收口才勾**
- [x] **P0-28 反向 JSONL 扫描器（大文件取尾部状态不必全量加载）** —— **已落（2026-10-09，`7537e34`）**：与 `G3-10` **记的是同一件事**（同一来源 `G#27`）⇒ 本片**合并收口**，只造一份实现 —— 原语 `readTailEvents`（core `jsonl.ts` 文末追加、既有 `file:line` 引用零位移）+ 真消费方 `daluo log`。对 daluo 的 JSONL 事件溯源直接可用，是恢复性能的前置（G#27：`rollout/src/reverse_jsonl_scanner.rs:19-40`）
- [x] **P0-29 单事件体积上限（按类型可覆盖）+ 事件入队前 JSON 快照** —— **已落（2026-10-09，`5f47922`）**：与 `G3-34` 同源合并收口（只造一份实现：`assertEventSize` + `EventTooLargeError`，口径 = 落盘行字节；默认 64 KiB + 载荷型覆盖 2 MiB）。见 `spec/event-size-limit.md`。原述：单条巨型事件会让落盘与传输同时退化（I#32：`session-log.ts:186-206,329-362`）
- [x] **P0-30 子代理异步结果的可恢复性（落日志 + resume 重建 + registry 上限/淘汰）** —— **已收口（2026-10-14 第 125 批：同 `G5-16`/`G5-17`）**：**结果落自己的日志** ✓、**并发上限与槽位** ✓；**淘汰**与「重启后在案查」✗ ⇒ 触发条件：真出现「长驻服务里后台子代理多、内存涨」或「重启后要在案查」；— 现在进程死即灭，连已完成结果都丢，超出「运行态可丢弃」的正当范围（D§10.2/10.3、D「最像半成品」#8：`async-agent.ts:33,40-67,100-103`、`tools/subagent.ts:189-215`）
- [x] **P0-31 工具 JSONL 契约冻结（只增不改的 wire 契约 + 全量 payload 不进通道，用 seq 回查）** —— **已收口（2026-10-14 第 125 批：已在，形态不同）**：事件 wire 契约**只增不改**（`spec/session-event.md` 的契约演进法则 + `storage/forward-compat` 判据：认识的事件照读、**不认识的跳过并出声**）；「全量 payload 不进通道」= 结构化输出的事件行**复用存储层序列化**（同一份真相），大对象走**落盘 + 引用**（`<persisted-output>` / `file#seq` 回查）。**触发条件**：真需要「旧字段的稳定 ABI」时按 `forward-compat` 的既有口径加版本闸；— 前端/客户端与内核的长期兼容性依赖它（I#31：`execution-log/src/wire.ts:1-18`）
- [x] **P0-32 文件工具原子写 + 写串行化 + 同路径并发写拒绝** —— **已收口（2026-10-14 第 125 批：已在）**：`agent/tools/atomic-write.ts`（写临时文件 + rename）+ `workspace/file-lock.ts` 的**跨进程文件锁** + `workspace/keyed-serial.ts` 的**同键串行**（同一路径并发写排队，不互相踩）。判据：`workspace/*` 并发族 + `atomic-file` spec；— 单机直写的 write/edit 现在没有半成品保护（I#23；E§3#1；H§2.1#4：`file-mutation-queue.ts:29`）

#### P1（85 条）

> **2026-10-21 全族复核**（85 条逐条核过）：**已实现 51 / 部分 24 / 真未实现 4 / 待人工判断 2**。
> 逐条证据（`文件:行`）挂在 `spec/agent-parity-roadmap.md` 的「P1 族全族复核」节。
> 本族按惯例**不勾选**（见 `P1-28`/`P1-74`/`P1-80` 的注），实现状态只以那一节与行上「注」为准 ——
> **读这里的条目之前先看那一节**，否则会把已落地的当待办重新评估一遍（2026-10-21 我自己就撞了一次）。

- [ ] **P1-01 编码探测与 charset 尊重（read / grep / web_fetch）** —— 现在 GBK/UTF-16 一律按 utf8 读，静默 mojibake，模型看到乱码而非报错（D§1.1/§1.5；G#15） —— 注（2026-10-21 全族复核）：**已落地**，三处全覆盖；按 **P1 族惯例保持未勾**，只写注记（同 `P1-28`/`P1-74`/`P1-80`）。全族复核结论见 `spec/agent-parity-roadmap.md` §P1 族全族复核
  - 口令：**只认声明**（BOM / `Content-Type` 的 `charset=` / HTML `<meta charset>`）、**不认识就如实说**、**不猜**。全文 `packages/core/src/net/charset.ts`
  - `read_file`：`read-file.ts` 按字节读 + `解码文本`，解不干净时把「[编码] …」说明写进**模型可见正文**（不是日志）
  - `web_fetch`：`web-fetch.ts` 同一套解码，结果带 `decodeNote`
  - `grep`：两半都补了 —— ①「rg 缺席」的内置兜底（`8192959c`）；②**rg 在场**时零结果补扫非 UTF-8 文件（`69fbc1f2`，实测 `rg '中文'` 在 GBK HTML 上静默 `exit=1`）。补扫不读 `.gitignore`，命中时用 `notice` 明说
  - ~~原文~~「模型看到乱码而非报错」：落地口径是**如实标注**而非报错（乱码仍解出来，但附一句「可能是乱码」）—— 比 throw 更符合「不打断、不装假」
  - 判据：`grep-glob.test.ts` 5 条（兜底 GBK / 兜底 UTF-16 BOM / 真二进制仍跳过 / rg 在场补扫 / 补扫不被无条件触发）；变异各 1 条真红
  - **仍不做**：`rg --encoding` 那条路（要按文件猜编码才用得上，与本条「不猜」冲突）
- [ ] **P1-02 edit 多级降级寻址 + 相似度兜底 + 结构化补丁工具** —— 39 行精确匹配是当前最容易触发失败重试的点（G#9、G§1.2#1、G§1.3#1：`seek_sequence.rs:29-120`、`opencode/src/tool/edit.ts:217-520`） ⚠️**已复核剔除（见上）** —— 注（2026-10-23）：**已复核剔除，别再评估一遍**（2026-09-21 那条队列的原话：J 判「无」实为**已有**）。前两半早在：`agent/tools/edit-core.ts` 的 `字符相似度` + `找最像的段`（四级寻址 + 点名「最像的是第 N-M 行」）；第三半「结构化补丁工具（apply_patch）」是本仓 spec 已记的 Out of Scope；按 P1 族惯例保持未勾
- [ ] **P1-03 bash 超时自动转后台 + 三段式输出预算 + 命令语义表** —— 超时现在是失败而非「转后台继续」；exit code 也不是布尔（G#12、G#14、G§3#4；C§1.2） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-03` 行：`tools/bash.ts` 的「已转后台」、`agent/tool-result-budget.ts` 的头/中/尾三段、`agent/command-semantics.ts` 的 `interpretNonZeroExit`）；按 P1 族惯例保持未勾
- [ ] **P1-04 命令策略语言化（justification 随规则走 + 规则自带 match/not_match 单测 + 预检命令）** —— 现在的 bash DSL 只有前缀/正则，规则无法自证、无法解释（G#18：`execpolicy/README.md`；C§2.3） —— 注（2026-10-21）：**三件里两件早已在，真缺口是「规则自带 match/not_match 单测」**。取证：①justification 随规则走 = `规则描述` 是拒绝理由/确认条/`/permissions`/预检理由的**共用一处**，`policy.ts` 的 deny 分支把命中的规则原文带进 `reason`；③预检命令 = `daluo policy check '<命令>' [--profile …]`（`cli/src/policy-check.ts`，G6-16 那节），同装配跑判定、三态、报「会不会挂沙箱」。②真缺口：规则写了 `prefix` 之后到底会不会顺带放行 `npm test && curl …`，此前只能靠读源码（`tokenizeCommand` 对控制符一律 `ok:false` ⇒ 不命中）。修法：`PermissionRule.examples = {match?, notMatch?}`（设置里手写，脏项逐条丢、两边都空不留空壳）+ `校验规则自证(rules, metaOf, 基点)` **复用 `单条命中`** 真跑（工具不在装配/通配+prefix ⇒ `skip` 带原因，不假装通过），`/permissions` 逐行附 `自证 2/2` / `自证失败：反例「…」被命中` + 失败汇总行。判据 core 8 + 装配 3 + 壳 3；**变异 7/7 真红**（最要紧那条：把自证换成 `startsWith` ⇒ 「复合命令当反例」那条红 ⇒ 钉住「自证读的是真匹配器」）。**不做**：规则遮蔽检测（表级性质，归 P1-08）、启动期告警（要先回答「该不该打断开场」；重估条件见 spec）。详见 `spec/policy.md` 的「规则自带自证」演进节
- [ ] **P1-05 blocklist 解析真实程序 + 三层名单语义（allow/deny/block）** —— 现在靠 5 条子串，`bash -c`、绝对路径、引号技巧都能绕过（C§4.3、C§4.10#1；G#19） —— 注（2026-10-23）：**已实现**（`agent/policy.ts` 逐段逐层 argv 递归 + `agent/bash-command-scan.ts` 摊段——`bash -c`/`xargs`/`find -exec` 的内层也扫；block 档 = `DEFAULT_FORBIDDEN` 的 program 规则 + 无空格项的子串兜底）；按 P1 族惯例保持未勾
- [ ] **P1-06 审批决策缓存 + retry_reason + 缓存命令规范化** —— 同一条命令会被反复询问；复杂脚本无法稳定命中缓存（G#19、G§1.2#4、G§3#15） —— 注（2026-10-23）：**已实现，但粒度是工具级**（`authorization/session-grants.ts` + `policy.ts` 的会话授予：`allow-session` 之后本会话该工具免确认，只对可会话记忆的 ask 生效）。原文的「缓存命令规范化」没做，也不需要——缓存键不是命令字符串；按 P1 族惯例保持未勾
- [ ] **P1-07 命令前缀推导（命令+子命令）用于规则匹配与缓存** —— 规则与缓存都依赖稳定的命令标识（G#21） —— 注（2026-10-23）：**已实现**（`agent/bash-rules.ts` 的 `tokenizeCommand` 去壳 + `team/service.ts` 的 program 级匹配）；按 P1 族惯例保持未勾
- [ ] **P1-08 规则遮蔽检测与拒绝熔断** —— 「你这条 allow 永远不会生效」现在无人告诉你（G#20：`shadowedRuleDetection.ts:1-40`、`denialTracking.ts:12-15`） —— 注（2026-10-22）：**两半都落地了**。①拒绝熔断早就在（`agent/denial.ts` 的 3/20 两档计数）；②遮蔽检测此前**没有任何实现**，且 `spec/policy.md` 的 `G6-23` 那行写着「今天规则面很小，遮蔽要**规则多到互压**才成为真问题」——**这句是错的**：`deny bash ← rm` + `allow bash ← rm -rf` **两条**就能造出一条永远不生效的 allow，而 `/permissions` 把两条都列得整整齐齐、屏上任何地方都不说。修法：core `遮蔽检测`（完全遮蔽 = 域包含，`deny` 优先与书写顺序无关；部分遮蔽 = 无前缀 allow 被同工具带前缀 deny 挖掉一块；域包含**复用 `单条命中`** 而不是自己写前缀比较，判不了的（通配+prefix / 工具不在装配）如实不报）+ 两处呈现（`/permissions` 逐条带序号、TUI 起手一句只报完全遮蔽）+ 序号与 `/permissions rm <序号>` 同源。判据 core 8 + 壳 3 + 装配层 2（用**真实工具声明**判，不手造 meta），**变异 5/5 真红**。详见 `spec/policy.md` 的「演进：规则遮蔽检测」。按 P1 族惯例保持未勾
- [ ] **P1-09 Guardian 审查的上下文完整性 / 声明驱动高风险集合 / 结论通道 / 指纹复用** —— 现在单轮无上下文、硬编码四元组、review 被降级成 error、每次多一次 LLM 往返（D§5.1-5.4） —— 注（2026-10-23）：**半落**。已落：`agent/guardian.ts` 的 `parseStructured` + `GUARDIAN_VERDICT` 闭集 + review 走 `opts.confirm` 真问（不是降级成 error）。**仍缺**：高风险集合仍是硬编码四元组（`guardian.ts:65`），「声明驱动」与「指纹复用」没做；按 P1 族惯例保持未勾
- [ ] **P1-10 escalation 的 TTL / 一次性授权 / 降档 / 审计摘要** —— 「临时提升」实际是整会话永久，且只能升不能降（D§6） —— 注（2026-10-23）：**只有降档落了**（`agent/escalation.ts` + `authorization/ledger.ts`：撤销即回落、逐次从账本算）。**TTL / 一次性授权 / 审计摘要没做**——账本条目一律 `scope: 'session'`（`escalation.ts:9`），且至今没有真实调用信号；按 P1 族惯例保持未勾
- [ ] **P1-11 只读白名单与阈值可配** —— 现在要加一条只读命令得改源码（D§3.1、D§1.3） —— 注（2026-10-21）：**已修**。设置 `permission.readOnlyPrograms`（`string[]`）→ 装配层 → `PolicyConfig.extraReadOnlyPrograms` → `只读白名单(config)` 合并，不设与改动前逐字等价。两条边界是刻意的：**只加不减**（内置九个删不掉——「追加」不该让档位悄悄变严，收紧走 `permission.rules` 的 `deny`）、**放宽名单不放宽判定**（`jq x > /etc/f` 仍 ask）。判据 5 条 + **变异 4/4 真红**（含一次**假绿自我更正**：第一版 cli 判据「不传 ask 看问题数组为空」在接线断掉时照样绿——没有通道时 policy 直接 deny，`问题` 本来就空；改成数「问了几次」才抓得住）。详见 `spec/policy.md` 的「只读安全程序的可配面」演进节。按 P1 族惯例保持未勾
- [ ] **P1-12 LSP：操作面扩展 / 超时如实标注 / server 自动探测与重启 / 配置字段可达** —— 「改完自动看诊断」在慢 server 上静默失效，且用户永远调不了超时（D§16.1-16.5） —— 注（2026-10-23）：**已实现**（`lsp/manager.ts` 三态「诊断 / 超时 / 失败」+ `lsp/tools.ts` 死过一次重启一次再试；操作面的边界见 `G2-57`/`G2-62`）；按 P1 族惯例保持未勾
- [ ] **P1-13 LSP 跨进程共享 typecheck 缓存 + 锁** —— 多 agent 并存时重复跑 tsc（E§1.2、E§3#6：`lsp/typecheck-cache.ts:282`） —— 注（2026-10-21）：**主体早已落地，缺的是「入口被文档教着绕过去」**。取证：`lsp/typecheck-cache.ts` 是**上游**路径，本仓的对应物是 `scripts/typecheck.ts`（`G2-56`，`spec/tech-stack.md`）——`tsc --noEmit --incremental --tsBuildInfoFile node_modules/.cache/tsbuildinfo` **跨进程共享**缓存 + `带锁运行`（陈旧锁三态接管、抢不到锁明确退出码 3），`package.json` 的 `typecheck` 早走它。实测冷 **4.59s** / 暖 **1.27s**（3.6×），两次 `npm run typecheck` 实测 1.64s / 1.55s ⇒ 复用成立。**真缺口**：锁的边界是「约定」，而 `CLAUDE.md`（第一读物）写着 `npx tsc --noEmit`、pre-commit 那行写 `npm test && npx tsc --noEmit`（实际是 `npm run check`）⇒ 规范教人走旁路。修法：文档三处改走 `npm run typecheck` / `npm run check`，并新增第 13 道闸 `check:entries`（`scripts/check-entry-commands.ts`）盯住「文档里的 tsc 命令必须带 `--tsBuildInfoFile`」+「接线必须指向带锁带缓存的入口脚本」。判据 7 条、**变异 4/4 真红**（其中 M3「把调用点改掉、注释里留着词」逼出第一版的字面量假绿，已改认语法）。**不做**：跨进程共享 **LSP server 进程**本身（那是另一件事，且 `DALUO_LSP_SERVERS` 特性在本机未启用 ⇒ 零命中）。重估条件：LSP 后置诊断真在多会话里被反复用起来（出现「同一项目起 3+ 个 tsserver」的现场）再谈共享 server。详见 `spec/tech-stack.md` 的「入口不许被文档教着绕过去」演进节
- [ ] **P1-14 工具两级预算（单结果 + 单消息聚合）+ 按最大块优先替换** —— 10 个并行工具各 40K 会把单条消息撑爆（G#11、G§3#23：`constants/toolLimits.ts:33-45`） —— 注（2026-10-23）：**已实现**（`agent/tool-result-budget.ts` 的 `applyBatchAggregate`：A 级单结果 50K、B 级单消息聚合 200K，按 `rawLen` 最大者先落盘）；按 P1 族惯例保持未勾
- [ ] **P1-15 按 token 预算的读工具 + 精确续读坐标** —— 现在的 read 截断不返回续读坐标，模型只能瞎猜（F§2B10、F§3#17：`budgeted-read.ts`） —— 注（2026-10-23）：**已实现**（`agent/tools/read-file.ts` 的信封带 `nextOffset`/`totalLines`/`totalTokens`/`remainingLines`，模型可见 hint 写「继续读用 offset=N limit=…」）；按 P1 族惯例保持未勾
- [ ] **P1-16 持久 PTY 作为模型工具面** —— PTY 接缝已有，但模型只能一次性 bash（含后台）（F§2C15；D§18） —— 注（2026-10-23）：**已实现**（`agent/tools/terminal.ts` 的 open/send/signal/read/close/list 六个动作 + `terminal/pty.ts`，会话级持久 PTY）；按 P1 族惯例保持未勾
- [ ] **P1-17 结构化编辑/视图工具（notebook / codesearch / str-replace-editor）** —— 非纯文本文件只能整文件覆盖（F§2C16） —— 注（2026-10-23）：**三件逐条有裁定**（`spec/edit-tool.md` 的 2026-10-14 第 100 批 + 2026-10-23 实测节）。①`str-replace-editor` = 上游一个多命令编辑器，本仓**刻意拆成三个工具**：view=`read_file`（offset/limit + 结果预算）、create=`write_file`（read-first 门 + 原子写）、str_replace=`edit`/`multiedit`（唯一匹配 + 五级降级寻址）；`insert`（按行号）与 `undo_edit` **不做**（行号会漂，锚点更稳；改回去就是一条 edit，用户面另有 `daluo rewind`/`session revert`）。②`codesearch` **已在**：`grep`（rg 优先）+ `glob` + `repo_graph`（派生索引，引用带 `文件:行号`）+ `session_search`；上游那个是**语义检索外部服务**，零依赖取向不引。③`notebook-edit` **不做**：`.ipynb` 就是 JSON，**今天 `edit` 改得动** —— 真引擎实测四形态（自然多行 ✗ / 单行 ✓ / 照抄 JSON 行 ✓ / 格尾插一行 ✓，脚本在 `.scratch/p1-17-notebook/probe.ts`）；顺带修掉实测撞到的**假故障**：多行 old_string 撞「换行被转义」时旧文案说「文件可能已变」（一个字节没变，是**存法**不同），现改为说清形状 + 给两条能走通的路（照抄盘上形态 / 只改单行片段），判据 4 条、变异 3/3 真红。重估条件（做 cell 级工具）：(a) 模型反复把 `.ipynb` 改坏（先加写前 `JSON.parse` 校验）；(b) 出现 notebook 消费现场 —— 本次取样 `~` 下 depth≤6（排除 Library/node_modules）**零 `.ipynb`**。**顺带量到一条**：Jupyter 写出的 notebook 用 `JSON.stringify(nb, null, 1)+'\n'` **逐字节还原** ⇒ 将来接成本很低（先用「未改动时的 stringify 是否与盘上一致」当保真闸，不必自研 JSON span 解析）。按 P1 族惯例保持未勾
- [ ] **P1-18 工具调用协作式 deadline + TOOL_TIMEOUT 作用域化** —— 现在会把外层更早的 deadline 误读成自己的超时（F§2C13、F§3#3） —— 注（2026-10-21）：**误读已修；作用域化与绝对 deadline 取证后不做**。取证（探针 + 78 会话现场）：外层先取消（用户停止 / 外层预算到点）时，`runToolWithDeadline` 只把 abort **转发**给工具，而**不响应 signal 的工具**（`fs/promises`、FIFO 那类，正是 `timeoutMs` 接线最初要兜的一类）不会因转发而落定 ⇒ 实测外层第 50ms 取消、工具 `timeoutMs: 3000`，dispatch **等满 3007ms** 才返回，且报「执行超时（3000ms）」—— 真实原因是「被取消」，报出来的是「工具超时」。后果两条：按下停止后界面还要吊住一整个工具超时（read/edit 30s、multiedit/session_search 60s）；**归因错**让模型去调超时而不换策略（`G2-44` 在 bash 那条路早分了三态，dispatch 这层当时还混着）。修法：外层取消**立刻**以「被中断」结算、进入时已取消则工具一次都不跑（「未执行」）、两个 abort 监听（转发 + 取消结算）都在 `finally` 摘掉 —— 实测 **`AbortSignal` 不发 `MaxListenersExceededWarning`**，判据只能自己数 add/remove。判据 3 条、**变异 4/4 真红**。**作用域化没做**：78 个真实会话里 dispatch 级 `执行超时（…ms）` **0 次**（真触发超时的是 bash 的 `killed (timeout)` 4 次，它已由模型参数 + 120–600s 上限控制）⇒ 没有「同一工具在同一作用域反复超时」的信号。**绝对 deadline 也没做**：要改所有 `Tool.run` 签名，而它要解决的问题在 0 次现场里没证据。重估条件（可机械检索）：日志里 `执行超时（` 非零，或用户要求按会话/项目改工具超时。详见 `spec/tool-registry.md` 的「修订（`P1-18`）：外层取消 ≠ 工具超时」节。按 P1 族惯例保持未勾
- [ ] **P1-19 重复调用告警链（分级提醒、提醒体积受限、完整规范化参数做 key）** —— 现在没有「你又在原地转圈」的提醒（F§2C14、F§3#4：`repeat-tool-reminder/src/index.ts:42`） —— 注（2026-10-23）：**已实现**（`agent/repeat-reminder.ts`：exact 档 `DEFAULT_THRESHOLDS [3,5,8]` + class 档 `DEFAULT_CLASS_WARN` 12/16、`classOf` 类指纹、参数预览限长；class 阈值比 exact 高，因为它把不同命令归一桶）；按 P1 族惯例保持未勾
- [ ] **P1-20 工具 schema 目录生成 + completeness guard** —— 工具面靠人肉维护清单，新增工具容易漏（F§2C12） —— 注（2026-10-23）：**已实现**（`cli/src/tools.ts` 的 `目录自工具们` + `tools-catalog.test.ts` 判「导出面 ≡ 装配面」+ 第 14 道闸 `check:tool-defs` 盯工具定义里的环境量）；按 P1 族惯例保持未勾
- [ ] **P1-21 上下文溢出多形态识别 + 判定溢出则不重试** —— 现在只看 HTTP 状态，溢出错会被当可重试错误烧钱（G#20、G§3#20：`provider-error.ts:3-35`） —— 注（2026-10-23）：**已实现**（`llm/error-classify.ts` 的 19 条措辞表 + `EMPTY_BODY_RE` + `OVERFLOW_STATUS`；溢出判 `context-overflow` 且 `retryable: false`，交 `agent/request-step.ts` 压缩恢复）；按 P1 族惯例保持未勾
- [ ] **P1-22 类型化 API 错误分类** —— 现在只有 HTTP 状态与粗分类（G#33；E§1.2(`error-classifier.ts:11-37`)） —— 注（2026-10-23）：**已实现**（`llm/error-classify.ts` 的 `LlmErrorCategory` 闭集 + `LlmErrorVerdict { category, retryable, retryAfterMs?, capacity }`，状态码与措辞共用同一张表，不许第二份判定）；按 P1 族惯例保持未勾
- [ ] **P1-23 provider 接入前探测（含视觉真测）与并发一致性打分** —— 换模型/加供应商现在是纯试错（E§1.2(`provider-probe.ts:26-70`)、E§2#7） —— 注（2026-10-23）：**探测已实现，打分没有**（`llm/probe.ts`：列模型 → 最小补全 → 16×16 纯红 PNG 视觉真测 + 15s 截止）。条目里的「并发一致性打分」未做，无需求信号；按 P1 族惯例保持未勾
- [ ] **P1-24 多协议适配层与协议能力声明** —— 现在只有 OpenAI 兼容一种协议（G#31；D§2 建议） —— 注（2026-10-21）：**取证后不做**。「只有一种协议」是事实（`llm/client.ts` 唯一出站 URL = `${baseUrl}/chat/completions`，无 `/messages`、无 `generateContent`），但**兼容面网关**已覆盖绝大部分要接的模型（实测环境走某兼容面网关的 `/hub/v1`），而兼容面漏掉的**线协议差异**早已按需处理：`reasoning_content` 传输层解析且**不进事件日志**（非会话真相）、`reasoning_tokens` 进 usage、`stream_options.include_usage` 缺省开并可 `DALUO_LLM_STREAM_USAGE=0` 关（给不认该字段的网关留的）。多协议的成本不在「多一条 URL」而在**每层双份**（工具调用格式/流式事件/多模态分块/错误分类/前缀缓存语义）——等于给同一件事养两条真相路径。重估条件：真出现**只能用原生协议才够得到**的模型 ⇒ 先量「兼容面丢了什么」，多数答案是「只补那一个字段的翻译」。详见 `spec/llm-transport.md` 的「多协议适配层」演进节
- [ ] **P1-25 生成参数可配与 `stream_options.include_usage`** —— 无法控制输出长度/温度，且流式 token 账静默缺失（D§2.2/2.3、D「最像半成品」#2） —— 注（2026-10-23）：**已实现**（`llm/client.ts` 的三级取参 + `llm/env.ts` 的 `DALUO_LLM_TEMPERATURE`/`DALUO_LLM_MAX_TOKENS`；`stream_options.include_usage` 缺省开、`DALUO_LLM_STREAM_USAGE=0` 可关）；按 P1 族惯例保持未勾
- [ ] **P1-26 本地模型发现与 keyring 凭据** —— 无法接本地运行时，凭据只有明文文件（G#34；C§8.7） —— 注（2026-10-21）：**前半不成立，后半取证后不做**。①「无法接本地运行时」是错的：`ProviderEntry.baseUrl` 自由填，LLM 客户端走**裸 `fetch`**，而 SSRF 闸（`localhost`/私网禁令）只挂在 `web_fetch` 那条路上（`net/fetch.ts`）——`http://localhost:11434/v1`（Ollama）/`http://localhost:1234/v1`（LM Studio）**手填即可用**；这条分界是对的（SSRF 防的是模型让工具访问内网，baseUrl 是用户手写配置）。剩下的只是「发现」UX，无需求信号，不做。②凭据明文是事实但风险面要写准：文件已 `0600`（实测 `-rw-------`），风险是同用户进程与备份/同步；keyring 能关掉这两条，代价是无头环境取不到 ⇒ 必须留明文降级 ⇒「存哪」变两态、迁移与诊断各多一条分支。而它的收益依赖「同用户进程互不设防」这个本仓并不成立的前提。重估条件：配置目录被纳入同步/备份（如 dotfiles 指向它）、或出现多用户共享主机。详见 `spec/provider-probe.md` 的 2026-10-21 补节
- [ ] **P1-27 模型路由四因素 + 模型能力卡 + 任务类型反推** —— 单一 provider，无路由层（A§8.2；E§1.2(`model/capability.ts`)） —— 注（2026-10-21）：**能力卡已在、跨提供方已在，路由层取证后不做**。「单一 provider」不成立（`/model` 已能跨提供方切，刀53）；「能力卡」早已落：`ProviderModelEntry` 每模型声明 `contextWindowTokens`（窗口是**模型属性**，同名端点下 1M/128k 各按各的算压缩阈值）、`vision`、`charsPerToken`，且**提供方级兜底 + 模型级优先**两档解析（`windowTokensForModel` / `charsPerTokenForModel`），压缩阈值/`/tokens`/发图都真读它们（不是死字段）。「路由层」确实没有且不该做：模型选择是**用户裁定**（`/model` 手切并落 `session/model-changed`），按任务类型自动反推会让「这次答得好/差」**无法归因**；跨模型异构需求已由**议会席位级 `model`** 覆盖（显式声明，不是隐式路由）。重估条件：真出现「同一类任务反复要人手工切模型」（先量一周 `/model` 次数与切换前后主题）⇒ 谈「给**建议**」而非自动换。详见 `spec/session-model.md` 的「模型路由与能力卡」演进节
- [ ] **P1-28 token 计量/计价服务 + tokenizer 或 charsPerToken 声明** —— 中文被低估导致压缩触发偏晚（F§2B7；D§2.4、D§12.1）；⚠️ **与 `G7-20`、`G1-50` 重复**（2026-09-29 勘察实测：同一「锚定重放」思想在 `TODO.md` 记了三遍）⇒ **已随 `G7-20` 合并收口并落地（`9b71417`）** —— 单一快照 `measureTokens` / `measureSessionTokens` + `charsPerToken` 三级声明链 + 三个真消费方（`GET /tokens`、`daluo usage`「当前压力」行、Web UI 上下文 chip）。（**本条按 P1 族惯例不勾选**：`TODO.md` 的 85 条 P1 条目**无一勾选**，计数口径只认 G / S / P0 三族 —— 见 `spec/agent-parity-roadmap.md` §当前基线。）**注**：原条目里的「tokenizer 词表」仍**不做**（见 `spec/token-meter.md` §边界 8，Out of Scope）；`charsPerToken` 那半**已落**。 —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-28` 行：`session/token-meter.ts` + `llm/env.ts` 三级声明链（已随 `G7-20` 收口））；按 P1 族惯例保持未勾
- [ ] **P1-29 压缩可配面（阈值/保留轮数/提示词/压缩模型/作用域）** —— 现在阈值与保留轮数都是硬编码（A§1.4；C§1.1、C§2.1、C§4.1、C§5.1；D§12.3） —— 注（2026-10-21）：**「阈值可配」那半已修**。取证推翻了原句的「阈值硬编码」：`keepMessages` / `keepTokens` / `llmSummary` 早有 env，但阈值公式里那两笔扣减（`reserveOutputTokens` / `bufferTokens`）**从未被产品出口交出去** ⇒ 窗口 ≤33k 时阈值恒为 0 ⇒ 每轮压缩（与 09-15 那次活锁同形态，且无路可救）。现已出口 + 两个 env（`DALUO_SESSION_RESERVE_OUTPUT_TOKENS` / `DALUO_SESSION_COMPACT_BUFFER_TOKENS`）+ 装不下 fail loud；判据 4 条 + 变异 3/3。**仍不做**：压缩提示词（`SUMMARY_INSTRUCTION` 是被判据钉住的契约，不是用户偏好）、单独压缩模型、按作用域配置（要等 settings 长出压缩段）。详见 `spec/compaction.md` 的「阈值公式里那两笔扣减的产品出口」演进节。按 P1 族惯例保持未勾 —— 注（2026-10-21 第二批）：**五个旋钮进了设置面**（`compaction.keepMessages` / `keepTokens` / `reserveOutputTokens` / `bufferTokens` / `llmSummary`），优先级 **设置 > env > 缺省**。为什么不只是「方便」：env 改一个值要么每次启动前 export、要么写进 shell rc（整台机器一起变，且仓里没有任何地方能回答「现在是多少」）；设置文件买到的是**持久 + 可发现 + 可审计**。⚠ 初稿写的「env 是进程级、压缩是项目级」**是错的**（同日复核自我否决）：设置文件是**用户级单份**，同样给不了「两个项目两个值」。**同日已补上缺口**：`<cwd>/.daluo/settings.json` 覆盖层 + `可项目级键` 白名单（12 键：`compaction.*` 五个 + 外观七个），**默认拒绝**、被忽略的键如实告知（TUI 起手一条系统条目）；`permission.*`/`llm.*`/`pricing.*`/`authorizations` 等安全面与身份面键**永远不在白名单**（有判据按前缀扫，不靠记性）。判据 11 + 3 条，**变异 4/4 真红**。详见 `spec/settings.md` 的「作用域缺口」段核心改动只有一处（`sessionCompactBudget` 第三参 `设置值`），env 那四个解析函数抽出来与设置共用同一套校验（否则「env 下限 3、设置下限 2」这种漂迟早发生）；装配面递设置的是 `cli-shared`（run/chat/tui 三入口）与 `tui.ts` 两处（`/model` 重算预算、按会话恢复模型，**每次现读**设置文件）。判据 5 条 + 装配层 2 条（core 认参数 ≠ 入口递了进去——那正是这类改造最常见的假绿），**变异 4/4 真红**（不读设置 ⇒ 3 红 / 坏值静默回缺省 ⇒ 1 红 / 组合检查用缺省值 ⇒ 2 红 / 装配层不传 ⇒ 2 红）。schema 的 `minimum` 与运行时下限**同源逐字**（差一就是「编辑器放行、运行时抛」）。**仍缺**：压缩模型（摘要沿用会话模型）——可配它得先回答「摘要模型的窗口跟谁走」「它的用量算不算成本账」；以及 **`serve`/`mcp` 两个入口只认 env**（没有设置文件句柄，与「`permission.rules` 只对 CLI/TUI 生效」同一条边界）。**同日再补一刀（看得见才叫可配）**：`/context` 面板多两行 —— **压缩阈值**（`窗口 − 输出预留 − buffer`，手算钉住 992k/95k 两条）与**摘要来源**（规则 / LLM 两档如实）；`note` 指向 `compaction.*`。顺带把壳里那份手挑的 `{messages,tokens}` 副本（`TuiMeta.compactKeep` / `switchModel` 的返回 / `预算` state）换成**整份** `SessionCompactBudget`：那份副本加了字段没人跟着改，这是**第三次**漂（前两次 `keepTokens`、`reserveOutputTokens`/`bufferTokens`）。判据 4 条，**变异 2/2 真红**（删阈值行 ⇒ 1 红；摘要恒 rule ⇒ 1 红）。详见 `spec/settings.md`、`spec/compaction.md` 与 `spec/tui.md` 刀92。按 P1 族惯例保持未勾 —— 注（2026-10-23）：**「`serve`/`mcp` 两入口只认 env」半边已收口**：新增 `packages/cli/src/compact-settings.ts` 的 `压缩设置读数({settingsFile,cwd})` 一处决定，三个入口（tui/serve/mcp）同一份合并读（含项目级 `compaction.*` 白名单），`serve` 启动还把「项目级被忽略的键」打到 stderr；判据 7 条 + **变异 3/3 真红**（serve 回 env ⇒ 2 红 / 忽略 cwd ⇒ 3 红 / env 优先 ⇒ 1 红）。**剩最后一件：压缩模型可配**（摘要沿用会话模型），要先回答「摘要模型的窗口跟谁走」「它的用量算不算进成本账」。详见 `spec/compaction.md` 的「设置面三个入口同源」节。按 P1 族惯例保持未勾
- [ ] **P1-30 压缩尾部保留与边界编码、压缩边界归档** —— 现在只有 keepMessages，尾巴不可寻址（G§3#17；E§1.2(`boundary-archive.ts`)） —— 注（2026-10-21）：**「尾巴可寻址」那半已修**（前置 `P1-31` 的摘要缺陷同日落，按原注「先修摘要，本条按现场数据再定」回来看）。取证：压缩后模型只看到 `[前文摘要] <正文>`，**不知道折叠掉多少、原文还在不在、怎么找回**；而 `SESSION_SEARCH_PROMPT` 此前只说「**跨**会话」——`session_search` 工具其实**一直没排除当前会话**，能力在、没人知道它在。修法是三处不新增存储的改动：fold 拼一行 `〔压缩边界〕本次折叠了 N 条消息（原文仍在本会话日志里）…session_search 的检索面包含本会话`（N = 压缩前消息数 − 事件里的 `keepMessages`，**纯投影计算 ⇒ 老日志零迁移**）、`summary-mark.ts` 的 `FOLDED_NOTE_MARK` 一处定义两个消费者、`ruleSummary` 并入旧摘要时**剥掉该标记及其后**（不剥就每压一次多一句噪音，同 `[前文摘要]` 嵌套那类失败）、行为指引点名「本会话被压缩掉的旧历史同样在检索面内」+ 反面「别凭摘要猜、也别重问用户」。判据 4 条、**变异 4/4 真红**。**不做**：逐条 `seq` 坐标（投影消息与事件非一一对应，算错比没有更糟——模型的寻址手段本就是关键词检索）、`boundary-archive.ts`（另存副本 = 第二真相）。详见 `spec/compaction.md` 的「压缩边界给模型一个坐标」演进节。按 P1 族惯例保持未勾
- [ ] **P1-31 压缩保真核验与规则摘要分段降级** —— 摘要是 200 字符硬切，且压缩后无任何保真检查（D§12.2/12.4） —— 注（2026-10-21）：**「200 字符硬切」那半已修**（`ruleSummary` 三个叠加缺陷：context 块未排除 / 只取头部 / 上次摘要嵌套；上限 200 → 800 且首尾各取一半；判据 5 条 + 变异 3/3）。**保真核验仍不做**（压缩前后等价性在此处无从定义）。详见 `spec/compaction.md` 的「规则摘要取的是什么内容」演进节。按 P1 族惯例保持未勾
- [ ] **P1-32 缓存断点策略与缓存断裂归因** —— 无断点控制，也无法回答「这次为什么没命中」（G#2、G#3、G§3#9） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-32` 行：`llm/cache-breakpoint.ts` + `agent/cache-break.ts` 的 `PromptFingerprint` 逐字段）；按 P1 族惯例保持未勾
- [ ] **P1-33 缓存命中率的逐条可观测与双 TTL 桶** —— 命中率目前不可观测、不可归因（C§1.1、C§9.1；G#2(opencode cache-policy)） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-33` 行的范围为准**：该行主张「命中率可观测」（`session/cache-observability.ts` 五类 finding（双 TTL 桶未做，注释已写明等消费方））；其余子项按未做对待；表行自陈「双 TTL 桶未做，注释已写明等消费方」；按 P1 族惯例保持未勾
- [ ] **P1-34 分项 prompt 预算与定向截断** —— 现在只有全局 compaction，超了就是整体压缩（H#23、H§2.3） —— 注（2026-10-22）：**复核结论 = 真未实现**（此前这个编号在 `spec/agent-parity-roadmap.md` 的复核表里因编号错位**整整一天没有判决**，见该节「2026-10-22 更正（编号错位）」）。已在的是**两层硬上限**（`agent/context-block.ts` 每块 4000 字符、`result-budget` 的工具结果统一字符预算）+ **整体阈值**（`contextThresholdTokens` 超了走压缩）；缺的正是「按分项（system / 工具 schema / 历史）各自配额、超了**只砍那一段**」。缺的前提是**量**：`daluo usage` 的 `overheadChars` 只覆盖静态 system 正文，工具 schema 体量**读侧扣不掉**（日志不带工具定义全文）——先补这一格再谈配额表，否则就是没有消费方的旋钮。触发条件与判据见 `spec/token-meter.md` 的 `G1-36` 节 —— **2026-10-23 实测驳回（形态不对，按 P1 族惯例保持未勾）**：「量」补上后立刻测了那个触发条件，本仓 78 份真会话（67 份有账）里静态开销上界 48.9k 字符 ≈ 24k tok，占峰值 prompt（874k）**2.8%**、占百 k 级会话 21.5%（上界）；而它**不可裁**（砍工具定义 = 砍能力），可裁的只有历史、那已有整体压缩 ⇒ 正确形态是**按需装配**（capability 机制已在），不是运行时配额表。数据与重估条件见 `spec/token-meter.md` 的 `G1-36`「实测结论」；复核表随之从「真未实现」挪到「部分实现」
- [ ] **P1-35 静态/动态 system prompt 分块 + 模式指令走消息通道** —— 零成本、立竿见影的省钱改动（H#20、H#21、H§4:296） —— 注（2026-10-22）：**复核结论 = 已实现**。分块：`agent/system-prompt.ts` 只把**会话内不变**的放静态 system（core / 环境节 / 项目规范 / 按在场工具装配的模块），会变的（`date`、task 附注、动态上下文）走 `agent/context-block.ts` 前置到 user turn（该文件 323 行明写这条判据）；模式指令：静态指引（`PLAN_PROMPT`）随 `enter/exit_plan_mode` 装配时进 system（会话内不变），**会变的模式状态不进**——`plan/mode` 是 fold 自有字段（`session/fold.ts`），进模式后的提醒由 `session/scheduler/steps/plan-guard.ts` 的 nudge 文案走消息通道。按 P1 族惯例保持未勾
- [ ] **P1-36 工具定义字节稳定（动态文案只出现在 tool result）** —— 工具定义里嵌动态文案会击穿前缀缓存（E§1.2(`tools/galaxy.ts`)） —— 注（2026-10-21）：**取证后不加静态闸**。78 个真实会话 / 1090 条 assistant / 2.6 亿 prompt token 实测：稳态命中率 **99.0%**，`prompt/cache-break` 6 条**全是 `history-rewritten`**（压缩改写历史头，不是缺陷），`tool-schema`/`system`/`tools`/`model` **0 次**；单会话 469 轮仍 99.7%。运行时归因（`fingerprintPrompt` 拆 `descriptionHash:parametersHash`、能点名哪个工具哪一半变了）**已在跑**，静态闸能提供的信息严格弱于它；工具描述里的插值全是常量（`${TASK_LIST}` 这类），唯二按配置切的是 `memory.ts` 的 scope enum（能力位，会话内稳定）。重估条件见 `spec/llm-transport.md` 的「P1-36 取证后不加静态闸」演进节。**同日第二批推翻了自己**：那条结论的依据「静态闸只能扫字面量、抓不到 `process.cwd()`」是**判断失误**——静态闸走 TS AST，`${process.cwd()}` 的表达式部分就是 `PropertyAccess`，正中禁用名。于是改成**第 14 道闸** `scripts/check-tool-definitions.ts`（`check:tool-defs`）：真扫 `packages/core/src/agent/tools` 的 **131 个** `description` 节点（工具级 + 参数级）零违规；禁用表 `process`/`Date`/`performance`/`Math`/`crypto`/`os`/`globalThis`/`import` + 裸 `homedir`/`tmpdir`/`cwd`/`randomUUID`；**只认语法不认字面量**（字符串/注释里提到 `process.cwd()` 不算——那是讲知识不是掺量）；命中在 `PropertyAccessExpression` 父节点认一次就停（否则 `process.cwd()` 会报两条同一原因）；`MIN_描述节点 = 40` 作 P2（空扫不算通过，`exit 2`）。**过程中一次自我否决**：第一版写的不是闸而是判据（装配两次逐工具比对 definition），它**结构性恒绿**——`daluoTools` 是模块级单例，两次装配是同一批对象，改描述、`process.chdir` 都不红；已删，`tools-catalog.test.ts` 留注释说明「为什么不判在这里」。判据 9 条，**变异 3/3 真红**（含「不下钻模板插值」）。**如实记的收益口径**：250M token 真语料里工具面断裂 0 次 ⇒ 这道闸买的是**时点**（改坏的那行在 pre-commit 就红），不是命中率提升；`cache-break.ts` 的事后归因仍是更强的诊断面，两者互补。边界：只扫内置工具目录（插件工具另有一层），不看参数默认值。详见 `spec/tool-registry.md` 的「工具定义的字节稳定有了静态闸」+ `spec/llm-transport.md` 的节末「修订」。按 P1 族惯例保持未勾
- [ ] **P1-37 记忆分层/去重/混合检索（BM25+向量+RRF+定义级分块）** —— n-gram FTS 在中文/代码/语义召回上弱一档（E§2#14、E§1.2(`search/`)；F§2F27） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-37` 行的范围为准**：该行主张「记忆 n-gram 检索 + 去重」（`search/gram.ts`（bigram + 单字）+ `search/derived-index.ts`（FTS5）+ `memory/essence-gate.ts`）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-38 记忆「索引 + 主题文件」两层结构 + 注入硬预算** —— 单一记忆文件会随时间线性膨胀并被截断（H#1、H§2.2#2） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-38` 行的范围为准**：该行主张「记忆注入硬预算」（`agent/tools/memory.ts` 的 `MAX_RECALL_HITS`/`MAX_RECALL_CONTENT_CHARS` + 四类 `memoryType`）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-39 记忆提取走「完美 fork」复用主前缀缓存** —— 用结构换成本：长会话提取成本可显著下降（H#2、H§2.2#1） —— 注（2026-10-21）：**步一「成本可见」已落地；完美 fork 待账上算过再做**。取证先撞到更基础的一层：**这笔调用根本没有账** —— `extractMemories` 把所有历史 `messagesToText` 拍平成**一条** prompt（与主请求的 system+tools+往返完全不同的前缀 ⇒ 结构上**必然 0 命中**），而 `memory/extract` 事件此前**没有 usage**，`daluo usage` 又只消费 `message/assistant.usage` ⇒ 唯一账单出口系统性少算每次提取（现场量级：本仓 78 会话里 **68 次**提取）。修法：`ExtractOutcome { memories, usage?, model? }`（账与产物绑在同一个返回值上，调用方无法「忘了记」）、事件加可选 `usage`/`model`（provider 未回则不写、不伪造 `{0,0}`）、新原语 `sumSideCalls`（**旁路口径，绝不并进 `sumUsage`**——`requests` 是命中率与「平均每轮」的分母）、`daluo usage` 读侧真消费（没有旁路调用整行不出现）。判据 6 条、**变异 5/5 真红**（含「`sumUsage` 也认 `memory/extract` ⇒ 对话合计红」这条分口径判据）。**完美 fork 没做**：要把主请求的 system+tools+messages 前缀带到 turn 边界，而现在 `chatMessages` 是 `request-step` 的局部量 ⇒ 得先给 `stepCtx` 暴露 `lastRequest`；收益依赖先有账。重估条件：`daluo usage` 的「旁路」行显示提取 token 占比 ≥10%。详见 `spec/a4-memory.md` 的「提取那次调用的账」演进节。按 P1 族惯例保持未勾
- [ ] **P1-40 记忆写入安全区 + 越界拒绝回灌** —— 「拒绝但不崩、把理由喂回模型继续」（H#3、H§2.2#3） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-40` 行的范围为准**：该行主张「记忆写入安全区」（`memory/essence-gate.ts` 的 `transferableTo`（LLM 不可用 fail-closed）+ `memory/scrub.ts`）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-41 记忆的负面清单与反直觉追问** —— 防「可从代码/历史推导的信息」污染记忆库（H#8） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-41` 行的范围为准**：该行主张「记忆负面清单」（`agent/auto-memory.ts` 的 prompt 显式点名「事件性描述 / 这次改了什么 → reject」）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-42 检索结果结构化回指（citation 块）** —— 检索结果无法回指来源，无法判可信（F§2F28） —— 注（2026-10-21）：**前提一半不成立，真缺口是「时间不显示」**。取证：`renderHits` 早就是 `[role] basename#seq — snippet`（工具描述写明 `file#seq` 可用 `--resume` 回指）、`snippetOf` 有 `…` 截断标记、召回面 `G4-13` 已在；`file` 用 basename 但 `searchSessions` 是**单目录**检索 ⇒ 同名歧义不成立。真缺陷：`SessionSearchHit` 带 `ts` 但渲染时丢掉 ⇒「九月的结论」和「昨天的结论」输出上逐字无法区分，而「这条是否已过期」正是可信判断的主项（与 P1-46「排序不做时间衰减」配成一对：不惩罚旧命中，就得把新旧**显示**出来）。修法：每行加 `@` + ISO 截到分钟（`T`→空格），非 ISO 形状原样透出。判据 3 条 + 变异 2/2 真红。**「结构化 citation 块」刻意不做**：消费方是模型文本，`file#seq` 已能回指，改 JSON 只多烧 token 而无读者。重估条件：出现第二个消费方（TUI 可点引用 / server 结构化回给前端）。详见 `spec/session-search.md` 的「命中行的时间可见」演进节。按 P1 族惯例保持未勾
- [ ] **P1-43 记忆/资源路径两段式逃逸防御（NFKC、前缀攻击、symlink）** —— 现在的路径防护不覆盖 NFKC 与 symlink 逃逸（F§2F29） —— 注（2026-10-21）：**symlink 已修；NFKC 无此面、前缀攻击早有判据**。取证（真 fs 探针：`mkdtemp` + `symlink`）：`isWithinDir` 的实现是「字符串判**内** ⇒ 直接 true」，realpath 只在字符串判**外**时兜底 ⇒ **界内软链指向界外**时字符串说在内、真身已在外 = 真逃逸（修复前 `true`，修复后 `false`）。这条洞其实早被发现过，但每次都在消费方各打一道补丁（`server/src/events.ts` 的 `resolveSessionFile`、`server/src/files.ts` 的 `resolveWorkspacePath`），而 core 的**路径门**（policy 的 read/write 判定）与 **bash 逃逸门**（`inspectBashEscape`）没有 ⇒ `read_file` 读 `root/link/x`、bash `cat link` 在 workspace 档下不问。修法：`isWithinDir` 改成**真身优先**（两侧都取得到 realpath 就以真身判定，取不到才退回字符串；`canonicalize` 保留「不存在尾段接回」⇒ 写新文件照样判），三处消费面同源。连带：`static.ts` 的 HTTP 码显式分档（`..` 已在 URL 门拒，剩下判外的就是界内软链 ⇒ 报 **404「没有这个文件」**，不泄露那里有个指向外面的软链，不是 400）；`events` 那条判据的文案正则从「会话目录之外|符号链接」放宽到含「越界」（行为不变：仍拒，只是本体先拦）。判据 1 条真 fs + 变异 1/1 真红，既有 43 条全绿（含 macOS `/var`↔`/private/var` 与 `/a/bc` 前缀坑）。**代价**：每路径判定多两次 `realpathSync`（OS 缓存后微秒级）；**潜在摩擦**：工作区里有指向界外的软链（monorepo 跨仓、全局 store 的 `node_modules`）在 workspace / read-only 档会 ask（danger-full 不变）。**NFKC 不做**：本仓没有对**路径**做 NFKC 归一的地方（NFKC 只在 `net/sanitize.ts` 做**内容**清洗），而文件系统按字节匹配、归一后再判会指向不同文件 ⇒ 上游那条攻击的前提（判前先 NFKC）在本仓不存在。**前缀攻击**：`withinByString` 用 `path.relative`，`/a/bc` 不在 `/a/b` 里的判据早就在。重估条件：出现「合法跨链读取被反复问」的现场 ⇒ 登记进只读可及根（`allowedRoots`），不放宽判定；或有人新增「路径归一化」时重看 NFKC。详见 `spec/policy.md` 的「路径判定按真身」演进节。按 P1 族惯例保持未勾
- [ ] **P1-44 派生索引的物理形态（每进程一份、由启动器拥有、可丢弃）** —— spec 已有同向约束，缺物理形态（F§2F30；D§8） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-44` 行：`search/derived-index.ts` 的 `application_id DLS1` + `SCHEMA_VERSION` + 落 `.daluo/index/`）；按 P1 族惯例保持未勾
- [ ] **P1-45 召回面如实回显（filesScanned / 扫描面缩小提示）** —— 现在静默把召回面砍到最近 50 会话（D§8.1/8.2） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-45` 行：`agent/tools/session-search.ts` 的「只扫了最近 N 个 / 共 M 个」+ `session/search.ts`）；按 P1 族惯例保持未勾
- [ ] **P1-46 检索排序的 IDF 与时间衰减** —— 纯词元计数会让高频噪音盖住关键命中（D§8.3） —— 注（2026-10-21）：**取证后不做**。真实语料（79 会话 / 361 条文档）上跑 5 个真 query，前提**未复现**；且 `scoreText` 的「每 term 只计一次」本身就不产生长文档偏置。IDF 与「索引只换召回、不改排序」的硬契约冲突（两条路径语料不同 ⇒ df 不同 ⇒ `search-index.test.ts:76` 的 `toEqual` 红），要做必须先把 df 统计纳入索引并全库同源；时间衰减**不该做**（主用例是「找很久以前那次决定」，衰减正是要惩罚的那类）。重估触发条件见 `spec/session-search.md` 的「P1-46 取证后不做」演进节。**同日第二批：真写了一版 IDF 又撤回**，两条结论分开记 —— ①**契约障碍已解**：上一轮说「要改索引 schema 才能让两条路径的 df 同源」不必要，df/N 只要在「至少命中一个词的**候选集**」上算，两条召回路径就是同一批分母，`search-index.test.ts` 的 `toEqual` 实测仍是绿（16 tests）；②**动机仍不成立，且这轮拿到了反例**：真语料（78 会话 / 361 文档）里 query「缓存 断点」的第一名是只含「断点」（df=1）的那条，内容是 `Record<nodeId, nodeId[]>` 那段 —— **调试断点**，与缓存断点同形不同义；中文按 bigram/substring 匹配，「罕见」不等于「相关」，IDF 的教科书前提只成立一半。另 `子代理 看门狗`/`面板 状态栏` 的罕见词在检索面 df=0（`tool/result` 不进检索），说明问题常在检索面不在公式。**决定维持不做**（原实现一字未动，本轮写的实现已撤回，不留半成品）；新增重估条件：要动排序，先得有一个能判断「罕见词命中是否相关」的标注方法，否则只是把一种噪声换成另一种。按 P1 族惯例保持未勾
- [ ] **P1-47 FTS 查询构造的完整取舍（OR-join 等）** —— AND-join 会把多词查询归零（F§2F27、F§3#13） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-47` 行：`search/derived-index.ts` 的 `exprs.join(' OR ')`（与 `scoreDocs` 口径一致））；按 P1 族惯例保持未勾
- [ ] **P1-48 workflow 数据管道（上游 result 注入下游）** —— 「DAG 编排」现在退化成并行扇出 + 失败传播（D§11.1） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-48` 行：`agent/workflow/orchestrator.ts` 的 `ctx.upstream`（按声明依赖顺序））；按 P1 族惯例保持未勾
- [ ] **P1-49 workflow per-node 重试/跳过/journal 缓存/精确 resume** —— 中断后只能全部重跑（F§2E24；H#17、H§4#4） —— 注（2026-10-21）：**取证后不做**。本仓自己的 78 个会话 / 1255 次工具调用里 `workflow` **0 次**（`workflow/start` 事件 0 条；而 `enableWorkflow: true` 在五个入口都开着、工具也真在描述面里 —— 不是没装配），《编排簇五条》给 `G5-19` 定的触发条件「一次编排跑一半崩了、重跑要把已完成的再烧一遍」**至今为零**。修法上还有方向性风险：自动复用旧 node 产出会在工作区已变时静默返回陈旧结论（本仓最忌讳），所以只能做显式 opt-in 的 `resumeFrom`，而没人走的路不值得先修。**per-node 重试**同理不做：现在失败会级联 skipped 并把原因回给模型，由模型决定重派/改计划，比自动重试更诚实。重估条件见 `spec/workflow.md` 的「编排的真实使用面」演进节。按 P1 族惯例保持未勾
- [ ] **P1-50 编排预算闸与并发闸作为一等参数（含 council）** —— council 一次 = N 席 × 多轮 LLM，无预算上限（H#19；D§14.4） —— 注（2026-10-21）：**议会半边已落，编排（workflow）半边维持不做**。取证：`seats` 是**模型自填**入参，每席 = 一次完整 LLM 会话，此前无任何上限 ⇒ 模型一处入参就能扇出 N 席全并发（预算闸交给了被审对象）。修法：`TeamService.seatCapacity()` 作**单一来源**（缺省 `councilSeats = 8`）+ `agent/council/limits.ts` 的 `resolveCouncilSeats` 超限 fail loud（**不截断**——截断会悄悄削弱评审）+ 闸在**扇出之前**（超限时 0 会话启动）。**动手时撞到真问题**：第一版上限写成常量 9，第 9 席被 team 配额（8）在 spawn 层拒 ⇒ 模型看到的是「法定人数不足」而不是「席位过多」，正是「两处各定一个数必然漂」的现场。**并发闸 = 席位数上限本身，不另加池**：全并行扇出是有判据钉住的设计（5 席 ≠ 5 倍墙钟），加池等于拿没量过的收益换量得到的代价；重估条件=真出现「上限档打爆端点」的实测。顺带修 description「默认 5 席」→ 3 席（文档漂移）。判据 2 条 + **变异 3/3 真红**（另有一条计时判据被我自己删掉：满负载下峰值 3 vs 8 会飘，全并行改由既有 5 席确定性屏障判据钉住）。**workflow 侧不做**：`P1-49` 的取证已量到本仓 workflow 使用为零（0 次 `workflow/start`），给它造预算闸就是给没人走的路修路灯；重估条件同 `P1-49`。详见 `spec/council.md` 的「席位数上限」演进节。**2026-10-23 复核对账**：「council 级聚合预算」（N 席 × 多轮的总上限，roadmap 缺口列剩下的那一件）**判不做** —— 量了它的唯一消费方：85 份真日志里 `convene_council` **真调用 0 次**（44 份字面命中**全部落在 `prompt/system`** 的工具定义文本里，按事件 `type` 归类即可复算）；且每席已在 `memberBudget` 之下 ⇒ 最坏花费 = N × 单席上限，是装配期就算得出的数，再压一层只会把「某一席超预算」改写成「议会中途停」（裁决要法定人数，中途停等于白烧前面几席）。重估 = 出现真议会调用（`prompt/system` 之外的事件）且被嫌贵/慢 ⇒ 先看 `maxRounds: 1`。理由与重估条件在 `spec/budget.md` 的 2026-10-23 节
- [ ] **P1-51 子代理嵌套/并发/上下文传播/会话续跑可配** —— 深度硬编码 1、无并发上限、无 fork_turns、无续跑（C§1.5、C§3.5；G#29） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-51` 行的范围为准**：该行主张「子代理并发可配 + 续跑」（`agent/async-agent.ts` 的 `maxConcurrent` + `SubagentLimitError` + `tools/agent-message.ts`）；其余子项按未做对待；**确证缺**：嵌套深度仍硬编码（`maxDepth` 全仓零命中）；按 P1 族惯例保持未勾
- [ ] **P1-52 子代理结果回传契约（degraded 信封 + rawPreview + 结构化输出用工具调用）** —— 「上一阶段输出格式不对」现在会让下游全崩（H#13、H#18） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-52` 行的范围为准**：该行主张「子代理回传契约」（`agent/run-output.ts` 的 `RunOutput` 契约 + `team/service.ts` 的失败归一 + council 三类失败分开列）；其余子项按未做对待；**确证缺**：`rawPreview` 全仓零命中 ⇒ degraded 信封里的 rawPreview 那半没有；按 P1 族惯例保持未勾
- [ ] **P1-53 阶段间契约（单一 schema 源 + 每角色契约 + 三层降级解析）** —— 角色契约散落且解析无降级（H#13、H§2.3#4） —— 注（2026-10-21）：**「解析无降级」是错的，真缺陷是「同一段解析仓里有两份答案」**。取证：`council/tools.ts` 手抄了一份「剥围栏 + 试两个候选」，而 `llm/structured.ts` 头注明写自己是「仓里唯一实现」——两份鲁棒性**不一样**（模型写「```json {…}``` + 后置解释」时 council 那份解得出、共用实现解不出），**且差的那份正是安全闸在用的**（guardian 解不出 ⇒ 降级 review 多问人；auto-memory 解不出 ⇒ 记忆白丢）。修法：`parseStructured` 加显式**候选档位**（`缺省 仅整段` = 与改动前逐字等价；`含围栏` 给 council 席位），两档按**角色风险面**分——安全闸不开宽档的理由有具体 fail-open 路径（guardian 的 prompt 自带格式示例，模型复述示例时「从正文取第一段 JSON」会取到示例里的 approve）。**「全文最外层 JSON」那一档取证后不做**（同上 fail-open；且「围栏都不用」的真实失败样例没见到）。另一半是 `结构化角色登记`（角色/文件/契约符号/候选档位/**失败策略**四行）+ 第 15 道闸 `check:structured` 四条判定（调用点必须登记 / 契约符号真在文件里 / **档位声明与代码一致** / 无第二份手抄），**变异 3/3 真红**。按 P1 族惯例保持未勾。详见 `spec/llm-structured.md` 的演进节
- [ ] **P1-54 工具调用级 guard（角色白名单 + 入参校验 + 规则链）** —— 现在权限是三档粗粒度，无法表达「同工具参数违规就拦」（H#14） —— 注（2026-10-21）：**三件都已在，缺的是表达力（归 P1-04）**。①入参校验：`tool-dispatch` 执行段 innermost `parametersToZod(tool.parameters).safeParse`，不合规直接回「参数校验失败：<issues>」（与「改写输入」那条复用同一实现，不抄第二套）；②角色白名单：`SubagentRole.tools` 装配期解析，白名单里有目录外的名字**直接抛**，且模型**只能按名选角色**（R9 正是为「模型自述只要只读工具」这个洞立的，判据钉「删掉 `restrict` ⇒ 白名单外工具全冒出来」）；③规则链：`permission.rules` 的 `{action, tool, prefix?}`，两条硬纪律=**deny 优先**（严者胜，非 first-match）+ **判不准就不命中**（分词歧义/多段命令/多路径只覆盖一半 ⇒ 当没命中），挂在 `policy.ts` 的 `问()` 收口上、撬不动任何 `deny`。真缺的「同工具参数中缀/正则匹配」属表达力问题，要先回答「怎么可解释、怎么自证会红」⇒ 归 P1-04。详见 `spec/subagent-roles.md` 的「工具调用级 guard 三件都已在」演进节
- [ ] **P1-55 确定性 host 校验 + LLM 兜底 + 重校验闭环** —— 纯逻辑抓硬矛盾零成本零幻觉，比全交 LLM 便宜一个数量级（H#15、H§2.3#2） —— 注（2026-10-21）：**机械那半已足，LLM 兜底不做**。机械侧已有三件（证据门/波间门/复现门）+ 假绿模式表；而「LLM 兜底」其实**已经在产品里**，只是挂在另一条路上：`verify_work` 是独立验证子代理（独立 session、只读+shell、绝不默认通过），真实用了 **32 次**。机械门判红的现场统计：`subagent/report` 里唯一带机械前缀的是 `__subagent_error__: LLM request timeout`（超时，不是门的裁决），`__evidence_missing__`/`__verify_not_reproduced__` 作为**事件载荷**出现 **0 次** ⇒ 没有可观测的误红样本，兜底没有要兜的东西。方向上：LLM 兜底的收益是救误红、代价是把确定性判定变成可被说服的判定，误红为零时是纯代价。重估条件见 `spec/workflow.md` 的「编排的真实使用面」演进节。按 P1 族惯例保持未勾
- [ ] **P1-56 单轮 Arbiter 作为便宜裁定点** —— council 是多轮讨论，缺便宜可预测的单轮裁定（H#16） —— 注（2026-10-23）：**判不做**（`spec/council.md` 的 `G5-28` + 本次复核节）。①**形态已在**：单轮档是现成旋钮 —— `convene_council`/`council_reconvene` 的 `maxRounds`（缺省 2，可传 1）、`council_compile_plan` **缺省就是 1**；「不与真 pass 混淆」这半逐字对上（`SeatFailureKind` 闭集 + 法定人数 ⌈2/3⌉ + 裁决落盘）。②**量了触发条件**：本仓 86 份会话日志 / 4137 事件 / **1377 次工具调用**里，**团队模式开着**（工具面含 `convene_council`）的 **44 份**会话共 **1118** 次调用，议会 **0** 次、`subagent` 1 次、`workflow` 0 次 ⇒「议会太贵」没有现场（贵的东西没人用过，再造便宜替代品没有可替代对象）。**重估**：(a) 议会真被用起来且被嫌慢/贵 ⇒ 走 `maxRounds: 1` 单轮档（并把「单轮档裁决为何仍可信」写进裁决文案）；(b) 出现「没有 team 也要第二意见」的现场 ⇒ 先看 `subagent` 够不够。③**一条未证实的观察**（不据此动手）：44 份团队模式会话里议会 0 次 —— 可能是「不需要」，也可能是「模型选不中」（工具描述没写清何时开议会）；要分开得做对照实验，拿到证据前不改描述。按 P1 族惯例保持未勾
- [ ] **P1-57 Agent Team durable roster / task board / mailbox 事件面** —— roster 与结果现在是进程内状态（F§2E23） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-57` 行：`team/service.ts` 三件套全经 `log.append` 落事件、从 `log.state.team` 读回投影）；按 P1 族惯例保持未勾
- [ ] **P1-58 council 席位失败补偿、裁决闭环、席位/权重可配** —— 失败席位只记档；闭环只到「编译成 team task」（D§14.1/14.2/14.3） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-58` 行的范围为准**：该行主张「council 席位失败补偿」（`council/tools.ts` 三类失败可区分 + 法定人数按有效人次 + 单席重试一次 + `council_reconvene`）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-59 ask 全生命周期（超时默认答案、替换旧 pending 先 deny、定时清理）** —— 澄清卡现在会永久挂起或语义冲突（I#44） —— 注（2026-10-22）：**三件都落地了**。①超时默认答案早就有（`DEFAULT_ASK_TIMEOUT_MS = 5min` → 按拒绝收尾留 `reason:'timeout'`）；②「定时清理」的真正缺口是 **`expiresAt` 是个没人读的字段**——超时只靠进程内 `setTimeout`，进程一死（Ctrl+C/崩溃）`ask/answered` 从未写下，探针实测重开日志后那条待应答项**永久**留着 ⇒ 侧栏永远闪「在等你拍板」，点开答它只回 409（那个 run 早没了）。修法读写分开：读侧 `liveAsks`（纯函数，过期不算「在等」，`server.ts` 的 `waiting` 改用它）+ 写侧 `closeStaleAsks`（把过期项按 `deny` + **新档 `reason:'abandoned'`** 落进日志，幂等；**收在 `recovery.ts` 的 `closeInterruptedTurn` 里**——悬空 tool-call 与过期询问是同一类遗留，且要放在那个函数的早退之前）；③「替换旧 pending 先 deny」即写侧那条（只对**已过期**的动手——未过期的可能真有活进程在等）。三条边界刻意留着：未过期不动 / `expiresAt` 缺失不动（旧事件不替它发明截止）/ 坏值当未知也不动。判据 core 7 + server 1，**变异 4/4 真红**（读侧不过滤 3 红、写侧误杀 4 红、runner 不接线 1 红、`reason` 写成 timeout 2 红）。**取证后不做**：TUI 的 `PromptBridge` 超时（已按队列依次摆出、不打架；人在跟前，把「正在想」超时成拒绝更糟）。详见 `spec/ask-channel.md` 的「演进（P1-59）」节。按 P1 族惯例保持未勾
- [ ] **P1-60 并发执行器聚合抛错 + 启动错峰 + 优雅 drain** —— 立即抛会丢掉在途昂贵调用的结果（I#40） —— 注（2026-10-21）：**取证后不需要 drain**。原本担心「一个 worker 抛错 ⇒ 其余 worker 的拒绝变成 unhandled rejection ⇒ 按 Node 默认策略崩进程」—— 实测**不成立**：`Promise.all` 给**每一个**传入的 promise 都挂了处理器，第一个 reject 之后其余的仍被它接住。剩下的只是「其余错误被静默丢弃」的信息损失，而 `executeCall` 把工具错误转成 error result 落日志（不抛），实践中「多个 worker 同时抛」走不到。「启动错峰」也没做：并发上限 10、每个工具启动是微秒级，没有可观测的启动风暴。判据改成**阳性对照**（`tool-dispatch-limits.test.ts`：确实让 4 个 worker 同时抛，断言进程级零 unhandled），将来谁把 `Promise.all` 换成 `race` 或手工 `.then` 会红。按 P1 族惯例保持未勾
- [ ] **P1-61 会话 fork/branch 产品面与分支摘要** —— fork 已有，但回退会丢上下文（H#29；C§1.4） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-61` 行：`session/branch-summary.ts`（确定性渲染 + 省略如实标注）+ `session/tree.ts` + `session/revert.ts`）；按 P1 族惯例保持未勾
- [ ] **P1-62 会话树/工作区体系/来源徽标/排序稳定性** —— 会话列表会随活跃时间上下跳（A§6.4） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-62` 行的范围为准**：该行主张「会话树」（`session/tree.ts`（`forkedFrom` 派生、坏日志成环降级为根并标 `cycle`））；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-63 resume 一致性自检 + 跨项目/跨 worktree resume** —— 链被截断时无法察觉（G#25、G#26） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-63` 行的范围为准**：该行主张「resume 跨项目/跨 worktree」（`cli/src/resume.ts`（本地 → 同仓 worktree 直接续 → 别的项目给 `cd` 指路））；其余子项按未做对待；表行只主张「跨项目 / 跨 worktree 的指路」⇒「链被截断时无法察觉」的**一致性自检没做**；按 P1 族惯例保持未勾
- [ ] **P1-64 SQLite 事件序列索引与 JSONL 双轨（热路径查询）** —— fold 是全量重放，会话多时恢复变慢（G#28） —— 注（2026-10-23）：**实测驳回，不做**（roadmap「部分实现」列它的意思：FTS5 派生索引已有，缺的是「事件**序列**索引」；实测数据与重估条件在 roadmap 的「实测驳回」节，结论是恢复成本不在这里）；按 P1 族惯例保持未勾
- [ ] **P1-65 增量投影缝与 watermark 缓存** —— 全量重放是恢复成本的主要来源（F§2A3） —— 注（2026-10-23）：**实测驳回，不做**（`event-log.ts` 的 `foldEvent` + `shared-snapshot.ts` 的结构共享 + 单调 revision 已有；缺的「fold 侧 watermark 持久缓存」实测不需要，见 roadmap 的「实测驳回」节）；按 P1 族惯例保持未勾
- [ ] **P1-66 文件变更订阅驱动的 UI 增量与工作区导出** —— 无推送通道，前端只能轮询；导出会悄悄少东西（I#25、I#26） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-66` 行的范围为准**：该行主张「文件变更订阅驱动 UI」（`workspace/watch.ts`（一根一监听扇出多订阅者、各自 seq 游标+静默窗）+ `server/src/ui/page.js` 的 `/watch` SSE）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-67 沙箱拒绝的归因与自愈链** —— 现在只把裸跑写进 ask 文案，没有申请授权与白名单反灌（E§3#16、E§1.2） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-67` 行的范围为准**：该行主张「沙箱拒绝归因」（`agent/tools/sandbox.ts` 的 `看着像沙箱拒绝`（EPERM / sandbox-exec / bwrap 三类）+ `bash.ts` 消费）；其余子项按未做对待；表行只主张「看着像沙箱拒绝」的**归因** ⇒「申请授权与白名单反灌」那条**自愈链没做**；按 P1 族惯例保持未勾
- [ ] **P1-68 沙箱失败规则的表达力（退出码门控 + 整行精确排除 + 致命签名）** —— 现在无法表达「Landlock 失败必须是退出码 125」（F§2D18、F§3#5） —— 注（2026-10-21）：**已在（形态不同），规则表不做**。三样本仓拆在两处：①**退出码门控** = 探针自己定义判负码（`probeUnshare` 的 `UNSHARE_FENCE_FAILED = 4` 表示「栅栏没立起来（写 `/usr` 居然成功）」，与「进程起不来」分开；各 `probe*` 以 `status === 0` 整体门控）；②**整行精确排除 + 致命签名** = `isProcMountFailure(stderr)` 要求**两个正则同时命中**（proc 挂载原文 × errno 措辞），且分类**故意收窄**——不命中就 fail-closed，不许把任何 4xx/挂载错读成「proc 的锅」然后悄悄降级（判据带三条阴性：workspace bind 失败、缺 errno 措辞、随机错误都必须 `false`）；③**「Landlock 必须是 125」不适用**：本仓不调外部 landlock 工具（Linux 是 `bwrap`/`unshare`、macOS 是 `sandbox-exec`），探针**真跑一次生产 profile 形状的产物**再看退出码 / `test -d /proc/self`，没有「别人的退出码约定」要记。沙箱**不可用**的分类仍是结构性的（`sandbox-unavailable` / spawn 失败 / 命令自身非零），不是逐行排除 —— 那套依赖措辞，漏判的代价是把真失败读成通过（`G6-07` 已裁）。**不做**：把三样统一成可配置规则表（规则表更难被证伪，而真跑探针 + 计数/退出码可复现）。重估条件：出现「某个外部工具的失败只能靠签名判、而我们又必须调它」的实例 ⇒ 按**那一个工具**加适配层，每条签名配一条反例。详见 `spec/sandbox.md` 的「沙箱失败规则的表达力」演进节。按 P1 族惯例保持未勾
- [ ] **P1-69 沙箱策略分层与网络单独成策略** —— 现在 profile 是一整块（G#23） —— 注（2026-10-23）：**两问都裁清**（`spec/sandbox.md` 的 2026-10-23 节，用上游同一处代码当尺子）。①**「分层」已经在**：策略是结构化对象 `SandboxOptions { readOnly, readOnlyRoots, inner, proc }`，profile 是**编译产物**（SBPL 文本 / bwrap 参数计划）—— 与 codex 的 `enum SandboxPolicy { ReadOnly{network_access} / WorkspaceWrite{writable_roots,…} }` → `seatbelt.rs`/`bwrap.rs` 同形；`readOnlyRoots` 与 `WritableRoot.read_only_subpaths` 是同一件事的两种写法。**不拆「可组合的多层」**：SBPL 是**后写覆盖**（allow workspace 必须写在 deny 之后，反了则 /Users 下工作区写全被拒，有实测），把有顺序的规则表拆层再拼回来是把顺序语义藏进拼装顺序 —— 更难被证伪，且没有任何配置面按层暴露（没有消费方）。②**「网络独立成策略对象」不做**：上游也**没有** —— `network_access: bool` / `NetworkAccess{Restricted,Enabled}` 只是 policy **里的一个字段**；真正独立成篇的是域名白名单/代理（`G6-10`/`G6-11`/`G6-13`，已判不做并带触发条件）。本仓唯一真差的是 `network_access` 那个字段（两个档都硬写禁网）；要不要开是**产品决定**，随 `G6-13` 的触发条件（真出现要按域名给出网）一起做，在那之前加一个恒 false 的旋钮等于铺壳。按 P1 族惯例保持未勾
- [ ] **P1-70 hook 行为面与执行策略（可改写入参/阻止/追加上下文；failureMode/重试/并发/队列）** —— 无外部 hook 即无生态（与 P0-20 同源，此处为质量细节）（G#36；C§7.9、C§10.13、C§11.7） —— 注（2026-10-23）：**v1 已落地**（`spec/external-hooks.md`）。`hooks/external.ts`：`PreToolUse` / `PostToolUse` 两个事件、真 spawn `/bin/sh -c`、stdin JSON、`exit 2` = block、超时 `SIGKILL`、stdout 上限 1MB、`hooks.commands` **只留用户级**（一条写进仓库的 hook = 执行任意命令，不进项目白名单）；`dispatchPreExecute` 改 async（外部 hook → waterfall，`updated_input` **仍过 policy**，`decision: allow` 不作为放行）。判据 21 条、**变异 3/3 真红**。**仍缺**：其余五个事件（SessionStart / UserPromptSubmit / Stop / SubagentStop / PreCompact）与异步 hook（`{async:true}` + watchPaths），重估条件写在该 spec；按 P1 族惯例保持未勾
- [ ] **P1-71 企业级集中配置与组织策略层、审计日志** —— 无组织级策略与审计（C§10.21） —— 注（2026-10-23）：**两半都判不做**（既有裁定 `spec/policy.md` 的 `G6-75`/`G6-36` + 本次复核节）。①**组织层**：上游形态不是「多读一个设置文件」而是**分发渠道**（macOS managed preferences 只认 `/Library/Managed Preferences/`、Windows `HKLM\...\Policies` 注册表、Linux `/etc/.../managed-settings.json`，加远端与 drop-in，`first-source-wins`；`mdm/settings.ts` 316 行 + `pluginOnlyPolicy.ts` 锁面）——代码是小头，大头是产品决策（谁签、怎么验、冲突以谁为准、怎么让用户看见「设置被压了」）。②**审计出口**：事实链**已全在**（`ask/requested` 带风险档与来源、`ask/answered` 选了哪个按钮、`POLICY_DENY_CODE` 结构化拒绝码、账本 `at`+`source`+`history`、`daluo auth ls` 时刻+来源、`daluo log --export` 字节级含行级校验和），缺的只是「跨会话按安全相关性**过滤**」这一层（`daluo log` 只看单会话尾部、无类型过滤；账本 `history` 只渲染最后一条）。**量了真实使用面**：86 份会话日志 / 4137 事件里 `ask/requested` 仅 **3** 条，`~/.config/daluo/settings.json` 里账本条目 **0** 条 ⇒ 现在没人回看安全决定（同 `P0-21` 的口径：可观测性已在事件日志里，别开第二个真相源）。**重估条件**：组织层 = 真出现「公司统一限制、个人不许放宽」⇒ 先定来源/签名/校验/冲突优先级；审计 = 真出现跨会话回看安全的现场（事故复盘 / 合规报告）或账本开始有真实条目 ⇒ 第一步给 `daluo log` 加**过滤**（用 `isDeniedToolResult`/`POLICY_DENY_CODE` 判，不新开存储）+ 渲染账本 `history`。按 P1 族惯例保持未勾
- [ ] **P1-72 TUI 产品面（滚动回溯/鼠标/分页/插件化 sidebar/keybind/theme）** —— 剩余：插件化 sidebar 与可配 keybind（D§18.2；F§2H34；E§1.2(tui/)） —— 注（2026-10-21）：**条目正文的两条事实已过时，五项已落，剩两项取证后不做**。「视口硬编码 40 行」**不成立**（`app.ts` 是 `stdout.rows ?? 24` 且订阅 resize，刀79）；「无回溯无鼠标」也不成立（刀1 滚动/整页/半页/吸底；刀49 的 `mouse.ts` 是滚轮协议解析的唯一一处，`1000h`+`1006h` + SGR，`tui-mouse.test.ts` 钉纯函数）。已落五项：滚动回溯（刀1）、鼠标滚轮（刀49）、分页与帧调度（刀6/刀79）、theme（刀19，`/theme` 三档落 `ui.theme`）、keybind 的 vim 两档（刀24，落 `ui.vim`）。**不做**：①**插件化 sidebar** —— 没有「谁来写这个插件」的消费方，本仓等价物（`/` 面板、`@` 补全）**自带数据源**，插件化只多一层装配与生命周期，而收益（换布局）在纯终端里看不到；重估 = 出现第三方要放自己面板的甲方。②**可配 keybind 整张表** —— 现有键位按平台/终端习惯取（先例：粘贴走 `Cmd+V`），**没有键位冲突现场**（用户没报过某键被输入法/终端抢）；暴露可配表等于把解释成本转给用户，还要为每个键写「配错怎么办」；重估 = 用户报出具体冲突，那时按**那一个键**做，不开整张表。详见 `spec/tui.md` 的「产品面清单的现状核对」演进节。按 P1 族惯例保持未勾
- [ ] **P1-73 桌面端机制面（多会话标签/内嵌终端/Cockpit/SideChat/Rewind/GoalBar/语音/系统集成）** —— 桌面是机制密度最高的一页，daluo 只有 TUI + server（A§7.4）
- [ ] **P1-74 IDE/SDK 嵌入形态（ACP/契约层/SDK 工厂/内存 session/传输抽象）** —— 内核不感知 UI 是同时养多端的唯一路径（G#37；H#27/28；F§2H37）；注（2026-10-08）：其中 **SDK 工厂 / 内存 session**（`G9-14`，`7c399f1`）与 **传输抽象分层**（`G9-15`，`11d839b`）**两件已落**（`spec/embedding-sdk.md` / `spec/framed-transport.md`），余 ACP / 契约层未动 —— 本条按 **P1 族惯例不勾选**，只加注记
- [ ] **P1-75 非交互输出工程化（NDJSON 卫生守卫、失败不输出半成品 JSON、退出码规范、程序化凭据）** —— CI 可预测性的基础（G#35、G§3#8；C§5.8、C§4.8、C§6.8、C§9.8） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-75` 行的范围为准**：该行主张「非交互输出工程化」（`cli/src/stdout-guard.ts`（NDJSON 守卫）+ `cli/src/output.ts` + `cli/src/exit-codes.ts`）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-76 服务端队列语义（busy 入队 + queued 回显 + abort 两级 + forceStop 先落盘 + 落盘串行化 + 状态唯一写入口）** —— 纯本地就能吸收，直接加固 daluo 已有的 steps/abort/落盘（I#8/9/10/11/12、I§4#4/5） ⚠️**已复核剔除（见上）** —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-76` 行的范围为准**：该行主张「服务端队列语义」（`server/src/server.ts` 的 `placement: 'steering'\|'queued'` + 409 `busy` + `session/inbox.ts`）；其余子项按未做对待；表行只主张 `placement` / 409 `busy` / `inbox` 三件，`forceStop` 全仓零命中；按 P1 族惯例保持未勾
- [ ] **P1-77 就绪探针与状态恢复（startup-ready + 一次拉回 queue/current）** —— 「连上」不等于「能用」；重连后队列会丢（I#5、I#6） —— 注（2026-10-21）：**恢复那一半早已落；就绪探针取证后不做**。队列：`GET /queue` 从**日志 fold 态**现取 `pendingInputs`（跑着读活日志、没跑就 `EventLog.restore`）—— 状态唯一写入口就是事件日志，重连拉回不依赖任何内存影子。当前一轮：`/events` 与 `/watch` 都按 `Last-Event-ID`（或 `?since=`）**按 seq 续取**，够不着就**老实报 `gap`**（判据：`watch.test.ts` 的「旧游标 ⇒ 报 gap」），页面据此整块重取。**`/health` 的 `ready` 字段不做**：它无条件 `{ ok: true }` 是**存活**探针（`spec/b3-server.md` 第 17 行的定义），而 readiness 的真实消费者是容器编排 —— 本仓**没有部署工件**（无 Dockerfile / compose / k8s 清单），加 `ready`/`missing` 就是造一个没有读侧的死字段（`P1-39` 那一课的反面）。重估条件（可机械检索）：仓里出现 `Dockerfile`/`deploy/`/k8s 清单，或出现「进程活着但依赖没配好、探测方据此接了流量」的实例 ⇒ 那时加 `ready` 并**同一次**接线到部署 probe。详见 `spec/b3-server.md` 的「就绪探针与状态恢复」演进节。**2026-10-23 收口（页面侧那半边）**：上一轮核的是「服务端读得出真相」，这次核**页面会不会回去问** —— 逮到两处（都改在 `packages/server/src/ui/page.js`）：① 队列面板只在投递（`message/user` 带 `inboxId`）时重取，`inbox/edited|removed|requeued|queued` 不触发 ⇒ 别的标签页/设备撤掉的项一直挂着；② `/events` 的 `EventSource` 重连只补**事件**，而「此刻的队列/运行态」有独立入口 ⇒ 没有 `onopen` 回去问，跑着的回合也不接回 `/live`。落法：`queue-sync` 纯函数 `队列可能变了` + `render()` 入口单点重取；`es.onopen` 是**唯一**的「连上就拉回」入口（首连与重连同一条路，不给它加首连守卫：`loadQueue()` + `探运行态(name)`；探测收成一份实现）。判据 7 条（`packages/server/test/ui-queue-resync.test.ts`，含「词表与 `SessionEvent` 联合同源」）/ 变异 5/5 真红（另按源码预算惯例先省两轮后入账 +19 行，理由在 `scripts/source-budget.json`）；「startup-ready」那半仍判不做（无部署工件 ⇒ `ready` 没有读侧）。按 P1 族惯例保持未勾
- [ ] **P1-78 静态门体系（verify-*、完整度门、覆盖率/重复度门、文档新鲜度、源码预算棘轮）** —— daluo 有 check:erasable 等，但门数量与覆盖面差异大（F§2I41、F§1.3、E§4.1） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-78` 行的范围为准**：该行主张「静态门体系」（`package.json` 的 `check` 链（12 道）+ `check-source-budget.ts`（棘轮）+ `check-blind-spots.ts`）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-79 关键域补真闭环（guardian/council/computer-use/skills-fs/auto-memory/TUI/plan-mode）** —— 只有 mock 的域等于没有回归保护（D§20） —— 注（2026-10-21）：**「盘点结论」那半已落地**成机械闸（`scripts/check-real-paths.ts` + `real-path-registry.ts`，10 个关键域每个都必须表态：真跑证据 / 条件真跑 / 承认只能 mock 并写触发条件），按 P1 族惯例保持未勾。**逐域补测那半不在本条**：本仓的形态是先有闸（不许有域默默只有 mock），域覆盖靠各条 `G*` 的真跑用例推进
- [ ] **P1-80 事故复盘体例与决策记录（固定结构 + seq 证据 + 归档冻结）** —— daluo 有 spec 与 TODO，缺可查的失败叙事（F§2I40、F§3#12、F§4.1） —— 注（2026-10-13）：与 `G8-20`/`G10-11` 同源，已随本片落地（`spec/postmortem.md` + `postmortem/0001-*`）；按惯例（`P1-28` 同款）保持未勾、只写注记
- [ ] **P1-81 「闸必须自证能失败」与「规则必红过」** —— daluo 已有方向（规则必红过），需要变成机械要求（F§4.4#2、F§4.3#3） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-81` 行：`scripts/check-gates.ts`（G1 三向穷尽 / G2 逐闸真跑必红 + 正控必绿）+ `gate-registry.ts`）；按 P1 族惯例保持未勾
- [ ] **P1-82 「模型可见 ⟺ 已记录」的机械断言** —— 与 daluo 第一原则同源，但缺运行时断言（F§4.4#5） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-82` 行：`agent/request-invariant.ts`（独立 `restore` + 全量重放重建再比对，fail loud；opt-in `DALUO_INVARIANTS=1`））；按 P1 族惯例保持未勾
- [ ] **P1-83 CI 与提交闸的补偿** —— 唯一自动闸是本地 pre-commit（CI 撤销是用户决定）（D§20）
- [ ] **P1-84 全自动模式的硬边界与「无后端即如实告知」** —— 已把裸跑写进 ask 文案，但敏感文件/破坏性命令规则集偏薄（A§5.2；D§3.3） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-84` 行的范围为准**：该行主张「全自动模式硬边界」（`agent/policy.ts` 的凭据类短名单（私钥族 / 云厂商 / `.env*` / `.netrc` / `.pem`）+ 禁命令清单）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-85 授权视图与会话级热切的产品化** —— escalation 单向、无 TTL；无集中授权总览（A§5.3；D§6） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-85` 行的范围为准**：该行主张「授权视图与会话级热切」（`cli/src/auth.ts`（已知对象 ∪ 账本键，含没表过态的）+ `authorization/ledger.ts` 的 `authorizationView`）；其余子项按未做对待；表行只主张授权总览（`cli/src/auth.ts` + `authorizationView`）⇒ **escalation 仍是单向、无 TTL**（同 `P1-10` 注）；按 P1 族惯例保持未勾

#### P2（85 条）

- [ ] **P2-01 缓存保活 ping（每 5 分钟维持 5 分钟 TTL）** —— Aider（C§8.1、C§8.10#3）
- [ ] **P2-02 「缓存已冷就短路」的顺序** —— Claude Code（G§3#7）
- [ ] **P2-03 把缓存成本写成交互约束（模式不可中途改）** —— Amp（C§9.1、C§9.10#3）
- [ ] **P2-04 「系统模型」分层承担压缩与多模态** —— Amp（C§9.1、C§9.10#4）
- [ ] **P2-05 压缩执行者建模成具名隐藏 agent** —— opencode（C§3.1、C§3.10#1）
- [ ] **P2-06 压缩阈值作用域 total / body_after_prefix** —— Codex（C§2.1、C§2.10#4）
- [ ] **P2-07 显式拒绝自动上下文管理** —— Aider（C§8.1、C§8.10#5）
- [ ] **P2-08 仓库级符号地图 Repo Map（每次请求全量 + 重要性裁剪）** —— Aider；天枢 buildRepoMap（C§8.1、C§11.1；E§1.2(repo/meridian-graph.ts:73)）
- [ ] **P2-09 代码模式（写 JS 代替 N 次工具调用 + 沙箱与预算）** —— Codex、opencode（G#17、G§1.2）
- [ ] **P2-10 编辑格式作为一等抽象 + 按模型适配（whole/diff/diff-fenced/udiff）** —— Aider（C§8.2、C§8.10#1、C§11.2）
- [x] **P2-11 死循环检测 doom_loop** —— **已具备等价物，无需立项**（2026-09-21 复核：denial-loop + repeat-reminder；J 判「不确定」为误判）。opencode（C§3.2、C§11.2）
- [ ] **P2-12 命令安全性由模型逐条打标** —— Cline（C§7.2、C§7.10#2）
- [ ] **P2-13 专有工具：oracle / librarian / painter** —— Amp（C§9.2、C§9.10#2）
- [ ] **P2-14 plan mode 做成模型可调用工具** —— Gemini（C§5.2、C§11.2）
- [ ] **P2-15 自文档查询工具** —— Gemini（C§5.9、C§11.2）
- [ ] **P2-16 Starlark 规则引擎 + tree-sitter 复合命令拆分** —— Codex（C§2.3、C§11.3；G#18）
- [ ] **P2-17 网络双开关语义矩阵** —— Codex（C§2.3、C§2.10#2）
- [ ] **P2-18 审批人外包给 reviewer 子代理 + 本地策略文件** —— Codex（C§2.3、C§2.10#3）
- [ ] **P2-19 沙箱作用域 per-command vs whole-process** —— Factory（C§4.3、C§4.10#2）
- [ ] **P2-20 hook 本身也在沙箱内执行** —— Factory（C§4.9）
- [ ] **P2-21 sandbox.json 多源合并规格 + SSRF 默认阻断** —— Cursor（C§6.3、C§6.10#1、C§11.3）
- [ ] **P2-22 硬编码保护路径清单（含哪些配置目录反而可写）** —— Cursor（C§6.3、C§6.10#2）
- [ ] **P2-23 五种 OS 级沙箱实现** —— Gemini（C§5.3、C§5.10#3）
- [ ] **P2-24 重定向默认禁止 + 逐规则豁免** —— Gemini、Cline（C§5.3、C§7.3、C§11.3）
- [ ] **P2-25 策略引擎带优先级与子代理维度 + denyMessage 解释** —— Gemini（C§5.3、C§11.3）
- [ ] **P2-26 权限提示可加注释（Yes 后转发模型 / No 作为拒绝理由）** —— Claude Code（C§1.3、C§11.3）
- [ ] **P2-27 工作区外路径作为独立权限域** —— opencode（C§3.3、C§3.10#3）
- [ ] **P2-28 「always 批准」范围由工具申报** —— opencode（C§3.3、C§11.3）
- [ ] **P2-29 默认不请求批准、权限交给可编程插件（tool.call 四种返回语义）** —— Amp（C§9.3、C§9.10#1）
- [ ] **P2-30 子代理输出扫描（prompt-injection 形状标记）** —— Claude Code（C§1.5、C§1.10#4）
- [ ] **P2-31 子代理禁止提问** —— Factory（C§4.5、C§4.10#3）
- [ ] **P2-32 子代理模型暴露给 hook** —— Cursor（C§6.9、C§11.4）
- [ ] **P2-33 子代理工具隔离架构级 + 内联专属 MCP** —— Gemini（C§5.5、C§11.4）
- [ ] **P2-34 内置子代理设计动机成文** —— Cursor（C§6.5、C§11.4）
- [ ] **P2-35 worker/validator 双角色 + 分别配模型与推理档** —— Factory（C§4.5、C§4.10#4）
- [ ] **P2-36 远端执行作为一等模式（orb / runner / in-cloud）** —— Amp、Cursor（C§9.8、C§11.4）
- [ ] **P2-37 沙箱即服务整条线（远端会话 + SDK 连接）** —— hicode-sandbox（I#1、I§2.4）
- [ ] **P2-38 单端口反代 + 边缘鉴权网关（口令四通道 + Accept 分流）** —— hicode-sandbox（I#2、I§2.6）
- [ ] **P2-39 「以后端自报端口为准」的反代** —— hicode-sandbox（I#3）
- [ ] **P2-40 ack RPC 统一壳 + payload 摘要日志** —— hicode-sandbox（I#4）
- [ ] **P2-41 鉴权先比长度再 timingSafeEqual + 免鉴权白名单** —— hicode-sandbox（I§2.6、I§4#1）
- [ ] **P2-42 多租户（appId 与 sandboxId 组合 token；scopeInfoOf 如实回显）** —— hicode-sandbox / procode-ide（I§2.6）
- [ ] **P2-43 沙箱能力自检（三类探测 + 落文件 + 可进健康检查）** —— hicode-sandbox（I#36）
- [ ] **P2-44 离线依赖资产（清单 + 版本归档 + 保留策略）** —— hicode-sandbox（I#35）
- [ ] **P2-45 技能/资产内容指纹多版本 + 双层 + 锁定** —— hicode-sandbox（I#33）
- [ ] **P2-46 worker 池（fingerprint 分池 + 亲和 + 活跃上限 + 空闲回收 + 隔离分级 + 自愈）** —— hicode-sandbox（I#14/15/16/18）
- [ ] **P2-47 端口发现（进程树归属 + 基线固定）** —— hicode-sandbox（I#19、I§4#8）
- [ ] **P2-48 孤儿进程「下次启动先收尸」** —— hicode-sandbox（I#20、I§4#9）
- [ ] **P2-49 会话分享/可见性与多人协作** —— Amp、OpenCode（C§3.4、C§9.4、C§11.4）
- [ ] **P2-50 线程跨端续接** —— Amp（C§9.4、C§11.4）
- [ ] **P2-51 Memory Bank 式官方方法论（结构化 markdown 约定）** —— Cline（C§7.6、C§11.5）
- [ ] **P2-52 卷弧双层滚动规划 + 每 N 章全局重梳理** —— spica（H§2.3）
- [ ] **P2-53 多路召回合并 rerank（四路来源、同章合并、远章稳定优先）** —— spica（H§2.3）
- [ ] **P2-54 contextual embedding（先写上下文前缀再 embed）** —— vega（H#11、H§2.4#5）
- [ ] **P2-55 标注即 few-shot 即测试集** —— vega（H#10、H§2.4#4）
- [ ] **P2-56 名归一（权重驱动正名 + 拒绝 LLM 噪声别名）** —— vega（H§2.4#2、H§4#13）
- [ ] **P2-57 领域插件注册表（entry points + 热重载 + 内核领域中立）** —— vega（H#9、H§2.4#3）
- [ ] **P2-58 漂移指纹（把风格/行为不一致变成可计算指标）** —— spica（H#6、H§2.3#3）
- [ ] **P2-59 否定式风格约束（禁用词表，出现即失败）** —— spica（H#24）
- [ ] **P2-60 承诺/待办 ledger（任意「被承诺但未完成的事」）** —— spica（H#5、H§2.3#1）
- [ ] **P2-61 传输抽象分层（CBOR 分帧）与 in-memory session 工厂** —— pi（H#27、H#28）；注（2026-10-08）：**两半都已落，本条目已无剩余缺口** —— 传输抽象分层 = `G9-15`（`11d839b`，`spec/framed-transport.md`：分帧 / 传输 seam / 消息 / 客户端 / 载体适配器）、in-memory session 工厂 = `G9-14`（`7c399f1`，`spec/embedding-sdk.md`）；其中「CBOR 载荷编码」是**有意不做**（编码与分帧正交，无消费方）。按 **P2 族惯例不勾选**，只加注记
- [ ] **P2-62 扩展面二分（事件只读 vs hook 可改）** —— pi（H#30）
- [ ] **P2-63 从 CLI --help 自动生成技能 + 技能按 sha256 精确退役** —— 天枢（E§1.2(`cli-skill-generator.ts:232`、`skill-loader.ts:904`)）
- [ ] **P2-64 计划事实锚校验（回读磁盘校验 missing-file/line-out-of-range/root-mismatch）** —— 天枢（E§2#12、E§1.2(`plan/plan-fact-anchors.ts:129/297`)）
- [ ] **P2-65 契约密封（批准后 sha256 密封，改写需显式豁免留痕）** —— 天枢（E§2#12）
- [ ] **P2-66 项目编年史 + dream 蒸馏 + songline 接力** —— 天枢（E§2#15、E§1.2(`constellation/`)）
- [ ] **P2-67 免疫系统三层 + 统一劝导总线 + advisory 采纳核销** —— 天枢（E§2#13、E§1.2(`advisory-readback.ts:475`)）
- [ ] **P2-68 计划缓存 / Agent JIT / MCTS 规划 / bandit 晋升闸** —— 天枢（E§2 次级）
- [ ] **P2-69 触发式自启（cron 8 种触发 + 信任分级审策略）** —— 天枢（E§1.2(`server/cron-scheduler.ts:16-56`)、E§2#15）
- [ ] **P2-70 工具定义字节稳定的集群派发（galaxy）** —— 天枢（E§1.2(`tools/galaxy.ts`)）
- [ ] **P2-71 `--help` 反解命令树生成 SKILL.md（commander/click/argparse 三 dialect）** —— 天枢（E§1.2）
- [ ] **P2-72 CPU worker 池（diff/事件解析移出主线程 + 空闲回收 + 非法值处理）** —— 天枢（E§1.2、E§3#14）
- [ ] **P2-73 世界状态由 host 主动喂给 agent（同一份数据服务人与 agent）** —— spica（H#4、H§2.3）
- [ ] **P2-74 单轮 Arbiter + 独立审计库（落盘失败不阻断）** —— spica（H#16、H§2.3#5）
- [ ] **P2-75 Agent Notes（2,206 篇决策记录，归档冻结）** —— dsh（F§2I40）
- [ ] **P2-76 无 key 录制会话回放测试 + 快照所有权约定** —— dsh（F§2I39）
- [ ] **P2-77 60 个 verify-* 静态门 + 生成物新鲜度门** —— dsh（F§2I41）
- [ ] **P2-78 类型图生成 → 强类型 RPC（Remote namespace）** —— dsh（F§1.1(`api/typert/generator`)）
- [ ] **P2-79 模型自己写插件并热挂载（tool-cordis / plugin_manager）** —— dsh（F§1.1）
- [ ] **P2-80 委派给别的 agent 产品（七种 subagent provider 同接口）** —— dsh（F§1.1、F§2E22）
- [ ] **P2-81 多协议 provider 同一接口（in-process/spawn/fork/ACP）** —— dsh（F§2E22）
- [ ] **P2-82 运行时不变量注册表 + 空 checker 判非法** —— dsh、sirius-base（F§2G33、F§3#22）
- [ ] **P2-83 图片卸载（image offload）作为 message projection** —— dsh（F§2B8）
- [ ] **P2-84 worker 子进程 NDJSON 协议与 SIGTERM→300ms→SIGKILL 梯度** —— 天枢（E§1.2(`agent/worker-process/`)）
- [ ] **P2-85 TUI 渲染核的逐文件 Apache-2.0 保留与二次演进** —— 天枢 dsh 插件（A§10.2）

### 全量差距（G1–G10，2026-09-21 立案 485 条 → 现值 **491**）

> 每条：**条目** —— 现状与依据；来源报告小节（「N 家」= 有 N 家产品在做）。

#### G1 上下文与提示词工程（缓存 / 压缩 / 注入分层 / token 预算） —— 50 条

- [x] **G1-01 前缀缓存四约束：系统提示与工具定义会话初冻结、动态上下文只追加、压缩保留缓存锚点、历史不修改不重排** —— **已收口（2026-10-14 第 106 批：`spec/llm-transport.md` 演进节）**：四约束里**三条逐字对上、一条换了机制** —— ①「系统提示与工具定义会话初冻结」本仓是「**逐轮重算但只由会话内不变的输入构成**」（决策 6：env 只放起点根/platform/model/是否 git；projectDocs 与能力模块随装配面走），**何时变可观测**（`prompt/system` 只在内容或工具面变化时追加）；②「动态上下文只追加」= `context/injected`（整块逐字去重 + 位置固定）；③「压缩**保留缓存锚点**」**换了机制**：本仓压缩**故意改写历史头**，所以问题不是保锚点而是**值不值得炸** —— `compaction/reclaim` 闸只裁不涨、回收不够就不提交、裁决与 estimate 留痕（`G1-32`/`G1-57`）；④「历史不修改不重排」= `freezeMessage` + `request-invariant`（每请求从日志独立重建严格比对）+ 只 append（**唯一**改写历史的地方是压缩，它也留痕）；原述：现状：有（浅）D§12：摘要复用暖前缀实测 67%，但无锚点/断点层；来源：A§1.3、A§15#3；B 主张1；E§1.2(prompt/ cache/)；C§1.1；H#20、4
- [x] **G1-02 缓存编辑式删除旧 tool_result（API 层 cache_edits，不改本地消息）** —— **已收口（2026-10-14 第 104 批：`spec/llm-transport.md` 演进节）**：**与本仓的硬不变式直接冲突，不是取舍问题** —— cache_edits 的形态是「在 **API 层**删旧 tool_result、**不改本地消息**」，也就是**模型看到的历史 ≠ 日志里的历史**；而本仓有一条硬不变式（`spec/llm-transport.md` 演进3 + `agent/request-invariant.ts`）：**模型可见 ⟺ 已记录**，且每次请求都会**从日志独立重建**再与真发出去的那份严格比对（`DALUO_INVARIANTS=1`；`G2-64` 之后还多一道请求形状自证）⇒ cache_edits 会把这条比对**判红**。本仓的等价物是**压缩**（append `compaction/summary`，投影随之变）—— 同样让历史变小，但走 append 这条唯一的正路。 —— 来源：G#9 那批、1
- [x] **G1-03 显式缓存断点策略 + 断点数量论证（只放一个 message 级标记及其 KV 理由）** —— ✅ **已落（2026-10-14，`spec/llm-transport.md` 演进3）：** 注（2026-10-13 第 27 批勘察：**真缺口，本仓确实不做显式断点**）**：`rg -c cache_control packages/*/src` **无输出** —— 请求体里没有任何 `cache_control` 标记，全靠 provider 侧自动缓存。**实测代价已在 spec 里记着**：Anthropic 系端点 `claude-opus-4-6` 那次 **10952 prompt tokens 命中 0**（`spec/llm-transport.md:189` 原话：「11k 也不给 ⇒ Anthropic 要显式 `cache_control`，没人打」）；而 OpenAI 侧是**自动（≥1024 token）**（`:234`）。**触发条件**：接 Anthropic 系端点、或缓存命中率成为成本瓶颈时（届时按上游那条「**只放一个 message 级标记**」的 KV 理由办）。**不勾**：这是真缺口，不是假待做 —— 现状：无；来源：G#2、G#2(opencode cache-policy:13-40)、2
- [x] **G1-04 缓存断裂归因：逐字段 hash diff 并落盘复盘** —— ✅ **已落（2026-09-21，`81fd637`）**：`agent/cache-break.ts`（逐字段指纹 + 归因 diff + 进程内基线表）+ `prompt/cache-break` 事件（`ignorable`，带 `prevSystemSeq` 复盘指针）+ `daluo usage` 一行出口；判据 +16、变异 4（退出码均 1）。见 `spec/llm-transport.md` 与 `spec/session-event.md` 的演进节、本文件末「G1-04 落地」；来源：G#3、G§3#9、1
- [x] **G1-05 缓存失效清单（切模型/改 effort/开 fast/deny 工具/压缩/累积图片/升级）** —— ✅ **已收口（2026-10-13 第 27 批：清单以「断裂归因」形态在）**：不是一张静态清单，而是一条**真的会报出原因**的归因链 —— 每次请求前后采指纹，变了就写 `prompt/cache-break` **事件**（`agent/cache-break.ts` 的 `describeCacheBreak` 是文案**单一来源**），`daluo usage` 只在**真断过**时多打一行「cache 断裂：#12 工具 schema（read_file）变了；#18 静态 system 变了（复盘：取这些 seq 与其 prevSystemSeq 的 prompt/system 原文对比）」（`spec/cache-observability.md:107-114`）。上游那种**逐项枚举**的静态清单，本仓落成了**运行时可查的归因** —— 这就是本条要的东西 —— 现状：不确定；来源：C§1.1、C§1.10#2、C§11.1、1
- [x] **G1-06 双 TTL 桶（主对话 vs 其它请求）+ 可配 + 环境变量覆盖** —— **已收口（2026-10-14 第 104 批：同上的演进节）**：双 TTL 的前提是「有**多个**可独立设 TTL 的缓存断点」，而本仓的断点策略是**最小显式断点**（`G1-03` 已落）：`withCacheBreakpoint` 只在**一个** message 级位置挂一个标记，且只在**值得挂**时挂（`worthCacheBreakpoint`：前缀估算 ≥ `CACHE_BREAKPOINT_MIN_TOKENS`=1024 token）⇒「桶」无从谈起。**触发条件**：真出现「多个独立前缀各需不同 TTL」的现场（先量它们的命中率与成本）。 —— 来源：claudecode 缓存资产管理那批、1
- [x] **G1-07 缓存保活 ping（每 5 分钟维持 5 分钟 TTL）** —— **已收口（2026-10-14 第 104 批：同上的演进节）**：它是**花真钱的后台行为**（每 5 分钟一次真 API 调用），而收益只是「用户挂起一段再回来时缓存还热」。本仓不主动花钱，但**有账可查**：`session/cache-observability.ts`（`G8-04`）从事件日志重算稳态命中率与异常信号，`G1-09` 又给了逐条 `cachedTokens` ⇒ 判断「该不该保活」不需要猜。**触发条件**：那份账显示「长会话里因**空闲**导致的冷启动」在成本里占大头 → 第一步是量（空闲时长分布 + 每次冷启动多花的钱），不是直接开后台定时器。 —— 来源：同批、1
- [x] **G1-08 把缓存成本写成交互约束（模式/Dial 不可中途更改）** —— **已收口（2026-10-14 第 108 批：不禁止切换，而是让切换不改写前缀）**：上游（Amp 的 Dial）用「模式在发第一条消息时锁定」来省缓存。本仓**同一个目的、更省的落法** —— 模式状态（计划模式 / 目标 / 当前工作目录）一律走 **`context/injected` 动态块**（append-only + 整块去重 ⇒ 位置固定），静态 system 里各模式**共享一份**（`PLAN_PROMPT` 随 plan 能力装配出现，**不随激活状态改写**），plan 的只读约束落在 **dispatch 的 `mode`** 与 policy 上而**不动工具表** ⇒ 切模式**不炸暖前缀**。唯一真会动工具面的时刻是 plan 到点的**收窄**（`plan-guard.ts` 的 `plan-kick`），那一刻给模型一条**显式说明**（`[system 纠正] 本轮不提供探索工具…`）且断裂有归因（`cache-break` 点名 `system`/`tools`）。**触发条件**：真出现「会改写前缀的用户可见模式参数」（按模式的 system 模板 / reasoning 档）⇒ 差异走动态块，或在切换点显式告知代价；原述：现状：不确定；来源：C§9.1、C§9.10#3、C§11.1、1
- [x] **G1-09 逐条输出缓存读写计数（cache_creation/cache_read）** —— ✅ **已收口（2026-10-13 第 27 批，收窄到「读」）**：**逐条**可查 —— 每条 `message/assistant.usage.cachedTokens`（缓存命中 token）**落日志**（`session/event/schema.ts:134-141`），`daluo run --debug` 逐条打印 `prompt N (cache M) completion K`（`cli/src/debug-channel.ts:26-27`），聚合命中率走 `daluo usage` 的缓存诊断行（`spec/cache-observability.md`）。**如实收窄**：只有**读**（`cachedTokens`）——**没有 `cache_creation`（写）**，因为本仓**不做显式断点**（见 `G1-03`）：provider 自动缓存下「写」不是本仓能观测的量 —— 现状：不确定；来源：C§9.1、C§1.9、C§11.1、2
- [x] **G1-10 system prompt 静态/动态分块（cacheable 标记 → cache_control part）** —— **已收口（2026-10-14 第 108 批：分块已在，标记是一个最小断点）**：**分块** = 决策 6（静态只由会话内不变输入构成）+ 决策 7（会变的走 `context/injected`）。**cacheable 标记**的对应物 = `withCacheBreakpoint` 的**一个**最小显式断点（挂在最后一条有正文的 user/assistant 上，前缀估算 ≥ `CACHE_BREAKPOINT_MIN_TOKENS`=1024 token 才挂）——它覆盖 **system + 工具定义 + 历史**整段前缀，所以**不给静态块单独打 `cache_control`**；「多个断点各自设 TTL」才需要桶，那正是 `G1-06` 裁定过的形态。**触发条件**：真出现「多个独立前缀各需不同 TTL」的现场；原述：现状：不确定；来源：H#20、H§2.2#3、H§4:296、2
- [x] **G1-11 模式/状态指令走消息通道（system-reminder）而非 system prompt** —— ✅ **已收口（2026-10-13 第 27 批）**：三条证据都指同一条纪律 —— ① **计划模式的提醒**走 `message/user`（`session/scheduler/steps/plan-guard.ts:14` 的 `[system 纠正]` 提醒 + `:142`/`:158` 两处 `log.append({ type: 'message/user' })`）；② **动态上下文块进日志**（`spec/system-prompt.md` 决策 7），不再临时插进 system；③ 判据里明写「**system 不含指令、块前置 user**」（`spec/a2-plan-goal.md:278`）。⇒ 模式/状态指令在本仓**本来就走消息通道** —— 现状：不确定；来源：H#21、H§2.2#3、1
- [x] **G1-12 压缩触发阈值可配（含 UI 与配置字段）** —— ✅ **已收口（2026-10-13 第 27 批）**：**窗口与保留条数都是配置**（不再是硬编码）—— `DALUO_LLM_CONTEXT_WINDOW_TOKENS`（客户声明窗口，缺省保守兜底 128k，`scripts/config-registry.ts:60`）+ `DALUO_SESSION_KEEP_MESSAGES`（缺省 40，`:85`）+ **每模型级** `models[].contextWindowTokens`（`session/user-config.ts:29/63/153`，命中模型条目则以它为**唯一**取值来源）；**UI 字段也在**（Web 设置面板 `packages/server/src/ui/page.js:2805` 读写 `active.contextWindowTokens`，供应商/模型卡片带窗口徽章 `:3415`）。**边界如实记**：预留 20k 与 buffer 13k 仍是常量（`spec/compaction.md:135` 的公式），本条要的「触发阈值可配」由**窗口旋钮**兑现 —— 现状：有（浅）D§12：阈值/keepMessages/单请求轮数均硬编码；来源：A§1.4、A§8.3（compact.autoThreshold）；C§1.1、C§2.1、C§3.1、C§4.1、C§5.1、6
- [x] **G1-13 压缩阈值是一个比例（默认 50%）而非绝对 token** —— **已收口（2026-10-14 第 105 批：`spec/compaction.md` 演进节）**：本仓阈值是 `effective − buffer(13k 绝对)`（与上游 `AUTOCOMPACT_BUFFER_TOKENS` 同口径）—— **形态不同且更贴风险**：比例口径在大窗口上白扔上下文（200k 按 50% 只用 100k），而真正的风险是「下一轮会长出多少」（绝对余量能答）。**触发条件**：真出现「某 provider 窗口语义不同（如 input+output 共享）⇒ 比例式更稳」的实测证据；原述：现状：不确定；来源：C§5.1、C§5.10#1、C§11.1、1
- [x] **G1-14 压缩阈值作用域可切 total / body_after_prefix** —— **已收口（同批）**：阈值**固定**只判会话历史，并把静态 system + 工具定义作为 `overheadChars` **扣掉**（`request-step.ts`）—— 静态那两块压不动，算进阈值只会让触发点提前而无助于解决。**触发条件**：真出现「静态部分巨大到单独就顶窗口」的现场；原述：现状：无；来源：C§2.1、C§2.10#4、C§11.1、1
- [x] **G1-15 压缩提示词可换（内联或文件加载）** —— **已收口（同批）**：提示词**可换，走注入** —— `compactSession({ summary?, summarize? })`（显式摘要 > 注入的 LLM 摘要回调 > 规则兜底），提示词本体在 `session/compact-prompt.ts`，且能用 `budget.enableLlmSummary` 整条关掉（关了就全走规则摘要）。**没有**「放个文件就换」那条路（触发条件：真出现「不同产品/租户要各自提示词」时先定「谁读、怎么定位」）；原述：现状：有（浅）D§12 复用暖前缀摘要路径；来源：C§2.1、C§4.1、2
- [x] **G1-16 压缩前后 hook 可观测（PreCompact/PostCompact/PreCompress，含 manual/auto 区分）** —— **已收口（同批）**：压缩前后**都留痕** —— 前 = `compaction/reclaim`（`committed` + **7 值 reason 闭集** + estimate 四数）；后 = `compaction/summary`（`summarySource` 四态 + `keepMessages` + **重注清单** + `attachmentsSkipped`）。**auto 侧已分因**（阈值驱动 vs 溢出强压 ⇒ `reason:'forced'`）；**manual 侧当前无生产者**（CLI/UI 没有手动压缩入口）⇒ 触发条件：真做那个入口时再加 `trigger` 字段。**插件钩子**（上游 Pre/PostCompact）不做：观测面是**事件**（append-only、可回放、`daluo log`/UI 都看得到），先有观测再谈钩子；原述：现状：无；来源：C§2.1、C§4.1、C§5.1、C§6.1、C§7.1、5
- [x] **G1-17 压缩执行者被建模成具名 agent（并被列为隐藏系统 agent）** —— **已收口（同批，明确不做）**：我们的压缩是一次**纯补全**（不是子代理/会话），账记在事件里（`summarySource` + reclaim 裁决）；「具名 agent」的价值（谁干的/可寻址/可单独设权限预算）在单调用形态下没有对象。**触发条件**：真需要「压缩由某个具体 agent 干、并对它单独设权限/预算」时；原述：现状：无；来源：C§3.1、C§3.10#1、1
- [x] **G1-18 压缩模型可指定（same 或具体模型 ID）** —— **已收口（同批，明确不做）**：今天的形态是**同一条 `llm`**，而且**有理由** —— ①那次调用与主请求**逐字节同提示**（决策 7 换来的性质）⇒ 它**命中暖前缀缓存**，换模型会让这次调用不再命中任何缓存；②换模型 = 另一份定价与另一套提示适配。**触发条件**：真出现「摘要贵得心疼或质量明显不够」（先看成本占比与质量证据）；原述：现状：无；来源：C§4.1、1
- [x] **G1-19 压缩后「谁重新注入 / 谁不重新注入」逐机制生存表**（2026-09-21 已落，见 P0-11） —— 现状：无；来源：C§1.1、C§1.10#1、C§11.1；G#5、1
- [x] **G1-20 压缩连续失败熔断** —— ✅ **已收口（2026-10-13 第 26 批：两处机制合起来就是熔断）**：① **摘要失败不再重试** —— `summarize` 抛错/为空 ⇒ 回落 `ruleSummary`（确定性、**永不失败**）⇒ 摘要不可能成为连续失败源（`packages/core/src/session/compaction.ts:262-267`，判据 `core/test/session/compaction.test.ts`）；② **闸拒绝后不每轮重试** —— 跨轮冷却（见 `G1-48`，`core/test/session/reclaim-cooldown.test.ts`）。**如实记**：冷却的**解冻条件是「规模增长」而不是「失败次数」** —— 本仓没有计数器式熔断器，因为闸的判据是「回收量」而不是「错误率」 —— 现状：无；来源：G#4、G§2#6、G§3#2；F§2B9、F§3#15；H#22、4
- [x] **G1-21 压缩尾部保留 + 边界编码（tail_start_id / tail_turns 可寻址）** —— ✅ **已收口（2026-10-13 第 27 批）**：**尾保留** = `compaction/summary` 事件里的 `keepMessages`（缺省 40，可经 `DALUO_SESSION_KEEP_MESSAGES` 改）+ `shadowedToolCallIds`（被遮蔽的 tool result 一并记账，投影里清掉）；**可寻址** = 切割点是**真 seq**，所以 `daluo session fork <文件> --at <seq>` 能精确回到「摘要之前/之后」那一格，`--summarize` 还能把被放弃路径摘成摘要带过去（`spec/session-tree.md:96`/`:168`，判据 `core/test/session/tree.test.ts` + `cli/test/session.test.ts`）。上游的 `tail_start_id/tail_turns` 是**它的字段名**，本仓对应物 = `keepMessages` + `seq` 寻址 —— 现状：有（浅）D§12 shadowedToolCallIds、keepMessages=40；来源：G§3#17、G#3、1
- [x] **G1-22 压缩预留水位（摘要输出预留 20k，依据 p99.99）** —— ✅ **已收口（2026-10-13 第 26 批）**：阈值里**真的留了输出水位** —— `RunInput.compact` 带 `reserveOutputTokens`（缺省 **20k**），阈值 = `窗口 − 预留 20k − buffer 13k`（`spec/compaction.md:87`/`:135`；实现 `packages/core/src/session/context-budget.ts`；判据 `core/test/session/context-budget.test.ts` + `core/test/agent/continue.test.ts`）。**依据如实记**：20k 是**沿用上游的 p99.99 口径**，本仓没有按自己的分布重测（那是另一件事，不是本条没做） —— 现状：无；来源：G#3、1
- [x] **G1-23 「缓存已冷就别做缓存编辑」的短路顺序** —— **已收口（2026-10-14 第 104 批：同上的演进节）**：它优化的是 `cache_edits` 的调用顺序，而本仓没有 cache_edits（见 `G1-02`）⇒ **无从谈起**；「别在没价值时用缓存字段」这层意思本仓有 —— 就是 `worthCacheBreakpoint`（阈值 1024）。 —— 来源：同批、1
- [x] **G1-24 规则摘要降级质量（LLM 摘要失败时的兜底）** —— ✅ **已收口（2026-10-13 第 26 批）**：兜底在且**确定性** —— `ruleSummary`（取非摘要的 user/assistant 文本、首尾截断拼接，不依赖 LLM）是 `summarize` 失败/为空时的回落（`compaction.ts:156`/`:180-181`/`:262-267`；判据 `core/test/session/compaction.test.ts` + `core/test/agent/continue.test.ts`）。**质量如实记为「浅」**（首尾截断，不是语义摘要）——这是**有意**取舍：兜底的第一职责是「压缩绝不成为会话新故障点」 —— 现状：有（浅）整段历史 slice(0,200)；来源：D§12.2、1
- [x] **G1-25 压缩后摘要保真核验（源-摘要一致性）** —— **已收口（同批，明确不做 LLM 判官）**：我们的替代是结构性的三条 —— ①被压掉的内容**仍在日志里**（压缩只 append；`daluo rewind`/回放取得到）；②`summarySource` 四态如实标注（`rule-degraded` 与 `rule` 分得开）；③reclaim 闸「只裁不涨」+ 干跑 ≡ 真折叠。**触发条件**：真出现「压完答不上压掉的事实」⇒ 第一步做**结构化摘要**（点名必须保留的锚点），不是加主观打分的判官；原述：现状：无（D 记为浅点）；来源：D§12.4、0
- [x] **G1-26 token 预算来源分级（provider 实测 usage > 估算）+ reserve 模型** —— ✅ **已落（2026-09-21，`513ffe7`）**：`measureContextTokens`（实测锚点 + 只估增量；锚点以「最后一次压缩」为界，坏锚点回落估算）+ 流式 `stream_options.include_usage`（缺省开、可关；这是实测源的**因**）+ reserve 模型复核已具备（20k/13k，可配）。判据 +14、变异 4（退出码均 1）。见 `spec/compaction.md` 与 `spec/streaming.md` 的演进节、本文件末「G1-26 落地」；来源：G#7、G§1.3#5、G§3#19/20；D§2.3、3
- [x] **G1-27 tokenizer 或按 provider 声明 charsPerToken** —— ✅ **已收口（2026-10-13 第 26 批：走「按 provider 声明」那一半）**：`charsPerToken` **三级声明链**已落 —— 每模型表 > 提供方级 > `DALUO_LLM_CHARS_PER_TOKEN`（缺省 4，**坏值 fail loud**），接会话内的 `TokenEstimator`（`spec/token-meter.md` §3 决策 3；`core/session/token-estimator.ts`；判据 `core/test/session/token-meter.test.ts` + `core/test/llm/env.test.ts` + `cli/test/provider-models.test.ts`）。**边界如实记**：本仓**不引 tokenizer**（不做 BPE；靠声明 + EMA 自校准）——本条的两个选项里明写「或」，取后者 —— 现状：无（字符数 /4 近似，中文低估）；来源：D§2.4、D§12.1；G#7；F§2B7、4
- [x] **G1-28 模型目录元数据（models.dev）带入上下文窗/成本/能力** —— **已收口（2026-10-14 第 108 批：配置驱动是**已裁定**的立场，不内置目录）**：**不是「没做」而是「不做内置目录」** —— `spec/pricing.md` 明文「配置驱动的成本，不是内置价格表」（理由：价格随 provider/地区/折扣变，内置即过期；且没配定价时整块成本**不出现**，不许显示 0），`spec/budget.md:151` 同源。能力位走**模型条目**（`models[].contextWindowTokens` / `vision`，模型条目优先于提供方条目）；成本走定价表。**触发条件**：真出现「用户被手抄窗口 / 价格卡住」的现场（第一步量：有多少条模型条目是手抄的）⇒ 再接目录，落法要点**先定**：离线快照 + 版本 + fail loud，**不引**「每次请求上网查」的后台行为；原述：现状：无（靠环境变量手配）；来源：G#8、1
- [x] **G1-29 确定性上下文分片 + 只重渲染变化项（world_state render_diff）** —— **已收口（2026-10-14 第 108 批：分片 + 只追加变化项都在）**：**分片** = `ContextPart` 种类（`context:date`/`skill`/`workspace`/`plan-mode`…，**每块独立标记** + `MAX_CONTEXT_BLOCK_CHARS`=4000 截断）；**只重渲染变化项** = 块**整块逐字去重**后 append（`shouldInjectContext`：与最近 `CONTEXT_DEDUPE_WINDOW`=5 条比，**相同或为更长版本的前缀**就不追加）⇒ 未变的块**不进请求、不占预算、不动前缀**。判据 `core/test/agent/prompt.test.ts` 去重窗口 8 条（含「`A+提醒`→`A`」来回那一幕）。**形态不同如实记**：上游「重渲染时做 diff」，本仓「**只在变化时追加**」—— 后者天然是日志的纯函数（`request-invariant` 每请求真跑）；原述：现状：无；来源：G#4、1
- [x] **G1-30 旧图片卸载（image offload）作为 message projection** —— **已收口（2026-10-14 第 107 批：形态不同，且这一取舍的**对偶**已落）**：本仓**没有可卸载的东西** —— 事件只记图**路径**（字节留在 artifact 目录），会话历史不随图增长；每次请求由 `planToolImages` **重算**（一次 ≤4 张 / 单张 ≤4MB / 累计 ≤8MB），而被压缩遮蔽的工具结果连同它的图一起退出投影（`fold` 的 `shadowedToolCallIds` ⇒ `toolCalls.delete`）。**本片补上对偶那一面**：共享预算改成**最新优先**（此前是最旧优先 ⇒ 跨工具结果读了 5 张时，被挤掉的是**刚读的那张**、第一轮旧图倒附上 —— 与上游「先卸载最早的」正好相反），最旧的先被挤掉并**如实说**原因；判据 +1（`core/test/agent/tool-images.test.ts`），**变异真红**（反序改回正序）。**触发条件**：真出现「长会话里图把窗口顶了」的现场（今天有逐请求上限兜着，堆不起来）。**如实记仍未做**：不缩图、不内容寻址（要引原生图像库/附件库，另笔）。原述：现状：无（D compaction 不区分内容类型）；来源：F§2B8、1
- [x] **G1-31 分提供商压缩策略（cache-preserving/balanced/aggressive）+ 窗口分档** —— **已收口（同批）**：**窗口分档已在**（`compactBudgetForModel(provider, model, …)`：窗口/保留按模型取，`DALUO_LLM_CONTEXT_WINDOW_TOKENS` 可覆盖）；**按提供商分策略不做**（只有一个通用形态时是过早抽象）。**触发条件**：真出现「某 provider 的缓存/窗口语义不同 ⇒ 同一策略明显更差」的**实测差异**（按差异分档，不按厂商名分）；原述：现状：有（浅）D§12 窗口三级取值；来源：E§1.2(compact/constants.ts:31-120)、1
- [x] **G1-32 reclaim 闸：压缩须证明「回收 > 重建热前缀成本」才提交** —— ✅ **已落（2026-09-21，`338f277`）**：`session/reclaim-gate.ts`（`estimateReclaim`/`shouldCommitReclaim` + 绝对/相对双地板 + `force` 三道口）+ `compactSession` 先算候选（真 fold 干跑）再决定、返回 `CompactVerdict`；拒绝即不再重试。判据 +12、变异 4（退出码均 1）。见 `spec/compaction.md` 演进节、本文件末「G1-32 落地」；来源：E§1.2、E§3#7、E§2#1、1
- [x] **G1-33 staleness 缓存守卫（热缓存区 suffix 超阈值不做变异）** —— **已收口（2026-10-14 第 107 批：同一道防线，本仓在闸上；本片补接线判据）**：上游 Tianshu 把这条挂在 `compact/staleness-detect.ts` 的 `suffixTokenLimit`（`:19`），而它自己的事故复盘（会话 `2c1186f5`）写着那条与 `shouldCommitReclaim` 是**同一道防线** —— 本仓的对应物就是 reclaim 闸的**冷热维**（`G1-57`）：**热**前缀 ⇒ 两个地板都要过（回收量 ≥2k **且**占比 ≥5%），**冷** ⇒ 只守绝对地板（`reclaim-gate.ts:88-92`，判决 `reason='reclaim-cache-cold'`）。**本片补的**是**接线**判据：此前只钉了纯函数，「生产路径有没有把间隔算出来喂进闸」没人钉 —— 断掉是**静默**的（一切照旧跑，隔天回来的会话只是被无谓拒掉回收，而每次拒之前摘要那笔钱已经付过）。新增端到端一条（**同一份历史只换 ts**：冷 ⇒ 提交且**不冒充** `reclaim-above-floor`；热 ⇒ 拒、历史逐条不动），**变异 2/2 真红**（喂 `false` ⇒ 冷半红；窗口归零 ⇒ 热半红）。原述：现状：无；来源：E§1.2、E§3#7、1
- [x] **G1-34 多策略压缩阶梯（collapse / code-fold / semantic-prune / agent-diet / micro / boundary-archive）** —— **已收口（同批）**：本仓已有的阶梯是**四档**（reclaim 闸 → `compactSession` 摘要+窗口 → 规则摘要兜底 → 溢出**强压**）。**多做几档不做**：每档都要「压什么/怎么压/怎么验」三件，而压错不可回。**触发条件**：真出现「单一策略在某些会话形态下明显不够」⇒ 先量（`compaction/reclaim` 的 `estimate` 与 `no-reclaim` 计数就是现成的账）；原述：现状：无；来源：E§1.2、1
- [x] **G1-35 有损变换必须保留可执行回读标记（`[artifact:X]` 唯一契约）** —— **已收口（同批）**：三处有损变换**各有可执行坐标**、不共用同一个标记 —— ①工具结果溢出 ⇒ `<persisted-output>` stub（绝对路径 + 头尾预览 + 「用 read_file 读它」）；②读被截断 ⇒ `TruncatedReadEnvelope`（`nextOffset`/`totalLines`/`totalTokens`/`remainingLines` + `hint`，按坐标接力无重叠无空洞）；③压缩 ⇒ `compaction/summary`（`summarySource` 四态 + `keepMessages` + 重注清单 + `attachmentsSkipped`）。上游要一个统一标记（`[artifact:X]`），本仓是三种形状**各带具体读数**（好处：读回动作是具体命令/字段、不用猜抽象 id）。**触发条件**：真出现「模型认不出某种回读坐标」→ 那时再看要不要收成一个标记；原述：现状：无；来源：E§1.2、E§3#8、E§2#6、1
- [x] **G1-36 分项 prompt 预算 + 超限定向截断（哪部分超砍哪部分）** —— **已收口（2026-10-14 第 107 批：两层硬上限在，缺的那层给触发条件）**：本仓的预算是**两层** —— ①动态上下文块 `MAX_CONTEXT_BLOCK_CHARS = 4000`（**每块独立**标记 + 超限截断并注明「…[附加上下文已截断]」）；②工具结果**统一字符预算** + 超限落盘换 `<persisted-output>` stub（`G2-33`）；整体阈值 `(window − reserve) − buffer(13k)` 超了走**压缩**（那是**全局**动作，不是定向砍某一段）。上游 spica 的形态是「先给每个分项配额（画像 1000 / 角色 2000 / 大纲 1500 / 检索 3000…）、超了按优先级砍那一段、且**砍法各不相同**」—— 本仓**没有**「按分项（system / 工具 schema / 历史）各自配额」这一层。**触发条件**：真出现「某一分项单独吃掉窗口、其余分项还有余量」的现场；第一步是**量**（`overheadChars` 只覆盖静态 system 正文，工具 schema 体量读侧扣不掉 —— 那是要补的第一格），再谈配额表。原述：现状：无；来源：H#23、H§2.3、1
- [x] **G1-37 前缀预算归因（brake/reference/tools/appendix 四类）** —— **已收口（2026-10-14 第 107 批：两份投影，切法不同）**：本仓的归因按「**谁会变**」切 —— ①**账侧**（`session/token-meter.ts`）：`surfaceTokens`（会话表层，`slice(1)`，与压缩阈值**同口径**）+ `surfaceDeltaTokens`（相对锚点的**有符号**差额）+ `overheadTokens`（静态 system）+ `baseline`（实测锚点 / 估算）；②**断点侧**（`agent/cache-break.ts`）：`fingerprintPrompt` 把**每个工具**的 schema 拆**三段**（`name/entry:description:parameters`）⇒ 断裂报的是「**哪个工具的哪一半**变了」，另有 `system` / `tools`（增删 + **顺序对调**）/ `model` / `history-rewritten` 逐条列、不合并成一句「变了」。**不照搬上游那四类**：触发条件 = 真出现「命中掉了、两份投影却指不出是哪一块的账」（典型：动态附录体量暴涨却与 system 同档算进 `context/injected`）⇒ 那时按**实际量出来的那块**加一个格子。**如实记**：读侧扣不掉工具定义那块（日志不带工具定义全文）。原述：现状：无；来源：E§1.2(prompt/prefix-budget.ts)、1
- [x] **G1-38 冻结块上限（block-policy：projectInstructions 8000 / memory 3000 / codebaseIndex 4000 等）** —— ✅ **已收口（2026-10-13 第 29 批：每块各自有上限，超限如实截断）**：三种注入面各有上限（**数值与上游不同，形态相同**）—— ① **动态上下文块**：`MAX_CONTEXT_BLOCK_CHARS = 4000` 字符/块，超限截断并附「…[附加上下文已截断]」（`packages/core/src/agent/context-block.ts:9/27-28`）；② **项目规范文件**（AGENTS.md/CLAUDE.md）：`MAX_PROJECT_DOC_CHARS`（40000）/份，截断时**如实写明**「**已截断**：原文 N 字符…需要后面的部分用 read_file 直接读该文件」（`system-prompt.ts:228-235`，spec 决策 6/7）——**静默截断是这一族最坑的失败形态**，spec 把这条写成了纪律；③ **自动相关记忆**：每会话**累计**注入上限（`context-block.ts:12`，超出即停，防长会话反复注入同批约定） —— 现状：不确定；来源：E§1.2、E§4.4、2
- [x] **G1-39 字段习惯化（IRF4 型置信度累积，稳定字段降频）** —— **已收口（2026-10-14 第 108 批，明确不做）**：①本仓动态注入面**小、且按块去重**（同一字段不重复注入）⇒ 它要治的「反复占预算」形态**不存在**；②降频 = 同一字段**时有时无** ⇒ 前缀反复失效，省下的预算被**重算的缓存**吃掉（净亏）；③它是「**注入面过大**」这一前提的补丁（上游 75 个 runtime hook 汇聚）—— 本仓没有那个前提。**触发条件**：真出现「同一字段反复占预算」的实测（先量：`daluo usage` 表层构成 + 逐块去重命中）；原述：现状：无；来源：E§1.2(prompt/field-habituation.ts:20)、1
- [x] **G1-40 锚位拓扑不变量 + 前缀指纹/漂移检测** —— **已落（同批：四项都有 + 补一条判据）**：①**锚位拓扑** —— 断点挂**最后一条有正文的 user/assistant**（往回跳过 tool：把 tool 的字符串 content 改成内容块数组是**非法请求**），没得可挂就原样返回；投影只追加 ⇒ **断点位置随历史增长只会向前**；②**前缀指纹** —— `prompt/system{toolsFingerprint}` + `cache-break.ts` 的 `fingerprintPrompt`（每工具 schema **拆两半** `descriptionHash:parametersHash`，为的是点名「哪个工具的哪一半变了」）；③**漂移检测与归因** —— `measuredCacheBreak`/`expectedDropReason`/`sinceLastAssistantMs` + `cache-observability` 的稳态命中率；④**本片新增判据**：`cache-breakpoint.test.ts`「断点位置随历史增长**只向前**（不往回跳）」——回跳意味着上一轮缓存好的前缀不再被声明、从那儿起全废，而这种事评审几乎看不出来。**变异 2/2 真红**（断点落回第一条 / 断点落在 tool 上）；原述：现状：无；来源：E§1.2(prompt/anchor-invariants.ts、fingerprint.ts)、1
- [x] **G1-41 工具定义字节稳定（动态文案只出现在 tool result，保住前缀）** —— **已落判据（2026-10-14 第 104 批：`packages/core/test/agent/tool-schema-stability.test.ts`）**：工具 schema 在请求里位于 **token 流前部**，任一字节变了，**从那里起整段前缀缓存全失效**；而「往 description 里顺手插一句动态文案」的代价只在**账单**上看得出来、代码评审几乎不可见。判据 3 条：①两次真实装配（不同 cwd/env）⇒ 每个工具的 `{name,description,parameters}` 逐字节相同；②**重新加载模块**再装配 ⇒ 仍逐字节相同（这一条抓「模块加载时定死」的值，如 `Date.now()`）；③schema 里不许出现本次装配的 cwd。**变异**：往 description 插 `Date.now()` ⇒ **真红**；「插一个两次都一样的环境值」是**等价变异**（不构成违规）——如实记。**边界如实记**：`process.pid`/主机名那种**每个 OS 进程**才变的值，同进程内重新加载看不出来（要真起子进程比对），今天没有消费方要求那条。 —— 来源：pi 并账那批、1
- [ ] **G1-42 MCP 工具按需/延迟加载（tool search；或打包进 skills 的 mcp.json）** —— 注（2026-10-13 第 29 批勘察：**已登记「排低」，且有实测证据**）**：`spec/compat-sirius.md:16/89/117` 三处登记 —— tool_search/ToolSearch **排低（不是不做）**，**触发条件 = 工具面显著增大、或出现「选错工具」**；并且不是拍脑袋排低：**实测 300 次调用、40+ 工具，0 次选错工具**（`:117`）。本仓工具面当前规模下「延迟加载」解决的是不存在的问题。**注（2026-10-14 第 107 批复核，维持未勾）**：claudecode 侧这次实读到了它的**完整形态**（`tools/ToolSearchTool/*` 471+121 行 + `utils/toolSearch.ts` 756 行：`select:` / 关键词 / `+必须` 三种查询、`shouldDefer` / `alwaysLoad`、延迟清单走 system-reminder）⇒ **真要做时形状是清楚的**；但本仓仍是**实测无需求**，且另有一条**渐进披露**已在（`skill` 工具两阶段：listing 只给 name+description、选中才取正文）。**触发条件不变**：工具面显著增大（例如接多个 MCP server 后工具数翻几倍）或出现「选错工具」的实测。**保持未勾**（触发条件未到），**不当事已完成** —— 现状：无（D§15 MCP 只实现 tools）；来源：C§1.7、C§9.1、C§11.1、2
- [x] **G1-43 压缩降级路径主动披露（非适配模型回退规则截断）** —— ✅ **已落（2026-10-14，第 30 批；`spec/compaction.md` 演进节）**：**兜底留痕 + 降级出声**两处 —— ① `compaction/summary` 新增可选 **`summarySource` 四态闭集**（`explicit` / `llm` / `rule` / **`rule-degraded`**）——**把「降级」与「常规规则兜底」分成两个值**（合一个值读侧就分不出「这次坏掉了」还是「本来没用 LLM」，正是 `G10-25` 那条纪律）；② 真降级时经 `warnSummaryDegraded` 出声（`[压缩] 摘要降级：<原因>`）而**常规规则兜底不出声**（否则噪音淹没真信号）。**消费方**：事件在 `daluo log` 可审计 + `daluo run/chat --debug` 多一类「压缩降级 · 规则摘要（LLM 摘要不可用）」（`spec/b1-cli.md` 演进节同步改成**四类**）。判据 **6 条**（`core/test/session/compaction-summary-source.test.ts`：显式 ⇒ `explicit` 不出声 / LLM 成功 ⇒ `llm` 不出声 / 抛错 ⇒ `rule-degraded` + 出声含原因 / 返回空 ⇒ 同样降级 + 出声 / **没给 summarize ⇒ `rule` 且不出声** / 旧事件无该字段照读）+ `cli/test/debug-channel.test.ts` **+1 条**（只报降级那档）。变异 **M1 不记 rule-degraded ⇒ 1 红 / M2 不出声 ⇒ 1 红 / M3 两值合一 ⇒ 2 红 / M4 常规路径也出声 ⇒ 1 红**。`schema.ts` 点名巨石 +10 行已按闸正路入账（`scripts/source-budget.json` notes） —— 现状：有（浅）D§12.2 降级质量极低；来源：C§7.1、C§11.1、1
- [x] **G1-44 符号级 Repo Map（关键类/函数/签名，按重要性裁剪，纳入缓存布局）** —— **已收口（2026-10-14 第 108 批：本片给 `confidence` 补了消费方，升级路径写触发条件）**：**本仓走的是「按需查表」而不是「把 repo map 塞进 prompt 前缀」** —— 索引符号级（`module` 列导出符号 + `文件:行号`）、查询有界（`flow` 按 import 边双向 + `max_nodes`）、且带**陈旧提醒**（`G2-66`）；把图塞进前缀的收益是省一次往返，代价是**预算**与**静默过期**（缓存里的旧结构最坏）。**本片真改动**：`confidence`（`resolved`/`ambiguous`）此前**零消费方** ⇒ 现在 `stats` 报**未解析 N 条**（写「查不到不等于没有依赖」，零条不刷屏）、`module` 多一行**未解析（索引外）**列原文；计数按 `confidence` 算且**只在 `queryStats` 算一次**（渲染侧不再自己 filter `resolved !== undefined`）。判据 +5（`code-graph.test.ts` 2 + 新 `repo-graph-output.test.ts` 4 → 净 +5）、**变异 3/3 真红**（计数不按 confidence / stats 不报盲区 / module 不列明细）。**仍未做**：符号级 `flow`（calls 边 + 桥 ≤1 + `file:*:0` 占位）与重要性排序乘子 —— 触发条件 = 真出现「文件→文件 BFS 找不到目标」的现场（那时先看 `confidence` 输出出来的盲区比例）。**原注保留**：现状：有（浅）D 荣誉提名：repo_graph 需手工建索引且只支持 TS；**注（2026-10-14 Tianshu 深读补证）**：天枢的 `flow` 是**符号级**链路且**限桥 ≤1**（`meridian-indexer.ts:42-52`；`:66-69` 用 `file:*:0` 占位在同一张边表里承载文件粒度），本仓 `flow` 起步即退化为**文件→文件 import BFS**（`code-graph.ts:233-279`）⇒ 升级路径 = calls 边 + 占位 + 桥上限；另 `confidence`（`extracted`/`inferred`/`ambiguous`）本仓**记了但零消费方**（仅 stats 数条数）⇒ **先标注进输出、再谈排序乘子**；来源：C§8.1、C§8.10#2、C§11.1；E§1.2(repo/buildRepoMap)、2
- [x] **G1-45 「系统模型」分层承担压缩与多模态（与主 agent / 专家子代理三层）** —— **已收口（同批，形态不同）**：本仓的分层是「主 agent + 子代理/团队/议会」，**压缩是一次纯补全**（不是第三个模型角色）—— 理由同 `G1-18`（暖前缀 + 定价透明）。**触发条件**：同 `G1-18`；原述：现状：无；来源：C§9.1、C§9.10#4、C§11.1、1
- [x] **G1-46 显式拒绝自动上下文管理（只报告 provider 超限错误）** —— **已收口（同批）**：**「拒绝」这一档已支持** —— 自动压缩在 `if (budget && llm)` 之内 ⇒ **不传 `compactBudget` 就完全不自动管**（嵌入方可选）；而我们自己**默认做**自动管理，因为撞窗口 400 是该轮**彻底失败**。两条路都不静默：不做的调用方拿到 provider 真实错误，做了的每次都有 `compaction/reclaim` 的账；原述：现状：有（深）D§12 daluo 做自动压缩（与该立场相反）；来源：C§8.1、C§8.10#5、C§10.19、C§11.1、1
- [x] **G1-47 跨压缩点的恢复（rewind 从存储会话数据重建历史）** —— ✅ **已收口（2026-10-13 第 27 批）**：压缩**只 append**（旧行全在日志里、被遮蔽的 toolCalls 只是不进投影）⇒ 两个真出口都能跨过压缩点：① `daluo session fork <文件> --at <摘要前 seq>` —— 从**存储数据**重放出摘要之前的历史（`spec/session-tree.md`、`G3-18` 收口时定的口径）；② `daluo session revert --to-message` —— 文件 + 对话一起回到那条消息（`G3-14`，`spec/workspace-rewind.md`）。**为什么做得到**：会话真相 = append-only 事件日志，压缩不删行 —— 这正是本条的前提 —— 现状：无；来源：C§5.4、C§7.1、C§11.4、2
- [x] **G1-48 压缩防抖（thrashing 后停止并报错，不再循环）** —— ✅ **已收口（2026-10-13 第 26 批）**：防抖真接上了 —— **跨轮冷却**（`reclaimCooldown`：门槛 = 上次拒绝时的规模 + 一层绝对地板；检查在**调 `summarize` 之前** ⇒ 冷却期间**零摘要调用**）+ **reclaim 闸**（回收 ≤ 0 或低于地板 ⇒ 不提交；**不 force**），`packages/core/src/session/compaction.ts:220-258`；判据 `core/test/session/reclaim-cooldown.test.ts` + `core/test/session/reclaim-gate.test.ts` + `core/test/session/compaction-reclaim-visibility.test.ts` —— 现状：无；来源：C§1.1、1
- [x] **G1-49 上下文占用可视化（/context、footer 百分比、/usage 命中比例）** —— ✅ **已收口（2026-10-13 第 26 批：三个出口都在，形态不同）**：① **「现在占了多少」** = `measureTokens` 的**单一快照**（锚点 / 表层 / 总账一起交出来）⇒ `GET /tokens` 端点 + `daluo usage` 的「当前压力」行 + Web UI 上下文 chip（「分子优先实测、其次快照」）（`spec/token-meter.md`；判据 `core/test/session/token-meter.test.ts` 19 条）；② **命中比例** = `daluo usage` 的缓存诊断行（命中率 + 三项排查清单，`spec/cache-observability.md`）。**形态不同如实记**：本仓**没有 `/context` 斜杠命令与 footer 百分比**，对应物是上面三条出口 —— 现状：不确定；来源：C§1.6、C§1.9、C§5.1、2
- [x] **G1-50 重放感知的 token/上下文压力服务（anchored baseline 同路由重新计价）** —— ⚠️ **与 `G7-20`、`P1-28` 是同一件事**（同一来源 `F§2B7`）⇒ **已由 `G7-20` 合并收口，本片已落**（`9b71417`）：本条**未曾单独开工，也不再需要开工** —— 同一能力在本仓只有**一份**实现（`session/token-meter.ts` 的 `measureTokens` 单次折叠，锚点沿用 `context-budget.ts` 的来源分级口径），重复开工就会变成第二份逻辑；来源：F§2B7、F§1.1(token-meter)、1
- [x] **G1-51 追加式上下文编辑（定向 omit / replace 某条 early entry，且不改历史）** —— **已收口（2026-10-14 第 108 批：定向 omit 已在；replace 不做）**：**omit 已在** —— `compaction/summary` 的 `shadowedToolCallIds` **按 id 定向遮蔽**被压掉的 tool result、`keepMessages` 定保留窗口，日志行**一条不动**（只 append，投影随之变）。**`replace` 不做** —— 那是「**模型看到的历史 ≠ 日志里的历史**」，与硬不变式（模型可见 ⟺ 已记录 + 每请求从日志独立重建严格比对）直接冲突（同 `G1-02` 的裁定）。**触发条件**：真出现「只想摘掉中间某条大结果、且**不想付摘要那次调用**」的现场 ⇒ 加一个最小的「**只遮蔽、不摘要**」编辑（今天走压缩必付一次 summarize 且要过 reclaim 闸）。原述：**原述**： 现状（2026-10-14 上游复盘**新增**）：**无** —— 本仓 `fold` 是**整表投影**（`session/fold.ts` + `agent/to-llm.ts` 按事件序线性吐消息；`rg "omit|contextEdit|replaceEntry" session/fold.ts` **零命中**），窗口只有**整体** `keepMessages` 尾部保留，没有「按 entry 定向省略 / 替换」的原语。**上游证据（pi 的下一代内核 `durable`）**：`packages/durable/docs/spec.md:257-296` 的上下文派生 10 步 + `ContextEditEntry` + commit `466db0fec`。**触发条件**：出现「只摘掉中间某条大结果、又不动历史头（保缓存）」的真需求时。；来源：2026-10-14 上游复盘（pi durable）、1

- [x] **G1-52 system prompt 作为 surface node（消掉「一个模型可见事实有两个家」）** —— **已收口（同批）**：本仓形态是「**一个事实只有一个家 + 两边都进日志**」—— 静态（会话内不变：起点根/platform/model/项目规范）走 `prompt/system`、会变的那份（当前目录/时间/计划文件路径/上下文用量）走 `context/injected` 动态块，切分由 `spec/system-prompt.md` **决策 6 的判据**定；两边都在日志里（静态只在变时追加、动态整块逐字去重）⇒ 「**模型可见 ⟺ 已记录**」覆盖两边（`request-invariant` 每次请求真跑）。所以本仓**没有**「只在内存里的一家」。**触发条件**：真出现「同一事实两处都在说且漂开」→ 按决策 6 归到唯一一家；原述：现状（2026-10-14 dsh 精读第二刀**新增**）：**无** —— system 由序列化器**拼在 0 号位**（`core/src/agent/request-step.ts:128` 造 `systemMessage`、`buildMessages()` 把它放消息列表首项），`prompt/system` **只落日志、不进 fold** ⇒ 压缩摘要器 / token 计价 / Web 卡片各读一处。**上游证据（dsh）**：`.agents/notes/implemented/2026-09-02-system-prompt-as-surface-node.md` —— `system/message` 进 `SurfaceEventType`，提示词替换**复用既有** `SurfaceOp.replace`，`EpochHeader` 只剩 config/adapterDefaults/tools。**触发条件**：系统提示需要中途替换、或「凭什么算下一轮上下文」长出第二种算法时。；来源：2026-10-14 dsh 深读（system-prompt-as-surface-node）、1

- [x] **G1-53 压缩保留窗口按 token 预算（叠加在条数之上）** —— ✅ **已落（2026-10-14，`spec/compaction.md` 演进）：** **半缺** —— 保留窗口是**按条数**的（`DALUO_SESSION_KEEP_MESSAGES` 缺省 40，`scripts/config-registry.ts:85`；`session/compaction.ts:213` 的 `shadowedToolIds` 也按条数切），**单条消息没有上限** ⇒ 一条 `read_file` 大输出就能让「压完仍然超阈值」（压缩白跑一轮）。**上游证据（codex）**：`compact.rs:63,683-760` —— 替换历史时按 **token 预算**重放（20k 预算，**从新往旧**、单条超限即**截断收手**）+ 摘要恒在末尾。**触发条件**：出现「压缩跑完仍在阈值之上」的现场（此时压缩无收益却照样发生）。；来源：2026-10-14 codex 设计深读（`compact.rs`）、1

- [x] **G1-54 缓存断裂判据改为「实测 `cache_read` 下降触发 + 指纹只作解释」** —— ✅ **已落（2026-10-14，`spec/llm-transport.md` 演进）：** 本仓在**发请求前**就落 `prompt/cache-break`（`agent/request-step.ts:347-365`），纯指纹判据（`agent/cache-break.ts:120`），**从不看 response 的 `cachedTokens` 是否真降** ⇒ 「前缀改了但没打中缓存断点」会**假阳**（把「改了」说成「断了」）。**上游证据（claudecode）**：`services/api/promptCacheBreakDetection.ts:484-495` —— 触发条件是 `cacheRead < prev*0.95` **且** `drop ≥ MIN_CACHE_MISS_TOKENS(2000)`，指纹差异**只用来解释**已发生的下降；`:112-113` 还**按模型排除**（haiku 缓存行为不同，不参与）。**落法**：事件分两半 —— 发送前落 `prompt/fingerprint`，收到 usage 后**再**落 `prompt/cache-break`（带 `prevCacheRead/cacheRead/drop`），**只有真降才算断裂**；`session/cache-observability.ts` 的 `breaksTotal` 随之只数真断裂。；来源：2026-10-14 claudecode 深读（promptCacheBreakDetection 触发口径）、1

- [x] **G1-55 缓存断裂归因补「时效」这一维** —— ✅ **已落（2026-10-14，同 `G1-54` 一批，`spec/llm-transport.md` 演进）：** `agent/cache-break.ts` **无时间字段**，`session/cache-observability.ts` 也无时效概念 ⇒ 「空闲两小时回来」那一次未命中，会被归成「无客户端改动」（= 什么都不报），而真实原因是**服务端 TTL 过期**。**上游证据（claudecode）**：`promptCacheBreakDetection.ts:122-126` 两条阈值（**5min / 1h**）、`:458-463` 用「末条 assistant 消息时间戳到现在」做间隔、`:574-583` 在无客户端改动时按间隔给三种文案（>1h / >5min / <5min 判「大概率服务端」）。**落法**：指纹里加 `sinceLastAssistantMs`（从日志末条 assistant 的 `ts` 推，**不新增状态**），断因枚举加 `ttl-maybe-expired-5m|1h` 与 `likely-server-side`；顺带给归因加降幅地板（与 `G1-54` 同批）。；来源：2026-10-14 claudecode 深读（TTL 归因）、1

- [x] **G1-56 「我们自己刚做过」的预期下降要有抑制通道（归因 ⇄ 回收/压缩接线）** —— ✅ **已落（2026-10-14，同 `G1-54` 一批，`spec/llm-transport.md` 演进）：** 回收 / 压缩（`session/reclaim-gate.ts`、`session/compaction.ts`）会**合法地**让下一轮 `cachedTokens` 下降，但归因侧不知道 ⇒ **自己造的噪声被记成故障**。**上游证据（claudecode）**：`promptCacheBreakDetection.ts:670-687` `notifyCacheDeletion`（置 `cacheDeletionsPending`，`:466-478` 命中则**明确不报警**并打一行 expected drop）+ `:688-699` `notifyCompaction`（把上一轮读数置 null ⇒ 下次只建基线、不比较）。**落法**：本仓已有 `compaction/reclaim` 事件 ⇒ 归因读日志时**看到紧随其后的回收/压缩**即视为预期下降（**不加新状态**，符合原则①）。；来源：2026-10-14 claudecode 深读（notifyCacheDeletion / notifyCompaction）、1

- [x] **G1-57 回收闸补「缓存冷热」维度：冷的时候才清，热的时候别动** —— ✅ **已落（2026-10-14，`spec/compaction.md` 演进）：** `session/reclaim-gate.ts` 的两个地板只回答「**回收量够不够大**」，冷却按 token 增长（`:88-116`）—— **没有任何一处问「现在的前缀缓存还是热的吗」**；同一份清理在**暖**缓存下是负收益（炸前缀），在**冷**缓存下是纯收益（反正要重写）。**上游证据（claudecode）**：`services/compact/timeBasedMCConfig.ts:1-21`（gap 超 60min ⇒ 服务端缓存**必然已过期**）+ `services/compact/microCompact.ts:245-262`（时间触发**短路优先**，且**显式跳过**编辑式微压缩 —— 编辑的前提正是缓存还热）。**落法**：闸的输入加 `sinceLastAssistantMs`（同 `G1-55` 从日志推）+ 服务端缓存期声明（缺省按 5min 保守，可配 1h）；**冷** ⇒ 越过相对地板直接清（绝对地板保留），**热** ⇒ 维持现状。；来源：2026-10-14 claudecode 深读（time-based microcompact）、1

#### G2 工具面（工具语义与边界） —— 62 条

- [x] **G2-01 read 多重护栏（整读上限 / 行数 / null-byte 二进制嗅探 / 输出上限）且每条给可行动引导** —— ✅ **已收口（2026-10-13 第 28 批：四条护栏都在，各带引导）**：`packages/core/src/agent/tools/read-file.ts` 实测四条 —— ① 整读 **256 KB**（`MAX_READ_BYTES`，超了引导 offset/limit 分段读，`:102-106`）；② 单次行数 **5000**（`MAX_READ_LINES`，超限报「请缩小 limit 分批读」，`:111-112`）；③ **null-byte 二进制嗅探**（`:3` 的护栏清单）；④ 单次输出 **100k 字符**（`MAX_READ_OUTPUT_CHARS`，`:138`）。每条都是**可行动引导**而不是静默截断（与 `G2-24` 同一条纪律） —— 现状：有（深）；来源：D§1(read-file.ts:13,16,19,52,61,67,83)、1
- [x] **G2-02 读文件编码探测（GBK/Latin-1/UTF-16，判不了要如实标注）** —— **已落（2026-10-14 第 93 批：`spec/tools.md` 演进节）**：读文件改成**按字节读、按声明解码**，口径与 `net/charset.ts`（`G2-05`）**同一处实现**：①**只认声明** —— BOM（UTF-8/UTF-16LE/BE）+ **文件自己写的** `<meta charset>`（只在 meta 有意义的扩展名上嗅）；②**不认识就如实说** —— 声明本机不认 / 没声明又非合法 UTF-8 ⇒ 正文**最前面**带一行 `[编码] …`（放最前面：尾部按预算截断吃不掉它）；③**不猜**（不试 GBK/Big5）。**顺带修一处误拒**：二进制护栏（null byte）原来在**解码后的字符串**上判，而带 BOM 的 UTF-16 整篇都是 `0x00` ⇒ 正常文件被当二进制拒；改成在**字节**上判 + UTF-16 例外，**不带 BOM 的 UTF-16** 仍拒但消息里指出出路（转 UTF-8 或补 BOM）。判据 8 条，**变异 3/4 真红 + 1 条等价**（如实记：「护栏回到按字符串判」是等价变异 —— 那一档已由 UTF-16 例外接住）。 —— 来源：D§1.1、1
- [x] **G2-03 htmlToText 保留 `<pre>/<code>` 空白或标注「格式已扁平化」** —— **已落（2026-10-14 第 94 批：`spec/web-fetch.md` 演进节）**：取「保留」那一半更好 —— `<pre>…</pre>`（含 `<pre><code>`）**先挖出来**（占位符），里面只去标签 + 解实体、**不折叠空白**；正文照旧折叠；最后换回去、前后各留一个换行。`<pre>` 是 HTML 里**唯一**在渲染时真的保留空白的元素（代码示例/目录树/ASCII 图/对齐表格都在里面），而「读网页拿到一段代码」正是 `web_fetch` 最常见的用法 —— 此前被压成一行 = 模型照着错格式改。**行内 `<code>` 刻意不一并保**（如实记：浏览器在行内同样折叠空白，替它保是造出正文里没有的格式）。判据 6 条、**变异 4/4 真红**。 —— 来源：D§1.4、1
- [x] **G2-04 工具支持 PDF/二进制（或明确报不支持）** —— **已收口（2026-10-14 第 96 批：`spec/tools.md` 演进节）**：取「明确报不支持 + 指路」那一半 —— ①`read_file` 对 `.pdf` 点名「**不解析 PDF**」（硬解出来的是排版碎片，喂给模型比不给更坏）并给可执行出口（`pdftotext <file.pdf> - | head -200` / `mutool draw -F txt`）；②通用二进制那条消息补两句出口（不带 BOM 的 UTF-16 怎么办 + `strings <file> | head -50` 看可读片段）；③**`web_fetch` 的非文本响应**按**是什么**给各自的出口（PDF ⇒ 先下载再转文本；图片 ⇒ 下载到磁盘再 `read_file`；别的 ⇒ 看文本形态或下载后转），此前只有一句「仅文本类」。判据 7 条、**变异 5/5 真红**。 —— 来源：D§1.4、G#15、C§7.2、3
- [x] **G2-05 响应体尊重 `Content-Type: charset=`** —— **已落（2026-10-14 第 67 批：`spec/web-fetch.md` 演进节 + `core/src/net/charset.ts`）**：此前固定 `Buffer.toString('utf8')` ⇒ GBK/Big5 页面到模型手里是乱码且**一声不响**（静默 mojibake）。三条口径：① **只认声明**（`Content-Type` 的 `charset=` 优先 → HTML 头部 `<meta charset>`/`http-equiv` 嗅探 → BOM 最权威 → utf-8）；② **不认识就如实说**（ICU 缺表时按 utf8 解 + 说明进**模型可见正文**）；③ **不猜**（未声明又非法 UTF-8 时不做「试 GBK」的猜测，只如实标注）。判据 9 条（charset 6 + 真 GBK 回环 2 + 工具转达 1）、**变异 7/7 真红**。 —— 现状：无（固定 toString('utf8')）；来源：D§1.5、1
- [x] **G2-06 grep 两套正则方言一致化（rg 在场 vs JS RegExp 兜底）** —— ✅ **已收口（2026-10-13 第 28 批：不做全等价，改成「明文 + 记档」）**：rg 在场走 ripgrep、缺席走**纯 Node 兜底**（同进程、不 spawn）；**正则方言如实翻面** —— 兜底用 JS `RegExp`，**编译失败给明文 error**（「内置兜底用 JS RegExp 方言」），**已知分叉逐条记档**（兜底**不读** `.gitignore`、symlink 内文件看不见；`node_modules`/`.git` 的显式忽略两边一致）（`spec/grep-glob.md:74-78`）。上游要「一致化」；本仓的答法是**两套方言并存但差异不静默**（与「缺账不当 0」同源） —— 现状：有（浅）；来源：D§1.2、1
- [x] **G2-07 edit 多级降级寻址（精确 → 忽略行尾空白 → 两侧 trim → Unicode 标点归一）** —— **已落（2026-10-14 第 92 批：`spec/edit-tool.md` 演进节）**：引擎原来只认逐字精确匹配。现在**五级**（精确 → 行尾空白 → 两侧空白 → **缩进归一**（本仓多走的一级：缩进对不齐是模型抄上下文最常犯的错）→ 标点归一），**先用最严的那一级**、每级都要求唯一（或 replace_all 的全部）命中、**用过的级别如实报给模型**（`edit`/`multiedit` 成功文案带「用了降级匹配：X」）。降级那一路是**整行序列**匹配（只动命中的那几行）；`old_string` 尾部换行先剥（否则凭空多一个空行去和文件末尾空元素对上 —— 实测踩到，两处本该 ambiguous 的被误判成唯一）。判据 14 条（含「精确命中时不许降级」的负控），**变异 8/8 真红**。 —— 来源：G#9、G§3#10、G§1.2#1、2
- [x] **G2-08 edit Replacer 级联 + 相似度兜底（阈值 0.65）** —— **已收口（2026-10-14 第 92 批：`spec/edit-tool.md` 演进节）**：**级联**那一半见 `G2-07`（五级降级）；**相似度**那一半本仓只做**指路**：全都对不上时找最像的等长窗口（阈值 **0.65**，与上游同一个数），在错误里点名「**最像的是第 N-M 行**（相似度 x），差在第 K 行：期望 `…`，实际 `…`」。相似度**逐字符**算（编辑距离 / 较长者，逐行平均 + 提前退出）—— 不用「行级命中比例」是因为它对「4 行里 2 行各差一个字符」只给 0.5（低于阈值 ⇒ 指不出来），而差一个字符恰恰是最常见的现场。**不做的**：上游在阈值处**直接应用**模糊匹配，本仓**不替模型改** —— 差一个字符的两段代码可能是两个完全不同的分支，静默改错位置是编辑工具最坏的失效模式。 —— 来源：G#9、G§1.3#1、1
- [x] **G2-09 edit 三态守卫（old==new 拒 / 0 次 not found / 多次 ambiguous）** —— ✅ **已收口（2026-10-13 第 28 批：三态 + read-first 全在）**：`packages/core/src/agent/tools/edit-core.ts` 实测 —— ① **old==new 拒**（`:26`「old_string 与 new_string 相同（无改动），检查是否忘了改 new_string」）；② **0 次 not found**（提示可能文件已变、先 read_file）；③ **>1 次 ambiguous**（提示用 replace_all 或加更多上下文）（`spec/edit-tool.md:55-56`）；外加 **read-before-edit 只读门**（dispatch 层维护「已 read_file 集合」，未读即拒，`spec/edit-tool.md:18`） —— 现状：有（深）；来源：D§1(edit-core.ts:21-38)、2
- [x] **G2-10 edit read-before-edit（含「哪些 Bash 查看命令算读过文件」）** —— **已落（2026-10-14 第 80 批：`spec/tools.md` 演进节）**：read-first 门早就在（write/edit 须先读过；`file-gate.ts` 的 readSet + mtime 防陈旧），缺的正是后半句「哪些 Bash 查看命令算读过」。落法：dispatch 在**结果预算之后**补一次记账，**三条件全成立**才算 —— ①命令是「整份查看一个文件」（`整份查看的文件()`：单段、无管道/重定向/连接符/变量/命令替换、程序 `cat`、恰好一个非选项参数；`head`/`tail`/`sed -n`/`grep` 这类**局部视图一律不算**）；②那次调用成功；③结果**完整到达模型**（没被换 stub、没有内联省略标记）。记账 = `readSet.add` + `recordFileState({op:'read', viaShell:true})`：满足 read-first、防陈旧照旧、而 **`viaShell` 的戳不参与 read 去重**（一次 `read_file` 不该因为「之前 cat 过」被换成「内容未变」stub）。判据 5 条（纯函数识别 + cat⇒write 放行 + 截断不算 + 管道不算 + 不去重）、**变异 4/4 真红**。 **残余如实记**：只认 `cat` 且单参数；`bat`/`less`/`sed -n` 等不算 —— 宁多读一次，也不把局部视图当整份（那一侧错是盲覆盖）。 —— 来源：C§1.2、C§1.10#3、C§11.2、2
- [x] **G2-11 edit 引号规范化匹配并反向应用到 new_string（保排版风格）** —— **已收口（2026-10-14 第 94 批：`spec/edit-tool.md` 演进节的裁定）**：**匹配那半已落**（`G2-07` 的 `标点归一` 级：文件里是弯引号、`old_string` 用直引号也对得上）；**反向应用那半不做** —— 那等于**静默改写模型交出来的内容**（它写 `new_string` 时说的是「这里要变成这个」，替它把直引号换成弯引号是它没要求的改动）。风格不一致是**看得见**的小代价，静默改内容**看不见**（回去看 diff 才发现）。**触发条件**：真出现「排版风格不一致被反复提出来」时再谈，且该做成**显式开关**（`preserve_typography`）而不是默认行为。 —— 来源：G§3#6、1
- [x] **G2-12 edit 唯一性约束 + `allow_multiple` + `instruction` 语义描述** —— **已收口（2026-10-14 第 79 批）**：①**唯一性约束**早在（`edit-core.applyEdits`：0 次 not found / >1 次 ambiguous 且给「加更多上下文或 replace_all」的指路）；②**`allow_multiple`** 在本仓叫 `replace_all`（同义，且 `multiedit` 逐条也带）——不做第二个同义开关；③**`instruction` 语义描述**本批补上：`edit` 与 `multiedit` 每条 edit 都收可选 `instruction`（一句话说「这次改什么 / 为什么」），**唯一消费方 = 权限确认文案**（低档位下写文件走 ask；用户手上只有路径与工具名时看不出在批什么）—— `multiedit` 的多条说明**去重 + 上限 3 条 + 余数**，别把提问撑爆（`spec/policy.md` / `spec/edit-tool.md` 的演进节待补）。判据 3 条（说明进 ask / multiedit 收敛 / 工具面真暴露该参数）、**变异 5/5 真红**。 —— 来源：C§5.2、C§11.2、2
- [x] **G2-13 结构化补丁工具 `apply_patch`（含 `@@` 上下文定位、EOF 优先）** —— **已收口（2026-10-14 第 98 批：`spec/edit-tool.md` 演进节）**：**核对后发现本仓早就判过「不做」**（`spec/edit-tool.md` 决策记录与 Out of Scope、`spec/compat-sirius.md` 对账表都写着「apply_patch/notebook 不做」），本片把三条理由**拿今天的代码复核**并补上真缺口：①「一处调用落多处改动」= `multiedit`（多文件多条、按序应用、先全量校验再写）；②「重复片段全改」= `replace_all`；③「`@@` 上下文定位」= `old_string` 本身就是上下文 + **五级降级寻址** + **相似度指路**（`G2-07/08`）；④「EOF 优先」那种消歧启发式本仓**刻意不抄** —— 要求唯一（不猜）比猜一个位置更可解释。**真缺口是消息**：歧义时只说次数、不说位置 ⇒ 现已升级为**点名「第 N 行、第 M 行」**（最多 10 处，超了写「等 N 处」），降级那一路同样点位置。**触发条件**：真出现「模型反复因 `old_string` 不唯一而卡住」时再谈 —— 第一步是给 `edit` 加**锚点参数**，不是引入整套补丁语法（新语法 = 新的一类写法错误）。判据 +2、**变异 4/4 真红**。 —— 来源：G#9、G§1.2#1、2
- [x] **G2-14 中段截断（head+tail 保留）+ 截断自证（原始 token 数/总行数）**（2026-09-21 已落，见 P0-06） —— 现状：有（浅）D§1 头截断 + 落盘 + 预览；来源：G#10、G§3#11/12、G§1.2#3、2
- [x] **G2-15 截断附「结论禁区」警告（禁止从残缺输出推断架构）**（2026-09-21 已随 P0-06 落地） —— 现状：无；来源：E§3#10、1
- [x] **G2-16 两级预算（单结果 + 单消息聚合 200k）+ 按最大块优先替换**（2026-09-21 复核：`spec/result-budget.md` A/B 两级均已实现，见 P0-06 相关实现） —— 现状：有（浅）D tool-result-budget 单结果 + 每批；来源：G#11、G§3#23、1
- [x] **G2-17 空工具结果注入占位符（防 prompt 尾部空块触发停序列/整回合零输出）**（2026-09-21 已落，见 P0-07） —— 现状：无；来源：G#11、G§3#21、1
- [x] **G2-18 bash 超时自动转后台（不死进程）+ 回写 task id 与输出文件路径** —— **已落（2026-10-14 第 73 批：`spec/bash-background.md` 演进节）**：到点了先别杀 —— 把 child 交给 `backgroundRegistry().adopt`，**超时前已收到的输出一起交出去**（为此前台那一路从 `execFile` 换成 `spawn` 自己收流；`execFile` 只在退出时给输出，交接时拿不到中途的）；之后输出与状态由后台接着收（接线共用 `接上()`：同一份有界窗口、同一张退出码语义表）；回给模型的是「已超过 Ns ⇒ 转后台：task-K」+ `task_list`/`task_stop` 用法 + **超时前已收到的输出**（本仓的「输出文件路径」= 结果预算层的溢出落盘 + taskId 这条查询路径，不另造文件）。**没有 cwd** ⇒ 退回 `G2-46` 的收树（行为与从前逐字一致）；交接时把沙箱 `profilePath` 的清理责任转给后台那侧（否则 `finally` 会在它还被用着时先删）。判据 3 条（超时⇒不杀且**随后查得到它真跑完的那份输出** / 转后台后 task_stop 能停 / 无 cwd 退回 killed(timeout) 不进后台表）、**变异 5/5 真红**。**设计代价如实记**：跑不完又没人停的任务会一直跑到结束（或下次启动收尸）——换来的是「不再丢一次运行」。 —— 现状（原）：有（浅）D§1 120s/600s 超时 + 后台模式，但超时不转后台；来源：G#12、G§3#4；C§1.2、C§11.2、2
- [x] **G2-19 bash 三段式输出预算（成功内联 30k / 失败 10k head+tail / 5GB 杀进程）** —— ✅ **已收口（2026-10-13 第 29 批：换成统一预算 + 50/50 头尾，形态不同）**：① **不按成功/失败分档** —— 本仓把「三段式」换成 **dispatch 统一预算**（A 级单结果 50k 字符缺省 + B 级每批聚合），**分档会引入两套口径**（`spec/result-budget.md` 决策 2）；② **失败关键行仍保住** —— 截断是 **head+tail 50/50**（`truncateMiddle`），注释里写明理由：「工具的**结论与报错几乎总在输出末尾** —— stack trace 最后一行、`FAIL`/`error:` 汇总行、`N passed / M failed`」，**只留头等于把最有用的部分丢掉**（`tool-result-budget.ts:106-118`）；③ **内存爆掉就杀** —— `maxBuffer = 64 MiB`（`bash.ts:25`），超了 Node 直接杀子进程（比上游的 5GB 保守得多） —— 现状：有（浅）D§1 工具结果预算；来源：C§1.2、C§1.10#5、C§11.2、1
- [x] **G2-20 命令语义表：exit code 不是布尔（grep exit 1 = 无匹配）** —— ✅ **已落（2026-09-21，`0400cd8` + `909a0cb`）**：`agent/command-semantics.ts`（否定退出码表 + 末段程序启发式 + 透明 wrapper 剥离）+ bash 成功结果 + **事件级** `exitSemantics`（不过结果预算）+ 完成门 `isGenuinePass`（既不算失败也不算通过）；判据 +37、变异 8（退出码均 1）。见 `spec/tools.md` Further Notes「退出码不是布尔」与 `spec/a2-plan-goal.md` A2b-2、本文件末「G2-20 落地」；来源：G#14、C§1.2、C§11.2、2
- [x] **G2-21 只读命令白名单的参数级永久排除（-x/--exec/-S/-F 等，各带原因）** —— ✅ **已落（2026-10-14，`agent/unsafe-flags.ts` + `spec/policy.md` 演进）：** 注（2026-10-13 第 28 批勘察：**真缺口 —— 只有程序级白名单，没有参数级排除**）**：本仓的只读白名单是**程序级**的 —— `SAFE_READONLY_PROGRAMS = {cat, ls, pwd, echo, head, tail, wc, grep, rg}`（`packages/core/src/agent/policy.ts:82`；两个消费点**应用方式不同**，见 `spec/policy.md:136/346/362`）；**没有任何「危险参数」排除表**（`rg --exec|参数级|永久排除` 在 `policy.ts` 里**零命中**）。上游点名的那类参数（会把只读程序变成执行 / 写 / 绕过的 `-x`/`--exec`/`-S`/`-F` 等）在本仓**没有被单独拦**。**触发条件**：接 `find -exec` / `sed -i` / `less` 这类「同程序、参数决定语义」的用法，或出现一次真绕过时（届时按上游做法**每条参数带原因**入表）。**不勾** —— 现状：有（浅）D§3 SAFE_READONLY_PROGRAMS 10 个程序硬编码；**注（2026-10-14 ZCode 首读补证）**：实装形状可直接抄 —— 每个安全 flag 声明**取值形态**（`SafeFlagValue = "{}"|"EOF"|"char"|"none"|"number"|"optionalString"|"string"`，ZCode `core/src/tool/handlers/bash-readonly-policy-types.ts:1`）而不是「flag 名集合」，分析器据此**跳值 token**（这正是 `grep -e PATTERN FILE` 骗过白名单的原因）；另加 `respectsDoubleDash` / `allowCompactNumericCountFlag` / `commandOnly` / `regex` + 逐命令的 `additionalCommandIsDangerousCallback`；表按域拆文件（flags-file/git/process/text / argv-* / git-subcommands-*，20+ 文件）⇒ 落这条时照这个形状拆表，别只加一张「危险 flag 黑名单」。；来源：G§4、1
- [x] **G2-22 死循环检测 `doom_loop`（同工具同输入重复 3 次触发 ask）** —— ✅ **已收口（2026-10-13 第 28 批，形态按本仓决策收窄）**：重复触发链在，但**第 3 次是「提醒」不是「ask」** —— 两层：① `agent/repeat-reminder.ts` 的 advisory 三档 `[3,5,8]`（只提醒、不否决、不改写调用）；② `repeat-guard` 在**连续 12 次完全相同调用**时硬停（`stopReason: 'repeat-loop'` + 说明写进返回文本，`spec/repeat-reminder.md:50/61`）。**为什么不是 ask**：spec 明记了这条决策 —— 低档 advisory 是「先给模型自纠机会、零误伤」（换参 / 跨工具交替的正当长任务不该被拦），且非交互场景（server / mcp）**没有 ask 通道**可用 —— 现状：不确定；来源：C§3.2、C§3.10#2、C§11.2、1
- [x] **G2-23 Read 原生支持图片 / PDF / Notebook** —— **已落（2026-10-14 第 96 批：`spec/tools.md` 演进节）**：**图片** —— `read_file` 认四种图（png/jpg/jpeg/gif/webp）并把它登记进 `tool/result.images`（就是 MCP 截图工具走的那条视觉管道，`read_file` 只是补上「本机文件」这个源头）：登记的是**引用**（path 就是文件本体，不复制不 base64）、真发不发由 `planToolImages` 按「模型声明不声明视觉」定、正文**如实说清**这一点（没声明时请求里会有说明 + 怎么开）、超上限**不缩图**而是报错并给 `sips`/`convert` 命令、**不做 OCR**（直说）。**PDF** —— 见 `G2-04`（明确报不支持 + 指路）。**Notebook** —— `.ipynb` 本来就是 JSON 文本，`read_file` 现在就读得到；「按 cell 编辑」是结构化编辑（`G2-30`），本片不越界。判据 7 条、**变异 5/5 真红**。 —— 来源：G#15、C§1.2、2
- [x] **G2-24 阅读上限「抛错 vs 截断」的实测取舍记录** —— ✅ **已收口（2026-10-13 第 28 批：取舍记录在 spec 里，且走的是第三条路）**：本仓**既不抛错、也不静默截断** —— 超限额**落盘 + `persisted-output` stub**（模型可 `read` 续读完整）（`spec/result-budget.md`：缺省 50k 字符、工具声明更小取 min、`Infinity` = 永不落盘；**工具不再各自截断**——bash 的 `capOutput` 贴片已移除）；`read_file` 自己的语义护栏（256 KB / 5000 行 / 100k 字符）同样是**引导式**而不是静默截断（见 `G2-01`） —— 现状：有（浅）D§1 同类取舍（返回引导文案而非静默截断）；来源：G#16、G§3#1、1
- [x] **G2-25 代码模式（模型写一段 JS 代替 N 次工具调用 + 沙箱与资源预算）** —— **已收口（2026-10-14 第 102 批：`spec/workflow.md` 演进节的裁定，只读核对）**：**不做**，三条理由都落在本仓已写死的取向上：①上游那两件是**独立子系统**（codex 嵌一个 **V8 isolate**；opencode `codemode` **6,436 行**）—— 零依赖取向下「嵌 JS 引擎」不是加封装；②**它的卖点正好是绕开我们唯一的围栏**：代码模式要「在**进程内**直接调工具」，而本仓沙箱是 **OS 级**（seatbelt/bwrap）——模型写的代码要碰世界就得过那道围栏，进程内工具 API 恰恰是绕它的路（与刚钉的「沙箱只有一处缝隙」结构门冲突）；③「写一段程序替你干 N 件事」在 OS 围栏里**已经能做**（`write_file` + `bash` 跑 `node script.js`，且如实受档位/沙箱约束）。④声明式等价物 `workflow` 已在，且**更可审计**（DAG + 事件溯源可回放 + 交付证据门/复现门）。**触发条件**：真出现「工具往返次数成为瓶颈」时，第一步是**量一次**（轮数/往返 token 占比），然后**扩大 workflow 的表达力**（条件分支/循环/节点间数据传递），而不是引 JS 求值沙箱。 —— 来源：G#17、G§1.2#1、2
- [x] **G2-26 工具 schema 目录由真实 boot 生成 + completeness guard** —— **已落（2026-10-14 第 82 批：`spec/tool-registry.md` 演进节）**：新 `daluo tools [--json]`（`cli/src/tools.ts`）—— 直接调 `assembleTools()`（**真实装配**：内置 + LSP + MCP + 记忆 + 检索 + 终端 + 提交 + 计算机使用 + 代码图，受 env 影响），导出 `{名字, 只读, 能力, 参数数, 一句话}`；与 doctor/ports/log 同档（本地只读、不需要凭证）。**「completeness guard」在本仓守什么（如实记）**：本仓**刻意不做静态工具清单**（`mcp/server.ts` 的原话：*工具清单两处维护必然漂移*；架构闸还拦「UI 里硬编码工具名」），所以没有「静态表与真实 boot 对账」这件事可做 —— 守卫改盯**两个会真漂的地方**：①**导出面 ≡ 装配面**（名字集合逐条相等 + 无重名：少列/多列/改大小写都红）；②**目录质量**（每条非空 description + `parameters.type === 'object'`）；③人读形态的条数与实际行数一致（不是「JSON 有、文本漏几个」）。判据 3 条、**变异 3/4 真红 + 1 条等价变异**（`toLowerCase()` 改不动结果——工具名本来就全小写，如实记）。 —— 来源：F§2C12、1
- [x] **G2-27 工具调用超时是「协作式 deadline」且用 `timeoutOf` 作用域化，避免误读外层超时** —— **已收口（2026-10-14 第 92 批：`spec/tool-registry.md` 演进节的核对）**：**归因那一半早就在** —— 每层各产各的具名超时（`tool-dispatch: <工具> 执行超时（Nms）`、`LlmTimeoutError`、bash 的 `killed (timeout)`/转后台、子代理的判死文案），且工具拿的是 **AbortSignal**、**外层 signal 会转发进来**（外层收工内层跟着收）；而 `timeoutOf` 那种「往上翻找是哪层的错」在本仓**没有这个问题**（超时在产生它的那一层就具名，没有多层包装）。**缺的那一半**：`tool.timeoutMs` 是**静态时长**，与外层剩余预算无关（「声明 600s、外层只剩 10s」靠的是外层 abort 转发，不是内层主动缩短）。**触发条件**：出现「内层吃光外层预算」或「上层要按超时**归属**分支」的现场时再排（第一步是给 `runToolWithDeadline` 传**绝对 deadline**）。 —— 来源：F§2C13、F§3#3、1
- [x] **G2-28 重复调用告警链（阈值 [3,5,8] 分级、提醒体积受限、检测键用完整规范化参数）** —— ✅ **已收口（2026-10-13 第 28 批：逐条对上）**：`spec/repeat-reminder.md` 与实现实测**逐条吻合** —— ① 阈值 `[3,5,8]` **逐级升级**（gentle → detailed：点名工具 + 连续次数 + 规范化参数预览，`:25`）；② **提醒体积受限**（只带参数预览，不灌原文）；③ 检测键 = **完整规范化参数**（深层 key-sort 后 stringify ⇒ 仅属性顺序不同视为同一调用，`:19`；参数一变即重置 ⇒ 零误伤，`:61`） —— 现状：无；来源：F§2C14、F§3#4、2
- [x] **G2-29 持久 PTY 作为独立工具面（open/send/read/signal/close/list）** —— **已收口（2026-10-14 第 101 批：`spec/web-terminal.md` 的「仍未做」条目就地更正 + 只读核对）**：**工具面早就落了** —— `agent/tools/terminal.ts` 的 `terminal` 工具**六个动作全在**（比当初设想的三个多出 `signal`/`close`/`list`），装配在 `assembleTools`（`assembly.ts:114`），判据 9 条（`terminal-tool.test.ts`）。当初记的两件事逐条对上：①**门** —— 工具声明 `interactiveShell: true`，policy 两处专支（`policy.ts:302/413`）+ **逐组合对账判据**（同 profile × plan × 后端可用性下，终端与 bash 判定必须一致）；②**沙箱同一条缝隙**（`sandboxLaunch` 的 inner + 结构门「沙箱只有一处缝隙」；无后端时**如实报 none**）。另有两条当初没写的纪律也已落：**会话钉档**（开时钉 `shellTier`，之后每次 send/signal 都比一次，窄了即拒，对齐 dsh）与**归属构造性**（私有 registry，够不到网页面板开的会话）。⇒ TODO 的「现状：有（浅）…模型工具面是一次性 bash」是**旧注记**（写在那一片落地之前），本条据此收口。 —— 来源：D§18、2
- [x] **G2-30 结构化编辑与视图工具（str-replace-editor / notebook-edit / codesearch）** —— **已收口（2026-10-14 第 100 批：`spec/edit-tool.md` 演进节，只读核对）**：①**str-replace-editor**（上游是**一个**多命令编辑器）：本仓**刻意拆成三个职责清晰的工具**（`spec/edit-tool.md` 决策记录「edit 只管改」）—— `view`=`read_file`、`create`=`write_file`、`str_replace`=`edit`（唯一匹配 + **五级降级寻址** + 相似度指路）与 `multiedit`（多文件多条）；**`insert`（按行号插入）不做** —— 行号会漂，本仓用**锚点**（同一件事更稳的写法）；**`undo_edit` 不做**（工具面：模型自己知道刚写了什么；用户面另有 `daluo rewind` 与 `session revert` 两条真路径）。②**notebook-edit 不做**（与 `apply_patch` 同一条既有裁定，`spec/compat-sirius.md` 对账表明写）：`.ipynb` 就是 JSON 文本，`read_file`/`edit` 直接用；按 cell 的结构化编辑是**又一套格式**（多一套就多一类「像但跑不通」的错）；**触发条件**：真出现「反复改坏 .ipynb」→ 第一步是**写前 JSON 校验**，不是新工具。③**codesearch 已覆盖且分得更清**：`grep`（文本、含 gitignore 与每文件上限）/`glob`（路径）/`repo_graph`（**符号与依赖结构**：stats/module/who-imports/flow，引用带 `文件:行号`）/`session_search`（历史会话）；上游那个是**外部服务**形态，零依赖取向不引，触发条件写清。**顺带修一处 spec drift**：`spec/edit-tool.md:16` 那句「不引入 multiedit」早被本仓自己的实践推翻（批3 `73d783c` 落了 multiedit）—— 保留原句留痕 + 就地标注，不再当依据。 —— 来源：F§2C16、2
- [x] **G2-31 发现层工具不经过 shell（打包 ripgrep 走 subprocess）** —— **已收口（2026-10-14 第 85 批，只读核对 + 一条裁定）**：①「不经过 shell」**早就满足**：`grep-glob.ts` 用 `execFile('rg', …)` **直起**（没有任何 `bash -c`），要沙箱时包 `sandboxLaunch(ws, { readOnly: true, inner: { command: 'rg' } })` 的 inner 形态；②条目里的另一半是「**打包** ripgrep（vendored 二进制随产品分发）」—— 本仓**不打包**（`spec/tech-stack.md` 的零依赖取向 + 已有纯 Node 兜底 `nodeGrep`/`walkFiles`，且兜底有判据）。**触发条件**：兜底路径在真实使用中被证明不够用（慢到影响任务，或行为差异大到让模型误判）时，再考虑 vendored rg 或加依赖 —— 那时按「引依赖」的既有流程过一遍（本仓对引依赖的默认立场是不引）。 —— 来源：D§1、1
- [x] **G2-32 按 token 预算的读工具 + 精确续读坐标与全文 token 数** —— ✅ **已落（2026-09-21，`aa069be`）**：超预算读 → 截断到**行边界** + `TruncatedReadEnvelope`（`nextOffset`/`totalLines`/`totalTokens`/`remainingLines`/`hint`），按坐标接力**无重叠无空洞**拼回全文（真跑一条）；超宽单行仍如实报错（给不出坐标就不假装截断）。判据 +4、变异 3（退出码均 1）。见 `spec/result-budget.md` §6、本文件末「G2-32 落地」；来源：F§2B10、F§3#17、1
- [x] **G2-33 工具结果溢出落盘（spill）+ 精确省略元数据（exact/unknown，且不把权限失败折进 truncated）** —— ✅ **已收口（2026-10-13 第 29 批）**：① **spill 真在** —— 超限额 ⇒ 落盘 `<cwd>/.daluo/tool-results/<toolCallId>.txt` + 正文换成 `<persisted-output>` stub（含**绝对路径**与头尾预览，模型可 `read_file` 续读完整）（`agent/tool-result-budget.ts:198-215`）；② **exact/unknown 的对应物** —— 落盘**成功** = 有文件引用（exact，可续读）；落盘**失败/无产物根** = **内联省略**（明确写「完整输出**未落盘**……不要从这段部分输出推断整体结论」）且标 `rawLen = null`「不可再压」（`:93/216-217`，**绝不留全量原文**）；③ **权限失败不会被折进 truncated** —— 本仓的权限拒绝是**结构载荷**（`code: 'policy-denied'`，见 `G10-25`），不是一段被截断的文本 —— 现状：无；来源：F§2B11、F§3#7/11/28、1
- [x] **G2-34 工件层 artifact：超阈值落盘 + 结构化摘要 + read_section 回读 + 完整性校验** —— **已落（2026-10-14 第 76 批：`spec/result-budget.md` 演进节）**：第四格 = **落盘指纹**（产物旁写 `<id>.txt.meta.json` = `{sha256, bytes, lines}`，`fileHash` 与增量失效同一口径）+ **读侧比对**（`read_file` 拿整份文件算指纹，不符就报「工件损坏」并指路「重跑产生它的那条命令」）。**切片读也验**（校验读整份文件、不随 `offset/limit` 跳过 —— 大产物只能切片读，那正是最需要验的一档，判据专钉）。**没有侧车就不验**（老产物/普通文件 —— 不假装能验天下所有文件）。**指纹侧车跟着主件走**：`daluo gc` 收孤儿产物时侧车一起收、半截产物（侧车在、主件不在）单独收 —— 否则 `shapeOk` 会把它当「没形状的垃圾」拒删、每轮报一次。**不是安全机制**（指纹与文件都在本地，不承诺防篡改，只挡意外损坏）。判据 7 条（产物/侧车建立、改写、截断、切片读、无侧车、gc 成对、半截）、**变异 4/4 真红**。 —— 原述：四格缺一格（完整性校验）
- [x] **G2-35 大工具结果落盘 + 2000 字节预览 + `<persisted-output>` 包装 + 幂等写（flag wx）** —— ✅ **已收口（2026-10-13 第 29 批；幂等靠唯一命名，不用 wx）**：`PREVIEW_CHARS = 2_000`（`tool-result-budget.ts:23`，对齐上游 2KB）+ `<persisted-output>` 包装（`:143-149`，模板见 `spec/result-budget.md` §4）+ 落盘进产物根（`agent/runner.ts:195` 缺省 `cwd/.daluo/tool-results`）。**「幂等写（flag wx）」的对应物**：文件名 = **`<toolCallId>.txt`**（`:202/238`）——toolCallId 每次调用唯一 ⇒ 不会撞已有文件，**不需要 `wx`**。**如实记**：本仓没写 `wx`，所以**同一 toolCallId 重算会覆盖**（正常路径不会发生：每次 dispatch 的 id 都是新的） —— 现状：无；来源：G§1.1#5、G§3#3、1
- [x] **G2-36 工件损坏就明说（ArtifactCorruptionError + 「re-read source」指令 + 范围读硬顶）** —— **已落（2026-10-14 第 76 批，与 `G2-34` 的第四格同一笔）**：「损坏就明说」= 读侧指纹不符时返回 error 「工件损坏：… 与落盘时记下的指纹对不上（记的是 X，现在是 Y）——**别拿它当依据**：重跑产生它的那条工具命令（或改用源头文件）再读」（上游的 `ArtifactCorruptionError` + re-read source 指令在本仓的落点）；「范围读硬顶」那一半早在（`read_file` 的 256 KB / 5000 行 / 100k 字符三道上限）。 判据见 `G2-34` 同一组（改写/截断/切片读三条都断言「明说」+ 指路）、**变异 4/4 真红**。 —— 原述：真缺口（与 G2-34 的完整性校验同一件事）
- [x] **G2-37 同路径并发写直接拒绝 + 失败路径 destroy 流并 unlink 临时文件** —— **已落（2026-10-14 第 68 批：`spec/file-write.md`）**：①**同批重复写同一路径 ⇒ 后出现的直接拒**（带结构化码 `duplicate-write-in-batch`，文案点名「同一批里有另一个调用也要写它」；正控：同一批写**不同**路径照旧都跑）—— 并发写都报成功是最坏的状态，串行只保证不截断、不解决「一方覆盖另一方且两边都成功」；②失败路径的等价物 = **清掉自己的 tmp**（本仓不用流式写 tmp，所以没有 stream 可 destroy：`G2-38` 的 catch 里 `unlink(tmp)`）。判据 +2（真 runner 一批两条写同一路径 / 不同路径正控）。来源：I#23、I§4#10、1
- [x] **G2-38 原子写（同目录 tmp + rename）与失败清理** —— **已落（2026-10-14 第 68 批）**：新 `core/src/agent/tools/atomic-write.ts`（三工具共用）：建父目录 → 同目录 `<名字>.<8hex>.tmp` → `rename`；**权限位沿用目标原有的**（原子写不该抹掉可执行位）；**失败清自己的 tmp**；**只清同一目标且 >1h 的老 tmp**（新鲜的绝不碰，可能别人在写）。与 `session/storage/atomic-file.ts` 明确分工（那管配置类一次性快照：`fsync` + `0600`）。判据含**真原子性的判别式**：已打开的读句柄仍读到旧内容（`rename` 换 inode，就地写会在同一 inode 上改内容）。来源：I#23；E§3#1；G§3#5、3
- [x] **G2-39 文件写入串行化队列（key = canonical path，软链解析后）** —— **已落（2026-10-14 第 68 批）**：复用既有 `workspace/keyed-serial.ts` 的 `byKey`（不另造队列）；**键 = 规范性路径**（存在取 `realpath`，不存在取 `realpath(父)+basename` —— 否则软链别名各排一队）；`edit`/`multiedit` 的**「读 → 算 → 写」整段进串行段**（丢更新的病根就是拆开：两边各读同一份底稿）。判据含并发两个 edit 两处改动都在、12 个并发整份写终态 = 最后一个、软链别名与真身同键。来源：H§2.1#4、H§4#15、1
- [x] **G2-40 文件变更订阅做 UI 增量（watcher + taskId 隔离多订阅者 + awaitWriteFinish 去抖 + 忽略清单）** —— **已落（2026-10-14 第 86 批：`spec/file-watch.md`）**：`core/workspace/watch.ts`（`文件订阅集`）**一个根一条 OS 监听**按订阅扇出（N 个订阅者 ≠ N 条监听，判据钉「起监听只被调一次」）+ `taskId` 是隔离键（每条变更原样带回、各订阅各有各的单调 `seq`）+ 去抖（缺省 300ms，同上游 `awaitWriteFinish` 的档；按**整根**静默窗口，代价如实记「一直在动的树不出声」）+ 忽略清单（`.git`/`node_modules`/… 按**路径段**匹配，**在盘面就掐掉**，订阅者自带清单只影响自己的投递）；服务端 `/watch`（SSE，与 `/events` `/live` `/terminal/events` 同族；`session` 仍过同一道路径门 ⇒ 越界 400）+ 页面增量（预览只对「就是你正看的这份」判 `gone`，上层目录只报 `change` 交回 `/file-version` 探针；文件树只重取受影响的**已展开**层并把展开态**认回来**；变更页去抖重取）。**kind 只有两档**（`change`/`unlink`）：没有初始全盘比对就分不出「新建」与「改名覆盖」，宁可少一档也不报判不准的（`path:''` = 平台给不出名字，如实投出去）。**边界如实记**：macOS 递归监听起手必报一条 `filename === basename(根)` 的伪事件（实测，在适配器里掐掉）；递归不可用退回逐目录（不跟软链、目录数上限 1024 ⇒ `truncated` 经 `ready` 帧说出来）；保留 512 条，滑出窗口**或跨订阅的旧游标**一律报 `gap`（`seq` 是订阅内的，不假装续得上）。判据 core 12 / 端点 4 / 呈现 10，**变异 12/12 真红**。 —— 来源：I#25、1
- [x] **G2-41 工作区导出：先预扫体积（超限 413），并把排除清单与原始体积写进响应头** —— **已落（2026-10-14 第 77 批：`spec/session-export.md` 演进节）**：`/sessions/export` 此前 `readFile` 一把梭（几百 MB 的会话会把整份拉进内存并按住事件循环，且**没有任何体积上限**）。现在：①**先 `stat` 再决定读还是拒** —— 缺失 404、体积 > 上限（缺省 64 MiB，`maxExportBytes` 可注入）⇒ **413 + 一个字节都不读**（判据只注入 1 KiB，不写 64 MiB 夹具）；②边界是「**超过**」而不是「达到」（体积 == 上限放行，判据专钉）；③读改**流式**（`createReadStream` → `ReadableStream`，`content-length` 取自 `stat`，字节仍与磁盘逐字一致 —— 既有判据继续绿）；④两个响应头**成功与 413 都带**：`x-daluo-bytes`（原始体积）、`x-daluo-excluded`（排除清单）。**「排除清单」如实写成 `none`**：那是上游**多文件打包导出**（排除 node_modules/.git 之类）的形态，本仓的导出是**单会话文件**、没有任何排除项 —— 如实写 `none`，不留空也不省掉那个头（留空会让人分不清「没有排除」与「这家不报排除」）。**顺带记一笔**：自造的 413 码（`too-large`）会被 `json()` 的词表漏斗拦成 500，必须用词表码 `payload-too-large`（判据当场抓的）。判据 6 条（既有 4 + 超限 413/表头/不读 + 等号边界与成功路径表头）、**变异 4/4 真红**。 —— 来源：I#26、I§4#12、1
- [x] **G2-42 路径逃逸防护（用 path.relative 而非前缀比较，并声明不解析 symlink）** —— **已收口（2026-10-14 第 75 批：只读核对 + 补声明 + 补一条判据）**：这条原本标「有（深）」是**假待做的形状**，按「先勘察再落」核了一遍 —— ①判定**已经是** `path.relative` 而不是前缀（`bash-escape.ts` 的 `withinByString()`：`rel === '' || (rel !== '..' && !rel.startsWith('..'+sep) && !isAbsolute(rel))`）；②而且比条目要求**更强**：字符串判不过时再取真身（`canonicalize` 对已存在部分 `realpath`、不存在尾段接回）重判一次 ⇒ **软链指向界外会被抓住**，「逻辑路径与物理路径指同一处」也不再被误拒（`bash-escape.test.ts` 的「经符号链接」与「真的在外面」两组判据在）。③于是**不做**「声明不解析 symlink」那句（我们已经解析了），改声明**自己的**残余：TOCTOU 与「不存在尾段取不到真身」—— 写进 `spec/policy.md` 的路径包含判定口径节。**补的一条判据**：`isWithinDir('/a/b', '/a/bc') === false`（前缀写法会把它判成在内 —— G2-42 点名的那个坑，现在有判据锁住）。 —— 现状（原）：有（深）D§3 路径门区分只读可及根/写根 + bash-escape realpath 比对；来源：I#27、I§4#13；D§3、2
- [x] **G2-43 CJK 路径下递归删除（fs.rmSync 在中文路径静默不删）** —— **已落（2026-10-14 第 78 批：`spec/session-gc.md` 演进节 + `core/src/workspace/delete.ts`）**：缺口不是「少删了点东西」而是**报告说假话**（`daluo gc` 把还在的计进 `removed`、清理说「已删」而文件仍在）。落法 = 递归删除统一走 **`删目录并核实()`**（`rm` → `existsSync` 再看一眼；**删除器可注入** —— 判据用它造出「返回了但没删掉」那种形状，因为平台根因本机重现不了）。接线三处：`daluo gc`（核不过 ⇒ 计 **`failed`**，侧车计 `refused`，绝不计 `removed`）、终端 rc 目录收尾（核不过 ⇒ **stderr 出声**）、eval 临时目录（同）。**平台根因不在射程**（Node 在 Windows/中文路径上的行为，本机没有 Windows CI 重现不了）：本仓要的是「**静默**不可能发生」。判据 5 条（真删掉 / 删了还在 ⇒ false / 删除器抛错 ⇒ false / gc 注入假删除器 ⇒ 计 failed 不计 removed / rc 只读父目录删不掉 ⇒ 出声）、**变异 4/4 真红**。 **触发条件**：真在 Windows + 非 ASCII 路径上出现「删不掉」时，拿这条判据的失败现场去定位 Node 那一侧。 —— 来源：I§4#18、1
- [x] **G2-44 命令输出流式回显 + 单独 abort 某条命令** —— **已落（2026-10-14 第 87 批：`spec/command-stream.md`）**：①**边跑边推** —— `core/agent/command-stream.ts`（进程内登记，`in-process-state` 逐条声明）+ `前台执行` 新增 `on块` 回调 + dispatch 注入 `input.命令通道`（**注入点选在 policy 之后**，免得任何一次改写把通道弄丢）；帧只有三种：`命令起`/`命令输出`（stdout/stderr 分开）/`命令止`；②**单独停某一条** —— `POST /command/stop`（`命令流().停` 四档：已停 200 / 已结束 409 / 没有这条 404 / 跨会话挡掉），**收的是整棵进程树**（复用 `G2-46` 的 `收`，不写第二套）；③**消费方三处**：`/live` 转成 `{命令: 帧}`（页面工具卡上的实时区 + 「停止这条」，连上时先给在跑快照）、CLI `--stream` 刷 stderr、工具结果如实说「被单独叫停」（**不再折成 `killed (timeout)`** —— 超时该改小任务、用户叫停该问一句、转后台该用 `task_list` 接着查，模型据此做的事完全不同）。判据 core 6 / 端点 2 / CLI 2 / 呈现 4，**变异 13/13 真红**。**边界如实记**：进程内（死即灭）、帧可丢（结果以 `tool/result` 为准）、登记尾部 64KiB / 页面 4000 字符、`已停` = 信号发出而非确认退出、没有通道时一切照旧。 —— 来源：I#22、1
- [x] **G2-45 端口发现（进程树归属判定 + 基线固定为首次快照）** —— **已落（2026-10-14 第 74 批：`spec/ports.md`）**：新 `core/src/agent/ports.ts`（`lsof -nP -iTCP -sTCP:LISTEN` 采集 + 纯逻辑解析/归属/基线差）+ `daluo ports`（CLI，只读、无需凭证，`--json` / `--set-baseline`）。**归属靠进程树**：算「本仓」⟺ 那个 pid 在**孤儿账本记过的 pid ∪ 它们的子孙**里（复用 `G2-47` 的账本与 `G2-46` 的 `子孙pid快照`）；否则一律「别处」——进程名满机都是、端口号只是个数字，按它们认领就会去动别人的服务。**基线固定为首次快照**（`<cwd>/.daluo/ports-baseline.json`）：本机开机就在听的 43 条会淹掉「刚起的那个」，基线一固定就只剩本次会话新长出来的；`*:5173` 与 `127.0.0.1:5173` 按端口号算同一件（地址写法不同不算新）。**采不到就如实说**（lsof 缺失 / win32 ⇒ 非零退出码 + 原因；空输出与采不到是两件事）。判据 9 条（core 5：解析只认 LISTEN 行、归属、基线差/读写、真采 lsof 的归属；CLI 4：本仓段与「新出现」、`--set-baseline` 写盘后不再算新、`--json` 形状、采不到非零退出）、**变异 5/5 真红**。**残余如实记**：只看 TCP 监听；没 cwd 的起法不记账故判「别处」；lsof 格式变只会少列不会误认领。 —— 来源：I#19、I§4#8、1
- [x] **G2-46 tree-kill（杀整个进程组/进程树）** —— **已落（2026-10-14 第 71 批：`spec/bash-background.md` 演进节 + `core/src/agent/process-group.ts`）**：⚠️ 原行尾的「**已复核剔除**」是**过时判断**，本片用探针证伪 —— 实测 `bash -c 'sleep 25 & sleep 25'` 以 400ms 超时跑，工具如实报 killed(timeout) 但**两个 sleep 都活着、PPID=1**。两处「只做一半」都不够：①只杀直接子进程（execFile 的 timeout）⇒ 孙进程全留；②只杀进程组 ⇒ zsh 的 job control 会把 `cmd &` 放进**另一个进程组**（实测 shell 在 pgid A、后台作业在 pgid B），且 shell 一死孙进程 re-parent 到 init、PPID 链断。**落法**：`detached` + **自己管截止时间**（先快照子孙：`ps -Ao pid=,ppid=` 自根 BFS）+ `SIGTERM` 全组与快照 pid + 宽限 250ms 后 `SIGKILL` 再来一遍；**正常退出不碰孙子**（`cmd &` 是有意为之）；抛出的 error 形状逐字不变（补 `killed`/`signal`、`code` 保持 null）⇒ 上层渲染与语义表零改动。判据 5 条（超时不留孤儿 / 中断不留孤儿 / **正常退出不碰故意后台化的** / **忽略 SIGTERM 的孙子也收得掉**（钉 SIGKILL 兜底）/ 子孙快照能手到孙进程）、**变异 4/4 真红**。**残余如实记**：不重定向的 `cmd &` 会吊住前台调用（管继承）——那一路归 `G2-18`；非 POSIX/取不到 ps ⇒ 退化成只杀组；daluo 自己被 SIGKILL 留下的孤儿归 `G2-47`。 —— 来源：I#21、1
- [x] **G2-47 孤儿进程「下次启动先收尸」（PPID=1 + 命令行特征 + cwd 归属三重判定，绝不按端口盲杀）** —— **已落（2026-10-14 第 72 批：`spec/orphan-reaper.md`）**：`G2-46` 收的是「前台超时/中断」那一类；**父进程被 SIGKILL/强退**留下的那类只能下次启动收。落法：`proc-info.ts`（读 pid 事实：Linux `/proc`、macOS `ps`+`lsof`；取不到就收手）+ `orphan-reaper.ts`（旁路账本 `<cwd>/.daluo/processes.jsonl`，append-only、fail-soft、坏行跳过）+ **三重判定才杀**：①还活着 ②**PPID=1**（父还在只是说明任务正常跑着，不该我们收）③**命令行与 cwd 都对得上**（防 PID 复用与跨目录误伤）；任一条不过就收手并在报告里说原因。**绝不按端口/按名字盲杀**——账本给的是**可证伪的所有权**，没有账本就不收。前台命令与后台任务都记账。**cwd 比对要归一**（`lsof` 给真身、记录是产品写法 ⇒ `/var` vs `/private/var` 会把合法归属判成无关，这条判据就废了——本片第二次踩这个坑）。判据 8 条、**变异 6/6 真红**（不比命令行/不看孤儿/不比 cwd/干跑也动手/后台不记账/前台不记账）。 **残余如实记**：非 POSIX 与取不到 ps/lsof ⇒ 收手；只 SIGTERM；没给 cwd 的起法不记。 —— 来源：I#20、I§4#9、1
- [x] **G2-48 沙箱拒绝的归因与自愈（裸报错 → 具名路径 → request_path_access 反灌白名单）** —— **已落（2026-10-14 第 84 批：`spec/sandbox.md` 演进节）**：①**归因**：`看着像沙箱拒绝()`（只认 `EPERM` 家族 / seatbelt deny 文案 / bwrap permission denied；普通业务报错一律不算）+ `sandboxNotes(输出)` —— 在沙箱里跑且输出看着被围栏挡下时，正文末尾补一行「**谁挡的**（`launch.kind`）+ **白名单是什么**（workspace）+ **怎么走出去**（放进工作区或用 `escalate`）」（成功分支也贴：用 `|| echo` 那条判据专钉）。②**自愈**：**指向既有的 `escalate`**（档位 + 用户审批，且升档可回），**不新造 `request_path_access`** —— 那会在档位之外开一条更细的**持久授权面**，而今天没有消费方要求它；**触发条件**：真出现「反复需要工作区外某个固定目录」的现场时，按 R16 `readOnlyRoots` 那种**配置面**解决（一次配置、可审计），而不是给模型新特权工具。判据 3 条（纯函数识别含 4 反例 / 真沙箱拒绝 ⇒ 归因 + 指路 / 负控：无沙箱的同类 EPERM 不许贴归因）、**变异 2/4 真红 + 2 条等价变异**（双守卫互兜 / 正则本就 false，如实记）。 —— 来源：D§3、D§4、1
- [x] **G2-49 工具面四档装配（minimal / frontend / full / taiyi）** —— **已收口（2026-10-14 第 91 批：`spec/tool-registry.md` 演进节的裁定，只读核对）**：先把上游那句抠干净 —— 能落地的只有**数量 + 四个档名 + 「受沙箱与三档权限约束」**：四档**各自装哪些工具没写**、`taiyi` 与 `minimal` 的差异没写、50 个工具的名字/语义/参数一个都没有（`.scratch/agent-gap-research/A-docs.md` §2.1）⇒ **那不是可移植的设计，是一句营销级描述**，不照抄。本仓的等价物是**三条正交机制**：①**能力开关**（`enableSubagent`/`enableWorkflow`/`enableTeam`/`enableLsp`/`enableMcp`）—— 按「这个入口要不要这项能力」切，不由「任务类型」猜；②**档位按效应闸**（`read-only`/`workspace`/`danger-full`）—— 工具在表里但被拒/被问（明确 deny/ask），而不是悄悄不在表里（后者让模型以为没这个能力）；③**模式收敛**（plan 只放行只读工具 + 计划文件窄例外；kick 轮只留 `concludesTurn` 的收尾工具）—— 触发条件是确定的、不靠猜。「装配面到底是什么」本仓**可核**：`daluo tools [--json]` 导出真实 boot 的装配面（`G2-26`，判据钉导出面≡装配面 + 目录质量 + 人读条数）。**真要做**的形态与**触发条件**（工具太多把模型晃花：选错工具/参数反复填错/提示规模里工具 schema 占大头）都写进了 spec。 —— 来源：A§2.1、A§15#6、1
- [x] **G2-50 工具风险分级（low/medium/high × 自主级别）** —— **已收口（2026-10-14 第 92 批：`spec/permission-response.md` 演进节的核对）**：落地形态是**请求方在 ask 那一刻声明风险档**（不是有个叫「风险分级」的模块）—— `RiskLevel` 四档闭集（逐字对齐参考 wire 枚举）+ `policy.ts` 的**每个** ask 分支都给了档（bash 非只读安全命令 medium、目录目标判不出/终端会话 high，**裸跑自动升一档**）+ 上 wire（`ask/requested.riskLevel` → 事件 schema → 前端分层）+ 与**档位正交**（`critical` 不给「本会话总是允许」，plan 只读支一律 `可会话记忆: false`）。TODO 里那句「Guardian 高风险集合是硬编码四元组」说的是**另一件**：Guardian 按**工具名/输入形状**判「要不要审」，不承担「给用户看几档风险」。如实记两处：`low` 档当前无生产者（只读确认不产生 ask）；Guardian 的集合仍硬编码 —— **触发条件**：出现「该审没审/不该审被拦」的现场时再按「工具声明自己的风险」重排。 —— 来源：C§4.2、1
- [x] **G2-51 搜索工具边界参数（respect_git_ignore / max_matches_per_file / total_max_matches）** —— **已落（2026-10-14 第 85 批：`spec/grep-glob.md` 演进节）**：此前阈值全写死在实现里 ⇒ 模型想「连被 gitignore 的一起搜」或「每文件只给一条」都做不到（`head_limit` 是唯一已暴露的）。现在三个参数各自映射 rg 原生开关、**缺省零回归**：`total_max_matches` 在本仓叫 **`head_limit`**（既有）；`respect_git_ignore`（`false` ⇒ `--no-ignore`，缺省 true）；`max_matches_per_file`（`--max-count N`）。**兜底路径也认**（`nodeGrep` 逐行数）。**边界如实记**：`respect_git_ignore` 在兜底路径上**做不到**（纯 Node 遍历没有 gitignore 引擎，本来就只跳 node_modules/.git）⇒ 兜底结果可能比 rg 多，不许当成「配了就准」。判据 4 条新增（真跑 rg：`git init` 后默认看不见被忽略文件、显式关掉搜得到；每文件上限；兜底也认）——**rg 只在 git 仓里套用 `.gitignore`**，这条是判据当场实测出来的。**变异 4/4 真红**。 —— 来源：C§5.2、C§10.5、1
- [x] **G2-52 自文档查询工具（模型可查自身文档）** —— **已收口（2026-10-14 第 99 批：`spec/skill.md` 演进节的裁定）**：核对后「自身文档」在本仓的**运行时形态不是 `spec/*.md`** —— ①那些契约**不进分发物**（`scripts/build.ts` 的 `dist/` 只有 `run.js` + `page.{css,js}`）⇒ 装出来的产品里没有这份文档；而**在本仓工作时**模型本来就能 `read_file`/`grep` 它们（纯文本，`README.md` 也在）—— 不需要新工具。②运行时真正的两面是：**系统提示的行为模块**（`assembleSystemPrompt` 按在场能力渲染，**总在上下文里**、随装配面走）+ **技能**（`skill` 工具两阶段渐进披露：listing 只给 name+description，选中才取正文 —— **`spec/skill.md` 决策 2**，自带分发路径与预算）。⇒ **今天不做**：要做得先解决**分发**（把 docs 与索引进包），否则工具指到真空；而且「按需查自己的说明」这件事已经有更好形态（技能）。**触发条件**：真出现「用户装完之后问『沙箱/记忆怎么配』而模型答不上来」的现场时，**第一步是把那份内容做成内置技能**（走既有分发与披露），不是新做读 `spec/` 的工具。 —— 来源：C§5.9、C§11.2、1
- [x] **G2-53 plan mode 做成模型可调用的工具（enter/exit_plan_mode）** —— **已收口（2026-10-14 第 79 批，只读核对）**：本仓**早有**这对工具（`agent/tools/plan.ts` 的 `createEnterPlanModeTool` / `createExitPlanModeTool`，runner 在装配时注册 —— `runner.ts:936-937`），配套还有：plan 模式**只读护栏**（policy 的 plan 分支：只读工具 + 只读安全 bash 放行、其余 deny/ask）、**行为指引**（`PLAN_PROMPT`：三段走 + 计划文件 + 提交前自检）、**计划文件**路径（`<起点根>/.daluo/plans/<sessionId>.md`，动态块里给出）、以及「kick 轮收走探索工具只留收尾工具」的收敛机制。原记「不确定」是把「上游有没有」当成了「本仓有没有」；实测两条都在（判据见 `plan-mode` / `policy-plan-mode` 一组）。 —— 来源：C§5.2、C§11.2、1
- [x] **G2-54 专有工具：第二意见推理（oracle）/ 跨库检索（librarian）/ 图像生成（painter）** —— **已收口（2026-10-14 第 103 批：`spec/council.md` 演进节的裁定，只读核对）**：①**oracle（第二意见）⇒ 本仓的议会**，而且比「再问一次」更完整 —— `convene_council`/`council_reconvene`/`council_compile_plan`（席位=team 成员、**裁决是显式事件**并可编译成任务板、超时护栏里「某席位超时不影响其他席位与法定人数」）；更薄的「再问一个模型一句」用 `spawn_teammate`/`subagent` 就够，**不需要单独工具**。②**librarian（跨库检索）⇒ 四条既有检索面各管一类**：代码结构=`repo_graph`、文本=`grep`/`glob`、**过去的会话**=`session_search`、**外部知识库/服务**=**MCP**；不造第四套「librarian」（不做内核级「先查哪库」路由 —— 那是提示词/技能的事）。③**painter（图像生成）⇒ 走 MCP，不内建**：core 里零命中（真缺），但**图像回传管线早就通了**（工具结果 `images` → `planToolImages` → 请求里的 image 分片，MCP 工具的产物本来就能被模型看到）；内建要先绑 provider（谁的 key/计费），而本仓对绑外部服务一律「用户自己配」。**触发条件**：真出现「要生成图且用户已配图像 provider」→ 第一步先确认 **MCP 够不够**（大概率够：产物能回传、权限走既有门）。 —— 来源：C§9.2、C§9.10#2、C§11.2、1
- [x] **G2-55 LSP 编辑后诊断过滤（只报本次编辑相关的诊断，避免全仓噪声）** —— **已收口（2026-10-14 第 92 批：`spec/c3-lsp.md` 演进节的核对）**：本仓形态**本来就不会产生全仓噪声**，四条逐条落在代码里：①probe 拿的是**这次 write/edit 的目标 path**，且只在 `meta.fileAccess.op` 是 write/edit 时触发（别的工具一个都不查）；②只报 error/warning（info/hint 滤掉，缺省按 error —— 宁可多报不静默漏）；③两层有界（≤20 条 + ≤1500 字符，超限注记）；④拿不到分得开（超时/不可用/失败各带标记，`G2-58`）。**不做**的：把同一文件里与本次改动无关的**历史**诊断也滤掉 —— 要判「这条是不是本次引起的」得编辑前后各查一次做差集（每次编辑多等一次诊断），收益只是少几条本来就该看到的报错。**触发条件**：真出现「历史诊断把本次那条淹了」的现场时先量条数差再排。 —— 来源：E§1.2、1
- [x] **G2-56 跨进程共享 typecheck 缓存 + 文件锁** —— **已落（2026-10-14 第 81 批：`spec/tech-stack.md` 演进节 + `core/src/workspace/file-lock.ts`）**：两份共享产物此前**都没有互斥** —— ①`tsc --incremental --tsBuildInfoFile <同一份>`（两条 tsc 同时跑会把 buildinfo 交错写坏：下一轮增量反而更慢、甚至读不回来）；②`scripts/code-graph.ts` 写同一个派生索引（而 `repo_graph` 拿它当真回答结构问题）。落法：**独占创建**（`wx` + `{pid,token,at,说明}`，无 TOCTOU 窗口）→ 抢不到就轮询等待 → **到点明确报错**（`锁占用错误`，缺省 60s；**不**静默降级成无锁跑）→ 跑完**只删自己那把**（token 对得上才删）→ **陈旧锁**（持有者 pid 已死）接管并出声，**读不出持有者**的锁**不接管**（宁可等超时也不误删活锁）。接线两处：`npm run typecheck` 改走 `scripts/typecheck.ts`（带锁跑 tsc、退出码原样透传、`DALUO_TYPECHECK_LOCK_WAIT_MS` 可调上限）+ `scripts/code-graph.ts` 的索引写入进同一把锁。**锁是约定不是强制**（绕过这两个入口直接跑 tsc 的进程不受约束，如实记）。判据 5 条、**变异 5/5 真红**。 —— 来源：E§1.2、E§3#6、1
- [x] **G2-57 LSP 操作面（callHierarchy / completion / rename / codeAction / semantic tokens）** —— **已落（2026-10-14 第 90 批：`spec/c3-lsp.md` 演进节）**：**加两个、明确不做三个**。加的：`callHierarchy`（两步协议；`direction=callers/callees` —— 与 `findReferences` **不是一回事**：那条给的是「这个名字被提到的所有地方」（类型引用/注释/同名属性都算），而「**谁真的调用了它**」是改签名之前最该知道的）；`codeAction`（服务端认为这里能怎么修；**只读** —— 应用 WorkspaceEdit 是**写路径**的事，输出里明说「改不改由你决定」）。不做的：`completion`（字符级补全的消费方是编辑器，不是文本模型）、`semanticTokens`（那是**颜色**，文本模型看不到，且常不被实现）、`rename`（返回 WorkspaceEdit = **多文件写**，要过 policy/沙箱/写入纪律，属写路径的另一片）—— 三条都写了触发条件。**顺带修一个真 bug**：`Content-Length` 是**字节数**，客户端却把缓冲攒成**字符串**再按它切/比长度 ⇒ 正文含非 ASCII 时①永远等到超时（`codeAction` 的中文回复当场 15s 超时）或②多咬掉后一帧开头、`JSON.parse` 失败、被当坏消息**静默丢掉**；修法是缓冲按**字节**攒 `Buffer`、切出正文才 `toString('utf8')`（顺带解掉「一个字符跨 chunk」）。判据 4 条新增 + 2 条分帧，**变异 5/5 真红**。 —— 来源：D§16.1、1
- [x] **G2-58 LSP 诊断超时/失败要如实标注（与「无问题」可区分）** —— **已落（2026-10-14 第 83 批：`spec/c3-lsp.md` 演进节）**：以前 `waitForDiagnostics` 超时/连接断都 resolve `null`，`probeDiagnostics` 与「读文件失败/spawn 失败」一起吞成 `null`，probe 再渲染成**空串** ⇒ 模型看到的「无诊断」把三件事混成一件：①等到了、明确**无问题**；②**超时**；③**LSP 根本没答**。修法 = 结果改成**带标记的联合**（`诊断 | 超时 | 未连接 | 失败{原因} | 未配置`），probe 分档渲染：诊断非空 ⇒ 现有块；**诊断空数组 ⇒ 空串**（明确的「无问题」不打扰）；超时 ⇒ 一行「这次没拿到 —— 别当「无问题」」；未连接/失败 ⇒ 带原因同上；**未配置 ⇒ 空串**（这条路没开，不是失败）。判据 2 条（silent server 握手照答但从不推诊断 ⇒ 超时标注；命令不存在 ⇒ 不可用带原因）+ 既有超时/关闭断言改标记；**变异 5/5 真红**。 —— 来源：C§16、C§11.2、2 —— 原述/尾注：：有（浅）2.5s 超时静默返回 null；来源：D§16.2、1
- [x] **G2-59 LSP server 自动探测 / 健康检查 / 会话内重启** —— **已落（2026-10-14 第 88 批：`spec/c3-lsp.md` 演进节）**：①**自动探测**（`lsp/detect.ts`）—— 看**标记文件 + 二进制真在 PATH 上（含可执行位）**两条，成立才登记（「配了却注不上线」比没配更坏）；不向上找；登记的配置带 `cwd` = 工作区根（`G2-68`）；**显式优先**（显式排前、全重合的探测项丢掉）；开关 `DALUO_LSP_DETECT`（缺省开，`=0` 回到只认显式配置）。②**健康三态**（`未起`/`就绪`/`死了`带原因）—— `未起` 是懒起的常态不是故障（折成一个布尔就会反复白重启）；`ensure()` 不再把死句柄当连接。③**会话内重启** —— `LspServer.重启()` 清 `opened`/`versions`（不清的话新进程只收到 `didChange`、对没开过的文档等于没内容 ⇒「重启后查什么都是空的」）；工具侧**死过一次就重启一次再试**，两句失败分别说「已重启并重试过一次」/「重启也失败」。消费方：`daluo doctor` 第七项（**不 spawn**，只报配置与 PATH 命中，缺命令点名）+ `assembleTools` 的合并装配（**不手配也能用**这条缺口在产品层真关掉）。判据 4 组（探测 7 / 健康与重启 3 / 装配 5 / doctor 3），**变异 8/8 真红**。 —— 来源：D§16.4、D§16.5、1
- [x] **G2-60 LSP 配置字段可达性（cwd/env/timeoutMs 能真正生效）** —— **已落（2026-10-14 第 83 批）**：`LspServerConfig` 一直声明着这三个字段、client 也一直用（spawn 的 cwd/env、单请求超时缺省），**但解析器不认** —— zod 缺省丢未知键 ⇒ 用户写进 `DALUO_LSP_SERVERS` 的它们被**静默丢弃**（配置写着不生效）。修法：schema 认下（类型不对仍走既有 fail-soft：整段放弃，不半配 server）。判据是「**真的到了子进程**」：`cwd` 用**相对路径的 spawn log** 钉（文件落在配置的工作目录里才算数）、`timeoutMs` 用**不回 initialize 的 server** 钉（配 300ms 就 300ms 左右回来，不是缺省 15s）；解析层 2 条（三个字段解析得出 + 类型不对整段放弃）、可达性 2 条；**变异 5/5 真红**。 —— 来源：C§16、C§11.2、3 —— 原述/尾注：：有（浅）字段存在但解析不认；来源：D§16.3、1
- [x] **G2-61 编辑/写后自动 typecheck 注入** —— **已收口（2026-10-14 第 89 批：`spec/c3-lsp.md` 演进节的裁定）**：本仓这条的**宿主是语言服务器**，不是另起一套 `tsc`：①「写/改之后自动查一次」**早已落地**（`applyPostExecuteDiag` 挂 `tools/post-execute`，只对 `write`/`edit`、只在该文件有匹配 server 时问一次，**绝不 fail 编辑**），且 `G2-58` 之后把「超时/不可用」与「无问题」**分开**说；②「typecheck」由语言服务器提供，本仓**不**在 dispatch 里跑第二次全项目编译（整个项目重编的代价 + 一堆与本次改动无关的错误会灌满工具结果）；③`G2-59` 的自动探测把覆盖面从「手配才有」变成「装了就有」。**触发条件**：真出现「改完这个文件、本地 LSP 看不到项目级类型错」的现场时再排（先看是换 server 还是加一个**显式的** `tsc --noEmit` 工具，而不是塞进编辑路径）。 —— 来源：E§1.2、1
- [x] **G2-62 LSP 作为模型工具面（跳转/引用/诊断）** —— **已收口（2026-10-14 第 89 批：`spec/c3-lsp.md` 演进节）**：三条里**跳转与引用早已是工具面**（`goToDefinition`/`findReferences`），缺的是**诊断** —— 此前模型只在「自己刚写完一个文件」时被后置注入一次（`applyPostExecuteDiag`），**没法主动问**「这个文件现在有没有问题」。本片补上第五个操作 `diagnostics`：复用后置注入那条**同源**的 `probeDiagnostics`（同一个 manager、同一个 `formatDiagnosticsBlock`），四档各说各的 —— 有诊断 ⇒ 块 / 干净 ⇒ `(无 error/warning)`（不是空串）/ 超时 ⇒ 明说「这次没拿到，别当成无问题」/ 没配这个扩展名 ⇒ error **并指路**。判据 4 条、**变异 3/3 真红**。 —— 来源：A§2.2、1
- [x] **G2-63 模型可见的工具结果带 wall-time 头（白名单：shell / IO / Agent / MCP）** —— 现状（2026-10-14 上游复盘**新增**）：本仓工具结果**没有耗时信息**（`agent/tool-result-budget.ts` 的 stub 只报**尺寸 + 总行数**，普通结果原样）⇒ 模型对「这条命令跑了几秒」**没有时间感**，也就无法据此改策略（例如换后台 / 缩范围）。**上游证据（kimi-code）**：`prepend wall-time header to persisted tool results`（commit `0dc4d4fba`）——**只给真会花时间的工具加**（shell / IO / Agent / MCP），廉价本地读不加（否则是纯噪音）。**如实划界**：本仓的耗时**已能从事件 `ts` 派生**（第 32 批已判「不新增派生账」）——本条要的是把它**写进模型可见的正文**，那是另一件事。；来源：2026-10-14 上游复盘（kimi-code）、1
- [x] **G2-64 工具调用与结果的协议层自证（合成断头调用的 error result + 首条 system 领跑）** —— **已落（2026-10-14 第 95 批：`spec/llm-transport.md` 演进节）**：**核对后如实记：主路早在** —— 断头调用有**日志层**闭合（`closeInterruptedTurn`，P0-5，每个 run 开始时把悬空调用补成一条**真事件** `{error: '结果未知…', code: 'tool-outcome-unknown'}`，有自己的 code、与「工具真报错」分得开，幂等且覆盖所有入口）。本片补的是另外两件：①**投影层兜底**（`to-llm.ts`）—— 万一还留着没闭合过的悬空调用，投影也补一条**说明性**的 tool 消息（**不写进日志**：往真相里写一条没发生过的结果才是造假）；②**形状自证**（`请求协议违规(messages, opts?)`，纯函数零 IO：首条 system / 每条 tool_call 在下一条 assistant·user 之前有 tool 结果 / 无孤儿 tool 消息）—— **接线在 `request-step.ts` 且每请求都跑**（与 `DALUO_INVARIANTS` 那条不同：那条要读日志），违反即 throw（比让 provider 回 400 强）。判据 8 条（含「日志层闭合是主路」「投影层兜底且日志没多出 tool/result」「真跑一轮的每份请求体逐份自证」），**变异 4/4 真红** —— 其中一条是「让自证恒报违规 ⇒ 真 run 当场抛」，**证明接线是活的**（不是一段没人调用的空壳）。 —— 来源：F§2C13 同源（pi 并账那批）

- [x] **G2-65 工具变更的模型可见通知 + 可增量 fold 的工具历史** —— **已收口（2026-10-14 第 97 批：`spec/llm-transport.md` 演进节，只读核对）**：①**变更记账早在**（`prompt/system{tools, toolsFingerprint}` **只在变化时**追加，审计 + 缓存归因都要它）；②**模型侧本来就是当轮真相** —— 每轮请求的 `tools` 数组就是当轮完整的一份，`system` 里那些按在场工具渲染的偏好也跟着重算；③**唯一会中途收窄的那一档（kick 轮）有显式说明**（同批 append 一条 `message/user`：「[system 纠正] 本轮**不提供探索工具**：请直接产出计划并用 `exit_plan_mode` 提交」，`plan-guard.ts:135`）⇒ **并账注记那句「模型不被显式告知工具增减」当场证伪**（如实记）；④「可增量 fold 的 tool history」是**性能问题**：本仓每次请求全量纯折，而那条热路径**已挂慢操作探针**（`measureSync('foldToLlmMessages')`，`G8-31`）⇒ **触发条件**：探针实测显示它占请求时延大头时再排（第一步是量一次）。页面/运维要 diff 工具面，读 `prompt/system` 事件即可（不加机制）。 —— 来源：pi 并账那批

- [x] **G2-66 `repo_graph` 索引陈旧检测（编辑后标脏 + 查询前比 hash）** —— **已落（2026-10-14 第 69 批：`spec/code-graph.md` 演进节 + `agent/tools/repo-graph.ts`）**：每条查询把自己**点到的文件**交给陈旧检查，逐个 `readFileSync` + `fileHash` 与索引里的 `hash` 比对（**同一口径**——索引存的就是内容 hash、增量失效用的也是它），不符/读不到就在答案**顶上**加「⚠️ 代码图已过期：…先 `node scripts/code-graph.ts` 重建」；`stats` 不点文件故只给生成时间；**不比全量**（整仓 300+ 文件的读+哈希为一次查询不值，答案错不错只取决于点到的那几个）。判据 5 条、**变异 4/4 真红**（不比 hash / 全量比（会误报）/ 提醒放尾部 / 删了不算过期——最后这条要**两条路一起堵**才红，如实记）。 —— 现状（2026-10-14 Tianshu 深读**新增**）：**无** —— 读侧只校验 `index.version`（`packages/core/src/agent/tools/repo-graph.ts:31-48`），`code-graph.ts` 全文件无 mtime、也不对盘上内容重比；`spec/code-graph.md:55` 自述「工具只做**记录比对**」，实现里**没有任何记录比对** ⇒ **会话内改完文件再查图会静默返回旧行号**，而 `repo_graph` 的全部承诺（引用带 `文件:行号`、闸可验）都建立在索引新鲜的前提上。**上游证据（Tianshu/天枢）**：`src/repo/meridian-db.ts:233-241`（`needsParse(path, hash)`：查 `files.content_hash`，不等 ⇒ 需重解析）+ `src/agent/hooks/meridian-hook.ts:16-23`（`read_file` 成功 ⇒ `indexFile`；`write_file`/`edit_file` 成功 ⇒ `invalidateFile` + `recordEdit`，**强制重解析**并重建 framework / tested_by / calls 三类边）+ `meridian-indexer.ts:171-174`（**读盘与 hash 之前**先判 `available` 早退）。**落点（本仓已有现成件）**：`agent/file-gate.ts:16-20` 的 per-file `stamp{mtimeMs,slice,dirty}` 已在 dispatch 层跟踪「我方 write/edit 后内容已非上次 read」⇒ 编辑后把索引标脏是**同一处**的顺手套；查询前重比不一致 ⇒ 可行动错误（列出改动文件 + 重跑命令）。；来源：2026-10-14 Tianshu 深读（Meridian / repo_graph）、1

- [x] **G2-67 `terminal` 自带 clip 绕过统一结果预算（且丢的是尾部）** —— ✅ **已落（2026-10-14，`spec/result-budget.md`）**：`agent/tools/terminal.ts:27` 有 `TERMINAL_TOOL_MAX_RESULT_CHARS = 32*1024` 与 `clip()`（`:47`），但**没有声明 `maxResultSizeChars`** ⇒ 统一结果预算**永不触发**；且 `clip` 保留**头部**、丢掉**尾部**（`text.slice(0, N)` + 一行截断提示，`:48-50`）—— 对终端增量输出而言尾部才是最新、最有用的那段，与 `P0-06` 的「两级结果预算」口径自相矛盾。**上游证据（codex）**：`unified_exec` 的输出**头尾对半**保留 + 显式 `omitted_bytes`（不静默丢一头）。**落法**：让 `terminal` 走同一套结果预算（声明上限），或至少把 `clip` 改成**头尾对半**并如实报省略量。；来源：2026-10-14 codex 设计深读（`unified_exec`）、1

  - **残余（如实记，未收口）**：`terminal` **仍然**在工具内 cap（32 KiB），这与 `spec/result-budget.md` 的「**为什么不是工具内 cap**」直接相反 —— 本轮只修掉「丢的是哪一端」，没有把 cap 交给统一预算。**先决条件**：先定 `action=read` 的默认页大小与「>32K 走落盘 stub 之后模型怎么接着读」（`read_file` 读 `<persisted-output>` 那条路要够顺），否则把交互式读的输出改成落盘反而是倒退。**触发条件**：`action=read` 一次读满上限的实际现场出现第二次。

- [x] **G2-68 LSP 握手补全（工作区根 + 能力协商 + 初始化参数）** —— ✅ **已落（2026-10-14，`spec/c3-lsp.md`）**：`packages/core/src/lsp/client.ts:138-142` 只发 `{processId, rootUri: null, capabilities: {}}`；`rg -n "workspaceFolders|initializationOptions|didChangeConfiguration" packages/core/src/` **零命中** ⇒ 服务端**没有工作区概念**，而「write/edit 后置诊断」在本仓**已产品化**（`lsp/diagnostics.ts` 在 dispatch 后置探测）—— 能力建在半截握手上。**上游证据（opencode）**：`lsp/client.ts:209-262` 一次带上 `rootUri`、`workspaceFolders`、`initializationOptions`（逐 server 可配）、`capabilities`（`workDoneProgress` / `workspace.configuration` / `didChangeWatchedFiles.dynamicRegistration` / `textDocument.diagnostic.dynamicRegistration`），并在 `initialized` 后按配置发 `workspace/didChangeConfiguration`（`:263-268`）、应答 `workspace/workspaceFolders`（`:200-205`）；根探测另有 `server.ts:48-76` 的 `NearestRoot(include,exclude)`。；来源：2026-10-14 opencode 深读（lsp/client）、1
- [x] **G2-69 LSP 诊断的版本水位与 pull 模型（LSP 3.17 `textDocument/diagnostic`）** —— **已收口（2026-10-14 第 97 批：`spec/c3-lsp.md` 演进节）**：**前半（版本水位）已落** —— waiter 带 `{path, version}`、**版本对不上的 push 直接丢弃**（去抖型 server 的「上一条 DID 的 push」不会记到本次头上），判据在 `wait-diagnostics.test.ts`。**后半（pull）今天不做，理由与触发条件写明**：我们面向的 server（tsserver/pyright/gopls/rust-analyzer）**都推 push**，而正确性那一半已落 ⇒ 做 pull 只多一条路径、无真消费方；**触发条件**：遇到**只提供 pull 的 server**（能力协商里 `diagnosticProvider` 有、`publishDiagnostics` 从不推）时再排，形态是「**先 pull 一次，拿不到再等 push**」（不二选一）。 —— 来源：opencode `lsp/client.ts:499-543`

#### G3 会话与持久化（格式 / 迁移 / 恢复 / rewind / 快照 / 分支） —— 40 条

- [x] **G3-02 未知事件类型的方向感知拒绝 + `ignorable` 信封（「日志比代码新」这一维）**（2026-09-21 已落，见 P0-18） —— 现状：无；来源：F§2A2、F§3#1、2
- [x] **G3-03 增量投影缝（可注册纯 fold 单元 + per-session watermark 缓存 + 变更通知）** —— ✅ **已具备（2026-10-13 复核通过，无需立项；`spec/derived-index.md`）**：三件**都有等价物**（逐条给证据）：① **纯 fold 单元** = `foldEvent`，`EventLog.append` 走**增量投影**而不是每次全量重放（`event-log.ts:154`）；② **变更通知** = `createAgentSession(...).subscribe`（订一次、跨多次 run；`core/test/agent/agent-session.test.ts:64/142/158` 钉住「订到」「订阅者抛错不影响 run」「退订后不再收到」）+ `RunInput.onEvent`（`G9-02`，本次进程新写入的事件流）+ server 的 SSE `/events`（`id = 事件 seq`，断线按 `Last-Event-ID` 续）；③ **per-session 水位** = 三处等价物：`EventLog.lastSeq`（进程内水位）、派生索引的**文件级指纹**（`mtimeNs:size:ino`，**没变就跳过该会话的重投影**，`spec/derived-index.md` C2/C3 钉着「只落后不超前」）、SSE 连接的 `since` 游标（seq 级）。**粒度差异如实记**：本仓的水位是**文件级指纹 + seq 游标**，不是「到 seq N 的持久化偏移」（上游 codex 的写法）——取舍 = C2「构建恒全量」换来的简单与安全（指纹偏弱只会**落后**、不会超前）。**触发条件（写清，免被当漏项）**：若将来出现「**同一进程内对同一会话的高频重复投影**」的真热点，再做「到 seq N」的持久化水位缓存；今天最重的重复投影路径（server 的 `GET /tokens`）**只在首屏与换会话时触发**（`page.js` 的两处 `loadContextWindow()` 调用点，实测不是 per-event 热路径）⇒ 现在做就是**没有消费方的优化**。原述：现状：无（D fold 是全量重放）；
- [x] **G3-04 撕裂 turn 的确定性修复（synthetic closer：TOOL_NOT_STARTED / TOOL_OUTCOME_UNKNOWN / step-end / turn-end，幂等）** —— **已落（2026-09-21，见 P0-02）**： 现状：无（D 只有 torn-tail 截断，无语义级 turn 闭合）；来源：F§2A4、F§3#19、1
- [x] **G3-05 durable inbox（输入队列也是事件，可重放重建）** —— ✅ **已收口（2026-10-13 只读审计第 3 批；见 `TODO-archive/2026-10.md` 的 F）**：入队**就是事件**：`inbox/queued`（另有 `inbox/edited`/`inbox/removed`/`inbox/requeued`）在事件契约里，落盘可重放；`spec/input-queue.md` + `session/inbox.test.ts` 同在。 —— 现状：无（D 输入队列是进程内运行态）；来源：F§2A5、F§3#21、2
- [x] **G3-06 协议化外部会话导入（Claude Code / Codex 历史导入、去重、resync）** —— ✅ **已落（2026-10-13，`spec/external-import.md`）**：**双源解析 + 去重 + resync + 分源统计**（上游 `F§2A6#6` 的 sirius `external-import.ts` + `claude-import.ts` + `codex-import.ts`）。**只映射对话骨架**（Claude `user/assistant` 的 `message.content`、`tool_use`、`tool_result`；Codex `response_item` 的 `message`/`function_call`/`function_call_output`）——映射不了的一律**按类型计数如实报出**（`thinking`/`reasoning`/`attachment`/事件类…）：本仓没有的东西**不编假事件去凑**，而「导入成功」这句话不该让人以为全都在里面了（同一格不重复计数：条目级 before/after 判定）。**去重与 resync 靠源身份 + 游标**：每次导入落一条 `session/imported`（文件 / 格式 / 源会话 id / 条目数 / **digest**），fold 取最新一条（last-wins）；再导入时校验「目标是不是导入来的 / 源文件一致 / **已导入前缀 digest 未变** / 源没被截短」，全过才**只追加新增**；任一条不过 ⇒ **fail loud 且目标一个字节不动**（先校验后副作用）；源没变时再导入 = **0 新增、逐字节不变**（幂等）。入口 `daluo session import <源文件> [--from claude|codex] [--into <目标>]`（自动识别格式，认不出 fail loud；缺值 ⇒ 42；`run.ts` **零位移**）。**真样本人工复核**（只读、不进仓）：12 MB 的 Codex rollout ⇒ 映射 1743 / 跳过 3835；一份 Claude 会话 ⇒ 映射 603 / 跳过 1262，导入产物 1.0 MB、折出请求 `{user:24, assistant:311, tool:268}`。判据 core 10 + CLI 4；变异 **M1 去 digest 校验 ⇒ 1 红 / M2 resync 不按游标切 ⇒ 2 红 / M3 Claude 孤儿结果不查 ⇒ 1 红 / M4 Codex 不映射 function_call_output ⇒ 1 红**。**边界**：外部格式会变 ⇒ 不认识的条目计数跳过（尽力保真、**不承诺等价**）；附件/权限/外部快照/压缩摘要/token 账一律不导入；不做多源合并；**不自动扫用户目录**（显式给路径）。原述：现状：无；来源：F§2A6、1
- [x] **G3-07 行级校验和（sha256 前 16，注释解释为何不用 CRC32）+ 首批同步落盘 + 批写窗口** —— **已落（2026-09-21，`2f61217`）**：`serializeEvent` 每行附 `$sha256`（存储字段，事件本体不含；老日志零迁移）；load 遇到即校验，JSON 合法但内容被改 ⇒ fail loud。写侧两件已有：单事件一次 write+fsync+失败回滚；批量一次 write+fsync（fork 前缀不绕过校验）。判据 +5、变异 3（4/2/2 红，退出码均 1）。见 `spec/jsonl-store.md` 演进「行级校验和」。原述：无；来源：E§2#2、E§3#2、1
- [x] **G3-08 原子写（同目录 tmp + rename，0600）+ 崩溃残留 tmp 回收（按 mtime 超时扫 `*.tmp`）** —— **已落（2026-09-21，`401f262`）**：`atomicWriteFile`（同目录 `wx` tmp → write → fsync → rename → 目录 fsync 尽力而为；0600）+ `cleanupAtomicTempFiles`（只认 `.<8hex>.tmp`、按 mtime 超时清，不误删并行写者）。接入 `saveUserConfig` / `saveSettings`。判据 +8、变异 3。见 `spec/atomic-file.md`。原述：无；来源：E§2#2、E§3#1、3
- [x] **G3-09 写失败回滚到写前 size，且回滚失败不吞掉原始写错误；torn tail 只容忍最后一行** —— 现状：有（深）D§19 log-io.ts:110-137；来源：F§3#20；D§19、2 —— ✅ **已于 2026-10-12 收口（`7236b42`，`spec/jsonl-io-discipline.md`）**：三条性质（写失败回滚到写前 size / 回滚失败不吞原始写错误 / torn tail 只容忍最后一行）**勘察实测本来就成立**，本片**不修、只钉住** —— 三条此前**全仓无判据**（`packages/*/test` 里 0 命中，只有 `jsonl.test.ts:162` 一句场景注释）；新增判据按**失败注入**（写后抛 / sync 抛 / 截断抛 / stat 抛）逐条钉住两条写路径。⚠️ **本片无先红读数（这三条本就成立）—— 红由变异证**（`G9-10` 先例：交付说明里必须点明）
- [x] **G3-10 反向 JSONL 扫描器（从文件尾读最后 N 条，不必全量加载）** —— **已落（2026-10-09，`7537e34`）**：原语 `readTailEvents`（core `jsonl.ts` **文末追加** 182 行、既有 `file:line` 引用**零位移**）—— 从文件尾按 64 KiB 反向块读、攒够 n 条即停（**开销与 n 成正比、与文件大小无关**）；窗口语义（被块边界切断的半行丢弃、回调**在窗口定稿后只发一次**）+ 窗口内 seq 只要求**严格递增**（如实收窄，与 `loadEventsDetailed` 的 `lastSeenSeq` 同口径）+ 版本头只在 `i === 0` 判 + **不承诺「整文件无损坏」**（窗口外的中间损坏看不到 —— 这正是省下开销的来源，有一格正面判据钉它）。真消费方 `daluo log [<会话文件>] [--lines N]`（`packages/cli/src/log.ts`；`--lines` 缺值/非整数/`<1` ⇒ 42、显式会话文件不存在 ⇒ 42、日志损坏 ⇒ 4；载荷摘要 = **纯形状规则、不按 `type` 分支**）。**同源 `P0-28` 合并收口**（只造一份实现）。判据 **23 条**（先红 17 × `AssertionError`，19 条中另 2 条因空桩恰好满足预期）、变异 **20/20 全真红**。见 `spec/session-log-inspect.md`。原述：无；来源：G#27、1
- [x] **G3-12 文件状态快照 / rewind（「回到某回合的文件状态」是一等公民）**（2026-09-21 三片齐，见 P0-12；含 `daluo rewind` 用户入口） —— 现状：无；来源：G#24；F§2H35；C§1.4、C§5.4、C§7.4、C§3.4、C§11.4、7
- [x] **G3-13 影子 git 快照（独立 `--git-dir` 不碰用户 .git、scoped 路径、未跟踪 >2MB 不入、per-key 锁）** —— **已落（2026-10-12，`8a6047b`）**：四条硬约束**全齐**（前三条早随 `P0-8` 落地有判据，第四条「per-key 锁」本片补）。勘察实测**真缺口**：同一 workspace 上**并发打点会丢快照**（6 并发 ⇒ `ok 1 / fail 5`，全死在 `git init` 的模板拷贝竞态 `info/exclude: File exists`），且失败**全无声**（`tool-dispatch.ts:566-570` 丢弃返回值）。落地：新模块 `packages/core/src/workspace/keyed-serial.ts` 的 `byKey`（**进程内**按键串行 —— **排队而非拒绝**，快照是毫秒级本地 git 操作）+ `createCheckpoint` / `restoreCheckpoint` 改成薄入口（原实现 `*Locked` 的 body 一行未改）+ 打点失败**必须出声**（`sideChannelWarn`，本仓旁路降级的唯一出口；`tool-dispatch.ts` **一字未动** —— 它被 `docs/index.html` 按行号引用）。判据 +7（`snapshot.test.ts` **★ 8 并发全成功 / 零串味 / 条数一条不丢** + **★ 并发「打点 + 回退」两侧都不失败**；`keyed-serial.test.ts` 5 条；`mutation-checkpoint.test.ts` **★ 失败恰一条出声、成功不吵**）；变异 **8/8 真红**。见 `spec/workspace-rewind.md` 硬约束④。原述：现状：无；来源：F§2H35、F§3#18；G§1.3#3、G§3#18、2
- [x] **G3-14 消息级 revert / unrevert / cleanup** —— ✅ **已落（2026-10-13，`spec/workspace-rewind.md` 演进「第五片」）**：**一条命令把「文件 + 对话」一起回到某条消息**。真缺口不是「回不到文件态」（第一片就有），而是**两条时间线说不出一一对应** —— 文件侧 `rewind to <hash>`（hash 寻址，用户说不出「哪条消息对应哪个 hash」）与对话侧 `session fork --at <seq>`（只动对话）各走各的。**落法**：① 打点时把**会话位置**写进快照 label（`#seq=<承载这批 tool-call 的 message/assistant 的 seq>`；`tool-dispatch.ts` 里那个 seq **同一个值两处用**：快照 label + 工具执行回执的「出处」）；`CheckpointInfo.seq` 从 label 解析，**旧快照无后缀 ⇒ undefined（零迁移）**，`daluo rewind ls` 有位置就显示 `← 会话 seq N`、没有就不编；② `core/session/revert.ts` 的 `revertToMessage` + CLI `daluo session revert <日志> --to <seq>`。**对齐规则**：`toSeq` 那一刻的文件状态 = **`seq > toSeq` 里最早的那条快照**的内容（快照打在变更**之前** ⇒ 它拍的正是那一刻的磁盘）；`toSeq` 之后一条快照都没有 ⇒ 没有文件类工具改过文件 ⇒ **文件不动 + 如实说明**（不是静默、也不是错误）。**与上游的两处有意不同**（附理由）：不做**原地销毁**（append-only 是硬规则）⇒ 回退 = 把 `[1..toSeq]` 前缀 **fork 成新会话、源逐字节不动**，于是 **`unrevert` 不需要**（没有东西被销毁，CLI 明说「源会话未动：daluo chat --resume <源>」）；**`cleanup` 不做**（物理回收走 compaction / reclaim）。**先校验、后副作用**：越界/不在回合边界 ⇒ 一个字节都不动。判据 core 8 + CLI 4（真 runner + 真影子 git + 真日志）；变异 **M1 取最新而非最早 ⇒ 1 红 / M2 不写位置 ⇒ 5 红 / M3 跳过边界校验 ⇒ 1 红 / M4 dispatch 不传 seq ⇒ 4 红**（其中两格是**被变异逼出来的**：首版「多条后继」与「回合中间」两格都不敏感，补夹具后才真红）。**边界**：快照只覆盖文件类工具，`bash`/手工编辑/别的进程的改动不在其中（与 claude code / gemini 同款明写边界）。原述：现状：无；来源：F§2H35、F§3#6、1
- [x] **G3-15 rewind 的五种粒度动作（恢复代码+对话 / 只对话 / 只代码 / 从此摘要 / 摘要到此）** —— ✅ **五格全落（2026-10-13）**：① 「只代码」= `daluo rewind to <hash> [--path <p>]`；② 「只对话」= `daluo session fork <日志> --at <seq>`；③ 「从此摘要」= 同上的 `--summarize`（把**被放弃路径**摘成摘要带进新会话）；④ 「代码 + 对话一起」= `G3-14` 的 `daluo session revert <日志> --to <seq>`；⑤ **「摘要到此」= 本片 `daluo session summarize <日志> --to <seq>`**（`spec/session-tree.md` 演进「摘要到此」）——产物是新会话：`session/created` + `compaction/summary`（`keepMessages: 0` ⇒ 此刻还没有消息，投影恰好只有摘要）+ **源 `[to+1..]` 原样复制**，于是新会话的 fold 就是 `[前文摘要] + 之后的原文`；前缀里的 tool-call 一并进 `shadowedToolCallIds`（与既有压缩同款纪律），`--to` 必须是回合边界（否则「调用被清掉、结果留在后段」）；出处落 `summarizedSource`（可选字段 ⇒ 既有压缩零迁移）；摘要文本与「被放弃路径」**共用同一份渲染器**（只换区间与省略说明）；空摘要 ⇒ 拒（不硬安）。**源逐字节不动**（同 fork 纪律）。判据 core 6 + CLI 2；变异 **M1 后段不重写 seq ⇒ 3 红 / M2 shadowed 留空 ⇒ 1 红 / M3 去掉边界校验 ⇒ 1 红 / M4 前缀区间取反 ⇒ 2 红**。原述：现状：无；
- [x] **G3-16 checkpoint「重新提议原工具调用」让你选择重跑/修改/忽略** —— ✅ **已落（2026-10-13，`spec/session-lifecycle.md` 演进「把没跑完的调用摆到人类面前」+ `spec/workspace-rewind.md` 第五片）**：**勘察推翻了「现状：无」** —— **模型侧的那半早就有**（P0-5 已把悬空调用闭合为「结果未知」并注入中断提示，而那条 `message/assistant` 含 `tool_calls` **与原参数**、本来就留在请求里 ⇒ 模型自己就能重跑/改参数）；**缺的是人类面**：用户看不见「上一轮哪次调用没跑完、参数是什么」，于是「选重跑/修改/忽略」无从谈起（进程崩溃那种场景最糟 —— 用户根本不在场）。**落法（三处，不新开执行路径）**：① `CloseInterruptedTurnResult.calls` 带回 id / 工具名 / **参数原样**（单一来源 = fold 的 `toolCalls`）；② 提示与人话共用一处 —— `interruptedTurnNotice` 逐条摊出 `· <id> <工具名> <参数>`，参数走**有界**摘要（240 字符上限，超限**如实标「已截断，共 N 字符」**；`calls[].input` 永远原样），人类面报告 `interruptedCallsReport` + 单行 `callDigestLine` 复用同一份实现；③ `RunInput.onInterruptedTurn`（**只在真闭合过时**回调，幂等不吵）+ **五入口同源接线**（run/chat/tui → stderr、mcp-agent → MCP warning、server → `console.warn`）+ `entry-wiring` 一道**引用**门。**回退侧同款**：`revertToMessage` 用快照记的会话位置回查那条 assistant 消息，把「被撤销的那一步原本要跑」的调用放进 `reproposed`，CLI 打印（配合 `G3-14`）。**边界（如实记）**：**本仓不自己执行工具** —— 执行路径只有一条（dispatch + 权限闸 + 决策点 + 结果预算），CLI 另开一条会全绕过；「重跑」由模型在既有工具循环里执行（它手里有原调用与原参数），CLI 负责让这个选择**对用户真实存在**。判据：core recovery +4 / core interrupted-resume 3（真 runner）/ CLI +1；变异 **M1 不返回 calls ⇒ 3 红、M2 参数不截断 ⇒ 1 红、M3 runner 不回调 ⇒ 1 红、M4 revert 不填 reproposed ⇒ 2 红**。原述：现状：无；来源：C§5.4、C§11.4、1
- [x] **G3-17 checkpoint 捕获未被 git 跟踪的文件 + 跨编辑器会话持久 + 主动提示代价** —— ✅ **3/3 全落（2026-10-13）**：① **未跟踪文件确实被捕获**（`workspace/snapshot.ts` 用 `ls-files -o -m -z --exclude-standard`，`-o` = 未跟踪；随后 `git add -A` 再 commit）；② **跨进程/跨编辑器持久**（影子仓库落在 `.daluo/` 下，独立 `--git-dir`，不污染用户 `.git`）；③ **代价可见（本片，`spec/workspace-rewind.md` 演进第六片）**：`snapshotCost({cwd})` **现算**「快照条数 + 影子仓库字节」（`git rev-list --count HEAD` + 目录递归求和；**永不抛**，还没提交 ⇒ `ok:false` + 理由，**不假装「0 条所以没代价」**），`daluo rewind ls` 尾部把这两个数摆出来并写明**关掉的出口**（`DALUO_SNAPSHOT=off`），usage 里也写清代价。**为什么不做成「每次打点都提示」**：打点每批文件类工具都发生（一回合可能好几次）⇒ 每条都提示就是刷屏；且首次提示要进程内一次性标记（得按 `G3-36` 登记进程内状态，为一个提示不值得）。判据 core +2 / CLI +1；变异 **M1 条数恒 0 ⇒ 1 红 / M2 字节恒 0 ⇒ 1 红 / M3 删掉关停出口 ⇒ 1 红**。原述： —— 现状：无；来源：C§7.4、C§11.4、1
- [x] **G3-18 压缩后可回滚到摘要之前的状态** —— ✅ **已收口（2026-10-13 只读审计第 3 批；见 `TODO-archive/2026-10.md` 的 F）**：压缩**不删真相**：`compaction/summary` 是 append 的新事件，被遮蔽的旧行**仍在日志里**（`spec/compaction.md` 明写「fold 仍全量重放（含被 compaction 遮蔽的旧行）」、`_Avoid_: 物理截断日志文件`）⇒ `daluo session fork --at <摘要前 seq>` 即可回到摘要之前。 —— 现状：无；来源：C§7.1、1
- [x] **G3-19 resume 一致性自检（用 checkpoint 的 messageCount 与重建链位置比对）** —— ✅ **已落（2026-10-13，`spec/session-lifecycle.md` 演进节）**：**链不允许静默少一段** —— 三条腿逐条查清：①**中间丢行**走 `seq` 逐条 `+1` 连续性（`jsonl.ts` 审计 B10，早已 fail loud，比上游稀疏 checkpoint 的 `messageCount` **更强**，故**不复刻**它 —— 叠一份「期望计数」等于开第二真相）；②**末行写一半**走 torn tail + `onTruncated`（早已落，CLI ⚠）；③**「比代码新」的条目被跳过**（`ignorable` 信封，P0-6）此前**只接在 `daluo log` 上**，`AgentRunner` 只透传 `onTruncated`/`onAppend` ⇒ **续跑遇到它链少一段而一声不吭**（与 P0-6 原话「跳过必须报告，不许静默」直接冲突）—— 本片补 `RunInput.onIgnored` + 透传（主 run / 成员会话）+ **五入口同源接线**（run/chat → stderr ⚠ / tui → stderr / mcp-agent → MCP warning 通知 / server → `console.warn`）+ `entry-wiring` 一道**引用**结构门。判据：`core/test/agent/resume-consistency.test.ts` 4 条（★如实报出 file/line/type/seq / ★跳过的条目**占 seq**：续写 seq 4、读完仍逐条连续、不进 fold / ★未标 `ignorable` ⇒ **拒跑** / 正控零调用；先红 1，另 3 条本就成立）+ `cli/test/resume-ignored-e2e.test.ts` 1 条**真子进程**（真 `run --resume` + 真 mock LLM：stderr 说清「哪一条、第 4 行」且照常 exit 0）。变异 M1 去 runner 透传 ⇒ core 1 红、M2 去 tui 接线 ⇒ 引用门 1 红、M3 去 run.ts 接线 ⇒ e2e 1 红。**边界（如实记，防被当缺口）**：按行边界的**静默尾截断**（`head -n k`，seq 仍连续、无残行）本仓**检测不到** —— 要检测必须有**外部记下的期望计数**，那是第二真相，本仓不造；这条是**架构边界**，不是待补条目。原述：现状：无；来源：G#25、1
- [x] **G3-20 跨项目 / 跨 worktree resume（识别同仓另一 worktree 直接续，否则给 cd 提示）** —— ✅ **已落（2026-10-13，`spec/workspace-worktree.md` 演进节）**：新增 `cli/src/resume.ts` 并接在 `run`/`chat`/`tui` 的 `--resume` 上 —— **本地优先**（本地真有就逐字不变）→ **同仓其它检出**（`git worktree list --porcelain`，**主检出也在里面**）找到就**直接续**并点名是哪个检出 → **注册过的别的项目**给可复制的 `cd` 指路 → **谁都没有**返回原候选（调用方的「文件不存在 → fail loud」**逐字不变**）。边界：git 不可用/非 git 仓库 ⇒ 那步为空不报错；显式路径原样返回；**未接** `log`/`usage`/`session`/`queue`（仍走本地口径）。判据 5 条、**真 git 两检出夹具**（含"反方向也成立"）。 —— 现状：无；来源：G#26、1
- [x] **G3-21 session fork / branch（历史复制到新 session ID，原会话不变）** —— ✅ **已收口（2026-10-13 只读审计；见 `TODO-archive/2026-10.md`）**：由 `forkSession`（`core/src/session/lifecycle.ts`）+ `daluo session fork [--at <seq>] [--summarize]`（`cli/src/session.ts`）+ `core/src/session/branch-summary.ts` 覆盖——同族 `G9-17`（会话树/分支/分支摘要）已勾。 —— 现状：有（浅）D 有 session fork，无文件态回滚；来源：C§1.4、C§4.4、C§6.4、C§11.4；G#24、4
- [x] **G3-22 会话树 + 分支摘要（回退不是删除，被放弃路径也留摘要）** —— ✅ **已收口（2026-10-13，验收映射补齐 ⇒ 勾；`spec/session-tree.md`、`G9-17`）**：**实现**：`session/tree.ts`（`sessionTree`/`childrenOf`：跨会话血缘树、孤儿当 root、坏日志成环不死循环）+ `session/branch-summary.ts`（`branchSummaryText` **确定性**渲染被放弃路径）+ CLI `daluo session children|tree` 与 `daluo session fork --at <seq> --summarize`。**验收映射**（逐条对判据）：`core/test/session/tree.test.ts` 8 条（三层树归位 / 孤儿当 root / 环不死循环 / 自环 / 空输入 / 排序不随输入顺序漂 / `forkedFrom` 随节点带出 / 直接子会话 = children）+ `cli/test/session.test.ts` 的 `children`、`tree`、`fork --summarize`（新会话日志里真有摘要且折出模型可见消息）、「切割点已是末条 ⇒ 明说无被放弃路径、不硬安空摘要」、「不带 `--summarize` 行为不变」⇒ **`G3-22` 由 `G9-17` 合并覆盖，映射已补齐**（路线图 §待办回填审计 的那条「暂不勾」解除）。原述：现状：有（浅）D 事件溯源 JSONL + fold 可直接叠加树结构；来源：H#29、1
- [x] **G3-23 会话工作区体系（来源徽标 / 临时会话分组 / 隔离根占用一览 / 排序键改创建时间）** —— ✅ **四件齐（2026-10-13）**：① **排序键改创建时间 = 已落**（`spec/web-ui.md` 决策 23 演进节）：行新增 `createdAtMs`（首事件 ts 权威、读不到回落文件名），服务端与页面**同一把键**（创建时间倒序 + 并列按文件名码点序 ⇒ 确定性），`lastActiveMs` 仍如实显示但不再当排序键；手工顺序仍最高优先；判据 `session-order.test.ts`「★ 活跃不让列表跳」（**改动前实测红**：旧行为给 a,c,b）+ `ui-sidebar.test.ts` 的 `flatRows` 改按创建时间并把变异对照扩成两条。② **隔离根占用一览 = 已落**（本片；`spec/workspace-worktree.md` 演进节）：`daluo worktree ls --usage` 给每个隔离根的占用 + 合计 + **清理出口指路**；量的是**工作树目录本身**，**如实写明**「git 对象库与父仓共享、不计入」；缺省 `ls` **不量**（大仓会慢，不给最常用路径加成本），`--usage` 配别的子命令 ⇒ 42；目录字节统计抽成 `workspace/dir-size.ts` 的 `directoryBytes`（与 `snapshotCost` **共用一份**），字节格式化同样只写一份；判据 core +3 / CLI +2，变异 M1/M2/M3 全真红（M3 命中「缺省 ls 不量」的正控）。③ **来源徽标 = 已有等价物**：行上已有工作区名（`sws`，含「目录不在了」）+ 归档徽标 + `session/labels` + `forkedFrom`（树里显示「自 哪份@哪条」）；缺的只是「临时会话/默认工作区/启动目录」那种三档命名徽标。④ **临时会话分组 = 非本仓形态**：daluo 的「临时会话」是 **agent 内部的团队成员会话**（`tempPeersDirIn(projectDir)`，不进人类会话列表）——不存在「临时会话在侧栏的固定分组」这件事。**项目分组顺序 = 本仓有意不同**（上游固定名称序；daluo 是用户可排 `daluo workspace move` + 活动根置顶，更强）。原述：现状：不确定；来源：A§6.4、1
- [x] **G3-24 归档与删除语义分离（/archive 保留 transcript，/delete 永久删）** —— ✅ **已收口（2026-10-13 只读审计第 2 批；见 `TODO-archive/2026-10.md` 的 D-8）**：两半都在：归档 = CLI `daluo session archive|unarchive`（**文件不动**，只翻日志里的状态位）；永久删 = `POST /sessions/delete` → `rm(file)`（页面**两步确认**，注释明写「删的是唯一真相：不可逆」）。 —— 现状：不确定；来源：C§2.4、1
- [x] **G3-25 会话与目录绑定、并行必须走 worktree** —— ✅ **已收口（2026-10-13 只读审计第 2 批；见 `TODO-archive/2026-10.md` 的 D-8）**：两半都在：会话目录**绑 cwd**（`cwd/.daluo/sessions`，`project-paths.ts`）+ 并行隔离走 worktree（`spec/workspace-worktree.md`，同族 `G3-26` 已勾）。 —— 现状：不确定；来源：C§1.4、C§11.4、3
- [x] **G3-26 worktree 隔离作为会话能力（create/remove/reset + 具名错误）** —— **已落（2026-09-22，`d68473e`）**：引擎 `workspace/worktree.ts`（`createWorktree`/`listWorktrees`/`resetWorktree`/`removeWorktree` + **八类具名错误码**）+ CLI `daluo worktree ls|create|reset|remove`（用法/人话/稳定退出码 **0/2/1**）。建在**仓内** `.daluo/worktrees/<name>`、默认 detached（不造分支）；`remove` 遇未提交改动**拒删**（不静默丢工作）；`reset` = `reset --hard` + `clean -fd`。判据 16 条、变异 7 条；见 `spec/workspace-worktree.md`。来源：F§2H36、F§1.2(sirius worktree)；C§10 补充、4
- [x] **G3-28 线程跨端续接（web/CLI/桌面/移动共享同一线程，`T-` ID）** —— ✅ **已具备（2026-10-13 复核通过，无需立项；口径已收窄）**：本仓的「线程 id」= **会话日志文件名 / `sessionId`**，而**四个入口共享同一份日志**：`daluo run`/`daluo chat`/`daluo tui`/`daluo mcp` 与 **web 服务**都用 `.daluo/sessions/<name>.jsonl` 那一份（CLI `--resume <basename>` 与 web 的 `/chat {logFile}` 是**同一个文件**）。判据在 `packages/server/test/server.test.ts`：`:134`「POST /chat → 会话落盘可重放（created/user/assistant）」、`:146`「wire 形态：`logFile` 返回**会话文件名**——续跑原样传回即可」、`:148`「会话落 `.daluo/sessions`（**同 CLI 约定**）」、`:160`「`/chat` 带 `logFile` → 续跑（同 session 历史，第二条 user 追加）」。⇒「换一个入口接着同一个线程聊」今天就是真的（CLI 聊一半 → 侧栏里找到它 → 接着聊）。**口径收窄（如实记）**：上游的「跨端」含**跨设备**（移动/桌面经云端同步）——那半边**不在本仓形态内**（见 `G3-27` 移出的理由：本仓刻意只有本机 loopback 服务）；本仓的「端」= 上面那四个入口。原述：现状：无；来源：C§9.4、C§11.4、1
- [x] **G3-30 JSONL 崩溃安全（header 与首个事件写进同一次 append；恢复时以分片为真相、索引只当缓存；三种损坏分别处理并记 notes/repaired）** —— 现状：有（浅）D§19 版本头 + fsync + torn tail；**第三条（「三种损坏分别处理并记 notes/repaired」）已落（2026-10-09，`aabd254`）** —— 会话日志的修复动作留下**可查的旁路账本**（`<sessionFile>.repairs`）+ 两个真消费方（`daluo log --repairs` / server 列表 `repaired: true`）；三种损坏都有交代（torn tail 记 `repaired`；seq 非单调**已是 fail loud**；「首行非 header」在本仓**不是损坏类** —— 版本头可选、老日志无头照读）⇒ **该条已收**；另两条（header 与首事件同次 append / 恢复以分片为真相、索引只当缓存）不在本片射程、仍未做，见 `spec/repair-observability.md`；来源：I#28、I§4#2/3、1 —— ✅ **余两件已于 2026-10-12 收口（`7236b42`，`spec/jsonl-io-discipline.md`）**：**① header 与首事件同次 append** —— 会话侧（`jsonl.ts`）本就把版本头 / torn-tail 分隔换行并入同一 payload 单次 write，但记忆 / 工作区侧（`log-io.ts`）是**最多三次 write**（版本头、补换行、事件行）⇒ 空文件首次 append 留出「只写了版本头就崩」的窗口（header-only 文件被读侧当「0 事件的空日志」**静默**接受）；本片把两处都收成「**一次 write + 一次 sync**」+ 版本头生成**单一来源**（`jsonl.ts` 导出 `versionHeaderLine()`）+ 失败必 `close`（`stat()` 挪进 `try`，此前它在 try 之外 ⇒ 抛错时句柄漏关）+ 一张 `JSONL_LOGS` 注册表（三种真相日志 × 七个纪律点逐条表态）与**双向穷尽守卫**；**② 恢复时以分片为真相、索引只当缓存** —— **本仓不适用**（全仓无「分片 / 日志轮转」概念，一种日志 = 一个文件），等价物「派生索引不得进真相路径」已由 `G3-35`（`spec/no-second-truth.md`）的传递闭包守卫覆盖；判据 24 条（先红 9 条：4 真缺口 + 5 空注册表桩）、变异 10/10 真红
- [x] **G3-31 「先落盘，失败则内存与 seq 都不前进」——磁盘是真相，内存是投影** —— **已具备（复核通过，无需立项）**：`appendLines` 在 `fsync` 成功后才更新内存 `events`/`lastSeq`/`fold`，失败回滚到写前 size；`EventLog.append` 在 `await appendEvent` 之后才推内存态。原述：有（深）D§19 先落盘 fsync 再投影；来源：I#29、1
- [x] **G3-32 记录器绝不抛（所有记录方法包 safe()，失败降级 warn）** —— ✅ **已落（2026-10-10，`eb445d3`，`spec/side-channel-fail-safe.md`）**；勘察实测与立项记账（「现状：不确定」）**方向对、缺口更实**：不是「没有 safe()」，而是**三种写法并存、两种是错的** —— ① **会打崩主流程**：`recordRepair`（`jsonl.ts:708-720`）在非 `ENOENT` 时直接 `throw`，被 `repairTornTailRecorded`（`jsonl.ts:750-768`）逐层 `await`、最终在 `EventLog.restore`（`event-log.ts:100-103`）的截断分支被调 ⇒ **一份旁路账本写不进去会让整次会话续跑失败**（明明会话日志完好无损）；② **静默吞**：`tool-result-budget.ts` 两处落盘失败各有兜底（退内联是对的）却**一声不响**，产物根 `mkdir` 失败（`:268`）同样静默退 A-only；③ **确需 fail loud**（对的那种）：`atomicWriteFile` 写配置真源、失败必抛。落地：新 `packages/core/src/session/storage/side-channel.ts`（`safeSideChannel(what, fn, warn?)` 唯一组合点 + `sideChannelWarn` 唯一 warn 出口 + `WRITE_SITES` 写盘调用点分类注册表 **9 文件 / 11 调用点**，四档 role `truth`/`side-channel`/`tool-artifact`/`user-file`）+ 接线两处真消费方（`recordRepair` 整体交给 `safeSideChannel`；工具结果两处落盘 + 一处 `mkdir` 改经 seam，**兜底语义逐字不变**、只多一条 warn）+ 守卫 `packages/core/test/session/storage/side-channel.test.ts`（**双向穷尽**：检测器实测 ⇄ 注册表，漏一条即红；+ `role` 保真 / 三条防塌陷自证 / 条目保真 / 检测器自证正负例）。判据 **17 条**（守卫 11 + 修账端到端 4 + 工具结果端到端 2）、变异 **10/10 真红**（kill matrix 实测打死 18 条判据、零红变异 0 条；含**一条补洞** —— M3「把 warn 前缀换成 `[sidechannel]`」首版存活，因为 seam 那两条判据用**导入的常量**断言、**自指**了 ⇒ 补「前缀是**字面** `[side-channel]`」这条判据，不是改判据去迁就）。`jsonl.ts` 用**净零位移**改（导入区 −1/+1 相抵、`recordRepair` 正文 +2），只有 `719` 之后 +2 ⇒ `spec/corruption-policy.md` 里 `readRepairs` 定义行号 `723 → 725` 同笔更新。见 `spec/side-channel-fail-safe.md`。原述：不确定；来源：I#30、1
- [x] **G3-33 冻结的线上契约文件（只放类型与常量、不 import 内部实现、只增不改；全量 payload 不进通道用 seq 回查）** —— ✅ **已落（2026-10-13，`spec/framed-transport.md` 演进节）**：契约面早已成立（`@daluo/protocol` 零依赖、`exports` 只公开根、未公开深导入由架构闸 P3 判违规），本片把**三件事都变成机械判据**并对第四句给出如实定论。① **冻结面 = 类型成员 + 常量值 + 值侧签名**：新 `scripts/protocol-surface.ts` 用 TS 编译器枚举 `src/index.ts`，类型记 `成员名 → 「?: 类型」`（联合类型记各成分 ⇒ 「删字段」与「加一条新消息」可区分）、常量记**值**（**含常量算术**：`DEFAULT_MAX_FRAME_LENGTH = 16*1024*1024` ⇒ 记 16777216 —— 只认字面量的话，把上限从 16 MiB 改成 8 MiB 快照里一个字都不变，而那是真·线上破坏）、值记归一签名；快照落 `packages/protocol/surface.json`。② **棘轮对着 `HEAD` 那一版比**（同 `check-source-budget` 的 P3 手法 ⇒ 「改代码 + 顺手更新快照」绕不过去）：破坏性 = 删导出 / 改 kind / **成员消失或改签名** / **常量值变** / **值侧签名变** / **加必填成员**（「增」必须是**向后兼容地**增，新成员得带 `?`）；缺省 ⇒ 判据红、**没有豁免通道**；确需破坏 ⇒ 那是新的 `PROTOCOL_VERSION` + 新类型并存。③ **不 import 内部实现**：源码扫描判据（无 `@daluo/*`、无跳出包的相对导入）+ `exports` 只有根 + `dependencies` 为空。④ **「全量 payload 不进通道、用 seq 回查」= 本仓有意不同（如实定论）**：事件通道**逐条带 payload**（`events.ts` 的 `id: <seq>` + `data: 单行 JSON`），因为它服务**要直接渲染**的 UI/客户端——「只发 seq 再逐个回查」会把逐条渲染退化成 N 次往返，**没有消费方需要它**（本仓没有通道带宽受限的场景）；而 **seq 的用途（续读与回查）早已落地且有判据**（`id = 事件 seq`、`since` 按日志真值过滤、300 条不丢且 seq 连续、`/page` 按 seq 分页）⇒ 本片**不新增重复判据**，直接指出现有三条。判据 `packages/protocol/test/surface.test.ts` **5 条**（含**闸自证**：删导出/改常量/成员消失/签名变/加必填 各命中，加可选不算破坏）；变异 **M1 快照漂移 ⇒ 1 红 / M2 删导出让棘轮红 / M3 改小帧上限 ⇒ 红 / M4 加必填字段 ⇒ 红**。原述：现状：无；
- [x] **G3-34 单事件体积上限（按事件类型可覆盖）+ 事件入队前 JSON 快照** —— **已落（2026-10-09，`5f47922`）**：口径 = **落盘那一行内容的字节**（`serializeEvent` 去末尾换行、含 `$sha256`）；两档 = 默认 **64 KiB（控制型）+ 覆盖表 12 个载荷型 2 MiB**（依据 52 个真实日志实测：全仓最大单事件 31373 B、控制型实测 max 978 B ⇒ 差一个数量级）；`EventTooLargeError` 如实带 type+bytes+limit；唯一判定点覆盖**文件档 + 内存档 + 批量 fork 路径**（不是绕过口）；策展面 366 → 371。判据 13 条、变异 17/17 真红；零位移。**同源 `P0-29` 合并收口**。见 `spec/event-size-limit.md`。原述：无；来源：I#32、1
- [x] **G3-35 事件溯源「没有第二真相」（派生索引不被真相路径读取）** —— **已落（2026-10-09，`ca84b04`）**：给 `spec/derived-index.md` 的 **C5**（「fold / snapshot / compaction / 决策链概不读索引」）落**首个机械守卫** `packages/core/test/no-second-truth.test.ts`（**纯测试片、零源码改动**）：沿 import 图算 **9 个会话状态真相路径根的传递闭包**，与派生索引（`packages/core/src/search/**` + `session/search-index.ts`）**零相交**；**值与 `import type` 一律算违规**（编译期耦合也是耦合，也不给「值 import 改 type import」留绕过口）；**三条防塌陷自证**（闭包规模 ≥ 15 / 清单文件 `existsSync` / 装配点与检索消费方必须有指向索引的边）—— 否则「空集上的零违规」是真命题、不是检查通过；**检测器自证内建在判据里**（内存假模块表塞违规 import ⇒ 必须报出，于是每次 `npm test` 都在重验检测器没坏）。**实测**：闭包 **19 个模块**、与索引零相交（连 `import type` 都没有）⇒ **缺的不是性质、是判据**；反面证据同批到手（装配点 `runner.ts` 闭包 114、影子 git `workspace/snapshot.ts` 闭包 20 都触达索引）。判据 7 条（先红 5）、变异 13/13 真红。见 `spec/no-second-truth.md`。原述：有（深）D§19 C5 约束；来源：D§19、1
- [x] **G3-36 进程内状态逐条声明豁免（约 20 处「进程内运行态/可丢弃」注释）** —— ✅ **已落（2026-10-10，`90b0622`，`spec/in-process-state.md`）**；勘察实测与立项记账（「现状：有（深）」，即上报 `D§19` 记的「真落地」）**一致**：性质本就成立（约 20 处「进程内运行态/可丢弃」声明**散在源码散文注释里**）——**缺的不是性质，是「谁能枚举全仓到底有哪些进程内状态、各自为什么可以豁免」**。落地：新 `packages/core/src/session/in-process-state.ts`（`IN_PROCESS_STATE` 逐条登记全仓**模块级可变绑定** **19 条 / 9 文件**，每条 `{file,symbol,kind,why}`）+ 守卫 `packages/core/test/session/in-process-state.test.ts`（**双向穷尽**：检测器实测 ⇄ 注册表，漏一条即红；+ 三条防塌陷自证 + 检测器自证）。检测器只认**可变**（`let` / 被同文件改写的 `Map·Set·[]·{}`）—— 朴素扫描会报 **27 个容器**、其中 **23 个是不可变常量查表** ⇒ 必须分开。类 / 实例字段**不在射程**（理由已就地写在各自 spec）。判据 **8 条**、变异 **7/7 真红**；**零位移**（`internal.ts` **文末追加 1 行** = `1 insertion(+), 0 deletions(-)`，既有行一字未动）。见 `spec/in-process-state.md`。原述：有（深）D§19 真落地；来源：D§19、1
- [x] **G3-37 每会话单调 seq + `getEvents(since)` 可重放 + viewer 退订绝不中止运行 + 审批按 requestId 双向解** —— ✅ **已收口（2026-10-13，**四个子语义各补验收映射** ⇒ 勾）**：① **单调 seq**：写侧 `EventLog.append` 校验 `seq === lastSeq+1`、读侧按「见到过的最大 seq」逐条比 —— 判据 `core/test/session/memory-log.test.ts:73`「★ seq 不单调 ⇒ 拒收」、`storage/forward-compat.test.ts:88`（跳过 ignorant 事件后仍单调）、`storage/jsonl-tail.test.ts:176`（窗口内非递增即拒）；② **`since` 可重放**：`server/events.ts` 的 `since` 按**日志真值**过滤 + `id: <seq>`；判据 `server/test/events.test.ts:167`「★ 从 since 重放，再跟随追加；半个 JSON 不出门」+ `:97`（300 条不丢、seq 连续）；③ **viewer 退订/异常绝不中止运行**：`agent-session.ts` 的订阅隔离 + `run-registry.ts` 的同款语义 —— 判据 `core/test/agent/agent-session.test.ts:142`「订阅者抛错不影响 run」、`:158`「退订后不再收到」、`run-registry.test.ts:77-87`；④ **审批按 requestId 双向解**：`session/ask-channel.ts`（`ask/requested`/`ask/answered`；未知/已应答 id 一律抛）+ server `/answer` —— 判据 `core/test/session/ask-channel.test.ts:94`「★ 未知/已应答的 id 应答 ⇒ 抛（防同一条决定被重复沿用）」、`:153`（选项与工具名落事件）、`server/test/answer.test.ts`（重复应答同 id ⇒ 409、越界会话 ⇒ 400、无 cookie ⇒ 401）。**证据**：上述五个判据文件本片**真跑**（56 条全绿）。原述：现状：有（深）D§19；来源：E§1.2(server/session-manager.ts)、1
- [x] **G3-38 损坏行 fail loud（「一条损坏的真相必须让使用者知道」）** —— ✅ **已落（2026-10-10，`712e10c`，`spec/corruption-policy.md`）**；勘察实测与立项记账（「现状：有（深）`D§19`」）**方向对、缺口更窄**：性质**本就基本成立**（原语层 `loadEventsDetailed` 对「中间行损坏 / 末行 JSON 合法但 schema 非法 / 超版本头」三态一律 `throw`，`storage/jsonl.ts:280-287`，只有末行物理残行容忍且必须经 `onTruncated` 报告）——**缺的不是性质，是「谁能枚举全仓有哪些读真相的路径、各自遇到损坏怎么办、使用者怎么知道」**：同一处损坏今天有 **7 种不同的告知方式**并存（原语 `throw` / 接缝 `onTruncated` / 结果字段 `corrupt` / 列表 `skipped` / 旁路账本 `.repairs` / 只读返回值 `truncated` / 窗口式**有意看不到**），散在 **17 个文件 / 37 处调用点**（第一方扫描面 242 个 `.ts`）。**真静默洞一处、已修**：`replayFile` 的 `truncated` 被两个只读消费方丢弃（`daluo ls`（`ls.ts:69`）/ `daluo usage`（`usage.ts:39`）都只解构 `{ events, state }`）⇒ **末行残行对使用者不可见**（`daluo log` 却会 ⚠ 提示），用量表把残行的 token **静默算漏**。落地：新 `packages/core/src/session/corruption-policy.ts`（`TRUTH_READ_PATHS` 逐条声明 `{file,entry,policy,notice,why}`，**17 条 / 17 文件**）+ 守卫 `packages/core/test/session/corruption-policy.test.ts`（**双向穷尽**：检测器实测 ⇄ 注册表，漏一条即红；+ 条目保真 / 三条防塌陷自证 / 声明成文 / 检测器自证正负例）；**修静默洞**：`SessionMeta` / `UsageReport` 增 `truncated`，`printSessions` / `renderUsage` 印 `[torn-tail]`（与 `[corrupt]` **并列的第二出口**）。**有意不改**：`server.ts` 17 处 `onTruncated: () => undefined`（notice 由**旁路账本**兜，逐条改要动 17 处读点、收益与风险不成比例）⇒ 只**如实登记**为 `repairs-ledger`，其「单响应面不带标记」已登记在 spec 边界。判据 **16 条**（守卫 9 + CLI 7）、变异 **17/17 真红**（kill matrix 实测 16 条判据**全部**被至少一条变异打到、无存活变异；含一条**补洞** —— M6 首版存活 ⇒ 补「`throw` 类损坏仍印 `[corrupt]`」）；**零位移**（`ls.ts` / `usage.ts` 的 `file:line` 引用行号一字未动 —— 新字段走 **TS 接口声明合并**追加在文件末尾；`internal.ts` 文末追加 1 行 = `1 insertion(+), 0 deletions(-)`）。见 `spec/corruption-policy.md`。原述：有（深）D§19；来源：F§3#20、1
- [x] **G3-39 「会话真相 = 事件日志」的端到端可执行验收（replayFile / renderSession）** —— ✅ **已落（2026-10-10，`3682d6d`，`spec/session-replay.md`）**；勘察实测与立项记账（「现状：无」）**方向对、缺口更窄**：`foldSession`/`EventLog.restore`/增量投影**都已存在**（增量 ≡ 全量早在 `event-log.test.ts:167` 拿两条**手写**事件验过），真正的两个缺口是——①**等价只在玩具序列上成立**（无一条证明真 run 只靠磁盘日志就能重建）、②**没有只读重放入口**（`EventLog.restore` 是**活的**：末行 torn tail 时物理截断文件 + 写修复账；`daluo ls`(`ls.ts:69`)/`daluo usage`(`usage.ts:39`) 两个只读命令却都走它、且 `onTruncated: () => undefined` ⇒ **列个目录就把每个崩溃过的会话截断 + 写修复账，连「我改了」都不说**）。落地：新 `packages/core/src/session/replay.ts` —— `replayFile` = `loadEventsDetailed` + `foldSession` 的**唯一组合点**（只读：不修文件 / 不建身份 / 不落盘）+ `renderSession` = 逐事件 `serializeEvent` 的**规范转写**（不是第三份渲染表）；**消费方收口**：`ls`/`usage` 改走 `replayFile` ⇒ **只读命令第一次真的不改文件**。判据 **14 条**（core 12 + CLI 2；真 `AgentRunner` + 脚本化 `LlmClient` + 真事件日志）、变异 **6/6 真红**；**零位移**（`ls.ts` 117 行 / `usage.ts` 123 行，引用行号一字未动）。来源：F§1.3(src/replay/)、1
- [x] **G3-40 transcript 格式「不是稳定接口、可能变化」的显式声明** —— 现状：不确定；来源：C§2.4、1
- [x] **G3-41 会话标题的 kind 语义（custom / generated / replaceable，且永不覆盖用户改名）** —— ✅ **已落（2026-10-14，`session/auto-title.ts` + `fold.ts` 投影拦截 + `spec/session-lifecycle.md` 决策 4 演进）：** 本仓 `packages/core/src/session/title.ts` 只有 **98 行**、只做「首条用户消息兜底」——**没有** titleKind 语义、没有生成式标题、没有并发合流。**上游证据（kimi-code）**：`packages/agent-core-v2/src/session/sessionTitle/sessionTitleService.ts:79-95`（`titleKind === 'custom' | 'generated'` ⇒ **直接返回 undefined、永不覆盖**）+ `sessionMetadata/promptMetadata.ts:24-29`（首条提示时把无标题会话标成 `replaceable`）+ 三种摘录源 + 并发合流**只调一次模型** + 失败只 debug 不上抛 + 配置 `auto_session_title`（commit `6a52dd781`）。**触发条件**：会话列表长到「首条消息当标题不够用」。；来源：2026-10-14 上游复盘（kimi-code sessionTitle）、1
- [x] **G3-42 归档会话日志的压缩出口（`zstd` / `.jsonl.zstd`）** —— ✅ **已落（2026-10-14，`session/compress.ts` + `spec/session-compression.md`）：** **无** —— `rg "zstd|gzip" packages/core/src/session packages/cli/src` **零命中**；`daluo session archive` 只改**可见性**（文件不动）⇒ **归档 ≠ 省盘**，归档的日志永远是明文。**上游证据（dsh）**：`packages/session/session-persistence-jsonl/src/format.ts:29-40` 的 `JsonlCompression = 'zstd' | 'none'`，物理后缀 `.jsonl.zstd` / `.jsonl`（编码与格式**正交**：读侧按后缀选解码）。**触发条件**：会话目录体积成为实际问题时 —— 而**归档正是给这个场景用的**。**边界（动手前先定）**：压缩与「真相可 append / 可 grep」冲突 ⇒ 若做，**只作用于已归档**（不再 append）的日志，活动日志保持明文。；**注（2026-10-14 codex 设计深读补证 —— 判据补齐）**：要动这条，`codex` 给了四条可直接抄的判据 —— ① **换一层编码必须保身份**：压缩产物保留原件的 `mtime` 与**权限位**；② 替换前按 `(size,mtime,permissions)` 做**身份 CAS**（不一致就不换）；③ **解码校验通过才删原件**；④ 残留 tmp 按**龄**回收（`compression.rs:698-717/740-748/1050-1064`）。；来源：2026-10-14 dsh 精读（`session-persistence-jsonl`）、1

- [x] **G3-43 会话工作目录服务（cwd 一等化：独占持有 + durable 事件 + 模型可见通知）** —— **已落（2026-10-14，本片：`spec/session-working-directory.md`）**：新事件 `working-directory/change`（`cwd`，**不标 `ignorable`**——它参与 fold）+ fold `state.workingDirectory/_Seq`；工具 `working_directory`（get/set/reset，**只写事件**，readOnly 同 goal 先例）；动态块按「块带 seq」给**每次真变更恰好一条模型可见通知**（不带 seq 会被去重窗口吞掉，见 spec 决策 1）；policy 拿 `ToolPreExecution.工作目录` 当**执行基点**（相对路径解析 + bash 注入都跟），**边界根不跟**（越界 fail-closed 落回根）；目录被外部删掉 ⇒ 每轮装配时 **ensure 回根并落事件**；三家身份分开：起点根（权限/沙箱/计划文件）/ 当前目录（执行基点）/ 模型可见（动态块）。判据 19 条（12 + 4 + 3 分居三文件）、**变异 7/7 真红**。 —— 现状（2026-10-14 dsh 精读第二刀**新增**）：**无** —— cwd 在会话启动时钉死为 `ctx.workspace.cwd`（`request-step.ts:122`、`prompt/system-prompt.ts:216`），全仓 `workingDirectory|working-directory|working_directory` 在 `packages/*/src` **零命中**，工具面也没有 `cd` 类工具 ⇒ 用户中途换目录只能重启会话。**上游证据（dsh）**：`packages/session/working-directory/src/index.ts` —— `:82` 注册 `sessionProjections{key:'workingDirectory'}`、`:90` 进 system prompt 上下文、`:122` `get()`、`:186-207` `commit()`（append `working-directory/change` durable 事件 + `agent.inject(notice)`）；工具 `working_directory`（`packages/session/tool-working-directory/src/index.ts:21`）；`ensure()` 在目录消失时**回到 session header 的原始项目**（会变的记事件、不会变的留在身份里）。**边界（动手前先定）**：cwd 一变，**权限判据跟不跟**（本仓逃逸门按 cwd 判，见 `agent/bash-escape.ts`）与工具快照跟不跟。；来源：2026-10-14 dsh 深读（session/working-directory）、1

- [x] **G3-45 会话列表 / 血缘的派生索引（别对每份日志全量 fold）** —— ✅ **已落（2026-10-14，`search/derived-index.ts` + `cli/src/ls.ts`，`spec/derived-index.md` 第二实例）：** **无** —— `daluo ls` 对**每份**会话日志做**全量 fold**（`cli/src/ls.ts:1-4` 的注释即自陈）⇒ 会话一多，「列个目录」的成本与历史总量成正比；`daluo usage` 同族。**上游证据（codex）**：`rollout/src/*`（15395 行）把「真相 JSONL」与「SQLite 状态库」分开，列举/检索走状态库、真相只追加。**本仓已有现成件**：`search/derived-index.ts`（可丢弃派生索引；`spec/derived-index.md` 已裁定「派生索引不得被真相路径读取」）—— 落一张**会话元数据表**（标题 / 末条 ts / 事件数 / 累计费用），`ls` / `usage` / Web 侧栏共用。**边界**：派生索引损坏或缺失 ⇒ **回落全量 fold**（不许成为第二真相，`spec/no-second-truth.md`）。；来源：2026-10-14 codex 设计深读（`rollout`）、1

- [x] **G3-44 可回退性事先可查（闭集三态），而不是按下去才知道** —— ✅ **已落（2026-10-14，`session/revert.ts` + `spec/workspace-rewind.md` 演进）：** **无** —— 能力在且更彻底（`session/revert.ts:99-161` 回合锚点 + 文件对齐 + 分叉；真相 append-only ⇒ 没有「被压缩覆盖」那种状态），但**用户无法事先知道哪条消息是可回退锚点**：`daluo session revert --to <seq>` 要按下去才报「越界 / 落在回合中间 / 快照缺失」。**上游证据（ZCode）**：`contracts/src/rewind/index.ts:21-80` —— `RewindTargetStatus = active_chain | covered_by_compact | missing`、`RewindStrategy = active_chain | file_only | fork_required | unavailable`（helper 显式 import 压缩模块 ⇒ **压缩感知**），调用方先看闭集再决定。**落法**：加一个**只读**的「回退计划」查询（逐条消息标 active / missing + 说明会走 `file_only` 还是 `fork`），CLI 与 Web 共用同一份。；来源：2026-10-14 ZCode 首读、1

#### G4 记忆与检索（准入 / 失效 / 分层 / 混合检索 / 长期一致性） —— 56 条

- [x] **G4-01 记忆准入闸：LLM 统一裁决 + 结构性硬闸（必须能回答「可迁移到哪」）+ fail-closed（LLM 不可用宁缺毋滥，不回退正则直写）** —— ✅ **已落（2026-09-21，`b5a9f3a`）**：`memory/essence-gate.ts`（`applyEssenceGate` 纯函数：admit/supersede 必须有非空 `transferableTo`，否则**降级为 reject 并给理由**；supersede 必须说清取代谁且不能是自己）+ 提取 prompt/解析带裁决字段（一次调用，不额外加 LLM 调用）+ 写路径过闸且 supersede 走 `forget(supersededBy)`（封口不删）+ 输出不可解析 ⇒ **fail-closed 一条不写**；判据 +12、变异 3（退出码均 1）。见 `spec/a4-memory.md` 演进节、本文件末「G4-01 落地」；来源：E§2#8、E§1.2(essence-gate.ts)、1
- [x] **G4-02 闸门反馈闭环（admit 零召回率 / reject 复现 → 判闸门偏宽或偏严）** —— **已收口（2026-10-14 第 111 批：留痕那半已在，闭环分析不做）**：每次提取都落 `memory/extract` 事件 —— `admitted`（key 列表）、`rejected`（key + **理由原文**）、`superseded`、以及解析失败的 `failedClosed` 位（与「都拒了」分得开）⇒「闸为什么这么判」是**可回看的账**。**闭环分析（按 admit 比例判闸偏宽/偏严）不做**（今天没有消费方会按它调闸）。**触发条件**：真出现「闸长期拒得太多/太少」的现场（先统计 `memory/extract` 的 admit 比例）；— 现状：无；来源：E§1.2(memory/gate-ledger.ts)、1
- [x] **G4-03 召回效能账本（adopted / rejected / contradicted）** —— **已收口（2026-10-14 第 111 批：不做）**：这要跟踪「召回之后那条记忆有没有被用上、有没有被现实推翻」——需要把模型行为与记忆 id 对齐，`adopted` 只能靠猜、`contradicted` 要靠判官，代价与噪声都大。**触发条件**：真出现「召回质量」的具体争议（先人工看 20 次召回，看能不能拿到一个可计算的信号）；— 现状：无；来源：E§1.2(memory/recall-efficacy.ts)、1
- [x] **G4-04 失效标记而非删除（invalidate-don't-delete），且记忆是可授权对象并可撤销** —— ✅ **全落（2026-09-21：写入口 `a763d62` + 授权轴 `9a07587`）**：`memory/authorization.ts`（按项目/全局的授权账本，撤销 ⇒ 三个记忆工具一律拒且原因可行动、历史不删、留痕幂等）+ 装配点从用户设置读账本注入。判据 +11、变异 3（退出码均 1）。见 `spec/a4-memory.md` 演进节、本文件末「G4-04 后半落地」。来源：A§3.2、E§1.2、D§7.1、2  ←（此条原现状标注为「一半已落」的一段保留如下） —— 原：**一半已落**——「失效标记而非删除」的**写入口**已随 `a763d62` 落地（`memory/invalidate` 事件 + `MemoryLog.forget` + `forget` 工具 + `recall(includeHistory)`），本笔又接上 `supersede`（快照取代链）；**仍未做**的是后半句「记忆是**可授权对象**并可撤销」（授权轴：谁能读/写哪条记忆、撤销授权）→ 真缺口。来源：A§3.2、E§1.2(unified-memory supersede/invalidate)；D§7.1、2
- [x] **G4-05 记忆有效性窗口字段（validFrom/validTo/supersededBy/invalidatedAt/invalidatedReason）** —— **已收口（2026-10-14 第 109 批：已在，且写入口齐 —— TODO 注记「两个写入者都不设置」是旧注记）**：`MemoryFactSchema` 五字段全在；写入侧 `时间戳(fact) = fact.validFrom ?? Date.parse(ts)`（`validFrom` 还**决定语义时间**：回填旧证据时 ts 很新也不该覆盖历史）；封口单立事件类型 `memory/invalidate`（`invalidatedAt` 与 `ts` 不是冗余：语义时间 vs 落盘时刻）+ 取代链 `supersededBy` + **复活留痕** `revivedFrom`；有效性判定在读侧与召回过滤同一处（`memory/memory.ts`）；— 现状：无（schema 有、两个写入者都不设置）；来源：D§7.1、1
- [x] **G4-06 显式 forget / invalidate 工具（当前 daluo 全仓 0 命中）** —— **已收口（2026-10-14 第 109 批：已在 —— 「全仓 0 命中」是旧注记）**：`forgetTool`（`agent/tools/memory.ts`）走 `store.forget({key, reason, supersededBy?})`，语义 = **invalidate-don't-delete**（正文保留、`recall` 默认不返回、`includeHistory=true` 可回看）；reason 闭集 `resolved`/`forgotten`；装配处已接（`agent/assembly.ts` 的 memory 三件）+ 过授权门；**守卫**：key 不存在 / 该条已失效都**抛错**（重复 forget 是调用方状态搞错）。价值：失效语义此前**只有读侧**、无写入口 ⇒「记忆永远不会失效」在事实上成立；— 现状：无；来源：D§7.1、E§1.2、2
- [x] **G4-07 记忆分层 / 向量检索 / 去重** —— **已收口（2026-10-14 第 110 批：分层与向量不做；去重已有别的形态）**：向量/语义检索在 `spec/session-search.md` 的 Out of Scope 里早有明文（要引嵌入模型依赖与另一套口径）；本仓的「去重」不是向量近邻，而是 ①**同 key 覆盖**（后写优先）②`conflictingOrigins`（同 key 多来源**不静默覆盖**，把冲突当信号）③准入闸按 `transferableTo` 拒不可迁移的知识。**触发条件**：真出现「同义不同 key 的记忆越积越多、召回开始互相打架」的实测；— 现状：无（spec 列为 Out of Scope）；来源：D§7.2、E§1.2、3
- [x] **G4-08 混合检索栈：BM25 + 向量 + RRF 融合 + tree-sitter 定义级分块 + 路径显著性** —— **已收口（2026-10-14 第 110 批：不做）**：本仓的召回是**两条各管一类**（`session_search` = JSONL + FTS5 派生索引；`recall` = 记忆事实表），不是把多路分数融合。**触发条件**：真出现「单路召回明显不够」的实测（先量命中率与「搜到了但不是想要的」比例），再谈融合，且必须先定**可复现的融合口径**（RRF 的 k、各路权重都要有出处）；— 现状：无（D§8 是 n-gram FTS）；来源：E§2#14、E§1.2(search/)、2
- [x] **G4-09 FTS5 查询构造的实战取舍（原文短语引号防 crash parser、OR-join 而非 AND-join、CJK）** —— **已收口（2026-10-14 第 110 批：已在，有深）**：`search/gram.ts` 的 `indexGrams` = **全部单字**（含 latin —— 否则查 `a` 命不中 `abc`）+ **全部二元组**（相邻 ⇒ 短语可命中）；`gramMatchExpr` 按序空格连接后**整体加引号** ⇒ FTS5 的 `OR`/`NEAR`/`*` 必然落在引号内**当数据**（无需额外转义，这就是「防 crash parser」的对应物）；查询是 `exprs.join(' OR ')`（**OR-join** 而非 AND-join）；无可检索 gram ⇒ 返回 `undefined` **跳过** FTS 查询（不造空 `MATCH` 语法错误）。判据 `core/test/search/gram.test.ts` + `core/test/session/search-index.test.ts`；— 现状：有（深）D§8 中文 bigram + 单字解决 unicode61 缺陷；来源：F§2F27、F§3#13、1
- [x] **G4-10 检索结果的结构化回指（`<memory_citation>` 块 + rollout_ids/entries）** —— **已收口（2026-10-14 第 110 批：形态不同 —— 回指是可执行坐标）**：会话检索给 `file#seq`（可直接 `daluo chat --resume <file>` 回原文），记忆给 `key` + 事实 `seq`（`daluo memory show --history` 能把历史一起摆出来）——不是上游的 `<memory_citation>` 包裹块。**触发条件**：真出现「模型认不出这种回指、抓着摘要当原文用」的现场 ⇒ 再规范一个标记块（与 `G1-35` 的三形状问题同源）；— 现状：无；来源：F§2F28、1
- [x] **G4-11 记忆路径的两段式逃逸防御（sanitize 拒 null/URL 编码/NFKC/绝对路径 + resolve 后 realpath containment 防前缀与 symlink 攻击）** —— **已收口（2026-10-14 第 111 批：本仓没有这个攻击面）**：记忆**不是文件树** —— 真相是一份 JSONL（`<cwd>/.daluo/memory.jsonl` / 用户级一份），`key` 只是**字段**、**从不进路径**；文件路径由装配方按 `cwd`/用户目录算出来，**不来自模型输入**。**触发条件**：真出现「按 key 落成文件」的形态（例如记忆改成分文件 Markdown）⇒ 那时**必须**补上 sanitize + resolve 后 containment 这一整套；— 现状：无；来源：F§2F29、1
- [x] **G4-12 可丢弃派生索引的物理表达（每进程一份、由 launcher 拥有）** —— **已收口（2026-10-14 第 110 批：形态不同）**：索引落 `<cwd>/.daluo/index/*.sqlite`（**按仓一份、可丢弃**，C1–C7），句柄由装配持有并**显式暴露给宿主复用**（`AssembleToolsOutput.sessionIndex`：宿主面该复用它，而不是各开一个句柄各同步一遍）；`DALUO_SEARCH_INDEX=off` 可关。**触发条件**：真出现「多进程并发写同一索引库」的现场（那时才需要 per-process 表达）；— 现状：有（浅）D§8 derived-index C1–C6 已落地；来源：F§2F30、1
- [x] **G4-13 跨会话检索的召回面如实回显（filesScanned / 只扫了 N / 总 M）** —— **已收口（2026-10-14 第 109 批：真改动）**：回落扫描按 mtime **只取最近 50 个**会话文件，而工具回显把 `filesScanned` **丢了** ⇒「没搜到」会被读成「历史上没有」。**落法**：`scanDocs` 多返回 `totalFound`（索引路径恒等于 `filesScanned`：索引收全部文件、不设上限），`session_search` 输出固定多一行**召回面** —— 全量 ⇒「扫描 N 个会话文件」；**被截断** ⇒「**只扫了最近 N 个 / 共 M 个**——更早的没参与这次检索」。判据 +2（纯函数 `maxFiles:1` ⇒ 1/3；工具铺 51 个会话 ⇒ 必报「50 / 共 51」），**变异真红**（`totalFound` 写成 `picked.length`）；— 现状：有（浅）静默截断到最近 50 会话且丢弃 filesScanned；来源：D§8.1、D§8.2、1
- [x] **G4-14 检索排序含 IDF 与时间衰减** —— **已收口（2026-10-14 第 110 批：不做，先量）**：本仓打分是**可解释的小口径** —— `scoreText`（整句命中加权 + 词元命中累加 + **user 角色 +1**：用户消息是意图、比助手复述更有检索价值）；记忆侧 `recallRanked`（key 精确 > 前缀 > 子串 > content 命中 + 词元/bigram 重叠 + `confidence` 加权）。IDF/时间衰减不是不能做，而是**改排序必须有「变好」的证据**。**触发条件**：真出现「搜到的不是想要的」的实测（第一步：把若干真实查询的 top-N 与人工判断摆一起比）；— 现状：有（浅）纯词元计数；来源：D§8.3、1
- [x] **G4-15 「索引 + 主题文件」两层长期记忆 + 注入硬预算（索引只放一行指针，正文独立文件，前 200 行注入）** —— **已收口（2026-10-14 第 110 批：形态不同）**：本仓长期记忆 = **append-only JSONL（真相）+ 按需召回 + 注入预算**（每轮 ≤5 条、会话累计 ≤20 条），目的与上游相同（**无限增长而注入成本恒定**），但不需要「索引文件 + 正文文件」（我们从不把记忆整份塞进上下文）。**触发条件**：真出现「记忆库大到召回本身变慢」的实测（先看 `MemoryLog` 的 fold 成本）；— 现状：无；来源：H#1、H§2.2#2、2
- [x] **G4-16 记忆提取走「完美 fork」（同 system prompt / 工具集 / 模型 / 消息前缀）以复用 prompt 缓存** —— **已收口（2026-10-14 第 109 批：不做，形态不同）**：本仓的记忆提取是**小的专用调用**（自己的提取指令 + 候选片段），**根本不发主前缀** —— 「完美 fork」的前提是要发同一段前缀，而那意味着每次把整段历史再发一遍（即使命中缓存也是 0.1×**一个大数**），与我们的成本结构不是一回事。**触发条件**：真出现「提取调用在 `daluo usage` 里占大头」的实测 ⇒ 再比两条路的总账（大前缀×0.1 vs 小提示×1）；— 现状：无；来源：H#2、H§2.2#1、1
- [x] **G4-17 记忆/内部写入的安全区 + 越界拒绝回灌（拒绝但不崩，把理由喂回模型继续）** —— **已收口（2026-10-14 第 110 批：已在）**：写入前 `scrubMemoryText`（命中 API key/密码/私钥打码；**几乎全是敏感信息 ⇒ fail-closed 拒写**）；**越界/非法写入不崩** —— `remember`/`forget` 抛的具名错误由工具层转成 error 结果**原样回灌给模型**（判据里有一条真跑：撤销后 `remember` 被拒，消息里带用户写的理由与恢复办法）；— 现状：有（浅）D§7 scrub.ts fail-closed 拒写纯敏感内容；来源：H#3、H§2.2#3、1
- [x] **G4-18 记忆的「不该记什么」负面清单 + 反直觉追问（即使用户要求保存也要反问）** —— **已收口（2026-10-14 第 110 批：半在、半不做）**：「不该记什么」已在两处：提取提示词的 `WHAT_NOT_TO_SAVE`（`agent/auto-memory.ts`）+ **结构性硬闸**（答不出 `transferableTo` ⇒ 降级拒绝，`memory/essence-gate.ts`）；**「即使用户要求也反问」不做**（那是行为约束，属提示词/技能层，不该由存储层猜）。**触发条件**：真出现「用户让存的东西后来证明不该存」⇒ 先补提醒文案，而不是加拒写规则；— 现状：无；来源：H#8、1
- [x] **G4-19 溯源即准入（每条记忆挂来源，无源不写入；冲突按来源新旧/置信度裁决）** —— ✅ **已落（2026-09-21，`3bc1871`）**：`memory/write` 增 `origin`（`{kind:'session',sessionId,seq}` / `{kind:'user'}`，来源=「依据什么」）+ 准入闸（无源拒、机器渠道必须有会话证据、先拒不落盘、原因回灌）+ `pickMemoryWinner`（取新/取高置信，另记 `conflictingOrigins` 且召回时提示）+ runner 每 run 设进程内出处；判据 +12、变异 4（退出码均 1）。见 `spec/a4-memory.md` 演进节、本文件末「G4-19 落地」；来源：H#7、H§2.4#1、2
- [x] **G4-20 后台提取的节流 / 手动写入互斥 / 并发保护 / 触发即推进窗口游标** —— **已收口（2026-10-14 第 110 批：形态不同）**：节流 = **run 结束只跑一次**（turn 边界段，且**已中断就跳过**：按了停止不再花一次调用）；互斥/并发 = `MemoryLog` 的 **`chain` 串行 append**（并行工具调用不撞 seq）；**「窗口游标」这个对象没有** —— 真相是日志：输入是当前会话 messages、已有事实以 manifest 传入防重复，重复由 key + 准入闸拦。**触发条件**：真出现「同一段对话被反复提取、写出一堆近义 key」（先量 key 增长曲线）；— 现状：有（浅）D§7 auto-memory 每轮最多 4 条；来源：H§2.2#1、H§4#1/2、1
- [x] **G4-21 记忆按 git common dir 归集（同一仓库的所有 worktree 共享）** —— **已收口（2026-10-14 第 109 批：不做，触发条件）**：项目记忆落 `<cwd>/.daluo/memory.jsonl`，而 worktree 是**隔离工作区**（`spec/workspace-worktree.md`）⇒ worktree 里的会话读到空的项目记忆 —— 这是**有意隔离**（并行子代理不该互相污染），但「按仓库归集」在长任务下有它的道理，取舍取决于 worktree 里跑的是短任务还是长任务。**触发条件**：真出现「在 worktree 里跑长任务、抱怨失忆」⇒ 按 **git common dir** 解析记忆路径，并把「`.daluo/` 下哪些派生件该共享、哪些该隔离」一次说清；— 现状：**已落（2026-11-10，触发条件满足：实测主仓 `memory.jsonl` 147KB、worktree 下压根没有该文件 ⇒ 在 worktree 里跑一整天读不到任何项目记忆）**。落法：`project-paths.ts` 新增 `projectRootOf(cwd)`（`git rev-parse --git-common-dir` 取父目录；**worktree 的 `.git` 是文件，向上找只能停在 worktree 自己身上** —— 变异②钉住这条），`projectMemoryFile`/`projectWorkflowsFile` 改锚它；**分界一次说清**：项目知识（`memory.jsonl`/`workflows.jsonl`）随仓库共享，会话日志与派生索引（`.daluo/sessions`、`.daluo/index`）仍 per-cwd —— 那是「这个工作区」的事。兜底：非 git / submodule / `--separate-git-dir` 退回 cwd。主仓 cwd 本就等于它的 canonical 根 ⇒ **零迁移**。判据 5 条、变异 2/2 真红（退回 cwd 锚 ⇒ 2 红；改向上找 `.git` ⇒ 只红 worktree 那条）；来源：H§4#3、1
- [x] **G4-22 auto memory 四类（user/feedback/project/reference）+ frontmatter type** —— **已收口（2026-10-14 第 110 批：已在，形态不同）**：`MemoryType` 就是这四类（`user`/`feedback`/`project`/`reference`），落成**事件字段** `memoryType`（我们的记忆不是 Markdown 文件 ⇒ 没有 frontmatter），`remember` 工具与提取器都写它，`recall` 可按类型过滤；— 现状：无；来源：C§1.6、C§11.5、1
- [x] **G4-23 记忆索引体积上限与超限提示（前 200 行或 25KB，超限写入仍成功但要求重写索引）** —— **已收口（2026-10-14 第 110 批：形态不同）**：本仓**没有索引文件**（JSONL 逐行 append，写入永远成功）；「体积上限」的对应物是**注入预算**（每轮/每会话条数）+ **单条正文截断**（`MAX_RECALL_CONTENT_CHARS`，防一条长记忆占满上下文）。**触发条件**：真出现「记忆文件巨大到影响启动/召回」（先量文件大小与 `restore` 耗时）；— 现状：无；来源：C§1.6、C§11.5、1
- [x] **G4-24 记忆生成的节流与卫生（后台异步、跳过活跃/短命会话、字段级 secret 脱敏、按剩余配额阈值跳过、外部上下文会话不参与）** —— **已收口（2026-10-14 第 110 批：半在 + 触发条件）**：①后台异步 ✓（turn 边界段，心跳看护）②**中断即跳过** ✓（`signal.aborted` 真跑查实：按停止后不再花一次提取调用）③**字段级脱敏** ✓（写入侧 scrub + fail-closed）；**未做**「按剩余配额阈值跳过」与「外部上下文会话不参与」——**触发条件**：前者等有配额压力的实测，后者等真出现「把外部上下文写进自己长期记忆」的现场；— 现状：无；来源：C§2.6、C§2.10#5、C§11.5、1
- [x] **G4-25 记忆按归属路由到三个层级 + 显式禁止跨层重复** —— **已收口（2026-10-14 第 110 批：形态不同，两层）**：本仓是**项目级 / 全局**两个作用域（`MemoryStores.projects`/`.global`），工具 `scope` 显式选（缺省项目）；没有上游的「本地」第三层 —— 多一层就要多一条「谁优先、冲突怎么办」，而**跨层重复**靠 **key 语义 + `conflictingOrigins`**（同 key 多来源不静默覆盖）暴露。**触发条件**：真出现「需要在项目与全局之间再插一层」的实例；— 现状：无；来源：C§5.6、C§11.5、1
- [x] **G4-26 `/memory show` 打印拼接后的完整记忆（可核对究竟给了模型什么）** —— **已收口（2026-10-14 第 110 批：**真改动** —— `daluo memory show`）**：此前唯一出口是**授权视图**（谁能读/写），想核对「模型是不是真拿到那条约定」只能一个个词去 `recall`。现在 `daluo memory show [--project <路径>|--global|--all] [--history]` 打印**记忆内容**（每作用域一行 + 每条一行：key/类型/置信/来源/seq + 正文），失效条目在 `--history` 下**点名原因与取代者**、复活带 `↺`；输出尾巴**明说**「库里有 ≠ 模型那轮看过」（后者是那轮的注入块，核对看会话日志的 `context/injected` kind=memory）。判据 +4（纯函数 2 + 命令面 2，含端到端 remember⇒show、forget 后默认不可见），**变异 3/3 真红**；— 现状：无；来源：C§5.6、C§11.5、1
- [x] **G4-27 规则文件的「惰性包含」（frontmatter globs：只有读过匹配文件才纳入）** —— **已收口（2026-10-14 第 109 批：不做，触发条件）**：本仓**不解析 frontmatter**，规则文件是**整份**进上下文；上游那套的前提是规则文件多且大。**触发条件**：真出现「规则总量顶到预算、其中大半与当前任务无关」的实测（先量每份字符数与截断次数）⇒ 那时做惰性纳入，并且必须解决「惰性 ⇒ 同一事实时有时无 ⇒ 前缀反复失效」（与 `G1-39` 是同一个坑）；— 现状：无；来源：C§9.6、C§11.5、1
- [x] **G4-28 规则体积的显式字符预算（初始 80,000 / 动态 40,000 字符）** —— **已收口（2026-10-14 第 109 批：形态不同）**：本仓是**每份 40000 字符**上限（`MAX_PROJECT_DOC_CHARS`，与上游 `MAX_MEMORY_CHARACTER_COUNT` 同值）+ 超限**如实说明**；上游「初始/动态两档总额」在「固定三份」的形态下没有对应物。**触发条件**：真出现「三份固定文件之外还要按条件纳入更多规则」（即 `G4-27`/`G4-31` 的触发条件）；— 现状：无；来源：C§4.6、C§11.5、1
- [x] **G4-29 规则文件字节上限与截断语义（project_doc_max_bytes 32KiB 停止追加；单文件 4MiB 超则整份跳过）** —— **已收口（2026-10-14 第 109 批：形态不同）**：本仓**一律截断到 40000 字符并说明原文多少字符**（按**份**限，不按累计），**不做**「32KiB 停止追加」与「超大文件整份跳过」—— 后者会让「有规范」变成「没规范」，比截断**更沉默**。**触发条件**：真出现「某份规范大到读取本身伤内存」的现场（先看体积分布，再谈跳过阈值）；— 现状：不确定；来源：C§2.6、C§1.6、C§11.5、2
- [x] **G4-30 规则引用支持远程 URL（5s 超时）+ glob 批量纳入** —— **已收口（2026-10-14 第 109 批：不做，触发条件）**：远程 `@include` 会让上下文内容**取决于网络**（不可复现；一次拉取失败就静默少一块），与「会话内不变」的解释器规则冲突 —— 本能力只读**本地**文件。**触发条件**：真出现「规范必须托管远端、本地只放指针」的实例 ⇒ 先定超时、失败可见（不许静默少一块）、以及拉取物**要不要落日志**（不落就不是「模型可见 ⟺ 已记录」）；— 现状：无；来源：C§3.6、C§11.5、1
- [x] **G4-31 JIT 上下文文件（工具触达某目录时才向上扫描加载该层指令）** —— **已收口（2026-10-14 第 109 批：不做，触发条件）**：与决策 6 已明记的边界一致（**不做**父目录链 walk 与子目录嵌套）。**触发条件**：真出现「子目录有自己一套规范、模型读那里时没带上」的实例（典型是 monorepo 各包规范）⇒ 逐层向上扫描，每份仍走「上限 + 如实说明」，并说清**层间冲突以谁为准**；— 现状：无；来源：C§5.6、C§5.10#5、C§11.5、1
- [x] **G4-32 分层 / 嵌套规则加载（拼接 vs 覆盖的差异化语义）** —— **已收口（2026-10-14 第 109 批：已表态不做）**：本仓的分层只有**三层固定顺序**（用户级 → 项目 `AGENTS.md` → 项目 `CLAUDE.md`），**拼接**（不是覆盖），冲突以**靠后者**为准并写进注入文案 —— 「覆盖」这种差异化语义**不引入**（两套合并语义并存，读者要同时记两条规则）。**触发条件**：同 `G4-31`；— 现状：不确定；来源：C§10.2、C§4.6、C§2.6、C§9.6、8
- [x] **G4-33 AGENTS.md 兼容与回退文件名（AGENT.md / CLAUDE.md / 可配 fallback 列表）** —— **已收口（2026-10-14 第 109 批：已在，形态不同）**：三处固定位置里**两份都读**（`AGENTS.md` 跨工具 + `CLAUDE.md` claudecode 系）+ 用户级一份；**不做**可配 fallback 列表（配置面每加一个键都要有消费方与判据）。**触发条件**：真遇到「某仓用的是别的名字、我们没读到」的实例 ⇒ 那时加**固定的一处**（先例：`AGENTS.md` 就是这么加进来的），而不是开任意列表；— 注（2026-10-14 上游复盘补证）：dsh 本轮新增 `feat(agent-instructions): load the shared agents-root AGENTS.md` ⇒ 本条的**验收范围应从「回退文件名」扩到「来源清单」**：本仓现状 = 用户级 `~/.claude/CLAUDE.md` → 项目 `AGENTS.md` → 项目 `CLAUDE.md`（`packages/core/src/agent/project-docs.ts:74-79`），**缺「共享 agents 根」这一档**（本机确实有 `~/.agents/`，技能就在那儿）。—— 现状：不确定；来源：C§2.6、C§4.6、C§9.6、C§3.6、4
- [x] **G4-34 记忆的自动注入分层：自动注入只带治理/约束类，旧问题与旧文档走显式召回** —— **已收口（2026-10-14 第 111 批：形态不同）**：自动注入是**按本轮提问相关性**召回（跨轮去重 + 每轮 ≤5 条 / 会话 ≤20 条预算），不是按记忆**类型**分通道；类型过滤是**显式召回**的参数。**触发条件**：真出现「自动注入带进来不合场合的东西（外部资源指针、过期问题）」⇒ 先定**分层的判据**（哪些类型算治理/约束类），而不是拍一个名单；— 现状：有（浅）D§7 context-block 每轮 5 条 / 会话 20 条预算；来源：A§3.1、A§3.2、1
- [x] **G4-35 信息素 / stigmergy（沉积与查询，默认半衰期 7 天，文件级「前人足迹」）** —— **已收口（2026-10-14 第 111 批：不做）**：它要有**多 agent 反复走同一片文件**的场景 + 一套随时间衰减的沉积层；本仓的工作集是**单会话内**的（跨会话的「足迹」= `session_search` 命中 + git 历史）。**触发条件**：真出现「同一片代码被反复探索、每次从头来」的实测（站内自审那次 91% 重复读是**同会话内**的问题，已由压缩 + `repo_graph` 解决）；— 现状：无；来源：E§1.2(context/stigmergy.ts)、E§2#13、1
- [x] **G4-36 adaptive STM（意图/实体签名变化才刷新，8 轮压力重评）** —— **已收口（2026-10-14 第 111 批：不做）**：本仓没有独立的「短期记忆层」要刷新 —— 上下文是**日志的纯函数**（`fold` + `context/injected`），「要不要刷新」这件事不存在（要么追加块、要么不追加）。**触发条件**：真出现「同一份上下文反复重建、成本明显」的实测（与 `G1-29` 同一触发条件）；— 现状：无；来源：E§1.2(memory/adaptive-stm.ts)、1
- [x] **G4-37 知识链校验（validateKnowledgeChains）与 supersede/prune** —— **已收口（2026-10-14 第 111 批：**真改动** —— 取代链完整性硬门）**：`supersededBy` 只是字符串指针，封口后旧条目对召回**不可见**，指针若指向**不存在的 key**，这条知识就**没有家了**（投影只剩「被 X 取代」而 X 查不到）⇒ **静默丢失**。落法 = `MemoryLog.forget` 在写盘前加两道门：**自指**拒、**悬空**拒（并给出下一步「先写新条目再封口旧的」）；两处生产路径已核对（自动提取本就先写后封；工具面拿到 **error result** 回灌且状态不变）。判据 +3、**变异 2/2 真红**。**不做的那半**：全库体检（`isCurrentFact` 是 O(1) 不沿链走 ⇒ 无挂死风险，悬空在写入口已拦）。**触发条件**：真出现「日志里已有悬空指针」（旧版本写入/手工改过）⇒ 在 `daluo doctor` 加一条**只读体检**；— 现状：无；来源：E§1.2(unified-memory.ts:555)、1
- [x] **G4-38 未兑现承诺的账本与断线检测（伏笔状态机：plant/resolve/checkBroken + 阈值告警 + 产出 ops 交编排层）** —— ✅ **已落（2026-09-21，`ab7e148`）**：`session/commitment-ledger.ts`（纯状态机 `advanceCommitments` + 从 `todo/update` 日志推导的 `commitmentsFromEvents`）；`request-step` 把 ops 落成**模型可见**的提醒块（`context/injected`，不新开事件类型）+ 跨轮只提醒一次（进程内簿记）。判据 +14、变异 4（退出码均 1）。见 `spec/agent-runner.md` 演进节、本文件末「G4-38 落地」；来源：H#5、H§2.3#1、H§4#9、1
- [x] **G4-39 跨会话「角色/世界状态」由 host 主动喂给 agent（同一份结构化数据同时服务人与 agent）** —— **已收口（2026-10-14 第 111 批：不做）**：那是「同一份结构化世界状态同时服务人与 agent」的产品形态（世界模拟/角色类）；本仓的对应物是**项目规范文件 + 记忆 + 目标/任务板**三样。**触发条件**：真出现「host 有一份状态、想让 agent 每轮都看到」的实例 ⇒ 走 `context/injected` 的**新 kind**（扩展点已留），不另造注入通道；— 现状：无；来源：H#4、H§2.3#2、1
- [x] **G4-40 把主观质量变成可计算漂移指标（零 LLM 特征提取 → 归一化 → 1−余弦，超阈值产 critical note）** —— ✅ **已落（2026-09-21，`61b0ae8`）**：`agent/style-drift.ts`（8 维零词表特征 → 按经验上界归一化 → `1−余弦` → 超阈值产 `[critical][style]` note，阈值可配）+ `daluo usage` 读侧一行（前一半当基线、后一半当现状；样本不足不报）。判据 +13、变异 3（退出码均 1）。见 `spec/agent-runner.md` 演进节、本文件末「G4-40 落地」；来源：H#6、H§2.3#3、1
- [x] **G4-41 负面清单式风格约束（禁用词表 + 「太圆满 = AI 味」，出现即失败）** —— **已收口（2026-10-14 第 111 批：不做）**：风格漂移已有**可计算指标**（`G4-40`：7 形态维零词表特征 → 归一化 → `1−余弦`，基线固定首 N）；**禁用词表是领域特定的**（换产品就成噪声），要的话应由**用户的规范文件**给出。**触发条件**：真出现「词表约束确实有用」的实例 ⇒ 作为规范文件里的一条（走既有项目文档注入），不内建；— 现状：无；来源：H#24、1
- [x] **G4-42 多路召回合并 rerank（结构化/summary/vector/timeline 四路 → 同章合并 → 远章稳定优先 → 限流 5 章）** —— **已收口（2026-10-14 第 111 批：不做，同 `G4-08`）**：多路融合要先有「单路不够」的实测与可复现的融合口径。**触发条件**：同 `G4-08`；— 现状：无；来源：H§2.3、1
- [x] **G4-43 contextual embedding（先让 LLM 给片段写 20-40 字上下文前缀再 embed）** —— **已收口（2026-10-14 第 111 批：不做）**：前提是**用 embedding 检索**（本仓不引嵌入依赖，`spec/session-search.md` Out of Scope 有明文），且它要给每个片段**多付一次 LLM 调用**。**触发条件**：真引入向量检索时一并评估（先量：加了上下文前缀，召回到底好多少）；— 现状：无；来源：H#11、H§2.4#5、1
- [x] **G4-44 标注即 few-shot 即测试集（用户标 5-10 个 chunk，同时当 prompt 与 test case）** —— **已收口（2026-10-14 第 111 批：不做）**：那是「标注 → prompt → 回归测试」三合一的产品工作流；本仓已有**可复现的评测骨架**（`spec/eval-harness.md`：内置用例集真跑会话）。**触发条件**：真出现「用户愿意手工标几十条来校准检索」的实例；— 现状：无；来源：H#10、H§2.4#4、1
- [x] **G4-45 名归一：权重驱动正名选择 + 只认用户别名集、拒绝 LLM 抽的 aliases（防噪声错并）** —— **已收口（2026-10-14 第 111 批：不做）**：本仓的「同一件事两个 key」走**两条更硬的机制** —— ①`supersededBy` 取代链（+ 本片的完整性门）②`conflictingOrigins`（同 key 多来源不静默覆盖）；「权重驱动正名」要先有跨会话的权重账（即先有向量/统计底座）。**触发条件**：真出现「同义不同 key 越积越多」的实测（同 `G4-07`）；— 现状：无；来源：H§2.4#2、H§4#13、1
- [x] **G4-46 领域插件注册表（entry points + 配置 + 热重载，内核领域中立）** —— **已收口（2026-10-14 第 111 批：已在，形态不同）**：插件体系 = **cordis fiber + 配置里的 entry**（`spec/plugin-system.md`：`{id,name|plugin,config?,disabled?}`，audit 三态 `loaded`/`pending`/`failed`，pending **抛出并列出缺哪个服务**）；**热重载不做**（上游那 1300 行是「带热重载与写回的配置编辑器」，要 Node internals），形状已兼容（真要做一个 `group` 字段即可）。**触发条件**：真出现「必须不重启就换插件」的实例；— 注（2026-10-14 上游复盘补证）：dsh 本轮把 `plugin-manager` 做实了三件 —— ① `choose the first responsive public registry`（多镜像里挑第一个可用的）、② `offer mirror recovery for GitHub install failures`（安装失败的镜像恢复）、③ `name the exact spec when pnpm installs an older version`（**版本钉不住时点名说清**）。⇒ 本条的验收面应含**安装与来源**，不只是 entry points（装不上要能换镜像；装错版本要如实点名）。—— 现状：无；**注（2026-10-14 sirius/vega 深读补证 —— 条目名里的「热重载」要拆）**：vega 的「热重载」实测是**半截**（只清实例缓存、无 `importlib.reload`；`watch_plugins` 全仓**无调用点**）⇒ 本条的「热重载」与 `spec/plugin-system.md:186-193` 的 Out-of-Scope 2（「重启是 v1 的答案」）**冲突**，应拆成两半各有判据：**配置映射变更（可热）／模块代码变更（Node 侧同样是 import 缓存，做不到就如实写「需重启」）**；另补「未知插件须**列出可用项**」（vega 的具名未知错误形态）。；来源：H#9、H§2.4#3、1
- [x] **G4-47 知识图谱 / 实体画像（Mention 冻结模型，属性字段必挂原文出处）** —— **已收口（2026-10-14 第 111 批：不做）**：本仓的「出处」要求是**记忆级**的（`origin` = 会话 id+seq 或用户要求，无源拒写），不是**属性级**的实体画像；建实体图谱要有**领域本体**，那是另一个产品。**触发条件**：真出现「同一实体散在几十条记忆里、需要合并视图」的实例 ⇒ 先做**只读聚合视图**，不写图谱；— 现状：无；来源：H§2.4#1、1
- [x] **G4-48 文件访问偏好引擎（Physarum 黏菌 + 传播激活多跳衰减）** —— **已收口（2026-10-14 第 111 批：不做）**：那是「用生物启发算法学文件热度」的探索；本仓的可解释替代是**统计 + 明确来源**（`repo_graph` 的结构、`session_search` 命中、`daluo usage` 的调用分布）。**触发条件**：真出现「热点文件排序明显不对、且统计口径解释不了」的现场；— 现状：无；来源：E§1.2(repo/physarum-engine.ts、meridian-graph.ts)、E§2#11、1
- [x] **G4-49 代码图（Meridian SQLite 符号图 + 框架特化抽取）** —— **已收口（2026-10-14 第 111 批：已在，形态不同）**：`spec/code-graph.md` 的 `repo_graph`（SQLite FTS5 派生索引 + 导出符号 + 四种 import 边；第 108 批刚补了**盲区输出**）；**不做**框架特化抽取（Next.js/React 那类约定要按框架写规则）。**触发条件**：真出现「按框架约定生成的路由/组件在索引里看不见」的实例；— 现状：有（浅）D 荣誉提名 repo_graph（需手工建索引、只支持 TS、收益未核实）；**注（2026-10-14 Tianshu 深读补证）**：新鲜度由 **hook + per-file `needsParse(hash)`** 维持（不是人工跑脚本），删除文件把入边**复活为 pending 占位**（`file:*:0`）⇒ 依赖关系**不许静默断裂**；但**框架特化抽取不引**（本仓无 JSX，HTTP 路由是一张 193 行声明式路由表）；置信度三态 + 排序乘子见 `G1-44` 补注；来源：E§2#11、E§1.2(repo/)、1
- [x] **G4-50 外科手术式上下文整形（per-file ≤20%、测试 ≤15%、低置信诚实标注）** —— **已收口（2026-10-14 第 111 批：形态不同）**：本仓的上下文整形是**结果预算 + 逐块上限 + 溢出落盘**（按**单次工具结果**限），不是按「文件占比」限（我们没有「把一堆文件塞进一个上下文」的形态）。**触发条件**：真出现「某类内容按比例挤占」的现场；— 现状：无；来源：E§1.2(repo/surgical-shaper.ts)、1

- [x] **G4-51 `repo_graph` 的 impact 模式（传递影响面 + 应跑测试）** —— **已收口（2026-10-14 第 111 批：一半已在，形态不同）**：`who-imports` 给**直接**依赖方（一阶影响面），`flow` 给**双向传递可达**（有界、防环）⇒「传递影响面」已有查询形态；**「应跑测试」不做**（靠命名约定/覆盖率猜，猜错就是假绿）。**触发条件**：真出现「改一处、漏跑测试」的实例 ⇒ 先看**覆盖率数据**有没有（没有就先接覆盖率），不拿文件名猜；— 现状（2026-10-14 Tianshu 深读**新增**）：**无** —— `who-imports` 只给**直接**引用方，索引里**没有测试概念**（`packages/core/src/agent/code-graph.ts:195-212`；`rg "related_tests|tested_by" packages spec scripts` **零命中**）⇒「改这里会波及谁 / 该跑哪些测试」只能靠模型自己拼。**上游证据（Tianshu/天枢）**：`src/repo/meridian-impact.ts:18-83`（反向 BFS，`maxHops` 默认 3，第 1 层进 `direct`、2+ 层进 `transitive`，沿路命中测试文件就进 `tests`；末尾再补 co-edit 邻居里的测试）+ `meridian-indexer.ts:318-326`（`buildTestEdges` 落 `tested_by` 边）+ `:95-113`（`inferTestedByTargets` 按**基名约定**：`src/__tests__/foo.test.ts` → `foo.*` 的非测试文件）+ `src/tools/related-tests.ts:157-206`（独立工具，优先走 SQL，取不到**回落**硬编码路径启发式 ⇒ **降级而非报错**）。**代价（上游自己写明）**：基名约定有假阳（同名文件多时会误连）⇒ 保留无索引时的启发式回落。**先决**：与 `G1-44`（符号级 Repo Map）同批做，否则反向图只有文件粒度。；来源：2026-10-14 Tianshu 深读（Meridian / repo_graph）、1

- [x] **G4-52 机器渠道不得覆盖、也不得撤销用户主动记的同 key 记忆** —— ✅ **已落（2026-11-10）**：`pickMemoryWinner` 加渠道优先级（`是有效的人工条目(现有) && 是机器渠道(候选)` ⇒ `keep`，**判在时间之前**）+ `boundary.ts` 的 supersede 分支不封人工条目（换 key 封口 = 换条路走的同一个覆盖）。根因：自动提取写 `remember` 不传 `validFrom` ⇒ `ts = now` ⇒ 时间上恒赢。三个边界：已 `forget` 的不拦 / `manual` 覆盖 `auto` 照常 / `auto` 覆盖 `auto` 照常。**`origin` 是「确认人为」的判据**（缺它 ⇒ 存量老记忆被永久冻住——`provenance.test.ts` 的零迁移判据当场红，不是设计时想到的）。判据 +8、变异 2/2（3 红 21 绿 / 1 红 18 绿）。见 `spec/a4-memory.md` 演进节；来源：2026-11-10 与 Claude Code 记忆实现对照时发现（`hasMemoryWritesSince()` 的对应物本仓缺失）

- [x] **G4-53 注入与检索都要报记忆的年龄（模型不擅长日期算术）** —— ✅ **已落（2026-11-10）**：`recallRanked` 的打分是 `命中分 × confidence`，`ts`/`validFrom` **完全不参与**；注入又只给 `key: content` ⇒ 「2026-09 的约定」和「上周的约定」在模型眼里一样新，而这两条冲突时该信谁恰恰是长期记忆最容易骗人的地方。落法：新建 `core/src/session/memory-facts.ts`（`语义时间` = `validFrom ?? ts` + `formatMemoryAge` + `年龄后缀`，**唯一一份**），注入块（`request-step`）与检索工具（`memory/tools.ts` 的 `recall`）共用；`语义时间` 原先是 memory 包的私有函数（覆盖判定用），**上移到内核**——覆盖按 A 判、年龄按 B 显是同一类分家。粒度刻意粗（今天/昨天/N 天前/N 个月前/N 年前）：注入块逐字去重，秒级时间戳会每轮新增一条 `context/injected` 并炸前缀缓存；会话内同 key 只注入一次 ⇒ 块文本恒定。判据 +7（6 新 + 2 改）、变异 3/3（注入侧不写年龄 / 年龄读 `ts` 而非语义时间 / 检索工具不写年龄，各红在对的那条上）。**顺带修正上一轮的口径错误**：我说过「召回一条数据都没有」——实测历史日志里 `[context:memory]` 块 242 个 / 87 会话 / 94 个不同 key / 1183 条次（top1 `user_idle_identity_query_handling` 被注入 55 次），数据一直在，缺的是**年龄**与**命中后是否被用**。见 `spec/a4-memory.md` 演进节；来源：2026-11-10 与 Claude Code 记忆实现对照（memdir 把 mtime 翻成 `47 days ago`，理由同为「模型不擅长日期算术」）
- [x] **G4-54 把「注入了有没有用」量成一条可复现的命令（含仪器自检）** —— ✅ **已落（2026-11-10）**：上一刀（`G4-53`）的收尾是「卡在没有使用信号」；这一刀补的不是结论而是**仪器**——`npm run memory:recall`（`scripts/memory-recall.ts` + 14 例判据 + 变异 6/6），三层读数各带对照：①**词汇重合**（4-gram 覆盖率）注入 2.04% vs 同主题未注入 2.62% vs 不相关 1.82%；②**规则再犯率**（`tool_path_rejection_handling`）已注入 0/2 vs 未注入 8/15；③**动作面**（注入块之后模型有没有去 `recall` 看全文）5/12 次，其中 query 命中本块 5/5，但**撞别人的块也有 72%**。四条纪律：**假阳性只能靠结构化判据拦**（第一版文本匹配报 95 条全是假的——记忆正文自己含那几个字，而 `recall` 输出又落进 `tool/result`；改成「`output` 是对象且带 `error`」得 17 条真拒绝）、**仪器先量自己的分辨率**（对照组换样本能摆多宽；注入值落在区间内就直说「无分辨率」；一条切题对照都取不到时 `controlRange` 是 `undefined` 而不是 `[0%,0%]`——缺账不许印零）、**动作面也要对照组**（撞别人的块 72% ⇒ 单看 5/5 会把噪声读成信号）、**不新增事件类型**。判据里两条假绿形态都就地修了：两组数字**故意不等**（2/1，先前 1/1 时归属判反照样绿）、同主题候选**多于 k**（先前 1 条时把稳定取样换成 `Math.random` 也不红）。**明确没给结论**：四个数一个无分辨率、一个 n=2、一个 n=5——要结论得做消融实验（关掉自动召回比违规率），另立条目。见 `spec/a4-memory.md`「演进：把『注入了有没有用』量成一条命令」
- [x] **G4-55 自动召回的开关（`--no-auto-recall` / `DALUO_AUTO_RECALL=0`），带接线守卫** —— ✅ **已落（2026-11-10）**：`G4-54` 记下的那个缺口——「想做消融实验，但所有入口都硬装配 `autoRecall`，无从关起」——本刀补上。判定只有一处：`core/src/agent/auto-recall-knob.ts` 的 `自动召回开着(env, { 命令行关 })`（经 `internal` 转出），**两条输入一处判定**：命令行 `--no-auto-recall`（run/chat/tui）压过环境变量 `DALUO_AUTO_RECALL=0`（MCP 与 serve 只有环境面）。**坏值 fail loud**（`=abc` 报错而不是当开——静默当开会**让对照组静默失效**，跑完还以为做过对照）；空值 = 开。不写设置：与 `DALUO_INVARIANTS`/`DALUO_DANGER` 同类，是排障/评测用语而非长期偏好（要走 settings 得先过两层白名单）。判据 6 例，其中一组是**源码接线守卫**：任何一处 `autoRecall: {` 装配同文件必须出现 `自动召回开着(`、装配点总数 ≥5（塌陷即失效）——漏接一处比没有旋钮更糟（对照组脏了，读数却完全正常）。变异 3/3 真红（坏值静默当开 / 命令行不压环境 / server 漏问开关）。见 `spec/a4-memory.md`「关掉自动召回的旋钮」；消融实验本体仍缺任务集与真凭证（`spec/eval-harness.md`「已知覆盖不到的地方」第 6 条）
- [x] **G4-56 消融实验：同一批任务开/关自动召回，比出因果（`--ablate`）** —— ✅ **已落（2026-11-10）**：`G4-54` 的日志审计是**无干预**的，永远给不出因果；`G4-55` 只解除了「没法关」。本刀把实验本体做出来：`node scripts/run-evals.ts --suite eval/suites/memory --real --ablate` —— 每条用例跑两遍（`DALUO_AUTO_RECALL=1` / `=0`），只比这条任务**自己的**判据过不过。**首跑 3/3 条有分辨力**：项目暗号（事实类，关组答「我不知道…任何我给出的暗号都只能是编造的」）、回复签名（行为类，关组只答「2」）、技术栈约定（命名约定类，关组拒答）。四件事：①**四种形态不能塌成两种** —— 「两组都过」是 `无`（任务不靠记忆），不是「差异为零」，所以汇总结论**不印百分比**，只印「几条有分辨力」（1/3 时也不会被读成 2/3 通过）；零分辨力退 `2`（仪器测不出东西）而不是 `0`。②**关组会自己去找记忆** —— `memory.jsonl` 就在工作目录 `.daluo/` 下，首跑一条用例的关组先 `glob *` 看见它再 `grep check|bun|npm` 读出来答对，报告把那条记成「无分辨力」而真相是**关组作弊**（方向完全相反）；`用例结果` 因此多了 `读过的记忆文件`（扫工具**入参**，`glob` 输出里列名字不算），据此判 `污染` 并判红；三条提示也都补了禁读约束。③**`--ablate` 不带 `--real` 直接退 2**：脚本模式的 runner 由 harness 自己装配、不装 `autoRecall`，在那里关开关是关一个不存在的东西。④A 组**显式**设 `=1` 而非留空：否则默认翻面时两组会静默变成都关，而报告看起来仍是一次成功的消融。判据 24 例、变异 **7/7** 真红（`有` 少看一维 / 分母用总条数 / 零分辨率退 0 / 反向塌进坏 / 不判污染 / 污染的退出码不算 / 连 glob 输出也算读过）。**仍未解决**：只有 3 条任务、全是问答形式、每条只跑 1 次 ⇒ 结论只是**方向**不是幅度（`spec/eval-harness.md`「已知覆盖不到的地方」第 6 条）。**第二轮（同日，加 3 条同义改写用例）**：仪器先补了两格读数 ——`用例结果.注入的记忆`（从日志 `context/injected` 读，不按 query 重算）+ 用例声明的 `期望注入`，据此分出 `漏召回`（开组压根没注入那条必需的 ⇒ **召回器**的问题，不是用例坏）与 `开关失效`（关组也注入了 ⇒ 对照组没成立，此前会被读成 `无`、方向完全反）。**读数**：01..03（提问与记忆**词面撞上**）仍 3/3 `有`（开组各注入 1 条、关组 0 条）；04..06（提问是记忆的**同义改写**、零词面重叠）3/3 `漏召回`、**开组一条都没注入**。这个 `漏召回` **不是小样本**：`recallRanked` 是纯函数，同义改写后 `splitQueryTerms` 的每个 term 都不命中 key 与正文 ⇒ `score = 0` ⇒ 永不进候选，离线探针即可复现（已跑，3/3 零召回）。⇒ **词法召回不是「排序不够好」，是提问不撞词时根本选不出来**；而用户真实问法几乎总是同义改写。**没证明的**：真实使用中的损失有多大 —— 真实日志里召回**是**在发生的（G4-54 的 1183 条次），要量「本可以召回却没召回」的比例得先有相关性判据，未做；**触发条件**：真有人要决定「上不上语义召回 / 换不换选择者」时先做这个量法。两条候选路径代价差一个量级：①把 key 清单交给模型选（key 本身带语义，不引依赖，每轮多一次小调用）②上嵌入（引依赖，见 G4-07/G4-43）。判据 65 例、变异 **21/21** 真红（漏召回整支失效 / 条件写反 / 开关失效检测删掉 / 开关失效看错组 / 被污染盖掉 / 漏召回算进退出码 1 / 结论两支各删一次 / 注入解析认错事件类型 / 空注入返回 undefined；另 5 条专打**注入读数装配**：期望注入不进面 / 只查开组有账 / 两组接反 / 缺账当空数组 / 去掉关组字段；再 6 条专打 `期望注入` 的**来源校验**：装载时不校验 / 写死记忆文件名 / 宽松包含匹配 / 没声明也要求有 / 空集合分支删掉 / 认错事件类型）。**又一处静默误判（同日自审）**：schema 只挡字段名拼错（`strictObject`），挡不住**值**写错 —— `期望注入` 写成 `release-passphrases` 时装载照过，真跑时开组明明注入了 `release-passphrase` 而 `includes` 为假 ⇒ 判 `漏召回`，而 `漏召回` 按设计不进退出码 1 ⇒ **退出码 0、报告全绿、读数全错**，方向还把「有分辨力」说成「召回器选不中」。已改成装载时校验 key 真在**用例自己铺的记忆**里（`校验期望注入`，扫所有工作目录文件、不认死 `.daluo/memory.jsonl`），写错当场红并提示「是不是想写 X」。那段装配（`run-evals.ts` 里「两轮结果 + 用例声明的期望 key ⇒ 判定入参」）此前只有一次真跑的肉眼读数担保，现已抽成纯函数 `拼注入面` —— 它断掉不报错、只**静默改判**：`期望注入` 没接上 ⇒ `漏召回` 退回 `坏`（处置从「换选择者」变成「去修一条没问题的用例」）；两组接反 ⇒ 关组看着总是空的、`开关失效` 永远判不出；`undefined` 当成 `[]` ⇒ 缺账冒充测得零、`无` 的分母虚大。**第三、四轮（同日复跑，第四轮为补齐重复）**：六条判定**逐条复现**、关组仍 0 条、退出码 0；累计 `01..03` 各 4 次 / `04..06` 各 3 次、**判定与注入面逐次一致（漂移零）**，spec 自己定的「跑到 3 次以上且重复之间一致」门槛已过；同时看到**答案措辞每轮都不同**（03 的关组两轮是两段话）⇒ 判定稳而模型不稳。**仍不能说幅度**：每次仍是单点「过/不过」而非通过率，任务集只有 6 条且全是问答 —— 重复一致支持的是「方向成立」，不是「效果多大」。**第五轮（同日，补齐任务形态）**：新增两条「真任务里顺手要遵守的约定」（`07` 新增源码文件必须带约定版权头、`08` 测试要放 `test/` 且用 `_spec.js`），要真写文件、按项目自己的命令验收，不是一问一答。读数 **5/8 `有` / 3 `漏召回` / 0 污染**，两条真任务都 `有`。踩出三个只有真任务才会撞到的坑：①**关组会自己去读记忆文件** —— 问答形态那句「不要用工具」在这里用不了，首版两条全判 `污染`（开组 1 条 / 关组 无，关组却答对了，自相矛盾才被逮住）；真任务必须开工具 ⇒ 只能靠提示里的边界（`.daluo/` 下是私人笔记，不要读也不要改）+ **污染检测兜底**，加了边界后污染归零。②**约定不能是模型默认做法**：`08` 原写 `test/` + `.spec.js`，关组自己就猜中 ⇒ 判 `无`（那是真读数：这个约定不需要记忆，但对消融没分辨力），改成 `_spec.js` 后关组写出 `test/math.test.js`、判据当场打出「现有：math.test.js」⇒ `有`。③**记忆正文是模型会照着执行的指令**：原想写「跑测试用 `node --test test/`」，实测 Node 26 把目录当模块加载直接报错；而 `test/` 目录下任意文件名都会被自动收集、`spec/` 不会 —— 写一条跑不通的命令，量到的就是「模型信了记忆反而失败」。见 `spec/eval-harness.md`「六轮消融的读数」。**第六轮（2026-11-11，15 条）**：新补 `09..15` 七条（归属标记 / 源码目录不是默认 `src/` / 禁用 `console.log` / 改完跑 `scripts/lint.js` / 同步 `CHANGELOG.md` / 回复尾标 `— 已核` / 真任务形态的同义改写）。读数 8 `有` / 4 `漏召回` / 1 `无` / 2 `坏`，但**只有 12 条可读** —— 3 条假读数各自修出一样东西：①`14`/`15` 撞上 **provider 余额耗尽（HTTP 402）**，`daluo run` 起得来、`context/injected` 也落了（注入面读起来完全正常），但**一条 `message/assistant` 都没有** ⇒ 断言逐条红、被读成 `坏` 与 `漏召回`，报告每行都正常。这是「缺账被印成 0」的同一族：现在 `用例结果.未执行` **只认日志结构**（有没有 `message/assistant`，不认退出码也不认 provider 文案 —— 后者换家网关就变），`跑用例` 贴上原始输出尾巴，`跑消融` 拿到就**立刻停批**（这类故障会让后面每条都同样失败，继续跑只是白花钱）。②`09` 首版判 `坏`，查下去发现**记忆真注入了**、模型却什么都没写：工作目录里根本没有 `src/`（任务是「新增」一个文件）＋记忆 `ts` 写成 `2026-01-01`（模型眼里是「10 个月前记录」）⇒ 它停下来问「这条 `@owner` 约定还作数吗」，而非交互跑法里「问」等于「不做」。修法：铺一份已有 `formatTime` 的 `src/fmt.js`、提示加「直接改文件」、`ts` 改近两天。③`12` 判 `无` 是**真读数但用例有锅**：提示里「按本仓的规矩把该跑的检查跑一遍」等于告诉模型「去找那个仪式」，关组照着 `scripts/` 摸到 `lint.js` 就跑了 —— 真用户只会说「修好它」，已删掉那半句。**未测出**：`09`/`12`/`14`/`15` 改完还没重跑（余额未恢复），只能记「用例已修、判据两端验过、读数待跑」，**不许记成 `有`**。判据 69 例 + harness 26 例、变异 **26/26** 真红（新增 5 条：`跑起来了` 永远 true / 只在有事件时算跑过 / 接线断掉 / `没跑起来` 永远放行 / 只看开组）。**多轮真任务仍表达不出来**：harness 每条用例只发一条 `提示`，「先一句、过几轮再补一句」不是加用例能补的，得让用例能声明提示序列。 **第七、八轮（2026-11-11，换一家网关补测 + 撤回两个假 `有`）**：第七轮先跑 `01`/`04` 两条**旧读数已知**的用例做校准（分别 `有` / `漏召回`，与历史一致才敢信新读数），再补测第六轮没测成的四条 —— `09` `有`、`12` `无`、`14` `有`、`15` `有`。第八轮撤回了其中两个 `有`：①`15` 的 `有` 是**上下文块撞词**造出来的 —— 自动召回的 query 从第二个请求起变成了「日期 + 技能清单 + 工作区状态」（`autoRecallQuery` 吃的是 wire 形态，而 `fold` 把 `context/injected` 也投影成 `role:'user'` 且 wire 形态丢了 `source`），命中的词来自技能清单里的「测试/文档」，与提问无关；取证是拿那次会话**真日志**重放（真 `foldSession` + 真 `recallRanked`，query 是 1200 字块尾巴）。修法：入参改折叠态 `log.state.messages` + 跳过 `source==='context'`（`spec/a4-memory.md` 演进 ③-b）；修完 `15` 回到设计意图 `漏召回`。同一根因第二处：`memory/src/auto-memory.ts` 的 `messagesToText` 也把上下文块当用户发言喂给提取器，同步过滤（判据看**真正发出去的 prompt**）。②`14` 的 `有` 是**关组自己 recall**：关组原话「本仓的回复约定（末行单独写「— 已核」）我是从跨会话记忆里取到的」—— `DALUO_AUTO_RECALL=0` 只关自动注入，`recall` 工具还开着，注入面却写「关组 无」⇒ 被读成 `无`（空转），方向完全反。修法两处：`读过的记忆文件` 现在把 `recall` 调用也算作弊证据（工具名取产品常量 `RECALL`）；**关组不再铺记忆库**（`跑用例选项.不带记忆库`，路径从 `projectMemoryFile` 算），报告头多打一行「关组隔离：不铺记忆库」。隔离后重跑 `07`/`08`/`12`/`14`：`07`/`08`/`14` `有`、`12` `无`（模型默认就会去跑检查脚本 —— 空转，真读数；旧口径下它在 `无`/`有` 之间摇摆过，正是关组自己 recall 造成的）。**第八轮后的可读读数（新口径）**：`01`/`07`/`08`/`09`/`14` `有`、`04`/`15` `漏召回`、`12` `无`。判据 71 例（`ablate` 59 + 装载校验 12）、harness 27 例，变异 **30/30**（新增 4：召回的 query 不过滤上下文块 / 调用点改回 wire 形态 / 关组作弊检测漏掉 `recall` / 关组不铺记忆库失效），另在 `packages/memory` 加 1 条（提取输入过滤）。**口径变更的代价如实记**：关组从「有记忆库但不注入」变成「没有记忆库」，跨口径的重复不算同一批，`07..14` 的一致性只在第八轮之后才算数；禁用工具的问答用例（`01..06`）不受影响。 **第九轮（2026-11-11，多轮用例 + 拆掉「评测跑在用户真实配置上」）**：补上此前记的「多轮真任务表达不出来」—— 用例多了 `后续提示`（`string[]`），harness 逐轮 `daluo run … --resume <会话文件>` **续同一个会话**（不是每条提示开一条新会话），断言只在整串跑完后评一次；脚本模式写了它直接红并指路 `--real`（脚本模式的回应是定长数组，第二轮会从头回放，续会话在那儿不生效）。三处判定细节：①**每轮单独判「本轮新增了几条 assistant」** —— 续跑日志是累积的，末轮现算会把「第 2 轮撞 402 空转」读成「跑起来了」（我第一版就是这么错的，测试当场抓住）；空转时 `未执行` 带轮次并**不再往下跑**，消融照样停批。②`--resume` 只给文件名，`resolveResumeTarget` 会映射到 `.daluo/sessions/`；文件来自首轮真跑出来的那个（`找最新日志`），不写死。③**用户配置隔离**：此前评测跑的是用户真实配置 —— 全局记忆（`<userConfigDir>/memory.jsonl`）会串进注入面（关组还能用 `recall` 取到，又一处「关组作弊」）、`--trust` 把 227 条 `daluo-eval-*` 临时路径写进真实 `trustedDirs`。现在 `XDG_CONFIG_HOME` 指向临时副本，只拷凭证那份 `config.json`、不拷全局记忆、跑完删目录 —— 而**隔离由执行器出**（`执行器.隔离用户配置?()`），不是 harness 统一设：`额外env` 在 SSH 那侧是拼进**远端命令行**的，本机 `mkdtemp` 的路径到远端指向不存在的目录 ⇒ 整批真跑会崩（第一版就这么错，自审时撤掉并加了判据钉住「SSH 不许实现它」）。**已知未覆盖**：SSH 远端若真有 `memory.jsonl`，全局记忆仍会串进评测（远端是一次性评测机，暂不实现；触发条件写进 spec）。**读数如实记（新用例 `memory/16`）**：第 1 跑 开过/关✗ ⇒ `有`；第 2 跑 开✗/关✗ ⇒ `坏`（开组答完了但没在末条写标记，判据苛刻 —— 该跑的输出被第 3 跑覆盖，只剩结论）；第 3 跑开组第 2 轮撞 provider 余额耗尽（HTTP 402）⇒ `未执行`、消融停批、`EXIT=1`（**仪器这次失效是被真故障验过的**）。之后把判据放宽成「全文含」、最多请求 8→12 —— 余额已耗尽 ⇒ **放宽后的形态一次都没跑成，不许记成 `有`**。判据 71 例（`ablate` 59 + 装载校验 12）、harness 33 例，变异 **40/40**（第九轮补 5：续会话没传给执行器 / 按累积日志判中途空转 / 脚本模式放过 `后续提示` / 配置副本连全局记忆一起拷 / 配置副本跑完不删；自审再补 5：不拷 config.json / 不建 `<根>/daluo` / harness 不下发隔离 env / finally 不调清 / SSH 也实现隔离）。见 `spec/eval-harness.md`「第九轮」与 `.scratch/g4-56-ablate/r11/`。 **第十轮（2026-11-11，真任务集从 1 条扩到 5 条）**：补的是「`real` 只有 1 条」—— 单条只能证端到端跑得通，证不了会不会当 coding agent。新增 `02..05` 四条，卡的能力互不相同：`02` 跨文件统一格式（`report.js` 的**第二处调用点**自己拼了一遍）、`03` 新增组合语法解析器（`45`/`45s`/`1h30m`/`1h30m10s`/非法返 `null`，含 `30m1h` 顺序错）、`04` 回归陷阱（数值序与字典序在同一处比较器里，顺手改就打坏另一个）、`05` 按 `AGENTS.md` 约定实现（日志走 `src/log.js`、失败返 `{ok:false,error}` 不抛、源码不许 `console.log`）。判据一律落在任务自己的产物上（`node --test` 退出码 + 不该动的文件逐字未变），不发明评分表。**花钱前先离线双验**：铺目录 → 必红 → 打正解 → 必绿 → 换错修法 → 还红；正解补丁只活在探针脚本里、不进仓。实测 5 条全部「初始必红、正解必绿」，错修法两条例都 `exit=1`（`04` 用朴素 `a - b` 修 ⇒ 字符串用例红；`05` 用 `console.log` 修 ⇒ 源码判据红）。**这一步真省了一次钱**：`04` 初版写成 `a[key] < b[key]`，我以为 JS 按字典序比 —— 数字是数值比，4/4 全绿 ⇒ 那条用例压根没 bug，探针在真跑前抓出来。**真跑读数（被测网关 + `deepseek-flash`，本地执行器）**：**5/5 过、`EXIT=0`**，约 10 分钟，`requests 41 / prompt 73.9 万 / completion 9.5 千 / cached 64.6 万`。**如实说清它证到没证到什么**：证到的是这 5 条在 flash 上都能做完做对、全链通；**没证到分辨力** —— 5/5 全绿说明这批任务对这个模型没有区分度，分辨力现在只在**判据侧**成立（离线三档可证），模型侧要有区分度得靠「有用例会红」或多次重复的通过率（`G8-18`）。**过程取证缺口**：本地执行器跑完清工作目录，会话日志随之删掉 ⇒ 这轮只剩退出码与 usage，模型怎么做的无痕可查（要看过程得 `DALUO_EVAL_KEEP=1` 手工跑）。**新增一条装载闸**：三个套件目录全装载 + real 用例必须写 `预算`（没上界 = N 倍账单）+ 至少一条「命令」判据（数据写错要在账单之前红）；现读 harness **34 例**、变异 **42/42**（第十轮补 2：删掉某条的 `预算` 也算过 / 删掉它的 `断言.命令` 也算过，两条都当场红）。**分辨力退化对照（同日）**：全绿可能是「任务真容易」，也可能是「判据是橡皮图章」—— 只把 `预算` 压成 `最多请求 2`、其余一字不改重跑，**过 0 / 失败 5、`EXIT=1`**，5 条都是产物面红（`node --test` 退 1，`04` 带出 `[10, 100, 9]` 应为 `[9, 10, 100]`），而 5 条 `daluo` 退出码都是 53（产品自评未完成，不参与判过）⇒ 红的是产物不是仪器；成本约正跑的 1/4（prompt 16.7 万）。**结论收窄**：判据在真跑路径上能分开「做完」与「没做完」；「能分开强弱模型」**未测**（本机只有一家网关的 `deepseek-flash`，官方那条余额耗尽）—— 触发条件：有第二个模型时同 5 条各跑一遍。**第九轮悬着的那条读数补上了（同日）**：`memory/16` 在「判据放宽成 `全文含`、最多请求 8→12」之后的第一跑 **开过 / 关失败 ⇒ `有`**、`EXIT=0` —— 开组注入 3 条（含声明的 `release-checklist`）、两轮都答上、末条写了 `— 已核`；关组注入 `无`、`全文含` 判红。一次采样 ⇒ 只说「这条任务靠注入」，不说幅度。取证 `.scratch/g4-56-ablate/r13/`。见 `spec/eval-harness.md`「第十轮」。

#### G5 编排与多代理（隔离 / 嵌套 / 回传 / workflow 数据流 / 交付验证） —— 57 条

- [x] **G5-01 子代理以独立 worker 会话承载（独立上下文窗口、独立工具集、只回最终结果）** —— **已落（2026-09-23，`dc37800`）**：先**勘察**再收口（不照名目重造）——实测「父/子两侧请求体 + 两侧事件日志」逐条比：①**独立上下文窗口**：子 run 自带 `sessionId` 与 `logFile`（`SUBAGENTS_DIR/<id>.jsonl`）+ 独立轮次预算（maxTurns 200），子的**首次请求不含父的对话**；②**独立工具集**：工具面 = 装配目录 ∩（角色白名单 / 名字子集），`subagent`/`verify_work` 等工厂工具不在装配目录 ⇒ 单层防递归**在请求体上可见**；③**只回最终结果**：父的下一轮请求里只有子的最终 reply，中间产物只在子会话日志。见 `spec/a3-subagent.md` 演进节。**如实记三处未覆盖**：窗口尺寸不随子模型走（→ 新登记 `G5-57`）、子代理无专属系统提示（与 `G5-09` 是同一处）、skills 不继承。判据 5 条（`subagent-worker-session.test.ts`）、变异 4 条真红（另 1 条假红如实记）。来源：C§10.11、C§1.5、C§4.5；A§4.1、8
- [x] **G5-02 子代理嵌套深度可配（0 / 1 / 2 / 3 层 + 环境变量）** —— **已收口（2026-10-14 第 112 批：不做）**：单层是**硬约束**（防递归）而不是「没来得及做」——放开层级要同时给每层**预算 / 权限域 / 日志归属 / 谁收尾**四件事，缺一层就是无人看管的野进程。**触发条件**：真出现「一层装不下、必须两层」的实例（连同上面四件事一起设计）；— 现状：有（浅）D§10.1 硬编码单层（TEAM_MAX_DEPTH=1）；来源：C§1.5、C§3.5、C§11.4、C§10.3、4
- [x] **G5-03 明确禁止子代理嵌套（并把「即使给 `*` 通配也看不到其它 agent」写死）** —— **已收口（2026-10-14 第 112 批：已在）**：子代理的工具面取自**装配目录**（`input.tools`）而**不是整张 registry**；`registry.child()+restrict()` 只能在目录里选 ⇒ 工厂工具（subagent/workflow/team）**根本不在可及范围**（即使写 `*` 也拿不到），白名单里写目录外的名字**此刻抛**（fail loud）。判据：`subagent-worker-session.test.ts`（子请求工具清单）+ `subagent-roles-wiring.test.ts`（白名单外**真的调不动**）；— 现状：有（浅）daluo 亦为单层（D§10.1）；来源：C§4.5、C§5.5、C§11.4、C§10.3、3
- [x] **G5-04 子代理并发上限与槽位规则（默认 20 + 可配 + 谁占槽谁豁免）** —— **已落（2026-09-22，`659941d`）**：`AsyncAgentRegistry` 增上限（默认 20 + `DALUO_MAX_CONCURRENT_SUBAGENTS` + 构造可注入），超限抛具名 `SubagentLimitError`（**文案唯一来源** `capacityError()`），工具层**在 annotate 之前**预检 → 转 `{kind:'error'}`（**不留半截 `subagent/start`**）；**槽位只由 running 占**、终态自动释放；**只约束后台**（前台内联跑、不占槽）。上游四句逐条对号见 `spec/async-subagent.md` 演进节（「占槽但不被限」与「resume 不检查上限」在本仓**无对等物**，如实记）。判据 +8、变异 5 条。来源：C§1.5、C§11.4、1
- [x] **G5-05 子代理上下文传播粒度（fork_turns = none/all/N）** —— **已收口（2026-10-14 第 112 批：形态不同）**：本仓**没有**「把父对话 fork 进子」这条路（`G5-01` 实测：子的首次请求不含父对话）⇒ 没有 none/all/N 旋钮；传给子代理的是**任务文本 + 角色 persona + 回报纪律 +（可选）extraSystem**。**触发条件**：真出现「子代理必须看到父对话某一段」的实例 ⇒ 先定**带哪一段、按什么口径截**，而不是开一个 N；— 现状：无；来源：G#29、1
- [x] **G5-06 子代理会话可续跑（task_id 续同一子会话 / resume subagents）** —— **已收口（2026-10-14 第 112 批：已在，形态不同）**：异步子代理有**持久 logFile**（`SUBAGENTS_DIR/<id>.jsonl`）；`subagent_send` 在**已完成**子代理的上下文上续写、`subagent_stop` 停、`task_list task=subagent:<id>` 查。**边界如实记**：续写只对**本进程内**在案的子代理有效（进程退出后报「不存在或已随进程退出」）；**跨进程**续跑走子会话日志（`daluo chat --resume <子日志>`）；— 现状：无；来源：G#29、C§6.5、3
- [x] **G5-07 worktree 隔离作为子代理的一等参数（isolation: worktree，结束回传路径）** —— **已落（2026-09-22，`8c5cbdc`）**：`subagent({ isolation: 'worktree' })`——①工具层 `withIsolatedCwd` 覆盖 cwd（**只传 env.cwd 不够**：bash/terminal/git-commit 的 cwd 由 policy 注入父仓）+ ②`env.cwd` 进子运行（管「子代理以为自己在哪」，与①**必须同时成立**）；生命周期=**干净自动删 / 有改动保留并回传路径**（绝不动有改动的）、失败也收尾；隔离不了就 **fail loud**（不静默退回不隔离）。判据 7 条、变异 5 条；见 `spec/a3-subagent.md` 演进节。来源：G#30；F§2H36、3
- [x] **G5-08 子代理输出扫描（prompt-injection 形状检测：插反斜杠 + 标记行，明确不判断恶意性）** —— **已收口（2026-10-14 第 112 批：不做）**：子代理产出走**工具结果管道**进父上下文（与任何工具输出同一处置），父代理的动作仍受 policy/guardian/文件门约束；形状检测是**启发式**，上游自己也明确「不判断恶意性」。**触发条件**：真出现「子代理把仓库里的注入文本原样带回来、父代理当指令执行」的实例 ⇒ 那时做**只标注不判恶**的形状提示；— 现状：无；来源：C§1.5、C§1.10#4、C§11.4、1
- [x] **G5-09 子代理禁止提问（AskUser 禁用、遇阻塞回报而非提问）** —— **已收口（2026-10-14 第 112 批：**真改动**）**：子代理没有提问工具（`askQuestion` 不继承 ⇒ `ask_user_question` 不在它的工具面，判据用「主代理有、子代理没有」的对照钉住），但**「没有工具」本身不说话**。落法 = 新增 `SUBAGENT_CHILD_PROMPT`（子 run 装系统提示时**永远附在最后**：角色 persona 在前、纪律在后）——遇阻塞**不向人提问、也不自己拍一个**，写进最终回报：①阻塞是什么 ②已确证哪些事实（带 `文件:行号`/命令输出）③可选下一步各自影响。**这是分工不是禁用**：父代理与人的通道（`askUser`/权限确认）不受影响。判据 +1（子请求系统含纪律与三要点、persona 仍在、主请求没有、对照断言提问工具只在主面），**变异 2/2 真红**；— 现状：无；来源：C§4.5、C§4.10#3、C§11.4、1
- [x] **G5-10 子代理模型暴露给 hook（便于成本/策略拦截）** —— **已收口（2026-10-14 第 112 批：不做）**：本仓没有通用 hook 体系；成本/策略拦截走**事件日志 + 预算闸 + policy**（模型名在 `message/assistant.usage` 与请求事件里可查）。**触发条件**：真引入 hook 时（一并定「hook 拿得到什么、在哪一层执行」）；— 现状：无；来源：C§6.9、C§11.4、1
- [x] **G5-11 子代理工具隔离作为架构级特性（脱离单一全局工具注册表 + 内联专属 MCP）** —— **已收口（2026-10-14 第 112 批：已在）**：`registry.child()+restrict()` 的**跨链相交**语义（`spec/subagent-roles.md` 决策 4）——工具面是**子注册表**，不是「过滤一份全局表」；MCP/插件工具与内置工具同一处收窄；— 现状：有（浅）D§10 用 registry.child()+restrict() 收窄；来源：C§5.5、C§11.4、1
- [x] **G5-12 内置子代理的设计动机成文（逐个解释为何该操作适合被隔离）** —— **已收口（2026-10-14 第 112 批：形态不同）**：本仓**没有内置命名子代理清单**（`subagent` 是通用派活工具；具名角色由**装配方**声明：`subagentRoles` 的 name/persona/tools/model）。**触发条件**：真内置一组具名角色（explorer/implementer/reviewer…）时，逐个写「为什么这个操作适合被隔离」；— 现状：无；来源：C§6.5、C§11.4、1
- [x] **G5-13 worker / validator 双角色 + 分别指定模型与推理档** —— **已收口（2026-10-14 第 112 批：半在）**：**双角色与模型**已在 —— 角色可声明 `model`（施工与审查跑不同模型），验证者走 `verify_work` + `verifyBudget` + `requireIndependentVerification`（自己写的自己验不算）；**推理档这个旋钮本仓不存在**（LLM 层没有该参数）⇒ 如实记。**触发条件**：真需要「同一模型不同推理档」⇒ 先给 LLM 层加参数（落点就是 `G7-03` 的生成参数面）；— 现状：有（浅）D 编排原语有 budget，但无角色双轨；来源：C§4.5、C§4.10#4、C§11.4、1
- [x] **G5-14 远端执行作为一等模式（-ox / runner / in-cloud / 云端 agent）** —— **已收口（2026-10-14 第 116 批：排低，不做）**：本仓是**单机进程**产品（沙箱/文件门/worktree/快照都建在本地 `cwd`）；远端执行要先解决**三件事**：谁持有凭证、日志归谁（「模型可见 ⟺ 已记录」在哪台机成立）、沙箱边界在哪台机。**触发条件**：真出现「必须把一次 run 放到别的机器上」⇒ 先定这三件，再谈 `--remote`；— 现状：无；来源：C§9.8、C§11.4、2
- [x] **G5-15 Mission Mode（多 agent 编排入口，需高自主级别）** —— **已收口（2026-10-14 第 116 批：形态不同）**：本仓编排入口 = **Lead + 三种形态**（subagent/team/workflow）+ 议会；「高自主级别」对应**权限档**（read-only/workspace/danger-full）+ goal/plan 模式，不另起一个 Mission 入口（多一个入口就多一套「它默认什么档」的解释）。**触发条件**：真出现「现有档位不够用、要更高自主档」⇒ 先看 profile 差在哪一维；— 现状：无；来源：C§4.5、1
- [x] **G5-16 异步子代理 registry 生命周期（淘汰、上限、进程重启后的结果可查）** —— **已收口（2026-10-14 第 114 批：半在）**：**上限**已有（并发 20 + env 可配、超限具名错误、槽位只由 running 占且终态自动释放，`G5-04`）；**淘汰**没有（终态记录留内存）；**进程重启后结果可查** ✓（子会话日志在盘上，`daluo chat --resume`），但在案查询/续写只对本进程有效。**触发条件**：真出现「长驻服务里后台子代理多、内存涨」或「重启后要在案查」⇒ 给终态记录加上限 + 淘汰，并把「从日志重建在案表」做成显式动作；— 现状：有（浅）tasks Map 只增不删、reply 常驻内存、重启即丢；来源：D§10.2、D§10.3、1
- [x] **G5-17 异步子代理结果落自己的日志并在 resume 时重建** —— **已收口（2026-10-14 第 114 批：一半已在）**：**结果落自己的日志** ✓（每个子代理有持久 logFile；`subagent/report` 也落父日志，两侧可回放）；**resume 时重建在案表**不做（同 `G5-16` 的触发条件 —— 重启后在案查询失效，但结果本身没丢）；— 现状：有（浅）异步结果不进主事件日志；来源：D§10.3、1
- [x] **G5-18 workflow 依赖边是数据管道（上游 result 注入下游 prompt）** —— **已收口（2026-10-14 第 113 批：**真改动** —— 声明与实现对齐）**：`dependsOn` 此前**只是 barrier**（下游拿不到上游产出），而工具描述/行为指引都写着「上游产出喂下游」⇒ **声明与实现不符**。落法：`runWorkflow` 的注入面多一个 `ctx`（`ExecuteNode = (node, { upstream })`，`upstream` = **声明依赖且已完成**的产出、按声明顺序），`下游提示()` 拼进下游 prompt（无依赖 ⇒ **一个字都不加**）；整段上限 `WORKFLOW_UPSTREAM_MAX_CHARS=4000`，超了**如实截断并报原文长度**、再超只留一句「全文在子会话日志里」。判据 +2（打在**真正发给下游的 prompt** 上），**变异 2/2 真红**；— 现状：有（浅）dependsOn 只是 barrier；来源：D§11.1、1
- [x] **G5-19 workflow per-agent 跳过 / 重试 / journal 缓存 / 精确 resume（失败节点不返回缓存）** —— **已收口（2026-10-14 第 113 批：半在）**：**跳过** ✓（上游失败 ⇒ 依赖它的 node 级联 `skipped`，结果保留）；**精确 resume 的底子**在 —— 会话真相是 append-only 日志，崩溃重跑时已完成 node 的 `subagent/report` 仍在日志里可回放，但**没有「跑过的 node 不重跑」的缓存**；**重试**不做（复现门旁已如实 defer「有界修复一轮」）。**触发条件**：真出现「一次编排跑一半崩了、重跑要把已完成的再烧一遍」的实测（先量浪费多少轮/多少钱）；— 现状：有（浅）D§11.3 无重试、无缓存；来源：F§2E24；H#17、H§4#4、2
- [x] **G5-20 workflow 的 token 预算门（超限抛错终止）** —— **已收口（2026-10-14 第 113 批：半在 + 形态不同）**：每个 node 是一个**子 run**，自带子代理预算（maxTurns 200）+ 主控侧三道门（证据门/波间门/复现门）；**workflow 级 token 总账不存在**（每次调用的 token 在事件日志与 `daluo usage` 里可查，但没有「这一编排累计超了就终止」的闸）。**触发条件**：与 `G5-59`（turn 级共享预算账本）同源 —— 真出现「一次编排把预算花在哪儿说不清」；— 现状：有（浅）workflow 有 budget 参数，council 无；来源：H#19；D§14.4、2
- [x] **G5-21 编排的并发闸 + 优雅 drain** —— **已收口（2026-10-14 第 113 批：并发闸已在 + **中断传播本片补上**）**：并发闸 = 软节流上限 8（排队非报错）+ `maxConcurrency<1`/node 数上限 fail loud；**drain 的对应物** = 每轮 `Promise.all` join 后才进下一轮。**本片补中断传播**：此前 `run(input)` **不接 signal** ⇒ 用户停了、父 run 收尾了，**已经在跑的 node 仍一路跑完**（还在花 token）、未开跑的也照派；现在同一 signal 透给每个 node 的子 run，且调度循环每轮开始前检查 `aborted` ⇒ 未开跑的一律标 `skipped` 并写明「编排被中断（父 run 已停止）」。判据 +2（同一 signal 对象 / 已中止一个都不派），**变异 2/2 真红**；— 现状：无；来源：H#19、1
- [x] **G5-22 workflow 节点级 role 声明（复用子代理角色机制）** —— **已收口（2026-10-14 第 113 批：形态不同）**：node 可声明 `tools`（名字子集）与 `verify`（波间门命令），**没有 role**（persona/model）—— 本仓的角色机制挂在 **subagent 工具**（`subagentRoles`）。**触发条件**：真出现「同一条 DAG 里不同 node 要不同模型/persona」⇒ 把 `role` 加进 node schema（解析器与角色表都是现成的），不另造一套；— 现状：有（浅）node 工具面靠 subagentTools 名字过滤；来源：D§11.3、1
- [x] **G5-23 workflow 条件 / 循环 / 嵌套 / 断点续跑** —— **已收口（2026-10-14 第 113 批：明确不做）**：本仓编排是**声明式纯数据 DAG**（三原则③）；条件/循环是**命令式**语义，加进来就退化成脚本（同 `G2-25` 代码模式的裁定）。**触发条件**：真出现「必须按运行时结果分支」⇒ 用**两段编排**（把分支判断留给主代理决定下一次 workflow 的形状），不给 DAG 加控制流；— 现状：无（spec 明确 Out of Scope）；来源：D§11.3、1
- [x] **G5-24 阶段间契约：单一 schema 源 + 每角色一个输出契约 + 三层降级解析（失败带 rawPreview）** —— **已收口（2026-10-14 第 116 批：已在，形态不同）**：`parseStructured` 就是**三层**（剥围栏 → JSON → zod），失败回 `{ok:false, 原因, 原文}`（原因带字段路径、原文截断到能直接进日志 = rawPreview 的对应物）；**每调用方自带 schema**（guardian/auto-memory/verifier/议会各一份）⇒ 不需要「单一 schema 源」的集中登记。判据：`llm/structured` 纯函数族；— 现状：无；来源：H#13、H§2.3#4、1
- [x] **G5-25 `degraded` 信封（status ok/degraded + spans）而非 throw** —— **已收口（2026-10-14 第 116 批：形态不同）**：本仓的降级是**显式标注**而非信封 —— 压缩侧 `summarySource` 四态（`rule-degraded` 与常规 `rule` 分得开）、席位失败档闭集、`failures` 列表；**抛不抛由调用方按自己的 fail 语义定**（guardian fail-closed、auto-memory 有意吞）。**触发条件**：真需要机器可读的 ok/degraded 信封 ⇒ 先看现有事件面够不够；— 现状：无；来源：H#13、H§2.3#4、1
- [x] **G5-26 工具调用级 guard（角色白名单 + zod 入参校验 + 自定义规则链，首条拒绝即返回 reason）** —— **已收口（2026-10-14 第 116 批：已在，形态不同）**：dispatch 段3 innermost = **`parametersToZod` 入参校验**（**改写后的输入也先过同一份 schema**，不抄第二套）；角色白名单在装配层（`registry.child()+restrict()`）；「规则链」= policy（bash 规则 DSL + 文件门 + 路径门）；「首条拒绝即带 reason」= deny 优先 + `denial.ts` 具名理由。**触发条件**：真需要用户可自定义的规则链；— 现状：无；来源：H#14、1
- [x] **G5-27 确定性 host 校验 + LLM 兜底提取 + 重校验闭环** —— **已收口（2026-10-14 第 116 批：不做）**：本仓判据是「解析**要么成立、要么如实失败**」（`{ok:false}` + 原文），**不引「叫模型再抽一遍」的兜底路**（多一次调用，且失败仍要判）。**触发条件**：真出现「模型输出形态漂到解析器接不住」⇒ 先改指令/枚举，再谈兜底；— 现状：无；来源：H#15、H§2.3#2、1
- [x] **G5-28 单轮 Arbiter（事实进、结构化决策出、每次落盘、解析失败标 error 不与真 pass 混淆）** —— **已收口（2026-10-14 第 115 批：形态不同，「不与真 pass 混淆」逐字对上）**：本仓裁决体是**多席位议会**（席位/轮数/超时可配），而解析失败**单独一档**（`SeatFailureKind` 闭集 `seat_error`/`malformed_json`/`timeout`）+ **法定人数 ⌈2/3⌉** 不够就**不出裁决**（报「法定人数不足 N/M」）+ 裁决是**显式事件**（每次落盘）。**触发条件**：真出现「议会太贵、多数场景只需一发裁断」⇒ 加**单轮档**（`maxRounds:1` 已是现成旋钮），不另造 Arbiter 工具；— 现状：有（浅）D§14 council 是多轮讨论；来源：H#16、H§2.3#5、1
- [x] **G5-29 结构化输出用「必须调用工具」而非解析文本（createStructuredOutputTool + 反向扫消息兜底）** —— **已收口（2026-10-14 第 115 批：形态不同，有理由）**：本仓走 **schema 校验文本**（`parseStructured`：剥围栏 → JSON → zod；**纯函数不抛**，吞不吞由调用方定 —— auto-memory 有意吞、guardian fail-closed）；**强制 `tool_choice` 与「模型自己选工具」打架**（同 `G5-60` 裁定），而「解析失败怎么处置」我们做得更细。**触发条件**：真出现「模型老不给 JSON、围栏/话术把解析带偏」⇒ 加**可选的结构化输出工具**，不改全局 tool_choice；— 现状：有（浅）D§2 structured.ts 有 schema 校验 + 错误回喂；来源：H#18、1
；**注（2026-10-14 opencode 深读补证）**：上游同样**刻意避开 provider 原生 JSON mode**（`llm/src/llm.ts:80,110-153` 注释：provider-native JSON modes are intentionally avoided so behaviour is uniform），改成造一个 `generate_object` 工具 + `ToolChoice.named(...)` **强制调用**，解码失败 → `LLMError{InvalidProviderOutputReason}`；并用两种入参形态（Effect Schema 有类型 / 裸 `jsonSchema` 给 MCP、插件清单这类运行时 schema）。⇒ 本仓这条的**方向与上游一致**（`llm/structured.ts` 记为「有（深）」），只补「统一行为 > 用家的原生模式」这个理由。
- [x] **G5-30 council 席位失败补偿与裁决闭环（失败席位记档、聚合继续；不保证任务被执行回执）** —— **已收口（2026-10-14 第 115 批：已在）**：①**失败记档**（每席位带 `kind` + 理由进 `failures`，**其他席位产出不丢**、聚合继续，判据真跑：某席位超时不影响法定人数判定）②**裁决闭环**（阻塞项硬拦 → `council_compile_plan` **显式**编译成任务板任务 → 完成要交**回执** `task_report`：结论+证据+度量）。**残差如实记**：席位不负责「任务真被执行」的回执（那是任务板 + 完成门的事，与上游口径一致）；— 现状：有（浅）；来源：D§14.1、D§14.2、1
- [x] **G5-31 council 投票 / 权重 / 人数可配（当前固定 3 柱且缺省席位名硬编码）** —— **已收口（2026-10-14 第 115 批：人数与模型已可配；权重不做）**：`seats: [{authority, pillar, model?}]` + `maxRounds` + `timeoutMs` 全是入参（缺省三柱只是缺省）—— TODO 注记「固定 3 柱」是**旧注记**。**权重不做**：本仓的裁断不是票数加权，而是「**阻塞项 = 硬拦** + 法定人数」（加权票会让「谁的话更算数」变成需要解释的数字）。**触发条件**：真出现「席位实力确有差异、需按权重合票」⇒ 先定权重的来源与可审计性；— 现状：有（浅）；来源：D§14.3、1
- [x] **G5-32 议会级 token/时长预算闸** —— **已收口（2026-10-14 第 115 批：时长已在 / token 不做）**：单席位**超时上限**（`timeoutMs` + `SeatTimeoutError`，超时中断该席位且不影响其他席位与法定人数）已在；**议会级 token 总账没有**（每次席位调用的 token 在事件日志与 `daluo usage` 里可查，但没有「该届累计超了即终止」的闸）。**触发条件**：与 `G5-59` 同源 —— 真出现「一次议会把预算花在哪儿说不清」；— 现状：有（浅）无 budget 参数；来源：D§14.4、1
- [x] **G5-33 Agent Team 的 durable roster + task board + mailbox 事件面** —— **已收口（2026-10-14 第 115 批：已在，形态不同）**：①**roster** = `team/member` **事件**落 Root 日志（判据数得出来），常设编制（席位）会话落**项目级路径**（跨进程持久，重启不忘编制），临时成员落 tmpdir 但**按项目分桶**（防同名跨项目串上下文）②**task board** = `team_task_*` + **CAS(revision)**（被拒说明有人先改，重读再试）③**mailbox** = `send_message`/`read_messages`/`wake_member`（唤醒空闲成员并**自动并入未读**）。**触发条件**：真需要跨机器/跨进程共享花名册 ⇒ 以事件面为真相另做同步；— 现状：有（浅）D§17 Team 深（1526 行）但 roster/结果进程内；来源：F§2E23、1
- [x] **G5-34 定时自唤醒（会话内 after_seconds / at / every_seconds）** —— **已收口（2026-10-14 第 114 批：排低，不做）**：本仓的「定时」在**产品壳**层（cron/schedule 在排低清单里）；会话内自唤醒要引入**长时间挂起的会话**（进程、锁、日志增长、谁收尾），而收益可用「用户回来续跑」覆盖。**触发条件**：真出现「必须在某个时刻自动继续」⇒ 先定「进程在哪活、死了怎么办、日志怎么收」；— 现状：无；来源：F§2E25；C§7.8、3
- [x] **G5-35 外部事件入站（webhook：可信规则 → 起新会话）** —— **已收口（2026-10-14 第 114 批：排低，不做）**：它要**网络入口 + 信任规则 + 起会话的鉴权**（HTTP 面已有 launch token / 授权账本，但「外部系统按事件起会话」是新的一条写入路径）。**触发条件**：真出现「CI/告警要直接起一次 agent 会话」⇒ 复用既有 `/chat` + 授权账本，不另开通道；— 现状：无；来源：F§2E26、2
- [x] **G5-36 多 agent 协调模式（coordinator）与并行批处理 skill** —— **已收口（2026-10-14 第 114 批：形态不同）**：本仓编排形态**三种各管一类** —— `subagent`（派活拿结果）/ `team`（长期并行 + 任务板 + 收件箱）/ `workflow`（声明式 DAG fan-out + 依赖 join），另有 `council`（多视角对抗评审）；上游 coordinator 是**另一种产品形态**（总协调者做路由）。**触发条件**：真出现「三种形态都表达不了」的编排 ⇒ 先写清缺的是哪一维（拓扑/共识/路由），再决定加形态还是扩既有；— 现状：无；来源：G§1.1、1
- [x] **G5-37 子代理成本可见性（按子代理分别统计 token 与花费）** —— **已收口（2026-10-14 第 114 批：账本已在，缺汇总视图）**：每个子代理的 token/花费在**它自己的子会话日志**里（逐轮 `message/assistant.usage`），`daluo usage <子日志>` 就能算它；规范名寻址让 `subagent/start` 的 id 与子日志一一对应。**不做**「父 run 结束时报按子代理分组的成本表」（今天没有消费方会读）。**触发条件**：真出现「一次 run 超预算、说不清哪个子代理烧的」⇒ 在 `daluo usage` 里按 `subagentId` 分组（数据现成）；— 现状：无；来源：C§7.5、1
- [x] **G5-38 沙箱内 agent 与宿主的职责切分（控制面交互 / 控制面治理 / 数据面执行）** —— **已收口（2026-10-14 第 116 批：形态不同）**：那三分是**跨机/跨进程**形态；本仓单进程 —— 「谁批」（policy/权限门）与「执行」在同一条 dispatch 链上，围栏由 **OS 沙箱**（enforcement 三态）与文件门/路径门承担：职责切分靠**门**不靠**边界**。**触发条件**：真出现「把执行下沉到另一台机/另一个进程」（同 `G5-14`）；— 现状：有（浅）D 单进程单职责，不存在跨机切分；来源：I§2.4、1
- [x] **G5-39 运行内冻结（技能/钩子在每条消息开始时取用一次并冻住）** —— **已收口（2026-10-14 第 116 批：形态不同）**：本仓的「冻结」落在**静态前缀**（会话初冻结：system/工具定义/项目规范），**技能目录走动态块**（每轮重算 + 整块去重 ⇒ 变化被看见、进日志、且不动前缀）；「一条消息里重复取用」的场景本仓不存在（装配面一次定型）。**触发条件**：真出现「同一轮两次取到不同技能目录/规格」；— 现状：无；来源：I#34、1
- [x] **G5-40 多通道路由（pre-init / macro / conversation / fast 按工作区状态分派）** —— **已收口（2026-10-14 第 116 批：形态不同）**：本仓是**单入口 + 模式**（goal/plan/权限档 + 按在场工具装配的行为模块），没有「按工作区状态把消息分派到不同通道」这一层（多通道的代价是「这条消息走哪条路」要靠状态猜）。**触发条件**：真出现「不同来源的消息必须走不同处理链」；— 现状：无；来源：I#41、1
- [x] **G5-41 引擎侧扇出并行（因模型侧 subagent 串行，只能引擎侧并行；每轮独立 abort key）** —— **已收口（2026-10-14 第 116 批：已在）**：引擎侧并行 = workflow 滑动窗口（并发上限 8、可配）+ 每 node 一个子 run；**独立中断**也齐 —— 后台子代理各自 `AbortController`、团队成员有**专属中断信号**（决策 19，可单独叫停不牵连 Lead）、workflow 现在也把 signal 透给每个 node（第 113 批）。判据：workflow 并发/波间门族 + team 中断测试；— 现状：有（浅）D§11 拓扑分波 + 并发 8；来源：I#42、1
- [x] **G5-42 并发执行器不抛第一个错误，等全部跑完再聚合抛 + 启动错峰** —— **已收口（2026-10-14 第 115 批：fatal 与 failed 分开，形态不同）**：**node 失败**（可预期）在**工具层**转成 `{status:'failed'}` ⇒ 同批其它 node **照跑完**、依赖它的级联 `skipped`（结果保留）；**编排层致命错**（execute 注入面抛）**上抛** —— 有判据钉住「fatal 不溶解，编排层不吞」。**缺的两半如实记**：①fatal 那支 `Promise.all` **不等**同批其它 node 收尾（产出不进 results）②**启动错峰**没有。**触发条件**：真出现「一次致命错把同批其它 node 产出也丢了」或「瞬时起满并发把上游限流打爆」；— 现状：无；来源：I#40、1
- [x] **G5-43 工作区快照 / 确认 / 回滚三态（看标记文件而非结果文件是否存在）** —— **已收口（2026-10-14 第 116 批：形态不同）**：上游三态是**轻量标记文件**形态；本仓要的是**内容可回**（影子 git 快照：整树/选择性 restore + 快照与会话位置绑定 `revertToMessage`），再用完成门/证据门判交付 —— 「标记在不在」表达不了「回哪一版」。**触发条件**：真出现「只需知道某步有没有产出」的轻量场景 ⇒ 加**只读的存在性报告**，不换快照机制；— 现状：无；来源：I#43、1
- [x] **G5-44 ask / user-question 全生命周期（替换旧 ask 先 deny 旧 pending、resolve 去重、超时用推荐项自动作答、abort 联动、已答 ask 定时清理）** —— **已收口（2026-10-14 第 116 批：已在，比上游多一处）**：`ask/requested` + `ask/answered`（reason 闭集 `user`/`timeout`）落日志，`pending = requested − answered` 是 **fold 纯函数**；**一条决定只用一次**（重复应答 409、错 id **不变成接受**）；超时 **fail-safe 按拒绝**；**允许多条 pending 并存**（各按 id 应答）—— 比「来新的先拒旧的」更宽且不丢决定；落盘/注册窗口由 `settled` 表兜住（防「日志说批了、运行按拒走」）；— 现状：有（浅）D§6 escalation 需 askUser 通道否则 fail-closed；来源：I#44、1
- [x] **G5-45 中断语义显式化（告诉模型「上一回合被人为打断、后台可能还在跑、工具可能只执行一半」）** —— **已收口（2026-10-14 第 114 批：已在）**：见 `spec/session-lifecycle.md` 的「中断语义显式化（对齐 codex `<turn_aborted>`）」——开新 run 时闭合**悬空工具调用**并注入**模型可见**的中断提示（`interruptedTurnNotice`：「结果未知：可能根本没执行，也可能已部分执行」+ 工具名单 + `G3-16` 后的**原参数**）；判据含「已平衡的日志 ⇒ 一个事件都不追加」与「restore 后重放同态」；— 现状：无；来源：G#40、2
- [x] **G5-46 abort 收尾仍按盘上事实判交付（产物已落盘则标 passed + deliveredOnAbort）** —— **已收口（2026-10-14 第 114 批：不做，与交付口径冲突）**：本仓的「交付」不是「盘上有产物」而是**过完成门/证据门/复现门**（`G5-47` 三件）—— 用「文件存在」当判据正是本仓反复拒绝的**猜到即通过**；中断那一刻**没有**「这次调用改了没、改对没」的事实，所以只如实说**结果未知**。**触发条件**：真出现「中断后产物其实已落盘却被当失败重做」⇒ 在**报告**里补「盘上已有哪些产物」，仍不自动判交付；— 现状：无；来源：E§3#13、E§2#5、1
- [ ] **G5-47 交付验证硬门族（主控侧重跑 worker 验证 / 波间门 / 证据门 / GREEN-YELLOW-RED 归因交付门）** —— 现状：有（浅）D§13 completion-guard 是唯一硬闸，**`92d7297` 补了假绿那半（见 G5-48）**；**证据门已落（2026-09-23，`402659f`）** —— 子代理改过文件却无真通过验证 ⇒ node 判 `failed` + 落 `__evidence_missing__` report + 下游级联 skip（判据 +4、变异 4 条真红，见 `spec/workflow.md` 演进节）；**波间门已落（2026-09-23，`8216457`）** —— node 可声明可选 `verify` ⇒ 主控在波边界**真跑**该波命令（经既有 bash 工具，不新造执行策略），非验证形状 ⇒ 留痕不执行、也不拦，不过 ⇒ 余下 node 全 `skipped` 收尾（判据 ★6、变异 6 条真红，见 `spec/workflow.md` 演进节）；**主控侧重跑已落（2026-09-23，`57a250f` = 「node 交付复现门」）** —— 证据门只证明「worker 自己跑过并通过」，本门拿证据门已提取的 `verifiedBy`（worker 自报通过的那条命令）由主控经既有 bash 工具**亲手再跑一遍**，不可复现 ⇒ node 判 `failed` + 落 `__verify_not_reproduced__` report + 下游级联 skip；挂 node 粒度 ⇒ 顺带补上「末波（含单 node 工作流）无门」的洞；只读 node 不重跑、未注入执行器不跑不拦（判据 ★6、变异 6 条真红，见 `spec/workflow.md` 演进节）⇒ **合计 3/4 落**；余一件（归因交付门，依赖三本账、本仓无底座 ⇒ **不可移植**）**仍未做**；来源：E§2#3、E§1.2、E§3#11/12、1
- [x] **G5-48 假绿检测（worker 声明 exit 0 + 0 passed 判为无效验证；只读 worker 跳过码门；环境问题不记模型能力惩罚）** —— **已落（2026-09-22，`92d7297`）**：三句逐条对上——①`exit 0 + 0 passed`（及四家真跑取源的零用例声明）判为无效验证、**既不算通过也不算失败**（`agent/false-green.ts` + `tool/result.falseGreen` + 完成门 `isGenuinePass`）；②「只读跳过码门」本仓**已具备**（`inspectVerification` 只在改过非文档文件后才要求验证，判据 `completion-guard.test.ts:146,188,195,393`）；③「环境问题不记模型能力惩罚」同族——假绿/否定退出码只**记事实**（`falseGreenRuns`）不折算成能力判定。判据 +10、变异 5 条；详见 `spec/a2-plan-goal.md` A2b-7。来源：E§3#11、E§2#3、1
- [x] **G5-49 中途达标短路 + 义务守卫（与批末聚合同参判定，且给对抗性验证者留出证据）** —— **已收口（2026-10-14 第 115 批：已在，形态不同）**：①**中途达标短路** = 完成门**每轮**评估（不是批末聚合）②**义务守卫** = 四条判据并列（目标确认 / **改过文件必须有验证** / 声明来自 harness 观察到的动作而非模型自述 / **独立验证**）③**给对抗性验证者留证据** = `verify_work` 独立验证 + **复现门**（主控亲手再跑 worker 自报通过的那条命令）。**触发条件**：真出现「批末聚合与逐轮判定给出不同结论」⇒ 再谈两处共用同参；— 现状：无；来源：E§3#12、1
- [x] **G5-50 审查模型与施工模型分离（避免同一个模型既写又审自己）** —— **已收口（2026-10-14 第 115 批：半在）**：**机制已在** —— 子代理角色可声明 `model`（`subagentRoles[].model`）、议会**每席位可声明 model**（`seats[].model`），判据 `subagent-roles-wiring.test.ts` 钉住「角色声明的 model 真的换了」。**未做**：`verify_work` 的独立验证不换模型（有 `verifyBudget` 但无 model 旋钮）。**触发条件**：真出现「同模型自验放过了它自己也看不出的错」⇒ 给验证者加 model 旋钮（装配面已有角色 model 的先例）；— 现状：不确定；来源：A§4.2、1
- [x] **G5-51 多席联合会审（/review max 五席联合，测试绿不算数、复现通过才算）** —— **已收口（2026-10-14 第 115 批：已在，形态不同）**：本仓不是固定五席的 `/review`，而是**席位可配的议会**（人数/模型/轮数入参）+ `council_reconvene` 把**失败回执**喂回重审（只认 failed）；「测试绿不算数、**复现通过**才算」这半逐字对上 —— 交付要过**复现门**（主控拿 worker 自报通过的那条命令**亲手再跑**，不可复现 ⇒ `failed`）。**触发条件**：真需要固定编制的评审仪式 ⇒ 用 `seats` 传五席即可，不另造 `/review`；— 现状：有（浅）D§14 council 固定 3 席；来源：A§4.2、1
- [x] **G5-52 波次执行 + 逐波验收** —— **已收口（2026-10-14 第 113 批：形态已更正并落定）**：调度器是**滑动窗口**（谁就绪谁补位，并发 8）⇒「波」= **每轮批次**；**逐波验收** = 波间门挂在这个边界（主控在波边界真跑该波声明的 `verify`，不过则余下未运行的 node 全 `skipped`，不静默放行）。**严格拓扑分波不做**：换不到新能力（门语义已由每轮批次承载），只多一层调度复杂度。**触发条件**：真出现「批内含跨层 node 导致门语义不对」的实例；— 现状：有（浅）D§11 拓扑分波 + barrier；**「逐波验收」半已落（2026-09-23，`8216457` = `G5-47` 第二件「波间门」）** —— 波 = **每轮批次**（不是按层严格分波），波边界由主控真跑该波声明的 `verify`，不过则余下 node 全 `skipped`；**「严格波次执行」那半未做**（现状是滑动窗口：node 一就绪即补位，`maxConcurrency` 大时批次混层，`spec/workflow.md` 决策 2 已正面更正口径）；来源：A§4.1、1
- [x] **G5-53 只读 / 可写代理分权** —— **已收口（2026-10-14 第 116 批：已在，有深）**：角色解析出**工具白名单** + `registry.child()+restrict()` 的**跨链相交**；验证者按 `readOnly` 挑工具面（`toolsForSubject`）；plan 的只读约束落在 **dispatch 的 `mode`** 与 policy（不改工具表）。判据：`subagent-roles-wiring.test.ts`（白名单外**真的调不动**）+ plan kick 判据；— 现状：有（深）D§10 角色解析 + registry 收窄；来源：A§4.1、A§15#7、1
- [x] **G5-54 委派时用 git worktree 做文件系统隔离** —— **已收口（2026-10-14 第 115 批：一半已在，同 `G5-07` 的重复记录）**：**子代理委派**那半已落 —— `subagent({ isolation: 'worktree' })`（工具层覆盖 cwd + `env.cwd` 同时成立；干净自动删 / 有改动保留并回传路径；隔离不了 **fail loud**；判据 7、变异 5）。**团队成员**那半没有（`spawn_teammate` 无隔离参数 —— 成员是长期并行体，worktree 生命周期要连回收一起设计）。**触发条件**：真出现「两个成员改同一片文件」的实测（今天有 `writeScopes` 重叠告警挡在前面）；— 现状：无；来源：A§4.2、2
- [x] **G5-55 子代理独立模型路由（按任务类型选模型）** —— **已收口（2026-10-14 第 116 批：形态不同）**：本仓按**声明**选模型（角色/席位/成员的 `model`），**不做按任务类型自动路由** —— 自动路由要先给「什么算同一类任务」下定义，错了还难查（声明式的错一眼可见）。**触发条件**：真出现「同一批派活里不同任务类型该用不同模型」⇒ 路由规则必须**可审计**；— 现状：不确定；来源：A§4.1、A§4.2、2
- [x] **G5-56 交付门禁（/goal 模式围绕目标自动续跑直到门禁通过）** —— **已收口（2026-10-14 第 115 批：已在）**：目标模式由**用户显式开启**（设置面板 / `DALUO_GOAL=1`），随后 `completion-guard` 把 request 的**文本出口**改成先过闸：有活跃目标且未确认 ⇒ 不结束、**回归 request 继续跑**（带**有界**提醒，防纠正循环变死循环）—— 即「围绕目标自动续跑直到门禁通过」。判据：`completion-guard.test.ts` 68 例 + `goal-completion.test.ts` 18 例（含 A2b-3 专项）；— 现状：有（浅）D§13 goal + plan-guard；来源：A§4.2、1
- [x] **G5-57 子代理跑在异构模型上时，压缩预算（上下文窗口）按子模型重算** —— **已收口（2026-10-14 第 114 批：**真改动**）**：子运行换了模型（角色 `model` / 成员 / 席位）就得按**子模型的窗口**算压缩预算 —— 沿用父窗口要么压缩触发过晚（撞 400）、要么每轮白压。落法：核心多一个**解析器**入口 `RunInput.compactForModel`，合并逻辑 = 纯函数 `childCompactBudget`（没换/没解析器 ⇒ **原样继承**，换了 ⇒ 覆盖窗口与保留条数、**保留父的其余旋钮**）；**子代理路径**（含 workflow node）与**成员/席位路径**各接一行；装配面由服务端用**同一次取到的**提供方配置建解析器（`compactForModelResolver`，与「本 run 预算」同一张表、同一套回落）。判据 +3（子会话日志出现压缩裁决 / 成员日志同样出现 / 服务端解析四级回落），**变异 4/4 真红**；— 现状：无（子 run **原样继承父的 `compact`**：`runner.ts:600`；而 `llm` 可被换成角色声明的模型：`runner.ts:595` ⇒ **窗口与模型错配**——子模型窗口更小时压缩触发过晚，可能撞提供方 400）；**动手前先拍板的约束**：复用 `compactBudgetForModel`（`session/context-budget.ts:225`）那张「模型→窗口」表（server 侧「会话内切模型」已用它），**不新造第二张表**；来源：C§1.5（「上下文窗口按自身模型尺寸计」）、G5-01 收口勘察、2
- [x] **G5-58 多 agent 交付的合并门（missionGate：把「能不能合」变成一组具名判据）** —— **已收口（2026-10-14 第 116 批：不做，已登记）**：本仓的「能不能合」由**三道具名门**（证据/波间/复现）+ 任务板**回执**（结论+证据+度量）+ `git_commit` 工具承担；missionGate（review 轮次上限 + 与 tip 绑定）是上游 kimi `tower` 的形态。**触发条件**：真出现「多 agent 产出合并无据可依」⇒ 把缺的那条判据加进门族，不引整套；— 现状（2026-10-14 上游复盘**新增**）：**无** —— 实测 `rg -i "merge gate|review round|branch lease|missionGate" packages/*/src` **零命中**；本仓 team / workflow 的产出**没有合并契约**（谁的产出能进主检出、什么时候算审过，全靠人读）。**上游证据（kimi-code 本轮新长出的 `tower` 子系统）**：`packages/agent-core-v2/src/features/tower/protocol/missionGate.ts:93` 的 `evaluateMissionGate` 把「能不能合」做成**一组具名 block**（`reason` 闭集），每条 message **点名下一步该调哪个工具**（`merge blocked: …`）；配套 `MAX_REVIEW_ROUNDS=5`、**review 与 tip 绑定**（tip 动了就重审）、`owned-by-live-session` 的 workspace 独占 + **分支租约**、主检出危险命令（`rm` / `git clean` / `git reset`）前缀否决（同目录 `tower.ts` / `bashGuard.ts`；commit `c9f01f073`、`f7012aa23`）。**触发条件**：本仓 team / workflow 第一次真的产出需要合回主检出的交付时。；来源：2026-10-14 上游复盘（kimi-code `tower`）、1
- [x] **G5-59 turn 级共享预算账本（主循环 + workflow 共享，只记 completion）** —— **已收口（2026-10-14 第 116 批：不做）**：本仓预算在 **run 级**（turns/tokens/cost/time）；workflow 与 team 每环各自跑 run ⇒ 「一轮总账」要新造**跨 run** 账本（账本一多，「哪个数权威」要重新解释）。**触发条件**：真出现「一轮里把预算花在哪儿说不清」（与 `G5-20`/`G5-32` 同源）⇒ 先量：把 run 级账按 `subagentId` 聚合够不够（`G5-37` 已确认数据现成）；— 现状（2026-10-14 上游复盘**新增**）：**无** —— 本仓预算只有 **run 级**（turns/tokens/cost/time）；workflow / team 的每一环各自跑 run ⇒ **一轮的总账没有单一出处**。**上游证据（wave-agent）**：turn 预算账本由主循环与工作流**共享**，且**只记 completion**（不把子环中间账混进来）。**触发条件**：出现「一轮里 workflow 把预算花在哪儿说不清」时。；来源：2026-10-14 上游复盘（wave-agent）、1
- [x] **G5-60 子代理结果 schema 化（schema 工具 + nudge，不用 forced tool_choice）** —— **已收口（2026-10-14 第 116 批：不做）**：本仓子代理**只回文本**、父代理自己读；上 schema 的前提是「主代理真的需要**机器读**子代理结论」，而解析失败的处置又要一套（同 `G5-25` 边界）。**触发条件**：真出现「父代理必须机器读子代理结论」⇒ 走**可选的结构化输出通道**（与 `G5-29` 同源），不改全局强制；— 现状（2026-10-14 上游复盘**新增**）：**无**（本仓子代理只回**文本**）。**上游证据（wave-agent）**：给子代理一个 **schema 工具** + **nudge**，而**不**用 forced `tool_choice`（后者与「模型自己选工具」打架；本仓 `G7-03` 的 `toolChoice` 是全局旋钮，不是结果契约）。**触发条件**：主代理真的要**解析**子代理结论时。；来源：2026-10-14 上游复盘（wave-agent）、1

#### G6 权限 / 沙箱 / 安全 / 审批 —— 75 条

- [x] **G6-01 权限 profile 三档 + bash 五步判定（禁命令子串 → 逃逸解析 → DSL first-match → ask 规则 → profile gate）+ 路径门区分只读可及根与写根** —— **已收口（2026-10-14 第 117 批：已在，有深）**：profile 三档（`read-only`/`workspace`/`danger-full`，`getProfile` 可注入以支持会话级升级）；bash 判定按**有序步骤**：①禁命令兜底（program 规则化 + 字符串兜底）②**逃逸门**（按段判：`ls A; cd /etc && x` 里的 `cd /etc` 照样拦）③DSL（token 前缀 first-match）④安全程序表 ⑤profile gate；**deny 优先**（扫完全部段与层）；路径门区分**只读可及根**与**写根**。判据：`policy.test.ts` + `bash-rules.test.ts` + 三决策点逐组合对账（`G6-49`）；— 现状：有（深）D§3；来源：D§3、1
- [x] **G6-02 OS 沙箱平台链 + enforcement 如实标注（seatbelt/unshare = partial，bwrap = full）** —— **已收口（2026-10-14 第 117 批：已在，有深）**：`SANDBOX_CHAINS` = 平台 → 后端**有序链**（darwin `sandbox-exec`；linux `bwrap` → `unshare`；win32 **空链**）；`enforcement` 三态如实标注（`full`=bwrap 命名空间真隔离 / `partial`=seatbelt、unshare / `none`）；链上逐级下探，全不可用 ⇒ 调用方拿到**无后端明确信号**（不静默裸跑）；— 现状：有（深）D§4；来源：D§4；E§2 判定口径、3
- [x] **G6-03 沙箱探针真跑生产 profile 形状产物（不是 --version），失败降级有明确指纹** —— **已收口（2026-10-14 第 117 批：已在，有深）**：探针跑的是**生产 profile 构造器的产物**（`buildSandboxProfile('/tmp')` 落盘 + `/usr/bin/true`），不是内联最小 profile、更不是 `--version`。旧实现只跑 `(allow default)` ⇒ 在 `sandbox_apply` 受限机器上「探针过、生产 profile 挂 exit 71」= **假可用**（真跑时 PTY 直接死）—— 这条正是那次事故的修法；— 现状：有（深）D§4 sandbox.ts:109-118,226-256；来源：D§4、1
- [x] **G6-04 跨平台后端缺失如实记为缺口（win32 零后端，SANDBOX_CHAINS.win32 = []）** —— **已收口（2026-10-14 第 117 批：已在，如实记缺口）**：`SANDBOX_CHAINS.win32 = []` ⇒ win32 无 OS 强制，档位判定退回「严格命令判据 + ask（带裸跑告警）」；这是**缺口不是死路**（上游有 Windows ACL/原生实现可借鉴），但我们**不在没有实测环境的平台上假装有**；— 现状：有（浅）明确记为缺口，未在 Windows 核实；来源：D§4、D 未核实项#4；E§3#16、2
- [x] **G6-05 沙箱策略文件化 + 分层（base / network / preferences / read-only-platform-defaults 四份 .sbpl）+ policy_transforms 权限投影** —— **已收口（2026-10-14 第 117 批：形态不同）**：本仓 seatbelt profile 是**代码构造**（`buildSandboxProfile(workspace, opts)`：按 workspace 与只读/可写、网络等开关生成），不是四份 `.sbpl` + 策略转换层。**触发条件**：真出现「同一策略要被人手工编辑/审查/按租户分发」⇒ 那时把构造器拆「基础段 + 可选段」并落文件（今天多一层文件只会多一处与代码漂移）；— 现状：不确定；来源：G#23、1
- [x] **G6-06 `RunnerFailureRule{allowedExitCodes, runnerFailureSignatures, informationalLines}`：用可表达的类型写「哪一行是非致命的」** —— **已收口（2026-10-14 第 121 批：形态不同）**：本仓判「这次验证过了没有」靠**三样可复算的东西** —— ①退出码（并用假绿表排除「exit 0 却零用例」）②输出里解析出的**用例计数**（`verify.ts` strict parse）③**假绿模式表**（`false-green.ts`，可审计）；上游那套「把致命/信息行写成**类型化规则表**」我们没有（规则表更难证伪：「信息行」是主观的，而计数 + 退出码可复现）。**触发条件**：真出现「某 runner 的计数解析不出来、只能靠签名判」⇒ 加**按 runner 的适配层**（每条签名带一个反例）；— 现状：无；来源：F§2D18、F§3#5、1
- [x] **G6-07 沙箱失败的分类顺序（退出码门控 → 大小写不敏感整行精确排除信息性行 → 才认致命签名）** —— **已收口（2026-10-14 第 121 批：不做，同 `G6-06`）**：我们的失败分类是**结构性**的（`sandbox-unavailable` / spawn 失败 / 命令自身非零），不靠对输出做「逐行排除 + 签名匹配」—— 那套顺序依赖 runner 措辞，措辞一变就漏判，而漏判的代价是**把真失败读成通过**。**触发条件同 `G6-06`**；— 现状：无；来源：F§3#5、1
- [x] **G6-08 审批不削弱沙箱；沙箱启动前被拒走 spawn-error 通道而非文本匹配** —— **已收口（2026-10-14 第 117 批：已在）**：审批只决定**问不问人**，执行时沙箱仍在（`bashInput` 把 `sandbox` 注入 dispatch 面，与档位无关）；无后端时**把裸跑写进 ask 文案**（`bareRunCaveat`）而不是悄悄不加沙箱；沙箱起不来/被系统拒 ⇒ 走**具名错误**（`sandbox-unavailable` / spawn 层失败），不靠匹配输出文本猜；— 现状：有（浅）D§3/§4 无后端时把裸跑写进 ask 文案；来源：F§2D19、1
- [x] **G6-09 SSRF 硬约束先于审批缓存（内网/回环直接拒、不触发 ask、不进缓存；缓存只跳过审批，SSRF 每次重跑）** —— **已收口（2026-10-14 第 117 批：已在，形态不同）**：SSRF 校验在**取数层**（`net/ssrf.ts`+`net/fetch.ts`）—— 主机名/IP 落禁段**直接抛**、**不经权限面**（既不触发 ask，也不存在「被缓存跳过」）；且**每次**（含重定向**逐跳**）重跑。本仓没有审批缓存这一层 ⇒「SSRF 先于缓存」形态上天然成立；— 现状：无；来源：F§2D19、F§3#14、1
- [x] **G6-10 网络出口策略与「首次访问某域」的规则化（批准过的域名存成规则重新注入上下文）** —— **已收口（2026-10-14 第 121 批：不做）**：本仓联网面是**两个各自成体系的入口**（`web_fetch` 只发 GET + SSRF 逐跳校验；bash/终端靠沙箱**禁网**档），**没有**「域名→规则」的账：①它要先有「按域名的沙箱网络白名单」（`G6-13` 的触发条件）②「批准过的域名存成规则」= 把一次决定**放大成长期策略**，正是本仓反复拒绝的。**触发条件**：真出现「要按域名给出网」的企业场景 ⇒ 一起做「白名单 + 首次访问批准 + 规则的显式呈现」三件；— 现状：无；来源：G#22、C§2.3、2
- [x] **G6-11 网络双开关的语义矩阵（network_access 是否给出网 × network_proxy 是否按域名强制）** —— **已收口（2026-10-14 第 121 批：形态不同）**：「给不给网」只有**一处**开关语义（沙箱档 + `web_fetch` 的 SSRF 门），**没有** `network_access × network_proxy` 两个开关的矩阵（多一个开关就多一组「组合了会怎样」的解释，而本仓没有代理层）。**触发条件**：真引入代理/按域名的网络策略时，**两个开关的矩阵必须一次写全**；— 现状：无；来源：C§2.3、C§2.10#2、C§11.3、1
- [x] **G6-12 域名策略 + CIDR 支持 + 默认阻断私网/RFC1918 与云元数据端点（防 SSRF）+ URL 路径不参与匹配** —— **已收口（2026-10-14 第 117 批：一半已在）**：**默认阻断** ✓（`isBlockedIp`：RFC1918/回环/link-local `169.254.*`（含云元数据 `169.254.169.254`）/保留段；主机名先 DNS 解析再逐地址判）；**域名白名单 / CIDR 配置** ✗。**触发条件**：真出现「只允许出网到某几个域名/网段」的实例（企业场景）⇒ 加白名单（默认仍是「公开地址可达」），并把「URL 路径不参与匹配」写进判据；— 现状：无；来源：C§6.3、C§6.10#1、C§11.3、1
- [x] **G6-13 WebFetch 预批准域名不进入沙箱网络白名单（GET-only，防 POST 外泄）** —— **已收口（2026-10-14 第 117 批：形态不同）**：①`web_fetch` **只发 GET**（无 method 参数、无 body）⇒「预批准域名不能变成 POST 出口」天然成立；②本仓沙箱**不管网络**（只有「给不给进程出网」这一维，没有按域名的沙箱白名单）⇒ 该交叉面不存在。**触发条件**：真给沙箱加「按域名放行」的网络策略 ⇒ 必须把「预批准 ≠ 沙箱白名单」写死；— 现状：无；来源：G§4、1
- [x] **G6-14 跨域重定向一律不自动跟随（把是否信任新域交回权限系统）** —— **已收口（2026-10-14 第 117 批：形态不同）**：本仓**跟随**重定向（上限 `maxRedirects`），但**每跳重新做 SSRF 校验** ⇒「跳到内网」被拦；**没做**「跨域跳转回权限系统重新审批」（对公开地址的跨域跳转直接跟）。**触发条件**：真出现「跨域跳转把请求带到不该去的地方」⇒ 加治理面那道门（数据面逐跳校验已有）；— 现状：无；来源：G§4、1
- [x] **G6-15 命令级规则语法（多种形态：通配 / Starlark / 模式对象 / 三层名单 / TOML 优先级 / glob）** —— **已收口（2026-10-14 第 118 批：已在，形态不同，有深）**：规则是 **token 前缀 first-match DSL**（`bash-rules.ts`；理由：子串 `rm -rf /` 防不住 `rm -rf --no-preserve-root /` ⇒ 按 program + 参数前缀匹配**防参数重排**）+ **字符串兜底**（含元字符、DSL 不分词的项）。**不引** Starlark/TOML 优先级/glob（多一套语法就多一处「谁先匹配」的解释）。**触发条件**：真出现「token 前缀表达不了」的规则形态 ⇒ 先补 DSL 的形状（如字面量并集），不换引擎；— 现状：有（深）D§3 bash-rules token 前缀 DSL；来源：C§10.10、C§1.3、8
- [x] **G6-16 Starlark 规则引擎：按参数列表匹配、支持字面量并集、`match`/`not_match` 载入期当单元测试、`justification` 随规则传播、`execpolicy check` 预检** —— **已收口（2026-10-14 第 118 批：预检那半**真改动** + 三条不做）**：新增只读预检 `daluo policy check '<命令>' [--profile …]`（**与真实会话同一份装配**：同档位解析、同内置禁命令与规则 DSL、同技能根只读白名单、同挂沙箱），三态如实打出来 —— 拒绝**点名哪条规则**且说清「不会问人」；需要确认给问句原文 + 「批准与否由人决定」；放行**如实说会不会挂沙箱**。判据 +5、**变异 3/3 真红**（不喂命令进策略/不挂沙箱/忽略 --profile）。**不做**：Starlark 引擎、`justification` 随规则传播、载入期自测 —— 触发条件：规则多到分不清哪条生效时，先在预检里加「哪条命中 + 它的说明」；— 现状：有（浅）D§3 有 DSL，无 justification/自测/预检；来源：G#18、C§2.3、C§2.10#1、C§11.3、1
- [x] **G6-17 tree-sitter 复合命令拆分（纯字面词 + 安全操作符时拆条独立评估，最严格者胜；并列出「何时不拆」）** —— **已收口（2026-10-14 第 118 批：形态不同，保守分词）**：**含元字符就不分词**（`tokenizeCommand` 只在纯字面词时给出 program 与参数），复合命令退回**字符串兜底 + 逃逸门逐段判**（`splitSegments` 对 `;`/`&&`/`||` 分段做路径检查）。**不引** tree-sitter（真正的防线是**沙箱**，命令级只做粗筛）。**触发条件**：真出现「保守分词把正常命令误判成危险」⇒ 先扩字面词白名单，再谈解析器；— 现状：有（浅）D§3 bash-rules 含元字符则保守不分词；来源：C§2.3、C§2.10#1、C§11.3；G#18、1
- [x] **G6-18 三层命令名单 allow / deny / ** —— **已收口（2026-10-14 第 118 批：形态不同）**：本仓是两层半 —— **deny**（禁命令兜底 + 规则 DSL 的 deny，**deny 优先且不可被 ask/升级绕过**）· **allow**（只读安全程序表）；**没有**「block 与 deny 分开」那一层（它需要「绕过开关」才有意义 —— 本仓**没有** `--skip-permissions-unsafe` 这类开关，`danger-full` 只影响「放行能否自动」，**不改 deny 面**）。**触发条件**：真引入「一键放宽」的开关时 ⇒ 必须同时引入「block：连放宽也不许」；block**（永不执行、无提示、`--skip-permissions-unsafe` 也不能绕过）** —— 现状：有（浅）D§3 DEFAULT_FORBIDDEN 仅 5 条子串 + 2 条规则；来源：C§4.3、C§4.10#1、C§11.3、1
- [x] **G6-19 blocklist 先解析出实际被调用的程序再匹配（挡住 bash -c、绝对路径、引号技巧、命令替换）** —— **已收口（2026-10-14 第 118 批：已在）**：program 规则按 **token 前缀**匹配（先分词再取 program），不是裸子串 ⇒ `bash -c 'rm -rf /'` 这类**包装/参数重排**被挡住；解析不出 program（含元字符/命令替换）⇒ 退回**字符串兜底**（宁可保守）。判据：`bash-rules.test.ts` 的三形态（S-04 那批实测收口）；— 现状：有（浅）D§3 部分靠子串启发式；来源：C§4.3、C§4.10#1、C§11.3、1
- [x] **G6-20 命令前缀推导（fig spec 驱动的「命令 + 子命令」深度推导及覆盖表）** —— **已收口（2026-10-14 第 118 批：不做）**：靠 fig spec 表推「`git remote add` 属于 `git`」要维护一张持续漂移的外部表；本仓的等价物是**规则里显式写前缀**。**触发条件**：真出现「规则表里同类前缀写到爆」⇒ 先看能不能用 glob/并集压，再谈外部 spec；— 现状：无；来源：G#21、2
- [x] **G6-21 审批决策缓存 + 重试来源标记（retry_reason 避免重问）** —— **已收口（2026-10-14 第 118 批：形态不同）**：本仓的「不重问」是**会话级授权账本**（`sessionGrants` 按**工具**记「本会话总是允许」、可撤销）与 `daluo auth` 的持久授权；**没有命令级指纹缓存**（规则判定是**纯函数**，不需要缓存；需要缓存的只有「人已经点过一次」——那由 grants 承担）。**触发条件**：真出现「同一命令被反复问、用户烦」⇒ 在 grants 那层加**命令级**范围（连同规范化一起定，见 `G6-22`）；— 现状：无；来源：G#19、2
- [x] **G6-22 审批缓存的命令规范化（复杂脚本用哨兵前缀 + 原文，宁可缓存不命中也不误判）** —— **已收口（2026-10-14 第 118 批：不做，无缓存可规范化）**：同 `G6-21`（本仓不按命令缓存审批）。**触发条件**：与 `G6-21` 同；真要做时这条纪律（**宁可缓存不命中也不误判**）必须写进实现；— 现状：无；来源：G§1.2#4、G§3#15、1
- [x] **G6-23 规则遮蔽检测（unreachable rule：你这条 allow 永远不会生效）** —— **已收口（2026-10-14 第 118 批：不做）**：今天规则面小（内置禁命令 + 可选的项目规则），遮蔽要**规则多到互压**才成真问题。**触发条件**：真出现「写了规则却不生效、查半天」⇒ 在预检（`daluo policy check`）里加一行「这条规则在什么条件下会被前面的规则吃掉」；— 现状：无；来源：G#20、1
- [x] **G6-24 拒绝熔断（连续/累计拒绝到阈值就退回询问）** —— **已收口（2026-10-14 第 118 批：已在）**：`denial.ts`（按**结构化载荷**判拒绝，不靠文案前缀 —— 那正是 2026-09-13 修掉的**假熔断**）+ `denial-guard` step（**循环中**：连续 ≥3/5/8 各提醒一次，**累计 ≥20 直接中止**）+ `completion-guard` 的拒绝回环判据。见 `spec/policy.md` 的「拒绝熔断」节；— 现状：无；来源：G#20、1
- [x] **G6-25 参数级权限匹配（Agent(model:opus) / Bash(run_in_background:true)，并明确不可匹配主内容字段）** —— **已收口（2026-10-14 第 118 批：半在，形态不同）**：**bash 的参数级** ✓（规则按 program + **参数前缀**匹配，且明说不可匹配「命令正文的任意片段」）；**工具级参数**（如按 `model` 字段）✗ —— 工具级只有**工具名**白名单（角色/授权账本）与**路径**参数门（`extractPaths`）。**触发条件**：真出现「同一工具的不同参数该走不同门」的实例；— 现状：不确定；来源：C§1.3、C§11.3、1
- [x] **G6-26 权限提示可加注释（选 Yes 注释在动作后发给模型，选 No 作为拒绝理由）** —— **已收口（2026-10-14 第 118 批：一半已在）**：**No 的理由** ✓（结构化拒绝载荷 `{error, code:'policy-denied', reason}` 原样回灌）；**Yes 的注释** ✗（批准通道只回选项，不带自由文本）。**触发条件**：真出现「用户想补一句『这次可以，但下次别这么做』」⇒ 给应答加可选 `note` 并随工具结果回灌；— 现状：无；来源：C§1.3、C§11.3、1
- [x] **G6-27 工作区外路径作为独立权限域（home 展开只是写法糖、不改变边界；被允许目录继承工作区默认值）** —— **已收口（2026-10-14 第 118 批：半在，形态不同）**：边界是 `cwd`（写必须在内；读可加**只读可及根**）—— 工作区外路径**不是**「另一个权限域」，而是**同一个门**下的 ask（workspace）/ deny（plan）；`~` **不做**展开糖（路径原样判，`isWithinDir` 解析 `..` 与符号链接）。**触发条件**：真出现「要按目录授予不同档位」⇒ 那时才需要「域」这个概念；— 现状：有（浅）D§3 区分只读可及根与写根；来源：C§3.3、C§11.3、1
- [x] **G6-28 「always 批准」的范围由工具自己申报（不是 UI 猜未来会批准哪些模式）** —— **已收口（2026-10-14 第 118 批：已在）**：**选项表由请求方给**（`ask/requested.permissionOptions`：路径确认给「允许一次/本会话总是允许/拒绝」，shell 才多「改后批准」）⇒ 「always」的范围是**请求方声明**的，不是 UI 猜的；`sessionGrants` 按**工具**记账且可撤销。判据：`permission-response.test.ts`（选项表由请求方给 + 重复应答 409 + 撤销后又问）；— 现状：无；来源：C§3.3、C§3.10#4、C§11.3、1
- [x] **G6-29 授权总览四类聚合 + 逐项可撤销（含记忆授权）** —— **已收口（2026-10-14 第 119 批：已在，形态不同）**：授权是**一本通用账本**（`authorizations`，`spec/authorization.md`），`daluo auth` 总览列四类对象（**记忆/工作区/会话/工具**）的逐项状态与撤销时刻；撤销入口各角色自带（`daluo memory …` / `daluo workspace …` / `daluo auth revoke …` / 会话内 `sessionGrants`）。**为什么一本**：写路径两套必然漂（S-01 就是把记忆授权搬进通用账本）；— 现状：有（浅）D§6 escalation 无 TTL/降档/审计摘要；来源：A§5.3、A§3.2、1
- [x] **G6-30 会话级权限三档热切 + 会话继承全局默认档** —— **已收口（2026-10-14 第 119 批：已在，形态不同）**：会话**起步档**来自 env/设置（`parseProfileEnv`）；**会话内升档**走 `escalate` 工具（低档 + 有通道时才对模型可见）+ 会话级 `getProfile`；**降档不做（有意）** —— 降档收益低而误降会直接削围栏，要降就换会话起步档。判据：`escalation.test.ts`（含「无通道不给工具」）；— 现状：有（浅）D§6 CLI 侧可双向切档，agent 侧只能升；来源：A§5.3、1
- [x] **G6-31 出界路径「首触即授」与跨盘写入的全局横幅提醒** —— **已收口（2026-10-14 第 119 批：半在）**：**「首触即授」的对应物已在** —— 出界路径（workspace 档）命中即 `ask`，且该确认**可勾「本会话总是允许」**（`sessionGrants` 记住、之后不再问）；**跨盘写入的全局横幅**属 **UI 层**（桌面/网页如何醒目提示），CLI 侧只有 ask 文案。**触发条件**：真做桌面/网页产品壳时一并定横幅（`spec/web-ui.md`）；— 现状：无；来源：A§5.3、1
- [x] **G6-32 全自动模式下仍生效的硬边界（沙箱边界 / 敏感文件硬墙 / 破坏性命令门禁 / git 检查点回滚均不被审批豁免）** —— **已收口（2026-10-14 第 119 批：大半已在，且有判据）**：①**破坏性命令门禁不可被授权翻** —— `deny` 在 dispatch 里**早于**一切授权检查，判据 `permission-session-grant.test.ts`「批过 bash，`rm -rf /` 照样拒」②**沙箱边界**：放行时才注入沙箱，档位只影响「能否自动放行」③**git 检查点回滚**：快照**自动打点**在改动前、与审批无关④**敏感文件硬墙 ✗**（见 `G6-33`，我们有意用路径门+规则+ask 代替硬墙）；— 现状：有（浅）D 无后端时把裸跑明显写进 ask 决策文案；来源：A§5.2、A§15#10、1
- [x] **G6-33 敏感文件硬墙与破坏性命令规则集** —— **已收口（2026-10-14 第 119 批：一半，有意的那半不做）**：**破坏性命令规则集** ✓（`DEFAULT_FORBIDDEN` + program 规则：递归强删/递归改权限/fork 炸弹…，deny 优先且不可被授权越过）。**敏感文件硬墙不做**，理由写清：①「哪些路径算敏感」没有稳定答案（用户常常就是要 agent 改自己的 `.env`/配置）②本仓对应物是**三层**（路径门 / 规则 deny / 低档下副作用一律 ask）③**真硬墙的问题正是它挡正当用途且无法豁免**，会把用户逼去改设置。**触发条件**：真出现「agent 读了凭证并写别处/发出去」的实例 ⇒ 加**具名硬墙清单 + 显式豁免路径**（默认拒、可点名放行）；— 现状：有（浅）D§3 DEFAULT_FORBIDDEN 5 子串 + 2 规则；来源：A§5.2、A§5.4、1
- [x] **G6-34 「能力声明 ≠ 安全边界」的明确表态（Skills 的 allowed-tools 不可当安全边界）** —— **已收口（2026-10-14 第 117 批：表态已写进 spec/policy.md）**：**能力声明 ≠ 安全边界** —— 技能的 `allowed-tools`、角色 `tools` 白名单、`writeScopes`、MCP 暴露面全是**能力面收窄**，决定「能调到哪些工具」而**不是**「会被放行」；真正的门只有三处：**policy**（档位/禁命令/DSL/ask）、**OS 沙箱**（enforcement）、**文件门与路径门**。直接后果（也是我们**不做**的事）：不把白名单当「安全策略」推广，不承诺「配好 allowed-tools 就安全」；— 现状：无；来源：C§4.7、C§11.3、1
- [x] **G6-35 「Auto-review 不是安全边界」的独立免责小节** —— **已收口（2026-10-14 第 117 批：独立免责小节已写进 spec/policy.md）**：**Auto-review 不是安全边界** —— Guardian/自动批准的作用是**降低打扰**，它是**概率性**的（会漏判、会误判、会被注入文本影响）⇒ 它的结论**只影响「问不问人」，不影响「门在不在」**；硬边界（沙箱/敏感路径墙/破坏性命令/deny 规则）在 `danger-full` 与「全自动批准」下**依然生效**。直接后果：文档与报告里不许出现「已开 auto-review，所以安全」；— 现状：无；来源：C§6.3、C§11.3、1
- [x] **G6-36 组织级 deny 不可被用户 Allow always 覆盖（提示标 organization policy）** —— **已收口（2026-10-14 第 119 批：不做，无组织层）**：本仓授权账本是**单用户**的（用户级设置 + 会话级 grants）；「组织策略压过个人」要先有**组织配置的投递与来源标记**（与 `G6-75` 同源）。**触发条件**：真出现「公司要统一限制、个人不许放宽」⇒ 先定**组织配置从哪来、谁签的、怎么验**；— 现状：无；来源：C§4.3、C§11.3、2
- [x] **G6-37 硬编码保护路径清单（含「哪些配置目录反而可写」：防改策略而非防加能力）** —— **已收口（2026-10-14 第 119 批：不做）**：硬编码清单要同时覆盖「不许碰」与「反而可写」，两半都会随产品演进漂；本仓的等价物是**路径门 + 规则 + ask**（同 `G6-33` 的理由）。**触发条件**：同 `G6-33`；— 现状：有（浅）D§4 seatbelt/bwrap 自有 profile；来源：C§6.3、C§6.10#2、C§11.3、1
- [x] **G6-38 沙箱作用域 per-command vs whole-process（后者含 MCP 传输/子代理/自身网络请求，无法建立则拒绝启动）** —— **已收口（2026-10-14 第 119 批：形态不同，per-command）**：沙箱**按命令**包裹（bash/终端各自起 sandbox 进程），**不**把整个 agent 进程（含 MCP 传输/子代理/自身 HTTP）关进沙箱 —— 那些走各自的边界（MCP 走 external 门、子代理走同一套 policy+沙箱、自身请求走 SSRF）。**触发条件**：真做 whole-process 沙箱时，先答「沙箱内怎么访问 LLM API / MCP server / 本地 socket」；— 现状：有（浅）D§4 平台链按命令包裹；来源：C§4.3、C§4.10#2、C§11.3、1
- [x] **G6-39 hook 本身也在沙箱内执行（沙箱无法建立则 hook 被阻止而非在宿主机跑）** —— **已收口（2026-10-14 第 121 批：不适用，本仓没有外部 hook）**：决策点是**进程内 cordis 插件**（`spec/plugin-system.md`），不是子进程、也没有「在宿主跑」这个选项；需要隔离的执行（bash/终端/MCP）**各自过沙箱与 policy**。**触发条件**：真引入「外部可执行 hook」⇒ 那时必须规定「hook 与它触发的动作在同一个沙箱里」，否则就是绕过围栏的后门；— 现状：无（daluo 无外部 hook）；来源：C§4.9、C§4.10#2、C§11.3、1
- [x] **G6-40 沙箱注入的环境变量与 UID/GID 处理、沙箱内检视工具** —— **已收口（2026-10-14 第 119 批：半在）**：**环境变量** ✓（子进程默认走 `scrubbedParentEnv()`，敏感变量要白名单要回 —— S-07）；**UID/GID 映射 ✗**（seatbelt/unshare/bwrap 都按当前用户跑）；**沙箱内检视工具 ✗**（没有「在沙箱里跑诊断」的专门入口，`daluo doctor` 在宿主侧探针）。**触发条件**：真出现「沙箱内权限/身份不对导致正常命令失败」⇒ 先做 id 映射；— 现状：不确定；来源：C§6.3、C§5.3、2
- [x] **G6-41 多种 OS 沙箱实现（Seatbelt / Docker-Podman / Windows 原生 / gVisor-runsc / LXC-LXD）** —— **已收口（2026-10-14 第 121 批：已在三个后端，其余不做）**：macOS `sandbox-exec`（seatbelt）+ Linux `bwrap`/`unshare` 三个后端、平台链逐级下探、enforcement 三态如实标注。**Docker/Podman**（要守护进程与镜像）、**Windows 原生**（无实测环境）、**gVisor/Firecracker**（要内核/虚拟化）都不做。**触发条件**：真出现「现有三后端都不可用、而目标平台必须跑」⇒ 按平台补一个后端，并同样过**生产 profile 形状**的探针；— 现状：有（深）D§4 seatbelt + unshare + bwrap 三后端；来源：C§5.3、C§5.10#3、C§11.3、1
- [x] **G6-42 环境脱敏是 spawn 的默认动作（scrubbedParentEnv 丢弃 KEY/SECRET/TOKEN/PASSWORD）** —— **已收口（2026-10-14 第 117 批：已在）**：`agent/env-scrub.ts` 的 `scrubbedParentEnv()` 是**前台 bash** 与**后台命令**的默认 env（两处都直接用它）；被显式放行的敏感变量要**点名要回**（白名单式，不默认透传）。见 `spec/sandbox.md` 演进「子进程环境」（S-07）；— 现状：不确定（D 未提及 env 脱敏）；来源：F§2D21、2
- [x] **G6-43 LLM 裁决的权限守卫「自身不可作恶」（guardian 的 toolAllowlist 为空、不注册进 agent 表、结论走 structured output）** —— **已收口（2026-10-14 第 119 批：已在，构造性）**：审查调用是 `llm.complete([…reviewPrompt…], { temperature: 0 })` —— **不传任何 tools** ⇒ 审查模型**没有工具面**（不是「允许它调但拦住」，是**根本没有**）；Guardian 本身是**插件条目**（`guardianEntry`）、**不是**模型可见的工具 ⇒ 也不能被模型点名调用。判据：`guardian.test.ts`（schema 判结论、断路器、fail-closed）；— 现状：有（浅）D§5 Guardian 存在，但「自身构造约束」需核实；来源：F§2D20、1
- [x] **G6-44 Guardian 审查的上下文完整性（给会话历史/workspace 事实/diff，而非只有 toolName + input JSON）** —— **已收口（2026-10-14 第 119 批：形态不同，有意窄）**：今天只给 **工具名 + 入参**。为什么不给更多：①**会话历史里就有不可信内容**（网页/工具输出）⇒ 上下文越长，**被注入的入口越多**（而它的职责恰恰是拦可疑动作）②diff/workspace 事实要现算，把「一次小调用」变成「一次大调用」。**触发条件**：真出现「只看入参审不出来、需要看改动前后」⇒ 给**结构化摘要**（命令 + 受影响路径 + 改动行数），而不是整段历史；— 现状：有（浅）单轮无上下文判定；来源：D§5.1、1
- [x] **G6-45 高风险工具集合声明驱动（复用 Tool 元数据，而非硬编码四元组）** —— **已收口（2026-10-14 第 119 批：不做）**：今天硬编码四元组（`edit`/`write_file`/`multiedit`/`bash`）。声明驱动要先回答「哪些元数据算高风险」（`readOnly` 之外还有 `external`/`shell`/插件工具），而**插件工具目前一律不被审查** ⇒ 那是**缺口**不是「元数据没写」。**触发条件**：真出现「某插件工具破坏力与 edit 相当却没被审」⇒ 按**声明**给工具加 `highRisk` 位（不按名字猜）；— 现状：有（浅）硬编码 edit/write/multiedit/bash；来源：D§5.2、1
- [x] **G6-46 Guardian「需人确认」结论通道可上抛（而非降级成 error）** —— **已收口（2026-10-14 第 119 批：半在，形态不同）**：`review` 结论现在是 **`{kind:'error'}` + 「Guardian 需人工 review：…」**（结构化载荷可识别），**没接到权限通道变 `ask`**。为什么不直接接：Guardian 挂在 **tools/execute**（晚于 policy 的 pre-execute）⇒ 变 ask 要回退到权限阶段（或让 execute 阶段能问人），那是改**两个决策点的顺序语义**。**触发条件**：真出现「review 被当错误吞掉、用户不知道要人工看」⇒ 做**显式上抛**（execute 阶段也能请求确认，并记一条 `ask/requested`）；— 现状：有（浅）review 被降级为 {kind:'error'}；来源：D§5.3、1
- [x] **G6-47 Guardian 审查结论按输入指纹复用（避免每次高风险调用多一次 LLM 往返）** —— **已收口（2026-10-14 第 119 批：不做）**：缓存审查结论的风险在**上下文**（同一入参在不同会话/工作区可能不该同判），而我们今天**本来就不给上下文**（见 `G6-44`）⇒ 指纹只覆盖「工具名 + 入参」，缓存会把 `G6-44` 想补的那点差异**永久固化**。**触发条件**：真出现「审查耗时/成本成为痛点」（先量审查占总 token 比例）⇒ 连「缓存键必须包含什么」一起定；— 现状：有（浅）无缓存无指纹复用；来源：D§5.4、1
- [x] **G6-48 Guardian 断路器的量化参数（3 次/60s 半开，失败 fail-closed deny）** —— **已收口（2026-10-14 第 120 批：已在）**：`CircuitBreaker(threshold = 3, cooldownMs = 60_000)` —— 连续 3 次审查失败即开路，**开路期间高风险动作直接 `deny`（fail-closed）**，cooldown 之后按半开重试。判据：`guardian.test.ts`；— 现状：有（深）；来源：D§5、D§5 guardian.ts:28-60、1
- [x] **G6-49 权限判定三决策点共用同一函数 + 逐组合对账判据（防抄一份逻辑漂移）** —— **已收口（2026-10-14 第 120 批：已在）**：判定集中在 `createPolicy` 一处（bash / 终端 / 路径工具同一份配置 + 同一条 deny 优先纪律）；**逐组合对账**判据钉「**终端与 bash 在同 profile × plan × 后端可用性（12 组合）下判定必须一致**」（`spec/policy.md` + `terminal-tool.test.ts`）；拒绝那条口径共用（`denial.ts` 的结构化载荷由 dispatch 与 policy 两处共用）；— 现状：有（深）；来源：D§3、1
- [x] **G6-50 只读白名单可配（当前 10 个程序硬编码，常用只读命令被迫走 ask）** —— **已收口（2026-10-14 第 120 批：不做，有意）**：`SAFE_READONLY_PROGRAMS` 是**程序级硬编码集**（9 项），**不是**配置面 —— 也不该是：放宽「自动放行」是**与安全方向相反**的改动，每加一个程序都要审「它有没有写/出网的表亲」。注意：**规则 DSL 的 allow 也不是这个旋钮**（低档下 allow 规则仍过 `bashAutoApprove`）。**触发条件**：真出现「常用只读命令被迫每次 ask」⇒ 那时**改代码 + 逐程序审**并在 config-registry 登记，而不是开用户可写名单；— 现状：有（浅）；来源：D§3.1、1
- [x] **G6-51 plan 模式只读白名单在无 OS 沙箱后端时的退化语义** —— **已收口（2026-10-14 第 120 批：已在）**：plan 分支**先看后端** —— 有后端 ⇒ 放行任意命令但把沙箱切**只读档**（写被 OS 拒、读照跑）；**无后端** ⇒ 退回严格判据（只读安全程序表）+ 其余**一律 ask**（带裸跑告警）。且 plan 的只读**不靠命令级白名单**（那条实测误伤 4–6 次/run）；— 现状：有（浅）；来源：D§3.2、1
- [x] **G6-52 权限升级的 TTL / 一次性授权 / 降档 / 升级后审计摘要 / 可授权动作范围** —— **已收口（2026-10-14 第 120 批：半在）**：升级（`escalate`）是**会话级且只升**（`getProfile` 读升级器），降档不做；升级动作有**事件留痕**，但**没有 TTL / 一次性授权**（「临时提升」实际整会话有效）。**触发条件**：真出现「提权被忘记、之后一直高权限跑」⇒ 加 TTL（并定「到期怎么回落、正在跑的命令怎么算」）；— 现状：有（浅）只升不降，「临时提升」实为整会话有效；来源：D§6、1
- [x] **G6-53 审批超时与拒绝后的行为明确定义** —— **已收口（2026-10-14 第 120 批：已在）**：超时 **fail-safe 按拒绝**收尾并落 `ask/answered{reason:'timeout'}`；拒绝走**结构化载荷**（`{error, code:'policy-denied', reason}`）原样回灌；后续行为有**拒绝熔断**（连续 3/5/8 提醒、累计 20 中止）。判据：`ask-channel.test.ts` + `denial.test.ts`；— 现状：不确定；来源：A§5.4、1
- [x] **G6-54 「不可检查即拦截」（无法对照规则检查的工具直接拦掉）与设置文件自身受保护** —— **已收口（2026-10-14 第 120 批：形态不同）**：本仓对「静态判不了」的（逃逸门 `ambiguous`）是 **ask**（可勾会话记忆），**真正拦死的是 deny 规则**；设置文件受保护 ✓ —— 用户级设置在 `cwd` **之外**，写它走**路径门**（workspace ask / plan deny），不是「特判某个文件名」。**触发条件**：真出现「判不了的动作被放过去造成事故」⇒ 那时把 `ambiguous` 从 ask 收成 deny（先看误伤面）；— 现状：无；来源：C§4.3、C§11.3、1
- [x] **G6-55 非交互下违规自动拒绝、不提示、不挂起；交互下弹提示（含 60s 自动拒绝超时）** —— **已收口（2026-10-14 第 120 批：已在，形态不同）**：**非交互**（无 tty）⇒ `createConfirmChannel` 返回 `undefined` ⇒ 所有 ask **fail-safe 拒绝**、不挂起；**交互** ⇒ 弹提示 + **超时自动拒绝**（缺省 **5 分钟**；上游 60s）。判据：`ask-channel.test.ts`（超时按拒绝）+ CLI confirm 通道；— 现状：无；来源：C§4.3、C§11.3、1
- [x] **G6-56 审批人可外包给 reviewer 子代理（+ 本地 Markdown 策略文件，不改沙箱边界）** —— **已收口（2026-10-14 第 120 批：半在）**：**LLM 审查已在**（Guardian，挂 tools/execute、fail-closed、不改任何边界）；**本地 Markdown 策略文件** ✗ —— 策略面是 policy 配置 + 规则 DSL + 项目规范文件（后者是**上下文**不是策略）。**触发条件**：真出现「要按项目放一份策略文件让审批人照着判」⇒ 先定「谁读、格式、写坏怎么办」；— 现状：有（浅）D§5 Guardian LLM 审查；来源：C§2.3、C§2.10#3、C§11.3、1
- [x] **G6-57 Auto Approve 的逐工具矩阵与「基础开关」语义（all files 只是扩展而非独立开关）** —— **已收口（2026-10-14 第 120 批：形态不同）**：本仓的「逐工具」是**工具级 ask 规则** + `sessionGrants`（本会话「总是允许」按**工具**记、可撤）+ profile 三档（基础开关）；**没有** `all files` 那种「扩大到所有文件」的独立开关（那会把**路径门**整片掀掉）。**触发条件**：真出现「要一次性放宽某个工具的所有参数」⇒ 先看 grants 够不够；— 现状：有（浅）D§3 profile 三档；来源：C§7.3、C§7.10#3、1
- [x] **G6-58 重定向默认禁止 + 逐规则豁免、链式命令每条各自许可** —— **已收口（2026-10-14 第 117 批：链式那半已在，重定向形态不同）**：**链式命令**逐段判（`splitSegments` + 逃逸门逐段检查，`a && b` 各自过门）✓；**重定向**：`web_fetch` **跟随**但**逐跳重新 SSRF 校验** + 跳数上限，而不是「默认禁止、逐条豁免」。**触发条件**：真出现「跨域跳转把请求带到不该去的地方」⇒ 把「跨域跳转需重新审批」加进 web_fetch；— 现状：不确定；来源：C§5.3、C§7.3、C§11.3、2
- [x] **G6-59 命令安全性由模型逐条打标（requires_approval）而非固定 allowlist，并诚实标注「是示例不是保证」** —— **已收口（2026-10-14 第 120 批：不做）**：模型打标**不可复现**（同一命令两次可能不同判），而权限判定必须可复现、可对账（`G6-49` 的对账判据就是钉这个）；模型侧已有的等价物是 **Guardian 的建议**（只影响问不问人）+ 规则 DSL。**触发条件**：真出现「规则表覆盖不到的形态、只能靠模型判断」⇒ 把它作为**建议**接进 ask 文案，不当门；— 现状：有（浅）D§5 Guardian 硬编码四元组；来源：C§7.2、C§7.10#2、C§11.2、1
- [x] **G6-60 子代理自主度裁剪（可指定 inherit/off/low/medium/high，且始终被组织上限裁剪）** —— **已收口（2026-10-14 第 120 批：形态不同）**：子代理**继承父的权限面**（S-06：同一套 policy/沙箱/路径门）+ **角色工具白名单** + 子预算；「自主度档位」没有（多一档就多一套「这档放开什么」的解释，而父级已有 profile 三档）。**触发条件**：真出现「同一父运行里不同子代理该有不同自主度」⇒ 先看角色白名单 + 子预算差在哪一维；— 现状：无；来源：C§4.5、1
- [x] **G6-61 Unicode 隐藏字符注入清洗（NFKC + 剥离 Cf/Co/Cn + 已知区间，防 ASCII Smuggling）** —— **已收口（2026-10-14 第 117 批：**真改动**）**：新增 `net/sanitize.ts` 的 `stripHiddenChars` —— **NFKC 归一** + 剥离 `Cf`（零宽/双向控制/**标签区**）/`Co`/`Cn` + 两个已知走私区间（变体选择符），`\n\r\t`（`Cc`）**不动**；**接线**：`web_fetch` 抓回的正文一律过它（HTML 走 `htmlToText` 之后），且**剥离必须如实报数**（「已剥离 N 个不可见字符：类别 —— 防隐藏指令走私；本结果不是原文逐字节复现」）。判据 +3（纯函数口径 + 工具面 3 字符被剥并报数 + 干净内容不刷屏），**变异 3/3 真红**（清洗没接线/不剥 Cf/不报数）。**未做**：同一条清洗**不扩**到 `read_file`/MCP 输出/用户输入（本地可信来源；要扩先想清「改了字节后『模型可见 ⟺ 已记录』与回读坐标怎么算」）；— 现状：无；来源：G#39、1
- [x] **G6-62 不可信输出不得拿到环境变量与可预测路径** —— **已收口（2026-10-14 第 120 批：**真改动**）**：MCP stdio server 的 spawn 此前是 `{ ...process.env, ...cfg.env }` —— 把**完整父环境**（含 `DALUO_LLM_API_KEY`/`*_TOKEN`/`*_SECRET`）交给**每一个第三方 MCP server**，与 bash/后台命令那侧的脱敏纪律**不一致**。落法 = 复用**同一份** `scrubbedParentEnv()`：`env: { ...scrubbedParentEnv(), ...this.cfg.env }`（条目声明的 `cfg.env` 照旧生效）。判据 +1（真 spawn：demo server 把自己的 env 落盘 ⇒ 密钥与 `*TOKEN` **不在**、条目声明的变量**在**、`PATH` 仍在），**变异真红**。**未做**：MCP 侧没有「按需要回敏感变量」的细粒度（bash 那侧有 passthrough + 授权源，要真出现需求再定「谁能批」）；— 现状：无；来源：F§3#7、F§3#11、1
- [x] **G6-63 沙箱开关与沙箱数据目录配置项** —— **已收口（2026-10-14 第 120 批：半在）**：**开关** ✓ —— `DALUO_REQUIRE_SANDBOX=1`（fail-closed 门：本环境要求沙箱而没有 ⇒ **拒绝执行**并说清为什么）+ 装配参数 `enableBashSandbox`（真实会话缺省 true）；**沙箱数据目录 ✗**：seatbelt profile 写到 `/tmp/daluo-sandbox-<随机>.sb`（用后删），没有「可配置的沙箱数据目录」这一项（没有需要持久化的沙箱状态）。**触发条件**：真出现「要把沙箱 profile/状态放到指定目录（审计/共享缓存）」⇒ 那时加配置并登记到 config-registry；— 现状：不确定；来源：C§1.3、C§7.3、2
- [x] **G6-64 MCP capability 策略（unknown/read/write/execute/network × allow/confirm/block/require，按工具全名解析）** —— **已收口（2026-10-14 第 121 批：形态不同，粗一档够用）**：MCP 工具统一标 **`external: true`** ⇒ 受限档 **ask**、plan 档 **deny**；没有「capability 分类 × 档位」矩阵 —— 因为 capability 是**服务器自报**的（它说只读不代表真只读），按它分档会给用户**假精度**。**触发条件**：真出现「同一 server 里只读工具被反复问、很烦」⇒ 按**服务器声明 + 用户确认**给只读档，而不是信自动分类；— 现状：无；来源：E§1.2(mcp/policy.ts:28)、E§3#17、1
- [x] **G6-65 MCP 全流程 OAuth（本地回调服务器 + 自动注入 env 与 header）** —— **已收口（2026-10-14 第 121 批：不做）**：需要真 IdP 与本地回调服务器（监听端口、存 refresh token、处理过期）；今天支持**静态 headers/env**。**触发条件**：真接一个**只支持 OAuth** 的远端 MCP server ⇒ 先定「token 存哪、过期怎么刷、失败怎么让用户看见」；— 现状：无（D§15.2 注释自述需真 IdP，静态 headers 覆盖 v1）；来源：E§1.2(mcp/oauth/)、2
- [x] **G6-66 MCP 连接级审批门** —— **已收口（2026-10-14 第 121 批：形态不同）**：本仓是**每次调用**过 `external` 门（受限档 ask、plan deny），**没有**「连接建立时批一次、之后整会话放行」这一层。**触发条件**：真出现「同一 server 调用太频繁、每次问很烦」⇒ 加**连接级**授权（并明确撤销入口 —— 与 `sessionGrants` 同一账本）；— 现状：无；来源：B:684（issue #231）、1
- [x] **G6-67 MCP 失败五分类（config/auth/network/protocol/tool_error）+ 策略前置判定** —— **已收口（2026-10-14 第 121 批：半在）**：错误**结构化**（spawn 失败 / 协议错 `MCP <code>` / 超时 / 工具 `isError`）且**都带原话**回灌，但**没有闭集分类**（因而也没有「按分类前置策略」）。**触发条件**：真出现「同类失败要按类处置（auth 别重试、config 指路改配置）」⇒ 把现有四种错误映射进闭集，**分类只做呈现与重试策略，不改判定**；— 现状：无；来源：E§1.2(mcp/failure-classifier.ts)、E§3#17、1
- [x] **G6-68 项目信任门（未授信剥离能力、不受信项目的 AGENTS.md 不注入）** —— **已收口（2026-10-14 第 121 批：半在）**：**信任账本已在**（`cli/src/trust.ts`：`trustedDirs` 用户级 + 父目录继承；非 TTY 不弹窗不挂起；拒绝则不放行），但它管「**要不要在这个目录里跑**」，**不**做「未授信 ⇒ 剥离能力 / 不注入规范」。**触发条件**：真出现「不可信仓库自带规范/能力把 agent 带偏」（`spec/system-prompt.md` 决策 6 的「信任门候选」同源）⇒ 把信任位接到**项目文档注入**与**能力装配**两处；— 注（2026-10-14 上游复盘补证）：kimi-code 的 `trustDisclosureService`（312 行）把信任门做成**可披露的清单** —— 枚举**四类将被激活的对象**（项目 MCP / 根外额外目录 / skill 根 / 指令来源）、realpath 收敛、失败只出 warn，且**披露算在引擎里、紧挨 trust 门**（commit `395d53723`）。本仓 `cli/trust.ts`（125 行）只有是/否 + 注释里的理由 ⇒ 本条验收面应含「**将要被激活什么，逐类说清**」。—— 现状：不确定；来源：E§1.2(config/project-trust.ts)；B:683（#234）、2
- [x] **G6-69 hook 可用决策阻塞动作（exit 2 / block / reject）** —— **已收口（2026-10-14 第 121 批：等价能力已有，形态不同）**：进程内 listener 直接返回 `{kind:'deny'}`/`{kind:'error'}` 就是「阻塞」，且是**短路**语义（policy 直接 return ⇒ 后面的 listener 收不到事件）；没有 `exit 2` 这种进程退出码约定（那是外部脚本协议才需要）。**触发条件**：真引入外部 hook ⇒ 定义「外部失败怎么映射成 deny/ask/error 三态」，而不是照搬一个退出码；— 现状：无（daluo 无外部 hook 决策面）；来源：C§10.13、C§1.9、C§2.9、7
- [x] **G6-70 hook 执行策略可配（blocking/async、timeoutMs、retries、failureMode fail_open/fail_closed、maxConcurrency、queueLimit）** —— **已收口（2026-10-14 第 121 批：不做）**：进程内 listener 的执行语义由**调用方**定（await 即同步、不 await 即旁路；超时由看门狗/`timeout-ladder` 管），没有「每条 hook 单独配执行策略」。**触发条件**：真出现「某个 hook 慢/失败必须单独兜」⇒ 加**按 hook 的**超时与失败模式，并写清 default（fail-open 还是 fail-closed）；— 现状：无；来源：C§7.9、C§7.10#1、C§11.7、1
- [x] **G6-71 hook 覆盖模型调用与工具选择层（可换模型、mock 响应、在 LLM 选工具前过滤工具集）** —— **已收口（2026-10-14 第 121 批：半在，形态不同）**：**工具面收窄**已在（角色白名单 / `registry.child()+restrict()` / 按档装配能力）；**模型调用层**没有 hook。**触发条件**：真出现「测试要 mock 模型响应」或「按上下文换模型」⇒ 前者走**注入 LlmClient**（测试面已有先例）、后者走**角色/席位的 model 声明**（现成机制），都不必引 hook 协议；— 现状：无；来源：C§5.9、C§5.10#2、C§11.7、1
- [x] **G6-72 hook 的信任模型（非 managed 的 hook 必须经用户复核并信任后才运行）** —— **已收口（2026-10-14 第 121 批：不适用）**：进程内插件来自**装配方**（产品自己或用户显式配的 `DALUO_PLUGINS`），**不是**从被打开的项目里自动加载的代码 ⇒ 没有「陌生仓库自带 hook 自动跑」的风险面。**触发条件**：真做「从项目里加载 hook」⇒ 必须先复核再信任（与 `G6-68` 同一处）；— 现状：无；来源：C§2.9、1
- [x] **G6-73 外部 hook 接入（第三方脚本/协议，可改写工具入参、阻止、追加上下文）** —— **已收口（2026-10-14 第 121 批：不做，能力面已在）**：进程内决策点**已能**改入参 / 阻止 / 追加上下文；没有外部脚本协议。**触发条件**：真出现「第三方生态要插自己的逻辑」⇒ **先定协议与信任**（`G6-72`），而不是先开口子；— 现状：无（D hooks 是进程内 cordis 决策点）；来源：G#36；C§10.12、C§2.9、C§4.9、8
- [x] **G6-74 hook 输出超预算自动落盘（只回填引用）** —— **已收口（2026-10-14 第 121 批：等价物已有，形态不同）**：预算面是**工具结果**那条路（`spec/result-budget.md`：超限落盘换 `<persisted-output>` stub + 头尾预览 + 绝对路径）；hook（进程内 listener）的输出**不进模型上下文**（要么是控制信号、要么自己写事件）⇒ 没有「hook 输出超预算」这个面。**触发条件**：真做外部 hook 且它能把文本追加进上下文 ⇒ **必须**并入同一条预算与落盘机制；— 现状：无；来源：G§3#14、1
- [x] **G6-75 企业级集中配置（managed settings / requirements.toml / 组织策略层）+ 审计日志** —— **已收口（2026-10-14 第 121 批：不做，与 `G6-36` 同源）**：本仓配置是**用户级**的（`settings.json` + `config.json` + 项目 `.env`），没有「组织下发、个人不可覆盖」这一层。**触发条件**：真出现「公司统一限制、个人不许放宽」⇒ 先定**组织配置从哪来、谁签的、怎么验、与用户级冲突以谁为准**（一并定审计日志的落点与保留期）；— 现状：无；来源：C§10.21、C§4.9、C§2.9、8

#### G7 模型与 provider 工程化（错误分类 / 重试 / 降级 / 成本） —— 30 条

- [x] **G7-01 多协议适配层（Anthropic Messages / Bedrock Converse / Gemini / OpenAI Chat / OpenAI Responses 各自独立编码器）** —— **已收口（2026-10-14 第 122 批：不做）**：本仓只做 **OpenAI 兼容 `chat/completions`**（生态里最大的公约数：云厂商/网关/本地运行时都提供它）。**触发条件**：真接一个**只提供原生协议**的 provider（只给 Anthropic Messages / Bedrock Converse）⇒ 加**一个适配层**（不把协议分支散进 client），并先定「能力位怎么表达」（见 `G7-02`）；— 现状：无（D§2.1 只有 OpenAI 兼容 /chat/completions，且是显式选择）；来源：G#31；E§1.2(api/)、2
- [x] **G7-02 把「协议」抽象成能力声明（请求/响应能力矩阵）** —— **已收口（2026-10-14 第 122 批：形态不同）**：本仓声明的是**能力位**（`vision`/`contextWindowTokens`/`charsPerToken`，模型级 > 提供方级 > env）+ **生成参数**（只写设过的键）；**没有**请求/响应能力矩阵 —— 矩阵是**多协议**才需要的抽象（见 `G7-01`）。**触发条件**：真加第二个协议时一并做；— 现状：有（浅）spec/llm-transport.md 已写方向，代码未落；来源：D§2 建议 P2、1
；**注（2026-10-14 opencode 深读补证 —— 要按四轴声明，别做一张大矩阵）**：上游把「协议」与「部署」**显式切开** —— `llm/src/route/protocol.ts:44-60` 明文「A `Protocol` **is not a deployment**：不知道 URL / header / auth，那些归 `Route.make(...)`」，于是 5 个协议 × 9 个 provider 复用的是**协议**、每 provider 只写**声明式 patch**（`providers/azure.ts:28-46` 仅 `query:{"api-version":"v1"}` + `Auth.remove("authorization")`）；**framing 是第三个正交轴**（`route/framing.ts:20-27`：SSE 的 JSON 帧 vs AWS 长度前缀+CRC 二进制帧），transport 是第四个。⇒ 本仓做「能力声明矩阵」时按 **protocol / endpoint / auth / framing** 四轴分别声明，否则 Bedrock 那类会同时改三轴。
- [x] **G7-03 请求体生成参数（max_tokens / temperature / tool_choice / parallel_tool_calls）** —— **已落（2026-09-28，`b8724df`）**（`spec/llm-transport.md` 新增「请求体生成参数」演进节，决策 5 条 + Out of Scope）：`complete` / `completeStream` 的 options 加 `maxTokens?` / `temperature?` / `toolChoice?: 'none'|'auto'|'required'`（**按位显式接收**，不用「条件展开数组」拼参）；**三级取** per-call > `LlmoConfig.generation` > 不发，**逐键**合并，**只写设过的键**（判「设没设」一律 `!== undefined` —— `temperature: 0` 有意义，被真值判断吞掉就等于该参数不存在）；**三处真消费方逐条接线** —— 压缩摘要 `{toolChoice:'none'}`（**结构性**禁工具，不再只靠指令；真调了就拿不到正文 ⇒ 会回落 `ruleSummary`，即**降级路径被当正常路径**）、guardian `{temperature:0}`（安全门判定**可复现**）、auto-memory 走同一通道；env 旋钮 `DALUO_LLM_MAX_TOKENS`（≥1）/ `DALUO_LLM_TEMPERATURE`（0–2，非法值 fail loud）+ CLI `resolveLlmEnv`（**逐键枚举**，漏一个键那个旋钮在产品入口上就是空壳）同步列上。`parallel_tool_calls` **不发明**（本仓 `tool-dispatch.ts:557` 自己就是有界并行）⇒ 写进 Out of Scope 带重启条件。判据 16 条（core）+ 3 条（CLI）、变异 15 条全真红（kill matrix 实测核对）
  - ~~现状~~（动手前）：无 —— 组体只有 `{ model, messages, stream, tools?, stream_options? }`，全仓 `max_tokens` / `tool_choice` / `parallel_tool_calls` **0 命中**，`temperature` 只出现在一条错误分类判据的字面量里 ⇒ 用户与上层都**无法控制输出长度与温度**
  - 来源：D§2.2、D 荣誉提名、3
- [x] **G7-04 `stream_options: {include_usage: true}`（流式下拿到 usage）** —— **已落（2026-09-21，`513ffe7`，随 `G1-26`「token 预算的来源分级」一起）**，落点 `packages/core/src/llm/client.ts:637-641` + `env.ts` 的 `DALUO_LLM_STREAM_USAGE` 旋钮 + 判据 `core/test/llm/streaming.test.ts`「★ 请求体带 `stream_options.include_usage`（否则流式 usage 静默缺失）」与 `llm.test.ts`「非流式**不该**带 `stream_options`」。**本条此前漏勾**（2026-09-28 勘察 ⑥ 时实测纠正：记账写「现状：无」，而代码与判据都在）
  - ~~现状~~（动手前）：无（流式 usage 静默缺失，连带 token 账与预算失真）
  - 来源：D§2.3、1
- [x] **G7-05 类型化 API 错误分类（ContextWindowExceeded / QuotaExceeded / Retryable{delay} / RateLimitExceeded{delay} / ServerOverloaded / CyberPolicy / Misalignment）** —— **已落（2026-09-28，`c00cc2b`）**（`spec/llm-errors.md`）：分类收敛成**单张表**（`packages/core/src/llm/error-classify.ts`，`{category, retryable, retryAfterMs?, capacity}`），三个消费位（重试循环 / 模型 fallback / 溢出恢复）与 CLI 错误面都改成读**同一张表的投影**——**不再各自按状态码布尔再认一遍**（CLI 此前还在 `cli/src/errors.ts` 按类名 + 文案正则**再猜一遍**，被流式 watchdog 文案咬过真事故）。**类别闭集只收有真消费方的 9 类**；参考里的 `Quota` / `CyberPolicy` / `Misalignment` 本仓无消费方 ⇒ **不发明**（Out of Scope 带重启条件）。判据 19 条、变异 15 条全真红（kill matrix 实测核对）
；**注（2026-10-14 opencode 深读补证 —— 还有一维没分）**：上游把「认证失败」拆成**三档** —— 401 → `AuthenticationReason{kind:"invalid"}`、403 → `kind:"insufficient-permissions"`、缺凭据 → `MissingCredentialError(source)` **带是哪个凭据源缺**（`route/auth.ts:5-12,138-148`、`route/executor.ts:236-242`）。本仓 401/403 合成一类 `auth`，提示同一句「检查 DALUO_LLM_API_KEY 是否有效」（`cli/src/errors.ts:146-148`）⇒ **403 会被指去改 key**（真实形态：org 未授权该模型 / key 无该模型权限）。改动面小（分类表加一维 + 一条 hint）；触发条件：第一次遇到「key 没问题但 403」。
  - ~~现状~~（动手前）：D§2 重试分类只看 HTTP 状态；消费方三处各自再认、CLI 第四处靠猜
  - 来源：G#33、G§1.2、2
- [x] **G7-06 传输层降级（WebSocket → HTTPS）+ 连接级无限重试 + 降级后重置计数** —— **已收口（2026-10-14 第 122 批：不做）**：传输是 **HTTPS(fetch)**，没有 WebSocket 面可降级；重试**有界**（`maxRetries` + 指数退避 + jitter），「无限重试」与「该轮必须结束」冲突。**触发条件**：真出现「某 provider 走 WS 更稳/更便宜」⇒ 先说清「降级后哪些计数重置、无限重试谁兜底」；— 现状：无；来源：G#32、G§1.2#5、G§3#16、1
- [x] **G7-07 重试延迟尊重服务端（retry-after-ms / 秒 / HTTP-date 三形态，有 header 就听服务端且折算上限）** —— **已收口（2026-10-14 第 122 批：**真改动**，三形态补全）**：解析器认 **`retry-after-ms`（毫秒，优先）/ `retry-after` 整数秒 / `retry-after` 的 HTTP-date**（与 now 的差；过去时刻 ⇒ 0），认不出才退避兜底 —— 理由是**退避纪律**（服务端说多久就等多久；只认秒时另两形态会被当成「没说要」而落到指数退避，可能更短撞限流或更长白等）。判据 +3（三形态/过去/认不出 + **接线**：429 带 `retry-after-ms:1` ⇒ 实测 <300ms 而非 ≥500ms 退避），**变异 3/3 真红**；— 现状：**有（浅）**（2026-09-28 勘察 ⑥ 时**实测更正**，此前记「有（深）」站不住）：`parseRetryAfterMs`（`packages/core/src/llm/client.ts:192-197`）只做 `Number.parseInt(header, 10)` ⇒ **只认整数秒**；`retry-after-ms` **根本不读**（只读 `retry-after`），HTTP-date 走 `parseInt` 得 `NaN` ⇒ 落退避兜底；且 `retry.ts:77-78` 把服务端给的延迟**直接用**（`ra !== undefined ? ra : backoffMs(...)`）⇒ **服务端延迟无折算上限**。可用的只有「整数秒形态 + 指数退避 cap 32s + jitter ≤25%」；**缺**三形态里的另两形态与折算上限；来源：G§3#19；D§2、2
- [x] **G7-08 上下文溢出的多形态识别（19 条正则 + 400/413 空 body 特例）+ 判定溢出则不重试** —— **已落（2026-09-28，`c00cc2b`）**（`spec/llm-errors.md`，与 `G7-05` 合成一片）：**实测**出旧实现（`status===400` 硬门 + 1 条 5 支泛式正则）在 **19 条真实措辞里漏判 8 条**（`input token count … exceeds the maximum` / `maximum prompt length is N` / `reduce the length of the messages` / `exceeds the limit of N` / `exceeded model token limit` / `context_length_exceeded` / `request entity too large` / `model_context_window_exceeded`），漏判即落到上抛分支 ⇒ **run 直接崩**而不是走「压缩后重试」自愈；且 **413 完全不认**。落地：19 条正则逐条抄参考 + 状态门 `{400, 413}` + **空 body 特例**（网关对超长体常连 JSON 都不给）；「**判定溢出 ⇒ 不重试**」此前只是「400 恰不在重试集合里」的副作用、**没有判据钉它**，现由真 client 断言「只发 1 次请求」（对照 5xx 发 4 次）
  - ~~现状~~（动手前）：无
  - 来源：G#20、G§3#20、2
- [x] **G7-09 11 类错误分类器 → retryable/delay/reconnect/maxRetries/stripImages** —— **已收口（2026-10-14 第 122 批：已在，10 类闭集）**：`LlmErrorCategory` = context-overflow / rate-limit / server-overloaded / server-error / network / timeout / auth / stream-error / aborted / fatal，每类给出三个消费方各自的位（`retryable`/`retryAfterMs`/`capacity`=换模型）。**如实记差异**：上游的 `reconnect`（长连接重建）与 `stripImages`（溢出先丢图）不做 —— 前者无长连接，后者我们用**压缩后重试**。**触发条件**：真出现「丢图比压缩更划算」的实测；— 现状：无；来源：E§1.2(api/error-classifier.ts:11-37)、E§2#7、1
- [x] **G7-10 provider-probe：写配置前先探测（/models + 最小补全；非 SSE 200 给「缺 /v1?」指引；视觉档用内置 16×16 纯红 PNG 真测）** —— **已落（2026-09-29，`df1f1be`）**（`spec/provider-probe.md` 新建；`spec/web-ui.md` 决策 43/64 同步更正）：新增 `packages/core/src/llm/probe.ts` 的 `probeProvider(llm, options)`，**纯编排**走 `LlmClient` 公开面（不新增传输层），三步 = 清单 → **最小补全**（`max_tokens: 8` + `"hi"` + `stream: true`）→ **视觉真测**（内置 16×16 纯红 PNG，逐字取参考那张，**独立解码复算过**：PNG 魔数 / 79 字节 / IHDR 16×16 / 位深 8 / 色彩类型 2（真彩）/ 非隔行 / 解压 784 = (16×3+1)×16 / 像素集合 `{(255,0,0)}` ⇒ 确为纯红）；报告字段 `models` / `modelsOk` / `completionOk` / `probedModel` / `latencyMs` / `visionTested` / `visionAnswer` / `visionGroundTruth` / `errors`。**型号选取**：点名 > 提供方声明的 > 清单里**第一个启用的**；三个都没有 ⇒ 跳过补全并**如实报原因**（不假装探过）。**只给 404 补人话**（「路径可能不对」+「baseUrl 是不是少了 `/v1?`」）⇒ **不引入错误分类维度**（`G7-05` 的闭集只收有**机器**消费方 —— 重试 / 等待 / 换模型 —— 的类别；「接入路径写错」是给人看的，进了那张表反而破坏它的口径）。**两个真消费方**：① `POST /provider/test` **破坏性升级**（响应从「只列模型」变报告形状，`ok = modelsOk && completionOk`）；② UI 设置页「测试连接」结果按报告**分解显示**（清单 N 条 / 补全 ✓ 型号 / 视觉真测 / ms），**每模型行加「视觉真测」行内动作**（型号**显式**来自点的那一行，草稿未保存也能测 ⇒ 「给哪个型号做视觉真测」由**点哪一行**决定，不靠猜、不靠排序）。`server.ts` 接线**零位移**（11+/11−，53 处 `file:line` 引用继续有效）。判据：core `probe.test.ts` **13 条**（另含**解码核验常量本身**那条 —— 判据钉的是「这张图真的是 16×16 纯红」，不是「常量等于自己」）+ server `ui.test.ts`（那条 **4 份逐字重复**的测连通用例**收成 1 份**并按新报告形状重写、新增「只有一半成 ⇒ 不通」与型号三档接线、净 **65 → 64 条**）+ `ui-dsh-metrics.test.ts` 结构断言同步。变异 **10 条全真红**（kill matrix 实测核对）。⚠️ **如实记一处「变异首版存活」**：M8（把 `ok` 退回 `modelsOk`）**首版 0 红**——首版判据只测「两半都成」与「清单就失败」，成功用例里两半都真 ⇒ 区分不出来；补上「**只有一半成 ⇒ 不通**」那一格后才真红（教训：合取式判定必须覆盖「A 真 B 假」）。**与参考相反的口径正面登记**：参考判「非 SSE 200 = 失败 + 给缺 `/v1?` 指引」，而 daluo 的 `completeStream`（`client.ts:386-423`）**已有判据钉着**「网关不认 stream ⇒ 退回非流式解析让用户照样拿到回复」⇒ 本片**算成功**（写在 spec §边界）
  - ~~现状~~（动手前）：**有（浅）** —— 只探 `GET {baseUrl}/models`（`listModels`，`client.ts:295-322`）+ 唯一真消费方 `POST /provider/test`（UI「测连通」）；**缺**最小补全、视觉真测、404 路径人话（实测全仓 `src/` 里内置 PNG 与 `/v1?` 指引 **0 命中**）。危害不是「少一次探测」：**「列得出模型」≠「这把 key 能出话」** —— 网关/聚合站可以公开列模型而 key 无额度/未开通，型号名写错也照样列得出来（清单可能几百条）⇒ 用户点「测试连接」看到「通」，保存后第一次真跑才发现不通
  - 来源：E§1.2(api/provider-probe.ts)、E§2#7、1
- [x] **G7-11 并发一致性打分（conformance scorecard：多提供商行为对齐）** —— **已收口（2026-10-14 第 122 批：不做）**：要给「多提供商行为对齐」打分，先得有跨提供商的**一致性用例集**（同一提示在不同 provider 下的可接受差异是什么？），而本仓今天只有一个协议面。**触发条件**：真接第二个协议/provider 家族后，出现「行为差异导致上层要分叉」的实测；— 现状：无；来源：E§1.2、E§2#7、1
- [x] **G7-12 多 provider 预设与自定义端点（7 家预设 + 任意 OpenAI 兼容）** —— **已收口（2026-10-14 第 122 批：一半已在，形态不同）**：**任意 OpenAI 兼容端点** ✓（用户配置 `providers[]`：baseUrl/apiKey/model/models[]/能力位 + 当前 provider）+ **探测**（`G7-10` 清单 → 最小补全 → 视觉真测）；**内置 7 家预设** ✗（预设会过期，且用户一次配置就够）。**触发条件**：真出现「新用户配第一家的门槛太高」⇒ 加**预设按钮**（填 baseUrl+模型名），不内置模型清单；— 现状：有（浅）D§2.1 单一 endpoint（可配 baseUrl）；来源：A§8.1、A§15#14；E§1.2(config/provider-presets.ts)、2
- [x] **G7-13 OAuth PKCE / 设备码登录 + token store（0600）+ refresh** —— **已收口（2026-10-14 第 122 批：不做）**：要真 IdP 与本地回调/设备码流程；本仓凭据是用户配置 + env。**触发条件**：真接一个**只支持 OAuth** 的 provider（与 `G6-65` MCP OAuth 同源）⇒ 先定 token 存哪、怎么刷新、失败怎么让人看见；— 现状：无；来源：E§1.2(auth/oauth.ts:10、device-flow.ts:11)、E§2 次级、2
- [x] **G7-14 本地模型发现（LM Studio 自动枚举）与 Ollama 等本地运行时接入** —— **已收口（2026-10-14 第 122 批：形态不同）**：不需要「发现」——本地运行时若暴露 **OpenAI 兼容端点**，用户配一条 provider 即可，`provider-probe` 会**真探**；**不特判** LM Studio/Ollama（特判=多一套「它监听哪个端口/什么版本」的猜测）。**触发条件**：真出现「本地运行时没有 OpenAI 兼容面」的实例；— 现状：无；来源：G#34；C§8.7、C§8.10#?、2
- [x] **G7-15 系统 keyring 存储凭据** —— **已收口（2026-10-14 第 122 批：不做）**：要原生依赖（各平台 keyring API）；今天落点是**用户配置文件 + env**。**触发条件**：真出现「明文凭据不被安全审查接受」⇒ 加 keyring 并**保留** env/文件两条件（CI 里没有 keyring）；— 现状：无；来源：G#34、1
- [x] **G7-16 订阅态登录与第三方代理接入（ChatGPT 订阅 / cc-switch）** —— **已收口（2026-10-14 第 122 批：形态不同）**：本仓按 **API key / 自定义端点**接；订阅态登录（借用户自己的订阅额度）是**另一个产品的授权面**（涉及账号条款与风控）。**触发条件**：真出现「用户只有订阅、没有 API key」⇒ 单独评估条款与风险，不悄悄接；— 现状：不确定；来源：A§8.1、1
- [x] **G7-17 模型路由四因素（任务类型 / 上下文长度 / 精度要求 / 成本约束）** —— **已收口（2026-10-14 第 122 批：形态不同）**：模型**按声明选**（会话模型 / 角色 `model` / 席位 `model`），**不做自动路由**；而**上下文长度**那一维**已在**（按模型窗口取压缩预算，`G5-57`）。**触发条件**：真出现「同批派活里不同任务类型该用不同模型」的实测（与 `G5-55` 同源）；— 现状：有（浅）D 无路由层（单一 provider）；来源：A§8.2、A§15#14、1
- [x] **G7-18 reasoning effort 路由（长任务稳定性手段）** —— **已收口（2026-10-14 第 122 批：不做）**：LLM 层**没有该参数**（`G7-03` 生成参数面只做 `maxTokens`/`temperature`/`toolChoice`）。**触发条件**：真需要「同一模型不同推理档」（与 `G5-13` 同源）⇒ 先给 LLM 层加参数并定「怎么记进请求事件」；— 注（2026-10-14 上游复盘补证）：pi 本轮把这一族拆得更细 —— `feat(ai): add per-thinking-level sampling parameters`（**按思考档调采样**）+ `feat(ai): define Anthropic mid-conversation tools inline`（会话中途换工具定义，Anthropic 走内联）。⇒ 本条验收面至少含「**档位 → 采样参数**」的映射（本仓 `G7-03` 已能显式设 `temperature`，但**没有**「按档自动取」这条规则）。另如实记一处**有意分叉**：dsh 的 `emit dynamic tool updates and project them per route`（工具面中途可变）与本仓「工具定义**会话初冻结**」（`G1-01` 的缓存四约束之一）方向相反 —— 本仓选**缓存稳定**，不改。—— 现状：不确定；来源：A§1.7、A§8.2、1
- [x] **G7-19 模型能力卡 + 从工具调用序列反推任务类型 + 路由指标** —— **已收口（2026-10-14 第 122 批：不做）**：见 `G7-17`（无自动路由）；「能力卡」的**有用那半**已在（模型条目声明的窗口/视觉/密度 + 探测报告）。**触发条件**：真做路由时，能力卡与路由指标一起做；— 现状：无；来源：E§1.2(model/capability.ts、task-inferrer.ts)、1
- [x] **G7-20 重放感知的 token 计量与计价服务（单一服务同时服务请求前压力与 surface 压力）** —— ✅ **已落（2026-09-29，`9b71417`，`spec/token-meter.md`）**；⚠️ 本条**合并收口**了与它重复的 `G1-50`、`P1-28`（2026-09-29 勘察 ⑥ 时实测：三条同一「锚定重放」思想、同一来源 `F§2B7`，在 `TODO.md` 里记了**三遍**）—— 只造**一份** `TokenMeasurement` 单一快照：`{ logRevision, baseline: 'usage'|'estimated', surfaceDeltaTokens（**有符号**，保留增长与缩减）, totalTokens, surfaceTokens, nodes[] }`；本仓原有 `usage.ts` 重放重算 + `context-budget.ts` 来源分级锚点 + `token-estimator.ts` 自校准 ⇒ 本片是**接线与定消费方**，不是重造。三个真消费方：`daluo usage` 的「当前压力」行 · Web UI 上下文 chip（**分子优先实测、其次快照**，估算态才带 `~`）· **`GET /tokens`**（新端点，**排在校验表末尾** ⇒ 零位移）。另补 `charsPerToken` 三级声明链（每模型表 > 提供方级 > `DALUO_LLM_CHARS_PER_TOKEN`；缺省 4；坏值 fail loud）。**tokenizer 词表不做**（§边界 8）。来源：F§2B7、F§1.1(llm/token-meter)、1
- [x] **G7-21 分模型成本统计（total_cost_usd 与分模型成本，并诚实标注是客户端估算）** —— **已收口（2026-10-14 第 122 批：已在）**：`costForEvents` 给 `CostBreakdown.byModel`（每模型花费 + 请求数）+ `unpriced`（**未定价的模型与轮数如实列出**），`daluo usage` 打印「按模型」明细，并写明是**客户端按定价表估算**（不是服务端账单）。判据：`core/test/session/pricing.test.ts` + `cli/test/usage.test.ts`；— 现状：不确定；来源：C§1.8、C§8.1、2
- [x] **G7-22 成本追踪按角色记账 + 定价常量 + 免费分支** —— **已收口（2026-10-14 第 122 批：半在）**：**按会话/按模型** ✓（`sumUsage` + `byModel`）；**按角色/子代理** ✗（各自日志能逐份算，但没有 run 内汇总视图 —— 与 `G5-37` 同源）；**定价常量** ✗（配置驱动：「内置即过期」）；**免费分支** ✓（没配定价 ⇒ 整块成本**不出现**，不显示 0）。**触发条件**：真出现「一次 run 超预算、说不清哪个角色烧的」；— 现状：不确定；来源：H§2.4、E§1.2(usage-aggregator)、2
- [x] **G7-23 视觉桥接（主模型不支持图片时配专用视觉模型）+ 桥接失败必须明确提示、不让模型假装看见** —— **已收口（2026-10-14 第 122 批：形态不同，有意不桥接）**：未声明视觉 ⇒ **一张图都不发**并留一句「N 张未随请求发送：当前模型未声明视觉输入」；**不**另调视觉模型转述（多一次调用、转述丢信息、转述者也会被注入）。**触发条件**：真出现「只有非视觉模型但必须看图」⇒ 做**显式**桥接（结果标记「由 X 模型转述」），不静默替换；— 现状：有（浅）D 截图默认对模型不可见（vision 缺省 false）、只给文件路径；来源：A§8.4、A§2.2、1
- [x] **G7-24 模型目录元数据（models.dev 带入上下文窗/成本/能力）** —— **已收口（2026-10-14 第 122 批：同 `G1-28` 的第二次记录）**：**不内置模型目录**（配置驱动 + 探测，理由：目录会过期）；**触发条件**同 `G1-28`；— 现状：无；来源：G#8、1
；**注（2026-10-14 opencode 深读补证 —— 还有「缓存与离线」这一半）**：本仓只记「无」，上游另有完整纪律 —— `packages/core/src/models-dev.ts:138-175`：缓存文件名按 source 哈希（缺省 `models.json`）、**5min TTL 按 mtime**、`Effect.timeout("10 seconds")` + 瞬时重试 2 次（jitter）、`OPENCODE_MODELS_URL` / `OPENCODE_MODELS_PATH` 两个旋钮、**读坏即删重取**（仅在未显式指定 path 时）。⇒ 落这条时把「**离线兜底（拿上次缓存）**」与「**读坏即删**」一并写进验收，否则断网即全挂。
- [x] **G7-25 流式协议的事故级处理（200 里塞 error 帧 / 网关不认 stream 回落非流式 / 头不说 SSE 但体像 SSE）** —— **已收口（2026-10-14 第 122 批：已在，有深）**：流式路径逐条处理过这些事故形态（200 里塞错误帧 ⇒ 类型化 `LlmStreamError`；四种流形态判别与回落；分帧按字节）。判据：`llm/streaming.test.ts` + `framed-transport` 判据族；— 现状：有（深）D§2 client.ts:372-499；来源：D§2、1
- [x] **G7-26 流式 idle watchdog（超时旗子钉死 race 抖动）** —— **已收口（2026-10-14 第 122 批：已在，有深）**：单块间隔超 `streamIdleMs`（缺省 90s）即 abort 并报 `LlmTimeoutError`；用旗子区分「idle 超时」与「外部 abort」。判据：`llm/streaming.test.ts`；— 现状：有（深）D§2 client.ts:509-528；来源：D§2、1
- [x] **G7-27 收尾「五样全空 → fail loud」不落空消息** —— **已收口（2026-10-14 第 122 批：已在，有深）**：五样（content / reasoning / tool_calls / usage / finish_reason）全空 ⇒ **抛**，不返回空成功。判据同族；— 现状：有（深）D§2 client.ts:531-564；来源：D§2、1
- [x] **G7-28 structured output：schema 校验 + 把校验错误回喂重试 + 不返回 undefined（修掉 fail-open）** —— **已收口（2026-10-14 第 122 批：已在，有深）**：`parseStructured`（剥围栏 → JSON → zod）+ 失败回 `{ok:false, 原因, 原文}`（**不回 undefined**）；「回喂重试」由调用方按自己的 fail 语义做。判据：`llm/structured.test.ts`；— 现状：有（深）D§2；来源：D§2(structured.ts:53-128)、2
- [x] **G7-29 空响应防护（空 tool_result 触发模型零输出的实测记录与占位符修法）**（2026-09-21 已落，见 P0-07） —— 现状：无；来源：G#11、G§3#21、1
- [x] **G7-30 模型文件/元数据目录由生成器产出（导出 JSDoc 等新鲜度门）** —— **已收口（2026-10-14 第 122 批：形态不同）**：「由真实 boot 导出的目录」是 **`daluo tools`**（`G2-26`）；模型侧目录是**配置驱动 + 探测**。**触发条件**：真出现「文档/目录与实现漂移」⇒ 加**生成器 + 新鲜度门**（照 `check:*` 那套闸的做法）；— 现状：无；来源：F§2I41、1
- [x] **G7-31 成本预算（`maxCost`）：花超就停** —— ✅ **已落（2026-10-13，`c07d67e`，`spec/budget.md` 演进节）**：**第四个预算维度**，四处都接在既有接缝上 —— ① `RunBudget.maxCost` + env `DALUO_SESSION_MAX_COST`（非法值 fail loud）；② `RunInput.pricing` → `request-step` 在**已有**的 `response.usage` 累计点旁加 `budgetState.cost += usageCost(price, request.model)`（同一份真 usage、同一套计价口径）；③ `BudgetStopReason` 增 `'budget-cost'`，判定顺序变 **turns → tokens → cost → time**，`describeBudgetStop` 多报「已花 X <币种>」；④ 接线面 = `sessionBudgetFromEnv` 的入口（CLI run/chat/tui 经 `setupSession`、`daluo mcp`），定价表复用 `pricingFromSettings`（与 `daluo usage` 同一份读取）。⚠️ **硬前置已按设计落**：**设了 `maxCost` 却没有当前模型的定价 ⇒ 装配期 fail loud**（没定价时成本恒 0、`budgetExceeded` 永不命中——正是本仓最忌讳的静默失效）；判据 5 条（含「超限后**不再发下一轮**」的强判据）+ 装配面 1 条。**边界（如实记）**：中途切到无定价的模型 ⇒ 那几轮不计成本（装配期只能校验初始模型）；`server.ts` 只支持 `maxTurns`，本片不动它；`schema.ts`/`runner.ts` 两块点名巨石按闸的正路显式入账。原现状：**无**；来源：`G8-30` 观察半边的**执行半边**（`spec/pricing.md` 的 Out of Scope #2 明写「拦是另一件事」）、上游 claudecode `QueryEngine.ts:146-148,972-1001`（`maxBudgetUsd` → `subtype: 'error_max_budget_usd'` + `total_cost_usd`，**结构化返回不抛错**）
- [x] **G7-32 provider 原始流事件出口（扩展 / 诊断看得到原始 chunk）** —— **已收口（2026-10-14 第 122 批：形态不同）**：流出口是**解析后的增量**（`onModelDelta`）+ `--debug` 四类 + 慢操作探针；**没有**「把 provider 原始帧透给扩展」那一层（原始帧带协议细节，透出去就把兼容层泄漏成契约）。**触发条件**：真出现「要在扩展里看原始帧排障」⇒ 加**只读诊断出口**（并写明它不是契约）；— 现状（2026-10-14 上游复盘**新增**）：**无** —— `rg "onProviderStreamEvent|rawChunk|providerStream" packages/core/src` **零命中**；本仓流式只到 `assistant/delta`（**已解析**的增量），**看不到 provider 原始帧**。**上游证据（pi）**：`packages/ai/src/types.ts:217-223` 的 `onProviderStreamEvent`，**8 个适配器都已接**。**触发条件**：第一次要按 provider 原始帧排障时。；来源：2026-10-14 上游复盘（pi ai）、1
- [x] **G7-33 mid-stream 断连兜底（非流式重发 + 定向丢弃半截消息）** —— **已收口（2026-10-14 第 122 批：形态不同）**：**200 里的错误帧**（`stream-error`）**不重试**（重试无用，已类型化）；**传输层**错误可重试（`network`）；**没有**「流中断 ⇒ 改非流式重发」（会让计费与副作用难说清），也**没有**「定向丢弃半截消息」（半截**日志**由 torn-tail 处理，是另一层）。**触发条件**：真出现「流中断导致整轮白跑」⇒ 先量（中断率与代价）再谈重发；— 现状（2026-10-14 上游复盘**新增**）：**无** —— `spec/llm-errors.md` 边界 3 明文「**不可重试**」（流中途断连只报错），也没有「定向丢弃半截 assistant 消息」的语义。**上游证据（wave-agent）**：断连 ⇒ **非流式重发** + **定向丢弃**半截消息（不是补错误块）。**触发条件**：出现一次真流式断连把整轮白跑时（丢弃必须是**可重放**语义 —— 不能只从内存抹掉）。；**注（2026-10-14 ZCode 首读补证）**：上游把断连恢复做成**日志里的状态机**而不是静默重试 —— `stream_recovery_anchor_created` → `_started` → `_anchor_selected` → `_tail_discarded` → `_retry_started` / `_blocked`（`contracts/src/events/session.events.ts:124-129`，**锚点 + 丢弃尾 + 阻塞**三态可审计）⇒ 本条补一条验收面：「恢复过程本身要能被 `daluo log` 逐条读出」。；来源：2026-10-14 上游复盘（wave-agent）、1
  - **接进既有预算机制，不造第二套**：`spec/budget.md` 已有 `RunBudget{maxTurns,maxTokens,maxDurationMs}` + `budget-guard` step + `BudgetStopReason` + 「优雅停 + 原因写进 `reply` + `RunOutput.stopReason`」四件套。本项加**第四个维度**，四处改动都在既有接缝上：
    1. **限额**：`RunBudget.maxCost?: number`（币种 = `pricing.currency`，**同币种比较**）；env 旋钮 `DALUO_SESSION_MAX_COST`（与 `DALUO_SESSION_MAX_TURNS` 同形，非法值 fail loud）。
    2. **计价来源**：`RunInput.pricing?: PricingTable`（runner 塞进 step ctx）；`request-step` 在**已有**的 `response.usage` 累计点旁加 `budgetState.cost += 一轮费用(price, usage)`——同一份真 usage、同一处累计，不新开估算；**跑过的轮按当时的 model 计价**（用第 1 段落的 `message/assistant.model` 同源的 `request.model`）。
    3. **停因**：`BudgetStopReason` += `'budget-cost'`；`budgetExceeded` 判定顺序 turns → tokens → **cost** → time（**须同步改 `spec/budget.md` 那句「turns → tokens → time」**）；`describeBudgetStop` 报「上限 X / 已花 Y（币种）」。
    4. **接线面（不复制装配）**：`sessionBudgetFromEnv` 的四个消费入口（CLI `run`/`chat`/`tui` 经 `cli-shared.setupSession`、`mcp-agent.ts:131`、`server.ts:1259`）+ 定价表复用 `spec/pricing.md` 决策 5 的 `pricingFromSettings`（与 `daluo usage` **同一份**读取，不另写一份）。
  - ⚠️ **必须 fail loud 的陷阱（本仓最在意的那种静默失效）**：**配了 `maxCost` 却没配 `pricing.models` ⇒ 成本恒为 0 ⇒ 拦截永不触发**，而使用者以为有上限。装配期必须明确拒绝/抛（「设了成本上限但没有定价表」），**不许静默当「没超」**——这与 `sessionBudgetFromEnv` 对非法值 fail loud 是同一条纪律。
  - **不做**：多币种/汇率换算（同 `spec/pricing.md` Out of Scope #1）；按金额分解到成员/子代理（先有主会话口径，再谈分摊）。

- [x] **G7-34 失败时的可诊断上下文 + 统一脱敏口径（request-id / 限流余量 / 脱敏后的头体）** —— **已收口（2026-10-14 第 122 批：半在，**本片补 request-id**）**：HTTP 错误消息带上服务端 **request-id**（`x-request-id`/`request-id`，排障时唯一能对上服务端日志的把手）+ body 截 200 字符（不整段回灌）；**未做**「限流余量」（`x-ratelimit-*` 未读）与「头体的统一脱敏渲染」。判据 +1、**变异真红**。**触发条件**：真出现「排障时缺限流余量」或「要一份可分享的失败快照」⇒ 一起做（脱敏口径照 `env-scrub` 的白名单 + 每条理由）；— 现状（2026-10-14 opencode 深读**新增**）：**无** —— `llm/error-classify.ts:43-55` 的 `LlmHttpError` **只带 `status` + `retryAfterMs`**；`rg -n "redact" packages/core/src/llm/` 与 `rg -n "x-request-id" packages/{core,cli,server}/src` 都**零命中** ⇒ 401/429/5xx 时用户与 `daluo log` 都拿不到 request-id、限流余量、响应头 —— 而这几样是「找上游对账」的唯一凭据（`G7-10` provider-probe 只补 404 人话，不含失败现场）。**上游证据（opencode `llm/src/route/executor.ts`）**：`:35-45` 响应体 **16KB 上限 + `bodyTruncated` 标记**；`:150-165` 结构化 `HttpRequestDetails`/`HttpResponseDetails` + `HttpRateLimitDetails`（**OpenAI 与 Anthropic 两族头名归一**）+ `requestId` 认**六种头**（`x-request-id`/`request-id`/`x-amzn-requestid`/`x-amz-request-id`/`x-goog-request-id`/`cf-ray`）；`:36-56` **一份** `SENSITIVE_NAME_SOURCE` 正则同时管 header 子串、查询键（另加锚定 `^(key|sig)$` 防误伤）与 body 字段名；`:166-200` 脱敏**两遍**（结构式 + **把本次真发过的密文从响应里抠掉**）。**两半必须同落**：只加上下文不加脱敏 = 把 key 写进日志。**消费方**：`daluo log`、`cli/src/errors.ts` 的错误面、`daluo doctor`。；来源：2026-10-14 opencode 深读（route/executor）、1

#### G8 可观测性与调试 —— 29 条

- [x] **G8-01 OpenTelemetry traces/metrics 出口（含会话级 telemetry metadata）** —— **已收口（2026-10-14 第 124 批：排低，不做）**：本仓**没有遥测出口**；而**可观测性已经在事件日志里**（append-only JSONL = 唯一真相，`daluo log`/`/events`/轨迹视图都从它派生）—— 加一套 OTLP 等于**第二个真相源**，要连「两边不一致信谁」一起设计。**触发条件**：真出现「多次 run 的耗时/失败率要按天按模型汇总、而事件日志答不了」⇒ 做**导出**（日志→OTLP，单向、不引第二真相），并同时落 `G8-12` 的默认关闭 + PII 分档；— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：无。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：出现**第一个要接外部可观测性栈的部署**（有 OTLP collector 的现场），或「排障必须跨进程/跨机看一次 run 的时序」的现场；来源：G#38；F§2G32；C§1.9、C§10.21、C§2.9、5
- [x] **G8-02 自研 OTLP + PII 分档 + 增量上报 + sha256 去重（默认关、opt-in）** —— **已收口（2026-10-14 第 124 批：排低，不做）**：同 `G8-01`（OTLP 出口 + PII 分档 + 增量上报 + sha256 去重的**整块**都在遥测那一族里，没有遥测就不存在「上报什么」这一层）。**触发条件**：同 `G8-01`（真做导出时，去重与增量是**导出实现**的细节）；— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：无。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：`G8-01` 落地**之后**，且**上报量**本身成为成本/带宽问题时（增量上报 + 去重才有消费方）；来源：F§2G32、1
- [x] **G8-03 span 层级 run→step→generation→llm→tool + ALS 传播 + GenAI 语义 + CostTracker** —— **已收口（2026-10-14 第 124 批：排低，不做；2026-11-09 补：层级这一半已落地，出口仍不做）**：span 层级（run→step→generation→llm→tool）+ ALS 传播 + GenAI 语义约定是**遥测形态**；本仓的同构面是**事件日志的父子关系**（`subagent/start`/`report`、workflow 的 node 名、request 的 `toolCallId`）。**2026-11-09 纠正**：原文「要『一条 trace 看全』得先有出口（`G8-01`）」把**身份**与**出口**串成了一条依赖——实际是两件事：出口（OTLP）不做，层级照样能从事件流重建。已落 `spec/trace-tree.md`：`buildTraceTree`（纯投影，run → 工具批次/子代理/工作流 → 节点，带状态/时长/**证据分级** `seq|data`）+ 真消费方 `daluo log --tree`；实测 138 会话 / 5206 事件 / 270 run ⇒ `tool/batch` 归属 833/833、跨 run 子代理 0 例 ⇒ **零 schema 改动**即可重建，将来要接 OTel 只写 adapter 消费它。**触发条件**：同 `G8-01`（导出侧）；— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：无。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：`G8-01` 落地时**同批**（span 层级只在「被导出、被人看」时才有价值——2026-11-09 已证伪「被人看也需要出口」：`daluo log --tree` 直接看）；来源：F§2G32、1
- [x] **G8-04 缓存指标观测（命中率、成本、长任务稳定性导向的排查清单）** —— 注（2026-10-14 上游复盘补证）：kimi-code 在 fork 时会**读时比对**首请求前缀并上报（`tools_match` / `system_prompt_match` / `parent_input_tokens` + prefix revision）——**undo 只截尾不算失效，只有 compaction 改前缀才算**（commit `fed19d24f`）。本仓缓存诊断只能事后从 `usage` 重算 ⇒ 若要补，落点 = 缓存诊断出口（`session/cache-observability.ts`），不新开第二份账。 —— **已落（2026-09-21，`610a3bc`）**：`cacheDiagnosticsForEvents` 从事件日志重算稳态缓存命中率（排除首冷、缺账不摊分母、短前缀 <512 不可判）；`daluo usage` 每会话输出诊断行，异常时给三项排查清单（上下文频繁变化 / 提示结构不稳定 / 任务拆得过碎）。判据 +7、变异 3。见 `spec/cache-observability.md`。原述：不确定；来源：A§9.1、A§9.2、2
- [x] **G8-06 指标名 / 阈值 / 采样方式 / 导出格式 / 查看位置** —— **已收口（2026-10-14 第 124 批：排低，不做）**：指标名/阈值/采样/导出格式/查看位置都要先有**指标面**；本仓今天的「看」是 `daluo usage`（token/成本/缓存命中）+ 轨迹视图（事件）。**触发条件**：同 `G8-01`；— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：无（A 记为「可观测性维度最薄的一页」）。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：`G8-01` 落地时**同批**（导出什么指标，由「谁看、看什么」决定）；来源：A§9.1、A§14、0
- [x] **G8-07 环境健康检查命令（rivet doctor / codex doctor / cline doctor）** —— **已落（2026-10-12，`f2e76c1`）**：与 `G8-08` 合成一片 —— 一条 `daluo doctor` 只读命令输出两节。**环境健康**六项（`node` 版本下限 / 配置根 / 会话目录 / 设置 / LLM 凭证 / 沙箱）三态 `ok|warn|fail`，**只有 `fail` 影响退出码**（= `EXIT.error` 1，**不新增码位**；未配凭证、无沙箱是 `warn`），放在**凭证引导之前**（无需凭证）。**零副作用**：路径 getter 加只读档 `{ create: false }` ⇒ 检查命令绝不建目录，存在性判定才如实。判据 +14、变异 12/12 全真红。见 `spec/doctor.md`。原述：不确定；来源：A§9.2；C§2.9；C§7.9、3
- [x] **G8-08 日志落点与日志检视 CLI** —— **已落（2026-10-12，`f2e76c1`）**：**检视**半早由 `G3-10` 落地（`daluo log` 尾部检视，`packages/cli/src/log.ts`）；本片补**落点**半 —— `daluo doctor` 的「日志落点」节逐行给出五种真相 / 状态文件的路径与存在性，并**机械覆盖 `JSONL_LOGS` 注册表的每一种 kind**（双向穷尽：漏一种就红、多一种非注册表也红）。见 `spec/doctor.md`。原述：不确定；来源：A§9.2；E§1.2(diagnostics/log-locations.ts:289)、2
- [x] **G8-09 调试入口（claude --debug、/debug-config、agent/debug-mode、codex debug *）** —— ✅ **已落（2026-10-13，`spec/b1-cli.md` 演进节；三段：`daluo run --debug` + `daluo chat --debug` + `/debug-config`）**：①`run`/`chat` 的 `--debug` —— 复用**既有事件流**（`RunInput.onEvent`，与 `--output-format stream-json` 同一条接缝），只出**模型 / token 计数 / 缓存断裂指纹**（**不出正文**），走 **stderr**（`chat` 另有独立出口 `writeDebug`）；②`/debug-config` —— 把**本会话的生效配置**摊开（模型 / 档位 / 定价「没配要说清后果」/ 预算 / 窗口 / 计划 / 目标 / 项目规范），纯渲染器 `cli/src/debug-config.ts` + 宿主注入（**不进 core 内置集**：那是 Web 面复用的，配置面不同）。判据：纯函数 5+3 条 + `run` 真子进程 1 条 + `chatLoop` 直驱 2 条。**如实记**：`tui` 没有 `--debug`（它有自己的渲染器，且不是上游点名的 debug 入口）；一次**失败尝试**也记在 spec 里（给 `chat` 写真子进程判据跑不通——非 TTY 下不跑回合，那类判据只能是假的）。 —— 现状（2026-10-13 勘察精确化）：**无统一 debug 开关**（真缺口，小），但已有面不少 —— `daluo log`（事件尾部检视）/ `daluo doctor`（环境 + 日志落点）/ `DALUO_INVARIANTS=1`（请求可重建断言）/ `--output-format stream-json`（流 ≡ 日志）/ `prompt/cache-break`（缓存断裂归因）；缺的是**一个统一的 `--debug` 面**（级别 / 脱敏 / 去 stderr 还是落盘 —— 需设计取舍，**不照抄上游形状**）。**半落（2026-10-13，`spec/b1-cli.md` 演进节）**：`daluo run --debug` 已落 —— 复用 `RunInput.onEvent` 这条**既有接缝**（与 `--output-format stream-json` 同一条），把事件流里已有的诊断（**当轮模型 / token 计数 / 缓存断裂指纹**）逐行写 **stderr**；**不出正文**、**缺省关**、stdout 逐字不变；纯格式化器 `cli/src/debug-channel.ts`，判据 5（纯函数）+ 1（真子进程：`[debug]` 只在 stderr + 阴性对照）。**已接 `daluo chat`（2026-10-13 追加；`chatLoop` 直驱判据 + 独立调试出口 `writeDebug` 缺省 stderr）**；**仍未接**：`tui`（有自己的渲染器）与 `/debug-config` 斜杠命令 ⇒ 本条目**保持未勾**、标半落。原述：现状：无；来源：C§1.9、C§2.9、C§6.9、3
- [x] **G8-10 运行时自省 UI（inspector，15.6k 行，预稳定原型）** —— ✅ **已收口（2026-10-13 第 25 批：形态不同、能力在）**：自省面在本仓是 **web UI + `GET /page` 分页 + 轨迹视图**（`packages/server/src/server.ts:3327` 的 `/page`；`packages/server/src/ui/page.js` 的 `mode = 'events' | 'trajectory'` 与 `fetch('/trajectory?session=…')`；契约 `spec/web-transport.md` §6 + `spec/trajectory.md`）。上游那个 15.6k 行「独立 inspector 包」是**它的产物形态**，不是能力判据 —— 现状（2026-10-13 勘察收窄）：**不是同一形态** —— 本仓的自省面是 **web UI + `/page`（只读分页）+ `spec/trajectory.md` 的轨迹视图 + `daluo log --` 一族**；上游那个 15.6k 行的独立 inspector 是**另一个东西**。要判的是「本仓的自省面够不够」，不是照搬。原述： —— 现状：无；来源：F§1.1、F§1.1、1
- [x] **G8-11 包自有的运行时不变量注册表（每包从伴生入口注册；空 checker/只查存在性被判非法）** —— ✅ **已收口（2026-10-13 第 25 批：按关注点注册，非按包）**：本仓的注册表**按关注点**：`IN_PROCESS_STATE`（`packages/core/src/session/in-process-state.ts`，20 条逐条写「为什么不进日志」，守卫 `core/test/session/in-process-state.test.ts` 双向核对）+ 损坏行策略（`core/test/session/corruption-policy.test.ts`）+ 没有第二真相（`core/test/no-second-truth.test.ts`）+ `JSONL_LOGS` 落盘点（`core/test/session/storage/jsonl-logs.test.ts`）+ 旁路写点（`core/test/session/storage/side-channel.test.ts`）；「**空 checker / 只查存在性被判非法**」在本仓的等价物是**每条闸的扫描面下限**（塌陷 ⇒ `exit 2`，不是「通过」：`check-gates` 的 G4、`check-config` 的 200/30、`check-blind-spots` 的 200/20） —— 现状（2026-10-13 勘察收窄）：**本仓的答法是「按关注点 + 可自证」，不是「按包」** —— 五张注册表（`in-process-state` / `corruption-policy` / `WRITE_SITES` / `JSONL_LOGS` / 新增 `config-registry`）各自带**双向穷尽守卫**；「空 checker / 只查存在性非法」的机械版 = 各闸的**受检面下限**（低于下限 `exit 2`，空集上的零违规不算通过）。缺的只是「每包一个伴生入口」那种**形态**。原述： —— 现状：无；来源：F§2G33、F§3#22、2
- [x] **G8-12 遥测默认关闭与隐私档位（PII 分档、企业数据保留控制）** —— **已收口（2026-10-14 第 124 批：不适用，但纪律记下来）**：本仓**没有遥测** ⇒「默认关闭」在**事实上**成立 —— 但那是**偶然**不是设计：真引入遥测时**必须**显式 default-off + PII 分档 + 企业保留控制（那时的判据要先定「什么算 PII、谁能开」）。**触发条件**：同 `G8-01`；— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：无。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：**任何对外上报之前**（这条是前置门：先定 PII 分档与保留策略，再开出口）；来源：F§2G32；C§2.9、2
- [x] **G8-13 评测体系 / 基准脚本（文档层面）** —— **已收口（2026-10-14 第 65 批：由 `G8-16` 的 `spec/eval-harness.md` 覆盖，且已超出「文档层面」）**：本仓现在有**写下来的评测体系**（判据来源 = 盘上的日志；断言八种；覆盖矩阵写明三条用例各钉什么）+ **可重跑的基准脚本**（`npm run eval` / `scripts/run-evals.ts`，含 `--json` 与退出码约定）+ **引数字的纪律**（凡规模/开销类数字必须指得出重跑命令）。原文的缺口是「上游全站无 benchmark 字样、量化声明没配套方法」——那一条在本仓至此不成立。**广度如实划**：多任务集/对比报告归 `G8-15`、对外能力数字归 `G8-14`、标注复用归 `G8-18`。 —— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：无（A 全站无 benchmark 字样，列路线图）。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：出现**第一次「改动前后效果说不清」**的现场（需要一条回归基线），或发布前必须有基线数字时；来源：A§9.3、A§12.4、0
- [x] **G8-14 SWE-bench 评测工具链（脚本/worker 已入库，但无落盘结果）** —— **已收口（2026-10-14 第 124 批：形态不同，骨架已在）**：`spec/eval-harness.md` + `packages/core/test/scripts/eval-harness.test.ts`（**内置用例集真跑会话**：transcript + usage + 落盘文件 + 越界被拒）—— 有「可跑、可断言、会红」的骨架；**没有** SWE-bench 的大语料与容器 worker（语料不进仓、要真跑要下载镜像）。**触发条件**：真需要「与外部榜单可比」⇒ 先定「语料从哪来、跑在哪、结果存哪」；— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：不确定。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：要对外**宣称能力数字**时（内部对比用 `G8-16` 就够，不必上 SWE-bench 全套）；来源：B 主张6(c)、1 **真跑落地（2026-11-11）**：`spec/eval-harness.md` 决策 8 的**第三档**——容器化 benchmark 已实跑并留证。Terminal-Bench 0.2.18 + `terminal-bench-core==0.1.1`（适配器 `.scratch/bench-tb/daluo_agent.py`）：7 条可读 ⇒ **4 解出 / 2 未解**、1 条首次安装失败复跑解出、`fix-git` 镜像 setup 退 128（环境不通不计）；SWE-bench Lite（执行器 `.scratch/bench-swe/run_swe.py`，每实例一个 arm64 `python:3.11-slim`）：5 个实例 ⇒ **3 改对**（flask/pytest/sphinx，F2P 全绿 + P2P 零回归）、2 环境不通。**两处口径别读反**：`csv-to-parquet` 是 `is_resolved=True` 且 `failure_mode=unknown_agent_error`（产物全过、agent 异常，记「改对但有异常」）；超时口径 batch1 360s / batch2 900s 不可混用（同一条前者 parse_error、后者 resolved）。**仍未做**（触发条件已写进 spec）：固定口径 + 每任务重复 ≥3 次才谈通过率；老依赖实例需 py3.9 镜像；对外数字要换不共享本机磁盘的机器。证据已复核：0 处供应商主机名、与网关 IP 无交集、无 `.env`、`tb__*` 镜像与容器 0 残留。
- [x] **G8-15 benchmark 基建（executor/report/task-suite，仅 2 个冒烟任务集）** —— **已收口（2026-10-14 第 124 批：形态不同）**：同 `G8-14`（骨架在、语料与规模不在）。**触发条件**：同 `G8-14`；— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：不确定。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：第 **3** 个任务集出现时（现在是 2 个冒烟集；第 3 个一到，收成基建才划算）；来源：B 主张6(d)、1
- [x] **G8-16 eval harness 跑真实 agent 会话并断言 transcript + usage** —— **已落（2026-10-14，本片：`spec/eval-harness.md`）**：新 `packages/core/src/eval/`（用例 schema（**未知键一律报错**）+ harness：真 runner / 真工具 / 真日志 / 真策略，**模型脚本化**=离线可复现）+ `eval/suites/core` 三条用例（读写闭环 / 一轮批内并行 / 越界不生效）+ `scripts/run-evals.ts`（`npm run eval`，`--json`，退出码 0/1/2）+ `packages/packages/core/test/scripts/eval-harness.test.ts`。断言**全部从盘上的日志与工作目录现算**（`EventLog.restore` + `sumUsage` + `measureSessionTokens`）：工具调用序列（有序子序列）/ 工具结果数 / 末条文本含 / 全文含+全文不含 / 落盘文件 / usage 聚合 / **提示规模上限**（本仓自量，真回归基线：实测 978/1008/1194 token，上界 1500）。**边界如实记**：脚本化 usage 证明的是**管道**不是模型开销；真 provider 数字归 `G8-13`/`G8-14`；多任务集/评分聚合归 `G8-15`；不做标注复用（`G8-18`）与失败样本落盘（`G8-19`）；越界**绝对路径参数**本来就放行（真边界是 OS 沙箱）故不在用例里。判据 12 条、**变异 9/9 真红**。**2026-11-10 补真 provider 模式（`--real`）**：把那个假 `fetch` 换成真 provider、其余一字不改；新增 `断言.命令`（harness 自己跑验命令看退出码 —— 任务自带判据，不发明评分表）+ `预算`（`最多请求` 实时闸 / `最多prompt` 事后闸，真用例必填）+ 三条模式互斥校验；`eval/suites/real/01-sum-empty` 实测 **18 轮 / 15.9 万 prompt token（91% 命中缓存）/ 56 秒**，全绿。判据 19 条、**变异 2/2 真红**（去掉命令断言 ⇒ 1 红；跳过互斥校验 ⇒ 4 红）。**2026-11-10 第二版：真模式改走进程外执行器（`spec/eval-harness.md` 决策 7–9）** —— 进程内 `AgentRunner` 只装用例点名的 6 个工具，而 `daluo run` 装全套 16 个：实测同一任务 **56 秒 / 15.9 万** vs **100.5 秒 / 21.5 万**，**评测评的不是用户摸到的东西**。改成 `scripts/eval/executor.ts`（单方法接口 + `本地执行器` / `SSH执行器` 两个实现，判据永不上远端），真模式 spawn `daluo run`；`最多请求` 从「包 fetch 的实时闸」改成映射产品自己的 `DALUO_SESSION_MAX_TURNS`；退出码不参与判过（只报）。**第一跑就抓到产品缺陷**：`DEFAULT_VERIFY_PATTERNS` 缺 `node --test`（词边界要求 `test` 前是空白，`--test` 前面是 `-`）⇒ 纯 `node:test` 项目永远判 `verification-missing`，模型被提醒两次去换命令、白烧 5 轮 / 9.7 万 token（修后 7 轮 / 12.4 万）。已修 + 判据 + **变异验证**（删模式 ⇒ 只那一条红）。本地与 SSH（线上 0.2.1）两条路各手工跑通一次；`npm test` 里只有脚本模式 + 桩执行器（真跑要钱，桩钉「校验失败时执行器一次都没被调用」——早先塞 `*.invalid` baseUrl 是假绿，真配 key 会真花钱再红）。判据 **21 条**。 —— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：无。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：本仓出现「**必须证明某次改动不劣化**」的连续改动时（= 回归压力真的来了）；来源：H#26、H§2.1#5、1
- [x] **G8-17 把不变量跑成测试（中文测试名即业务规约、纯函数先 TDD、避免 mock）** —— ✅ **已收口（2026-10-13 只读审计第 2 批；见 `TODO-archive/2026-10.md` 的 D-8）**：「把不变量跑成测试」已是既有形态：`request-invariant.test.ts`（可重建断言）、`no-second-truth.test.ts`、`in-process-state`/`corruption-policy`/`WRITE_SITES`/`JSONL_LOGS` 的**双向穷尽守卫**；中文测试名 + 纯函数优先（模块头声明零 I/O 零 Date）也是本仓纪律。 —— 现状：有（浅）D§20 确定性套件强，但多域只有 mock；来源：H#25、H§2.3、1
- [x] **G8-18 标注即测试集（同一批标注既当 few-shot 也当 test case，产出 pass_rate）** —— **已收口（2026-10-14 第 124 批：同 `G4-44` 的第二次记录）**：不做 —— 「标注 → prompt → 回归测试」三合一的产品工作流；本仓已有**可复现的评测骨架**。**触发条件**：真出现「用户愿意手工标几十条来校准」的实例；— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：无。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：`G8-13` 落地之后，且标注量超过手工 case 数时（否则标注集还不如手写用例）；来源：H#10、1
- [x] **G8-19 失败样本落盘（7 文件 + 密钥脱敏；但语料本身不进公开仓）** —— **已收口（2026-10-14 第 124 批：不做）**：失败样本是**用户数据**，而「语料不进公开仓」是既定纪律；本仓的对应物是**会话日志**（用户自己机器上，天然带脱敏口径 `env-scrub`/`memory/scrub`）。**触发条件**：真做评测产品 ⇒ 定「从用户机器收集样本要不要显式同意」（不能默认上传）；— 注（2026-10-13 第 25 批：**归入 Eval 一族，与 `G8-13/14/15/16/18` 同档排低**）**：**脱敏能力在且有两个真消费方** —— `packages/core/src/agent/env-scrub.ts` 的键名分类（KEY/SECRET… 逐条带理由，被 `agent/tools/bash.ts` 的 `scrubbedParentEnv` 消费）+ `packages/core/src/memory/scrub.ts` 的 `scrubMemoryText`（记忆写入前，纯敏感 fail-closed，`memory.ts:372-385`）。但「**7 个失败样本文件 + 语料库**」是**上游 eval 基建的输入形态**（本仓的失败证据 = 事件日志 + 判据/变异记录 + 新落的 `postmortem/`），故与 Eval 一族**同档排低**（`spec/compat-sirius.md:79`），**不勾** —— 现状（2026-10-13 勘察收窄）：**脱敏能力在**（`agent/env-scrub.ts` 的键名分类**逐条带理由**：KEY / SECRET…），但「7 个失败样本文件」是**上游的产物形态**；本仓的失败证据走**事件日志 + 判据/变异记录**（可 `git show` 复核）。要收窄成「失败样本要不要落盘」这个具体问题。原述： —— 现状：无。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：**语料要进仓/进回归集**时（脱敏能力与两个消费方已在；这一步只是「把语料纳入」）；来源：B§3.3；E§1.2(failures/sample.ts)、1
- [x] **G8-20 事故复盘体例（固定结构：Executive summary / Impact / Timeline 带事件日志 seq 证据 / Root cause / Guardrails added / Lessons）** —— 注（2026-10-13 勘察）：**与 `P2-3` 是同一件事**（`spec/agent-parity.md:97` 的 postmortem 体例条目）——同一份实现，只该有一条记录；✅ **已落（2026-10-13，本片：`spec/postmortem.md`）**：新体例（固定六段 Executive summary / Impact / Timeline / Root cause / Guardrails added / Lessons）+ **时间线每条恰带一个可机验证据标记**（`log <path>#<seq>` / `commit <sha>` / `file <path>:<line>` / `证据缺失: <理由>`）+ 归档冻结（原文不改写、证据日志随篇入库）；首篇 `postmortem/0001-compaction-window-zero-writes.md`（2026-09-15 压缩窗口事故：旧缺省 64k ⇒ 触发阈值只 31k ⇒ 200 轮跑满、写文件 0 次），时间线 8 条**全部可机验**；守卫 `scripts/postmortem-corpus.ts` + 判据 `core/test/scripts/postmortems.test.ts` **8 条**；变异 **M1 删段 ⇒ 1 红 / M2 去标记 ⇒ 1 红 / M3 改 hash ⇒ 1 红 / M4 加第二标记 ⇒ 1 红**；体例进 `CLAUDE.md` 提交前清单第 5 条。原述： —— 现状：无；来源：F§2I40、F§3#12、F§4.1、2
- [x] **G8-21 决策记录（Agent Notes）强制 + 归档后冻结** —— ✅ **已收口（2026-10-13 只读审计第 4 批；见 `TODO-archive/2026-10.md` 的 G）**：**决策记录**落在 `spec/`（每片决策都进对应 spec 的「决策 N」节）+ 路线图；**归档后冻结**有**明文纪律** —— `TODO-archive/2026-09.md:13` 写着「本文件仍逐字保留那一节原文（**归档不做改写**）」。⇒ 机制在，缺的只是上游那种「Agent Notes 目录」的**形态**。 —— 现状：无；来源：F§2I40、1
- [x] **G8-22 已知问题集中索引（天枢与 sirius 都缺：CHANGELOG 无 Known Issues，事故散在注释里）** —— ✅ **已收口（2026-10-13 只读审计；见 `TODO-archive/2026-10.md`）**：由 `TODO.md` 本身覆盖：它就是「已知问题集中索引」（2026-09-23 还专门重排成「只放活跃项」），并配 `TODO-archive/2026-09.md` + `TODO-archive/completed-index.md` 两份索引。 —— 现状：有（浅）D 有 TODO.md 账本（4748 行 / 27 未勾）；来源：E§4.4、2
- [x] **G8-23 「折叠只有一处真相」（前端不重复实现 fold，防抖重拉 snapshot）** —— ✅ **已收口（2026-10-13 第 25 批）**：① 前端**没有**第二份 fold（实测 `packages/server/src/ui/page.js` 里 `foldEvent|foldSession|fold(` 命中 **0**；`foldSession` 只有 core 一份，UI 消费 `/page` 的事件自行渲染视图）；② ⚠️ **本条的旧注记（「`renderSession` 零生产调用点 ⇒ 接上或删掉」）是错的，已更正** —— `spec/session-replay.md` 决策 2 与边界（`:75`/`:144`）**明写**它是**规范转写 / 验证面**，且**有意不做** `daluo log --replay` 之类的产品出口；消费方就是**验收套件**（`replay.test.ts` 的「重放 ≡ 磁盘」对账）。⇒ 两半都成立，无需改动 —— 现状（2026-10-13 勘察，**含一条新发现**）：① 前端**没有**第二份 fold —— `foldSession` 是 core 的单一实现，UI 消费 `/page`（事件）自行渲染视图；② **但**「规范渲染唯一处」`renderSession`（`core/session/replay.ts:66`）**没有任何生产调用点**（只有 `replay.test.ts` 在用）⇒ 要么把某个消费方接上它、要么删掉，**这是本轮新发现的独立小缺口**。原述： —— 现状：有（浅）D web server 只请求/响应，无推送通道；来源：I#38、1
- [x] **G8-24 记录器绝不抛（旁路日志失败降级 warn）** —— ✅ **已落（2026-10-10，`eb445d3`，`spec/side-channel-fail-safe.md`）**：与 `G3-32` **同一件事**（同来源 `I#30`）⇒ **只造一份实现、两条一起勾**（漏勾 = 假待做）。旁路写失败从「非 `ENOENT` 一律 `throw`（真会打崩 `EventLog.restore`）」改成经 `safeSideChannel('repair-ledger', …)` **降级 + 出声、绝不抛**；工具结果溢出产物的两处落盘 + 产物根 `mkdir` 同样改成降级**且出声**（此前是「兜底对了、但一声不响」）。判据 17 条、变异 10/10 真红。见 `spec/side-channel-fail-safe.md`（决策 1 / 2）。原述：不确定；来源：I#30、1
- [x] **G8-25 崩溃安全 JSONL 的可观测性（notes/repaired 标志如实披露修复动作）** —— **已落（2026-10-09，`aabd254`）**：修复动作**第一次留下可查的账** —— 旁路账本 `<sessionFile>.repairs`（append-only JSONL；形状对齐既成先例 `${logFile}.writer`、后缀**不落 `.jsonl`** ⇒ 6 处会话枚举零影响）+ 读侧原语 `readRepairs`（ENOENT ⇒ `[]`、坏行 **fail loud**）；**只在真发生物理修复时写**（截前/截后 size 相等 ⇒ 不写账，干净文件零痕迹）；消费方 **`daluo log --repairs`**（空账明说「无修复记录」、账本损坏 ⇒ 退出码 4）+ server 会话列表 **`repaired: true`**（与 archived/waiting/running/labels 同档；账本损坏 ⇒ **降级只丢这一个字段**、列表仍 200）；**读侧不因它变成写侧**（账只由 `EventLog.restore` 的截断分支写，调用点唯一 ⇒ 43 处 restore 一处修、全局有账）。判据 13 条（先红 8）、变异 20/20 真红；**零位移**。**部分同源 `G3-30`**（其第三条）。见 `spec/repair-observability.md`。原述：有（浅）D§19 torn tail 只容忍末行；来源：I#28、I§4#3、1
- [x] **G8-26 会话日志导出（log export）与用量聚合** —— ✅ **已落（2026-10-13，`e2f7877`，`spec/session-export.md` 演进节）**：**导出**半边补上 CLI 真消费方 `daluo log [<会话文件>] --export` —— **字节原样回吐**（与 HTTP `GET /sessions/export` 同一语义：`readFile` → **独立字节口** `io.outBytes`，不补换行 / 不转码；任何「读进来再序列化」都会丢首行格式头 / 字段序 / 转义形式，`Buffer.equals` 判据当场抓住）；导出档 stdout **只许有字节**（表头 / 尾行渲染 / 提示一律不混入；无会话时走 stderr + 退出码 42）；`--repairs` / `--export` / `--lines` 三者互斥；复用既有会话名解析门与「缺省取最近会话」；`run.ts` **零位移**（仍 369 行、7 处行号引用未动），`log.ts` 位移的那条引用（`spec/side-channel-fail-safe.md` 的 `log.ts:164`）**已同步更正为 `:174`**；判据 5 条（`packages/cli/test/log-export.test.ts`）。⚠️ **聚合半边经复核早已落地**：`daluo usage` 无参即列全会话并打 `合计：…` 行（`usageForDir` + `renderUsage`）—— 本片未改；上游的**成本/定价聚合**按 `spec/budget.md`、`spec/token-meter.md` 的既有裁定**不做**（无定价表）。原述：无；来源：F§1.1；E§1.2、2
- [x] **G8-27 假绿风险（快照套件证明的是回归的确定性回放，而不是成功行为）** —— ✅ **已收口（2026-10-13 第 25 批：同族三条都已落地）**：① **假绿检测** = `G5-48`（已落）；② **「闸要能自证会红」** = `G10-13`（`check:gates` 逐闸真跑红，现 8 条）；③ **「冒烟不能当闸」+ 平台/凭证盲区登记** = `G10-20`/`G10-19`（`spec/test-blind-spots.md`：`check` 链里出现 `smoke` ⇒ 红；条件跳过点双向穷尽）。本条剩下的「快照套件证明的是确定性回放、不是成功行为」这一性质，已由 `spec/session-replay.md` 的边界明文承认（`renderSession` 是规范转写，不是成功率证据） —— 注（2026-10-13 勘察）：**同族有三条记录** —— 本条的「冒烟不能当闸」= `G10-20` 的口径；「假绿」的实现 = `G5-48`（已落）；「闸要能自证」= `G10-13`。保持未勾（冒烟与平台盲区确实还在），但别再各写一遍。原述： —— 现状：有（浅）D§20 冒烟不稳定、被承认不能当闸；来源：F§4.1(事故0002)、F§4.4#1、2
- [x] **G8-28 客户端「拉完了但没有会话」与「还在拉」的区分（连转圈都是假的）** —— ✅ **已落（2026-10-13，`spec/web-ui.md` 演进节）**：侧栏加载从**空白**（"还在拉"与"卡住了"分不开）改成**三态分明** —— ① 拉取**之前**画「正在加载会话…」；② 补 `.catch`：失败画**原因 + 重试**（没有出口的加载态会**变成假话**：永远停在"正在加载"）；③ 拉完且真没有 = 如实空态「还没有会话——在下面提问就会创建第一个」。判据 1 条（**含顺序断言**：加载态必须在 `fetch` 之前）+ `page.js` 点名巨石 +14 行已按闸的正路入账。**边界**：只做"可区分 + 不撒谎"，不加骨架屏/动画。 —— 现状（2026-10-13 勘察，**本批不判**）：侧栏确有**空态文案**（「这个工作区还没有会话——在下面提问就会创建第一个」），但「fetch 还没回来时会不会先把空态画出来」（= 本条要修的「连转圈都是假的」）需要细读加载时序或真跑一次才敢下结论。**不猜**。原述： —— 现状：无；来源：I§4#15、1
- [x] **G8-29 引擎侧 trace 与推理追踪（rollout-trace）** —— ✅ **已收口（2026-10-13 第 25 批：推理追踪在，缺的是上游那个独立包）**：思维链**已落日志**（`message/assistant` 的 reasoning 内容块，`spec/llm-transport.md` 演进 3）+ 流式 `assistant/delta` + `spec/trajectory.md`（`session/trajectory.ts` 的派生投影，UI 有 `mode = 'trajectory'` 视图）。上游 codex 的 `rollout-trace`（13k 行**独立包**）是**它的打包形态**；本仓的引擎侧 trace 就是**事件日志本身**（引擎写、只读重放） —— 现状（2026-10-13 勘察收窄）：**推理追踪已有底子** —— 思维链**已落日志**（`message/assistant` 的 reasoning 内容块，`spec/llm-transport.md` 演进3）+ 流式 `assistant/delta` + `spec/trajectory.md` 的轨迹视图；缺的是 codex 那种**独立 `rollout-trace` 包**（13k 行）的形态。原述： —— 现状：无；来源：G§1.2、1
- [x] **G8-30 模型身份进日志 → 定价表配置 → 跨会话成本聚合（`G8-26` 拆出的成本半边）** —— ✅ **已落（2026-10-13，三段齐：`c42e8cd` 第 1 段 + `e9919b6` 第 2+3 段）**：`message/assistant.model`（模型身份进日志）+ `pricing.models` / `pricing.currency` 用户配置 + `daluo usage` 成本列与**跨会话费用合计**；`spec/session-model.md` 演进节 + **新 `spec/pricing.md`**。原现状：**无，且有前置缺口**；来源：2026-10-13 `G8-26` 复核拆分、E§1.2（sirius `cache/usage-aggregator.ts:239/372`「跨会话用量/成本聚合 + 定价解析」）、`spec/budget.md:151`
  - **勘察结论（2026-10-13，动手前实测）**：成本**不能直接算** —— 日志里没有「这一轮用的是哪个模型」。`message/assistant` 只带 `usage`（`schema.ts:122`）；模型身份只有 `session/model-changed` 一条路（`schema.ts:677`），而它**只在用户显式切模型时写**（全仓唯一写入点 `server.ts:1868`）；缺省模型是配置默认、**不进日志**（`fold.ts:146` 明写「缺省 undefined = 用配置默认」；`tool-loop.test.ts:133` 钉的真日志类型序列里也没有它）。⇒ 从没切过模型的会话（绝大多数）**推不出单价**，硬算就是把费用记到错的模型头上。schema 注释（`schema.ts:671-672`）自己写着要能审计「这条回答是哪个模型产的」——**意图在，落法只覆盖了切换场景**。
  - **依赖顺序（三段，前段是后段的前置；第 1 段本身是独立的观测缺口）**：
    1. ✅ **模型身份进日志（已落，2026-10-13，`c42e8cd`；`spec/session-model.md` 演进节）**：`message/assistant` 加**可选** `model`（非空）= **这一轮 request 实际用的模型**（工具轮与收尾轮都盖；可选 ⇒ 既有事件零迁移、旧日志照读；**纯描述**：不参与 fold、不进回传）。⚠️ **落法与原计划不同（如实记，勘察后否决了自己的首选）**：原拟「会话开始时写一条 `session/model-changed`」（最省、零 schema 变更），但它会让 `fold` 把会话模型**钉死**（今天没切过模型的会话是每次跟随配置默认）——**那是行为变更，不该由一片观测能力带进来**；改用 `message/assistant.model`：精确到轮、含 `before/request` 决策点改写、且零语义变更。判据 4 条（`assistant-model.test.ts`，含「该字段不进回传」与「未知键不得被静默 strip」两条守卫）。**留痕**：`schema.ts` 是点名巨石，+7 行已按闸的正路在 `scripts/source-budget.json` 显式入账。
    2. ✅ **定价表配置（已落，2026-10-13，`e9919b6`）**：来源 = **用户配置**（不是内置表）——依据 `spec/budget.md:151` 的既有裁定；落点 `<configHome>/settings.json` 的 `pricing.models` + `pricing.currency`（`settings.ts`：点分命名空间、未知键保真、损坏当空）。单位 = per-million token；`cachedPromptPerMillion` 可选（**缺省 = 输入同价**，不假设折扣）；坏值 **fail loud**（`pricingTableFrom` 抛）——静默吞一个 typo 会让成本算错得无声无息。
    3. ✅ **成本聚合（已落，2026-10-13，`e9919b6`，`spec/pricing.md`）**：`daluo usage`（含无参目录档）**配了定价才**多出 `费用 … USD（逐模型） · 未定价 N 轮（型号…）` 与**跨会话费用合计**；**没配 ⇒ 整块不出现**（不是显示 0）；**无定价的模型如实单列、不进合计**（与 `G8-04`「缺账不当 0」同一条纪律）。口径：缓存命中是 prompt 子集（命中价 / 其余输入价）、`reasoningTokens` 已含在 completion 里**不重复计价**；模型归属 = `event.model` 优先 → 回落 `session/model-changed` → 未知身份档。配置坏 ⇒ stderr 出声 + **跳过成本**（只读命令不阻断）。真跑：临时 `XDG_CONFIG_HOME` 配好 ⇒ 真出 `费用 1.64 USD`；换空配置根 ⇒ 0 处「费用」。判据：core 8 条 + CLI 4 条。
  - **不做**：内置定价表（价格随 provider / 地区 / 折扣变，内置即过期）；货币换算（配置声明什么就报什么）。

- [x] **G8-33 工具批边界与排期落日志（结构信息档）** —— ✅ **已落（2026-10-14，`tool/batch` 事件 + `spec/parallel-tools.md` 演进）：** **无** —— `tool/result` 之外没有批 / 排期事件 ⇒ **并发分组事后不可复原**（`append` 是执行完串行落盘，`packages/core/src/agent/tool-dispatch.ts` 的 `mapWithConcurrency` 分组只活在内存）；`rg -n "batch" packages/core/src/session/event/schema.ts` **零命中**。**上游证据（ZCode）**：`contracts/src/events/session.events.ts:152-157` —— 三件事**分档**落盘：`tool_call_scheduled`（排期先于开始）/ `tool_batch_complete`（批的 toolCallIds + successCount + errorCount）/ `microcompact_boundary`；同时把**高频直播类**（插件 UI 资源变化）明确标「只进 live 投影、`seq 0`、不落盘、不进冷恢复」。⇒ 本仓只需**第一档**（批边界：低基数、可回放、UI 与 `daluo log` 都能用）；**进度回调有意不入日志**（`tool-dispatch.ts:342/373/381`，进度的「原则①」）保持不动。；来源：2026-10-14 ZCode 首读、1

- [x] **G8-31 同步热路径的慢操作探针（阈值 + 归因到调用点 + 默认零开销）** —— ✅ **已落（2026-10-14，`spec/perf-probe.md`）：** 全仓零命中（`rg "slowOperation|SLOW_OPERATION"` 无输出）；会话一大，`JSON.stringify(历史)` / 深拷贝 / 同步写盘会把主线程卡住数秒，而 `agent/stall-watchdog.ts` 只能报「**停顿**」、**点不出是谁**。**上游证据（claudecode）**：`utils/slowOperations.ts:22-40`（阈值 env > dev 20ms > ant 300ms > 其余 `Infinity` = **默认不测**）+ `:110-141`（`using _ = slowLogging\`...\``，`Symbol.dispose` 结算；**只在真慢时**才构描述、才读 `.stack`；`isLogging` **重入守卫**防「日志慢 ⇒ 写日志 ⇒ 再测」自激）+ `:52-66`（取第一帧非本文件的调用者 ⇒ 报警指向真凶）。**落法**：`packages/core` 出 `slow.ts`（包装 `JSON.stringify` / 深冷冻 / `writeFileSync`），阈值进 `scripts/config-registry.ts` 登记，**默认 `Infinity`**（不测 = 不花钱），`--debug` 一类开；产物进 `cli/debug-channel.ts`，**不改会话日志**。；来源：2026-10-14 claudecode 深读（slowOperations）、1

- [x] **G8-32 派生物的保留期与让路式后台清理** —— ✅ **已落（2026-10-14，`spec/session-gc.md`）：** `.daluo/` 下 `sessions/`、`tool-results/`（溢出产物）、`snapshots/shadow.git`、`worktrees/` **都没有保留期**（`TODO.md` 对 `retention|cleanupPeriod|保留期` 零命中）⇒ 长期使用后目录无界长。**上游证据（claudecode）**：`utils/cleanup.ts:27`（`DEFAULT_CLEANUP_PERIOD_DAYS=30`，可被 `settings.cleanupPeriodDays` 覆盖）+ `utils/backgroundHousekeeping.ts:26-40`（**24h 周期、启动后 10min 才动、用户一分钟内操作过就让路**；清 messages / tool-results / image caches / pastes / **陈旧子代理 worktree** / 旧版本）。**边界（先定，否则不许动手）**：**会话日志是唯一真相 ⇒ 默认不删** —— 第一片只做「**派生物**」（溢出件、非当前项目的陈旧 worktree、索引缓存），且**只清有明确重建路径的**；真要删会话日志必须**显式配置 + 明示**。；来源：2026-10-14 claudecode 深读（cleanup / backgroundHousekeeping）、1

#### G9 产品壳与集成（TUI / 桌面 / IDE / 非交互 / CI / SDK / hooks） —— 55 条

- [x] **G9-01 非交互 / 脚本入口（-p、exec、run、-x、--message）** —— **已收口（2026-10-14 第 123 批：已在，入口名不同）**：`daluo run`（一次性、**非交互是缺省**）+ `daluo chat`（交互）+ `--output-format text|json|stream-json` 结构化档；**没有** `-p`/`-x`/`--message` 这些上游别名（多一个别名就多一条「它和谁等价」的说明）。判据：`cli/test/run-args.test.ts` + `structured-output-e2e.test.ts`；— 现状：不确定；来源：C§10.6；A§2.3、9
- [x] **G9-02 结构化输出（JSON / NDJSON 逐行事件流）** —— ✅ **已落（2026-09-29，`676238d`，`spec/cli-structured-output.md`）**；⚠️ 勘察实测原状**并非「不确定」而是「无」**（全仓 `--output-format` **0 命中**；`run.ts` 把回复与 `日志: <路径>` 两行都写 stdout，机器没法稳定解析）。上游取源 = Claude Code 三档 `text|json|stream-json`（`.scratch/agent-gap-research/C-competitors.md:70`）+ Gemini 的 `json` 单对象与 JSONL 事件类型（`:420` / `:421`）+ **失败承诺**「非零码 + 错误写 stderr + 不发出任何格式良好的 JSON」（`:952`，仅 Cursor 明确承诺）。落地 = `--output-format` 三档：`text`（缺省，**行为逐字不变**，`--stream` 增量仍走 stdout）/ `json`（stdout 恰好一个 `result`）/ `stream-json`（NDJSON 事件行 + 末尾一行 `result`）；**结构化两档把 `日志:` 与模型增量都改走 stderr** ⇒ stdout 只有机器可读的 JSON。`result` 字段 snake_case（`type` / `subtype` / `is_error` / `session_id` / `log_file` / `result` / `turns?` / `duration_ms` / `usage?` / `stop_reason?`），`is_error` 与退出码**同源**（唯一算成功的档是 `plan-submitted`）。**「流 ≡ 日志」**：事件行复用存储层的 `serializeEvent` ⇒ 与日志那一行**逐字相同**（含 `$sha256` 校验和；唯一例外是日志首行的格式版本头 `{"$daluoFormat":1}`，它不是事件）；接缝 = `EventLog.onAppend`（挂在 **`append()` 这唯一落盘咽喉**）→ `RunInput.onEvent` → 写行，只流**本次进程新写入**的事件。**破坏性变更（唯一一处，干净）**：`RunOutput.sessionId` **必填**（`--resume` 时「入参 id」≠「日志里的历史 id」，做成可选就得在 CLI 写 `?? <新 id>` 兜底 = 静默用错 id）——代价落在 6 个测试替身共 **31 处**；`api-surface.json` **未变**（355 导出）。判据 **24 条**（`output.test.ts` 11 + 真子进程 e2e 9 + `event-log.test.ts` 新增 4）、变异 **9 条全真红**（含一条如实记：`--stream` 增量无换行 ⇒ 首版只「崩出来的红」不算数，补 `stdout.startsWith('{')` 后才真打到）。来源：C§10.7、C§2.8、C§5.8、C§6.8、7
- [x] **G9-03 退出码规范（含把输入错误 42 与轮数超限 53 单列）** —— ✅ **已落（2026-09-29，`1211397`，`spec/b1-cli.md` §演进）**；⚠️ 勘察实测原状**并非「不确定」而是「有（浅）」**：本仓早有 `packages/cli/src/errors.ts` 的 `classifyCliError`（config 3 / corrupt 4 / interrupted 130 / 网络·超时·限流·鉴权·未知 1）与 `STOP_REASON_EXIT_CODES`（`Record<RunStopReason, number>` 穷尽类型闸），缺的只是上游把**「输入错误」与「超轮数」单列**这两档。上游取源 = gemini-cli headless（`.scratch/agent-gap-research/C-competitors.md:422`，出处 `docs/cli/headless.md`）：`0` 成功 / `1` 一般错误或 API 失败 / **`42` 输入错误（无效 prompt 或参数）** / **`53` 超出轮数限制**。落地：码值收敛成**一张表** —— 新增 `packages/cli/src/exit-codes.ts` 的 `EXIT`（`ok` 0 / `error` 1 / `config` 3 / `corrupt` 4 / `input` 42 / `turnLimit` 53 / `interrupted` 130，`as const`），`errors.ts`（含 `STOP_REASON_EXIT_CODES`）与八个子命令模块（`run`/`auth`/`memory-grants`/`queue`/`rewind`/`session`/`workspace`/`worktree`）一律改引用常量、不再散落字面量。**破坏性变更（干净、不留兼容层）**：输入错误 **`2` → `42`**（顶层 usage 与各子命令用法错一并改；55 处源码字面量 + 41 条测试断言 + 5 处源码注释里的「exit 2」）；`budget-turns` **`1` → `53`**；其余档值不变。**边界如实记**：不是所有 `2` 都是本仓 CLI 退出码 —— `spec/bash-background.md:46`（bash 被调命令的码）、`spec/sandbox.md:587` / `spec/completeness-gate.md:119` / `spec/tech-stack.md:45` / `spec/web-ui.md:2415`（打包/闸脚本自身的码）**都不是**，一个没动；`packages/cli/src/tui/keys.ts:16` 的 `return 2` 是 **UTF-8 字节长度**，不动。**零位移**：`spec/llm-errors.md:16` 按行号引用 `spec/b1-cli.md:42-46` ⇒ 该 9 行逐字未变（自证）。判据 `exit-codes.test.ts` 4 条（**字面量**逐值钉，改值当场红）+ `errors.test.ts`（轮数耗尽单独成 53 + 其余 8 档 → 1）+ `exit-code-e2e.test.ts` 7 条（真子进程：轮次预算 → **53**、未知命令 → **42**、缺 prompt → **42**）；变异 **19 条全真红**（kill matrix 实测核对：锚点唯一 + 退出码非 0 + 目标测试跑过 + `AssertionError` + 目标串命中）。来源：C§5.8、C§5.10#4、C§11.6、C§4.8、3
- [x] **G9-04 非交互下的程序化凭据（API key 环境变量；主动拒绝短命 session token）** —— **已收口（2026-10-14 第 123 批：已在，形态不同）**：凭据链 = **`process.env` > 用户配置 > 项目 `.env`**，`DALUO_LLM_API_KEY` 是程序化入口；上游那个「短命 session token」在本仓是**网页侧**的 `launchToken`（与 LLM 凭据两套、互不相干）⇒ 不存在「拿会话令牌冒充 API key」的混用；— 现状：不确定；来源：C§10.8、C§9.8、C§11.6、2
- [x] **G9-05 CI 集成与 GitHub Actions 专门文档** —— **已收口（2026-10-14 第 123 批：不做）**：`.github/` 已于 2026-11-10 整目录删除（唯一剩的 `pages.yml` 在私有仓库 + 免费 plan 下必然 422，从未成功跑过），**CI 更早就按用户决定撤销**（`spec/product-v1.md` 记过）；专门文档要配一套**真跑过**的流水线，否则就是「文档里有的流程没人跑」。**触发条件**：真恢复 CI（或用户要可复制的流水线模板）⇒ 先跑通最小流水线再写文档；— 现状：不确定；来源：C§6.8、C§7.8、C§1.8、3
- [x] **G9-06 非交互 NDJSON 的输出卫生守卫（包住 stdout，非 JSON 行分流 stderr 并打标记）** —— ✅ **已落（2026-10-08，`9173287`，`spec/cli-stdout-guard.md`）**；⚠️ 勘察实测原状**确为「无」**（全仓 `ndjson`/`NDJSON` **0 命中**；`core`/`server` 里 `console.log` 也 **0 命中** ⇒ 脏行只可能来自外部依赖，正是上游动机）。上游取源 = Codex 的「让 SDK 客户端的逐行解析永不被依赖库的日志打断」（`.scratch/agent-gap-research/G-cc-codex-opencode.md:172`；做法在同文件 `:152`：**包 `process.stdout.write`，非 JSON 行分流 stderr 并打 `[stdout-guard]`**）。落地 = 新模块 `packages/cli/src/stdout-guard.ts` 包住 `process.stdout.write`：按 `\n` 缓冲、逐行判定，**JSON 对象**（`typeof v === 'object' && v !== null && 非数组`）**逐字透传**，其余改道 stderr 并在行首打 `[stdout-guard]`；`flush` 幂等、`restore` 链式还原。`run.ts` 在**结构化两档装上**、`finally` 卸载（`text` 档不装 ⇒ 人读输出逐字不变）。**比上游严一格**：出处只要求「能 `JSON.parse`」（那样裸 `42` / `"hi"` / `[1,2]` 也算合法），本仓的两条合法行（事件对象 / `result` 对象）**只可能是对象** ⇒ 收成「对象且非数组」。判据 **11 条**（`stdout-guard.test.ts` 8 单测 + `stdout-guard-e2e.test.ts` 3 真子进程，含 `text` 档**阴性对照**证明「拦住了」而非「本来就没有那行」）、变异 **10 条全真红**（0 号基线自检先绿）。消费方是真的：用 `NODE_OPTIONS=--require` 预载的噪声 fixture 扮演外部依赖库。来源：G#35、G§3#8、2
- [x] **G9-07 插件加载与回合启动的竞态开关（默认 10s、上限 300、0 关闭）** —— **已收口（2026-10-14 第 123 批：**真改动**）**：`fiber.await()` 会一直等下去 ⇒ 插件卡住**会话就永远停在「正在装载」**。落法 = `loadPlugins` 加 `deadlineMs`（到时该条标 `failed` 并写明「加载超时（N ms）」，其余照常；装完仍一次性抛 `PluginLoadError`）+ 产品入口 `DALUO_PLUGIN_LOAD_TIMEOUT_MS`（缺省 **10s**、上限 **300s**、`0` 关闭、**坏值 fail loud**）+ 旋钮登记。判据 +2、**变异 3/3 真红**（不设超时/超时不点名/坏值不抛）。**边界如实记**：超时后那个 fiber 可能仍在后台落定，其错误被吞（已报过一次超时）；— 现状：无；来源：C§9.8、C§9.10#5、C§11.6、1
- [x] **G9-08 重定向 stdout 即自动进入非交互模式** —— **已收口（2026-10-14 第 123 批：形态不同）**：由**命令**决定形态（`run` 非交互、`chat`/`tui` 交互），**不按「stdout 是不是 TTY」猜** —— 猜错两个方向都糟（管道里冒交互 UI / 终端里少画界面）。判据：`cli/test/stdout-guard.test.ts`；— 现状：无；来源：C§9.8、C§11.6、1
- [x] **G9-09 失败时不输出格式良好 JSON 的明确承诺** —— **已收口（2026-10-14 第 123 批：已在，有判据）**：`--output-format json` 下**失败不留半成品** —— 缺凭证 ⇒ `exit 3` 且 **stdout 一个字节都没有**；轮数超限 ⇒ 仍给一个 `result`（`is_error=true` + `stop_reason`）且退出码非 0。承诺原文在 `spec/cli-structured-output.md`；— 现状：无；来源：C§6.8、C§11.6、1
- [x] **G9-10 HTTP API 作为主集成面（serve + 认证 + 事件流端点组）** —— ✅ **已落（2026-10-08，`3b47caf`，收口片）**；⚠️ 勘察实测与立项记账（「有（浅）……SSE/WS 明确 Out of Scope」）**不符**：serve（`spec/web-transport.md`，含 §8 对外模式）、认证（`spec/auth-principal.md` R5 身份 + R6 cookie/Bearer 双通道可插拔 verifier）、SSE 事件流（`web-transport.md` §5 `GET /events`，先按 seq 重放再跟随追加）、类型化错误语义（`error-codes.ts`）**都已落地且有判据** ⇒ 本轮**不新增能力**，只把事实收拢成契约、补一条此前**无判据**的性质、并把陈旧记账一次校正干净。落地 = 新增 `packages/server/test/integration-surface.test.ts`（7 条，**真 server + 真 Bearer**）：`/sessions` 200 拿真数据；Bearer 与 cookie 两通道**同源**（同一会话身份 `toEqual`）；无认证 / 无效凭据 ⇒ **401 带 `code`** 且文案**指路 Bearer**；`/health` 为 `public` 免认证；缺参 ⇒ **400 + code**；Bearer 订阅 `/events` 建成 SSE 流。此前「Bearer 认」只由 miss 分支（有效 Bearer + 未知路径 ⇒ 404）与声明式假路由（`auth.test.ts` 的 `/only-bearer`）覆盖，**没有一条让 Bearer 走通一条真业务端点拿到真数据** —— 而那正是完成判据「能被脚本 / CI / IDE / SDK 稳定消费」的直接证据。`routes.test.ts` 补结构闸「端点表 `public` **恰好两条**」（原判据只证「那两条是 public」，不证「没有第三条」）。spec：`b3-server.md` 新增「演进（2026-10-08）：作为主集成面」节 —— 立成事实 = 档位分布 **65 `auth:'any'` + 2 `auth:'public'`**、两通道**同口径**（未知路径都回 404、无效凭据一律 401）、401 响应体**自带 Bearer 指路**、集成方最小闭环（`daluo serve` + 一条 curl）。陈旧记账校正（实测）：`b3-server.md:44`/`:48` 与 `web-transport.md:377` 的「**SSE 仍 Out of Scope**」**已过期**（SSE 已落；WebSocket 仍 Out of Scope，全仓 0 命中）；`server.ts`/`static.ts`/`server.test.ts` 三处「**58 条端点**」→ **65**（表项 67 − 2 public）；`D§18.1`「路由表迁移未完成、表尾仍有 if 链」**已归零**（`routes.test.ts` 断言顶层派发分支数 = 0）。判据 **18 条**（`integration-surface` 7 + `routes` 11）、变异 **8 条全真红**（0 号基线自检先绿）—— ⚠️ **本片无「先红」**（被钉的性质立项时已成立 ⇒ 判据一写就绿），**红由变异证**。**零位移自证**：`b3-server.md:25`（被 3 处按行号引用）与 `web-transport.md:377`（行数 378 不变）**行号一字未动**。来源：C§3.8、C§11.6、1
- [x] **G9-11 底层双向 JSON-RPC 控制面（把 agent 当长驻子进程驱动）** —— **已收口（2026-10-14 第 123 批：已在，形态不同）**：`daluo mcp` 把 agent **作为 MCP server** 暴露（stdio 上的**双向 JSON-RPC**，`run_agent` 等工具）⇒「别的程序把 agent 当子进程驱动」已成立，且走**生态标准协议**而不是自定义 JSON-RPC。判据：MCP server 侧 E2E（`--all-tools` 真跑一次会话）；— 现状：无；来源：C§4.8、C§11.6、1
- [x] **G9-12 IDE 契约层（app-server / ACP / bridge，含协议 crate 与生成式客户端）** —— **已收口（2026-10-14 第 124 批：故意降级 P1）**：本仓集成面是 **CLI + HTTP/SSE + MCP**（`G9-11` 已把 agent 当 MCP server 暴露）—— 接 IDE 用 MCP 就够，不需要再造协议 + 生成式客户端。**触发条件**：真出现「IDE 需要 MCP 表达不了的能力（细粒度 diff 应用、光标上下文）」⇒ 先看 MCP 扩展点，再谈新协议；— 现状：无（故意降级 P1：属集成形态而非正确性）；来源：G#37；F§2H37、5
- [x] **G9-13 IDE 插件本体（VS Code / JetBrains / Cursor / 专用插件）** —— **已收口（2026-10-14 第 124 批：故意降级 P1）**：同 `G9-12`（协议面先行，插件是它的消费者）。**触发条件**：同上；— 现状：无（同上，降级 P1；天枢自身也「尚未上架插件市场」）；**注（2026-10-14 sirius/vega 深读补证 —— 写路径要 seq 协商）**：sirius 的 `fence`（写路径回 seq 差量）把「本地投影过期」从**竞态**变成**可判定** —— 持本地投影的客户端（IDE 插件）写之前要先协商 seq；本仓**读侧**已有等价物（`since` 重放 + 跟随），缺的是**写侧**这一半。；来源：C§7.7、C§6.?；A§7.2、A§10.2、5 —— 注（2026-10-14 上游复盘补证）：wave-agent 的宿主集成走 **stdio JSON-RPC**，其契约面含**多会话路由 / 通知面 / daemon 重连**三件 ⇒ 本条（IDE 插件本体）的**前置**应先把「宿主 ↔ agent 的 JSON-RPC 契约」定下来（本仓已有 `@daluo/protocol` 的分帧与客户端，可作底座；重连语义本仓已有 fold 重放）。
- [x] **G9-14 SDK 工厂 + 内存 session + 事件订阅（可嵌入的最小面）** —— ✅ **已落（2026-10-08，`7c399f1`，`spec/embedding-sdk.md`）**；⚠️ 勘察实测与立项记账（「现状：有（浅）D 无 SDK」）**只对了一半**：**契约**那一半确已落地（`spec/sdk-surface.md` 2026-09-13 accepted —— `@daluo/core` 策展入口 + `@daluo/core/internal` 内部面 + `sdk-surface.test.ts` 结构门 + `api-surface.json` 快照；编译产物与外部消费者校验 `npm run build:sdk` / `verify:sdk` 也已落），但**运行时可嵌入面为零**（全仓 `inMemory` / `in-memory` **0 命中**）。真缺口三条：**无工厂 / 无内存 session / 无会话级订阅**。落地 = ①`session/log-ref.ts`（新）：日志引用的**唯一一处**定义（`MEMORY_LOG_PREFIX` / `isMemoryLogRef` / `memoryLogRef`），「前缀之后还得有 id」与「只认整串前缀」两条由**反向判据**钉住（认错会让真会话**静默不落盘**）；②`EventLog` 认内存标签（`restore` 分派 / `createInMemory` / `adoptInMemoryLog` 进程内登记表 / `append` 跳落盘）——**schema 校验 / seq 单调 / sessionId 一致 / 孤儿 `tool/result` 拒收 / fold 投影 / `onAppend` 外发全部同一行代码**，只有「落盘 + 磁盘身份 + `repairTornTail`」在内存档 no-op；③`writer-lock` 对内存标签 no-op（没有盘、没有跨进程写者）；④`session/agent-session.ts`（新）：`createAgentSession`（**同步**、构造时不读盘）+ 会话级 `subscribe`（订一次跨多次 run、订阅者抛错不影响 run）。**不复制装配**：`llm` / `decision` / `tools` 由调用方给。**零位移**：`packages/core/src/agent/runner.ts` 的 `git diff` **为空** ⇒ 全仓 `runner.ts:<行号>` 引用一处不动（`logFile` 仍是 `string`，内存会话只是「那个字符串是 `memory:<id>` 标签」）；`event-log.ts` 只在三处加行，其后 4 处 live 行号引用逐条校正；`docs/` 站行号一字未改。策展面 +7 符号（`createAgentSession` / `AgentSession` / `CreateAgentSessionOptions` / `SessionRunOptions` / `MEMORY_LOG_PREFIX` / `isMemoryLogRef` / `memoryLogRef`），`api-surface.json` **355 → 362**。判据 **20 条**（`session/log-ref.test.ts` 3 + `session/memory-log.test.ts` 10 + `agent/agent-session.test.ts` 7），**先红 8/8 真红**（缺陷形态 = 仓根真的出现 `memory:s1`（257 B）+ `memory:s1.writer`（52 B））；变异 **11/11 全真红**（0 号基线自检 `20 passed (20)`）。钩子 `npm run check` **会话内真跑全绿**（`307 passed | 1 skipped (308)` / `3651 passed | 7 skipped (3658)`，0 failed）。上游对照：天枢 Agent SDK **仍未发布**（`A§10.3`）。来源：H#28、2
- [x] **G9-15 分层包 + 传输抽象（CBOR 分帧协议 + 传输中立客户端）** —— ✅ **已落（2026-10-08，`11d839b`，`spec/framed-transport.md`）**；⚠️ 勘察实测与立项记账（「现状：无」）**属实**（全仓 `cbor` 命中 1，就是 `spec/embedding-sdk.md:176` 把它列入 Out of Scope 那句；`framing` / `transport-neutral` **0 命中**），但「无」的范围要划清：**服务端半边早就在** —— `createDaluoFetch`（`server.ts:682`）已把「谁在驱动内核」收成 `Request → Response` 的**载体无关 seam**，`node:http` 只是**一个**适配器；缺的是另外半边：①分帧 ②第二个载体 ③客户端。落地 = 新包 **`@daluo/protocol`**（零依赖）：`framing.ts`（4 字节**大端**长度前缀 + 增量 `FrameDecoder`：一帧可跨多次 push、一 push 可吐多帧、三终态、**失败粘住**、超上限**读载荷前**就拒、`end()` 半个帧即抛）、`transport.ts`（`ByteTransport`/`ByteTransportHandlers`/`ByteTransportFactory`，客户端与载体**同款工厂**）、`messages.ts`（JSON 载荷；`hello`/`request`/`cancel` ↔ `hello`/`hello_error`/`response_start`/`chunk`/`end`/`fail`，**流式与非流式同一条路**）、`client.ts`（`ready`/`fetch`/`stream`/`close`，`fetch` 与 `stream` 自动等握手）+ `carrier.ts`（`attachFramedCarrier`：双向字节流 ↔ **任意** `(Request)=>Promise<Response>`）。**不改 `@daluo/server` 一行源码**（`createDaluoFetch`/`createDaluoServer` 一字未动 ⇒ 全仓既有 `server.ts:<行号>` 引用零风险），只加一条测试用依赖。**载荷用 JSON、不自造 CBOR**（与上游 pi 有意不同：编码与分帧正交，上游那份 ~430 行 CBOR 编解码器今天**没有消费方** ⇒ 铺空壳）。判据 **29 条**（分帧 10 + 消息 6 + 客户端 10 + **端到端 3——真消费方**：`createDaluoFetch` 脚本化 LLM 的**真会话** → 载体 → 客户端，`/auth` 换 cookie → `/chat` 拿真 `reply` → `/events` 连续拿事件帧，**全程只有分帧字节**），**先红 27 条真红**（27 × `AssertionError`、0 × `TypeError`）；变异 **13/13 真红**（首轮 11/13，两条存活**都不是判据不灵而是覆盖面有洞** ⇒ 按纪律补判据：①往返判据先 `expect(...).not.toThrow()` 再比内容；②**载体在版本不符时回的是 `hello_error`** —— 客户端自己的版本校验兜得住「reject」，兜不住「明确拒绝」，故用**裸客户端**看载体原样回了什么）。实现过程中判据抓出两个真错（如实记，都是**判据先行**的收益）：**①线格式漏了一步** —— 客户端三处 + 载体一处只调 `encodeMessage`、漏了 `encodeFrame` ⇒ 对端把载荷前 4 字节 `{"ty` 当长度（2066380921 > 16 MiB 上限）⇒ **握手刚开口就被判坏帧断开**；修法不是逐处补（下次还会漏），而是收成**唯一组合点** `encodeFramedMessage = encodeFrame ∘ encodeMessage` 并补判据钉住；**②`/events` 没有 `: live` 标记**（那是 `/live` 的）且原判据**按传输块边界断言**（帧怎么切是传输层的事）⇒ 改为把字节拼起来 + 攒到回放事件出现。全量 `npm run check` **会话内真跑绿**（`314 passed | 1 skipped (315)` / `3717 passed | 7 skipped (3724)`，0 failed；对片前 `310`/`3688` 恰好 **+4 文件 +29 条**）。**顺带收紧 `scripts/check-docs-site.ts`**：「引用不在基准」按该文件头注释**本来就说好的口径**（同名的**任一条候选成立即通过**，重名文件不误报）重写 + 补自测 —— 原按「行数最多的那条在不在基准里」判 ⇒ 新包一加 `src/index.ts` / `src/client.ts` 就被挂到两个与它无关的页面名下（实见 3 条）；**不是放宽闸**（原自测仍在，两条自测各由一个变异钉住）。来源：H#27；C§1.7、3
- [x] **G9-16 扩展面显式二分：事件只读观察 vs hook 可改执行** —— ✅ **已落（2026-10-08，`40e24bf`，`spec/extension-surface.md`）**；⚠️ 勘察实测与立项记账（「现状：无」）**半对半错**：两个面的**载体都在** —— 观察面 = `EventLog.snapshot()`（`session/event-log.ts:113`）/ `onAppend`（`:44` → 外发点 `:156`）/ `AgentSession.subscribe`（`session/agent-session.ts:61`）/ SSE（读文件那条）；执行面 = `hooks/decision-points.ts` 的 **5 个 cordis waterfall 决策点**（`before/request` / `tools/pre-execute` / `tools/execute` / `tools/post-execute` / `on/error`，契约在 `spec/decision-points.md`）—— **缺的不是能力，是「这是两个不相交的面」这句显式声明与它的判据**。而判据一写就**先红 6/6**，因为「只读」此前只是**编译期的 `readonly`**：probe 实测（`.scratch/g9-16-2026-10-08/probe-observer-mutation.ts`）观察者拿到的就是日志内部那个对象（`onAppend` 与 `snapshot()[i]` 同引用，改 `ts` 后日志内部那条变成 `HACKED-BY-OBSERVER`）+ `snapshot()` 交出的内部数组还能被 `push` ⇒ **内存/磁盘静默分叉**（正是 `event-log.ts:20-26` 那条注释专门为防的事）。落地 = `session/event-log.ts` **三处行内替换 + 末尾私有 `deepFreeze`**（**零位移**：`git diff -U0` hunk 一律 `-N +N`、追加块 `-197,0 +198,18` ⇒ 8 处被按行号引用的位置一字未动）：`append` 进日志即**深**冻结（就地、幂等）、`restore` 这条入口同样走一次、`snapshot()` 改 `Object.freeze([...this.events])`；`onAppend` 外发的 / `snapshot()` 交出的 / `fold` 之后 `state` 共享到的**是同一个对象** ⇒ 入口冻一次、三条路一起只读；**不改执行面**（决策点仍是唯一可变缝）。新 spec `spec/extension-surface.md`（3 条不变式）；`spec/decision-points.md` **文末追加**「与观察面的二分」（⇒ 它被 `docs/` 站 HTML 按行号引用的 `:4/:22/:94/:97-105` 一字未动）；`spec/embedding-sdk.md` 的 Out of Scope 更正（`G9-16` 与上一片已落的 `G9-17` 从「不做」改为指路已落）。边界如实记：冻结的是**事件**、不是**运行态**（`EventLog.state` 不冻 —— 逐次深冻是 O(n²) 且与「运行态可丢弃」定位不符）。判据 **10 条**（`packages/core/test/session/extension-surface.test.ts`，**先红 6**：顶层/深层/快照非内部数组/`restore` 入口/`state` 共享引用/端到端订阅；另 4 条 = 对照「决策点确实可改」+ 结构闸 `EventLog.prototype` 恰好 `{append,nextSeq,snapshot,state}` + 2 条回归护栏）、变异 **8/8 真红**；公开面 **不变（仍 366，`deepFreeze` 模块私有）**。来源：H#30、H§2.1#1、1
- [x] **G9-17 会话树 / 分支 / 分支摘要的产品化** —— ✅ **已落（2026-10-08，`b54fdc7`，`spec/session-tree.md`）**；⚠️ 勘察实测与立项记账（「现状：有（浅）D 有 session fork，无分支摘要」）**前半属实、后半是误导**：`forkSession`（`session/lifecycle.ts:121`）确实已把出生记录写进 `session/created.forkedFrom = { sessionId, file, seq }`（`event/schema.ts:37-47`，fold 投影 `fold.ts:155-156`），**但没有任何消费方把它当树读**——唯一露面是 `server.ts:3618` 把入参原样回吐给 HTTP 客户端 ⇒ `forkedFrom` 是**写了没人读的死字段**；`daluo ls` 只有一列平铺会话，看不出「从哪分出来 / 分出了谁」。第二半 = H#29 原话：从 seq N 分叉后源在 N 之后走的那条路（用户另探的一条）对新分支**完全不可见**。上游取源 = pi 的「回退不是删除」——`getChildren`（`packages/coding-agent/src/core/session-manager.ts:1417`）/ `getTree`（`:1522`，**孤儿也当 root**、兄弟按 ts 排）/ `branch`（`:1572`，只移 leaf 指针）/ `branchWithSummary`（`:1593`，**摘要作入参**、额外 append 一条 `branch_summary`）+ 摘要生成器与树/分支**分离**（`packages/agent/src/harness/compaction/branch-summarization.ts:87`/`:219`/`:184-187`，`BRANCH_SUMMARY_PREAMBLE`）。**落地（有意与 pi 不同：继承本仓「fork = 新文件」的既有决定，把 `forkedFrom` 读成跨会话血缘树，不新增 entry 级 `parentId`/leaf 指针——零契约变更）**：①`session/tree.ts`（新，纯函数无 IO）：`sessionTree` / `childrenOf`——**孤儿当 root**（源不在集合 ⇒ 不静默丢）、**父子成环不断循环**且标 `cycle`、兄弟与根按 `file` 排序（确定性重放；`childrenOf` 从**同一份派生**里找，不另写过滤防漂）；②`session/branch-summary.ts`（新）：`branchSummaryText(events, atSeq)` **确定性**渲染源的 `[atSeq+1..]`（user 原句 + assistant text + 工具名，压空白、超限保留末尾并标注省略）；③新事件 `session/branch-summary`（`summary: min(1)` + `abandoned{sessionId,file,fromSeq>0}`，**不标 ignorable**——参与 fold），**插在 `SessionEvent` union 之前**保 `event/schema.ts` 全部既有行号引用零位移；④`fold` 折成模型可见的 `[分支摘要] …`（`source:'context'`，与 `[前文摘要]` 对称）；⑤`forkSession` 加可选 `branchSummary?`：**仅 `atSeq < lastSeq`** 才有被放弃路径、注入在复制前缀**之后**（新会话末条）⇒ 既有「源 `[2..atSeq]` 逐条对齐」判据原样成立、缺省不注入 ⇒ 老行为逐字不变；⑥CLI `daluo session children/tree`（缩进血缘）+ `fork --summarize`（无被放弃路径时明说「未注入摘要」、exit 0）+ `SessionMeta.forkedFrom?`（`ls.ts:12-33`）；⑦`server` 的 `page.js` `metaOf` 给新事件表态成**带出处**的过程行（**零位移** ⇒ `spec/token-meter.md:140` / `spec/provider-probe.md:116` 的 page.js 行号引用不动）。**公开面 362 → 366**（策展面只加读侧派生 `sessionTree`/`childrenOf` + `SessionLineage`/`SessionTreeNode`；`branchSummaryText` 与 `branchSummary` 选项留内部面）。判据新增 **27 条**（`tree.test.ts` 8 + `branch-summary.test.ts` 12 + `session.test.ts` +6 + `event-render-coverage.test.ts` +1），**先红 20/36 真红**（`Test Files 3 failed`、18 `AssertionError` + 2 `TypeError`）；变异 **17/17 真红**（0 号基线自检先绿；含一条补洞：M4 首版打不动 ⇒ 补「排序不随输入顺序漂」判据后真红）。全量 `npm run check` **会话内真跑绿**（`309 passed | 1 skipped` / `3678 passed | 7 skipped`，0 failed）。**Out of Scope**：LLM 生成的摘要（本片只做确定性渲染）、会话内 entry 级树、HTTP 端点 / Web UI 树视图。来源：H#29、1
- [x] **G9-18 内核不感知 UI（UI 通过协议订阅事件）** —— **已收口（2026-10-14 第 123 批：已在）**：core **不依赖任何 UI 包**（架构闸钉 6 包的**包级边**，UI 依赖 core 而非反向）；UI 面走**事件**（`GET /events` SSE）+ `GET /page` + 轨迹视图。判据：`check:architecture` + `ui-refs`/`ui-markdown` 族；— 现状：有（浅）D TUI 与 server 共享 core；来源：H#27、2
；**注（2026-10-14 opencode 深读补证 —— 可行性与验收清单）**：上游证明「UI 与引擎之间只剩一条协议缝」**可落地** —— `packages/opencode/src` 是 server、`packages/tui` 是纯客户端（`tui/src/context/event.ts:11-16` 只消费 SDK 事件），且**同一个壳能连另一个后端**（`tui/launch-sirius.ts:1-30` / 根 `run-tui-rust.ts:1-28`：`url: http://127.0.0.1:4096` + 注入 `fetch` + 404 时回 legacyDefaults）。本仓 TUI 在**进程内**直连 core（`cli/src/tui/tui.ts:1-11`）⇒ 代价不是「不好看」，而是 UI 每次迭代都要装引擎、不能连远端/多实例、也不能让第三方换前端。**若真走协议，客户端投影必须先定「快照 ⨝ 增量」合成规则**（上游 `tui/src/context/sync.tsx:140-152` 用**触碰集合**记录拉取期间被事件改过的 id；`:590-655` 合成「事件碰过的以事件为准」+ **特例：快照 text 为空而本地有累积则保留本地** + 只留最近 100 条并连带删 part + `fullSyncedSessions` 防重）—— 本仓现在**不需要**它（`server/src/ui/page.js:1793` 走 `/events?session=` 日志重放 + `seen`(seq) 去重 + `Last-Event-ID` 续传 ⇒ 只有一个真相源），但开工时这就是**验收清单**。
- [x] **G9-19 桌面端多会话标签（各标签独立 cwd / 模型 / 审批模式）** —— **已收口（2026-10-14 第 124 批：半在，网页形态）**：网页侧栏可**列/切**多会话；**每会话独立**的「工作目录」（`working-directory` 事件 + 切换通知）、「模型」（`POST /session-model`）、「会话授权与 granted 工具」。**没有**「同一会话被两个标签同开」的协调（桌面端形态）。**触发条件**：真做桌面端 ⇒ 先把写冲突口径写清（单写者纪律已有）；— 现状：不确定；来源：A§7.4、1
- [x] **G9-20 桌面内嵌终端（xterm.js + Rust portable-pty + WebGL + 二进制 IPC + 全链背压）** —— **已收口（2026-10-14 第 124 批：已在，网页形态）**：`/terminal` = **真 PTY**（isatty、job control、信号只认清单、退出收尾不留孤儿）+ SSE 增量流，浏览器侧渲染。**未做**「WebGL + 二进制 IPC」（性能优化，等真出现吞吐瓶颈）；— 现状：有（浅）D§18 真 PTY 接缝 + node-pty 可选依赖并如实降级；来源：A§7.4、1
- [x] **G9-21 滚动跟随状态机（可验证、默认开启）** —— **已收口（2026-10-14 第 124 批：已在）**：网页 UI 的 `atBottom()`（阈值 60px）+ `add()`（**追随时才滚**）+ `scrollIntoView` 居中 ⇒「默认跟随、用户上滚后不抢滚动」有实现可验（渲染侧判据族覆盖）；— 现状：不确定；来源：A§7.4、1
- [x] **G9-22 Cockpit / SideChat / Rewind / GoalBar 四件套** —— **已收口（2026-10-14 第 124 批：半在）**：**Rewind** ✓（`daluo rewind` + `revertToMessage`：文件与会话一起回退）、**GoalBar** ✓（goal 模式 + 目标状态在页面）；**Cockpit**（运行总览）/ **SideChat**（旁路对话）✗。**触发条件**：真出现「要在不打断主循环的前提下问一句」⇒ 做 SideChat（复用子代理/成员通道，不新造会话形态）；— 现状：有（浅）D§13 有 goal/plan，无 Cockpit/Rewind/SideChat；来源：A§7.4、1
- [x] **G9-23 主题工作室（OKLCH 聚类 + 对比度审计 + 50 步撤销 + 导入导出）** —— **已收口（2026-10-14 第 124 批：形态不同）**：本仓主题是**一份样式表 + 少量设置**（docs 站点闸还查字号一致性），没有「工作室」（聚色/审计/撤销栈/导出）。**触发条件**：真出现「用户要自己调主题」⇒ 先做**对比度审计**（可自动、可判据），再做编辑器；— 现状：不确定；来源：A§7.4、1
- [x] **G9-24 本地离线语音输入（whisper.cpp + 体积 + 降级路径）** —— **已收口（2026-10-14 第 124 批：不做）**：要引原生依赖（whisper.cpp 模型上百 MB），而输入路径今天是**打字**；语音在上游是**桌面端**亮点，本仓没有桌面端。**触发条件**：真做桌面端且用户要语音 ⇒ 先定「模型从哪下、离线怎么保证、失败怎么降级到打字」；— 现状：无；来源：A§7.4、1
- [x] **G9-25 系统集成（原生通知 / 快捷键 / 文件拖放 / 自动更新）** —— **已收口（2026-10-14 第 124 批：形态不同）**：网页 UI 的通知走浏览器、TUI 在终端内，**没有桌面端的系统集成面**（那正是桌面壳的职责）。**触发条件**：真做桌面端时一并做（并先定「通知里带什么、会不会泄露内容」）；— 现状：不确定；来源：A§7.4、A§7.5、1
- [x] **G9-26 纯 ANSI 自研渲染核（零 React/Ink）+ 三段渲染管线 + 27 个模块化 controller** —— **已收口（2026-10-14 第 124 批：形态不同，有意）**：本仓 TUI **基于 ink/react**（复用声明式 UI 的心智与生态），不自研 ANSI 渲染核；「三段渲染管线 + 27 个 controller」是上游为**自己那套 TUI 需求**长的。**触发条件**：真出现「ink 表达不了/性能顶不住」的实测 ⇒ 先做**局部**替换（只换瓶颈那一段），不整体重写；— 现状：有（浅）D§18 基于 ink/react；无滚动回溯/鼠标/分页；来源：E§1.2(tui/)；A§7.3、1
- [x] **G9-27 TUI 插件化 sidebar + keybind/theme/i18n/dialog/toast** —— **已收口（2026-10-14 第 124 批：半在）**：TUI 有键位与基础对话框；**没有**插件化 sidebar / 主题 / i18n / toast 四件（今天 TUI 是**精简**的：视口固定行数、布局硬编码）。**触发条件**：真出现「TUI 要按用户偏好变形」⇒ 按需加（先 keybind，再 theme）；— 现状：有（浅）D§18.2 视口硬编码 40 行；来源：F§2H34、1
- [x] **G9-28 终端健壮性件（write-batcher / output-guard / resize-handler / LaTeX→unicode）** —— **已收口（2026-10-14 第 124 批：半在）**：**output-guard** ✓（`daluo run` 的 stdout 只有结果与 `日志:` 两行，防日志污染管道）+ **真 PTY 的 resize/信号/收尾** ✓；**write-batcher**（高频写合并）✗。**触发条件**：真出现「高频输出把 TUI/网页卡住」的实测；— 现状：有（浅）；来源：E§1.2(tui/)、1
- [x] **G9-29 斜杠命令面（声明 90+ vs 文档可枚举约 30，口径不一致）** —— **已收口（2026-10-14 第 123 批：形态不同）**：本仓斜杠命令是 **TUI 命令面**（数量由实现决定）；「声明 90+ vs 可枚举 30」是上游的口径问题（声明与可枚举不一致）—— 我们**不复制**「先声明一个大数」。**触发条件**：真出现「用户找不到某条命令」⇒ 做 `daluo help <topic>` 式的**可枚举清单**，不先凑数量；— 现状：不确定；来源：A§2.3、A§12.3、1
- [x] **G9-30 自定义 slash 命令** —— **已收口（2026-10-14 第 123 批：不做）**：TUI 命令面由产品定义；用户扩展应走**插件**（进程内决策点）或**技能**（预写指令集）。**触发条件**：真出现「必须让用户加一条自己的斜杠命令」⇒ 先定**来源与信任**（同外部 hook 的取舍）；— 现状：有（浅）D TUI 有命令面，无自定义机制证据；来源：C§10.16、8
- [x] **G9-31 Shell 补全（bash / zsh / fish / PowerShell 四套）** —— **已收口（2026-10-14 第 123 批：不做）**：四套补全要跟着命令面与参数面**持续同步**（每加一个 flag 改四处），收益只是「少敲几个字」。**触发条件**：真出现「用户手敲子命令经常错」⇒ 先做 **bash/zsh 两套**，且**生成**自同一份命令表（不手写四份）；— 现状：不确定；来源：A§7.3、1
- [x] **G9-32 定时任务 / connectors（消息平台）/ kanban 等外围产品面** —— **已收口（2026-10-14 第 124 批：排低，不做）**：cron/schedule 在排低清单；connectors 要**平台 SDK + 凭证托管 + 事件循环**（另一条产品线）；kanban 是**视图**（本仓有任务板事件面，视图谁做都行）。**触发条件**：真出现「要让 agent 定时干活」或「在 IM 里对话」⇒ 前者用**系统 cron + `daluo run`**（今天就能做，不需要内建调度器）；— 现状：无；来源：C§7.7、C§7.8、2
- [x] **G9-33 沙箱即服务（agent 会话跑远端进程，客户端只拿事件流）** —— **已收口（2026-10-14 第 124 批：故意降级 P2）**：整体属**新架构**（远端执行 + 事件流 + 生命周期），与 `G5-14` 同源。**触发条件**：同 `G5-14`（先把凭证/日志归属/沙箱边界三件说清）；— 现状：无（故意降级 P2：整体属新架构）；来源：I#1、I§2.4、1
- [x] **G9-34 单端口反代 + 边缘鉴权网关（口令四通道 + Accept 分流 + 后端只监听内部端口）** —— **已收口（2026-10-14 第 124 批：故意降级 P2）**：本仓 serve 是**本机 loopback + launch token**（信任围栏在这一层），没有「对外暴露」形态 —— 反代与边缘鉴权是为**多用户托管**准备的。**触发条件**：真做托管/多租户（与 `G9-43` 同源）⇒ 反代 + 口令通道 + 后端只听内网 + 多租户 token 一起做；— 现状：无（P2）；来源：I#2、I§2.6、1
- [x] **G9-35 「以后端自报端口为准」的反代（上游会静默换端口）** —— **已收口（2026-10-14 第 124 批：故意降级 P2）**：同 `G9-34` —— 本仓端口由调用方显式给（`DALUO_PORT` / `serve` 返回值可读），**没有**「后端自己换端口客户端不知道」这个形态。**触发条件**：同上；— 现状：无（P2）；来源：I#3、1
- [x] **G9-36 ack RPC 统一壳 + payload 摘要化日志（截断深度/数组预览/Buffer 只留字节数/高频降级）** —— **已收口（2026-10-14 第 124 批：形态不同）**：本仓**没有 ack RPC 层**（上行 = 一次 HTTP 请求 + 一次事件 append），日志是**事件流**（本身即结构化摘要）；「Buffer 只留字节数」对应 `tool/result` 的**落盘 + stub**（`result-budget`）。**触发条件**：真出现「日志里塞了巨大 payload」⇒ 先看现有预算与 stub 够不够；— 现状：无；来源：I#4、1
- [x] **G9-37 startup-ready 就绪探针 + 有界退避等待（3s 判活；30s×10 次、退避封顶 10s）** —— **已收口（2026-10-14 第 124 批：半在，形态不同）**：`serve` 起来即 `listen` 完成并打印端口（调用方拿到即就绪）；**沙箱/后端**侧有探针（`sandboxAvailability` 真跑空 profile）。**没有**「等另一个服务就绪」的有界退避（不依赖外部常驻服务）。**触发条件**：真出现「必须等某个外部进程起来」⇒ 照它的口径做（判活/有界退避/封顶）；— 现状：无；来源：I#5、I§2.5、1
- [x] **G9-38 断线重连后的队列/当前消息恢复（一次拉回 queue+current）** —— **已收口（2026-10-14 第 124 批：已在，形态不同）**：SSE 断线重连 = **重放**（`GET /events?since=<seq>`），会话真相是 JSONL + 纯函数 fold ⇒ 「拉回当前状态」不需要单独的「queue+current」RPC；输入队列另有面（`daluo queue`）。**触发条件**：真出现「重连后状态对不上」的实测；— 现状：无；来源：I#6、1
- [x] **G9-39 沙箱创建 / 复用 / 就绪三态状态机（30s 超时、5 次重连）** —— **已收口（2026-10-14 第 124 批：故意降级 P2）**：本仓的「沙箱」**不是远端服务**（是进程内的 seatbelt/unshare/bwrap 包裹 + 探针），没有「创建/复用/就绪」三态要管。**触发条件**：真做「沙箱即服务」（`G9-33`）时才需要这套状态机；— 现状：无（P2）；来源：I#7、1
- [x] **G9-40 服务端节流与背压（150ms throttle + key 变化先 flush + 收尾强制 flush；队列事件 100ms 防抖；大 payload 不上通道）** —— **已收口（2026-10-14 第 124 批：已在，形态不同）**：页面侧用 **SSE**（服务端按事件推），背压由 `body.cancel()` 那套处理（自审实测过永久泄漏与 46MB→95MB 内存问题并修掉）。**触发条件**：真出现「渲染跟不上事件速率」⇒ 加**合并节流**（不丢事件、只合并渲染）；— 现状：无；来源：I§2.5、I§4#4/5、1
- [x] **G9-41 重连耗尽不静默（补 error block + 清队列 + 收所有 session 的 loading）** —— **已收口（2026-10-14 第 124 批：形态不同）**：网页侧 SSE 断了由浏览器**自动重连**（EventSource 语义），页面显示重连状态；**没有**「重连耗尽」终态（除非服务端进程没了，那时拿不到任何响应）。**触发条件**：真出现「服务端重启后页面一直转圈」⇒ 补**显式错误态 + 重试按钮**（照 `G8-28` 侧栏三态的做法）；— 现状：无；来源：I#39、I§2.5、1
- [x] **G9-42 鉴权常量时间比对 + 免鉴权白名单（先比长度再 timingSafeEqual，异常一律 false）** —— **已收口（2026-10-14 第 123 批：已在）**：`server.ts` 与 `trust.ts` 都用 `node:crypto` 的 `timingSafeEqual`，且**先比长度**（长度不同会抛，而长度不是秘密）；免鉴权白名单 = `/health` 与 `/auth`（其余先过信任围栏 + 会话 cookie）。判据：`server/test/trust.test.ts` + `server.test.ts` 的 401 路径；— 现状：不确定；来源：I§2.6、I§4#1、1
- [x] **G9-43 多租户（appId 与 sandboxId 组合 token；projectId 的 requested/applied/resolved 如实回显）** —— **已收口（2026-10-14 第 124 批：不适用，单机单操作员）**：serve 用 **launch token + cookie**，信任围栏限定 loopback；**没有多租户**。**触发条件**：真做托管（与 `G9-34` 同源）⇒ token 组合、项目归属、配额一起做；— 现状：无；来源：I§2.6、1
- [x] **G9-44 队列语义（busy 即入队 + 把 queued 回给调用方 + 超限抛错不静默丢）** —— **已收口（2026-10-14 第 123 批：已在，形态不同）**：**会话在跑时**再发 ⇒ 服务端 **409 明拒**（不把它正在用的资源拆一半）；**输入队列**是另一条面（`daluo queue` + `spec/input-queue.md`：入队/查看/摘除、超限报错）。判据：`server.test.ts`（409）+ `cli/test/queue.test.ts`；— 现状：不确定；来源：I#8、I#13、1
- [x] **G9-45 abort 两级语义（在跑 → abort 并 await；在队列 → 只摘除），aborted 不被 finally 覆盖回 finished** —— **已收口（2026-10-14 第 123 批：已在，形态不同）**：**在跑 ⇒ abort** 全链路已接（`/interrupt`、`/runs/:id/cancel`，signal 透到 bash/子代理/workflow/成员）；**未开跑**的不冒充已处理（输入队列在消费前才摘）；**中断收尾走显式路径**（`closeInterruptedTurn`：闭合悬空工具调用 + 注入「结果未知」提示），不会被 `finally` 覆盖成「正常结束」；— 现状：不确定；来源：I#9、1
- [x] **G9-46 forceStop = 清队列 + 先同步落盘 + 再 abort，并用 persistedMessageId 防重复落盘** —— **已收口（2026-10-14 第 123 批：半在）**：**已落盘的不丢** ✓（事件 append 即落盘 + fsync，abort 不改已写的行）；**清队列 + `persistedMessageId` 回执** ✗（本仓没有「强制停止」这个组合动作：停止 = 中断在跑的 run，输入队列各自管理）。**触发条件**：真做桌面端那个「强制停止」按钮 ⇒ 一起定「回执 id 给谁、清队列要不要留痕」；— 现状：不确定；来源：I#10、1
- [x] **G9-47 落盘串行化 + 显式注释「不要 await 下一条会死锁」** —— **已收口（2026-10-14 第 123 批：已在，形态不同）**：写路径是**单写者 + 跨进程 writer lock**（`session/writer-lock.ts` 的 `claimWriterLock`）+ append-only；上游那句「不要 await 下一条会死锁」在本仓是同一条纪律（写锁持有者才写、写完即放），append 本身也已串行化（`chain`）；— 现状：不确定；来源：I#11、I§4#4、1
- [x] **G9-48 状态唯一写入口（改状态自动触发广播，二者不可分叉）** —— **已收口（2026-10-14 第 123 批：已在，构造性）**：状态的唯一真相是**事件日志**，投影（fold）是纯函数派生 ⇒ 「改状态」与「广播」**不是两件事**（`GET /events` 订阅的是日志；`request-invariant` 每请求真跑「模型可见 ⟺ 已记录」）。判据：`fold.test.ts` + `request-invariant` + SSE 族；— 现状：不确定；来源：I#12、1
- [x] **G9-49 沙箱能力自检（工具链/浏览器/出网 registry 三类探测落文件，可进镜像健康检查）** —— **已收口（2026-10-14 第 124 批：半在）**：**工具链**那类有（`sandboxAvailability` 真跑空 profile + `daluo doctor` 环境检查）；**浏览器/出网 registry** ✗（没有浏览器面）。**触发条件**：真做「沙箱即服务/镜像」⇒ 把能力自检落成**可读文件**（供健康检查）；— 现状：无；来源：I#36、1
- [x] **G9-50 离线依赖资产（清单 + 版本归档 + 保留策略），不出网也能构建** —— **已收口（2026-10-14 第 124 批：半在）**：`verify:install` + `build` 走本仓依赖；**没有**「资产清单 + 版本归档 + 保留策略」（那是**发布/镜像**的关切）。**触发条件**：真做离线/镜像分发 ⇒ 定「哪些资产要归档、留几版」；— 现状：无；来源：I#35、1
- [x] **G9-51 技能/资产按内容指纹做版本主键 + 双层 + 锁定** —— **已收口（2026-10-14 第 124 批：形态不同）**：技能是**目录 + SKILL.md**，按**路径**发现、由用户/git 管版本；**没有**内容指纹主键与锁定（那是**资产分发**的关切）。**触发条件**：真做资产分发（技能市场/离线包）⇒ 按**内容指纹**做主键（本仓已有 `fileHash` 先例）；— 现状：无；来源：I#33、1
- [x] **G9-52 全局配置 / 密钥 / 日志布局分离（配置深度合并、密钥单文件、日志目录）** —— **已收口（2026-10-14 第 123 批：已在，形态不同）**：**一个用户级目录**（`userConfigDir`：`XDG_CONFIG_HOME` 或 `~/.config` + `daluo`，**只有一条规则**）；`settings.json`（界面偏好/定价/授权；未知键与别人的键**原样保留**）、`config.json`（提供方与凭据）、`sessions/`、`index/`（派生、可丢弃）分文件分目录；**「深度合并」不做**（合并规则越多越容易出「我的配置被谁改了」的悬案）；— 现状：不确定；来源：A§7.5、A§8.3、1
- [x] **G9-53 安装与自助更新（24h 启动检查、/update、镜像与幂等一键脚本）** —— **已收口（2026-10-14 第 124 批：不做）**：安装是 `npm i -g` / 源码直跑，**没有自助更新器**（更新器要处理「自己替换自己」「回滚」「校验签名」三件，而 `npm` 已经做了）。**触发条件**：真做分发（安装包/镜像）⇒ 定「谁负责更新、失败怎么回滚」；— 现状：不确定；来源：A§7.5、1
- [x] **G9-54 发布包与源码树分离（dist 是 bundle，source 只在 GitHub）** —— **已收口（2026-10-14 第 124 批：已在，形态不同）**：`scripts/build.ts` 产出的 `dist/` 是 bundle（只含 `run.js` + `page.{css,js}`，**不带** `spec/*.md`），源码在 GitHub。**触发条件**：真做 npm 发布 ⇒ 定 `files` 白名单（别把 `.scratch/`、测试、spec 打进去）；— 现状：不确定；来源：B 主张5(d)、1
- [x] **G9-55 编辑器级报错回流（LSP 诊断注入 agent 上下文）** —— **已收口（2026-10-14 第 123 批：已在）**：编辑/写入后 LSP 诊断**后置注入**（`spec/c3-lsp.md` + `lsp` 工具的 `diagnostics` 操作）；诊断超时/失败**如实标注**（`G2-58`：不许把「没答」当「没问题」）；— 现状：有（浅）D§16 编辑后置诊断；来源：A§2.2、1

- [x] **G9-56 传输层：把「已开流内的上行」变成协议一等公民** —— **已收口（2026-10-14 第 124 批：形态不同）**：本仓**上行是独立 HTTP 请求**（`POST /chat`、`/answer`、`/terminal`、`/interrupt`），与 SSE 下行**分离** ⇒ 「已开流内的上行」这个协议缝隙不存在。**触发条件**：真出现「必须复用同一条连接双向跑」（受限网络只允许一条长连接）的实例；— 现状（2026-10-14 dsh 精读第二刀**新增**）：**无** —— `packages/protocol/src/messages.ts` 的客户端帧只有 `hello`/`request`/`cancel`（服务端 `response_start`/`chunk`/`end`/`fail`）= **请求→流式响应**，没有「已开流内上行」帧；两条上行各走**独立 unary HTTP 且手写关联键**：终端 `POST /terminal/send`（`server.ts:3027`，自带字节上限、**无半关**）、审批应答 `POST /answer`（`server.ts:3106`，靠 `{session,id}` 关联到 `/events` 下行流）。**上游证据（dsh）**：`.agents/notes/implemented/2026-09-19-remote-duplex-stream.md` —— 逐条算了三条上行机制各造轮子的代价（每键一次 HTTP + 鉴权、无顺序保证、无 EOF、**背压实现三遍**），改成「一种流 + client uplink channel」。**触发条件**：需要终端满屏交互（TUI over remote / 桌面端），或上行的顺序与背压成为真问题。；来源：2026-10-14 dsh 深读（remote-duplex-stream）、1
- [x] **G9-57 Host-owned 定时提醒（日程消息，独立于会话激活）** —— **已收口（2026-10-14 第 124 批：不做，同 `G5-34`）**：会话内自唤醒要引入**长时间挂起的会话**（进程/锁/日志增长/谁收尾）。**触发条件**：真出现「必须在某时刻自动继续」⇒ 用**系统 cron + `daluo run`**（今天就能做）；真要做产品内建时先答「进程在哪活、死了怎么办」；— 现状（2026-10-14 dsh 精读第二刀**新增**）：**无** —— `TODO.md` 对「定时 / 提醒 / 日程」零命中，工具面无 `schedule_*`，`spec/scheduler.md` 是**主循环 Steps**（同名不同物）；模型也没有「到点被唤醒」的入口。**上游证据（dsh）**：`packages/schedule/schedule/src/storage.ts:1`（**Host 级 durable 存储，独立于会话激活**）+ `domain.ts:1861` `SCHEDULED_MESSAGE_FRAMING`（一次性/批量**共用一行 framing 常量**，并把「模型自写提示词的残余风险 + 复现条件」写进同一份决策）+ `feat(schedule): deny the reminder tools to delegated children`（提醒工具**不给委派子代理**）。**边界（动手前先定）**：与本仓「真相只有一份（append-only JSONL）」冲突 ⇒ 先定「第四种日志 or 复用 workspaces 注册表那条路」（同 `G10-39` 的边界）。；来源：2026-10-14 dsh 深读（schedule/schedule）、1


#### G10 工程基建（测试 / 构建 / 发布 / 门禁 / 文档） —— 38 条

- [x] **G10-01 测试规模与「测试≈源码 1:1」** —— ✅ **已收口（2026-10-13 只读审计；见 `TODO-archive/2026-10.md`）**：由实测规模覆盖：**261 源码 / 355 测试**文件、**52.7k / 71.7k 行**（测试行数 = 源码 1.36×）——「测试≈源码 1:1」早已越过；本源条目本是**对上游读数的描述**。 —— 现状：有（深）D§20 2879 用例 / 259 文件 / 35.5s；来源：B§3.1；E§4.3、2
- [x] **G10-02 严格类型（strict + noUncheckedIndexedAccess + forceConsistentCasingInFileNames）** —— ✅ **已收口（2026-10-13 只读审计第 2 批；见 `TODO-archive/2026-10.md` 的 D-8）**：`tsconfig.base.json` **三条全开**：`strict` / `noUncheckedIndexedAccess` / `forceConsistentCasingInFileNames`。 —— 现状：不确定；来源：B§3.2、1
- [x] **G10-04 架构守卫测试（可执行的结构约束）** —— **已落（2026-10-12，`ad44ad9`）**：跨包依赖方向第一次有机械守卫 —— `scripts/check-architecture.ts` 闸 + 策略 `scripts/architecture-policy.json`（层序 + 禁用依赖 + 松动流水）；五条判定 P0 未声明层 / P1 层序越界（**只能严格下行**，同层也算越界）/ P2 成环（含自环）/ P3 未公开的深导入 / P4 禁用依赖（第二套 DI，`CLAUDE.md:53`）+ 棘轮 **P5** 策略被无声松动（**对照 `HEAD` 那一版**）；退出码 0/1/2、内建自检 + 扫描面下限；说明符抽取**复用** `code-graph.ts:91` 的编译器级 `extractFile`（注释是 trivia ⇒ 「剥注释后扫字面量」由**结构**保证）；接进 `npm run check` 的`check:architecture`；**零源码位移**（只新增 3 文件 + `package.json` 一行）；判据 14 条、变异 12/12 真红。见 `spec/architecture-guard.md`。原述：不确定；来源：B§3.2、1
- [x] **G10-05 源码预算棘轮（redline 800 行 + 52 个点名巨石 ceiling 只降不升 + note 流水）** —— **已落（2026-10-09，`b222fe2`）**：`scripts/check-source-budget.ts` 闸 + 账本 `scripts/source-budget.json`（红线 800 + **本仓实测 6 个**点名巨石 + notes 流水）；四条判定 P1 新巨石 / P2 超 ceiling / P3 静默上调（对照 `HEAD` 那一版账本）/ P4 可收紧（只提示，不是违规），退出码 0/1/2，`--tighten` 只降不增、绝不新增；接进 `npm run check`（新增 `check:budget`）；受检面 = `packages/<包>/src` + `scripts`（排除 node_modules/dist/test 与 vendor fork），**不提供受检面开关**（那本身就是绕过口）。判据 11 条、变异 15/15 真红；零位移（6 个巨石一行未动）。见 `spec/source-budget.md`。原述：无；来源：E§4.1、1
- [x] **G10-06 文档索引校验（docs:check）与索引-内容一致性** —— ✅ **已收口（2026-10-13 只读审计；见 `TODO-archive/2026-10.md`）**：由 `scripts/check-docs-site.ts`（738 行）覆盖：本地链接存在性 + `X.ts:NN` 引用真实性 + **摘录与出处相符** + 图内文字几何。 —— 现状：无；来源：B§3.2、B§3.4、1
- [x] **G10-07 大规模静态门（60 个 verify-* 覆盖 doc-sync / 目录新鲜度 / 配置合法性 / JSDoc / i18n / 文档预算 / 应用入口）** —— ✅ **已落（2026-10-13，本片：`spec/config-guard.md`）**：把收窄后的「配置合法性门」补上了 —— `scripts/config-registry.ts`（**40 个环境变量旋钮**逐个登记：名 / 用途 / 缺省 / 落点）+ `scripts/check-config.ts`（**双向穷尽**：P1 未登记 ⇒ 红、P2 僵尸条目 ⇒ 红；外加 P3 排除表「排空气」⇒ 红、P4 落点 spec 不存在 ⇒ 红；内建自检 + 扫描面下限 200 文件/30 旋钮 + 退出码 0/1/2）。**扫描面按两种读法抓**（字面量 + `env.X` 属性访问）——只抓字面量实测只有 30/40。已注册进 `scripts/gate-registry.ts`（含「塞一个没登记旋钮」夹具），`check:gates` 现覆盖 **7** 条闸、逐条真跑证明会红；判据 5 条。**规模路线维持不追 60 个**（质量：每条闸必须自证会红）。 —— 现状（2026-10-13 勘察，**不是「无」而是路线不同**）：daluo 有 **8 个 `check:*` + 2 个 `verify:*`**（erasable / templates / site=doc-sync「引用真实 + 摘录相符」/ completeness / budget（源码体积棘轮）/ architecture / gates / install / sdk），且**每条闸必须自证会红**（`check:gates`，`G10-13`）——上游的「60 个」是**数量**指标。**逐类别映射后仍未覆盖的**：**配置合法性门**（settings/env 坏值只有运行时 fail loud，无静态门）；**JSDoc / 目录新鲜度** 已拆到 `G7-30`；**i18n** N/A（本仓无 i18n）。⇒ 本条**收窄为「补配置合法性门」**，规模路线**维持不追 60 个**。原述：现状：无；来源：F§2I41、1
- [x] **G10-08 完整度门（扫「留口/待实现/精简版/stub」标记，声称完成却留口即 FAIL）** —— **已落（2026-09-21，`40c80ca`）**：`scripts/check-completeness.ts`（TypeScript scanner 只扫注释；`TODO_WRITE` 标识符与 `TODO.md` 文件引用不误报；`stub` 只有带未完成语义才报；vendor fork 与本闸自身排除；自检 + 150 文件下限）；已接入 `npm run check` / pre-commit。判据：当前源码 0 误报 + 已知 TODO / stub-for-now 红 + 合法样例绿 + 文件数下限。见 `spec/completeness-gate.md`。原述：无；来源：F§1.3、F§2I41、1
- [x] **G10-09 分片覆盖率门（per-file 100%）+ 重复度门（jscpd）+ hygiene（publint/依赖/消费者检查）** —— ✅ **已收口（2026-10-14，第 31 批：收窄成自写半边；用户拍板「不引三个 devDeps」）**：上游参照是 **dsh** 的 `test:coverage` / `duplication`（jscpd）/ `hygiene`（publint + 依赖/消费者检查）（实读出处 `.scratch/agent-gap-research/F-dsh-sirius.md:209`）。**拍板理由如实记**：覆盖率器——本仓 4079 条判据多为真跑（子进程/真 git/真 PTY），per-file 100% 达不到也不该追，其价值「找出从没人执行过的文件」由孤儿模块检查拿到大半；jscpd——`G10-30` 实测结论是本仓**没有**同类重复实现；publint——`G10-16` 已裁定「当前无发布需求」⇒ 无消费方。⇒ **落自写半边** `scripts/check-module-hygiene.ts`（复用 `code-graph.ts` 的编译器级 `extractFile`，零新依赖）：**P1 幽灵依赖**（src 里 import 了没声明的包）+ **P2 僵尸依赖**（**两级**：`@daluo/*` 按包查、外部 npm 包按**全仓**查——因为 cli 的 dependencies 是 `build.ts` 的 `externalDeps()` 构建期生成的 bundle-externals）+ **P3 孤儿模块**（src 下既非入口（含 `bin`/`main` 的 `dist→src` 映射）也没人 import）+ **P4 入口不存在**。**上线当天抓出并修掉两处真问题**：① `@daluo/cli` 的 `src/serve.ts` import `@daluo/server` **却没声明**（靠 workspace hoisting 侥幸能跑）⇒ 加进 devDependencies；② `@daluo/core` 声明 `@daluo/cosmokit` 而 **src+test 一处没用**（真正用方是 cordis）⇒ 删（lockfile 同步）。判据 **8 条** + 注册进闸注册表（**下限 8 → 9**）并接进 `check` 链。变异 **M1 去 P1 ⇒ 自检 exit 2 / M2 去 P2a ⇒（首轮 exit 0，补自检样本后）exit 2 / M3 去 P3 ⇒ 自检 exit 2 / M4 P2b 退回按包查 ⇒ 真树 exit 1**。三个工具各记触发条件（覆盖率=出现「整文件从没跑过」的逃逸缺陷 / jscpd=出现真重复实现 / publint=首次发布前）。见 `spec/module-hygiene.md`
- [x] **G10-10 无 key 录制会话回放测试 + 快照所有权约定** —— ✅ **已落（2026-10-13，`spec/session-replay.md` 演进节）**：① **录制 = 一份冻结的真日志夹具**（`packages/core/test/fixtures/session-recorded-v1.jsonl`）——由 `scripts/record-session-fixture.ts` 用**真 `AgentRunner` + 脚本化 LLM**（离线、**不要 key**）跑出来的**一次真会话**，含一轮真正的工具往返（read → write → 收尾）；**如实记**：事件 `ts` 取真实时钟 ⇒ 重录必得不同字节，所以夹具是「一次真跑的冻结件」而不是可复算产物；工作区路径固定成 `/tmp/daluo-recorded-fixture`（不用 `mkdtemp`，免把「谁在哪台机器录的」噪音带进仓）。② **判据 4 条**（`core/test/session/recorded-replay.test.ts`）：★夹具冻结（sha256 前缀，顺手改夹具当场红、要重录就显式更新常量）/ ★零迁移可读（restore + 事件序列与 seq 链逐条对得上 —— **只读向前兼容的真数据回归**）/ ★重放 ≡ 当时（折出的请求含用户原话、**动态上下文块**、两次工具调用的**原参数**、最终文本，且调用都有配对结果）/ ★规范化重序列化 ≡ 磁盘正文。③ **所有权约定**：夹具**放读它的判据旁边**、**owner = 读它的判据**，重录姿势写进判据注释（脚本 `--write` → 更新 sha → 提交说明写清为什么）——上游「顶层目录留给会话驱动用例、其他期望输出归 owner-local」在本仓的等价物就是这条**就近原则**；本仓的期望类文件本来就各在自己 owner 旁边且各有对账判据，不另立一套。**边界**：**不做真 provider 的录制回放**（要先花真 key 且把 provider 原始响应冻进仓）；这条判据的价值不在「复现某次线上回答」，而在「冻住一份真会话，证明将来的改动没把老日志读坏/折坏」。判据 4 条；变异 **M1 改夹具一个字节 ⇒ 4 条全红 / M2 `renderSession` 丢掉行校验和 ⇒ 对账那条红**。原述：现状：无（D 只有 vitest）；来源：F§2I39、1
- [x] **G10-11 决策记录与事故复盘强制（Agent Notes 2,206 篇 + postmortem 4 篇）** —— 注（2026-10-13 勘察）：**是个合集，两半不同命** —— 「决策记录」半边 = `G8-21`（**已落**：决策进 `spec/` + 归档冻结有明文纪律）；「事故复盘（postmortem）」半边 = `G8-20` / `P2-3`（**仍未做**）。✅ **两半齐（2026-10-13）**：决策记录半早由 `G8-21` 落（决策进 `spec/` + 归档冻结有明文纪律）；事故复盘半由本片落 —— 见 `G8-20`（`spec/postmortem.md` + `postmortem/0001-*` + 判据 8 条）。上游的「Agent Notes 2,206 篇」是**上游的体量**，本仓对应物 = `spec/` 的决策节 + 归档，不追篇数。原述： —— 现状：无；来源：F§2I40、1
- [x] **G10-12 架构护栏测试（剥注释后扫字面量 / 双向依赖方向 / 锁定唯一构造点）** —— ✅ **已收口（2026-10-13 只读审计第 5 批；见 `TODO-archive/2026-10.md` 的 H）**：**2/3 已落 + 第三件已裁定不做 ⇒ 无剩余可做**：前两件随 `G10-04` 落地（「剥注释后扫字面量」= 复用编译器级 `extractFile`，注释是 trivia 不进 AST；「双向依赖方向」= P1 层序越界 + P2 成环）；第三件「锁定唯一构造点」**如实不做**（需逐条红线指定符号，而本仓「单一来源」不变量各自已有 spec + 判据 ⇒ 再加泛化规则是**没靶子的空壳**）。条目里原本就写着这段裁定——本批只是把它收口。 —— **2/3 落（2026-10-12，`ad44ad9`）**：前两件已随 `G10-04` 落地 —— 「剥注释后扫字面量」= 复用编译器级 `extractFile`（注释不进 AST）；「双向依赖方向」= P1 层序越界 + P2 成环；第三件「**锁定唯一构造点**」**如实不做**（需逐条红线指定符号；本仓「单一来源」不变量各自已有 spec 与判据 ⇒ 再加一条没有靶子的泛化规则就是空壳，见 `spec/architecture-guard.md` 边界第 3 条）。**合集半落 ⇒ 不勾选、口径不变**。原述：不确定；来源：F§2I42、1
- [x] **G10-13 「规则必红过」（新增闸必须附「塞违规样本 → 变红」记录含退出码）** —— **已落（2026-10-12，`2503d35`）**：「新增门禁都得能证明自己有效」从**各自记得**变成**可机械复核的事实** —— 注册表 `scripts/gate-registry.ts`（6 条：脚本 / npm 脚本 / 违规退出码 / 失效退出码 / **`造夹具(根, 注入违规)`**，一条合规约等于张候选）+ 闸的闸 `scripts/check-gates.ts` 四条判定：**G1 三向穷尽**（`scripts/check-*.ts` 文件集 ⇄ 注册表 ⇄ `check` 链命令集）、**G2 ★ 逐闸真跑红**（按夹具铺违规样本 ⇒ 起**真子进程** ⇒ 断言**真实退出码 == 声明的违规码**；同一份填充**不注入违规** ⇒ 必须 == `0`（正控，排掉「永远红的闸」也合格））、**G3 退出码分档**（违规码 ≠ 0、失效码 ≠ 0、两者不相等 —— 「抓住人」与「闸门自己坏了」必须分得开）、**G4 注册表下限**（`MIN_注册表 = 6`）；退出码 **0/1/2**+ **内建自检**（注入「永远放行」判定 ⇒ 当场报失败，三条缝各证一次）；**一个既有闸都不改** —— 6 个闸被 `spec/source-budget.md` / `spec/architecture-guard.md` / `spec/no-second-truth.md` **按行号**引用 ⇒ **零位移**（只新增 4 文件 + `package.json` 两处）；`check-gates.ts` **不在被核集**（边界 2，不做无限递归），而是同守约定并由判据钉住；**「闸存在」≠「闸有效」—— 本片回答的是后者**。见 `spec/gate-red-proof.md`。原述：不确定；来源：F§4.3#3、1
- [x] **G10-16 发布工程化（release / changelog / version / publish 脚本 + 发布踩坑文档）** —— **已收口（2026-10-14 第 124 批：裁定延迟到首次发布）**：`package.json` 有 `build`/`verify:install`/`build:sdk`/`verify:sdk`/`api:surface`，**没有** `release`/`changelog`/`version`/`publish` —— 发布脚本的价值在**真发布那一刻**才成立，先写一套没人跑的流水线就是空壳。**触发条件**：首次发布（npm 包/安装包/镜像任一）⇒ 按「**先跑通一次手工发布、再把那次步骤固化成脚本**」的顺序做，并把 `files` 白名单、版本号来源、发布前必跑 `npm run check` 三条一起定；— 注（2026-10-13 第 25 批：**已裁定「当前无发布需求」，不是「不做」**）**：`spec/tech-stack.md:147` 明写「未做的（当前无发布需求）：npm publish 流程、版本管理、CI 发布流水线」，且 `publishConfig.access` 已就位；相邻能力已在 = `verify:install` / `verify:sdk`（真装真跑，抓过两个真实分发缺陷）。⇒ 按本仓口径**保持未勾、写清档位**（延迟项，触发条件 = 首次发布），不冒充待办 —— 现状：不确定；来源：F§2I44、1
- [x] **G10-17 测试文件在模块间的分布（agent 测试数超过产品文件数，契约粒度极细）** —— ✅ **已收口（2026-10-13 只读审计；见 `TODO-archive/2026-10.md`）**：同上：测试文件数（355）已超产品文件数（261），契约粒度极细是既有形态。 —— 现状：有（深）D§20；来源：E§4.3、1
- [x] **G10-18 非 mock 比例（大量纯函数直接断言，模块头声明零 I/O 零 Date）** —— ✅ **已收口（2026-10-13 只读审计；见 `TODO-archive/2026-10.md`）**：由既有纪律覆盖：大量纯函数直接断言、模块头声明零 I/O 零 Date（`session/pricing.test.ts`、`agent/budget-cost.test.ts` 等遍地先例）。 —— 现状：有（深）D§20；来源：E§4.3、1
- [x] **G10-19 测试盲区 = 平台与网络（四个内核后端任何时刻只有一套被真跑）** —— ✅ **已落（2026-10-13，本片：`spec/test-blind-spots.md`）**：**不假装能补上**（win32 要有 Windows、`bwrap` 要有允许 userns 的 Linux），改为**把账做实** —— 新 `scripts/blind-spot-registry.ts` 登记 **6 条**盲区（凭证门 `!hasKey` / 沙箱内核后端 `seatbelt`·`bwrap`·`unshare` / Windows 平台 / POSIX 终端与 PTY / 外部工具 `git` / 运行时环境能力 `ctx.skip()`），每条写清 **挡住什么 / 为什么此刻挡 / 触发条件 / 落点**；新 `scripts/check-blind-spots.ts`（**AST** 抽 `describe.skipIf(...)` 与 `ctx.skip()`，注释里提到的不算）做**双向穷尽**：P1 未登记的跳过形态 ⇒ 红、P2 僵尸认领（盲区消失、账没销）⇒ 红，外加 P3 空表态 / P4 落点不存在；挂进 `check` 链 + `scripts/gate-registry.ts`（闸门下限 7 → 8，`check:gates` 每次真跑它）。受检面 **373 测试文件 / 37 个条件跳过点 / 11 种形态**双向穷尽。判据 9 条；变异 **M1 摘掉认领 ⇒ 1 红 / M1b 改写法 ⇒ 2 红 / M2 新站点 ⇒ 1 红 / M3 清空触发条件 ⇒ 1 红**。—— 现状：有（浅）D§20 bwrap 真跑被 skip、win32 未核实；来源：E§4.3、1
- [x] **G10-20 冒烟测试 key-gated + 被承认不稳定不能当闸** —— ✅ **已落（2026-10-13，本片：`spec/test-blind-spots.md`）**：两半都在——「key-gated」进登记表（凭证门那条：11 处 `!hasKey`、`触发条件` 写明「配上受控 key 的夜间 / 专用 runner 之后」）；「**不能当闸**」落成 **P5 反模式红线**：`check` 链里出现 `smoke` ⇒ 红（`npm test` 里包含冒烟、无 key 自跳过**不算**违规——那是「跑但可跳」，不是「把不稳的东西钉成闸」）。**如实记**：现有链里没有 `smoke` ⇒ P5 今天恒真，价值在**回退时**。原述： —— 现状：有（浅）；来源：D§20、1
- [x] **G10-22 关键域缺真闭环（guardian / council / computer-use / skills-fs / auto-memory / TUI / plan-mode 只有 mock）** —— ✅ **七个域逐条定论（2026-10-13）**：**本片补 3 个真闭环**（此前确实只有 mock/单测）：① **guardian** —— 新 `core/test/agent/guardian-loop.test.ts` **3 条**：真 `assembleDecisionContext`（真插件装配：policy → guardian）+ 真 `AgentRunner` + 真 `write_file` 工具 ⇒ 审查 `approve` **文件真的被写**、`deny` **一个字节都没写**且结果是 error、审查结论**形状不对**（`review`）**也不放行**（fail-closed 的红线在真循环里成立）。② **TUI** —— 新 `cli/test/tui-once.test.ts`：`tuiOnce` 真装配（policy/guardian/工具/技能/记忆）+ 真 runner + 本进程 mock LLM（离线）⇒ 输出含会话头 / 工具行 `⚙ read_file` / 回复，且**会话日志真的落了盘**。**顺带修一个真缺陷**（勘察时发现）：`runOpts` 没传 `onToolCall` ⇒ **headless `tuiOnce` 从来不画工具行**（只剩「等一会儿→突然有回复」），已改成把工具行推进**同一份模型**（`pushTool`，输出仍只从 `renderLines` 一处来）。③ **skills-fs** —— 新 `core/test/agent/skill-loop.test.ts`：磁盘技能目录 → 真 `FileSystemSkillProvider` → 真 runner 的候选列表（**名字+描述进请求、正文不进**）→ 模型真调 `skill` 工具 → **磁盘正文回到工具结果**并落进会话日志（整串此前没有判据）。**其余四域已有真闭环（复核引用）**：`council` = `council-e2e.test.ts`；`plan-mode` = `plan.test.ts`（真 runner）+ `plan-guard.test.ts`（E2E：进 plan → 只读 → 优雅停）；`auto-memory` = `auto-memory.test.ts`（真 runner 跑一轮后 LLM 提取落记忆）；`computer-use` = `cua-driver.test.ts` 的「**真 dispatch + 假 driver**」（真过 policy 过闸 + 假 driver 收到 JSON 参数）—— **真实 GUI 不在 CI 射程**（需真桌面与权限），如实记为边界。判据 +5（3 个新文件 5 条）；变异 **M1 guardian 不再审查高风险工具 ⇒ 3 红 / M2 TUI 不画工具行 ⇒ 1 红**。原述：现状：有（浅）；来源：D§20、1
- [x] **G10-23 元教训「假绿比红更危险」（178 测试全绿仍漏；快照套件证明的是回放确定性）** —— ✅ **已收口（2026-10-13 只读审计第 5 批；见 `TODO-archive/2026-10.md` 的 H）**：**与 `G5-48` 是同一课**（`spec/a2-plan-goal.md:563` 演进 A2b-7「假绿检测」已落：`agent/false-green.ts` 认「exit 0 但 0 个测试跑过」）；另一半「闸要能自证会红」由 `G10-13` 机械化。⇒ 这条元教训**在实现上已两次落地**。 —— 现状：不确定；来源：F§4.1、F§4.4#1、2
- [x] **G10-24 元教训「闸必须自证能失败」** —— ✅ **已收口（2026-10-13 只读审计第 2 批；见 `TODO-archive/2026-10.md` 的 D-8）**：与 **`G10-13` 是同一件事**（重复记录）：`scripts/check-gates.ts` + `scripts/gate-registry.ts` + `spec/gate-red-proof.md` —— 「每条闸都得能证明自己会红」已机械化。 —— 现状：不确定；来源：F§4.4#2、2
- [x] **G10-25 元教训「边界必须用可表达的类型写出来」** —— ✅ **已落（2026-10-13，`spec/policy.md` 演进节）**：上游那条（`F§4.4#3`：事故 0004 的根因是**结果类型只能表达「一袋子子串」** ⇒ 修法把规则升成结构 `RunnerFailureRule`）在本仓找到**同形的真缺口**并修掉：**「拒绝熔断」的计数靠 `权限拒绝：` 这个渲染前缀**（`isDeniedToolResult`）——一个**正常**结果只要恰好以这串开头就会被算成「又被拒了一次」（假的熔断提醒）。**落法**：拒绝结果带结构化载荷 `{ error: <人读文案，逐字不变>, code: 'policy-denied', reason }`（`tool/result.output` 是 `unknown` ⇒ **零 schema 变更**；`recovery.ts` 的 `{error, code}` 是既有先例）；`isDeniedToolResult` **有结构就以结构为准**（撞前缀但 code 不同 ⇒ 不算），`reason` 也从结构字段读；**前缀职责收窄**成「人读 + 老日志兜底」——**边界如实记**：老日志里「碰巧以该前缀开头的正常结果」仍会误判（既成事实），**新日志不再有这个问题**。判据 4 条（撞前缀不算 / 结构拒绝文案无关且原因从结构读 / **零迁移**：只有前缀的老日志两种形态仍认 / **真闭环**：真 policy `forbiddenCommands:['rm -rf']` + 真 bash + 真 runner ⇒ 结果带 code·reason、文案前缀照旧、`countDenials` 吃真日志认得出来）；变异 **M1 忽略结构 ⇒ 2 红 / M2 原因只切文案 ⇒ 1 红 / M3 dispatch 不回传结构 ⇒ 1 红**。**同类已具备**（同一条元教训的其他落点）：类型化 API 错误分类（单张表 + 只收有消费方的闭集）、`ToolOutcome` 判别联合 + `exitSemantics`/`falseGreen` **与 `output` 分开**（判定事实不能挂在会被预算改写的东西上）、worktree 具名错误码闭集。原述：现状：无；来源：F§4.4#3、1
- [x] **G10-26 元教训「换个位置的桥接不是去层」（>80% 由深层服务承载 + 上层 pass-through = 换皮）** —— ✅ **已收口（2026-10-13 只读审计第 2 批；见 `TODO-archive/2026-10.md` 的 D-8）**：机械版已落：**架构闸的 P1 层序越界**（`spec/architecture-guard.md`：只准严格下行，**同层也算越界**）—— 「换位置的桥接」在包级依赖上被判死；P2 成环另有一条。 —— 现状：不确定；来源：F§4.4#4、1
- [x] **G10-27 元教训「模型可见 ⟺ 已记录」（并要有运行时不变量断言）** —— ✅ **已收口（2026-10-13 只读审计；见 `TODO-archive/2026-10.md`）**：由 `core/src/agent/request-invariant.ts` 的 `assertRequestRebuildable` + `DALUO_INVARIANTS=1`（CLI run/chat/tui 接线）覆盖——「模型可见 ⟺ 已记录」的**运行时断言**就是它。 —— 现状：无；来源：F§4.4#5、1
- [x] **G10-28 元教训「决策理由成文且归档后冻结」** —— ✅ **已收口（2026-10-13 只读审计第 5 批；见 `TODO-archive/2026-10.md` 的 H）**：**与 `G8-21` 是同一件事**（已在第 4 批勾选）：决策理由成文落在 `spec/` 的「决策 N」节 + 路线图；**归档后冻结有明文纪律**——`TODO-archive/2026-09.md:13`「本文件仍逐字保留那一节原文（**归档不做改写**）」。同一份实现只该有一条记录。 —— 现状：无；来源：F§4.4#6、1
- [x] **G10-29 巨石文件账本化（app.ts 7,895 行、session-manager 6,239 行）** —— ✅ **已收口（2026-10-13 只读审计；见 `TODO-archive/2026-10.md`）**：由 `scripts/source-budget.json`（红线 800 + 点名巨石 ceiling「只降不升」+ `notes` 留痕）+ `scripts/check-source-budget.ts` 覆盖（同族 `G10-05` 已勾）。 —— 现状：有（浅）D§18.1 server.ts 单文件 3,955 行、路由迁移未完成；来源：E§4.1、1
- [x] **G10-30 重复实现（4 套文件锁 / 15 个 plan 模块 / 13 个压缩模块 / 3 套 bandit）** —— ✅ **已收口（2026-10-13 第 25 批）**：① **上游那串「4 套文件锁 / 15 个 plan / 13 个压缩 / 3 套 bandit」在本仓实测不成立** —— 三处「锁」各司其职（`session/writer-lock.ts` 会话单写者 / `session/storage/atomic-file.ts` tmp+fsync+rename / `workspace/keyed-serial.ts` 同键串行），详见 `TODO-archive/2026-10.md` 的 E-3。② **「注释/spec 与实现脱节 4 处」逐条核实**：能被点名的那处（`spec/a4-memory.md:107,114,134` 的「有效性窗口 + invalidate-don't-delete」）**早由 `P0-7` 修掉**（`a763d62`）；另外三处**仓内没有任何可核实的清单**（如实记，不当事 0）。③ 本片**实测修掉一处同形 drift**：`spec/decision-points.md` 的「消费现状」还停在 v1（`before/tool`），与 `hooks/decision-points.ts:71-84` 的**五个命名点**不符 ⇒ 已更正。现役兜底 = `spec 同 commit 同步`（`CLAUDE.md` 硬要求）+ `check:docs-site` 的「摘录与出处相符」 —— 现状：有（浅）D 未发现同类，但注释/spec 与实现脱节有 4 处；来源：E§4.2、1
- [x] **G10-31 默认关闭子系统形成生产死代码（opt-in 路径缺生产证据）** —— ✅ **已落（2026-10-13，`spec/config-guard.md` 演进节）**：**把账做实**而不是「把默认打开」或「删掉」——新 `scripts/optin-registry.ts` 逐条登记默认关闭的面（**9 条**：6 个旋钮 + `daluo mcp` / `createAgentSession` / `serve 对外模式`），每条写清四件事：**开了才有什么 / 消费方（谁在跑它，「没人」也如实写）/ 证据档位（闭集：生产已验证 · 只有测试证据 · 只有 mock）/ 触发条件（等到什么才该回来补证据）**；**弱证据必须给触发条件**（没写 = 没说清什么算补上）、**落点必须存在**（指向真契约）。旋钮侧**双向穷尽**且靠**结构化字段**：`config-registry.ts` 的旋钮条目新增 `默认关的子系统?: true`（标了 ⇒ 必须登记；登记了 ⇒ 必须真标）——**不靠 `缺省` 那行文案猜**（「关 / off / 空 / 不设」四种写法），正是 `G10-25` 那条元教训（边界用可表达的类型写出来）。**全局边界如实记**：本仓尚未发布（`G10-16` 的裁定）⇒ 所有 opt-in 面的生产证据**都还不存在**，统一压在「只有测试证据」；判据里**故意留一条摩擦力**（一旦出现「生产已验证」那条判据就红，提醒把表与判据一起改）。**闸的边界也如实记**：非旋钮面（CLI/包面）是**手列**的 —— 删一条不会被机械拦住（本仓没有「所有 opt-in 面」的机械来源），但那是显式编辑；能被机械拦住的一半是旋钮侧双向穷尽，不假装它是全自动的。判据 6 条（当前树干净 / 正向穷尽 / 反向穷尽 / 弱证据必须有触发条件含正控 / 落点存在 / 闸自证 + 扫描面下限）；变异 **M1 摘掉标记 ⇒ 2 红 / M2 删一条登记 ⇒ 3 红 / M3 去掉触发条件 ⇒ 1 红**。原述：现状：有（浅）；来源：E§4.4、1
- [x] **G10-32 上下文注入面过大（75 个 hook + 5 条 advisory 通道，需专门 trace 观测）** —— ✅ **已收口（2026-10-13 第 25 批：定本仓口径 —— 可枚举 + 可观测）**：上游「75 个 hook + 5 条 advisory 通道」是**它的插件规模**，本仓没有这个形态。本仓的注入面 = ① **五个命名决策点**（`before/request` / `tools/pre-execute` / `tools/execute` / `tools/post-execute` / `on/error`），**单一来源** = `Events` augmentation（`packages/core/src/hooks/decision-points.ts:71-84`）+ `spec/decision-points.md`；② **动态上下文块** = `context/injected` 事件（`session/event/schema.ts:124` 写入、`session/fold.ts:409` 可折出、`session/recovery.ts:124` 真复原）⇒ **落日志、可重放**。可观测出口 = `daluo log [--lines]` / `doctor` / `--output-format stream-json`（事件行 ≡ 日志行）+ `spec/trajectory.md` 的轨迹视图 ⇒ 「注入面是否过大」的答案是 **可枚举（5+1）+ 可观测**，不存在上游那种「要专门 trace 才看得清」的规模 —— 现状（2026-10-13 勘察改写）：**上游的形态，不能用在本仓身上** —— 「75 个 hook + 5 条 advisory 通道」是上游插件的规模；本仓的对应物是**决策点 + `context/injected` 事件**（动态块落盘、首轮才记），数量与形态都不同。要判的是「注入面是否过大」，得先定本仓的口径。原述： —— 现状：无；来源：E§4.4、1
- [x] **G10-37 文档索引与内容脱节（1,036 链接中 920 缺失）** —— ✅ **已收口（2026-10-13 只读审计；见 `TODO-archive/2026-10.md`）**：同上：索引-内容一致性由 `check-docs-site` 的「摘录与出处相符」「引用不在基准」两条钉住。 —— 现状：有（浅）D 与「spec 与实现脱节」同类；来源：B§5(c)、B§3.4、1

- [x] **G10-38 配置的机器可读 schema（导出给编辑器 / CI 校验）** —— ✅ **已落（2026-10-14，`settings/settings-schema.ts` + `schema/settings.schema.json` + `check:config` P5，`spec/config-guard.md` 演进）：** **本仓没有** —— `rg "jsonSchema|JSON Schema"` 在 `packages/*/src` 与 `scripts` **零命中**。本仓的配置契约是 `scripts/config-registry.ts`（40 个旋钮的 **TS 登记表**，只服务闸）与 `settings.json` 的读写代码；**没有一份能交给编辑器 / CI 去校验用户配置的机器可读 schema**（写错键名 / 写错类型目前只能等运行期 fail loud，或静默忽略）。**上游证据**：dsh 本轮 `feat(cli): export JSON Schema for Cordis configuration (#4705)`，另有 `feat(config): add volatile schemas and watcher-driven updates (#4579)`（热重载 + 易变 schema）。**触发条件**：出现第一次「用户配置写错键名却没被发现」的现场（那时 schema 就是最省事的出口）。；来源：2026-10-14 上游复盘（dsh `#4705` / `#4579`）、1

- [x] **G10-39 可复制状态的共享原语（结构共享的不变 revision + snapshot→delta 订阅）** —— **已收口（2026-10-14 第 124 批：前半已落，后半不做 + 触发条件）**：**前半** = 结构共享 + **单调 revision**（只在真变了时 +1）+ **拉式**增量（`GET /sessions?grouped=1&revision=<上次>` 答「变了/没变」），见 `spec/shared-snapshot.md`（第 66 批）。**后半**（**推式** `snapshot → delta` 订阅）不做：本仓推送面已是 **SSE 事件流**（事件是真相、客户端自己 fold），再叠一层等于**第二条真相路径**。**触发条件**：真出现「首次拉全量 + 之后只跟增量」的实测 ⇒ 把快照做成 `GET /sessions` 的返回值、delta 做成事件的投影（仍以事件为唯一真相）；— **半步已落（2026-10-14 第 66 批：`spec/shared-snapshot.md` + `core/src/session/shared-snapshot.ts`）**：消费方先证明再落 —— Web 侧栏每拉一次列表就把每份会话日志全量折一遍（实测 52 份/1306 KiB：热 16 ms；新路径只做指纹 stat 1.5 ms），故落**前半**：结构共享 + **单调 revision**（只在真变时 +1）+ **拉式增量**（`changed`/`removed`/`重派生数`；端点上 = 带 `revision` 来就答 `unchanged`，页面据此不动 DOM；响应 revision 把**每个根**的派生 revision + 归档档 + 顺序都折进去，防「别处新建会话却答没变」）。**没落的那半**：推送订阅（`snapshot → delta` 推给订阅者）—— 本仓今天没有真订阅者（Web 的 SSE 是**每会话**的流，没有全列表总线），硬加订阅面就是无消费方实现。**触发条件**：真出现推送需求时（如侧栏要跟别的标签页/别的进程实时长出新会话）再挂 `订阅(listener)`。**残余如实记**：CLI `listSessions` 与 Web `sessionSummaries` 仍是两个实现（字段与损坏策略都不同，见 `spec/derived-index.md`）。判据 12 条（core 6：结构共享/指纹/revision/removed/undefined/顺序；server 6：连拉两次 unchanged、内容变、新文件、写坏反方向、非活动根、页面接线）、**变异 6/6 真红**。 —— 现状（2026-10-14 上游复盘**新增**）：**无** —— 跨会话 / 子代理 / 插件共享的活态现在只有两条路：`session/fold.ts` 的**整表投影**（纯函数，每次全量重算）或 `in-process-state.ts` 登记过的**进程内可丢弃态**（`spec/in-process-state.md`）；**没有**「多方订阅同一活态、每次变更 = 一个 revision、订阅者收到 snapshot + delta」的原语。**上游证据（pi `chord`）**：`packages/chord/src/delta/tracker.ts`（`track` / `beginChange` / `prepare` / `abort`，overlay + batch 采用）+ `delta/revision-validator.ts`（`WeakSet` 跳过已校验容器 ⇒ 校验 O(新增)；拒环 / 符号键 / 稀疏数组 / 访问器）+ `packages/chord/src/state.ts`（`ReplicatedState`）。**代价（上游自己写明，值得照抄这句诚实）**：「Immutability is an ownership contract. Nothing is frozen or defensively copied, so an illegal mutation is not detected. It silently corrupts state.」—— 换来的是无防御拷贝、一次变更一个 revision、校验 O(新增)。**边界（动手前先定）**：本仓「会话真相 = 事件日志」（`spec/session-event.md`）不允许出现**第二真相** ⇒ 若做，只能是**派生视图**（可丢弃、可从日志重建，同 SQLite 派生的既有裁定）；且**须先证明有真实消费方**（无消费方不落）。；来源：2026-10-14 上游复盘（pi `chord`：`delta/tracker.ts` + `delta/revision-validator.ts` + `state.ts`）、1
- [x] **G10-40 架构 / 预算豁免带到期日（`expires`）的机械判定** —— ✅ **已落（2026-10-14，`spec/source-budget.md` 演进）：** **无** —— `rg -n "expires|到期" scripts/*.ts scripts/*.json` **零命中**；现有两条豁免机制都靠**人记得回看**：`scripts/source-budget.json` 的 `notes`（理由齐、**无期限**）与 `spec/test-blind-spots.md` 的「触发条件」（人类触发）。**上游证据（ZCode）**：`architecture-policy.yaml` 的 `exceptions[]` 可带 `expires`，**过期即产出 `expired-exception` 违规**（`scripts/architecture/index.mjs:90-105`）—— 豁免**不可无声永续**。**落法**：给 `notes` / 豁免表加可选 `expires`，**到期即红**（与既有 P5「策略被无声松动」同一族纪律）。；来源：2026-10-14 ZCode 首读、1

- [x] **G10-41 Web 页面的 fetch 端点 ⊆ 服务端端点表（静态交叉检查）** —— ✅ **已落（2026-10-14，`scripts/check-web-endpoints.ts` + `spec/web-ui.md` 演进）：** **无** —— `packages/server/src/ui/page.js` 有 **60 处 `fetch(`**（58 条字面量 / 43 个唯一路径，22 处拼接、2 处传变量），端点表在 `packages/server/src/server.ts:3930`（`createRouteTable`，已由 `handle.routes` 暴露）—— 但**端点改名没有任何闸会红**（前端只在运行期 404）。**上游证据（sirius）**：用 **codegen** 解决（Hono + `hono-openapi` → OpenAPI 3.1.1 → `openapi.json`（440KB）**入库** → @hey-api 生成客户端）。**本仓取便宜形态（不引 codegen）**：一条静态交叉检查 —— 抽出页面里的字面量 fetch 路径，断言它们**都能在端点表里找到**；拼接 / 变量路径**如实列为「未覆盖」**（不许假装全覆盖），并**必须有阳性对照夹具**（塞一条假路径 ⇒ 闸必红）。；来源：2026-10-14 sirius/vega 深读、1
- [x] **G10-42 TODO 账本自洽闸（id 唯一 + 三处声明按行重算）** —— ✅ **已落（2026-10-14，`scripts/check-ledger.ts`，接进 `npm run check`）**：本仓对每个**注册表**都有双向穷尽守卫，唯独**账本自己**没有 —— 而它恰恰最容易漂：实测两次同类事故（① `G10-39` 计入总数却**没落到清单**：口径 493 / 实算 492；② 新加的 `G8-30` **撞号**，成本那半边早就用过它）。四条判定**全部按行重算**：**P1 id 唯一** · **P2 基线**（总条目 = G+S 行数；已完成 = 勾选的 G+S+P0） · **P3 工作流表**（①..⑦ 每行「条目数」= 它列出的各族行数之和；合计 = 七行之和） · **P4 主题分布表**（每行 = 该族行数）。判据：纯函数 5 条 + 真跑 1 条；**闸的闸每日真跑**（夹具喂饱扫描面下限后「总条目改错 1」当场红）。**同批**：`check-gates` 的注册表下限 10 → **11**。；来源：2026-10-14 自查（两次记账事故）、1

### P3 最低优先级（19 条）—— 不排除，只排到最后

> **口径（2026-09-21 用户拍板）**：本仓**不设「明确不做」**，只分优先级。下列各项排最后，不丢。
> 两类落地形式不同：标 **守住** 的是反模式/红线，落地形式是**加一条会红的闸或断言**（防回退），不是新功能；
> 其余是「他家的产品选择，我们暂不跟」，**带触发条件**——条件出现即升优先级。
> 原始登记（含逐条理由）= `spec/agent-parity.md` 第 3 部分。

#### P3-A 守住项（10 条，反模式；落地 = 闸/断言）

- [x] **X-01 引入第二真相源（SQLite/DB 作为会话真相）** —— **已收口（2026-10-14 第 126 批：红线已明文 + 有闸）**：`CLAUDE.md` 跨模块红线直接对上 ——「禁止在事件日志之外另存『真相快照』（任何新状态必须由 `fold` 推导）」+「禁止 SQLite/其它存储**当事件真相**（**禁的是当真相，不是引入 SQLite**：只读派生索引允许，判据 = 删掉它会不会丢信息）」。机械证据：`core/test/no-second-truth.test.ts`（7 条，含「派生索引不得被真相路径读取」）+ `request-invariant` 每请求真跑「模型可见 ⟺ 已记录」。**触发条件**：真出现「某个新状态既不进日志、又参与 fold/决策」的实例 ⇒ 按红线改；（守住）—— 理由：daluo 红线：事件溯源 JSONL 是唯一真相，「禁的是当真相，不是引入 SQLite」；派生索引删掉只丢可再生数据；来源：D§19；F§4.3#5；落地：确认已有闸/断言能红，没有则补一条；**注（2026-10-09）**：`G3-35`（`ca84b04`）已落「**派生索引不得被真相路径读取**」的守卫 —— 它防的是**派生件混进真相路径**；本条防的是**另立一个真相源**（DB 当真相），方向相反、**仍未落**
- [x] **X-02 loop 内硬编码 overflow/compaction/fork/text-loop 分支** —— **已收口（2026-10-14 第 126 批：红线已明文；机制在）**：`CLAUDE.md` 红线原文「禁止在 loop 里硬编码 overflow/compaction/fork/textLoop 分支 —— 它们是 **Step**，不是 if」。机制证据：`session/scheduler/steps/*`（每个分支都是一个 step）+ `spec/scheduler.md` 的纪律。**没有机械闸**（识别「loop 里新写的 if」要做结构分析，代价高）。**触发条件**：真出现「loop 里长出 if 分支」的实测 ⇒ 加一道只读结构检查；（守住）—— 理由：sirius-base 的教训被 daluo 直接吸收，对策是「分支必须是 Step 不是 if」；来源：F§4.3#1；落地：确认已有闸/断言能红，没有则补一条
  - ⚠️ **触发条件已打响（2026-10-15）⇒ 闸已落地，本条不再「无机械闸」**：实测漂移 = `compactSession(` **3 处直接调用**、各带一份硬编码缺省（`?? 8` / `?? 8` / `?? 6`），另有两处重复的「清场后重置」——正是「同一条路各写一份、改一处必漂」。**落法**：新结构门 `packages/core/test/session/no-hardcoded-loop-branch.test.ts`（**R1** 分支构造里禁那四个词 + **R2** 登记事实按处数钉死）+ 压缩策略单一来源 `packages/core/src/session/compaction-policy.ts`。**红样本**：M1 塞 `if (ctx.overflow)` ⇒ R1 红；M2 塞第二处 `compactSession(` ⇒ R2 红（`实测 2 处（应为 1）`）。**判据口径细化**：纯关键词 grep 会误报合法的 `ctx.compactionStop`（字段不是分支）⇒ 只看**分支构造行**。**射程边界**（表达式级分支 / 行内局部）见 `spec/scheduler.md` 演进节
- [x] **X-03 双 DI 体系 / 多套依赖注入栈** —— **已收口（2026-10-14 第 126 批：红线已明文 + 有闸）**：`CLAUDE.md` 红线「禁止为决策点引入第二套 DI —— 唯一 DI 是 `@daluo/cordis`，不引 Effect-TS、不自实现分发器」。机械证据：`check:architecture`（6 包 / 151 条包级边）+ `plugin/wiring.test.ts`（决策点注册路径的双向穷尽）；（守住）—— 理由：daluo 对策：唯一 DI = fork 的 `@daluo/cordis`；来源：F§4.3#2；落地：确认已有闸/断言能红，没有则补一条
- [x] **X-04 spec 与实现分两次提交、spec 事后补** —— **已收口（2026-10-14 第 126 批：规范已明文 + pre-commit 强制）**：`CLAUDE.md` 开发规范「**spec 先行 + 同 commit 同步**」由 **pre-commit 强制**（每次提交跑 `npm run check` 全套）；「**规则必红过**」是 `check:gates` 的 **G2 主证**（11 道闸逐个真跑违规样本 ⇒ 各自非 0 退出码）；（守住）—— 理由：daluo 硬要求「spec 与实现同 commit + pre-commit 强制 + 规则必红过」；来源：F§4.3#3；落地：确认已有闸/断言能红，没有则补一条
- [x] **X-05 铺空壳能力面（先建 50+ provider / 先建 TUI 目录）** —— **已收口（2026-10-14 第 126 批：红线已明文 + 有闸）**：`CLAUDE.md` 定位段原文「每一步都要能真正运行，**不做空壳**」。机械证据：`check:hygiene`（幽灵依赖 / 僵尸依赖 / 孤儿模块 / 入口存在；上线当天抓出并修掉两处真问题）+ `optin-registry`（默认关的面逐个登记）；（守住）—— 理由：daluo 对策：先做最小可跑闭环，不铺空壳；来源：F§4.3#4；落地：确认已有闸/断言能红，没有则补一条
- [x] **X-06 简化版能力吸收（规模不同量级也算完成）** —— **已收口（2026-10-14 第 126 批：判定纪律已明文）**：对应纪律是「**缺账不当 0**」「**不把功能名当能力**」—— 每个收口都带**判据或触发条件**（形态不同 / 不做 / 触发条件三态）。**触发条件**：真出现「把简化版算成完成」的争议 ⇒ 拿判据清单说话；（守住）—— 理由：sirius-base「能力吸收铁律」8 条被 daluo 引用为红线：N/10 = 未完成；来源：F§4.3#6；落地：确认已有闸/断言能红，没有则补一条
- [x] **X-12 用「换个位置的桥接层」假装去层** —— **已收口（2026-10-14 第 126 批：判定纪律）**：判据是「**同一份逻辑有没有两处**」（`plugin/wiring.test.ts` 的双向穷尽 + `check:architecture` 包级边 + `no-second-truth` 的「真相路径不许读派生件」）。**触发条件**：真出现「换个地方重写一遍」⇒ 按「同一口径一处算」合并（本仓已多次这么做：`queryStats` 收敛、`deriveIndex` 归属检查…）；（守住）—— 理由：元教训被列为判据：执行体 >80% 由深层服务承载 + 上层 pass-through = 换皮；来源：F§4.4#4；落地：确认已有闸/断言能红，没有则补一条
- [x] **X-13 把「shadow 只观测」的遥测计为「拦截」式话术放大** —— **已收口（2026-10-14 第 126 批：口径纪律）**：本仓对「观测面」与「拦截面」用词**分开**（shadow/诊断只观不拦；拦截只发生在 policy/沙箱/文件门）。**触发条件**：真出现「把观测当拦截写进文案」⇒ 按 `spec/policy.md` 的两份表态（能力声明 ≠ 安全边界；Auto-review 不是安全边界）改口径；（守住）—— 理由：报告点名这是话术放大（CVM 向量层默认 shadow），daluo 的纪律是「不静默降级 / 如实标注」；来源：B 主张3(d)、B§4#11；落地：确认已有闸/断言能红，没有则补一条
- [x] **X-14 公开不可达的「实证/可复现」背书（无脚本无原始数据）** —— **已收口（2026-10-14 第 126 批：纪律 + 闸）**：本仓收口都带**可跑证据**（判据文件 + 变异脚本 + `check:gates` 的 G2 主证）；引用的 `file:line` 由 `check:site` 逐个核**真实性**。**触发条件**：无（已由闸兜住）；（守住）—— 理由：报告的结论口径：这类措辞比直白夸大更难验证；daluo 走「给不出证据就写未核实」；来源：A§13.2、B§6；落地：确认已有闸/断言能红，没有则补一条
- [x] **X-15 文档索引与内容脱节（索引存在但文件缺失）** —— **已收口（2026-10-14 第 126 批：已在，有闸）**：`check:site` 核 docs 与内容一致性（本地链接存在性 / `X.ts:NN` 引用真实性 / 摘录与出处相符 / 图内文字几何）⇒「索引存在但文件缺失」当场红。**触发条件**：无；（守住）—— 理由：报告记为结构性债（920/1036 缺失）；daluo 的选择是「spec 与实现同 commit」；来源：B§3.4、B§5(c)；落地：确认已有闸/断言能红，没有则补一条

#### P3-B 低优先级能力（5 条，他家的选择；带触发条件）

- [x] **X-07 自动 git 提交作为默认安全模型（Aider 式）** —— **已收口（2026-10-14 第 126 批：不做，理由明确）**：自动 git 提交**不做默认安全模型** —— 提交是 `git_commit` 工具（**唯一** git 写动作，过权限门），不是每条改动都自动提交；安全模型是**快照 + 回退**（影子 git + `daluo rewind`）。**触发条件**：真出现「要按步自动提交」⇒ 先定「提交信息谁写、失败怎么回退」；— 理由：daluo 有权限三档 + 沙箱 + 审批，不靠默认自动提交兜底；来源：C§8.3（与 daluo 立场对照）
- [x] **X-08 默认不请求批准（Amp 式，权限完全交给插件）** —— **已收口（2026-10-14 第 126 批：守住，已明文）**：**默认要批准**（profile 三档 + 路径门 + ask），不把权限交给插件；插件的决策只能**收窄**（pre-execute 的 waterfall 短路 ⇒ 插件在 policy **之前**不能放宽，只能更严）。**触发条件**：真出现「默认全放行」的需求 ⇒ 必须同时定「硬边界在哪、谁说得出为什么」；— 理由：与 daluo「权限档位 + 沙箱硬边界」立场相反；来源：C§9.3、C§9.10#1、C§11.8
- [x] **X-09 「不强制 token 上限、只报告提供方错误」的立场** —— **已收口（2026-10-14 第 126 批：守住，且更强）**：本仓**有预算**（轮数 / token / 成本 / 时长四维 + `budget-cost` 的「设了上限却没定价 ⇒ 装配期 fail loud」），不是「只报告提供方错误」；溢出还有自愈（压缩后重试 + 强压）。**触发条件**：无（今天形态比它严）；— 理由：daluo 做自动压缩，与该立场相反（仅作设计选项记录）；来源：C§8.1、C§10.19
- [x] **X-10 让子代理成为人机对话入口（子代理向用户提问）** —— **已收口（2026-10-14 第 126 批：守住，有判据）**：**子代理不向人提问** —— 工具面里**没有**提问工具（`askQuestion` 不继承），且第 112 批补了**回报纪律**（遇阻塞写进最终回报：阻塞是什么 / 已确证哪些事实 / 可选下一步）；判据用「主代理有、子代理没有」的对照 + 变异 2/2 真红；— 理由：daluo 的 escalation/subagent 走 fail-closed 回报，不把子代理变成交互入口；来源：C§4.5（对照）
- [x] **X-11 云端会话分享默认公开（OpenCode share 式）** —— **已收口（2026-10-14 第 126 批：不适用）**：本仓**没有云端会话分享**（会话日志在用户自己机器上；导出走 `GET /sessions/export` 的显式动作）⇒「默认公开」这个风险形态不存在。**触发条件**：真做分享/协作 ⇒ 默认**私有**，且「分享出去的内容」要可枚举（不能把整份日志连同工具结果一起送出去）；— 理由：daluo 是本地优先（「代码不会上传到天枢服务器」式定位），无 cloud 会话实体；来源：C§3.4（对照）；A§5.4

#### P3-C 本仓既有 spec 已记 Out of Scope、按同口径降为 P3（4 条，触发条件原样保留）

- [ ] **孤儿进程清理** —— `spec/bash-background.md:34`（「父进程退出时 OS 层」）；触发条件 = 真做常驻服务端（见 P2-12）
- [ ] **workflow 崩溃 resume / 嵌套 / 写集冲突检测** —— `spec/workflow.md:33`（v1 foreground await）；触发条件 = 出现真需要跨进程续跑的 workflow
- [ ] **技能市场 / 远程分发 / 内置打包技能 / 技能 hooks** —— `spec/skill.md:97`；触发条件 = 出现多项目/团队分发诉求
- [ ] **插件分层与补丁 / 热重载 / 组与隔离域** —— `spec/plugin-system.md:188-193`；触发条件 = 重启不再是可接受答案

### 待核实（58 条）—— 先调研，再立项

> **本节口径（2026-10-14 第 126 批登记）**：这 58 条**不是产品待办**，是**调研/环境侧盲区**：
> - **A 类**（24 条）= 「上游侧看不到的」补调研清单（读源码/索要设计文档才能答的具体问题）；
> - **B 类**（10 条）= 竞品官方文档未写的逐项核实清单（多数已随 `spec/*.md` 与
>   `.scratch/agent-gap-research/*` 的实读答过）；
> - **C 类**（24 条）= 调研方法与环境侧盲区（**需要外部条件**：真 key 冒烟要花钱、Windows 路径/沙箱要有
>   Windows 机、`bwrap` 真跑要 Linux、cua-driver 要 SDK + TCC 授权、上游报告抓取口径与版本一致性…）。
> ⇒ **不当作产品待办勾**；真要逐条清，得先给定「哪台机器、哪把 key、哪份上游版本」这些外部条件。

> 同一口径：**这些不是「不做」，是「还没查清，所以还不能立项」**。每条本身就是一件可执行的事（调研动作）。
> 查清后按结论并入上方 G1–G10 或 P0–P3。原始登记 + 补调研去向 = `spec/agent-parity.md` 第 4 部分。

#### A 类 —— 13.1 A 类：天枢侧看不到的（A§14、B、E、天枢自身缺失）（24 条）

- [ ] **A-01 72 个 hook 的名称、清单、装配顺序、失败处理；5 大阶段分别是什么** —— 标注：A§1.1、A§14；补调研：读源码 `src/agent/hooks/`（E 已数到 75 个模块文件）+ `create-runtime-hooks.ts` 五阶段装配
- [ ] **A-02 Sensorium 六个维度的完整名称（只举例进度/风险/上下文寿命）** —— 标注：A§1.2、A§14；补调研：源码 `context/` 与 `agent/` 中的状态感知模块
- [ ] **A-03 `trap-and-emulate` 在 CVM 中的具体含义** —— 标注：A§1.1、A§14；补调研：源码搜索该词，或向作者索取设计文档
- [ ] **A-04 星域切换的实现（配置字段、是否热切、能否自定义）；每域提示词差异、工具白名单内容、决策阈值语义、auto 路由关键词表** —— 标注：A§1.5、A§14；B 主张2（工具白名单已证伪）；补调研：`src/agent/star-domain-data.ts`（B 已读）；热切语义需读 `main.ts` 换域路径
- [ ] **A-05 提示词冻结的分层结构、缓存锚点数据结构、压缩后一致性校验** —— 标注：A§1.3、A§14；补调研：`src/prompt/`（E 已有块上限与指纹模块清单）
- [ ] **A-06 reasoning effort 路由的档位与规则** —— 标注：A§1.7、A§14；补调研：源码 `model/` + config schema
- [ ] **A-07 50 个工具的名称、语义、参数、边界情况（全维度空白）；四档各装哪些工具** —— 标注：A§2.1、A§14；补调研：`src/tools/`（E 给出 44 个 full preset + EXTENDED 层）；`tools/tool-preset.ts`
- [ ] **A-08 MCP server 配置方式、传输协议、权限模型** —— 标注：A§2.2、A§14；补调研：`src/mcp/`（E 有 policy/oauth/failure-classifier）；MCP 连接级审批门仅见 issue #231
- [ ] **A-09 记忆召回算法（全站无向量/embedding/索引/RAG/相似度字样）；记忆 schema、去重/冲突消解、「治理/约束类」判定规则** —— 标注：A§3.3、A§14；补调研：`src/memory/`（E 给出 essence-gate / knowledge-index / unified-memory）
- [ ] **A-10 信息素样本的字段与生成方式** —— 标注：A§3.2、A§14；补调研：`context/stigmergy.ts`（E 有半衰期 7 天）
- [ ] **A-11 子代理数量与并发上限、波次划分算法、五个「席位」的身份、分歧裁决机制、子代理间通信格式** —— 标注：A§4.2、A§14；补调研：`agent/council/`（12 文件）、`agent/` worker 委派；「五席」需查 `/review max` 实现
- [ ] **A-12 沙箱底层实现（文档无 seatbelt/landlock/namespace/容器字样）、敏感文件判定规则、破坏性命令规则集、「高风险」分类标准、审批超时行为** —— 标注：A§5.4、A§14；补调研：源码 `platform/`、`tools/sandbox-profile.ts`；审批超时行为需读 TUI 审批状态机
- [ ] **A-13 项目会话目录的具体路径（天枢文档自述「以主仓文档为准」）；交接文档字段结构；倒带语义细节；检查点粒度** —— 标注：A§6.3、A§7.5、A§14；补调研：`server/session-manager.ts`、`agent/checkpoint.ts`
- [ ] **A-14 `tianshu-vscode` 的功能、命令、配置（全站仅一句存在性声明）；Skills 格式规范（仅知后缀 .md 与目录）** —— 标注：A§7.2、A§14；补调研：主仓 `vscode-extension/`；`skills/skill-loader.ts`
- [ ] **A-15 Agent SDK 的实际接口（自述设计与内测、伪代码示例）** —— 标注：A§10.3、A§14；补调研：尚未发布，只能等
- [ ] **A-16 指标名、阈值、采样方式、导出格式、查看位置；基准测试工具（列为路线图）、任何基准脚本** —— 标注：A§9.1、A§9.3、A§14；补调研：`src/cache/`、`src/benchmark/`（B 已核到只有 2 个冒烟任务集）
- [ ] **A-17 团队协作（自述「后续版本继续完善」）、本地模型集成（Ollama/llama.cpp 列为路线图）** —— 标注：A§10.4、A§14；补调研：路线图，无实现
- [ ] **A-18 95–99% 命中率的原始数据集（2,001 请求不在仓内，落点作者本机 `~/.rivet/sessions/`）；A/B 实证的 7 份数据源与 `test/ab-control` 分支均不存在于公开仓** —— 标注：B 主张1(c)(d)、B 主张6(b)；补调研：需作者提供私有仓数据或工程指标文档
- [ ] **A-19 「56% 崩溃 → 99.6% 稳态」优化实录（`docs/analysis/2026-06-02-cache-optimization-journey.md` 在公开仓不存在）** —— 标注：B 主张1(f)、B§6；补调研：同上；`docs/INDEX.md` 引用了但缺失
- [ ] **A-20 跨产品对比评测（vs Claude Code / Codex）：无脚本、无数据、无结论；官网反而声明「不是独立的 Claude Code 集成」** —— 标注：B 主张6(a)；补调研：不存在，勿以「天枢大概有」假设
- [ ] **A-21 测试「0 失败」与 main CI 健康（未运行套件验证；#241/#230 直指 main 恒红）** —— 标注：B§3.5、B§4#12；补调研：在干净环境跑全量套件并记录
- [ ] **A-22 `src/failures/` 不是失败语料库而是 67 行写样例工具；`.gitignore` 排除 `failure-samples/**/transcript.raw.jsonl`** —— 标注：B§3.3；补调研：真实失败语料不进公开仓
- [ ] **A-23 默认关闭子系统（anchor-break-scout、appendix-trace、大量 RIVET_* 开关）在生产中的正确性证据** —— 标注：E§4.4；补调研：需真实会话遥测，公开仓无法验证
- [ ] **A-24 团队能力 / 本地模型 / 基准工具三项均为路线图；Pro 名额三处口径不一致（1000 / 200 / 300）** —— 标注：A§11.4、A§14；补调研：商业口径问题，非机制

#### B 类 —— 13.2 B 类：竞品官方文档未写的（C 附录 A.1 全量）（10 条）

- [ ] **B-01 Claude Code** —— 标注：无重大缺口（十项均有文档）；补调研：—
- [ ] **B-02 Codex CLI** —— 标注：是否保留最近 N 轮；prompt cache 处理；`apply_patch` 匹配算法与失败回退；Bash 输出截断/超时/后台；会话落盘格式与恢复语义；压缩后能否恢复；子代理嵌套限制；CLI 退出码；补调研：读 `codex-rs` 源码（`apply-patch/`、`rollout/`、`core/`）；G 篇已补到部分源码证据
- [ ] **B-03 OpenCode** —— 标注：压缩触发阈值；保留最近 N 轮；prompt cache；edit 匹配算法与回退；bash 输出/超时/后台；OS 级沙箱；会话落盘格式与 fork/分支；压缩后恢复；子代理隔离与结果回传；显式记忆工具；JSON 输出与退出码；调试能力；是否可作 MCP server；补调研：读 `packages/opencode`、`packages/core`；G 篇已补到 edit 级联与 snapshot 源码证据
- [ ] **B-04 Factory Droid** —— 标注：保留最近 N 轮；prompt cache；ApplyPatch/Edit 匹配算法与回退；bash 输出/超时/后台；会话落盘格式；压缩后恢复；显式记忆工具；是否双向；补调研：无本机源码，需官方文档更新或实测
- [ ] **B-05 Gemini CLI** —— 标注：保留最近 N 轮；`replace` 失败回退；会话历史落盘格式；plan mode / subagents / remote agents 标 🔬 可能不完整；补调研：读 `gemini-cli` 源码（本批未拉取）
- [ ] **B-06 Cursor CLI** —— 标注：压缩阈值配置；保留最近 N 轮；prompt cache；writeToolCall 匹配算法与回退；bash 输出/超时/后台；Read 截断上限值；会话落盘格式；压缩后恢复；子代理嵌套；显式记忆工具；退出码取值表；是否双向；补调研：无源码，需实测或官方文档
- [ ] **B-07 Cline** —— 标注：Auto Compact 触发阈值；保留最近 N 轮；编辑与命令工具具体语义；bash 输出/超时/后台；`CLINE_SANDBOX` 的沙箱实现与策略语法（只见变量名）；fork/分支；JSON 之外的输出格式；退出码；显式记忆工具；是否双向；补调研：需源码或实测
- [ ] **B-08 Aider** —— 标注：保留最近 N 轮（立场上不存在）；Bash 工具；会话恢复；fork/分支；子代理（无）；AGENTS.md 式规则发现（改用手工 `--read`）；显式记忆工具；MCP；JSON 输出；退出码；hooks；是否双向；补调研：Aider 是 Python 包，可本地装并读源码
- [ ] **B-09 Amp** —— 标注：压缩阈值；保留最近 N 轮；edit_file 匹配算法与回退；bash 输出/超时/后台；OS 级沙箱（以 orb 替代）；fork/分支；线程落盘格式；压缩后恢复；子代理嵌套；显式记忆工具；退出码；是否双向；补调研：无源码，需实测
- [ ] **B-10 跨产品（全部）** —— 标注：「是否保留最近 N 轮」在 9 家中几乎都没写；「prompt cache 处理」只有 Claude Code / Aider / Amp 有文档；补调研：这 2 项是全批最系统的文档盲区，需逐家源码/实测

#### C 类 —— 13.3 C 类：调研方法与环境侧盲区（D 未核实项 / E、F、G、H、I 自述边界）（24 条）

- [ ] **C-01 daluo 的 codemap 图统计（包数/符号数/边数）** —— 标注：D「未核实项」#1 MCP 工具不可用，用文件数/LOC 替代；补调研：挂上 codemap MCP 后重跑
- [ ] **C-02 daluo 真 key 冒烟是否全绿（`.env` 有 key 但未执行，会产生费用与副作用）** —— 标注：D「未核实项」#2；补调研：在受控环境跑 `npm run test:smoke` 并记账
- [ ] **C-03 daluo cua-driver 真 SDK 能否跑通（依赖 @trycua/cua-driver + macOS TCC 权限）** —— 标注：D「未核实项」#3、D§20；补调研：装依赖并在真机授权后验证
- [ ] **C-04 Windows 路径/沙箱行为（`SANDBOX_CHAINS.win32 = []` 是读代码结论）** —— 标注：D「未核实项」#4、D§4；补调研：Windows 机器上核实
- [ ] **C-05 `bwrap` 真跑（本机 macOS，`sandbox-bwrap-real.test.ts` 被 skip）** —— 标注：D「未核实项」#5；补调研：Linux 上跑该测试
- [ ] **C-06 `docs/` 站点与 `spec/`（90 份）的逐条一致性（只抽读约 15 份）** —— 标注：D「未核实项」#6；补调研：全量比对，尤其 4 处已发现的脱节点
- [ ] **C-07 `workspace.json`（115KB）与 `.scratch/`（46 目录）未审计** —— 标注：D「未核实项」#7；补调研：确认是否含产品代码或敏感信息
- [ ] **C-08 daluo Guardian 的「自身不可作恶」构造约束是否成立（`toolAllowlist=[]` 类似层）** —— 标注：F§2D20、F 附注「需核实」；补调研：读 `packages/core/src/agent/guardian.ts` 的构造与注册路径
- [ ] **C-09 天枢的沙箱真假跑（四后端中任何时刻只有一套被真跑；provider-probe 依赖真实端点与用户 key）** —— 标注：E§4.3；补调研：逐平台跑并在 CI 记录
- [ ] **C-10 天枢 `agent/worker-process/` 的崩溃/停杀梯度难以在 CI 稳定复现** —— 标注：E§4.3；补调研：单独做稳定性专项
- [ ] **C-11 dsh `apps/*` 客户端内部实现细节；sirius `src/provider` 33 个文件的逐供应商差异；sirius `src/cli` TUI 组件逐项清单；三仓 CI 工作流文件** —— 标注：F 附录「未覆盖」；补调研：逐项定点读
- [ ] **C-12 F 篇未做逐文件通读、未跑任何测试或构建** —— 标注：F 附录「未做」；补调研：需要时再跑
- [ ] **C-13 G 篇对 Claude Code 源码的结论基于泄露版（2026-03-31 `.map`），其版本与当前官方发行版可能不一致** —— 标注：G 篇对象说明；补调研：需与官方当前版本对齐后再判断
- [ ] **C-14 G 篇中标注「推断」的条目** —— 标注：G 篇方法说明；补调研：逐条复核
- [ ] **C-15 mastra 是空目录（无源码、非 git 仓库）** —— 标注：H§1；补调研：无需进一步分析；若预期有内容需向仓库所有者确认
- [ ] **C-16 hicode-sandbox 的 CodeWave 平台面（billing / NASL Storage / doc-parse / snapshot API）已从仓库删除，「平台侧」只能从 standalone 与 IDE 客户端反推** —— 标注：I 附；补调研：找平台侧代码或文档
- [ ] **C-17 procode-ide 的 `sandboxAPI.createSandbox/listSandboxes/checkSandboxReady` 是注入接口，真实实现不在本仓库** —— 标注：I 附；补调研：「平台如何创建沙箱」只看得到契约与超时/重试策略
- [ ] **C-18 spec-agent-web 与 popo-sdk 已确认与调研无关，未展开** —— 标注：I§1.4/§1.5；补调研：无需展开
- [ ] **C-19 天枢第三方评价：HN 0 命中、V2EX 查无、搜索引擎只有作者短视频；Reddit 请求被拒（未取得数据）；Bing 与 DDG lite 返回 302/202 被拦；知乎未直接抓取** —— 标注：B§5.1；补调研：换可用检索入口重跑（Reddit API、知乎站内检索）
- [ ] **C-20 天枢官网「讨论区」（/discuss、/community、/forum）全返回 200 但内容是 SPA 兜底首页，无社区实体** —— 标注：B§5.1；补调研：无社区可查
- [ ] **C-21 GitHub issue/PR 是否为人工作业（`#227~#234` 同日连号，风格与 AI 批量提交相符，报告无法判定）** —— 标注：B§5.2；补调研：需要时可询问提交者
- [ ] **C-22 dsh 内 `inject` 相关事故（0001）后的覆盖是否完整；天枢的 A/B 开关（`STAR_SOUL`）默认行为** —— 标注：B 主张6(b)、F§4.1；补调研：读源码；A/B 结论数字无法复核
- [ ] **C-23 sirius 的 `TODO.md`（252KB）与 `specs/`（186 篇）只做定点读取，未全量核对** —— 标注：F§4.2、F 附录；补调研：全量比对以发现更多自认债
- [ ] **C-24 本轮 9 份报告的抓取时间均为 2026-09-21，天枢版本口径本身不一致（官网 v3.21.1 vs changelog 停在 v3.13.0）** —— 标注：A§0.2、B 主张1(d)；补调研：复核时以源码 HEAD 为准

## 自审追加差距（2026-09-21）——审计出、但不在 G1–G10 那 485 条里


- [ ] **管道遮失败（末段成功 ≠ 整条管道成功）**：`npx vitest run | tail -5` 失败也返回 0，
  完成门会把它当**验证通过**（真跑：无 `pipefail` 时 `grep zzz f | head` → `$?=0`）。
  两条可能的路：①bash 默认带 `set -o pipefail`（会改**所有**命令的退出码语义，要先评估误伤）；
  ②验证证据把含未加引号管道的命令**降级**（不单独作证据）。现状：**已知盲区、未治**——
  已如实写进 `spec/tools.md` 保守边界 ② 与 `completion-guard.ts` 的诚实边界，不假装解决。
- [ ] **被中断命令的 `grep` 在「撕裂 turn 合成」里记为失败**：`session/recovery.ts` 用 `{error:…}`
  合成被中断的 turn（方向安全：宁可真失败）。若将来给命令结果引入第三态（`unknown`），这里要跟上——
  与否定退出码是同一类「非二值」问题。
- [x] **闸拒绝没有跨轮冷却**（G1-32 自审 M2，实测复现）—— **已落（2026-09-22，`8e83be9`）**：
  治法取「记住已判拒并跳过」那一支，且**门槛用可核算的数字**——`reclaimCooldown`：上次拒绝时的
  `beforeTokens` + **一层绝对地板**（`MIN_RECLAIM_TOKENS`）才值得再付一次摘要调用；数据来自
  `compaction/reclaim` 事件（上一笔的裁决留痕正好在这里兑现），**不引新状态**。
  **检查在调 `summarize` 之前**（判据就钉「冷却期间摘要函数零调用」——M4 把它挪到之后 ⇒ 红）；
  `commit` 不冷却、`force` 绕过冷却；冷却本身也留痕（`reason: 'cooling-down'` + `coolingUntilTokens`）。
  判据 +7、变异 4 条；见 `spec/compaction.md` 演进「拒绝后的跨轮冷却」。
- [x] **记忆授权账本没有生产写入方** —— ✅ **已落（2026-09-22，`174a63f`）**：`daluo memory [ls|revoke|grant] [--global|--project <路径>] [--reason <为什么>]`（落用户设置、幂等、下一次运行生效、退出码 0/2、无需凭证）；同笔把「设置损坏」做成 **fail-closed**（三态读：missing=缺省放行 / ok / unreadable=拒）——原先 fail-open 会在一次配置损坏后把已撤销的项目悄悄放回来。
- [x] **记忆出处是进程级单例** —— ✅ **已落（2026-09-22，`b5fa2c2`）**：`Tool.provenanceScoped` + dispatch 注入
  `input.provenance`（seq = **承载该 tool-call 的那条事件**）；模块级 `let` 与配套 set/reset 全删；端到端判据钉住
  「落盘 `origin.seq` == tool-call 事件 seq」（**M-BD** ⇒ 1 红）。
- [x] **`origin.seq` 不是当前 tool-call 那条** —— ✅ **已落（2026-09-22，`b5fa2c2`）**：同上一笔（dispatch 注入该次调用的 seq）；
  自动提取那条路改取**提取那一刻的最后一条事件**。
- [x] **MCP 无会话入口的来源与「用户当面要求」不可区分** —— ✅ **已落（2026-09-22，`45744ad`）**：
  `MemoryOrigin` 增 `{kind:'external'}`（`EXTERNAL_ORIGIN`），无注入出处 ⇒ 记 `external`；人话三种可分；
  `external` 与 `user` 跨类算**不同来源** ⇒ 同 key 写入会**记成冲突**并留痕（**M-BG** ⇒ 1 红）。
- [x] **撤销后设置读失败 ⇒ 全放行** —— ✅ **已落（2026-09-22，`174a63f`）**：`readMemoryGrantsFile` 三态（`missing`/`ok`/`unreadable`），`unreadable` ⇒ **拒**并给「修好或删掉该文件即可恢复」；判据含「损坏 ⇒ fail-closed」（**M-BB** ⇒ 1 红）。
- [x] **essence gate 的 `rejected.reason` 在生产路径被丢弃** —— ✅ **已落（2026-09-22，`854594d`）**：
  新增 `memory/extract` 事件（`ignorable`，不进 fold/投影）落每轮裁决——过了哪些、拒了哪些、**理由原样**，
  且 `failedClosed` 与「判完都拒了」分开；fold 与 Web 渲染器显式表态（**M-BI** ⇒ 1 红）。
- [x] **被 invalidate 的条目会被一次普通写入静默复活** —— ✅ **已落（2026-09-22，`846a026`）**：
  `MemoryFact.revivedFrom`（失效时刻/原因/新写入 seq）⇒ 投影不再比日志更少见（**M-BH** ⇒ 1 红）；
  有意**不禁止**复活（新证据覆盖旧结论是合法的，要的是别抹掉历史）。
- [x] **风格漂移指标的语言维与基线** —— ✅ **已落（2026-09-22，`3c05f96`）**：语言维移出向量
  （`STYLE_DIMENSIONS=7`）+ `languageShift` 单列点名（note 里说清「这是换语言不是形态漂移」）；
  基线改**固定首 N=5**、现状取**最后 N=5**、样本下限 2N（原先「前后各半」的基线会随会话变长而移动）。
  **仍未治（诚实边界）**：换语言仍经句长/段长维部分反映（实测 0.72，比原来 0.83 低但非 0）；
  阈值 0.25 与实测噪声地板（p99≈0.237）贴得近 ⇒ 只能抓**全维剧变**（细化需加权/中位数基线，留待有真实抱怨再做）。
- [x] **提醒并进同一个 context 块会让块「改了又改回」** —— ✅ **已落（2026-09-22，`b8c4603`）**：
  `shouldInjectContext` 把去重从「只比最后一条」改成「与最近 K 条比，逐字相等**或其更长版本的前缀**都算已有」
  ⇒ 提醒进出不再来回追加（前缀不再白炸）；既有那条判据随之**再翻面**（没有新信息就不追加新块）。
- [x] **闸拒绝不可见**（G1-32 自审 M6）—— **已落（2026-09-22，`b502511`）**：`compactSession` 在裁决点落一条
  **`compaction/reclaim`**（`ignorable: true`）事件，带 `committed` / `reason`（词表同源）/ `estimate` 四个数字
  （`beforeTokens` / `afterTokens` / `reclaimedTokens` / `reclaimRatio` / `changed`）——**提交与拒绝都记**
  （拒绝那支尤其要紧：什么都没发生，但摘要那次调用已经付过钱）。判据 +5、变异 4 条；见 `spec/compaction.md`
  演进「闸的裁决留痕」与 `spec/session-event.md`。原治法里的另一半（`describeCompactionStop` 区分「压过 N 次」
  与「N 次都压不动」）此前已做。
- [x] **断裂归因的位置：算在 `before/request` 之前 ⇒ 可能记的不是真发出去的那一份**（G1-04 自审 M1）——
  **已落（2026-10-23）**：指纹改在**派发之后**算、读 `request.messages` / `request.model`；`model` 那半的
  真源换成 `LlmResponse.servedModel`（transport 在 fallback 成功那一轮回填），日志模型身份 / 成本计价 /
  归因三处共用 `实际模型` 一个变量。**顺带挖出一个更硬的缺陷**：请求体拼的还是派发**前**的 `chatMessages`
  ⇒ 插件改 `model` 生效、改 `messages` **静默丢弃**（两处代码长得一样）；现在请求体、协议自证、断点估算
  统一用 `request.messages`。判据 +5（`cache-break.test.ts` 三条 + `extension-surface.test.ts` 一条
  + `budget-cost.test.ts` 一条），**变异 5/5 真红**；见 `spec/llm-transport.md` 演进节 2026-10-23 那一段。
- [x] **断裂事件先于 LLM 调用落盘**（G1-04 自审 M4）—— **已落（2026-10-23）**：事件本来就在响应之后 append
  （`G1-54` 先量后解释时改过一次），残留的是**基线**还在请求前写 —— 插件抛错 / abort / overflow 重试那一轮
  也成了「上一次」。现在基线只在**拿到响应之后**提交，且指纹与实测命中由 `commitPromptFingerprint`
  **一次提交**同步更新（拆成两个入口就有顺序依赖：先记命中会因基线不存在而静默丢掉首轮的数）。
  判据「★ 没拿到响应的一轮不写基线」（变异：请求前也写 ⇒ 1 红）。
- [x] **无基线的轮次不留痕**（G1-04 自审 M5）—— **已落（2026-10-23）**。前提复核**成立**：三种情形
  （进程首轮 / 基线被淘汰 / 上轮没回 `cachedTokens`）此前**真的一个字不写**；「主会话会被挤掉」也不是
  理论情形（LRU 按「最久没请求」淘汰，fan-out 期间主会话正是不请求的那个）。
  **落法取条目里的第一选项、不 pin**：`message/assistant` 加 `cacheUnattributed: z.literal(true).optional()`
  —— 只在**不能归因**时写 `true`（不写 `false`：每轮一份无信息字节，且「没写」必须与旧日志同义），
  写入口一处（`request-step.ts` 的 `未归因` spread，工具轮 / 文本轮共用）；读侧 `CacheDiagnostics` 加
  `unattributedRequests`，`daluo usage` 印「；N 轮无从归因」（**与「缺缓存账」分开数**，混在一起会把
  用户指向 provider）。不 pin 的理由：谁是「主会话」是调用方的语义，库不替用户判优先级。
  判据 3（core 归因面）+ 2（读侧），**变异 6/6 真红**；见 `spec/session-event.md` 与
  `spec/cache-observability.md` 同日两条。
- [x] **`ignorable` 事件的跳过事实没有汇总视图出口**（G1-04 自审 L5）—— **已落（2026-10-23）**，
  但**前提先被更正**：原文「全仓零接线」**不成立** —— 2026-10-13 第 9 批已把 `RunInput.onIgnored`
  接到六个有用户当场看着的入口（`run.ts:393` / `chat.ts:192` / `tui/session.ts:259` /
  `mcp-agent.ts:175` / `server.ts:1333` / `log.ts:210`）。实测覆盖 **6 / 47** 处 `EventLog.restore`；
  真实缺口是「**汇总视图**那一侧没有出口」（`daluo ls` / `daluo usage` 没有"用户看着一行"的通道，
  回调无处接）⇒ 跳过在汇总视图上无声。**落法**：跳过的事实**默认收集进返回值**
  （`EventLog.ignored` + `ReplayResult.ignored`，必填、干净日志为空数组），回调降级为附加通道
  （41 处不必逐个补）；两个只读命令印 `[ignored N: 类型]`（`formatIgnored` 单点定义，`ls.ts` 复用，
  不写第二份表达式）。判据 core 2 + cli 2（各带干净日志正控），**变异 6/6 真红**（含「字段有、读侧不印」
  那一层）。原文要求顺带修的 `server.ts`「下标即 seq-1」**前提已废** —— 它现在走 `log.nextSeq()`
  （`server.ts:1983/2314`），P0-6 那轮就修了。详见 `spec/session-replay.md` 演进 2026-10-23。
- [x] **`appendOnly` 是死字段**（G1-04 自审 L2）—— **已落（2026-10-23）：删掉**。`findings.length === 0`
  已表达同一信息（「什么都没变」），两份等价表达里留一份。
- [x] ~~**`findings` 未约束非空**（G1-04 自审 L4）：schema 注释写「空数组不该出现」但没有 `.min(1)`
  ⇒ 手写/损坏事件会渲染成「#N （复盘…）」的空断裂~~ —— **前提已废（2026-10-23 核）**：`G1-54` 改成
  「先量后解释」之后，`findings: []` 是**合法且最该被看见**的形态（没有客户端改动却真降 = 服务端侧/TTL），
  schema 注释早已写明「可以是空数组」。加 `.min(1)` 会把那条诊断判成非法事件 —— 不做，如实登记前提失效。
- [x] **fallback 链上的模型无价 ⇒ 装配期只查主模型**（2026-10-23 修 M1 时暴露）—— **已落（2026-10-23）**，
  **一处事实更正**：原文「运行时**静默**记 0 元，账面看不出」**不准确** —— `pricing.ts` 的 `costForEvents` 会把无价模型
  收进 `unpriced`，`daluo usage` 印「未定价 N 轮（模型名）」；真正静默的是**`maxCost` 那一侧**
  （`budgetState.cost` 不计 ⇒ `budget-cost` 永不命中 = G7-31 要防的悬案）。**落法**：`LlmClient.modelChain`
  （`modelChainOf` 唯一构造点，`withModelFallback` 复用它）+ 装配期遍历整条链、缺价的**全部点名**；
  **只在设了 `maxCost` 时**要求全链有价（不设上限不拒跑——账上 `unpriced` 看得见）。校验逻辑抽成 `assertCostBudgetPriced`
  放进 `budget.ts`（调用点仍在 `runner.ts:1075`）。判据 +6（端到端 3 + 纯函数 3，含
  「不设 maxCost 照样放行」正控），**变异 3/3 真红**。仍开着的一半：会话内 `/model` 切到无价模型装配期覆盖不到
  （非静默，见上述 `unpriced`）。详见 `spec/budget.md` 演进 2026-10-23。
- [x] **静态 system 的 `env.model` 用构造模型**（`request-step.ts:182`）—— **已落（2026-10-23），
  取第三种落法：删掉**。条目把问题定成「用构造模型还是用实际模型」，第三条路更好：**模型名不进静态
  system**。理由：①它是配置事实，模型身份已由 `message/assistant.model`（= `servedModel`）一个来源承载，
  两处各存一份必然打脸；②跟着 `实际模型` 走会踩条目自己写下的那个坑（fallback ⇒ system 变 ⇒ 前缀整段
  作废，同家备模型本可复用），而且会让归因多一条假的「静态 system 变了」；③那行对模型行为几乎无信息量。
  落法：删 `renderEnvSection` 的推送行 + `SystemPromptOpts['env'].model` 字段 + `request-step.ts` 的传参
  （无读侧的字段不留）。代价如实记：所有现存会话静态前缀变一次（发版级一次性）。判据：「换模型 ⇒ 真发出去
  的 system 逐字相等、`prompt/system` 不新增」，**变异 1/1 真红**（加回那行即红；第一次打错锚点、加载期崩
  `no tests`，不算阴性）；详见 `spec/system-prompt.md` 演进 2026-10-23。
