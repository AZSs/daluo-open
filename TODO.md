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
  - 触及事件契约（重命名既有字段），按 `spec/session-event.md:86` 的演进法则本属破坏性变更 → **但该法则以「已有沉淀日志」为前提，项目未上线故不适用**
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

- [ ] **P0-04 交付验证硬门族 + 假绿检测（declaredFalseGreen）** —— **假绿检测那半已落（2026-09-22，`92d7297`）**：`exit 0` 不再等于验过——`agent/false-green.ts` 的**可审计模式表**（四条真跑取源 + 上游 `0 passed`）+ 事件级 `tool/result.falseGreen`（**不过结果预算**）+ 完成门拒收并点名（判据 +10、变异 5 条；详见 `spec/a2-plan-goal.md` A2b-7）。**硬门族的其余部分仍未做** ⇒ 本条**不勾**：daluo 唯一硬闸 completion-guard 是「命令文本正则 + 非 error + 非否定退出码 + 非假绿」，**仍可被不覆盖改动的命令绕过**（E§2#3、E§3#11/12：`worker-write-gate.ts:15-38`、`wave-gate.ts`、`evidence-gate.ts`、`delivery-gate-v2.ts`） —— **2026-10-14 第 125 批复核**：**保持未勾（2026-10-14 第 125 批：口径与 `G5-47` 同步）**：假绿那半已落（`false-green.ts` 可审计模式表 + 事件级 `tool/result.falseGreen` + 完成门拒收并点名）；硬门族**三件已落**（证据门/波间门/复现门），余一件（归因交付门）**不可移植** ⇒ 与 `G5-47` 一样**合集不勾**（不当事已完成）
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

- [ ] **G1-42 MCP 工具按需/延迟加载（tool search；或打包进 skills 的 mcp.json）** —— 注（2026-10-13 第 29 批勘察：**已登记「排低」，且有实测证据**）**：`spec/compat-sirius.md:16/89/117` 三处登记 —— tool_search/ToolSearch **排低（不是不做）**，**触发条件 = 工具面显著增大、或出现「选错工具」**；并且不是拍脑袋排低：**实测 300 次调用、40+ 工具，0 次选错工具**（`:117`）。本仓工具面当前规模下「延迟加载」解决的是不存在的问题。**注（2026-10-14 第 107 批复核，维持未勾）**：claudecode 侧这次实读到了它的**完整形态**（`tools/ToolSearchTool/*` 471+121 行 + `utils/toolSearch.ts` 756 行：`select:` / 关键词 / `+必须` 三种查询、`shouldDefer` / `alwaysLoad`、延迟清单走 system-reminder）⇒ **真要做时形状是清楚的**；但本仓仍是**实测无需求**，且另有一条**渐进披露**已在（`skill` 工具两阶段：listing 只给 name+description、选中才取正文）。**触发条件不变**：工具面显著增大（例如接多个 MCP server 后工具数翻几倍）或出现「选错工具」的实测。**保持未勾**（触发条件未到），**不当事已完成** —— 现状：无（D§15 MCP 只实现 tools）；来源：C§1.7、C§9.1、C§11.1、2

#### G4 记忆与检索（准入 / 失效 / 分层 / 混合检索 / 长期一致性） —— 56 条

- [x] **G4-21 记忆按 git common dir 归集（同一仓库的所有 worktree 共享）** —— **已收口（2026-10-14 第 109 批：不做，触发条件）**：项目记忆落 `<cwd>/.daluo/memory.jsonl`，而 worktree 是**隔离工作区**（`spec/workspace-worktree.md`）⇒ worktree 里的会话读到空的项目记忆 —— 这是**有意隔离**（并行子代理不该互相污染），但「按仓库归集」在长任务下有它的道理，取舍取决于 worktree 里跑的是短任务还是长任务。**触发条件**：真出现「在 worktree 里跑长任务、抱怨失忆」⇒ 按 **git common dir** 解析记忆路径，并把「`.daluo/` 下哪些派生件该共享、哪些该隔离」一次说清；— 现状：**已落（2026-11-10，触发条件满足：实测主仓 `memory.jsonl` 147KB、worktree 下压根没有该文件 ⇒ 在 worktree 里跑一整天读不到任何项目记忆）**。落法：`project-paths.ts` 新增 `projectRootOf(cwd)`（`git rev-parse --git-common-dir` 取父目录；**worktree 的 `.git` 是文件，向上找只能停在 worktree 自己身上** —— 变异②钉住这条），`projectMemoryFile`/`projectWorkflowsFile` 改锚它；**分界一次说清**：项目知识（`memory.jsonl`/`workflows.jsonl`）随仓库共享，会话日志与派生索引（`.daluo/sessions`、`.daluo/index`）仍 per-cwd —— 那是「这个工作区」的事。兜底：非 git / submodule / `--separate-git-dir` 退回 cwd。主仓 cwd 本就等于它的 canonical 根 ⇒ **零迁移**。判据 5 条、变异 2/2 真红（退回 cwd 锚 ⇒ 2 红；改向上找 `.git` ⇒ 只红 worktree 那条）；来源：H§4#3、1
- [x] **G4-52 机器渠道不得覆盖、也不得撤销用户主动记的同 key 记忆** —— ✅ **已落（2026-11-10）**：`pickMemoryWinner` 加渠道优先级（`是有效的人工条目(现有) && 是机器渠道(候选)` ⇒ `keep`，**判在时间之前**）+ `boundary.ts` 的 supersede 分支不封人工条目（换 key 封口 = 换条路走的同一个覆盖）。根因：自动提取写 `remember` 不传 `validFrom` ⇒ `ts = now` ⇒ 时间上恒赢。三个边界：已 `forget` 的不拦 / `manual` 覆盖 `auto` 照常 / `auto` 覆盖 `auto` 照常。**`origin` 是「确认人为」的判据**（缺它 ⇒ 存量老记忆被永久冻住——`provenance.test.ts` 的零迁移判据当场红，不是设计时想到的）。判据 +8、变异 2/2（3 红 21 绿 / 1 红 18 绿）。见 `spec/a4-memory.md` 演进节；来源：2026-11-10 与 Claude Code 记忆实现对照时发现（`hasMemoryWritesSince()` 的对应物本仓缺失）

