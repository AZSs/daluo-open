# 安全边界横向实读：12 家的「边界放在哪一层」

> 状态：**实读记档（2026-09-22）**。用途：给 daluo 的安全面定「该补什么 / 不该抄什么」提供逐条取源。
> 起因：pi/ZCode 复评时发现**安全轴是空的**（那份复评只评了缓存 / 会话边界 / 治理与测试）——本笔补上。
>
> **可信度分级（必读，引用时按此校正）**：
> - **✓ 本笔亲读**：`pi`、`ZCode`、`daluo`（本轮直接读源码/文档）。**这两家此前是零覆盖或一行注记**。
> - **二手引用**：Tianshu / dsh / sirius / sirius-base / codex / claudecode / opencode —— 引用本仓既有调研
>   （`.scratch/agent-gap-research/{A,D,F,G}.md`、`spec/compat-sirius.md`、`spec/compat-guards.md`），
>   **本笔未重读源码**。那几份报告自带可信度标注（`compat-guards.md` 用 ✓ 区分亲核项），沿用其标注。
> - **未覆盖**：`wave-agent` / `spica` / `vega`（三仓 `find` 零命中安全/权限/沙箱文档）；`hicode-sandbox` 栈
>   有远端沙箱与鉴权/多租户（`.scratch/agent-gap-research/I-sandbox-stack.md:245` §2.6），但那是**服务侧多租户**，
>   与 agent 边界**不同类**，本笔未重读。
>
> **范围（三个面 + 一条附带）**：D1 边界放在哪一层 / D2 授权对象的粒度与撤销 / D3 注入面定性 /
> 附带：命令策略与凭据脱敏。不审 UI 实现、不审遥测。

## 0. 一句话结论

**没有一家把边界放在同一个地方**，而**只有 pi 明说「边界不该放在进程内」**——它因此**不做权限系统**、
把边界整体推给 OS/容器，并**明写 prompt injection 是预期风险**。其余各家的选择是：
**进程内档位（daluo / Tianshu / ZCode 的 modes）+ OS 沙箱（daluo / codex / sirius-base）+ 信任门（pi / daluo）+ 远端容器（hicode 栈）**
——**四层各家用不同的子集**。真正的分野不在「有没有闸」，而在**授权是不是一个可撤销、有作用域、有来源的对象**：
只有 Tianshu（授权总览页逐项撤销）与 pi（trust 三态含 `null` 撤销 + session-only）把这件事做成了**一等公民**。

## 1. 三面矩阵

