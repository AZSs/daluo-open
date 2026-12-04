# 系统提示词设计（对齐上游实读）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。本 spec 记录提示词的结构决策与「为什么这么写」，依据是 10 个参考项目的**实读原文**（claudecode / codex / dsh / sirius / sirius-base / Tianshu / opencode / pi / wave-agent / spica），非推测。

## 规模定位（实读实测）

| 项目 | 主提示字符 | 结构 |
|---|---|---|
| codex | 6,647–24,204 | 5 份模型 md + 40+ context fragment |
| Tianshu | 14,190 | XML 标签 + 命名 rule |
| claudecode | ~11,500 | 7 静态节 + 缓存边界 + 13 动态节 |
| opencode | 7,390–15,372 | 8 份厂商分档 `.txt` |
| wave-agent | ~6,500 | 7 常量拼接 |
| sirius | 6,152 | `#` 7 节 |
| dsh | 4,692 | 33 section 注册点（工具引导 ~3,800） |
| sirius-base | ~3,300 | section 注册表 |
| pi | 1,369 | 工具自带 guideline 聚合 |
| **daluo** | **1,978**（完整装配 3,667） | 12 模块 |

> 改造前 daluo 是 **1,051**（倒数第一，仅大于 spica 的 877——而 spica 是网文写作工具，域不同）。

## 关键决策

### 1. 补「如实报告」+「安全与谨慎」（P0）

daluo 此前**完全没有**这两块，而上游普遍有：

| 约束 | 上游出处 | daluo 现在 |
|---|---|---|
| 如实报告（never claim "all tests pass" when output shows failures） | claudecode / wave | ✅ 写入 CORE_SYSTEM |
| 破坏性操作需确认（rm -rf / git reset --hard / force push / 改 CI） | claudecode / wave / Tianshu `<security>` | ✅ 写入 CORE_SYSTEM |
| **一次授权 ≠ 所有上下文授权** | claudecode | ✅ 写入 CORE_SYSTEM |
| 不用破坏性动作抄近路（--no-verify 绕过检查） | claudecode | ✅ 写入 CORE_SYSTEM |

> 「一次授权不等于所有上下文授权」是 claudecode 原文（`A user approving an action once does NOT mean that they approve it in all contexts`）——daluo 此前在 policy 层有 profile/ask，但**提示词层无对应表述**，模型不知道这条原则。

### 2. 环境信息节（P1）

对齐 claudecode `# Environment` / opencode `<env>` 7 字段：~~模型~~ / 工作目录 / 是否 git 仓库 / 平台。
（**模型名已于 2026-10-23 移出**——它是配置事实、会与 `message/assistant.model` 里的实际模型打脸，
理由与取舍见本文末演进节。）

**为什么放静态 system 而非动态 context 块**：这几项在**会话内不变**（cwd/platform/是否 git），放进 system 不破坏前缀字节稳定。

**date 仍走动态块**——它随天变（跨午夜续跑），进 system 会破坏前缀稳定。

> dsh **刻意不做**这一节（`.agents/notes` 明确列 out of scope），claudecode/opencode/wave 都做——daluo 取多数派。

### 3. 工具偏好按**在场条件**渲染（P2）

**改造前**：单一静态模块「定位文件用 glob、搜代码内容用 grep…」——**即使某工具没装配也会说**。

**改造后**：`renderToolPreference(hasTool)` 按工具名逐一判断，不在场的不提；一个工具都没有则整节不出现。

上游依据：
- **dsh**：11 个工具引导 section，每个带 `ctx.tools.get(name, scope) === undefined ? '' : '...'`
- **pi**：纪律下沉到各工具文件（`read.ts:214` 自带 `promptGuidelines`）

**实测效果**（真 LLM 同一任务）：

| | 改造前 | 改造后 |
|---|---|---|
| bash 调用 | 24 次（21 次 shell 裸干） | **0 次** |
| grep 工具 | 5 次 | 1 次 |
| 总工具调用 | **54** | **1** |

> 改造前的 54 次调用是为审一个文件——模型全程用 `bash grep` 而非 `grep` 工具，尽管提示词明确禁止。改造后一次到位。

### 5. 工具描述的定位与「跨调用习惯」的出口

**实读结论：三家走三条路**

| | 做法 | read 描述 | bash 描述 |
|---|---|---|---|
| claudecode | 全塞进 `prompt()`（语义 + 跨调用习惯 + git 流程 + sandbox 策略） | 1,215 | **~10,100** |
| dsh | **按所有权规则拆分**：`description` 放逐调用语义 + 独立 `section` 放跨调用习惯 | 58 + 175 section | 1,206 + 120 section |
| codex | 描述近乎为零（82/108），prose 全推到系统提示 `.md` | — | 82 |
| **daluo** | 描述精简（~1,000 合计），跨调用习惯放系统提示 | 155 | 70 |

**daluo 与 codex 同路**（描述精简 + prose 集中），**不是缺陷**——codex 的核心工具描述合计仅 ~550 字符，比 daluo 还短。

**但有一个真实缺口**：dsh 的编辑规则分两处放（description 说"这是什么调用"，section 说"跨调用怎么做"）。daluo **只有 description 这一处出口**，且部分规则只存在于实现里（模型看不到）：

| 规则 | daluo 实现处 | 此前模型可见？ |
|---|---|---|
| edit `old_string` 不唯一 → ambiguous | `edit-core.ts:32` | ❌ |
| edit `not found` → 文件可能已变 | `edit-core.ts:29` | ❌ |
| edit `old===new` → 拒 | `edit-core.ts:25` | ❌ |
| multiedit 顺序应用 + 全量校验后写 | `multiedit.ts:66-76` | ❌ |

**落地**：这几条补进 `FILE_GATE_SYSTEM`（已有机制，不新增 section 层）。约 300 字符。

> 改动过程中**发现并修正了一处我自己写错的描述**：起初按 dsh/pi 的语义写成「multiedit 各条相对**原始文件**匹配」，实读 `multiedit.ts:67` 发现 daluo 是**顺序依次应用**（后一条看到前一条的结果）。以实现为准改写——教训：写提示词也必须核对实现，不能照抄上游语义。

**不抄 claudecode 的 10,100 字符 bash 描述**：那里面塞了 git 工作流、sandbox 策略——与 daluo「系统提示集中」的架构冲突，且这些内容 daluo 已分别放在 policy 层与 `RESULT_BUDGET_SYSTEM`。

### 4. 代码纪律补充（P3）

| 约束 | 上游出处 |
|---|---|
| 改前先读（do not propose changes to code you haven't read） | codex / claudecode / sirius |
| 不加超范围改动（Don't add features beyond what was asked） | claudecode / sirius / codex |
| 注释保持克制（DO NOT ADD ***ANY*** COMMENTS unless asked） | opencode / codex |

### 6. 项目规范文件进静态 system（`AGENTS.md` / `CLAUDE.md`，2026-09-21）

> **后续演进**：本节是「仓根五处固定位置」的初版设计。四级化（Managed / User / Project / Local、
> rules 目录、`@include`、排除模式、额外目录、条件规则、去重与总预算）的设计与验收场景见
> `spec/project-docs.md`；本节与它冲突时以后者为准。

**缺口**：daluo 此前**完全不读**项目级指令文件。后果不是理论问题——在一个有 **26KB `CLAUDE.md` +
1.8KB `AGENTS.md` + 两份 design-rule（30KB/19KB）** 的仓里，它按自己的通用习惯改代码，而那个项目的
闸（`.githooks/pre-push`）**只查 build/test、不查规范** ⇒ 违规**静默通过**。

**上游取源**（逐条实读，不凭记忆）：

| 上游 | 事实 |
|---|---|
| claudecode `src/utils/claudemd.ts` | 读 `CLAUDE.md` 与 `.claude/CLAUDE.md`（逐目录）、`.claude/rules/*.md`、用户级 `~/.claude/CLAUDE.md`；注入时**带出处**包一层（`Contents of <path> (project instructions, checked into the codebase):`）；**每份上限 40000 字符**（`MAX_MEMORY_CHARACTER_COUNT`）；`CLAUDE_CODE_DISABLE_CLAUDE_MDS` 可硬关 |
| claudecode `src/tools/AgentTool/runAgent.ts:385-389` | 子代理侧**只对只读型（Explore/Plan）丢掉它**：理由写明「只读代理不会执行 commit/PR/lint 规则，主代理有完整上下文并解释它们的产出」，顺带省 ~5-15 Gtok/周 |
| codex | 读 `AGENTS.md`（跨工具事实标准）；本仓自己的会话就是靠它拿到 codemap 规则 |

**daluo 口径**（差异都是刻意的）：
1. **两份都读**：`AGENTS.md`（codex 系）+ `CLAUDE.md`（claudecode 系）——真实仓里并存的不少。
2. **顺序 = 越靠后越具体**：用户级 `~/.claude/CLAUDE.md` → 项目 `AGENTS.md` → 项目 `CLAUDE.md`
   → 项目 `AGENTS.local.md` → 项目 `CLAUDE.local.md`（后两份是**本机个人规范**，见 `M-01` 演进）；
   冲突以靠后者为准。这条**写进注入文案**，不靠模型猜。