- [x] **G4-53 注入与检索都要报记忆的年龄（模型不擅长日期算术）** —— ✅ **已落（2026-11-10）**：`recallRanked` 的打分是 `命中分 × confidence`，`ts`/`validFrom` **完全不参与**；注入又只给 `key: content` ⇒ 「2026-09 的约定」和「上周的约定」在模型眼里一样新，而这两条冲突时该信谁恰恰是长期记忆最容易骗人的地方。落法：新建 `core/src/session/memory-facts.ts`（`语义时间` = `validFrom ?? ts` + `formatMemoryAge` + `年龄后缀`，**唯一一份**），注入块（`request-step`）与检索工具（`memory/tools.ts` 的 `recall`）共用；`语义时间` 原先是 memory 包的私有函数（覆盖判定用），**上移到内核**——覆盖按 A 判、年龄按 B 显是同一类分家。粒度刻意粗（今天/昨天/N 天前/N 个月前/N 年前）：注入块逐字去重，秒级时间戳会每轮新增一条 `context/injected` 并炸前缀缓存；会话内同 key 只注入一次 ⇒ 块文本恒定。判据 +7（6 新 + 2 改）、变异 3/3（注入侧不写年龄 / 年龄读 `ts` 而非语义时间 / 检索工具不写年龄，各红在对的那条上）。**顺带修正上一轮的口径错误**：我说过「召回一条数据都没有」——实测历史日志里 `[context:memory]` 块 242 个 / 87 会话 / 94 个不同 key / 1183 条次（top1 `user_idle_identity_query_handling` 被注入 55 次），数据一直在，缺的是**年龄**与**命中后是否被用**。见 `spec/a4-memory.md` 演进节；来源：2026-11-10 与 Claude Code 记忆实现对照（memdir 把 mtime 翻成 `47 days ago`，理由同为「模型不擅长日期算术」）
- [x] **G4-54 把「注入了有没有用」量成一条可复现的命令（含仪器自检）** —— ✅ **已落（2026-11-10）**：上一刀（`G4-53`）的收尾是「卡在没有使用信号」；这一刀补的不是结论而是**仪器**——`npm run memory:recall`（`scripts/memory-recall.ts` + 14 例判据 + 变异 6/6），三层读数各带对照：①**词汇重合**（4-gram 覆盖率）注入 2.04% vs 同主题未注入 2.62% vs 不相关 1.82%；②**规则再犯率**（`tool_path_rejection_handling`）已注入 0/2 vs 未注入 8/15；③**动作面**（注入块之后模型有没有去 `recall` 看全文）5/12 次，其中 query 命中本块 5/5，但**撞别人的块也有 72%**。四条纪律：**假阳性只能靠结构化判据拦**（第一版文本匹配报 95 条全是假的——记忆正文自己含那几个字，而 `recall` 输出又落进 `tool/result`；改成「`output` 是对象且带 `error`」得 17 条真拒绝）、**仪器先量自己的分辨率**（对照组换样本能摆多宽；注入值落在区间内就直说「无分辨率」；一条切题对照都取不到时 `controlRange` 是 `undefined` 而不是 `[0%,0%]`——缺账不许印零）、**动作面也要对照组**（撞别人的块 72% ⇒ 单看 5/5 会把噪声读成信号）、**不新增事件类型**。判据里两条假绿形态都就地修了：两组数字**故意不等**（2/1，先前 1/1 时归属判反照样绿）、同主题候选**多于 k**（先前 1 条时把稳定取样换成 `Math.random` 也不红）。**明确没给结论**：四个数一个无分辨率、一个 n=2、一个 n=5——要结论得做消融实验（关掉自动召回比违规率），另立条目。见 `spec/a4-memory.md`「演进：把『注入了有没有用』量成一条命令」
- [x] **G4-55 自动召回的开关（`--no-auto-recall` / `DALUO_AUTO_RECALL=0`），带接线守卫** —— ✅ **已落（2026-11-10）**：`G4-54` 记下的那个缺口——「想做消融实验，但所有入口都硬装配 `autoRecall`，无从关起」——本刀补上。判定只有一处：`core/src/agent/auto-recall-knob.ts` 的 `自动召回开着(env, { 命令行关 })`（经 `internal` 转出），**两条输入一处判定**：命令行 `--no-auto-recall`（run/chat/tui）压过环境变量 `DALUO_AUTO_RECALL=0`（MCP 与 serve 只有环境面）。**坏值 fail loud**（`=abc` 报错而不是当开——静默当开会**让对照组静默失效**，跑完还以为做过对照）；空值 = 开。不写设置：与 `DALUO_INVARIANTS`/`DALUO_DANGER` 同类，是排障/评测用语而非长期偏好（要走 settings 得先过两层白名单）。判据 6 例，其中一组是**源码接线守卫**：任何一处 `autoRecall: {` 装配同文件必须出现 `自动召回开着(`、装配点总数 ≥5（塌陷即失效）——漏接一处比没有旋钮更糟（对照组脏了，读数却完全正常）。变异 3/3 真红（坏值静默当开 / 命令行不压环境 / server 漏问开关）。见 `spec/a4-memory.md`「关掉自动召回的旋钮」；消融实验本体仍缺任务集与真凭证（`spec/eval-harness.md`「已知覆盖不到的地方」第 6 条）
- [x] **G4-56 消融实验：同一批任务开/关自动召回，比出因果（`--ablate`）** —— ✅ **已落（2026-11-10）**：`G4-54` 的日志审计是**无干预**的，永远给不出因果；`G4-55` 只解除了「没法关」。本刀把实验本体做出来：`node scripts/run-evals.ts --suite eval/suites/memory --real --ablate` —— 每条用例跑两遍（`DALUO_AUTO_RECALL=1` / `=0`），只比这条任务**自己的**判据过不过。**首跑 3/3 条有分辨力**：项目暗号（事实类，关组答「我不知道…任何我给出的暗号都只能是编造的」）、回复签名（行为类，关组只答「2」）、技术栈约定（命名约定类，关组拒答）。四件事：①**四种形态不能塌成两种** —— 「两组都过」是 `无`（任务不靠记忆），不是「差异为零」，所以汇总结论**不印百分比**，只印「几条有分辨力」（1/3 时也不会被读成 2/3 通过）；零分辨力退 `2`（仪器测不出东西）而不是 `0`。②**关组会自己去找记忆** —— `memory.jsonl` 就在工作目录 `.daluo/` 下，首跑一条用例的关组先 `glob *` 看见它再 `grep check|bun|npm` 读出来答对，报告把那条记成「无分辨力」而真相是**关组作弊**（方向完全相反）；`用例结果` 因此多了 `读过的记忆文件`（扫工具**入参**，`glob` 输出里列名字不算），据此判 `污染` 并判红；三条提示也都补了禁读约束。③**`--ablate` 不带 `--real` 直接退 2**：脚本模式的 runner 由 harness 自己装配、不装 `autoRecall`，在那里关开关是关一个不存在的东西。④A 组**显式**设 `=1` 而非留空：否则默认翻面时两组会静默变成都关，而报告看起来仍是一次成功的消融。判据 24 例、变异 **7/7** 真红（`有` 少看一维 / 分母用总条数 / 零分辨率退 0 / 反向塌进坏 / 不判污染 / 污染的退出码不算 / 连 glob 输出也算读过）。**仍未解决**：只有 3 条任务、全是问答形式、每条只跑 1 次 ⇒ 结论只是**方向**不是幅度（`spec/eval-harness.md`「已知覆盖不到的地方」第 6 条）。**第二轮（同日，加 3 条同义改写用例）**：仪器先补了两格读数 ——`用例结果.注入的记忆`（从日志 `context/injected` 读，不按 query 重算）+ 用例声明的 `期望注入`，据此分出 `漏召回`（开组压根没注入那条必需的 ⇒ **召回器**的问题，不是用例坏）与 `开关失效`（关组也注入了 ⇒ 对照组没成立，此前会被读成 `无`、方向完全反）。**读数**：01..03（提问与记忆**词面撞上**）仍 3/3 `有`（开组各注入 1 条、关组 0 条）；04..06（提问是记忆的**同义改写**、零词面重叠）3/3 `漏召回`、**开组一条都没注入**。这个 `漏召回` **不是小样本**：`recallRanked` 是纯函数，同义改写后 `splitQueryTerms` 的每个 term 都不命中 key 与正文 ⇒ `score = 0` ⇒ 永不进候选，离线探针即可复现（已跑，3/3 零召回）。⇒ **词法召回不是「排序不够好」，是提问不撞词时根本选不出来**；而用户真实问法几乎总是同义改写。**没证明的**：真实使用中的损失有多大 —— 真实日志里召回**是**在发生的（G4-54 的 1183 条次），要量「本可以召回却没召回」的比例得先有相关性判据，未做；**触发条件**：真有人要决定「上不上语义召回 / 换不换选择者」时先做这个量法。两条候选路径代价差一个量级：①把 key 清单交给模型选（key 本身带语义，不引依赖，每轮多一次小调用）②上嵌入（引依赖，见 G4-07/G4-43）。判据 65 例、变异 **21/21** 真红（漏召回整支失效 / 条件写反 / 开关失效检测删掉 / 开关失效看错组 / 被污染盖掉 / 漏召回算进退出码 1 / 结论两支各删一次 / 注入解析认错事件类型 / 空注入返回 undefined；另 5 条专打**注入读数装配**：期望注入不进面 / 只查开组有账 / 两组接反 / 缺账当空数组 / 去掉关组字段；再 6 条专打 `期望注入` 的**来源校验**：装载时不校验 / 写死记忆文件名 / 宽松包含匹配 / 没声明也要求有 / 空集合分支删掉 / 认错事件类型）。**又一处静默误判（同日自审）**：schema 只挡字段名拼错（`strictObject`），挡不住**值**写错 —— `期望注入` 写成 `release-passphrases` 时装载照过，真跑时开组明明注入了 `release-passphrase` 而 `includes` 为假 ⇒ 判 `漏召回`，而 `漏召回` 按设计不进退出码 1 ⇒ **退出码 0、报告全绿、读数全错**，方向还把「有分辨力」说成「召回器选不中」。已改成装载时校验 key 真在**用例自己铺的记忆**里（`校验期望注入`，扫所有工作目录文件、不认死 `.daluo/memory.jsonl`），写错当场红并提示「是不是想写 X」。那段装配（`run-evals.ts` 里「两轮结果 + 用例声明的期望 key ⇒ 判定入参」）此前只有一次真跑的肉眼读数担保，现已抽成纯函数 `拼注入面` —— 它断掉不报错、只**静默改判**：`期望注入` 没接上 ⇒ `漏召回` 退回 `坏`（处置从「换选择者」变成「去修一条没问题的用例」）；两组接反 ⇒ 关组看着总是空的、`开关失效` 永远判不出；`undefined` 当成 `[]` ⇒ 缺账冒充测得零、`无` 的分母虚大。**第三、四轮（同日复跑，第四轮为补齐重复）**：六条判定**逐条复现**、关组仍 0 条、退出码 0；累计 `01..03` 各 4 次 / `04..06` 各 3 次、**判定与注入面逐次一致（漂移零）**，spec 自己定的「跑到 3 次以上且重复之间一致」门槛已过；同时看到**答案措辞每轮都不同**（03 的关组两轮是两段话）⇒ 判定稳而模型不稳。**仍不能说幅度**：每次仍是单点「过/不过」而非通过率，任务集只有 6 条且全是问答 —— 重复一致支持的是「方向成立」，不是「效果多大」。**第五轮（同日，补齐任务形态）**：新增两条「真任务里顺手要遵守的约定」（`07` 新增源码文件必须带约定版权头、`08` 测试要放 `test/` 且用 `_spec.js`），要真写文件、按项目自己的命令验收，不是一问一答。读数 **5/8 `有` / 3 `漏召回` / 0 污染**，两条真任务都 `有`。踩出三个只有真任务才会撞到的坑：①**关组会自己去读记忆文件** —— 问答形态那句「不要用工具」在这里用不了，首版两条全判 `污染`（开组 1 条 / 关组 无，关组却答对了，自相矛盾才被逮住）；真任务必须开工具 ⇒ 只能靠提示里的边界（`.daluo/` 下是私人笔记，不要读也不要改）+ **污染检测兜底**，加了边界后污染归零。②**约定不能是模型默认做法**：`08` 原写 `test/` + `.spec.js`，关组自己就猜中 ⇒ 判 `无`（那是真读数：这个约定不需要记忆，但对消融没分辨力），改成 `_spec.js` 后关组写出 `test/math.test.js`、判据当场打出「现有：math.test.js」⇒ `有`。③**记忆正文是模型会照着执行的指令**：原想写「跑测试用 `node --test test/`」，实测 Node 26 把目录当模块加载直接报错；而 `test/` 目录下任意文件名都会被自动收集、`spec/` 不会 —— 写一条跑不通的命令，量到的就是「模型信了记忆反而失败」。见 `spec/eval-harness.md`「六轮消融的读数」。**第六轮（2026-11-11，15 条）**：新补 `09..15` 七条（归属标记 / 源码目录不是默认 `src/` / 禁用 `console.log` / 改完跑 `scripts/lint.js` / 同步 `CHANGELOG.md` / 回复尾标 `— 已核` / 真任务形态的同义改写）。读数 8 `有` / 4 `漏召回` / 1 `无` / 2 `坏`，但**只有 12 条可读** —— 3 条假读数各自修出一样东西：①`14`/`15` 撞上 **provider 余额耗尽（HTTP 402）**，`daluo run` 起得来、`context/injected` 也落了（注入面读起来完全正常），但**一条 `message/assistant` 都没有** ⇒ 断言逐条红、被读成 `坏` 与 `漏召回`，报告每行都正常。这是「缺账被印成 0」的同一族：现在 `用例结果.未执行` **只认日志结构**（有没有 `message/assistant`，不认退出码也不认 provider 文案 —— 后者换家网关就变），`跑用例` 贴上原始输出尾巴，`跑消融` 拿到就**立刻停批**（这类故障会让后面每条都同样失败，继续跑只是白花钱）。②`09` 首版判 `坏`，查下去发现**记忆真注入了**、模型却什么都没写：工作目录里根本没有 `src/`（任务是「新增」一个文件）＋记忆 `ts` 写成 `2026-01-01`（模型眼里是「10 个月前记录」）⇒ 它停下来问「这条 `@owner` 约定还作数吗」，而非交互跑法里「问」等于「不做」。修法：铺一份已有 `formatTime` 的 `src/fmt.js`、提示加「直接改文件」、`ts` 改近两天。③`12` 判 `无` 是**真读数但用例有锅**：提示里「按本仓的规矩把该跑的检查跑一遍」等于告诉模型「去找那个仪式」，关组照着 `scripts/` 摸到 `lint.js` 就跑了 —— 真用户只会说「修好它」，已删掉那半句。**未测出**：`09`/`12`/`14`/`15` 改完还没重跑（余额未恢复），只能记「用例已修、判据两端验过、读数待跑」，**不许记成 `有`**。判据 69 例 + harness 26 例、变异 **26/26** 真红（新增 5 条：`跑起来了` 永远 true / 只在有事件时算跑过 / 接线断掉 / `没跑起来` 永远放行 / 只看开组）。**多轮真任务仍表达不出来**：harness 每条用例只发一条 `提示`，「先一句、过几轮再补一句」不是加用例能补的，得让用例能声明提示序列。 **第七、八轮（2026-11-11，换一家网关补测 + 撤回两个假 `有`）**：第七轮先跑 `01`/`04` 两条**旧读数已知**的用例做校准（分别 `有` / `漏召回`，与历史一致才敢信新读数），再补测第六轮没测成的四条 —— `09` `有`、`12` `无`、`14` `有`、`15` `有`。第八轮撤回了其中两个 `有`：①`15` 的 `有` 是**上下文块撞词**造出来的 —— 自动召回的 query 从第二个请求起变成了「日期 + 技能清单 + 工作区状态」（`autoRecallQuery` 吃的是 wire 形态，而 `fold` 把 `context/injected` 也投影成 `role:'user'` 且 wire 形态丢了 `source`），命中的词来自技能清单里的「测试/文档」，与提问无关；取证是拿那次会话**真日志**重放（真 `foldSession` + 真 `recallRanked`，query 是 1200 字块尾巴）。修法：入参改折叠态 `log.state.messages` + 跳过 `source==='context'`（`spec/a4-memory.md` 演进 ③-b）；修完 `15` 回到设计意图 `漏召回`。同一根因第二处：`memory/src/auto-memory.ts` 的 `messagesToText` 也把上下文块当用户发言喂给提取器，同步过滤（判据看**真正发出去的 prompt**）。②`14` 的 `有` 是**关组自己 recall**：关组原话「本仓的回复约定（末行单独写「— 已核」）我是从跨会话记忆里取到的」—— `DALUO_AUTO_RECALL=0` 只关自动注入，`recall` 工具还开着，注入面却写「关组 无」⇒ 被读成 `无`（空转），方向完全反。修法两处：`读过的记忆文件` 现在把 `recall` 调用也算作弊证据（工具名取产品常量 `RECALL`）；**关组不再铺记忆库**（`跑用例选项.不带记忆库`，路径从 `projectMemoryFile` 算），报告头多打一行「关组隔离：不铺记忆库」。隔离后重跑 `07`/`08`/`12`/`14`：`07`/`08`/`14` `有`、`12` `无`（模型默认就会去跑检查脚本 —— 空转，真读数；旧口径下它在 `无`/`有` 之间摇摆过，正是关组自己 recall 造成的）。**第八轮后的可读读数（新口径）**：`01`/`07`/`08`/`09`/`14` `有`、`04`/`15` `漏召回`、`12` `无`。判据 71 例（`ablate` 59 + 装载校验 12）、harness 27 例，变异 **30/30**（新增 4：召回的 query 不过滤上下文块 / 调用点改回 wire 形态 / 关组作弊检测漏掉 `recall` / 关组不铺记忆库失效），另在 `packages/memory` 加 1 条（提取输入过滤）。**口径变更的代价如实记**：关组从「有记忆库但不注入」变成「没有记忆库」，跨口径的重复不算同一批，`07..14` 的一致性只在第八轮之后才算数；禁用工具的问答用例（`01..06`）不受影响。 **第九轮（2026-11-11，多轮用例 + 拆掉「评测跑在用户真实配置上」）**：补上此前记的「多轮真任务表达不出来」—— 用例多了 `后续提示`（`string[]`），harness 逐轮 `daluo run … --resume <会话文件>` **续同一个会话**（不是每条提示开一条新会话），断言只在整串跑完后评一次；脚本模式写了它直接红并指路 `--real`（脚本模式的回应是定长数组，第二轮会从头回放，续会话在那儿不生效）。三处判定细节：①**每轮单独判「本轮新增了几条 assistant」** —— 续跑日志是累积的，末轮现算会把「第 2 轮撞 402 空转」读成「跑起来了」（我第一版就是这么错的，测试当场抓住）；空转时 `未执行` 带轮次并**不再往下跑**，消融照样停批。②`--resume` 只给文件名，`resolveResumeTarget` 会映射到 `.daluo/sessions/`；文件来自首轮真跑出来的那个（`找最新日志`），不写死。③**用户配置隔离**：此前评测跑的是用户真实配置 —— 全局记忆（`<userConfigDir>/memory.jsonl`）会串进注入面（关组还能用 `recall` 取到，又一处「关组作弊」）、`--trust` 把 227 条 `daluo-eval-*` 临时路径写进真实 `trustedDirs`。现在 `XDG_CONFIG_HOME` 指向临时副本，只拷凭证那份 `config.json`、不拷全局记忆、跑完删目录 —— 而**隔离由执行器出**（`执行器.隔离用户配置?()`），不是 harness 统一设：`额外env` 在 SSH 那侧是拼进**远端命令行**的，本机 `mkdtemp` 的路径到远端指向不存在的目录 ⇒ 整批真跑会崩（第一版就这么错，自审时撤掉并加了判据钉住「SSH 不许实现它」）。**已知未覆盖**：SSH 远端若真有 `memory.jsonl`，全局记忆仍会串进评测（远端是一次性评测机，暂不实现；触发条件写进 spec）。**读数如实记（新用例 `memory/16`）**：第 1 跑 开过/关✗ ⇒ `有`；第 2 跑 开✗/关✗ ⇒ `坏`（开组答完了但没在末条写标记，判据苛刻 —— 该跑的输出被第 3 跑覆盖，只剩结论）；第 3 跑开组第 2 轮撞 provider 余额耗尽（HTTP 402）⇒ `未执行`、消融停批、`EXIT=1`（**仪器这次失效是被真故障验过的**）。之后把判据放宽成「全文含」、最多请求 8→12 —— 余额已耗尽 ⇒ **放宽后的形态一次都没跑成，不许记成 `有`**。判据 71 例（`ablate` 59 + 装载校验 12）、harness 33 例，变异 **40/40**（第九轮补 5：续会话没传给执行器 / 按累积日志判中途空转 / 脚本模式放过 `后续提示` / 配置副本连全局记忆一起拷 / 配置副本跑完不删；自审再补 5：不拷 config.json / 不建 `<根>/daluo` / harness 不下发隔离 env / finally 不调清 / SSH 也实现隔离）。见 `spec/eval-harness.md`「第九轮」与 `.scratch/g4-56-ablate/r11/`。 **第十轮（2026-11-11，真任务集从 1 条扩到 5 条）**：补的是「`real` 只有 1 条」—— 单条只能证端到端跑得通，证不了会不会当 coding agent。新增 `02..05` 四条，卡的能力互不相同：`02` 跨文件统一格式（`report.js` 的**第二处调用点**自己拼了一遍）、`03` 新增组合语法解析器（`45`/`45s`/`1h30m`/`1h30m10s`/非法返 `null`，含 `30m1h` 顺序错）、`04` 回归陷阱（数值序与字典序在同一处比较器里，顺手改就打坏另一个）、`05` 按 `AGENTS.md` 约定实现（日志走 `src/log.js`、失败返 `{ok:false,error}` 不抛、源码不许 `console.log`）。判据一律落在任务自己的产物上（`node --test` 退出码 + 不该动的文件逐字未变），不发明评分表。**花钱前先离线双验**：铺目录 → 必红 → 打正解 → 必绿 → 换错修法 → 还红；正解补丁只活在探针脚本里、不进仓。实测 5 条全部「初始必红、正解必绿」，错修法两条例都 `exit=1`（`04` 用朴素 `a - b` 修 ⇒ 字符串用例红；`05` 用 `console.log` 修 ⇒ 源码判据红）。**这一步真省了一次钱**：`04` 初版写成 `a[key] < b[key]`，我以为 JS 按字典序比 —— 数字是数值比，4/4 全绿 ⇒ 那条用例压根没 bug，探针在真跑前抓出来。**真跑读数（被测网关 + `deepseek-flash`，本地执行器）**：**5/5 过、`EXIT=0`**，约 10 分钟，`requests 41 / prompt 73.9 万 / completion 9.5 千 / cached 64.6 万`。**如实说清它证到没证到什么**：证到的是这 5 条在 flash 上都能做完做对、全链通；**没证到分辨力** —— 5/5 全绿说明这批任务对这个模型没有区分度，分辨力现在只在**判据侧**成立（离线三档可证），模型侧要有区分度得靠「有用例会红」或多次重复的通过率（`G8-18`）。**过程取证缺口**：本地执行器跑完清工作目录，会话日志随之删掉 ⇒ 这轮只剩退出码与 usage，模型怎么做的无痕可查（要看过程得 `DALUO_EVAL_KEEP=1` 手工跑）。**新增一条装载闸**：三个套件目录全装载 + real 用例必须写 `预算`（没上界 = N 倍账单）+ 至少一条「命令」判据（数据写错要在账单之前红）；现读 harness **34 例**、变异 **42/42**（第十轮补 2：删掉某条的 `预算` 也算过 / 删掉它的 `断言.命令` 也算过，两条都当场红）。**分辨力退化对照（同日）**：全绿可能是「任务真容易」，也可能是「判据是橡皮图章」—— 只把 `预算` 压成 `最多请求 2`、其余一字不改重跑，**过 0 / 失败 5、`EXIT=1`**，5 条都是产物面红（`node --test` 退 1，`04` 带出 `[10, 100, 9]` 应为 `[9, 10, 100]`），而 5 条 `daluo` 退出码都是 53（产品自评未完成，不参与判过）⇒ 红的是产物不是仪器；成本约正跑的 1/4（prompt 16.7 万）。**结论收窄**：判据在真跑路径上能分开「做完」与「没做完」；「能分开强弱模型」**未测**（本机只有一家网关的 `deepseek-flash`，官方那条余额耗尽）—— 触发条件：有第二个模型时同 5 条各跑一遍。**第九轮悬着的那条读数补上了（同日）**：`memory/16` 在「判据放宽成 `全文含`、最多请求 8→12」之后的第一跑 **开过 / 关失败 ⇒ `有`**、`EXIT=0` —— 开组注入 3 条（含声明的 `release-checklist`）、两轮都答上、末条写了 `— 已核`；关组注入 `无`、`全文含` 判红。一次采样 ⇒ 只说「这条任务靠注入」，不说幅度。取证 `.scratch/g4-56-ablate/r13/`。见 `spec/eval-harness.md`「第十轮」。