| 项目 | D1 边界层 | D2 授权粒度与撤销 | D3 注入面定性 | 出处 |
|---|---|---|---|---|
| **pi** | **进程内无边界（有意）**；边界推给容器/微 VM/沙箱；信任门只管**输入加载** | 信任门 = **三态 `decision`（`true`/`false`/`null`=清除）× 两作用域（持久 / 仅本会话）**，共 **5 个选项**；**无工具级权限** | **明写**：项目信任「只是输入加载门」，**不能让不可信代码/prompt/模型输出变安全**；**仓库文件·注释·文档·context 文件的注入是预期风险，无法可靠阻止** | ✓ `docs/security.md:31-37`、`core/trust-manager.ts:66-96`、`docs/containerization.md` |
| **ZCode** | 进程内**协议级**权限（`permission.requested/resolved`）；**未见 OS 沙箱**（未核实） | 规则 = `{behavior: allow\|deny\|ask, rules: [{toolName, ruleContent?}]}`，**去重键 `toolName\0ruleContent`**；**决策四态 `allow\|deny\|escalate\|modify`**；**协议只有 `addRules`（无撤销动词）**，scope 只在 UI 展示 | 未见定性表述（无 security 文档） | ✓ `shared/src/zcode-protocol/index.ts:1385-1412`、`shared/src/zcode-protocol-legacy-types.ts:42-64`、`core/src/tool/executor/permission-rules.ts:3-46`、`ui/src/PermissionDialog.tsx:772` |
| **daluo** | 进程内 profile 三档 + bash 规则 DSL + 逃逸判定 + **OS 沙箱链（seatbelt/unshare/bwrap，如实标 partial/full）**；**win32 零后端**（如实记为缺口） | profile 档位（会话内可双向切、模型只能申请往高）+ bash DSL first-match + ask 规则；**没有工具级/规则级撤销对象** | `bash-escape.ts` 文件头**已明写「这不是安全边界」**；其余未在文档层定性 | ✓ `spec/policy.md`、`spec/sandbox.md`、`D-daluo-audit.md:81-120` |
| Tianshu | 进程内三档（`manual`/`auto-safe`/`dangerously-skip-permissions`，默认 auto-safe）；**全自动档下沙箱边界/敏感文件硬墙/git 检查点回滚仍生效** | **「授权总览」聚合四类授权（常驻目录 / CUA 始终允许的应用 / 记忆授权 / 已授信项目），逐项可撤销**；目录授权分「常驻」与「首触即授」；**档位会话级热切 + 跟随全局** | 自述限制四条（不替用户绕过系统/仓库/模型服务权限；不自动推送部署删除） | 二手 `A-docs.md:272-320` |
| dsh | 进程内 + `bash-sandbox` 直接 spawn provider argv；**审批不削弱沙箱**；沙箱失败**不冒充**子进程失败（启动前被拒走 spawn-error 通道） | 沙箱失败判定可表达「**哪一行是非致命的**」（`RunnerFailureRule{allowedExitCodes, runnerFailureSignatures, informationalLines}`）；**默认环境脱敏** `scrubbedParentEnv()`（drop `*KEY*/*SECRET*/*TOKEN*/*PASSWORD*`） | 「never hand untrusted output the ambient environment or predictable paths」 | 二手 `F-dsh-sirius.md:167-174` |
| sirius | 同上 + **SSRF 硬约束先于审批缓存**，且缓存命中仍每次重跑 SSRF（防已批准 host 的解析变化） | **guardian agent 自身 `toolAllowlist=[]`**（无工具可执行 ⇒ **guardian 不能作恶**），read-only 内联构造、不进 agent 表 | — | 二手 `F-dsh-sirius.md:167-174` |
| sirius-base | **OS 沙箱**：8 份 `spec/refactor-sandbox-*.md`（含 **landlock**、fs-sandbox、runner-chain、assessment；会话模式策略） | 见 `docs/use/06-permission.md`、`specs/02-permission-integration.md`（未逐条读） | — | 二手 `compat-sirius.md` §D |
| codex | **OS 沙箱 + 策略文件化**：seatbelt 拆 4 份 `.sbpl`（base/network/preferences/read-only-platform-defaults）+ `policy_transforms` **最小权限投影**；`windows-sandbox-rs` 带 **smoketests** | **`execpolicy` 规则语言**：`justification` 随规则走 + 规则自带 `match`/`not_match`（**当单测**）+ `host_executable`（同名二进制**路径**白名单） | `SECURITY.md` + `docs/sandbox.md` + `docs/execpolicy.md` | 二手 `G-cc-codex-opencode.md` C 组、`compat-sirius.md` §D |
| claudecode | 进程内权限 + 沙箱（`sandboxTypes.ts`、`SandboxViolationExpandedView`） | `types/permissions.ts`；**`BypassPermissionsModeDialog` + `migrateBypassPermissionsAcceptedToSettings`**：一次「接受 bypass」被**迁移成持久设置**（即 bypass 是一次性事件、须落成显式决定） | — | 二手 `G-cc-codex-opencode.md` |
| opencode | 见 `packages/llm/src/cache-policy.ts` 同族的位置纪律；权限面未细读 | —（未细读） | `SECURITY.md` | 二手 `G-cc-codex-opencode.md` |
| wave-agent | **无安全文档（未覆盖）** | — | — | `find` 零命中 |
| spica / vega | **无安全文档（未覆盖）** | — | — | `find` 零命中 |
| hicode-sandbox 栈 | **远端沙箱 + 网关**（服务侧）；有鉴权与多租户 | 服务侧租户隔离（**与 agent 边界不同类**） | — | 二手 `I-sandbox-stack.md:245` §2.6 |

## 2. 逐家要点（只列有安全机制或有明确立场的）

### 2.1 pi —— ✓ 本笔亲读：唯一「明说边界不该放进程内」的一家

`docs/security.md:31-37` 的立场值得整段记住（**这是本批最有迁移价值的一段话**；两句分别在 `:35` 与 `:37`）：

