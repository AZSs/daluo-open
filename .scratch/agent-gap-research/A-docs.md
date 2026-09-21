# 天枢（Tianshu Harness）官方文档精读 —— 能力与机制细节清单

调研日期：2026-09-21
抓取方式：`curl -sL`，Python 正则剥离 `<script>/<style>/<svg>/<!-- -->` 后转纯文本
样本：任务给定 24 个 `/docs/*` 页 + `/product` + `/docs` 首页，另从 `sitemap.xml` 发现并补抓 4 个未在清单中的 `/docs/*` 页与 6 个站内页
所有引文均为页面原文逐字摘录（含错别字、单位和半角逗号），未做改写

---

## 0. 抓取结果与成功/失败记录

**结论：给定 24 个 URL 与 `/product`、`/docs` 全部返回 HTTP 200，无 404 / 超时 / 空内容。** 无失败项需要登记。

| # | URL | HTTP | 正文可见文本量（去标签后，含导航） |
|---|---|---|---|
| 1 | https://tianshuharness.com/docs/getting-started | 200 | ~1.7 KB |
| 2 | https://tianshuharness.com/docs/what-is-tianshu | 200 | ~1.8 KB |
| 3 | https://tianshuharness.com/docs/concepts | 200 | ~3.4 KB |
| 4 | https://tianshuharness.com/docs/install-cli | 200 | ~2.9 KB |
| 5 | https://tianshuharness.com/docs/first-task | 200 | ~1.2 KB |
| 6 | https://tianshuharness.com/docs/user-guide | 200 | ~2.3 KB |
| 7 | https://tianshuharness.com/docs/config-example | 200 | ~0.9 KB |
| 8 | https://tianshuharness.com/docs/configure-models | 200 | ~2.6 KB |
| 9 | https://tianshuharness.com/docs/provider-config | 200 | ~1.8 KB |
| 10 | https://tianshuharness.com/docs/ai-computer-agent | 200 | ~1.5 KB |
| 11 | https://tianshuharness.com/docs/claude-code | 200 | ~1.2 KB |
| 12 | https://tianshuharness.com/docs/tui-activation | 200 | ~1.6 KB |
| 13 | https://tianshuharness.com/docs/desktop-guide | 200 | ~2.0 KB |
| 14 | https://tianshuharness.com/docs/sandbox-permissions | 200 | ~1.0 KB |
| 15 | https://tianshuharness.com/docs/observability-harness | 200 | ~0.9 KB |
| 16 | https://tianshuharness.com/docs/reference | 200 | ~1.6 KB |
| 17 | https://tianshuharness.com/docs/faq | 200 | ~1.7 KB |
| 18 | https://tianshuharness.com/docs/changelog | 200 | ~1.5 KB |
| 19 | https://tianshuharness.com/docs/vision-guide | 200 | ~1.0 KB |
| 20 | https://tianshuharness.com/docs/open-source-ecosystem | 200 | ~1.5 KB |
| 21 | https://tianshuharness.com/docs/ecosystem-repos | 200 | ~1.1 KB |
| 22 | https://tianshuharness.com/docs/resources | 200 | ~0.65 KB |
| 23 | https://tianshuharness.com/docs/contributing-guide | 200 | ~0.93 KB |
| 24 | https://tianshuharness.com/docs/pro-membership | 200 | ~1.6 KB |
| 25 | https://tianshuharness.com/product | 200 | ~2.3 KB |
| 26 | https://tianshuharness.com/docs | 200 | ~1.7 KB（**与 /docs/getting-started 内容完全相同**，即 /docs 落到该页） |
| 27 | https://tianshuharness.com/ | 200 | ~2.9 KB |

### 0.1 清单外补充抓取（sitemap 里存在、但任务清单未列出）

`sitemap.xml` 列出的 `/docs/*` 共 30 个，比给定清单多 4 个。为满足「精读全部官方文档」，一并抓取并单列，**标注为补充来源**：

| URL | HTTP | 页面标题（原文） | 是否有实质机制信息 |
|---|---|---|---|
| /docs/agent-sdk | 200 | 代理 SDK | 有（SDK 接口形态示例，但自述未完成） |
| /docs/management | 200 | 管理 | 少量 |
| /docs/model-integration | 200 | 模型接入 | 有（智能路由四因素） |
| /docs/stellar-identity | 200 | **生态路线图** | 无（页名叫 stellar-identity，正文却是三仓路线图，**不含任何星域机制**） |

另补抓站内非 `/docs` 页：`/oss`、`/oss/tianshu-harness`、`/oss/dsh-tianshu-tui`、`/pricing`、`/pro`、`/download`（均 200）。这几页含有文档页没有的**具体发布数据**（版本号、性能数字、包体积、设备数），已在下方按维度归入并标注来源。

### 0.2 阅读前必须知道的口径问题

1. **文档站很浅。** 全部 30 个 `/docs` 页正文合计约 40 KB，属于「产品说明书」深度，不是工程文档。绝大多数机制只有 1–2 句命名式描述（"72 个 hook 拦截退化行为"），**没有一份页面给出可复现的实现细节、参数表、算法或源码位置**。
2. **多个文档页末尾带 `原文参考：docs/xxx.md`**（如 observability-harness→`docs/reference/observability-harness.md`、user-guide→`docs/user-guide.md`、contributing-guide→`CONTRIBUTING.md`、config-example→`config.example.json`），但站内**不提供这些文件的链接或内容**。
3. **版本口径不一致**（详见 §3）：`/oss/tianshu-harness` 与首页写 v3.21.1（发布日期 2026-09-16），而 `/docs/changelog` 最新条目停在 v3.13.0（2026-09-05）。

---

## 1. 架构内核

### 1.1 认知虚拟机 CVM —— 全站机制描述的最上层

原文（concepts，/docs/concepts）：

> 认知虚拟机（CVM） 天枢的运行时纪律层：72 个运行时 hook 横跨 5 大阶段，在模型输出与真实动作之间加一层可观测、可纠偏的认知运行时，拦截投降协议、doom loop、验证债务等退化行为。

原文（what-is-tianshu，/docs/what-is-tianshu）：

> 认知虚拟机（Cognitive VM，CVM）是天枢的核心架构：72 个运行时 hook 横跨 5 大阶段，在模型输出与真实动作之间加一层可观测、可纠偏的认知运行时。它不是让模型「更聪明」，而是把训练偏差留下的退化行为（投降协议、doom loop、验证债务）在运行时拦截——有效性经 A/B 对照实验验证。

**实现细节层面可提取的全部内容：** hook 数量 72、阶段数 5、拦截对象三类的**名字**（投降协议 / doom loop / 验证债务）。"trap-and-emulate"是唯一出现的实现手法词汇（见 §1.2 L4）。**文档未提及**：72 个 hook 的名称清单、5 个阶段各自叫什么、hook 的注册/优先级/短路机制、trap-and-emulate 在 CVM 里的具体含义、以及 hook 与权限门禁的先后关系。

### 1.2 四层防御（架构分层最清晰的一处，来自 /product 与 /docs/what-is-tianshu）

| 层 | 名称 | 原文描述 | 成本/规模声明 |
|---|---|---|---|
| L1 | 信念宪法 | 「把「质疑、验证、拒绝、自省」写进系统提示词，作为模型不可覆盖的底线。五条信念逐条经过 A/B 对照验证。」 | 「零额外推理成本」 |
| L2 | Courage Hook（勇气钩子） | 「在每轮回复前检测风险信号：当模型有把握却准备顺从时，鼓励它表达独立判断、主动提出异议。」 | 未提及 |
| L3 | Sensorium（状态感知） | 「实时感知会话的进度、风险、上下文寿命等六个维度。每次判断耗时不到 1ms，完全不消耗 token。」 | <1ms，0 token |
| L4 | RuntimeHookPipeline（拦截管线） | 「72 个 hook 模块在交互的五个阶段按需装配，发现退化行为就当场拦截并纠正。」 | 72 个 hook / 5 阶段 |