3. **放静态 system**（不放动态块）：判据是**会话内不变**——与「环境信息节」同一条（决策 2）。
   它是工作区级的稳定领域知识，与 memory 同类。
4. **子代理也注入**（**偏离上游**）：上游按「只读型」丢；daluo 的子代理/成员是**通用型（会改代码）**，
   省这份上下文的收益远小于「子代理不知道规矩就动手」的风险。继承按 `toolResultsDir` 同款
   （runner 的 4 处子运行构造点）。
5. **超限截断但如实说**：每份 > 40000 字符 ⇒ 截断 + 注入文案里写明「原文 N 字符，需要后面的用
   `read` 读该文件」。**静默截断是这一族里最坑的失败形态**（模型以为看全了规范）。
6. **开关**：`DALUO_PROJECT_DOCS=off` 关（对齐上游 `CLAUDE_CODE_DISABLE_CLAUDE_MDS`）。
7. **读不到不该让会话起不来**：任何一份读失败（权限/是目录/注入的 reader 抛错）都当「没有」。

**注入面（必读，如实记）**：项目文档是**仓库内容 ⇒ 等于把仓库里的文本当指令**（prompt injection 面）。
本能力只读与注入，**不改任何门**：动作仍受 policy / guardian / 文件门约束。
**没做**「只有受信工作区才注入」（读文件无副作用、规范本就是用户放在自己项目里的）；
留作将来的信任门候选，触发条件 = 出现「不可信仓库 + 自带规范」的实际场景。

**不承诺什么（pi 同口径，2026-09-22 实读）**：pi `docs/security.md:37` 对同一件事写得比我们直白，照收它作本能力的定性：

> Project trust is only an input-loading guard. …… **It does not make untrusted code, untrusted prompts,
> or untrusted model output safe. Prompt injection from repository files, comments, documentation,
> context files, or build output is expected local-agent risk and cannot be reliably prevented.**

### 6b. 「规则文件」一族的七条逐条核对（`G4-27`/`G4-28`/`G4-29`/`G4-30`/`G4-31`/`G4-32`/`G4-33`，2026-10-14 第 109 批）