> Pi does not include a built-in sandbox. …… This is **intentional**. **A partial in-process sandbox would be
> easy to misunderstand as a security boundary while still depending on the host shell, filesystem, package
> managers, credentials, and extension code.** Real isolation needs to come from the operating system or a
> virtualization/container boundary.
> Project trust is only an input-loading guard. …… **It does not make untrusted code, untrusted prompts, or
> untrusted model output safe. Prompt injection from repository files, comments, documentation, context files,
> or build output is expected local-agent risk and cannot be reliably prevented by pi.**

**信任门的具体形态**（`core/trust-manager.ts:66-96`）比「信/不信」细一档——是**三态 × 两作用域**：

| 选项 | 语义 |
|---|---|
| `Trust` | 授信该路径（落盘） |
| `Trust parent folder (<path>)` | 授信父目录，**并把子路径那条决定置 `decision: null`（清除）** |
| `Trust (this session only)` | 授信但**不落盘**（`updates: []`）——「只这一次」是一等选项 |
| `Do not trust` | 明确拒绝（落盘 `false`） |
| `Do not trust (this session only)` | 明确拒绝但**不落盘**（`updates: []`）——注意**拒绝也有「仅本会话」**一档 |

授信换来什么，提示文案写得很直白（`core/project-trust.ts:25`）：
「load `.pi` settings and resources, **install missing project packages**, and **execute project extensions**」
——即**授信 = 允许执行仓库里的代码**，不只是「读配置」。

容器化给了三种模式（`docs/containerization.md`）：Gondolin 扩展（宿主留 pi 与 provider 凭据、**只把工具执行**路由进微 VM）、整进程 Docker、OpenShell 策略沙箱；操作建议含「**不要挂宿主 `~/.pi/agent`**」「最小/短时凭据」「不需要网络就断网」，以及一条容易忽略的：
**宿主工作区用读写挂载时，容器内的写仍然会改宿主文件**（要更强保护就用只读挂载或进出拷贝）。

### 2.2 ZCode —— ✓ 本笔亲读：权限做成了**协议对象**（零覆盖，本笔新读）

- **请求/响应是协议事件**：`permission.requested` / `permission.resolved`
  （`packages/shared/src/zcode-protocol/index.ts:1119-1120,1463-1464`），
  请求载荷带 **`riskLevel: low|medium|high|critical`**、`reason`、`input`、
  **`suggestedPermissionUpdates`**（**请求方自己建议规则**）、**`options[]`（min 1，选项是数据不是 UI 硬编码）**、
  `childSessionId`、`background`（`:1385-1399`）；响应载荷带 `decision`、`reason`、**`modifiedInput`**（`:1400-1412`）。
- **决策四态**：`allow | deny | escalate | modify`（`zcode-protocol-legacy-types.ts:42`）——
  注意 **`modify`（改后批准）** 与 **`escalate`**：不是所有高风险调用都只有「放/不放」两个答案。
- **规则**：行为三态 `allow|deny|ask`，值 `{toolName, ruleContent?}`（`:43-64`）；
  应用逻辑 `permission-rules.ts:3-46` 显式 `if (update.type !== "addRules") continue` ⇒ **协议层没有撤销动词**；
  去重键是 `toolName\0ruleContent`。UI 侧有 scope 概念（`ui/src/PermissionDialog.tsx:772` `readPermissionRuleScopes`，
  仅对 `allowAlways` 展示）。
- **会话模式含 `yolo`**：`plan | build | edit | yolo | auto`（`:74`）。
- **bash 命令策略比我们的 DSL 结构化**（`apps/zcode-cli/packages/core/src/tool/handlers/bash-command-permission-policy.ts:1-40`）：
  `analyzeBashCommand` + `evaluateBashRules` + **生成的命令登记表 `generated/bash-command-registry.ts`**（带参数语义分类
  `ARG_IS_COMMAND`/`ARG_IS_MODULE`）+ **`HIGH_RISK_ROOT_COMMANDS`**（`dd`/`mkfs`/`mount`/`chmod`/`chown`/`rm`/`bash`/`sh`/`zsh`/`cmd`/`powershell`…）
  + **wrapper 去壳表**（`env -S`/`nohup`/`command` 的带值选项）+ 只读判定 `isRuntimeReadOnlyBashCommand`（`bash-semantics.ts`）。
- **子代理权限带 provenance**：`zcodeInteractionRequestOriginSchema`（`:154-166`）带 `parentSessionId` /
  `parentToolCallId` / `childSessionId` / `childTurnId` —— 权限请求能追到**哪个子代理的哪次调用**。