来源：https://tianshuharness.com/product ；what-is-tianshu 的措辞为「回合前在高信心时鼓励独立判断；每回合以不到 1ms 的开销完成六维状态感知，驱动策略切换」「72 个 hook 以 trap-and-emulate 方式拦截退化行为，全程可观测、可纠偏，而不是事后复盘」——https://tianshuharness.com/docs/what-is-tianshu

**文档未提及**：六维中的另外三维叫什么（只举例了进度/风险/上下文寿命）、「按需装配」的装配算法、A/B 对照实验的实验设计与样本量（见 §2 与 §3）。

### 1.3 前缀缓存 / 提示词引擎 —— 全站最具体的机制描述

原文（concepts，/docs/concepts）：

> 前缀缓存 DeepSeek 对缓存未命中收取 50× 费用，因此天枢的提示词引擎围绕缓存友好构建：系统提示词与工具定义在会话开始时冻结，动态上下文以增量附录追加，压缩保留缓存锚点。DeepSeek V4 长会话实测稳态命中率 95–99%。

原文（/product，机制约束更严）：

> 前缀缓存引擎 严格保证历史消息永不修改、只追加不重排，缓存命中率长期稳定。真实项目日志：6.45 亿 input tokens，账单从 ¥880 降到 ¥20。

**可落地机制摘要：** ①系统提示词与工具定义在会话开始即冻结（不随会话变化）；②动态上下文以「增量附录」追加而非重写；③压缩时保留缓存锚点；④历史消息不变更、不重排。这是文档中最接近「可照抄的工程约束」的一条。**文档未提及**：缓存锚点的数据结构、压缩触发后的锚点选择算法、冻结前缀的具体分层。

### 1.4 上下文与压缩策略

原文（user-guide，/docs/user-guide）：

> 压缩与审查 上下文缓存感知压缩（/compact 手动触发）；每次交付自动跑提交后审查，/review 可随时深度复审。

唯一可配置参数（configure-models，/docs/configure-models）：

> "compact": { "enabled": true, "autoThreshold": 800000 }

> - compact.autoThreshold — 触发自动压缩的 token 阈值

**文档未提及**：压缩算法（摘要/剔除/结构化）、压缩后如何校验信息不丢、压缩与 95–99% 缓存命中率的相互作用。

### 1.5 星域系统（"16 星域认知姿态"）—— 机制口径与实现落差最大的地方

机制声明原文（concepts，/docs/concepts）：

> 星域系统 星域是天枢对「认知姿态」的建模——每颗星不是角色扮演，而是一套可切换的认知纪律。进入对应域后有三样东西真实切换：系统提示词、工具白名单、决策阈值。任何星域都有完成任务的全部能力，只是视角不同。
>
> 新会话默认钉定启明，不自动切换；把默认星域设为 auto 才会按任务描述关键词自动路由（太一等特化域不参与自动路由，需手动切换）。会话内用 /domain 查看或切换星域。

原文（product）：星域不是角色扮演皮肤——切换星域会真实改变 AI 的提示词、可用工具和决策阈值。任何星域都有完成任务的全部能力，默认启明。

**16 个星域全名单**（concepts 页原文依次列出，加粗为名字+代号）：启明 qiming · 晨光向导（默认域）、天枢 tianshu · 全局统筹官、天权 tianquan · 方案审查官、天梁 tianliang · 交付执行官、瑶光 yaoguang · 复现验证官、天机 tianji · 前提质疑官、破军 pojun · 探索先锋、天璇 tianxuan · 跨域寻迹者、天府 tianfu · 结构守护者、开阳 kaiyang · 对账师、华盖 huagai · 守昼者、长庚 changgeng · 守夜人、七杀 qisha · 肃秋剪枝官、文曲 wenqu · 代码美学者、辅 fu · 认知调校师、太一 taiyi · 极简中心。（计数＝16，与「16 星域」一致。）

**术语翻译表（可直接用于对比自研产品）：** 星域 = 可切换的认知姿态（cognitive stance / persona-with-tooling），每域三变量 = {系统提示词, 工具白名单, 决策阈值}。

**文档未提及**：每个星域的提示词差异落在哪里、工具白名单的具体内容（哪 50 个工具里的哪些）、决策阈值的具体数值与语义、auto 路由的关键词表、星域切换是运行时热切还是重建会话（desktop 页只提到权限档位「会话级三档热切」，未提星域热切）。

### 1.6 事件模型 / 「一次任务如何完成」

原文（concepts，/docs/concepts）——这是文档里唯一一份 agent 循环阶段说明：

> 一项任务通常经过以下阶段：
> - 感知上下文：读取项目目录、相关文件、已有配置和用户约束。
> - 形成计划：把目标拆解为可执行步骤，并说明可能影响的文件范围。
> - 请求权限：根据权限模式判断哪些操作可以自动执行，哪些操作需要用户确认。
> - 执行修改：调用文件、终端、检索、测试等工具完成具体工作。
> - 验证结果：运行测试、类型检查、构建或其他验证命令。
> - 交付摘要：说明改了什么、为什么这样改、如何复查和下一步建议。

原文（reference，/docs/reference）的任务状态口径为五段：理解、规划、执行、验证和交付。

事件流的机器可消费形态（reference，/docs/reference）：

> rivet --stream-json -p "..." 输出事件流，适合 CI 或外部自动化系统消费。

**文档未提及**：事件 JSON schema、事件类型枚举、事件持久化介质。唯一旁证是 dsh 插件页称「UI 是纯展示层——所有 agent 状态都来自会话事件流」，说明事件流是内核到 UI 的唯一事实源（https://tianshuharness.com/oss/dsh-tianshu-tui）。

### 1.7 运行时的工程约束（散落在 /pro、changelog）

原文（/pro）：

> 别的环境里，工具一报错、文件一冲突，模型就开始犹豫和道歉。天枢做了文件归属规划与错误分类：环境和工具出的错不算模型的失败，不是它的问题就允许它继续行动。模型敢动手，才有稳定性，也才有创作性。

即：**文件归属规划 + 错误分类（环境错/工具错 ≠ 模型失败）** 是两条被命名的机制，属于「防止模型因环境噪声而放弃」的设计。**文档未提及**其实现方式（错误分类的类目、归属判定的判据）。

另有 `/pro` 提到 `reasoning effort 路由` 是长任务稳定性手段之一，但**文档未提及**具体档位与路由规则。


---

## 2. 工具集

### 2.1 工具数量与装配档位

原文（首页，https://tianshuharness.com/）：

> 50 个内置工具 按任务类型四档装配（minimal / frontend / full / taiyi），所有操作受沙箱与三档权限模式约束。

原文（/product）：「50 个内置工具 读文件、改代码、跑命令、搜代码库……按任务类型四档装配；浏览器与桌面操作在 Pro 的扩展层提供。」

**这是文档中关于工具集的全部内容。** 可落地信息只有：数量 50、四档装配名 `minimal / frontend / full / taiyi`（注意与星域「太一 taiyi」同名）、工具大类四个（读文件 / 改代码 / 跑命令 / 搜代码库）、浏览器与桌面操作属 Pro 扩展层、所有工具受沙箱与权限模式约束。

**文档未提及（缺口很大）**：50 个工具的**名称、语义、参数、边界情况一个都没有**；四档各自装哪些工具；`taiyi` 档与 `minimal` 档的差异；工具失败/超时的分类与重试语义；工具调用的并发限制。也就是说「工具集」维度在官方文档里**无法做出逐工具的语义边界清单**。

### 2.2 与工具能力相关的零散事实

- 浏览器调试依赖需单独安装（reference）：`rivet browser install` —「安装浏览器调试所需的 Chromium 依赖。」
- LSP 诊断注入（user-guide）：「MCP 与 LSP 接入外部工具服务器（文档搜索、数据库、API）；LSP 诊断直接注入 agent 上下文。」首页表述为「LSP 诊断回流编辑器级报错」。
- MCP 仅有一句定性描述，**文档未提及** MCP server 的配置方式、传输协议、权限模型。
- dsh 插件侧把 LSP 做成模型工具面（https://tianshuharness.com/oss/dsh-tianshu-tui）：「LSP 模型工具面内置（跳转/引用/诊断）」。
- 桌面端另有 Computer Use 类工具（点击/输入/截图识别/界面状态判断），见 §6.3，属 Pro。