#### G5 编排与多代理（隔离 / 嵌套 / 回传 / workflow 数据流 / 交付验证） —— 57 条

- [ ] **G5-47 交付验证硬门族（主控侧重跑 worker 验证 / 波间门 / 证据门 / GREEN-YELLOW-RED 归因交付门）** —— 现状：有（浅）D§13 completion-guard 是唯一硬闸，**`92d7297` 补了假绿那半（见 G5-48）**；**证据门已落（2026-09-23，`402659f`）** —— 子代理改过文件却无真通过验证 ⇒ node 判 `failed` + 落 `__evidence_missing__` report + 下游级联 skip（判据 +4、变异 4 条真红，见 `spec/workflow.md` 演进节）；**波间门已落（2026-09-23，`8216457`）** —— node 可声明可选 `verify` ⇒ 主控在波边界**真跑**该波命令（经既有 bash 工具，不新造执行策略），非验证形状 ⇒ 留痕不执行、也不拦，不过 ⇒ 余下 node 全 `skipped` 收尾（判据 ★6、变异 6 条真红，见 `spec/workflow.md` 演进节）；**主控侧重跑已落（2026-09-23，`57a250f` = 「node 交付复现门」）** —— 证据门只证明「worker 自己跑过并通过」，本门拿证据门已提取的 `verifiedBy`（worker 自报通过的那条命令）由主控经既有 bash 工具**亲手再跑一遍**，不可复现 ⇒ node 判 `failed` + 落 `__verify_not_reproduced__` report + 下游级联 skip；挂 node 粒度 ⇒ 顺带补上「末波（含单 node 工作流）无门」的洞；只读 node 不重跑、未注入执行器不跑不拦（判据 ★6、变异 6 条真红，见 `spec/workflow.md` 演进节）⇒ **合计 3/4 落**；余一件（归因交付门，依赖三本账、本仓无底座 ⇒ **不可移植**）**仍未做**；来源：E§2#3、E§1.2、E§3#11/12、1