- **CUA 单独一套**：`packages/services/src/cua-permission-broker/`、`desktop/src/preload/cuaPermissionPanel.ts`；
  另有一个**只对受信官方 CUA 工具解释**的 wire/storage 键（`zcode-protocol-legacy-types.ts:44-45`）。
- **产品壳层的网络/证书策略**：`desktop/src/main/desktopNetworkPolicy.ts:51-115,207-208`——代理模式、自定义 CA、
  `allowInsecureCertificates` 开关、证书 **fingerprint256 校验**。
- **凭据**：`services/src/credential/credential{Service,CipherProvider}.ts`、`desktop/src/main/chromeCredentialManager.ts`；
  仓库纪律里也有一条（`AGENTS.md:82`）「不在日志、示例或提交中写入凭据、真实用户数据和内部服务地址」。

### 2.3 daluo —— ✓ 现状（同一竖切面，逐条）

- **D1**：profile 三档 + bash 五步（禁命令子串 → 逃逸解析 → DSL first-match → ask 规则 → profile gate）+ OS 沙箱链
  （`seatbelt`/`unshare` = partial、`bwrap` = full，**如实标注**）；`policy.ts:134-139` 无后端时把「裸跑」写进 **ask 文案**（不只写日志）。
- **D2**：档位**会话内可双向切、模型只能申请往高**（决策 9）；bash DSL 是 token 前缀匹配（元字符/未闭合引号则保守不分词）。
  **缺口**：没有「授权对象」这一层——授权散在档位与规则里，**不可枚举、不可逐项撤销**。
  **（2026-09-22 `S-01` 起已落**：`spec/authorization.md` 的通用账本——三态 × 两作用域 × 来源 + 枚举 + 逐项撤销；
  档位/`bashRules`/`ask.commands`**仍是装配输入、未进账本**，那是 `G6-12` 那一批。）
  **（2026-09-23 `S-02` 起，ask 侧的授权形状也对齐了参考**：`spec/permission-response.md`——**选项表由请求方
  （policy）声明**（`plan` 只读与交互式终端那两档**不发**「本会话总是允许」⇒ 临时约束不被一个按钮掀翻，
  这是**选项表**保证的，不靠执行侧记得）；`allow-session` 落 `S-01` 的账本 ⇒ 「会话作用域」有了**第二个真写入方**
  （此前只有档位提升一处，是个单点特例）；**改后批准必须重过 policy**（改写后的输入不许沿用改写前的放行，
  参考原文逐字对齐）+ 重检仍是 ask 就再问一轮 + 有界（`MAX_MODIFY_ROUNDS = 3`）+ 改写输入先过 schema。
  边界不变：`riskLevel` 四档上 wire 属 `S-03`；项目规则档属 `G6-12`；会话账本不跨进程。）
- **D3**：`bash-escape.ts` 文件头已写「这不是安全边界」（**我们唯一做了定性的一处**）；其余面（沙箱档位的信任级别、
  项目规范注入面）**没有文档层定性**。
- 自审已记的浅点：`SAFE_READONLY_PROGRAMS` 10 个硬编码（低档下 `sed`/`awk`/`find` 会走 ask）；
  win32 无只读白名单退化；`DEFAULT_FORBIDDEN` 只有 5 条子串（`dd if=` 靠子串）。

### 2.4 其余各家（二手引用，未重读）

见 §1 矩阵的出处列。三条最值得回看的：
**Tianshu** 的「授权总览页逐项可撤销 + 四类授权聚合」与 **pi** 的「trust 三态 + session-only」是**同一个问题的两种解**；
**dsh** 的 `RunnerFailureRule`（沙箱失败要能表达「哪一行非致命」）与 `scrubbedParentEnv`（默认脱敏）；
**codex** 的 `execpolicy`（规则自带单测 + `justification` 随规则走 + `host_executable` 路径白名单）。

## 3. 结论：该吸收什么 / 不该抄什么

**该吸收（按价值排序）**

1. **授权成为可撤销、有作用域、有来源的对象**（Tianshu 的聚合页 + pi 的 `null` 撤销与 session-only 合起来看）：
   我们的授权散在档位/规则里，**既数不出来也撤不掉**。这是本批最大的一条。