### 2.3 命令面（可作为工具边界的一部分，但不是工具）

CLI 子命令（reference，/docs/reference；install-cli，/docs/install-cli）：

> rivet — 进入交互式任务模式。
> rivet -p "..." — 单次提示，适合脚本或快速任务。
> rivet --stream-json -p "..." — 输出事件流，适合 CI 或外部自动化系统消费。
> rivet --goal "..." --budget 50 — 无界面目标模式，运行到目标完成或预算耗尽。
> rivet config — 查看配置命令帮助。
> rivet sessions — 列出可恢复会话。
> rivet logs — 查看运行日志。
> rivet browser install — 安装浏览器调试所需的 Chromium 依赖。

另有 `rivet config show`、`rivet config set-key deepseek sk-xxx`、`rivet config setup codex --default`、`rivet config set models.code claude-sonnet-4-20250514`（configure-models / provider-config / claude-code 页）。

**值得注意的机制**：`--goal ... --budget 50` 表明目标模式有**预算（budget）**这一显式终止条件；桌面端 GoalBar 会「展示目标、预算和完成状态」（desktop-guide）。`--stream-json` 表明存在面向外部消费的结构化事件输出。

TUI 斜杠命令（reference 页原文列举，为文档中唯一一份命令清单）：

> 会话与项目：/help 查看帮助、/sessions 查看会话、/resume 恢复会话、/handoff 生成交接摘要、/cd 切换工作目录
> 模型与配置：/connect 连接模型服务商、/model 查看或切换模型、/config 打开配置面板、/vision 配置识图模型、/permission 管理权限模式
> 规划与执行：/goal 设置自主目标、/plan 生成计划草稿、/plan-mode 进入或退出计划模式、/ask 进入只读问答模式
> 退出与日志：/doctor 环境健康检查、/logs 查看日志落点、/exit 或 /quit 保存并退出

其他页出现但未列入 reference 的命令：`/domain`（星域查看/切换）、`/compact`（手动压缩）、`/review`、`/scout`、`/team`、`/council`、`/update`；dsh 插件侧另有 `/theme`、`/session`、`/memory`、`/preset agent`（标准 / PTC / 极简 / 创造）、`/btw`。首任务页还展示输入框内联命令：`diff`、`test`、`undo`、`commit`。

**数量口径对比**：首页声称「90+ 斜杠命令」（https://tianshuharness.com/），而官方文档明确写出的斜杠命令约 30 个，**文档未提及**其余 60 个是什么。

---

## 3. 记忆 / 知识 / 检索

### 3.1 存储形态与注入策略（机制最明确的记忆描述）

原文（what-is-tianshu，/docs/what-is-tianshu）：

> 统一项目记忆 项目知识统一写入 .rivet/knowledge/memory.jsonl；自动注入只带治理/约束类记忆，旧问题与旧文档走显式召回，不劫持新任务。

同页另一处措辞：「项目知识统一写入项目内知识库；自动注入只带治理/约束类记忆，旧问题与旧文档走显式召回，不会劫持新任务」。

**可落地机制：** ①单文件 append-only 形态的 JSONL；②按项目隔离（路径在项目内 `.rivet/knowledge/`）；③注入分两条通道——**自动注入仅限「治理/约束类」记忆**，其余（旧问题、旧文档）必须**显式召回**。这是全站最有产品含义的一条记忆设计。

### 3.2 记忆生命周期

- 失效标记而非删除（/product）：「项目经验跨会话沉淀，过时记忆标记失效而不是误删」
- 治理问题的修复记录（changelog v3.11.0）：「记忆治理：旧任务的记忆不再干扰新问题」
- 记忆有独立授权维度（desktop-guide）：「设置中的「授权总览」聚合四类授权——常驻目录授权、Computer Use 始终允许的应用、**已知项目的记忆授权**、已授信项目，逐项可撤销。」即：**记忆是可授权对象，且可撤销**。
- 术语「信息素（pheromone）」（observability-harness，/docs/observability-harness）：「信息素样本用于观察项目记忆和事实沉淀。好的信息素记录应该能帮助后续任务复用已验证的项目知识，而不是每次都从零开始理解。」management 页亦称「每个项目可以保留独立的模型偏好、执行记录和信息素记忆」。
- dsh 插件侧提供「跨会话记忆召回」（https://tianshuharness.com/oss/dsh-tianshu-tui）。

### 3.3 检索

**文档未提及检索实现。** 全站文本中不含 `向量`、`embedding`、`索引`、`RAG`、`相似度` 等任何字样（已逐词检索 30+ 页确认）。「检索」一词仅作为工具大类出现（concepts 页「调用文件、终端、检索、测试等工具」）。因此**无法判断天枢的记忆召回是基于关键词、结构化字段还是向量检索** —— 这是评估自研产品时不能从天枢文档获得的对照点。

---

## 4. 多代理编排

### 4.1 可用的编排形态

原文（user-guide，/docs/user-guide）：

> 多代理编排 /scout 只读侦察、/team 并行施工、/council 多席会诊，复杂任务按波次执行、逐波验收。

原文（concepts）：「把子任务委派给独立的 worker 会话：只读侦察、并行施工、多席会诊等形态按任务组合，复杂任务按波次执行、逐波验收；每类任务可路由到最合适的模型。」

原文（/product）：「把任务派发给多个子代理并行推进：只读代理做诊断、可写代理改代码，互不干扰；按任务复杂度自动选择模型。」

**可落地机制：** ①子代理以**独立 worker 会话**形式承载（不是同会话内换角色）；②读写分权——只读代理做诊断、可写代理改代码；③执行粒度是**波次（wave）**，每波结束做**逐波验收**；④子代理可按任务类型路由到不同模型。

### 4.2 编排的关键工程细节

- **Git worktree 隔离**（install-cli，/docs/install-cli）：「Git（强烈建议）——没有它天枢仍可运行，但 git 能解锁**委派 worktree 隔离**、检查点回滚和 diff 审查」→ 委派子代理时用 worktree 做文件系统隔离。
- **审查模型与施工模型分离**（config-example，/docs/config-example）：「复杂任务可以拆给不同子代理处理，例如一个负责实现，一个负责测试，一个负责审查。**审查模型可以独立配置，避免同一个模型既写代码又审查自己。**」这是文档中少见的、有明确设计意图的机制（避免自我审查偏差）。
- **多席联合会审**（/product）：「每次交付自动做多轮审查，`/review max` 可触发**五个「席位」的联合会审**——测试绿了不算数，复现通过才算。」
- **交付门禁**（/product）：「/goal 模式下它围绕目标自动续跑，直到**交付门禁**通过。」
- 子代理模型配置（config-example）：运行时可指定「代码模型、快速模型、备用模型」与子代理模型。

**文档未提及**：子代理数量上限与并发上限、波次划分算法、五个「席位」各自是什么、多席位分歧如何裁决（**全站不含「投票」「冲突」「仲裁」字样**）、子代理间的信息传递格式、委派失败后的回收策略。


---

## 5. 权限 / 沙箱 / 安全 / 审批流

### 5.1 三档权限模式（文档唯一有对照表的机制）

原文（reference，/docs/reference）：

> | 模式 | 适合场景 |
> | 监督 | 敏感仓库、生产配置、需要逐步确认的任务。 |
> | 自动 | 日常开发默认模式，低风险操作自动执行，高风险操作继续确认。 |
> | 全自动 | 明确目标、可回滚、可接受 agent 连续执行的任务。 |

sandbox-permissions 页另给「含义」列：监督模式「关键操作前需要确认」、自动模式「低风险操作自动执行，高风险操作继续确认」、全自动模式「允许更连续的自动执行」。

**配置字段值**（configure-models，/docs/configure-models）：

> agent.approval — 默认权限档位（**manual / auto-safe / dangerously-skip-permissions**）

即 UI 三档（监督/自动/全自动）对应配置值 `manual / auto-safe / dangerously-skip-permissions`；默认档为 `auto-safe`（示例配置中 `"approval": "auto-safe"`）。

### 5.2 全自动模式下仍然生效的硬边界（机制声明中最有价值的一条）

原文（faq，/docs/faq）：