这七条是**同一个能力**（项目规范进上下文）从七个方向问「上游那样做了吗」。本仓的基线在决策 6：
读**五处固定位置**（用户级 `~/.claude/CLAUDE.md` → 项目 `AGENTS.md` → 项目 `CLAUDE.md` →
项目 `AGENTS.local.md` → 项目 `CLAUDE.local.md`，越靠后越具体、
冲突以靠后者为准且**写进注入文案**）、**每份 40000 字符上限 + 超限如实说明**、`DALUO_PROJECT_DOCS=off` 可关。

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G4-28` 规则体积的显式字符预算（初始 80,000 / 动态 40,000） | **形态不同**：本仓是**每份 40000 字符**上限（`MAX_PROJECT_DOC_CHARS`，与上游 `MAX_MEMORY_CHARACTER_COUNT` 同值）+ 超限**如实说明**；上游那个「初始/动态两档总额」在我们的形态下没有对应物（我们是**固定五份**、不是任意多份规则文件）。**触发条件**：真出现「五处固定文件之外还要按条件纳入更多规则」的现场（那正是下面 `G4-27`/`G4-31` 的触发条件） |
| `G4-29` 规则文件字节上限与截断语义（`project_doc_max_bytes` 32KiB 停止追加；单文件 >4MiB 整份跳过） | **形态不同**：本仓**一律截断到 40000 字符并说明原文多少字符**（决策 6 第 5 条），**不做**「32KiB 停止追加」（我们按**份**限，不按累计）与「超大文件整份跳过」（那会让「有规范」变成「没规范」，比截断更沉默）。**触发条件**：真出现「某份规范大到读取本身就伤内存」的现场（那时先看该文件体积分布，再谈跳过阈值） |
| `G4-33` AGENTS.md 兼容与回退文件名（`AGENT.md` / `CLAUDE.md` / 可配 fallback 列表） | **已在**（形态不同）：五处固定位置里**四份项目文件都读**（`AGENTS.md` / `CLAUDE.md` + 各自 `.local.md`）；**不做**可配 fallback 列表（配置面每加一个键都要有消费方与判据）。**触发条件**：真遇到「某个仓用的是别的名字、而我们没读到」的实例 ⇒ 那时加成**固定的一处**（先例：`AGENTS.md` 就是这么加进来的），而不是开一个任意列表 |
| `G4-27` 规则文件的「惰性包含」（frontmatter globs：只有读过匹配文件才纳入） | **不做**（触发条件）：本仓**不解析 frontmatter**（规则文件是**整份**进上下文）；上游那套的前提是「规则文件数量多、单份又大」。**触发条件**：真出现「规则总量顶到预算、而其中大半与当前任务无关」的实测（先量：把每份的实际字符数与截断次数摊出来）⇒ 那时做**按 globs 惰性纳入**，并且必须解决「惰性 ⇒ 同一事实时有时无 ⇒ 前缀反复失效」这笔账（与 `G1-39` 的字段习惯化是同一个坑） |
| `G4-31` JIT 上下文文件（工具触达某目录时才向上扫描加载该层指令） | **已做（`M-02`，形态不同）**：见文末「子目录规范的懒注入」——触发点是**本会话成功读过该子树的文件**（从 fold 态推导，不另存状态），沿祖先链由远到近注入。**仍未做**的是「工具触达即扫」（`grep`/`glob` 的范围入参不算触达）与 `@include` 递归。历史裁定：**不做**（触发条件）：同一族，与决策 6 已明记的边界一致（**不做**父目录链 walk 与子目录嵌套）。**触发条件**：真出现「子目录有自己的一套规范、模型读那里时却没带上」的实例（典型是 monorepo 的各包规范）⇒ 那时**逐层向上扫描**，且每份仍走「上限 + 如实说明」，并说清**层间冲突以谁为准** |
| `G4-32` 分层 / 嵌套规则加载（拼接 vs 覆盖的差异化语义） | **已表态（不做）**：本仓的「分层」只有**五处固定顺序**（用户级 → 项目 `AGENTS.md` → `CLAUDE.md` → `AGENTS.local.md` → `CLAUDE.local.md`），**一律拼接**，冲突以**靠后者**为准并写进文案 —— 不引入「重叠部分整段替换」那种差异化覆盖语义（两套合并语义并存，读者要同时记两条规则）。`M-01` 里说的「`local` 的语义就是覆盖」指的是**先后次序上的优先级**（后写的更能代表使用者当下意图），**不是**逐段替换。**触发条件**：同 `G4-31` |
| `G4-30` 规则引用支持远程 URL（5s 超时）+ glob 批量纳入 | **不做**（触发条件）：远程 `@include` 会让**上下文的内容取决于网络**（不可复现 + 一次拉取失败就静默少一块），与「会话内不变」的解释器规则冲突；本能力是**读本地文件**。**触发条件**：真出现「规范必须托管在远端、且本地只放指针」的实例 ⇒ 那时**先定**：超时、失败可见（不许静默少一块）、以及拉取物**要不要落进日志**（不落就不是「模型可见 ⟺ 已记录」） |

⇒ **规范注入是预期风险 ⇒ 本能力不承诺阻断注入**。这与「不改任何门」是同一件事的两面：
我们能做的是**把限制写清楚**（只读、不改门、动作仍受 policy / guardian / 文件门约束）
+ **让来源可追**（注入带出处，见上面的注入文案）；**做不到的是**让模型「不把仓库文本当指令」——
那不在 harness 的能力范围内。**别把这条读成悲观**：上游同样做不到，差别只在**有没有说清**（本仓选择说清）。
（对照全表见 `spec/compat-security.md` §2.1 与 §3 的 S-05。）

**不做（边界如实记）**：父目录链 walk、子目录嵌套（`AGENTS.md` 规范的「更深优先」）、`@include` 递归、
`claudeMdExcludes`、`--add-dir` 额外目录、`.claude/rules/*.md`。触发条件 = 用户点名要某一条。

**缓存的连带影响**：规范进的是**静态前缀**，只要会话内文件不变就与「前缀字节稳定」相容；
文件一旦中途被改 ⇒ 下一轮 system 变 ⇒ 前缀缓存从 system 那一段起失效（`prompt/system` 事件会**多落一笔**，
在日志里看得见）。代价与取舍记在这里，别当没这回事。

**判据**（三层，缺一层就会出现「两头都对、中间没接」）：
- 纯函数：`core/test/agent/project-docs.test.ts` —— 顺序 / 缺文件 ⇒ `undefined` / 空文件跳过 /
  超限截断如实（含「正好到上限不误报」）/ reader 抛错不崩 / `=off` 关（含「不是任何值都关」的阴性对照）。
- 渲染：同一文件的第二组 —— 带出处 + 强制措辞 + 优先级口径 + 截断说明指路 `read` / 不传则无此节。
- **端到端（核心那层）**：同文件第三组 —— mock LLM 记录**真发出去的请求**，断言 system 里有规范正文与路径；
  **阴性对照**：不传 ⇒ system 里没有这段。
- **装配侧（CLI 那层）**：`cli/test/project-docs-assembly.test.ts` —— `setupSession` 真的从 cwd 读到、
  放进 `s.projectDocs`（本仓踩过同形的坑：`gitStatus` 接缝曾只有声明与消费、没有生产者）。

### 7. 动态上下文块**进日志**（持久化）——前置缓存的前提（2026-09-21，设计已定，实现跟着来）

**问题（实测）**：动态块每轮由 `buildContextBlock` 重建、**不落日志**、由 `injectUserContext` 插在
「**最后一个 user 消息之前**」。这个位置在**工具循环内**是最优的（块与 user 都不变 ⇒ 整段前缀可复用，
实测循环内命中 99%），但**跨用户轮最差**：新 user 消息一到，块就跳到它前面，位置比上一轮整段历史还早
⇒ **前缀从那儿断，上一轮的消息全被重算**（实测新用户轮首请求 87%，且会话越长越糟——
丢的不是那几十 token 的块，而是整段历史）。

**为什么不选「把块追加到消息末尾」这条便宜路**：`context-block.ts:40-42` 已经写明理由——
tool 循环里末条是 `tool` role，末尾 push 一个 `user` 消息**会被误读成新的 user 指令**（claudecode 同序）。
这条是有依据的既存决定，不推翻。

**方案（定稿）**：块**落进事件日志**，位置从此固定 ⇒ 请求重新变成「日志的纯函数 + 只在尾部追加」：
1. 新增事件 `context/injected`（`spec/session-event.md` 契约只加不改），携带**渲染后的块文本**
   （就是模型看到的那段，含 `[context:<kind>]` 头）。fold 把它渲染成一条 **user 侧消息**。
2. **整块逐字去重**：本次渲染出的块与日志里**最后一条** `context/injected` 逐字相同 ⇒ **不追加**
   （零增长、零前缀变化——这是常见情形：工具循环内块不变）；不同 ⇒ **追加在历史尾部**。
3. **不再有临时注入**：`injectUserContext` 那条路取消（块只从日志来）。⇒ 「模型可见 ⟺ 已持久引用」
   （dsh 的原则）在 daluo 也成立，且请求可逐字节重建。
4. **代价如实记**（dsh 同款）：块变化时会累积进历史，直到被 compaction 遮蔽；
   `gitStatus` 每次改动都变 ⇒ 这类 kind 会带来较多追加（几十 token/次），可接受且可被压缩收掉。
5. **语义变化如实记**：一次性提醒（重复/拒绝回环）落进日志后**会留在历史里**（从前是"说一次就没了"）。
   这是"可重建"的必然代价，也**更正确**（模型当时确实看到了）；去重仍保证它不会被重复追加。

6. **隐私面如实记**：块的内容（含**被召回的记忆事实**）现在也落在**会话日志**里——从前它只活在
   memory 文件里、不进会话真相。这正是「模型可见 ⟺ 已持久引用」的代价与要求：想知道模型当时看到了什么，
   就得存下来（日志本来就是本机会话文件，`.daluo/sessions/*.jsonl`）。

**活体对照（改造后同一天实测，同一探针：两轮用户会话）**：改造前**新用户轮首请求 13056/15041（87%）**
（跨轮块跳位 ⇒ 上一轮整段历史重算）→ 改造后 **14976/15226（98%）**，全会话最低命中由 87% 抬到 98%；
日志里只有**一条** `context/injected`（第二轮的块与首轮逐字相同 ⇒ 去重不追加 ⇒ 前缀整段复用）。

**追加量实测（决定"要不要把 `gitStatus` 摘出去单列"，2026-09-21）**：真 git 仓库里跑一轮**含改动**的会话
（6 次请求：read → edit → bash cat → …）⇒ **`context/injected` 只有 1 条**（3274 字符 ≈ 800 token），
**没有 churn**；除首请求（5%，冷启动）外**全程 99% 命中**。原因：`gitStatus` 是**每次 run 读一次**
（不是每轮），一轮之内块不变 ⇒ 去重不追加。⇒ **不摘**：跨轮最多 ~800 token/轮的追加，换回的是
「不再整段历史重算」（15k 会话白重算一次的代价远大于它），且压缩会收掉那几条。

**下一笔（未做，设计已定）**：**不变式插件**——对齐 dsh `core/agent-loop/src/invariant.ts`：
在 `llm/stream` 处用**全新 `EventLog` 独立重建**每一次请求再与真发出去的比对（消息 + 折后 header），
让**活跃缓存不能给自己背书**。我们已有 6 条 mock/活体判据，但都是"按同一份状态再算一遍"——
对"状态本身被就地改过"这类失效不敏感（`freezeMessage` 挡住了一部分，不是全部）。

> 追记（2026-09-22）：**已实现** —— `c3d0e8a`。`packages/core/src/agent/request-invariant.ts`
> （`rebuildMessagesFromLog`：全新 `EventLog.restore(file)` + 纯投影，不读活跃内存态），
> 比对点在 `agent/request-step.ts:380`（`ctx.invariants === true` 时才跑，缺省关），开关 `DALUO_INVARIANTS=1`。

**判据（实现时一起落）**：契约解析 / fold 渲染成 user 消息且在正确位置 / **去重**（块不变 ⇒ 不追加，
且两次请求逐字节相同）/ 块变化 ⇒ 追加在尾部且旧前缀逐字节保留 / `event-render-coverage` 那条门
（`packages/server/src/ui/page.js` 必须表态：画成过程行或列进忽略行）。
**活体对照**：改造后用同一探针复测「新用户轮首请求」的 cached 比例（改造前 = 87%）。

### 8. 动态上下文块**分节**：只追加变化节（2026-09-22，设计定稿，实现待落）

**问题（真实日志实测）**：块是**整块**渲染（`agent/context-block.ts:22`）、**整块**逐字去重
（`agent/request-step.ts:255`）——任一节变一个字，**整块重发**。本机一个真会话
（`.daluo/sessions/s-1789966607952.jsonl`，单轮 3 请求）里三块的构成：

| 块 | 总字符 | date | skill | workspace | memory |
|---|---|---|---|---|---|
| 1 | 5,545 | 17 | 3,743 | 667 | 1,050 |
| 2 | 6,787 | 17 | 3,743 | 667 | 2,292 |
| 3 | 6,201 | 17 | 3,743 | 667 | 1,706 |

三块之间**只有 `memory` 变**；`date + skill + workspace` = **4,427 字符（≈1,107 token）每次原样重发**，
占每次追加的 **66–73%**（= `1 − memory节/块总字符`：66.2% / 72.5%；块 1 是首块、全冷，不计）。
（复算口径：按 `(?=\[context:<kind>\]\n)` 切节、逐节对比相邻两块；
`estimateTokens = ceil(chars/4)`，`session/context-budget.ts:21`。探针是一次性脚本，未入库。）

**结构性必发**（比上面这个样本更普遍）：`plan-mode` 节内嵌**每轮递增**的 `已探索 N 轮`
（`request-step.ts:228`，`planTurns` 由 `planTurnsSinceEnter` 算，`:213`）⇒ **计划模式下每个请求的块
都不同** ⇒ 每轮整块重发。计划 run 实测 18–19 轮（`spec/plan-mode.md`），那就是 18–19 次整块重发，
其中绝大部分字节是**没变过的** `skill`/`workspace`/`date`。（**代码级推论**，机制见上述行号；
该 run 的块字节数**未单独实测**——要改口径前先补这条探针。）

**方案（定稿）**

1. **事件只加不改**（`spec/session-event.md` 契约纪律）：`context/injected` 增**可选**
   `sections: Record<string, string | null>`（`null` = 撤下该节），与现有 `content` **二选一**
   （zod refine；两条都给或都缺 ⇒ 解析失败 fail loud）。
2. `context-block.ts` 拆两层纯函数：`renderSection(kind, text)`（现有的 `[context:kind]\n<body>`
   **逐字不变**——渲染字节是契约）+ `diffSections(prev, next)`（只出变化节）。
   与 pi `diffSystemPromptSections` 同形（`packages/coding-agent/src/core/system-prompt.ts:204`）。
3. **去重基准 = 模型当下能看到的那一份**（沿用决策 7 的口径）：从 fold 态里可见的
   `source === 'context'` 消息解析出「各节现值」⇒ 被压缩遮蔽过的节会被当成「新」而**重发一次**
   （这是**正确**行为：模型确实不再持有它）。
4. fold 把 patch 渲染成**它自己那条** user 消息（只含变化节），**不重渲染旧消息**——
   `session/fold.ts:379` 一行不改形态，只改 content 的来源。append-only 的性质因此保住。
5. **覆盖语义放静态 system**（会话内不变 ⇒ 不付缓存代价，与决策 2/6 同一条判据）：
   一行「`[context:<kind>]` 按节覆盖：后出现的同名节取代先前的；`（本节已撤下）` 表示该节不再有效」。
   比每块塞一遍解释便宜得多。
6. `MAX_CONTEXT_BLOCK_CHARS`（`context-block.ts:9`）维持**逐节**上限（现状已逐节）；截断标记保持
   **确定性**——不能引入时间戳之类的抖动，否则每轮都被判成「变了」，这条优化自己就废了。

**预期收益（按真账算，标为上限）**：上面那个会话，命中率 请求2 **86.0%**（19584/22774）⇒ 省掉
1,107 token 冷量后 prompt 22,774→21,667、cached 不变 ⇒ 约 **90.4%**；请求3 **88.9%**（23040/25924）
⇒ 约 **92.8%**。**但必须同时报前缀规模**：省下的 1,107 token 与 512 token 块对齐相互作用，真实增益
会被量化到块边界，**不是**线性的 +4 点——落实现时按决策 7 的同一探针复测「真前缀 + `cachedTokens`」，
**不拿这个估算当结论**。

**代价与边界（如实记）**

- 模型看到的块从「一份完整块」变成「首个整块 + 若干增量 patch」⇒ **可读性下降**（要拼起来才是全貌），
  换来的是冷 token。这是**有意的**取舍，别当没这回事。
- 撤下的节必须有**墓碑**（`（本节已撤下）`）：不写墓碑时模型会继续按旧节行动——比多花几个 token 严重得多。
- `memory` 节是**每轮 fresh 批**（不是累计）：分节后仍是每轮一个新 patch，模型侧累积效果与现状一致，
  且**日志里 patch 条数不减**（省掉的是字节，不是条数）。收益全在**字节**。
- **不做（边界）**：不按节设不同去重策略；不做跨会话节状态；**不动 `plan-mode` 里的轮数计数器**
  （那个计数器是**故意**每轮可见的——探针 3 证据，见 `spec/plan-mode.md`；它的成本只能靠分节压，不能靠删）。

**判据（实现时一起落，改 `packages/core/test/session/context-injected.test.ts`）**

- 契约：`sections` 形态解析 / 与 `content` 二选一（都给、都缺 ⇒ fail loud）。
- 纯函数 `diffSections`：只出变化节 / **未变的节不出现** / 撤下节 = `null` / 全不变 ⇒ `undefined`
  （与现状的整体行为一致：**零追加**）。
- 渲染：patch 的 user 消息**只含变化节**，且 `[context:kind]` 头部与整块形态**逐字相同**（渲染字节是契约）。
- **顺序稳定**（缓存核心）：同一终态、不同变化时序 ⇒ 渲染出的节序**按固定表**，不随到达顺序漂移。
- append-only：patch 追加后**旧前缀逐字节保留**（沿用 `context-injected.test.ts:116` 那条的断言形态）。
- 端到端：计划模式多轮 ⇒ 日志里出现的是**只含 `plan-mode` 节**的 patch，而不是每次一整块；
  `date`/`skill`/`workspace` 只在首个块出现一次。
- 接缝：请求不变式（`agent/request-invariant.ts`）仍绿——patch 从日志折出 ⇒ 独立重建仍逐条相同。
  这条是本设计**必须**过的：分节把块拆成 patch 后，「重建 vs 实发」是否仍逐条相同由它来证。
- `event-render-coverage` 门：Web 渲染器对 patch 形态表态（画成过程行或列进忽略行）；
  `fold.ts` 的穷尽 switch 加 case（**显式 no-op**，不是靠兜底）。

**变异（必红，实现时补退出码）**

- M-A：去重退回**整块**比较（忽略 `sections`）⇒「只改 `memory` ⇒ 只追加 memory 节」用例红；
- M-B：patch 渲染时**重建旧消息**（就地改）⇒ append-only 用例红；
- M-C：撤下节渲染成**空**而不是墓碑 ⇒ 墓碑用例红；
- M-D：节序按**到达顺序**排 ⇒ 顺序稳定用例红。

**对齐与不抄（pi 对照，2026-09-22 实读）**

- **对齐**：pi 的命名分节 + 只追加变更节 + 补丁作为**新条目**追加
  （`packages/coding-agent/src/core/system-prompt.ts:45,204`；装配在 `core/agent-session.ts:1416`）。
  这三条与上面方案 2/4/5 同形。
- **不抄**：pi 在模型不接受「会话中 system 消息」时**把后置 system 折回首条**
  （`supportsMidConvoSystemMessages === false` ⇒ 重写首条 system）——那会重写前缀、把整段缓存丢掉。
  daluo 的块走 **user 侧 + 日志权威 + append-only**（决策 7），**不需要折回**。这条差异单独写进
  下面的「与上游的取舍」表，防后人照抄。

### 9. 人格核心可替换（`coreSystem` / `--persona <file>`，2026-11-01）

前面 1–8 节都在调这份**编程 agent** 的 system；但「人格 Agent」（同一个运行时换一个身份：助手 / 角色 / 陪伴）此前做不了——`assembleSystemPrompt` 恒以 `CORE_SYSTEM`（`你是 daluo（大罗）编程 agent…`）开头，装配方只能往 `extraSystem` 塞会话级指令，它走 user turn 前的动态块、**不是身份**（决策 7 的判据：静态 system 才管身份）。

**决策**：给 system 组装链加一个**整份替换**的 `coreSystem`：

- `assembleSystemPrompt({ coreSystem })` ⇒ `parts[0] = coreSystem ?? CORE_SYSTEM`；环境节与行为模块（todo/subagent/skill…）**照旧追加**——人格管「我是谁」，模块管「这环境里有什么工具」。
- 透传链：`AgentRunner.run({ coreSystem })` → `StepContext.coreSystem` → `request-step` 组装静态 system。
- **子运行按同一份继承**（与 `projectDocs` 同款）：`runSubagent` / 验证者 / 团队成员三处子 run 都带父的 `coreSystem`——人格 agent 派的子代理与成员仍是同一个人格，不是退回编程 agent。
- 入口：`daluo chat --persona <file>` / `daluo run "<prompt>" --persona <file>`。读一次整份文件作为身份；**缺值 / 文件不存在 / 空文件都 fail loud**（`packages/cli/src/persona.ts`）——空人格会让模型收到没有身份的 system 首段，悄悄退回编程 agent 人格比报错更难查。

**入口的常驻缺省：设置 `agent.personaFile`（2026-11-01）**。`--persona` 要求每次重敲路径；常驻方案是设置里一个用户级键：`agent.personaFile` 指向一份人格文件，`--persona <file>` 按次覆盖它。优先级：`--persona` > 设置 > 无（无 ⇒ `CORE_SYSTEM`）。解析统一收在 CLI 装配层 `setupSession`（`packages/cli/src/cli-shared.ts` 的 `resolvePersona`），run / chat / tui 三入口**同一处**读——不各读一遍、也不各算一个 `personaId`（身份文本与记忆归属必须同源，见 `spec/a4-memory.md` 人格记忆隔离）。**刻意不进项目级白名单**（`spec/settings.md`：项目级只放压缩预算与外观）：人格文本整份进 system，`git clone` 一个仓库不该能改你的 agent 身份。

**人格预设管理（`daluo persona`，2026-11-01）**：人格从「一个路径」变成可枚举、可安装、可切换的对象。目录约定：
- 用户级 `<configHome>/personas/*.md`（跨项目可用；`install` 缺省装这里）
- 项目级 `<cwd>/.daluo/personas/*.md`（跟仓库走、团队共享；`install --project` 装这里）
- 同名时用户级胜出（与设置「用户级覆盖项目级」的既有优先级一致）
子命令：`list`（列预设 + 当前默认）/ `install <文件|URL> [--project] [--force]`（空文件、重名不同内容 fail loud）/ `update <id>`（按来源重装）/ `remove <id> [--project]`（删默认指向的人格时提醒先 `clear`）/ `use <id>`（写设置 `agent.personaFile`，写前校验文件可读）/ `clear`（删键，回到缺省编程 agent）/ `show <id>`。

**远程分发（`install <https://…>` / `update <id>`，2026-11-01）**：装的是**下载到本地的人格文件副本**，不是「运行时按 URL 现拉」——运行期零网络依赖（拉取失败不会让某个会话静默少一块身份）。规则：只认 `http(s)`（`ftp://`/`file://` 明确拒，报「只接受 http(s)」）；单文件 ≤ 256KB；15s 超时；非 2xx / 空正文 / 超限 fail loud；id 取 URL 末段（去 `.md`，空则 `persona`）。来源记录 `<人格目录>/<id>.source.json`（`{ url, sha256, installedAt }`）：`update <id>` 按来源重拉并覆盖（内容未变则原样保留并如实说「内容未变」）；`list` 对带来源的条目标「远程」。**未做**：人格市场 / 中心化目录（索引、评分、签名校验）——那要先定信任模型，触发条件 = 真实市场诉求。

**Web 设置里的人格页（2026-11-01）**：`GET /settings` 随 `values` 回 `personaFile`（当前默认）与 `personas`（`{ id, file, scope, current }`，`current` 按**真实路径**比对——同一个 id 可能用户级/项目级都有）；`POST /settings { personaFile }` 设默认（字符串先按真实路径校验可读，坏路径 400；`null` 清空）。页面上如实写「新会话生效」：写的是设置，不假装改当前会话已发出的 system。同页可**新建**人格（`POST /personas`，校验与 CLI 同源、写同一目录约定；模板只在页面里），另有一个「让 Agent 帮我创建」入口——它不写文件，只把一句话放进新会话，由 agent 自己用 `daluo persona` 收尾（原则：让 agent 学会用 daluo 自己，不在模板里开第二份 API 文档）。行内编辑已有预设本期没做。

**为什么替换而非拼接**：拼在 `CORE_SYSTEM` 后面会让模型收到两份身份（"你是编程 agent" + "你是人格助手"），冲突时按位置赌输赢；整份替换才让装配方对身份有单一来源。缺省不传 ⇒ 逐字沿用 `CORE_SYSTEM`（既有行为不变，`prompt.test.ts` 回归）。

**与子代理 `persona` 分工**（`spec/subagent-roles.md`）：那个是**子代理的职责描述**（进 `extraSystem`，与父的 `SUBAGENT_CHILD_PROMPT` 拼接）；本节的 `coreSystem` 是**整个会话的身份**（替换静态 system 首段）。两者可叠加：人格 agent 仍可给子代理派角色。

**边界（如实记）**：`coreSystem` 是**装配期参数**（与 `projectDocs` 同款），不新增会话事件。真发出去的 system 每轮由 `prompt/system` 事件留档（变化时记），但 `--resume` 恢复会话时静态 system 会按**当前装配参数**重算——不重传 `--persona` 就退回 `CORE_SYSTEM`。要让「恢复后零漂移」需把 `coreSystem` 落进装配状态或 `prompt/system` 的独立字段（改事件契约须先改 spec + 测试）；触发条件是出现真实的人格漂移诉求，而不是提前造。

## 与上游的取舍（最低优先级）

| 上游做法 | daluo | 理由 |
|---|---|---|
| 按模型族校准（Tianshu `MODEL_CALIBRATIONS`） | 不做 | daluo 是模型无关的 agent；绑定单一模型族与定位冲突（**留待有多模型实测证据再议**） |
| 按厂商分档 prompt（opencode 8 份 `.txt`） | 不做 | 同上 |
| 子代理 prompt 字节级裁剪（Tianshu `static-subagent.ts`） | 不做 | daluo 子代理复用同一 prompt（`enableSubagent` 控制工具面） |
| 注意力过滤（Tianshu `attention-filter.ts`） | 不做 | 属产品壳，当前排低 |
| XML 标签分节（Tianshu） | 不做 | daluo 用自然语言 + 列表；无证据表明 XML 更优 |
| prompt 外置到配置（spica `sirius.json`） | 不做 | 集中单文件的好处 dsh 踩过坑（YAML 里两份在漂移） |
| 会话中 system 更新**折回首条**（pi `supportsMidConvoSystemMessages`） | 不做 | 折回 = 重写首条 system ⇒ **重写前缀、整段缓存失效**；daluo 的动态内容走 user 侧 + 日志（决策 7/8），无此需要 |

## 做对的地方（勿改）

1. **身份在最前**——dsh 踩过「persona 渲染在工具引导之后」的坑（`2026-07-05` note），daluo 顺序正确
2. **动态内容走 user 侧**——与 claudecode/dsh/sirius-base 一致（只有 opencode/sirius 走 system）
3. **中文无忧**——Tianshu 用 14,190 中文字符，证明中文 prompt 完全可行
4. **单文件集中**——避免 dsh 的「工具引导分散在 YAML、两份漂移」

## Testing 判据

`test/agent/prompt.test.ts`（26 例）：新增 6 例锁死本次补强——
- 如实报告（含「绝不」「未验证」）
- 安全与谨慎（可逆性 / rm -rf / git reset --hard / 一次授权）
- 代码纪律（改前先读 / 不加超范围 / 注释克制）
- 环境节按传入渲染（未传则不出现）
- 工具偏好按在场工具渲染（不在场的不提）
- 一个工具都没有 → 整节不出现

> 顺带修正一处**脆测试**：token 自校准原断言写死 `> 0.25`，依赖 system prompt 长度——提示词增补后失效（0.2472）。改为「EMA 被更新 + 仍在合理量级（0.2~0.3）」，不写死绝对值。

### 演进：上下文块的去重窗口（2026-09-22，自审轻项）

**问题**：去重原先只跟**最后一条** `context` 块逐字比。于是「本轮有提醒（块 = `A+提醒`）→ 下轮提醒被消费掉
（块 = `A`）」会**来回各追加一次**——多两条 `context/injected`，而且**前缀从该点起重算**（缓存白炸一次）。

**修法**：`shouldInjectContext(history, block, window = 5)`——跟**最近 K 条**比，判据是
「逐字相等 **或** 它是一份更长版本的前缀」（后者正是提醒进出那一幕：新块 `A` 是旧块 `A+提醒` 的前缀 ⇒ 没有新信息 ⇒ 不追加）；
窗口有界（防「很久以前注入过」把后来的新块吃掉）。

**判据**：`prompt.test.ts` 新增 5 条（★相等/前缀都不注入 / ★反向（新块更长）要注入 / 真·新块注入 /
窗口有界）+ **既有那条「env 快照 + 自动记忆」判据再翻面**：第二轮没有任何新信息 ⇒ **不追加新块**
（历史里那条首轮块仍在，它带着被召回的记忆——模型已经看到过）。
**变异**：**M-BJ** 退回「只认逐字相等」 ⇒ **1 红**（退出码 1）。

### 演进 2026-10-23：模型名移出静态 system（`env.model` 删除）

**缺陷**：环境节第一行是 `模型：<llm.model>`，写的是**声明的**模型（装配时取 `llm.model`），而真答这一轮的是
`message/assistant.model`（= `servedModel`，含 `before/request` 改写与 transport 的逐模型 fallback）。
跨家降级那一刻，system 原文说「模型：deepseek-flash」、日志说实际是别家 ⇒ 读 `prompt/system` 的人被判错。
两处各存一份同一事实，必然漂移（同 `G1-04` 自审 M1 那族的形态）。

**先否掉的那条路：跟着 `servedModel` 走**。看着更"诚实"，代价大到不该付：
①那行是环境节**第一行**，一个字节变化 ⇒ 从那里起的 system + 工具面 + 历史**整段前缀作废**——
而同家备模型本来能复用前缀，等于把一次 429 的代价放大成「重算整段前缀」；
②归因会因此多出一条「静态 system 变了」，那是**假的第一原因**（真原因在 `model` 那条 finding 上），
排查会被引到「谁改了 system」—— 没人改，是代码自己改的。

**落法**：删掉这行，并连字段一起删（`SystemPromptOpts['env'].model`、`request-step.ts` 的传参）——
留着类型而没有读侧就是无读侧的字段，`check-*` 那族闸本来也不允许。模型身份继续只由
`message/assistant.model` 一个来源承载。

**代价（如实记）**：所有现存会话的静态前缀变一次（`prompt/system` 内容少一行、页面展示跟着变）。
这是一次性的发版级变更，换来环境节不再有会过期的字段，也不再诱使后来人把「降级状态」塞进前缀。

**判据（`system-prompt-record.test.ts` 1 条，替换掉原来那条「换模型 ⇒ 多记一条」）**：
★ 换模型 ⇒ 真发出去的 system **逐字相等**、`prompt/system` **不新增**（并自检两条请求的 `model` 字段
确实不同 —— 否则测的是个没换模型的场景）。原「只在变化时记」拆成独立一条（同配置两轮仍只有一条）；
「变化时再记」本来就由工具面那条判据覆盖，没有丢。
**变异 1/1 真红**：把 `模型：${env.model}` 加回 `renderEnvSection` ⇒ 上面那条的「逐字相等」先红
（第一次变异打错了锚点——文件里有两处 `const lines: string[] = []`，打到了工具偏好那节，加载期就崩、
`no tests`；那不是阴性结果，重打后才真红）。

## 演进：**回复即交付**——不许自作主张造文件（2026-11-25，真缺陷）

**现场**（`codewave/.daluo/sessions/s-1795597365348.jsonl`）：用户只说了一句「具体分析下这些项目，同时分析」
（句子本身还没说完），助手自己决定产出 **7 份 `.daluo/analysis/*.md`（共 148K）**，然后因为「改过文件」
连续触发两道完成门：先被要求跑真实验证（`verify.sh` 里一条跨仓断言跑了 **558.8 秒**），再被要求起独立
验证者复核四条安全结论。用户的原话是「我啥时候要他输出报告了」。

**根因（两条，都在提示词层）**：

1. `SUBAGENT_PROMPT` / `WORKFLOW_PROMPT` 里的「**多工件产出**」是**无条件**引导（「多页面/多文件/多模块
   文档等彼此独立的交付物也用它 fan-out」）——模型把「分析六个仓」读成「一批彼此独立的交付物」，
   于是开始产文件。那两条引导本来是为「用户点名要一套文档的 5 个章节」写的（2026-09-15 案），
   但没写「工件必须是用户要的」这个前提。
2. `CORE_SYSTEM` 有「不加超范围的改动」（针对**代码**），但没有针对**交付物**的对应纪律。

**落法**：

- `CORE_SYSTEM` 增一条「**回复即交付，不要自作主张造文件**」：除非用户明确要「文件 / 报告 / 文档 / 落盘」，
  否则不要写 md / 分析报告 / 汇总文档；并写明代价——**写文件是改工作区**，会留下用户没要的产物、
  并把本轮拖进验证/复核流程。
- 两条多工件引导**限缩**成「用户明确要求的多个工件」「限用户明确要的那批交付物，不要自己发明」。

**判据**：`packages/core/test/agent/prompt.test.ts`——核心纪律含「回复即交付」与前提句、含代价句；
两条引导含限缩措辞且旧的无限定说法不再出现（负向断言）；原来那条「多工件产出」判据同步改成新口径。

**边界（如实记）**：这是提示词层约束，没有机械闸能证明模型一定遵守；真回归要靠真 LLM 冒烟
（`test:smoke`，不进 pre-commit）。另：**用户真要文件时这条不拦**——它只要求「先有明确要求，再落盘」。

## 演进：按 **claudecode + codex** 重写 core（2026-11-25，用户「可以直接复制改改，提示词不算抄」）

**口径**：逐条读过原文再改写，不凭印象；取源与章节对应写在这条下面。**只抄口径，不搬产品事实**
（模型名、计费、内部命令、Anthropic 特有工具一律不搬）；本仓自己的硬契约（完成门 / 豁免登记 /
如实报告 / 权限确认）原样保留，且判据钉住「不许被对齐冲掉」。

**取源**：

| 来源 | 位置 | 抄了什么口径 |
|---|---|---|
| claudecode | `src/constants/prompts.ts` 的 `getSimpleDoingTasksSection` / `getActionsSection` / `getUsingYourToolsSection` / `getSimpleToneAndStyleSection` / `getOutputEfficiencySection` | 先读后改、不造文件、不为不可能场景加防御、不加向后兼容垫片、安全（OWASP）、不给时间估计、review 先给发现、emoji/冒号/URL 三条输出禁忌、结论先行 |
| claudecode | `getSessionSpecificGuidanceSection` | 「不知道用户为什么拒绝」才用提问工具（与本仓 `ASK_PROMPT` 同口径） |
| codex | `protocol/src/prompts/base_instructions/default.md` | preamble（工具调用前一句话）、长任务进展更新、用户看不到命令输出要转述、ambition vs precision、**AGENTS.md 作用域**（本仓已有项目规范节） |
| codex | `core/gpt_5_codex_prompt.md` | **脏工作树四条**：绝不还原没做的改动、不 amend、意外改动立刻停下问、破坏性 git 先确认；review mindset |

**结构**（`CORE_SYSTEM` 五节，判据按节钉）：沟通与汇报 / 做事纪律 / 工作区纪律 / 执行风险 /
验证与如实报告。实测 4457 字符（≈2.2k tokens，含中文按字计的保守估计），与 claudecode 的 core
同量级；每轮都发，故**只留能改变行为的口径**（不复述工具清单——那份在 `renderToolPreference`）。

**判据**：`packages/core/test/agent/prompt.test.ts` 新增 5 条（沟通三件 / 输出风格五件 / 做事五件 /
工作区四条 / 「本仓特色不许被冲掉」五件）；既有 4 条按新节名微调，语义不变。

**边界（如实记）**：提示词只约束「模型读到什么」，证明不了它照做——真回归靠 `test:smoke`；
另外这段每轮都进请求前缀，**加长会直接吃缓存与成本**，所以「对齐」不等于「把所有上游文案搬进来」。

## 演进：第二轮对齐——跨调用行为口径 + 外部 hook（2026-11-25）

第一轮对齐的是 core 的**结构性章节**；这一轮是「全面看看还有没抄完的」之后的补口，补的全是
**跨调用的行为口径**（不是单条工具描述），取源同样逐条读过原文：

| 来源 | 抄了什么 | 落在哪 |
|---|---|---|
| claudecode `getSystemRemindersSection` | 系统注入的标签/块不是用户原话；上下文会自动压缩，因此不受窗口限制 | `CORE_SYSTEM` 沟通节（改写成中文并点名压缩边界） |
| claudecode `getSimpleSystemSection`（deny 那条） | **被拒绝不要原样重试**：先想为什么，再换做法 | `CORE_SYSTEM` 做事纪律 |
| claudecode `getUsingYourToolsSection`（parallel 那条） | 无依赖的多个调用**同一轮并行发出**；有依赖的串行 | `CORE_SYSTEM` 做事纪律 |
| claudecode `BashTool/prompt.ts` 的 git safety protocol | 只在用户明确要求时提交、显式点名文件（不用 `git add -A`）、不 amend、不跳钩子、不 push、交互式命令不进 bash | `CORE_SYSTEM` 工作区纪律 + `renderToolPreference` |
| claudecode `CYBER_RISK_INSTRUCTION` | 授权测试/防御/CTF 可帮；DoS、大规模攻击、供应链投毒、恶意规避检测要拒 | `CORE_SYSTEM` 执行风险 |
| claudecode `TodoWriteTool/prompt.ts` | 3 步以上才建、**做完立刻标 completed（不攒）**、同时只一个 in_progress、没真完成不许标 completed | `TODO_PROMPT` |
| claudecode `AgentTool/prompt.ts` | 派活像交代新同事（目标/为什么/已排除/边界）、**不把理解外包**、需要短回答写死长度、**别偷看**子代理中间输出、**别替它编结果** | `SUBAGENT_PROMPT` |
| claudecode `getHooksSection` | hook 的反馈**当作用户的要求**；被拦先调整、调不动让用户查配置；hook 自身失败≠同意或反对 | 新模块 `HOOKS_PROMPT`（配了 `hooks.commands` 才装配） |
| codex `approval_policy/on_request.md` | 「按命令段独立判定」「被沙箱拦下再申请升级」的口径 | 与 `CORE_SYSTEM` 的「被拒绝不要原样重试」同义，不单列（本仓的升级是 `escalate` 工具 + 结构化拒绝码） |

**判据**：`prompt.test.ts` 新增两组共 11 条（第二轮 8 条 + HOOKS_PROMPT 3 条），其中接线那条钉的是
「`request-step` 真的从 decision 读 `EXTERNAL_HOOKS_SERVICE` 并传 `hooks`」，不是只加了个开关。

**有意没抄（附理由，免得下一个人以为漏了）**：

1. **上游的工具级长描述**（`BashTool` 369 行、`FileRead`/`FileEdit`/`FileWrite`/`Glob`/`Grep` 的 prompt）：
   本仓对应工具**自己有中文描述**（绝对路径、offset/limit、`nextOffset` 续读坐标、结果预算、文件门），
   抄进来就是第二份口径——`spec/tools.md` 的规约是「清单/枚举只点符号名，不复述」。
2. **本仓没有的工具**：`apply_patch`、`update_plan`、REPL、PowerShell、NotebookEdit、WebSearch、MCP 资源、
   `sleep`、`brief`、`schedule_cron`、`team_create/delete`（本仓团队是 peer 模型）。
3. **CC 的 agent 类型清单 / fork-self 语义**：本仓是 `subagentRoles` + 显式 `subagent` 工具，没有 fork 自身。
4. **CC 的 ant-only 段**（`USER_TYPE === 'ant'` 内部实验、undercover、output styles、language section）：
   内部实验开关，对外构建本就被裁掉。
5. **codex 的按模型提示**（`gpt_5_codex_prompt.md` 等）：模型特定调优，本仓模型无关且中文输出。
6. **codex 的 approval/sandbox 前置说明**：本仓在**发问那一刻**由 policy 把「无 OS 隔离/档位」写进问题
   （`bareRunCaveat`），且拒绝带结构化 code；放进静态 system 会随会话切档改变前缀（缓存碎片化），
   真要做得走动态 context 块（未做，记在 TODO）。
7. **codex 的 final-answer 排版细则**（标题大小写、bullets 4–6 条、不要嵌套）：本仓已有「简洁/结论先行/
   路径:行号」，再细化收益低于提示词成本。

**边界**：`CORE_SYSTEM` 已到 5358 字符（≈2.7k tokens，每轮都发）。eval 的三条「提示规模上限」
（3000/2900/3200）实测剩 ~140 token 余量——**下一轮再加口径必须先删旧的**，否则闸会红。

**连带修的一处判据前提**：`prefix-cache.test.ts` 的「暖前缀」那条靠「第 1 轮不压缩、第 2 轮才压」成立，
阈值原本卡 2_500（第 1 轮 ≈1_808 / 第 2 轮 ≈2_700）。提示变长后第 1 轮估到 ≈2_250、第 2 轮 ≈3_150，
两次都还在旧阈值两侧但第 1 轮**被推到了不该压的位置**（实测红：`自检：第 1 轮不该压缩`）⇒ 阈值上移到
3_000（窗口 20k、预留 17_000），并把推导写进那条用例的注释——**改阈值必须重新说明「为什么它落在两者之间」**。

## 演进：权限档 / 沙箱事实进**动态上下文块**（2026-11-25）

**问题**：模型此前不知道自己跑在哪个权限档、bash 有没有被沙箱包住——只能靠「被拒了」倒推。后果两种都贵：
① 以为无约束，写出越界命令再撞墙重试；② 以为处处要问，把本来会放行的动作拆成一堆小步绕路。
上游把这件事写进每轮可见的说明（codex `prompts/templates/sandbox_mode/*.md`：`Filesystem sandboxing defines
which files can be read or written…`；`approval_policy/*.md`：`Approval policy is currently …`）。

**为什么不进静态 system**（这条与 `spec/system-prompt.md` 的既有纪律一致）：档位会**会话内变**
（TUI `/danger`、Web 权限档芯片落 `policy/profile` 事件）——写进静态前缀 = 每次切档炸一次缓存。
所以走**动态 `[context:policy]` 块**（与 date/workspace 同一机制，逐字去重、位置固定在日志里）。

**落法（单一来源，不另算一份）**：

- 新 `packages/core/src/agent/policy-facts.ts`：`PolicyFacts`（profile / 沙箱是否请求 / 后端 / enforcement /
  `autoApproveAsks` / `autoApproveEdits`）+ `computePolicyFacts()`（用 `getProfile` **闭包**，会话切档立刻反映）
  + `policyContextText()`（纯函数，五~六行）。
- `assembleDecisionContext` 用**装配层的同一份 policy 配置** `ctx.provide(POLICY_FACTS_SERVICE, …)`；
  `request-step` 每轮 `ctx.decision.get()` 读并拼块——页面显示的档与 policy 实际用的档从此同一个真相。
- 内容：档位 / 沙箱是否有 OS 隔离（无后端时**如实说「无 OS 隔离」**）/ 会不会问你 / bypass 与 acceptEdits
  的放宽（并说明硬墙仍在）/ **有没有确认通道**（没有 ⇒ fail-safe 直接拒）。
  **bypass 下不说「没有通道会拒」**——那两句在同一轮里互相矛盾（判据钉住）。

**判据**：`packages/core/test/agent/policy-facts.test.ts` 9 条——纯函数（三档 / 无后端 / 无沙箱 / bypass /
acceptEdits / 有与没有通道 / bypass 不矛盾）+ 真 runner 两条（provide 了 ⇒ 会话日志有 `[context:policy]` 且
**静态 system 不含「权限档：」**；没 provide ⇒ 一个字节都不加）。
**真机验证**：`daluo run --trust` 在 `DALUO_PROFILE=workspace` 与 `--permission-mode bypassPermissions` 两档下
各跑一次，日志里分别读到「权限档：workspace … 只在 OS 沙箱可用时自动」与「不会弹确认（bypassPermissions）…」，
且 `prompt/system` 里没有这两个块。

**边界**：这个块每轮都发（约 4 行 ≈ 200 字符）；档位不变时靠「整块逐字去重」只注入一次。它只描述**事实**，
不替代 policy 的判定——真拦截仍在 policy 那一侧。

## 演进：项目级**个人**规范 `*.local.md`（`M-01`，2026-11-25）

**缺口**：项目规范只有 `AGENTS.md` / `CLAUDE.md`——两者都进 git。于是「这是我本机的偏好，不该提交」
无处安放：塞进用户级 `~/.claude/CLAUDE.md` 就与具体项目脱钩（每个仓都会读到），写进项目文件又会污染团队约定。

**落法**（对齐 CC 的 `CLAUDE.local.md` 与 wave 的 `AGENTS.local.md`——两边名字不同，真实仓里都可能出现，**两份都读**）：

- 候选顺序变成**五处**：`~/.claude/CLAUDE.md` → 项目 `AGENTS.md` → 项目 `CLAUDE.md`
  → 项目 `AGENTS.local.md` → 项目 `CLAUDE.local.md`。
- **个人文件排在团队文件之后**：`local` 的语义就是「覆盖」，这样也免得同一件事先在个人文件里写一遍、
  再被团队文件盖掉（判据钉住「渲染顺序 = 优先级」，不只是数组顺序）。
- 注入文案明说它是**本机个人**规范（不进 git），并补一句「别在给别人看的产物里引用它」——
  否则模型会把个人偏好当成团队约定写进 commit message / 文档。
- `.gitignore` 加这两条（本仓自身也照此办理）：只存在于使用者本机。
- **缺了零回归（逐字）**：顺序说明**按实际存在的文件生成**——没有 `.local.md` 的仓输出与从前**逐字一致**
  （不是「加载结果等价」那种更弱的口径；判据同时钉「不含 `.local.md`」与旧的三步顺序句）。
  于是**现存会话的静态前缀不会因本刀变化**；只有真建了个人文件的会话才见到新的五步说明（那是新会话/新文件）。

**判据**（`core/test/agent/project-docs.test.ts`）：五份齐全时的顺序与内容逐条对上；
只有 `AGENTS.local.md` / 只有 `CLAUDE.local.md` 各自能读且 `source` 正确；渲染文案含「本机」；
「团队文件在个人文件之前」的顺序判据；缺文件仍 `undefined`（既有阴性对照不变）。

**边界（如实记）**：
- 只认仓根这五处（不做父目录链 walk、不做子目录嵌套——后者是 `M-02` 的活）；不做可配文件名列表。
- `.gitignore` 用的是**根级**模式（`/AGENTS.local.md`）：子目录里的同名文件**不会**被忽略——那是使用者自己的事，
  我们不该替他决定整个仓的忽略面。
- 「不进 git」是**默认约定**而非强制：它可能是**已被跟踪**的文件（有人先提交了）。工具侧不检查这一点——
  真要强制得改 git 状态，超出「读规范」的职责。
- 最坏情况：五份 × 每份 40000 字符 = **200000 字符** 进静态 system（`G4-28` 那条口径仍是「按份限、不按累计」）。
  真实仓几乎不会五份都写满；真撞上时先量分布，再谈累计上限。

## 演进：子目录规范的**懒注入**（`M-02`，2026-11-25）

**缺口**：`project-docs.ts` 只在**会话建立时**读仓根那几份 ⇒ monorepo 里 `packages/x/AGENTS.md` 的约定
**永远进不了上下文**。模型按根规范改子包，就违反了子包的规矩，而且**没人会发现**（根规范看起来"已经读过"）。
上游（CC 的 `nested_memory` / wave 的 `nestedMemory.ts`）的做法：`Read` 到某子树里的文件后，沿祖先链
由远到近注入该目录的记忆文件，会话级去重、只读触发。

**本仓的落法：不新增任何状态，纯从 fold 态推导**（与上游最大的差异，也是它便宜的原因）：

- 候选目录 = 本会话里**成功读过**的文件所在目录（`log.state.toolCalls` 里就有 `input.path` 与结果），
  沿祖先链上溯到仓根，**不含仓根**（根规范已由 `project-docs` 常驻，重复注入等于付两遍钱）。
- 产物**只取决于会话历史 + 磁盘现状** ⇒ ① 不引入进程内注册表（不经 `IN_PROCESS_STATE`、不跨会话串味）；
  ② 块文本稳定 ⇒ 走既有的 `shouldInjectContext` **块快照**去重（不是「按份去重」：目录集增长时新块不是旧块的前缀，
  会**整块重发一次**，已注入的份随之再来一遍——如实记，别读成「同一条永远只发一次」）；
  ③ 历史压缩掉旧调用后那些目录不再被推导（**已注入的内容仍在压缩前的历史里**；压缩后若还需要就重读一次
   ——这是「不另存状态」的代价，别读成「永远不丢」）；
  ④ 服务器那份「按根缓存」的决策装配也不会串会话——这里根本不用决策装配。

**四条纪律**：

1. **只读触发**：`read` 是唯一触发器（它同时是「我读过这个文件」的确定信号，且 input 里就有路径）。
   `write`/`edit`/`multiedit` **不算**（改一个文件不代表读过那套规矩）；`grep`/`glob` 也不算
   （它们的入参是**范围**不是文件，拿范围当触发器会把整棵树都当「读过」）。
2. **由远到近**：浅层在前、深层在后（冲突以后者为准），同深度按路径字典序——**顺序必须稳定**，
   否则每轮文本都变、块去重失效、前缀缓存白炸。
3. **同目录先 `AGENTS.md`、后 `CLAUDE.md`，冲突以靠后的 `CLAUDE.md` 为准**（「顺序即优先级」，与根规范同一口径）。
4. **仓根与仓外都不注入**：根已常驻；仓外是别人的规范（跨根读是另一回事）。

**预算：最终进模型的是 4000，不是 4×40000**（第一轮独立审查抓的 P0）。`buildContextBlock` 对**每个 context 块**
另有 4000 字符上限（`MAX_CONTEXT_BLOCK_CHARS`），所以渲染阶段就在 4000 里按份分配（保底 600 字），
**放不下的份如实点名**「还有哪几份没放下 + 用 `read` 直接读」——静默丢份会让模型以为那个子树没有规矩。
读盘上限仍是每份 40000（与根规范同口径）；**每轮上限按目录计（4 个目录，因此最多 8 份文件）**；
超长单份标「已截断」并给**实际给了多少字**。

**与根规范同一个开关**：`DALUO_PROJECT_DOCS=off` 连子目录一起关（只关一半等于控制面失效）。
开关的**生效值由装配方算好递进来**（`RunInput.projectDocsDisabled` → scheduler ctx，缺省才落回 `process.env`）：
宿主（server）的配置面 env 与进程 env 可以不同，两处各读一份就会一个开一个关。

**冲突口径**（与根规范一致）：同目录**先 `AGENTS.md`、后 `CLAUDE.md`，以靠后的 `CLAUDE.md` 为准**
（「顺序即优先级」）。第一版模块头注释与 spec 写的是「AGENTS 优先」，与实现顺序相反——已统一为 `CLAUDE.md` 为准。

**相对路径**：`read` 的描述要求绝对路径；真给相对路径时，只有在**没切过工作目录**的情况下才按仓根解析，
切过就跳过——**判据是「`workingDirectorySeq` 有没有出现过」，不是「当前值是否等于仓根」**：
`working_directory reset` 会把当前值写回根，用值判会把「在子目录读过、随后 reset」误判成没切过 ⇒ 注入错的子树
（第三轮独立审查指出）。一句话：**宁可少注入，绝不注入错的**。

**块次序**：嵌套块排在**记忆块之前**。记忆块的前缀去重不变量是「正文消失 = 尾部缩短 = 仍是前缀」；
会**增长**的嵌套块若排在它后面，正文一消失新旧块就不再是前缀关系 ⇒ 白追加一条整块（含几 k 嵌套规范）。

**子运行继承**：子代理 / 验证者 / 团队成员三条嵌套 run 都继承 `projectDocsDisabled`（与 `projectDocs` 同路）——
否则父 run 关了、子 run 回退到 `process.env` 再猜一次，半开关会在嵌套里复发。

**判据**：`core/test/agent/nested-docs.test.ts` **27 条** —— 读过子目录文件才注入 / **六种非读工具都不触发** /
读失败不触发 / 由远到近 / 仓根不注入 / 仓外不注入 / 相对路径按 cwd 解析 / 空文件当没有 + 每轮上限 /
超长如实标截断 / 没有就零回归 / **同样输入两次给同样文本（稳定性）**。
**端到端判据**（可重跑，不再只是"真机验过"）：`nested-docs.test.ts` 里用 mock LLM 记录真请求体——
第一轮读子目录文件后，**第二轮请求体里出现该子目录的 `AGENTS.md`**，且**仓根规范不在其中**；
另有一条 `DALUO_PROJECT_DOCS=off` 时**不许**出现。

**边界（如实记）**：
- 它是**追加**（不是覆盖）：同一件事在根规范与子目录规范里都写了，靠「越靠后越具体」让模型取后者。
- **压缩会把它带走**（第一轮审查纠正了原文的乐观说法）：`compaction` 会清掉旧的 `toolCalls`，
  于是那些目录不再被推导出来。已经注入过的内容仍在被压缩前的历史里；**压缩之后若还需要就重读一次该文件**
  ——这是「从 fold 态推导、不另存状态」的代价，与「不新增状态」的收益是同一笔账。
- 每轮上限按**目录**计（一个目录里的 `AGENTS.md` + `CLAUDE.md` 算同一处规范）；**被上限砍掉的份也进「没放下」清单**
  一并点名——按文档份数计时会让「两个目录 4 份文件」就占满配额，第三个目录的规范无声消失。
- 只看 `toolCalls` 的**最近 50 条**（长会话里地图会累积；50 条够覆盖「刚读过那块」，也不至于每轮扫全史）。
- **不做** `@include` 递归；**祖先链扫描已经做了**（`M-02`：按「读过的文件」回溯到仓根，而不是按工具触达的目录扫全树）。

## 演进：上下文压力**档位提示**（`V-02`，2026-11-29）

**问题**：压缩前的临界预警只有一条 0.9 档（`CONTEXT_WARN_BLOCK`）。更早的 60%/80% 水位模型完全
不知道——它察觉不到自己正在把上下文用满，等看到预警时往往只剩「把结论落盘」一两轮的余量。

**设计约束（决定取舍）**：动态 context 块是 **append-only**（块追加进日志、不回写历史）。
所以**不做**实时百分比、实时 token 数：高频变化的文本每轮都会变，既每轮往历史里灌一条，又让
`shouldInjectContext` 的「逐字相同」去重失效、每轮重算前缀。只做**阈值触发**，且文本只带档位与分母。

**做法**：
- 档位：用量跨 **60% / 80% / 90%** 时各注入一条 `[context:context-pressure]`。分母是
  `contextThresholdTokens(budget)`（窗口 − 输出预留 − buffer），分子是
  `measureContextTokens(...).promptTokens`（历史 + 静态 system + 工具定义）——**与发送前压缩同一套口径**。
- **压力是独立的小事件，不并进主 parts 块**（对抗审查 P1）：主块是 date/skill/workspace/记忆的合成体，
  把压力并进去后跨 60→80 时新块与旧块不是前缀关系 ⇒ `shouldInjectContext` 会追加**完整新块**
  （静态内容每跨一档重发一次，最多 3 次）。独立事件只有档位+建议几十字 ⇒ 跨档的增量就真的只是这几十字。
- 文案分母写**压缩阈值**（如「上下文压力 80% 档（压缩阈值 167000 token）」），不写 raw window——
  否则会被读成「80% × 窗口」，与判据口径错位。
- 文本不带精确百分比/token 数：同档同阈值 ⇒ 逐字相同 ⇒ 既有去重窗口（最近 5 条）让它不重复追加。
- 文案带一句**静态**提醒「本提示基于当时估算；若其后发生压缩，以压缩后的实际用量为准」——压力在压缩
  **之前**测，其后一旦压缩，这条描述的水位就过时；但去重要求同档同文案，故只能是固定句。
- **跨档只给当前最高档**（一次从 50% 跳到 85% 时不补发 60% 那条——那个提示已经过时）。
- **窗口未知 ⇒ 零注入**：装配方没给 `compactBudget` 时不算、不拿缺省 128k 编一个档位。
- 开关 `DALUO_CONTEXT_PRESSURE`：缺省开，写 `0` 关（`false`/`off`/`no` 也认；坏值 fail loud，同
  `DALUO_AUTO_RECALL` 族）。**开关先校验**，与有没有 `compactBudget` 无关（无预算时的坏值同样抛）。
  关掉时该段连测量都不做，请求与改动前逐字节相同。
- 位置：request-step 主 context 块**之后**、发送前预算之前，独立 append 一次 `context/injected`。

**为什么不做实时时分**：`date` 按会话起点锚定（本文件决策 7 那条）；实时时分每轮都变，等于把
append-only 通道变成高频噪声源。同理，压力提示只在**跨档**时出现，不做「每轮刷新水位」。

**判据**（`packages/core/test/agent/context-report.test.ts`）：
- [AC-1] 跨 60% 注入一块；同档第二轮零新增（两块请求体里都只有一份）；文案含压缩阈值、不含 raw window、
  含「以压缩后的实际用量为准」。
- [AC-2] 跨到 80% 追加新块，且不重写历史（60 档那条事件仍在、seq 在前）；请求体第二轮同时带 60 与 80。
- [AC-3] 低于 60%，或没有 `compactBudget`（窗口未知）⇒ 零注入。
- [AC-4] `DALUO_CONTEXT_PRESSURE=0` ⇒ 请求体逐字节等于「功能在任何档位都不加字节」的基准（低水位那一跑）；
  无预算 + `=abc` 也必须 fail loud。
- [AC-5] 跨 60→80：只追加压力小文本，date 等静态块在请求体里**只出现一次**（P1 的防「整段重发」判据）。
- [AC-6] 档位边界：恰好 60/80/90 触发；`NaN` / `thresholdTokens <= 0` / `Infinity` ⇒ `undefined`。
- [AC-7] 压力分子含静态 system + 工具面开销（大工具面把小历史推过 60%；`overheadChars` 置 0 则红）。
- [AC-8] 文案只出现档位百分比，不混入精确百分比/小数（`62.0%` 会让判据红）。

**边界（如实记）**：
- 90 档与既有 0.9 临界预警**并存**：两者说的不是同一件事（档位块给档位+窗口+压缩建议，预警块给
  「立刻落盘」）。这是刻意的冗余，不合并——预警块是 issue #2 的历史语义，档位块是水位感知。
- 去重沿用**最近 5 条**窗口：压缩把较早的档位块挤出窗口后，若水位回落再上升，同档可能再次追加。
  这是既有去重机制的边界，不为它引入第二套状态（「可从日志推出」的判据不成立）。
- 若会话中途换模型导致窗口/阈值变化，块文本里的压缩阈值数变了 ⇒ 新文本 ⇒ 追加一条新块——这是**要的**
  行为（口径真的变了），不是去重失效。
- 压力提示**不随压缩重算历史**：压缩后若水位回落到低档，旧的高档小文本仍留在历史里（它当时确实真实）；
  文案里的「以压缩后的实际用量为准」就是给这件事的兜底说明。
- 档位是**估算**（与压缩同一估算器），不是 provider 实测账单；锚点存在时误差只与锚点后的新增量成正比。