2. **`modifiedInput`（改后批准）+ `options[]` 由请求方给出**（ZCode）：我们的 ask 只有「放/不放」，缺「**改后放**」这一态。
3. **`riskLevel` 上到 wire**（ZCode 四档）：风险分级由**请求方声明**，策略与 UI 按它分层；我们目前只有 program/规则匹配。
4. **bash 命令策略的结构化**（ZCode）：**去壳 + 参数语义分类 + 高危根命令表**，正对我们 `DEFAULT_FORBIDDEN` 5 条子串的浅点。
   （我们 `bash-escape.ts` 已做 cd/pushd realpath 那半，缺的是参数语义。）
5. **pi 的两句定性**：①部分进程内沙箱**容易被误当成安全边界**；②**仓库文件/文档/context 文件的注入是预期风险**。
   第②句直接补我们 `spec/system-prompt.md` 决策 6 那块（我们写了「只读与注入、不改任何门」，但没有「**这是预期风险**」的定性）。
6. **子代理权限的 provenance**（ZCode 的 parent/child session + toolCallId 上 wire）：我们子代理继承档位，
   但没有「这条权限请求来自哪个子代理的哪次调用」的协议表达。
   **（2026-09-28 `S-06` 落，`41783b7`**：勘察实测发现缺口比这条记的更大——子代理**根本没有权限通道**
   （命中 `ask` 静默 fail-safe 拒），所以本片先补通道（对齐 team peer 的继承口径）再补来源；
   口径见 `spec/permission-provenance.md`，`origin.kind` 按我们的形态是三态
   `subagent | workflow-node | teammate`。）

**不该抄**

- **pi 的「完全不设权限系统」**：它的立场自洽（边界推给 OS），但我们的产品形态需要档位，且 guardian/escalation 是既有资产。
- **ZCode 的 `addRules`-only 协议**：撤销只在 UI ⇒ **协议层无法审计「谁撤了哪条规则」**。我们要留撤销动词（这一点上 pi 的 `null` 反而更完整）。
- **把 `yolo` 做成默认档**：它存在没问题，但默认必须是显式选择。

## 4. 未覆盖 / 存疑（如实列）

- **ZCode 是否有 OS 沙箱**：`rg` 未命中 `seatbelt|bwrap|landlock`，但**未穷尽**（CLI 走 SEA 分发、可能有原生件）
  ⇒ 记「**疑似无，未核实**」，不写成「确认无」。
- **ZCode 规则的持久化与 scope 具体取值**：`readPermissionRuleScopes` 我只读了调用点，未读其实现与落盘位置。
- **pi 是否有工具级白名单**：本笔读到的是「无权限系统」+ 信任门；`extensions` 与 `output-guard.ts`（实为 **stdout 接管**，非安全）
  未当作安全机制计入。
- **opencode 的权限面**：只有 `SECURITY.md`，本笔未细读。
- **wave-agent / spica / vega**：无安全文档，未覆盖。
- **hicode-sandbox 栈的鉴权/多租户**：属服务侧，与 agent 边界不同类，未重读。
- **本笔亲读的边界**：pi 读了 `security.md`、`containerization.md`（标题级）、`trust-manager.ts:66-96`、`project-trust.ts:1-40`；
  ZCode 读了协议 schema、permission-rules、bash 命令策略、PermissionDialog 的作用域调用点、desktopNetworkPolicy。
  **其余格子均为既有报告二手引用**。

---

## 演进：Guardian 族五条（`G6-43`/`44`/`45`/`46`/`47`，2026-10-14 第 119 批）