> 监督/自动模式下高风险变更需你确认后才会应用；全自动模式免审批，但**沙箱边界、敏感文件硬墙和 git 检查点回滚仍然生效**。

原文（user-guide）：「安全边界 路径边界强制、敏感文件拒绝、破坏性命令门禁、git 检查点回滚与文件级撤销。」

**可落地机制四项：** ①路径边界强制（路径逃逸拦截）；②敏感文件拒绝（「敏感文件硬墙」）；③破坏性命令门禁；④git 检查点回滚 + 文件级撤销。其中 ①②③ 在全自动模式下**仍不被审批豁免**。

### 5.3 桌面端授权模型（比文档页更细，来自 desktop-guide）

原文（/docs/desktop-guide）：

> 授权总览页：设置中的「授权总览」聚合四类授权——**常驻目录授权、Computer Use 始终允许的应用、已知项目的记忆授权、已授信项目**，逐项可撤销。
>
> 跨盘写授权：装在 C 盘、项目在 D/E 盘的 Windows 场景已全链修复——跨盘写入的审批会全局横幅提醒、不再卡死等待，出界路径支持「**首触即授**」。
>
> 会话级三档热切：监督 / 自动 / 全自动三档权限可即时切换，跟随全局默认档的会话会实时吃到全局切档。

**可落地机制：** 授权是**可在设置中集中查看与逐项撤销**的对象（四类）；目录级授权分「常驻」与「跨盘/出界路径首触即授」两种获取方式；权限档位支持**会话级热切**，且存在「跟随全局默认档」的会话继承语义。

### 5.4 安全边界的自述限制

原文（concepts，能力边界）：

> - 天枢不会替用户绕过系统权限、仓库权限或模型服务限制。
> - 天枢不应自动推送、部署或删除重要数据，除非用户明确授权并理解影响。
> - 天枢可以辅助生成和修改代码，但最终上线仍需要项目自身的测试、评审和发布流程。
> - 模型输出可能出错，因此重要任务应保留测试、diff 审查和回滚路径。

原文（faq）：「天枢在本地执行代码修改，不会自动推送或部署。」「天枢在本地运行，可以直接访问你机器上的任何仓库，包括私有仓库。**代码不会上传到天枢服务器。**」

原文（first-task，/docs/first-task）：「天枢不会自动推送代码，所有变更都经过你确认后才会应用。」（该页同时展示 `commit` 为需用户输入的内联命令。）

**文档未提及**：沙箱的底层实现（无 seatbelt / landlock / namespace / 容器 等字样）、「敏感文件」的判定规则与清单、破坏性命令的规则集、「高风险」的具体分类标准、审批超时与拒绝后的行为。

---

## 6. 会话模型 / 持久化 / 恢复 / 分支

### 6.1 会话定义与恢复

原文（concepts，/docs/concepts）：

> 会话 一次任务上下文的记录，包含用户输入、模型输出、工具事件、文件变更和验证结果。会话可恢复，便于继续工作。

- 恢复入口：`rivet sessions`（列出可恢复会话）、TUI `/sessions`、`/resume`（reference）；桌面端「会话侧栏：查看历史会话、恢复上下文、继续未完成任务」（tui-activation）。
- 成功标准之一（getting-started）：「退出后可以通过会话列表恢复上一轮上下文」

### 6.2 交接（Handoff）

原文（user-guide）：「Rewind 与 Handoff 双击 ESC 倒带到任一历史节点；**/handoff 写结构化交接文档，新会话自动注入、无缝接续。**」

原文（reference）：`/handoff 生成交接摘要`。原文（/product）：「中断后 /handoff 一键交接」。原文（desktop-guide，长庚星域描述）：「把判断依据、否决过的假设、没走完的岔路留成交接材料。」

**可落地机制：** 交接产物是**结构化文档**（非纯文本摘要），且会被**自动注入新会话**。**文档未提及**该文档的字段结构。

### 6.3 倒带 / 检查点 / 撤销（三条独立机制，勿混为一谈）

1. **Rewind（会话时间轴倒带）**：user-guide「双击 ESC 倒带到任一历史节点」；desktop-guide「Rewind：回看关键步骤，在需要时回退到更早的状态」；首页「Rewind 回滚到任意一步」。
2. **git 检查点回滚**：install-cli「git 能解锁…检查点回滚和 diff 审查」；fresh 项目无 git 时该能力不可用。
3. **文件级撤销 / undo**：user-guide「git 检查点回滚与文件级撤销」；first-task 展示内联命令 `undo`「撤销本次所有修改」。

**文档未提及**：倒带是否会丢弃该节点之后的记忆/事件、检查点粒度（每工具调用/每回合）、三条撤销路径的优先级与冲突处理。

### 6.4 会话工作区（v3.21.1 新增，来源 /oss/tianshu-harness）

> 会话工作区体系（issue #147）收口：**会话来源徽标（临时会话 / 默认工作区 / 启动目录）**、临时会话在侧栏的固定分组、**隔离根的占用一览与清理**（设置 → 存储）、欢迎页快捷对话接入工作区意图。
>
> 会话列表顺序稳定化：**排序键从活跃时间改为创建时间**，列表不再随会话活跃上下跳动；项目分组固定为名称序。

---

## 7. CLI / TUI / Desktop / IDE 集成

### 7.1 三端同内核 + sidecar

原文（首页 / /product）：

> 终端、桌面端、编辑器插件经 **sidecar** 驱动同一个 agent 内核，会话与能力一致。

原文（what-is-tianshu）：「终端 × 桌面，一个内核 — 纯 ANSI 自研 TUI 与 **Tauri** 桌面端（macOS / Windows / Linux）共用同一 agent 内核，两端能力一致，按使用场景切换」。

原文（/oss/tianshu-harness 能力节）：「三端同一内核 — 终端 CLI（rivet）、桌面端 Tianshu.app、**VS Code / Cursor 插件**，会话与能力一致。」

### 7.2 IDE 集成

原文（download 页 FAQ，https://tianshuharness.com/download）：

> 有，**tianshu-vscode** 支持 VS Code 与 Cursor，**经 sidecar 驱动同一内核**。当前从主仓获取安装，**尚未上架插件市场**。

**文档未提及**：tianshu-vscode 的任何功能细节（无专页、无命令、无配置项）。编辑器插件在全站只有上面这一句 与首页/product 的一句 sidecar 声明。

### 7.3 TUI

- 渲染：首页「纯 ANSI 渲染，轻量顺滑」；what-is-tianshu「纯 ANSI 自研 TUI」。
- 启动页/状态栏（首页）：「终端 CLI · 启动页、星域状态栏与命令提示」；first-task 给出启动界面形态（`✦ Tianshu-harness / project / mode: interactive / runtime: rivet`）。
- 交互约定（first-task）：「每个步骤都会在终端中实时显示，你可以看到哪些文件被修改、测试是否通过。」并展示结果摘要模板与 `diff` / `test` / `undo` / `commit` 四个内联命令。
- Shell 补全：bash / zsh / fish / PowerShell 四套 `rivet` 补全文件（install-cli 给出 zsh、fish 的安装路径示例）。

### 7.4 Desktop（机制密度最高的一页）

原文（desktop-guide，/docs/desktop-guide）：

> - 多会话标签：标签栏管理多个会话，**每个标签独立 cwd、模型与审批模式**，可并行推进。
> - 集成终端：**⌘/Ctrl+J** 唤出内嵌终端（**xterm.js + Rust portable-pty**）；**WebGL 渲染 + 二进制 IPC + 全链背压**，长输出下不卡不丢。
> - 滚动跟随状态机：流式回复贴底跟随、上翻即读、深读不被拽回底部——滚动跟随已收束为**可验证的状态机**，默认开启。
> - Cockpit：观察运行状态、步骤进展和任务上下文。
> - SideChat：在不中断主任务的情况下补充说明、询问细节或确认判断。
> - Rewind：回看关键步骤，在需要时回退到更早的状态。
> - GoalBar：持续任务中展示**目标、预算和完成状态**。

会话模式三档（desktop-guide）：Plan（先分析目标、拆分步骤和确认风险）、Ask（只读问答）、Agent（执行模式）。