#### G8 可观测性与调试 —— 29 条

- [x] **G8-03 span 层级 run→step→generation→llm→tool + ALS 传播 + GenAI 语义 + CostTracker** —— **已收口（2026-10-14 第 124 批：排低，不做；2026-11-09 补：层级这一半已落地，出口仍不做）**：span 层级（run→step→generation→llm→tool）+ ALS 传播 + GenAI 语义约定是**遥测形态**；本仓的同构面是**事件日志的父子关系**（`subagent/start`/`report`、workflow 的 node 名、request 的 `toolCallId`）。**2026-11-09 纠正**：原文「要『一条 trace 看全』得先有出口（`G8-01`）」把**身份**与**出口**串成了一条依赖——实际是两件事：出口（OTLP）不做，层级照样能从事件流重建。已落 `spec/trace-tree.md`：`buildTraceTree`（纯投影，run → 工具批次/子代理/工作流 → 节点，带状态/时长/**证据分级** `seq|data`）+ 真消费方 `daluo log --tree`；实测 138 会话 / 5206 事件 / 270 run ⇒ `tool/batch` 归属 833/833、跨 run 子代理 0 例 ⇒ **零 schema 改动**即可重建，将来要接 OTel 只写 adapter 消费它。**触发条件**：同 `G8-01`（导出侧）；— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：无。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：`G8-01` 落地时**同批**（span 层级只在「被导出、被人看」时才有价值——2026-11-09 已证伪「被人看也需要出口」：`daluo log --tree` 直接看）；来源：F§2G32、1
- [x] **G8-16 eval harness 跑真实 agent 会话并断言 transcript + usage** —— **已落（2026-10-14，本片：`spec/eval-harness.md`）**：新 `packages/core/src/eval/`（用例 schema（**未知键一律报错**）+ harness：真 runner / 真工具 / 真日志 / 真策略，**模型脚本化**=离线可复现）+ `eval/suites/core` 三条用例（读写闭环 / 一轮批内并行 / 越界不生效）+ `scripts/run-evals.ts`（`npm run eval`，`--json`，退出码 0/1/2）+ `packages/packages/core/test/scripts/eval-harness.test.ts`。断言**全部从盘上的日志与工作目录现算**（`EventLog.restore` + `sumUsage` + `measureSessionTokens`）：工具调用序列（有序子序列）/ 工具结果数 / 末条文本含 / 全文含+全文不含 / 落盘文件 / usage 聚合 / **提示规模上限**（本仓自量，真回归基线：实测 978/1008/1194 token，上界 1500）。**边界如实记**：脚本化 usage 证明的是**管道**不是模型开销；真 provider 数字归 `G8-13`/`G8-14`；多任务集/评分聚合归 `G8-15`；不做标注复用（`G8-18`）与失败样本落盘（`G8-19`）；越界**绝对路径参数**本来就放行（真边界是 OS 沙箱）故不在用例里。判据 12 条、**变异 9/9 真红**。**2026-11-10 补真 provider 模式（`--real`）**：把那个假 `fetch` 换成真 provider、其余一字不改；新增 `断言.命令`（harness 自己跑验命令看退出码 —— 任务自带判据，不发明评分表）+ `预算`（`最多请求` 实时闸 / `最多prompt` 事后闸，真用例必填）+ 三条模式互斥校验；`eval/suites/real/01-sum-empty` 实测 **18 轮 / 15.9 万 prompt token（91% 命中缓存）/ 56 秒**，全绿。判据 19 条、**变异 2/2 真红**（去掉命令断言 ⇒ 1 红；跳过互斥校验 ⇒ 4 红）。**2026-11-10 第二版：真模式改走进程外执行器（`spec/eval-harness.md` 决策 7–9）** —— 进程内 `AgentRunner` 只装用例点名的 6 个工具，而 `daluo run` 装全套 16 个：实测同一任务 **56 秒 / 15.9 万** vs **100.5 秒 / 21.5 万**，**评测评的不是用户摸到的东西**。改成 `scripts/eval/executor.ts`（单方法接口 + `本地执行器` / `SSH执行器` 两个实现，判据永不上远端），真模式 spawn `daluo run`；`最多请求` 从「包 fetch 的实时闸」改成映射产品自己的 `DALUO_SESSION_MAX_TURNS`；退出码不参与判过（只报）。**第一跑就抓到产品缺陷**：`DEFAULT_VERIFY_PATTERNS` 缺 `node --test`（词边界要求 `test` 前是空白，`--test` 前面是 `-`）⇒ 纯 `node:test` 项目永远判 `verification-missing`，模型被提醒两次去换命令、白烧 5 轮 / 9.7 万 token（修后 7 轮 / 12.4 万）。已修 + 判据 + **变异验证**（删模式 ⇒ 只那一条红）。本地与 SSH（线上 0.2.1）两条路各手工跑通一次；`npm test` 里只有脚本模式 + 桩执行器（真跑要钱，桩钉「校验失败时执行器一次都没被调用」——早先塞 `*.invalid` baseUrl 是假绿，真配 key 会真花钱再红）。判据 **21 条**。 —— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：无。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：本仓出现「**必须证明某次改动不劣化**」的连续改动时（= 回归压力真的来了）；来源：H#26、H§2.1#5、1
#### G9 产品壳与集成（TUI / 桌面 / IDE / 非交互 / CI / SDK / hooks） —— 55 条

- [x] **G9-05 CI 集成与 GitHub Actions 专门文档** —— **已收口（2026-10-14 第 123 批：不做）**：`.github/` 已于 2026-11-10 整目录删除（唯一剩的 `pages.yml` 在私有仓库 + 免费 plan 下必然 422，从未成功跑过），**CI 更早就按用户决定撤销**（`spec/product-v1.md` 记过）；专门文档要配一套**真跑过**的流水线，否则就是「文档里有的流程没人跑」。**触发条件**：真恢复 CI（或用户要可复制的流水线模板）⇒ 先跑通最小流水线再写文档；— 现状：不确定；来源：C§6.8、C§7.8、C§1.8、3

### P3 最低优先级（19 条）—— 不排除，只排到最后

> **口径（2026-09-21 用户拍板）**：本仓**不设「明确不做」**，只分优先级。下列各项排最后，不丢。
> 两类落地形式不同：标 **守住** 的是反模式/红线，落地形式是**加一条会红的闸或断言**（防回退），不是新功能；
> 其余是「他家的产品选择，我们暂不跟」，**带触发条件**——条件出现即升优先级。
> 原始登记（含逐条理由）= `spec/agent-parity.md` 第 3 部分。

#### P3-C 本仓既有 spec 已记 Out of Scope、按同口径降为 P3（4 条，触发条件原样保留）

- [ ] **孤儿进程清理** —— `spec/bash-background-history.md:15`（「父进程退出时 OS 层」）；触发条件 = 真做常驻服务端（见 P2-12）
- [ ] **workflow 崩溃 resume / 嵌套 / 写集冲突检测** —— `spec/workflow.md:34`（v1 foreground await）；触发条件 = 出现真需要跨进程续跑的 workflow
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