Guardian（LLM 审查高风险工具调用）在本仓的形态：**tools/execute 的 around 监听器** +
**断路器**（连续失败即开路、fail-closed deny）+ **schema 判结论**（`parseStructured`，解析不了 ⇒ `review`）。

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G6-43` LLM 裁决的权限守卫「自身不可作恶」（`toolAllowlist` 为空、不注册进 agent 工具面） | **已在（构造性）**：审查调用是 `llm.complete([{role:'user', content: reviewPrompt(...)}], { temperature: 0 })` —— **不传任何 tools** ⇒ 审查模型**没有工具面**（不是「允许它调但拦住」，是**根本没有**）；Guardian 本身是**插件条目**（`guardianEntry`），**不是**模型可见的工具 ⇒ 它也不能被模型点名调用。判据：`guardian.test.ts`（审查走 schema、断路器、fail-closed） |
| `G6-44` Guardian 审查的上下文完整性（给会话历史 / workspace 事实 / diff，而非只有 `toolName` + 入参） | **形态不同（有意窄）**：今天只给 **工具名 + 入参**（`reviewPrompt(toolName, input)`）。为什么不给更多：①**会话历史里就有不可信内容**（网页、工具输出）⇒ 给审查模型的上下文越长，**被注入的入口越多**（而它的职责恰恰是拦可疑动作）②diff/workspace 事实要**现算**（多一次读盘与哈希），把审查从「一次小调用」变成「一次大调用」。**触发条件**：真出现「只看入参审不出来、需要看改动前后」的实测 ⇒ 那时给**结构化摘要**（命令 + 受影响路径 + 改动行数，而不是整段历史） |
| `G6-45` 高风险工具集合声明驱动（复用 Tool 元数据，而非硬编码四元组） | **不做**：今天是硬编码四元组（`isHighRiskTool`：`edit`/`write_file`/`multiedit`/`bash`）。声明驱动要先回答「哪些元数据算高风险」（`readOnly` 之外还有 `external` / `shell` / 自定义插件工具），而**插件工具**目前一律不被审查 ⇒ 那是**缺口**而不是「元数据没写」。**触发条件**：真出现「某个插件工具的破坏力与 edit 相当却没被审」的实例 ⇒ 那时按**声明**给工具加 `highRisk` 位（不是按名字猜） |
| `G6-46` Guardian「需人确认」结论通道可上抛（而非降级成 error） | **半在（形态不同）**：`review` 结论现在是 **`{kind:'error'}` + 文案「Guardian 需人工 review：…」**（结构化拒绝载荷让它可被识别），**没有**把它接到权限通道变成 `ask`。为什么不直接接：Guardian 挂在 **tools/execute**（执行阶段，晚于 policy 的 tools/pre-execute）⇒ 要变成 ask 得**回退到权限阶段**（或让 execute 阶段能触发问人），那是把两个决策点的顺序语义改掉。**触发条件**：真出现「review 被当错误吞掉、用户不知道要人工看」的现场 ⇒ 那时做**显式上抛**（execute 阶段也能请求确认，且记一条 `ask/requested`） |
| `G6-47` Guardian 审查结论按输入指纹复用（避免每次高风险调用多一次 LLM 往返） | **不做**：缓存审查结论的风险在**上下文**（同一份入参在不同会话/不同工作区里可能不该同判），而我们今天**本来就不给**上下文（`G6-44`）⇒ 指纹只覆盖「工具名 + 入参」，缓存**会把 `G6-44` 想补的那点上下文差异永久固化**。**触发条件**：真出现「审查耗时/成本成为痛点」的实测（先量：审查调用占总 token 的比例）⇒ 那时连「缓存键必须包含什么」一起定 |

## 演进（2026-10-31）：审查载荷有界 + 截断如实披露（上游复盘 codex `2f452e74b2`）

`G6-44` 决定了「只给工具名 + 入参」，但没说**入参多大**。bash 的 heredoc / 大 patch 入参可达几百 KB：
整段塞进审查 prompt ⇒ 请求超限或超时 ⇒ 审查调用失败 ⇒ 断路器 **fail-closed 误拒**（安全动作被拒，
用户只看到「审查失败」）。这与「审查要能真正给结论」相冲突。

**本片落的形态**：`reviewPrompt` 对序列化后的入参设 **32k 字符**硬上限；超限时只发前 32k，并在 prompt 里
**如实披露**「原文 N 字符、你只看到前 32k、截断后的行为不可知 ⇒ 无法确认安全就输出 review，不许凭前半段
approve」。小入参 prompt **逐字不变**（常规审查不多出无谓文字）。

**判据**：`core/test/agent/guardian.test.ts` 的「载荷上限」两条——①小入参无披露字样；②40k 入参 → prompt
含披露、原文长度、只含 ≤32k 的载荷字符、裁决仍照常解析。**变异**：把上限改成 `Infinity` ⇒ 第 ② 条红
（其余 12 条绿）。

**仍然不做**（与 `G6-44` 一致）：不给 diff / 会话历史；不按内容「智能压缩」载荷（那会引入第二个摘要器，
且摘要可能编造——审查门不能建立在被压缩过的可能失真的输入上）。