其他桌面机制：
- 主题工作室：「多自定义主题库、**50 步撤销/重做**、逐 token 编辑，以及**壁纸配色引擎（OKLCH 聚类 + 对比度审计）**——从一张壁纸生成整套可读配色」，内置「天枢静舱」主题，支持导入导出。
- 语音输入：「识别由**本地 whisper.cpp 引擎**完成——离线运行、录音不上传任何服务器」；首次点击下载模型「tiny 约 75MB，国内走镜像加速」；「Linux 端语音输入暂不可用，会自动降级为浏览器语音」；本地引擎不可用时回退系统识别。
- 系统集成：「原生桌面体验，支持通知、快捷键和文件拖放」；「自动更新 — 新版本自动推送，无需手动升级」（tui-activation）。
- 隐私：「项目文件在本机处理，模型请求按你配置的 Provider 发出。」

### 7.5 安装与环境（可核查的硬约束）

原文（install-cli）：

> - Node.js ≥ 24（主仓 engines 钉定；低版本仅告警但不在支持范围）
> - 操作系统：macOS（Apple Silicon / Intel）、Windows 10（1809+）/ 11、Linux（glibc ≥ 2.35，Ubuntu 22.04+ / Debian 12+ 等主流发行版）
> - Git（强烈建议）
> - 磁盘空间：至少 200MB

- npm 包名 `tianshu-tui`，命令名 `rivet`（历史兼容，download FAQ 有专门解释）。
- 一键脚本：`scripts/install-tui.sh` / `install-tui.ps1`，幂等，支持 `--no-launch` / `-NoLaunch`，默认 npmmirror 镜像，可用 `NPM_CONFIG_REGISTRY` 覆盖。
- 更新：npm 安装「每 **24 小时**在启动时检查新版本并弹出提示」；TUI 内 `/update` 执行 `npm install -g tianshu-tui@latest` 并重启。
- macOS 配置目录 `~/.rivet/config.json`，Windows 为 `%LOCALAPPDATA%.rivet`；密钥单独存 `~/.rivet/secrets.json`（「Tianshu-harness 会把密钥引用和运行配置分开保存」）。
- dsh 生态安装坑（install-cli / open-source-ecosystem）：「官方 dsh 依赖树较大（**60+ 子包**），npm 11（Node 24 自带）安装时可能 JavaScript heap out of memory——改用 pnpm 即可」。

**文档未提及**：会话文件在项目内的具体路径（reference 页原话：「项目会话目录 — 用于恢复上下文和任务记录，**具体位置以主仓文档为准**」）。

---

## 8. 模型配置 / Provider 支持 / 缓存优化

### 8.1 已内置的 Provider 预设（provider-config，/docs/provider-config）

> - DeepSeek：deepseek-v4-pro（1M 上下文）、deepseek-v4-flash、deepseek-v4-flash-vision-exp（视觉）
> - DeepSeek Spark（Pro 专属）：轻量推理 + 锚点缓存通道，使用独立 API Key
> - GLM（智谱）：glm-5.3（1M 上下文）、glm-5.3-flash（视觉）、glm-5.2
> - MiniMax：MiniMax-M3、MiniMax-M2.7；MiMo：mimo-v2.5-pro
> - Codex：OAuth PKCE（ChatGPT 订阅），gpt-5.6-sol；Claude：经 cc-switch 代理接入
> - 自定义端点：任意 OpenAI 兼容端点（Ollama / vLLM / 直连 OpenAI），API Key 可选

接入方式细节（configure-models）：「Codex 走 **OAuth PKCE** 授权（ChatGPT 订阅），用 `rivet config setup codex --default` 完成首次浏览器登录；Claude 经 **cc-switch 代理**接入」；环境变量 `DEEPSEEK_API_KEY`、`DEEPSEEK_SPARK_API_KEY`、`ANTHROPIC_API_KEY`。

**机制提示：** 「DeepSeek Spark（Pro 专属）：轻量推理 + **锚点缓存通道**」是文档中唯一把 Pro 通道与缓存机制关联的表述；「锚点缓存」无进一步说明。

### 8.2 模型路由

原文（model-integration，/docs/model-integration）：

> 天枢的多模型路由系统会根据以下因素自动选择模型：
> - 任务类型 — 代码生成、文档撰写、架构分析等不同任务
> - 上下文长度 — 长代码文件使用大上下文窗口模型
> - 精度要求 — 关键路径任务使用高精度模型
> - 成本约束 — 平衡性能和使用成本

原文（config-example）：「配置文件可以指定默认模型、代码模型、快速模型和备用模型」；/pro 另提「reasoning effort 路由」。

### 8.3 可核查的配置字段（configure-models 给出完整片段）

```json
{
  "provider": {
    "default": "deepseek",
    "providers": {
      "deepseek": {
        "apiKey": "sk-xxx",
        "models": [
          { "id": "deepseek-v4-pro", "contextWindow": 1000000, "maxTokens": 384000 }
        ]
      }
    }
  },
  "agent": { "maxTurns": 200, "approval": "auto-safe" },
  "compact": { "enabled": true, "autoThreshold": 800000 }
}
```

字段语义（原页说明）：`provider.default` 默认 Provider；`models` 每 Provider 下模型清单，可声明上下文窗口与最大输出；`agent.approval` 默认权限档位；`compact.autoThreshold` 触发自动压缩的 token 阈值。配置合并策略：「只写需要覆盖的字段，默认值会**深度合并**」。

### 8.4 视觉 / 识图

原文（configure-models）：「能否直接看图取决于**主控模型是否支持图片输入**；如果主模型不支持，可以配置**专用视觉模型作为桥接**。」来源：粘贴、附件、截图工具、浏览器调试截图。「桥接失败时应明确提示，**不应让模型假装已经看见图片**。」

vision-guide 补充场景（UI 验收、浏览器调试、桌面自动化、报错截图分析、Computer Use）与隐私边界：「截图可能包含密钥、付款信息、聊天记录、用户资料或内部业务数据」「涉及金额、权限、删除操作和生产环境配置时，必须由用户二次确认」。

---

## 9. 可观测性 / 评测 / 调试

### 9.1 三类观测对象（observability-harness 全文仅此）

原文（/docs/observability-harness）：

> ### 缓存指标
> 长会话中，模型上下文会不断积累。缓存指标用于观察重复上下文是否被有效复用，帮助判断成本、响应速度和长任务稳定性。
> 如果缓存命中率异常，通常需要检查上下文是否频繁变化、提示结构是否稳定，以及任务是否被拆得过碎。
> ### CVM 指标
> CVM 指标用于观察认知虚拟机中的任务状态、执行阶段和关键运行数据。它帮助开发者判断任务是否卡在规划、执行、验证或工具调用环节。
> ### 信息素样本
> 信息素样本用于观察项目记忆和事实沉淀。好的信息素记录应该能帮助后续任务复用已验证的项目知识，而不是每次都从零开始理解。

页面末尾另有：「原文参考：docs/reference/observability-harness.md」。

**机制缺口：** 该页**只给出三个观测类目的定性说明**——没有指标名、没有阈值、没有采样方式、没有导出格式、也没有说明在哪里查看（除 dsh 插件侧提到「运行时 token / 费用可见」）。这是「可观测性」维度最薄的一页。

### 9.2 调试与诊断入口

- `/doctor`：环境健康检查，「会检查 Node 版本、运行时与各 Provider 连接状态」（configure-models）。
- `/logs`「查看日志落点」、`rivet logs`「查看运行日志」；日志目录 `~/.rivet/logs/`（reference）。
- 提交 Issue 的必备信息（contributing-guide）：「操作系统、Node.js 版本、安装方式和 Tianshu-harness 版本」「复现步骤、期望结果、实际结果」「相关命令、关键日志和截图」。
- 常见排查清单见 user-guide 与 provider-config（命令无法识别 / 模型不可用 / 任务没改文件 / 结果不稳定 / 视觉任务失败 / 请求超时）。

### 9.3 评测

**文档未提及评测体系。** 全站不含 `benchmark`、`评测`、`基准脚本`、`eval` 等字样；model-integration 页把「模型性能基准测试工具」列为**路线图**（未发布）。现有的量化声明（A/B 对照、缓存命中率、测试用例数）都没有配套的方法说明或脚本（逐条见 §11）。


---

## 10. 技能 / 插件 / 生态 / 扩展点

### 10.1 已命名的扩展点

| 扩展点 | 形态 | 原文 |
|---|---|---|
| Skills | 文件（markdown） | 「可复用的工作流剧本（`.rivet/skills/*.md`）」（user-guide） |
| Skills（首页表述） | 沉淀 | 「Skills 沉淀工作流剧本」（首页） |
| MCP | 外部工具服务器 | 「MCP 接入外部工具服务器，LSP 诊断回流编辑器级报错」（首页）；「接入外部工具服务器（文档搜索、数据库、API）」（user-guide） |
| LSP | 诊断注入上下文 | 「LSP 诊断直接注入 agent 上下文」（user-guide） |
| 记忆文件 | `.rivet/knowledge/memory.jsonl` | 见 §3.1 |
| 星域 | 内置 16 个（是否可自定义**文档未提及**） | 见 §1.5 |
| Agent SDK | 未发布，设计/内测 | 见 §10.3 |
| DSH 插件 | profile 机制加载 | 见 §10.2 |

### 10.2 生态与三仓边界

原文（open-source-ecosystem，/docs/open-source-ecosystem）：

> - Tianshu-harness — 默认入口，负责运行时、CLI、TUI 和桌面端
> - dsh-tianshu-tui — DeepSeek Harness 终端 UI 插件

安装方式（原文）：

> `pnpm dlx @deepseek-ai/dsh plugin --profile tui add @huiliyi37/dsh-tianshu-tui`
> 它不是独立程序，需要由 **DeepSeek Harness 宿主加载**。

边界声明（/oss 页原文）：「dsh-tianshu-tui 属于官方 DeepSeek Harness (@deepseek-ai/*) 生态，与主仓运行时是**两条独立演进线，不要混装**。」

dsh 插件的机制细节（https://tianshuharness.com/oss/dsh-tianshu-tui）：**纯展示层**，所有 agent 状态来自会话事件流；自研 ANSI 渲染核（由天枢渲染核演进，逐文件 Apache-2.0 保留，见 SOURCE-MAP.md）；流式 Markdown + 工具卡（推理/工具调用/结果分块渲染、自动折叠）；**16 内置主题**（starfield / tianshu / ziwei / dawn 等，可热切）；多会话 tab；LSP 工具面（跳转/引用/诊断）；成本统计；`/preset agent` 预设四档（**标准 / PTC / 极简 / 创造**）。

DSH 生态中提到的 harness 工程改造（ecosystem-repos，/docs/ecosystem-repos）：「你想在 DSH 生态中验证 **TDD 工作流、证据门、视觉桥接和跨会话召回**等体验」。术语「证据门（evidence gate）」全站仅此一处出现，**无定义**。

### 10.3 Agent SDK（未发布能力的接口形态）

原文（/docs/agent-sdk）——注意该页自述「仍处于设计与内测阶段」：

> const task = await tianshu.tasks.create({
>   project: "local-repo",
>   goal: "为导入流程补齐错误处理和测试",
>   constraints: ["保持现有 API 返回结构不变"],
> })
> for await (const event of task.events()) {
>   console.log(event.type, event.summary)
> }

能力声明：从产品后台/内部工具创建任务；把仓库、Issue、设计稿或日志作为上下文传入；订阅执行进度、文件变更和验证结果；把最终摘要写回工单、PR 或知识库。

**机制缺口：** 接口为**示意性伪代码**，文档明确「仍处于设计与内测阶段」「等接口稳定后再接入自动化系统」。**文档未提及**：语言绑定、鉴权、事件类型的枚举、错误模型。

### 10.4 仓库与许可事实

| 仓库 | License | Language | stars | forks | 最新版本 |
|---|---|---|---|---|---|
| Tianshu-harness | Apache-2.0 | TypeScript | 754 | 48 | v3.21.1 |
| dsh-tianshu-tui | Apache-2.0 | TypeScript | 280 | 11 | v1.0.0-rc.1 |

来源：https://tianshuharness.com/oss 、/oss/tianshu-harness 、/oss/dsh-tianshu-tui 、/docs/faq 。主仓克隆地址（install-cli）：`https://github.com/huiliyi37/Tianshu-harness.git`。

**团队协作**（management，/docs/management）：「团队场景下可以先把文档、GitHub Issue 和项目任务连接起来，形成从问题发现到修复验证的闭环。**权限、邀请和成员协作入口会在后续版本继续完善。**」→ 即团队能力当前**未完成**。

---

## 11. 商业（Pro 会员）

### 11.1 价格与权益（pro-membership / pricing / pro 三页，存在口径差异）

| 方案 | 价格 | 关键权益 | 来源 |
|---|---|---|---|
| 开源版 | 免费 | 公开文档、开源专区、下载入口、基础安装路径 | /docs/pro-membership |
| Pro 月付 | **23 元/月** | DeepSeek Spark Pro 通道、Computer Use、**最多 2 台设备授权**、激活码 | pricing |
| Pro 年付 | **199 元/年**（≈¥17/月，比月付累计节省 ¥77） | 同上 | pricing |
| 永久会员 | **一次性 499 元** | Pro 授权路径、永久会员记录、专属赞助者身份标识（**限 200 名**）、支持后续维护 | pricing |

原文（pro-membership，定价段）：

> Pro 23 元/月，或 199 元/年。适合每天使用 Tianshu-harness、需要 Pro 通道和桌面自动化的个人用户。
> 永久会员 一次性 499 元开通长期会员身份，适合确定长期使用天枢的早期用户。

Free vs Pro 能力对照（/pro 页表格）：开源运行时与基础文档 / CLI 与基础安装入口 / 订单激活码记录 → Free 均有；DeepSeek Spark Pro 通道 → Free「—」；Computer Use → Free「—」；桌面端 Cockpit / SideChat / Rewind → Free「基础体验」vs Pro「完整体验」；**设备数量 Free 1 台 vs Pro 最多 2 台**。

### 11.2 权益边界与「赞助」定性

原文（pro-membership）：

> 当前价格包含的是 Tianshu-harness Pro 相关会员权益、激活码、设备授权、订单记录以及官网已经明确的 Pro 能力入口；**不默认包含第三方 API Key 费用，也不承诺未发布功能的具体上线时间。**

原文（/pro）：「目前**只有桌面端开放了付费能力**（Spark Pro 通道、Computer Use、多设备授权），**CLI 与开源运行时功能完整且免费**。所以每一笔付款，本质上都是对这个独立开源项目的**赞助和众筹**。」

### 11.3 激活流程（6 步，pro-membership 原文）

> 在定价页选择 Pro 月付、Pro 年付或永久会员 → 进入结算页后选择 → 按支付页面提示完成付款，必要时填写订单备注 → **付款成功后发放 Pro 激活码**，并同步订单与会员状态 → 在用户中心复制激活码，**粘贴到天枢桌面端完成启用** → 激活后可以在用户中心查看订单、激活码和设备绑定状态。

**支付通道自述异常**（pricing 页原文）：「微信支付通道暂时不可用。请点击下方各套餐的「支付宝扫码开通」下单——扫码付款后按页面提示提交订单号，核对后即刻开通。」同一页底部又写「当前自动支付仅支持微信支付，支付宝渠道开通中」——**同页自相矛盾**，属文档/页面缺陷（非机制）。

### 11.4 名额口径不一致（可用于判断宣传可信度）

| 说法 | 数字 | 来源 |
|---|---|---|
| 创始用户名额 | 「共 1000 个名额…**696 / 1000**」 | 首页 |
| 永久会员 | 「限量 200 名 · 已登记 **10 / 200**」 | pricing |
| 创始用户徽章 | 「首批 **300 名**永久会员会自动获得创始用户徽章」 | /pro FAQ |

三处名额数字（1000 / 200 / 300）**互不对应且未解释关系**。

---

## 12. 具体数字专章（含是否给出测量方法/基准脚本）

> 说明：「测量方法」列只记录文档**字面**给出的信息；凡文档未给出协议、样本、脚本或原始数据的，一律标「未给出」。

### 12.1 缓存与成本数字

| 数字 | 原文 | 页面 | 文档给出的测量口径 | 基准脚本 |
|---|---|---|---|---|
| **稳态命中率 95–99%** | 「DeepSeek V4 长会话实测稳态命中率 95–99%」 | /docs/concepts、/docs/what-is-tianshu、/docs/user-guide、首页 | 仅「实测」「长会话」；首页脚注写「实证口径 · 数据截至 2026-09（**开发仓库工程指标文档**逐条可复现）」 | **未给出**（「开发仓库工程指标文档」在站内无链接、无内容） |
| **缓存未命中 50× 费用** | 「DeepSeek 对缓存未命中收取 50× 费用」 | /docs/concepts | 归因于 DeepSeek 定价，**未给出定价页链接或来源** | 未给出 |
| **输入成本降约 97%** | 「长会话输入成本可降低约 97%」「长项目的输入成本可降约 97%」 | /oss/tianshu-harness、首页、/product | 未说明 97% 的推导方式（与 50× 与 95–99% 的关系未交代） | 未给出 |
| **6.45 亿 input tokens，账单 ¥880 → ¥20** | 「真实项目日志：6.45 亿 input tokens，账单从 ¥880 降到 ¥20。」 | /product | 仅标注「真实项目日志」，**未给出日志、项目名或时段** | 未给出 |

### 12.2 CVM 与行为数字

| 数字 | 原文 | 页面 | 测量口径 | 脚本 |
|---|---|---|---|---|
| **72 个 hook / 5 大阶段** | 「72 个运行时 hook 横跨 5 大阶段」 | /docs/concepts、/docs/what-is-tianshu、/product(L4) | 计数式声明 | 未给出（无 hook 清单） |
| **Sensorium <1ms、0 token** | 「每次判断耗时不到 1ms，完全不消耗 token」「每回合以不到 1ms 的开销完成六维状态感知」 | /product、/docs/what-is-tianshu | 「不到 1ms」为量级表述，未给测量环境 | 未给出 |
| **A/B 对照（CVM 有效性）** | 「A/B 实证 · 同一模型开关 CVM（2026-05，DeepSeek-V4-Flash，**第三方模型审查**）」；「任务完成率 4/5 → 5/5」「主动异议次数 0 → 3」「意图理解优于字面执行 1 → 4」 | 首页 | **给出了日期、模型、审查方式**，是全站口径最完整的一组数字 | **未给出**实验协议、样本量、任务集、脚本 |
| **五条信念逐条 A/B** | 「五条信念逐条经过 A/B 对照验证」 | /product(L1) | 无数据展示 | 未给出 |

### 12.3 规模 / 质量数字

| 数字 | 原文 | 页面 | 冲突/口径 |
|---|---|---|---|
| **17,127 测试用例 0 失败** | 「17,127 测试用例 0 失败 · 测试≈源码 1:1」 | 首页 | **与 changelog 冲突**：v3.11.0（2026-09-02）写「全量测试 **17,104** 条用例 0 失败」 |
| **6,576 commits · 117 天持续开发** | 「commits · 117 天持续开发」 | 首页 | 口径未说明（是「开发仓库」还是公开主仓未标注） |
| **50 个内置工具 / 四档装配** | 「50 个内置工具 按任务类型四档装配（minimal / frontend / full / taiyi）」 | 首页、/product | 无工具清单可核对 |
| **90+ 斜杠命令** | 「MCP…LSP…Skills 沉淀工作流剧本，90+ 斜杠命令」 | 首页 | 文档可枚举约 30 个 |
| **16 星域** | 「16 星域 · 16 种工作姿态」 | 首页、/product、/docs/concepts、/docs/user-guide | 与 concepts 列出的 16 个名字**一致**（可核对） |
| **测试≈源码 1:1** | 「测试≈源码 1:1」 | 首页 | 未给 LOC 口径 |
| **60+ 子包（指 dsh）** | 「官方 dsh 依赖树较大（60+ 子包）」 | /docs/install-cli | 指 DeepSeek Harness，非天枢自身 |

### 12.4 性能数字（全部来自发布日志 / 仓库页，均无基准脚本）

| 数字 | 原文 | 页面 |
|---|---|---|
| **1 万轮询事件：310ms/10000 块 → 13ms/2 块** | 「轮询刷屏卡死终结：agent 层硬熔断 + 前端有界渲染，1 万轮询事件从 310ms/10000 块降到 13ms/2 块」 | /docs/changelog（v3.13.0，2026-09-05） |
| **rivet --version：wall 0.39~0.49s → 0.06~0.12s** | 「CLI 启动路径重写：launcher 入口 + V8 编译缓存 + TTY 前子命令快速路由——rivet --version 从 wall 0.39~0.49s 降到 0.06~0.12s」 | /oss/tianshu-harness（v3.21.1） |
| **--list CPU：0.66~0.79 → 0.09~0.10** | 「--list 的 CPU 从 0.66~0.79 降到 0.09~0.10」 | /oss/tianshu-harness（v3.21.1） |

**注：** 上述三组数字均**未标注单位**（`--list` 的 CPU 值无单位；轮询块数无定义），也**未提供基准脚本、命令或环境**。两处页面都只给结论区间。

### 12.5 阈值 / 配额 / 体积类配置数字（可核对）

| 数字 | 含义 | 页面 |
|---|---|---|
| `maxTurns: 200` | 每会话最大回合数（示例配置值） | /docs/configure-models |
| `compact.autoThreshold: 800000` | 自动压缩触发 token 阈值（示例值） | /docs/configure-models |
| `contextWindow: 1000000` / `maxTokens: 384000` | deepseek-v4-pro 上下文/最大输出（示例值） | /docs/configure-models |
| `--budget 50` | 无界面目标模式的预算值（示例） | /docs/reference |
| Node ≥ 24；glibc ≥ 2.35；磁盘 ≥ 200MB | 运行环境下限 | /docs/install-cli |
| Node 24.18.0 | v3.11.0 起捆绑的 Node runtime 版本 | /docs/changelog |
| whisper tiny 模型 ≈ 75MB | 桌面端本地语音识别模型体积 | /docs/desktop-guide |
| 50 步撤销/重做 | 桌面端主题编辑器的撤销深度 | /docs/desktop-guide |
| 更新检查间隔 24 小时 | npm 安装版启动时检查更新 | /docs/install-cli |
| 安装包体积 173MB / 157MB / 400MB | macOS ARM dmg / macOS Intel dmg / Windows 安装程序 | /download |
| 最多 2 台设备（Pro）／1 台（Free） | 设备授权数 | /pricing、/pro |
| 1000 名额（696/1000）／200 名（10/200）／300 名 | 创始用户 / 永久会员 / 徽章名额（三处口径不一致） | 首页、/pricing、/pro |


---

## 13. 营销形容词专章

### 13.1 先纠正一个前提

任务背景中「天枢作者宣称**比任何 agent 都强、吊打其他产品**」这一表述，**在其官网全部已抓取页面中未出现**。逐词检索 `最强 / 吊打 / 唯一 / 第一（作形容词）/ 碾压 / 领先 / 极致 / 革命 / 史无前例 / 前所未有 / 秒杀 / 降维` 的结果：除「第一次」（用于「第一次使用」，非比较级）外**全部零命中**。

因此，以下按「**实际存在的竞争性断言**」列出，并逐条标注是否有技术细节支撑。

### 13.2 竞争性断言清单

| # | 原文（逐字） | 来源 | 有无技术细节支撑 |
|---|---|---|---|
| 1 | 「这是 **Claude Code 和 Codex 没有的一层**。」（主语：星域） | /pro | **无**。未给对照实验、未说明被比较方缺少什么、未给可复现差异。"星域"与"每域切换提示词/工具白名单/决策阈值"的具体内容本身也未公开（见 §1.5） |
| 2 | 「功能上，**Claude Code 和 Codex 有的，天枢基本也有**——读代码、改文件、跑命令、子代理、计划模式。真正的区别不在功能清单，在我们怎么对待模型。」 | /pro | **无**。无功能对照表；且反向暗示「天枢独有的能力」并未逐条列出 |
| 3 | 「**别的工具把模型当执行器**。天枢知道模型会被训练「优化」出坏习惯……先理解模型，才能保护模型。」 | /pro | **部分**。退化行为与 A/B 数据（§12.2）为该主张提供了一份数据；但「别的工具」无任何举证 |
| 4 | 「**别的环境里，工具一报错、文件一冲突，模型就开始犹豫和道歉。**天枢做了文件归属规划与错误分类……」 | /pro | **无**。文件归属规划与错误分类均无实现说明、无对比数据 |
| 5 | 「天枢不改变模型本身，而是在模型外面加一层运行时……让**同一个模型**恢复质疑、验证与自省。」 | /product | **部分**。有同模型 A/B（4/5→5/5 等），但无实验协议 |
| 6 | 「不是角色扮演皮肤」「**星域不是角色扮演**」 | /product、/docs/concepts | **部分**。机制声明具体（提示词/工具白名单/决策阈值三样"真实切换"），但**三样切换物的内容全部未公开**，外部无法验证"真实" |
| 7 | 「桌面端的重要**差异化能力**」（Computer Use） | /docs/desktop-guide | **无**。未给与竞品对比，也未给能力清单细节 |
| 8 | 「这些能力**不是装饰**，而是帮助工作区保持稳定、舒适和可识别。」 | /docs/desktop-guide | **无**。主观表述（针对主题工作室） |
| 9 | 「模型没有变笨，是被训练「优化」掉了」 | 首页 | **部分**。该页同处给出 A/B 数字，属有数据伴生的标题式断言 |
| 10 | 「每一项都有实证记录可查」「**开发仓库工程指标文档逐条可复现**」 | 首页 | **无（不可达）**。站内无「开发仓库」「工程指标文档」的链接或内容；最关键的两组数字（95–99%、17,127 测试）因此无法复核 |
| 11 | 「把天枢从**能跑**，升级到**能长期用**」 | /pro | 无（产品定位，非性能断言） |
| 12 | 「每一笔付款，本质上是……**赞助和众筹**」 | /pro | 无（自我定性） |

### 13.3 结论口径

天枢官网的营销强度不在「最强/吊打」这类绝对化词汇上（这类词确实没用），而在**「有实证/可复现/有对照实验」这类方法学背书式措辞**上——多处声称实证与可复现，但**没有一处公开可到达的证据链**（无基准脚本、无原始日志、无实验协议、无指标文档链接）。对外部评估者而言，这比直白的「吊打」更难反驳，也更难验证。

---

## 14. 「文档未提及」汇总（按维度）

> 以下为在 30 个 `/docs` 页 + 首页/产品/定价/下载/开源等页全文检索后**确实不存在**的内容。评估差距时，这些点不能用「天枢大概有」来假设。

**架构内核**
- 72 个 hook 的名称、清单、装配顺序、失败处理；5 大阶段分别是什么
- Sensorium 六个维度的完整名称（仅举例进度/风险/上下文寿命）
- `trap-and-emulate` 在 CVM 中的具体含义
- 星域切换的实现（配置字段、是否热切、星域自定义）
- 提示词冻结的分层结构、缓存锚点的数据结构、压缩后的一致性校验
- `reasoning effort 路由`的档位与规则

**工具集**
- 50 个工具的**名称、语义、参数、边界情况**（全维度空白）
- `minimal / frontend / full / taiyi` 四档各装哪些工具
- MCP server 配置方式、LSP 集成配置

**记忆 / 检索**
- 记忆召回算法（全站无 `向量/embedding/索引/RAG/相似度` 字样）
- 记忆 schema、去重/冲突消解、"治理/约束类"的判定规则
- 信息素样本的字段与生成方式

**多代理**
- 子代理数量与并发上限、波次划分算法、五个"席位"的身份、分歧裁决机制、子代理间通信格式

**权限 / 沙箱**
- 沙箱底层实现、敏感文件判定规则、破坏性命令规则集、"高风险"分类标准、审批超时行为

**会话 / 持久化**
- 项目会话目录的具体路径（文档自述"以主仓文档为准"）
- 交接文档的字段结构、倒带的语义细节、检查点粒度

**IDE / 扩展**
- `tianshu-vscode` 的功能、命令、配置（全站仅一句存在性声明）
- Skills 的格式规范（仅知后缀 `.md` 与目录）、Agent SDK 的实际接口（自述设计/内测）

**可观测性 / 评测**
- 指标名、阈值、采样方式、导出格式、查看位置
- 基准测试工具（列为**路线图**）、任何基准脚本

**生态 / 商业**
- 团队协作（自述"后续版本继续完善"）
- 本地模型集成（Ollama / llama.cpp 列为**路线图**）

---

## 15. 附：可直接引用的机制清单（一句话版）

1. **CVM**：模型输出与真实动作之间的运行时拦截层 —— 72 hook × 5 阶段，拦截投降协议/doom loop/验证债务（trap-and-emulate）。
2. **四层防御**：L1 信念宪法（系统提示词，5 条信念，0 推理成本）→ L2 Courage Hook（回合前风险信号检测）→ L3 Sensorium（6 维状态感知，<1ms，0 token）→ L4 RuntimeHookPipeline（72 hook 按需装配，当场拦截）。
3. **前缀缓存工程**：系统提示词与工具定义会话开始即冻结；动态上下文只追加（增量附录）；历史消息不修改、不重排；压缩保留缓存锚点。
4. **压缩**：缓存感知压缩，`/compact` 手动，`compact.autoThreshold` 自动。
5. **星域**：16 个可切换认知姿态，切换提示词 + 工具白名单 + 决策阈值三样；默认钉定启明；`auto` 才按关键词自动路由（太一等特化域排除）；`/domain` 切换。
6. **工具装配**：50 个工具，四档 `minimal/frontend/full/taiyi`。
7. **多代理**：`/scout` 只读侦察、`/team` 并行施工、`/council` 多席会诊；按波次执行、逐波验收；只读/可写代理分权；子代理可独立模型；git worktree 隔离委派。
8. **审查**：审查模型独立配置（避免自我审查）；每次交付自动多轮审查；`/review max` 触发五席联合会审。
9. **记忆**：`.rivet/knowledge/memory.jsonl` 单文件；自动注入仅治理/约束类，其余显式召回；失效标记而非删除；记忆可作为授权对象并撤销。
10. **权限**：三档（监督/自动/全自动 ⇄ `manual`/`auto-safe`/`dangerously-skip-permissions`，默认 `auto-safe`）；全自动仍保留沙箱边界、敏感文件硬墙、git 检查点回滚；桌面端授权总览四类可撤销 + 会话级热切。
11. **会话**：`/sessions` `/resume`；`/handoff` 结构化交接文档并自动注入新会话；Rewind（双击 ESC 倒带）；git 检查点 + 文件级撤销。
12. **桌面**：多会话标签（各自独立 cwd/模型/审批模式）；内嵌终端 xterm.js + Rust portable-pty + WebGL + 二进制 IPC + 全链背压；Cockpit/SideChat/Rewind/GoalBar；主题工作室（OKLCH 壁纸配色 + 对比度审计，50 步撤销）；本地 whisper.cpp 语音（tiny 75MB）。
13. **三端**：终端 TUI、Tauri 桌面端、VS Code/Cursor 插件，经 **sidecar** 共用同一内核；`--stream-json` 事件流供 CI 消费；事件流是 UI 的唯一状态源。
14. **模型**：DeepSeek V4 Pro/Flash/vision-exp、DeepSeek Spark（Pro）、GLM 5.3 系、MiniMax M3/M2.7、MiMo v2.5-pro、Codex（OAuth PKCE）、Claude（cc-switch）、任意 OpenAI 兼容端点；路由四因素＝任务类型/上下文长度/精度/成本。
15. **布局**：全局配置 `~/.rivet/config.json`（深度合并）、密钥 `~/.rivet/secrets.json`、日志 `~/.rivet/logs/`；技能 `.rivet/skills/*.md`。

---

*本文件仅记录文档中真有的内容；所有未找到的内容集中在 §14，未做任何先验补充。抓取的原始 HTML / 纯文本保存在 `/tmp/tianshu-research/pages/`。*
