# 上游 delta 复盘（2026-10-31）：可借鉴 / 已具备 / 不采纳

> 背景：用户要求把 daluo 的参考项目全部拉到上游最新。拉取完成后，对 8 个有更新的仓做了一轮
> 「delta → daluo 现状」的逐条对照，目的是找出**真正值得移植**的机制，而不是「上游有所以也要有」。
> 口径：先由 8 个分析 agent 并行读 delta，再由 Lead 对 P0/P1 逐条回 daluo 源码复核（核对结论见每条的「Lead 复核」）。

## 0. 口径与规模

| 仓 | 区间 | 提交数 | 本窗口实际价值 |
|---|---|---|---|
| deepseek-harness | `687f282e86..ce7073d512` | 2527 | 3 条可移植（另有 2 条反向证据） |
| codex | 作者日期 ≥2026-09-08（历史被重写） | 2007 | 2 条 P1 + 1 条 P2 |
| Tianshu-harness | 作者日期 ≥2026-09-07（历史被重写） | 775 | 1 条 P0 + 1 条 P1 + 1 条 P2 |
| opencode | `68f225a11d..6c24ec9532` | 7019 | 5 条（多为 P1/P2） |
| pi | `e28e70804..9b7a44c48` | 299 | **0 条**（重心是自建 chord 内核，与 daluo 形态冲突） |
| kimi-code | `e5e56bc5f..a2afdbc7d` | 85 | 4 条（P1/P2） |
| ZCode | `0a1fc56d..a60ba6a7` | 2（源码同步，5231 文件） | 2 条 P1/P2 |
| wave-agent | `a7dce16a..4b02d724b` | 364 | 1 条 P1 + 3 条 P2 |

合计约 1.3 万提交，**真正值得动手的只有 1 条 P0 + 7 条 P1**，其余是 P2 或已具备/不采纳。
绝大多数 delta 是产品壳（TUI/Web/desktop）、发布同步、依赖升级、上游自身 bugfix——按简报口径全部排除。

关键背景：daluo 已有 517 条 parity 台账（529 项完成）+ 147 份 spec，所以本轮判断的第一道闸是
「先找 daluo 的等价物」——多数候选在第 1 步就被判 `already`，少数是「daluo 更强」。

## 1. P0（唯一一条：真安全洞）

### P0-1 记忆写入前的 PEM 私钥脱敏失效（Tianshu `1b6d7967`、`fe1bab5b`）

- **上游修法**：块级正则从头行吞到同型 END 尾；补 RSA/EC/OPENSSH/DSA/PGP 头词与 `PRIVATE KEY BLOCK`；
  另补 GitHub/GitLab/HuggingFace/Slack/Stripe/Telegram/npm/PyPI 8 类 token 前缀。
  证据：`Tianshu-harness/src/memory/memory-scrub.ts:41-50`（注释明写「只替头行会让 base64 主体漏存」）。
- **daluo 现状（Lead 复核）**：`packages/core/src/memory/scrub.ts:23` 是
  `-{5}BEGIN (RSA|EC|OPENSSH|PGP|DSA|PRIVATE) KEY-{5}`。这个交替项**对真实 PEM 头全部不命中**：
  `BEGIN RSA PRIVATE KEY` 需要 `RSA` 后立刻接 ` KEY`，而实际是 `RSA PRIVATE KEY`。⇒ 只有裸 PKCS#8
  `BEGIN PRIVATE KEY` 能命中；即使命中，`replace` 也只吃掉头行，主体 base64 原样保留。
  写入收口在 `packages/core/src/memory/memory.ts:489`（`scrubMemoryText(input.content)`），
  所以 `cat ~/.ssh/id_rsa` 之类工具结果一旦被 auto-capture 摘要写进长期记忆，主体会跨会话留在
  `memory.jsonl`。
- **动作**：换块级 + 全类型头正则（无 END 尾退化为只替头行）+ 8 类 token 前缀。**不动事件契约**。
- **判据**：RSA/EC/OPENSSH/PGP 五种头各一条单测；「头行 + 主体 + END 后仍有正文」一条；8 类 token 各一条。
- **风险**：块级 `[\s\S]*?` 需限定「含 BEGIN 头才启用」；替换整块后更容易触发现有
  「占位符 ≥2 且剩余 <12 ⇒ 丢弃」判据，需确认这是期望行为而非新的误杀。
- **工作量**：S。

## 2. P1（7 条：明确收益，建议排期）

### P1-1 流式响应缺 `finish_reason` 时被当成正常完成（wave-agent `2a60e49fd`）

- **上游**：以协议完成标记判完整性——`!finishReason && !aborted` ⇒ 抛「被提前截断」（不采用自动重发）。
- **daluo 现状（Lead 复核）**：`packages/core/src/llm/client.ts:642-645` 只在「content/reasoning/
  toolCalls/finishReason/usage **五样全空**」时抛错；有正文但 `finish_reason === ''` 会按**正常完成**
  返回；idle watchdog（`:600-614`）只在无数据时触发，**干净 EOF 不触发**。
  `spec/llm-transport.md:882`（G7-33）明确记「没有『流中断 ⇒ 改非流式重发』这一招」，触发条件就是
  「真出现流中断导致整轮白跑的实测」。
- **动作**：只做检测半边——缺 `finish_reason` 且非用户中止 ⇒ 按截断报错，**不落 assistant 事件**、
  不自动重发（G7-33 的计费/副作用顾虑仍成立）。
- **风险**：自建网关可能「健康流但不回 finish_reason」⇒ 先量中断率与代价（G7-33 的原话），
  并照抄 `aborted` 排除；判据只认协议标记、不认内容有无。
- **工作量**：S。

### P1-2 审批 ask 未绑定 run 生命周期（codex `a4b4082b5f` 等）

- **上游**：请求结束即收口，不靠 5 分钟超时兜底。
- **daluo 现状（Lead 复核）**：`resolvePermissionAsk`（`packages/core/src/agent/tool-dispatch.ts:180-195`）
  参数里没有 signal/AbortController；`signal` 只传给了 `runToolWithDeadline`（`:476`），
  ask 等待不感知中止；`ask-channel.ts:35` 缺省超时 5 分钟。⇒ turn 被程序化中止时，ask 仍可挂到超时。
- **动作**：ask 收口接 run 的 AbortSignal；中止时按 fail-safe deny 收尾并追加一条可审计的收口原因
  （新增 reason 值需先同步 `spec/` 与事件测试）。
- **工作量**：M。

### P1-3 Guardian 审查载荷无上限（codex `2f452e74b2`）

- **上游**：`truncate_content_to_fit` + `source.complete=false` + `TruncationObservation`，超限如实披露。
- **daluo 现状（Lead 复核）**：`packages/core/src/agent/guardian.ts` 的 `reviewPrompt` 直接
  `JSON.stringify(input)`，无字符上限；`guardianReview` 的 `llm.complete` 只传 temperature/responseFormat，
  未传 maxTokens。bash 的 heredoc/大 patch 会撑爆审查请求 ⇒ LLM 失败 ⇒ 断路器 fail-closed deny（误拒）。
- **动作**：审查载荷硬上限 + 截断后在 prompt 里如实标注（含「已截断」标记），不改裁决语义。
- **工作量**：S。

### P1-4 压缩摘要那次调用的 usage 不进成本账（opencode `65152b7936`）

- **上游**：把压缩调用记成带 `source:"compaction"` 的 usage 事件，UI 与账单可见。
- **daluo 现状（Lead 复核）**：`request-step.ts:382` 的 summarize 闭包只 `extractSummary(res.content)`，
  usage 丢弃；`spec/compaction.md` 的 G1-15 条明写「摘要那次 LLM 调用**不进成本账**（用量只认
  `message/assistant.usage`）」——这是本仓**已知缺口**，不是推测。
- **动作**：为压缩调用落一份 usage；是否新事件类型 vs 扩展 `compaction/summary` 需先改 `spec/session-event.md`
  + 测试（红线：事件契约先改 spec）。
- **工作量**：M（analyst 估 S，按红线补正为 M）。

### P1-5 bash deny 段扫描不展开 `$(...)`/反引号（Tianshu `1005338f`）

- **上游**：`splitShellSegments` 递归抽 `$( … )` 与反引号体；`unwrapShellWrappers` 剥 `( )`/`{ }`/`eval`/
  `sh -c`/`bash -c`；deny 侧「任一段命中即整条拒」。
- **daluo 现状（Lead 复核）**：`packages/core/src/agent/bash-command-scan.ts:19-20` 自己写明残余
  （`$(…)` 内部不展开）；`bash-escape.ts:87` 只按 `&& || ; | 换行` 切段 ⇒ `echo $(rm -rf /)` 只摊出一段
  `echo …`，deny 规则不命中。
- **动作**：在**同一处切段实现**里加子 shell 抽取（深度上限 + seen 集），只在 deny/ask 侧用，
  不进 `可自动放行段`。同 commit 更新 `spec/policy.md` 的边界节。
- **工作量**：S。

### P1-6 子代理被停止/超时后丢失已产出内容（kimi-code `93137cad2`）

- **上游**：从子事件收集部分文本（按码点保留最近 32K），settle 前写入 output 并标
  `[partial output] … incomplete and unverified`；stop 回执带 output 路径与 resume 提示。
- **daluo 现状（Lead 复核）**：`subagent_stop` 只回「已停止子代理 X」（`packages/core/src/agent/
  agent-query.ts:24-25`），`async-agent.ts:160-168` stop 只置 stopped + abort，不保留已产出。
- **动作**：从**子会话的 JSONL 日志**读最后一段 assistant 文本（daluo 比上游更省事，不需要挂事件总线），
  作为 tool/result 文本返回并明确标注不完整/未验证；不要为它新增父会话事件类型。
- **工作量**：M。

### P1-7 append 写失败后的恢复只靠 truncate 回滚（kimi-code `180b7f81e`）

- **上游**：失败时记 `{batch, encoded, baseLength}`，下次 flush 逐字节比对磁盘多出的字节是否为
  intended payload 前缀，一致则只 append 剩余，不一致判冲突不写。
- **daluo 现状（Lead 复核）**：`packages/core/src/session/storage/jsonl.ts:212-224` 写失败后在 finally
  里 `truncate(写前)`，**truncate 失败只吞掉**（注释：仍把原始写错误抛给调用方）；下一次 append 若发现
  末字节不是 `\n` 就补一个换行（`:198-203`），把残行**隔成中间行** ⇒ 之后 `load` 按 spec 直接 fail loud，
  会话永久不可读。上游的偏移比对还顺带解决「半批已落盘 + 调用方重试整批 ⇒ 重复事件」。
- **动作**：只做「恢复偏移」这半边；recovery 状态必须是进程内可丢弃运行态（套 `spec/in-process-state.md`），
  不得落成日志外第二真相。同 commit 补 `spec/jsonl-store.md` 的恢复纪律 + ENOSPC/半批变红用例。
- **工作量**：M；发生条件罕见（ENOSPC + truncate 又失败），但后果是会话永久损坏。

## 3. P2（值得做，但排 P1 之后）

按主题分组，每条都给了上游证据与 daluo 落点。

### 上下文 / 响应正确性
- **工具结果截断按 Unicode 码点边界**（kimi `eb1205c40`）：daluo `tool-result-budget.ts:120-133` 用
  UTF-16 下标，可劈开代理对；而 `session/title.ts:45`、`terminal/session.ts:227-231` 已有正确先例。S。
- **压缩摘要请求按剩余窗口夹紧 max_tokens**（kimi `68a283894`）：daluo `request-step.ts:361-390` 不传
  maxTokens，接近阈值时容易 400 → 静默回落规则摘要（恰在最需要智能摘要时降级）。S。
- **web_fetch 超长页面给续读坐标**（wave `907be0f1f`）：daluo `web-fetch.ts:42-43` 只有 `url`，超 50k 走
  spill stub；read_file 有 `nextOffset`，fetch 没有。只做纯区间 + 显式 offset，不搬「再调一次快模型摘要」。M。
- **流式失败时把已产出部分带在错误上**（opencode）：与 P1-1 同一族，可合并做。S。
- **压缩摘要时给不可信正文加 nonce 围栏**（wave `68b90be76`）：daluo 只有不可见字符清洗，而 web_fetch
  正文确实进压缩摘要那次调用。只有摘要侧加，正常请求别加（会动前缀字节稳定）。S。
- **AskUserQuestion 空 label / 静默丢选项**（wave `454a92b17`）：daluo `ask-user-question.ts:56` 只判
  `typeof label === 'string'`，`""` 通过；格式不对的 option 被 `filter` 静默丢弃。一次报全所有违规项。S。

### 工具面 / 安全加固
- **LSP 单帧上限**（Tianshu `1b6d4760`）：daluo `lsp/client.ts:315-331` 按声明长度无限攒 Buffer；加 16MiB
  上限并走既有坏帧通道。S。
- **技能根逐个隔离 + 不完整披露**（dsh）：daluo `skill/fs-provider.ts` 的 `scanDirNames` catch 后 `return []`，
  一个根读不了会让整份目录静默变短；改为跳过失败根 + 标 incomplete。S。
- **工具产物不进兜底搜索面**（ZCode `3c5b2276`）：rg 路径已跳过隐藏目录，但 rg 缺席时的内置 walker
  （`grep-glob.ts:92-113`）只跳 `node_modules`/`.git`，`.daluo/` 下的日志与正在写的 spill 会进搜索结果。S。
- **步骤准入集与执行面同源**（dsh `9d0c97b9d2`）：daluo 只在 kick 轮 filter 工具声明
  （`request-step.ts:188-192`），dispatch 仍从全量 registry 取（`tool-dispatch.ts:345`）⇒ 声明面与执行面脱钩。
  只影响 kick 一轮，P2。M。

### 生命周期 / 集成
- **临时目录解析器 + 覆盖入口**（wave `202f34b27`）：daluo 三处模块级 `join(tmpdir(), …)`
  （`async-agent.ts:13`、`team/peer.ts:37`、`terminal/rc.ts:117`），TMPDIR 只读/满时首用即抛且不指路。S。
- **MCP stdio 掉线单次重连**（kimi `4be3f0b74`）：daluo 装配期一次连接、失败 fail loud；会话中途子进程
  崩溃后该 server 全部工具失效。只做「瞬时错误 → 重握手一次」，并让 `cache-break.ts` 归因工具面变化。M。
- **冷恢复后重建 read-state**（ZCode `a60ba6a7`）：daluo 的 readSet 是进程内、按会话键存
  （`runner.ts:950-951` 的 `取会话文件态`），冷恢复后新进程为空 ⇒ 编辑已读文件被门拒。要动事件契约才彻底，
  **先量**冷恢复后 read 门误拒频率，再决定做不做。P2（触发条件）。
- **带图请求 413 降级钉住**（kimi `68a283894`）：daluo 把 413 归入 overflow，若大图落在 keep 窗口内，
  压完还在 → 反复 413 → 熔断优雅停。取决于 `DALUO_LLM_VISION` 真实使用面，先确认再排。P2。
- **写类审批展示将写内容**（codex）：TUI 审批条按需展开文件正文，纯 UX。M。

## 4. 明确不采纳（避免下轮重复投入）

| 候选 | 来源 | 理由 |
|---|---|---|
| 依赖/CI/发布/UI 同步（ZCode 整轮 5231 文件、各仓 TUI 改动） | 全部 | 与 daluo 无关 |
| chord 自建内核 | pi | 换骨式移植；与「事件日志唯一真相」「唯一 DI」红线冲突 |
| 共享 MCP 连接池 / 会话索引跨进程锁 | codex | daluo 单进程、无独立会话索引真相，无对象 |
| 多根 workspace | kimi | 产品形态变更，需同时改 working-directory/权限根/snapshot/skill 装配，无需求证据 |
| 工具搜索 / 延迟工具加载 | ZCode | 已裁定排低（G1-42 实测 300 次 0 次选错；`spec/compat-sirius.md:16`） |
| 后台预压缩（85% 阈值） | opencode | daluo 的 LLM 摘要默认关（`DALUO_SESSION_LLM_SUMMARY`），预压缩没有消费方 |
| 不可解析命令一律必问 | opencode | daluo 受限档本来就会问；danger-full 默认放行是既定姿态，不为此改默认 UX |
| 记忆 rule 的 `paths` + worktree 映射 | wave | 机制本身已在 daluo 明确不做清单；本轮只提供「将来做的坑」 |
| essence-gate / 改后批准 / 沙箱三条 / 子代理 worktree | Tianshu / codex / wave | daluo 已实现且形态更严（有边界与判据） |
| workflow 自动 resume / run 自动重启 | pi / Tianshu | 上游自身恢复路径的补救；daluo 无自动重启层，recovery 已如实披露 |
| Anthropic cache_write 明细 / 多协议 provider | wave / 全部 | daluo 只做 OpenAI 兼容 |

## 5. 建议落地顺序

1. **第一批（半天内，纯 S 级、无契约变更）**：P0-1 脱敏 → P1-3 Guardian 载荷上限 → P1-5 bash 子 shell 段
   → P1-1 流式截断检测。四条都能独立成 commit，判据/变异按仓规补齐。
2. **第二批（M 级，要动 spec）**：P1-2 ask 生命周期、P1-4 压缩 usage 进账、P1-6 子代理部分输出。
3. **第三批（P2 挑高性价比）**：LSP 帧上限、技能根隔离、AskUserQuestion 校验、码点截断、
   摘要 max_tokens 夹紧（全部 S，可打包成一条「小加固」批次）。
4. **需要先取证的**：P1-7（ENOSPC 恢复）、ZCode 冷恢复 read-state、413 带图降级——先量，再决定。

## 6. 未核实清单（未写成事实）

- `spec/llm-transport.md` G7-33 要求「先量中断率」：本轮未做真跑中断率测量，P1-1 的检测逻辑投产前应补。
- ZCode 冷恢复 read-state 的真实摩擦频率：未测。
- `DALUO_LLM_VISION` 的真实使用面：未查。
- opencode 的「工具入参 schema 修复」只在报告里给了 commit 级证据，未逐行核到 daluo 的具体失败样例。
- kimi 的 MCP 重连与多根 workspace 的部分行号取自 `git show <new HEAD>:<path>`，未逐文件通读。

## 7. 留痕

- 参考仓全程**只读**（未做 checkout/reset/stash）；三个历史被重写的仓（codex / Tianshu / opencode 的历史
  分叉）分别建了 `backup/pre-upstream-20261031` 分支，opencode 的本地改动备份在
  `/tmp/opencode-dirty-20261031/`。
- daluo 侧本轮未改任何源码；本文件是新增未跟踪文件。

## 8. 落地结果与裁定（2026-10-31 收口）

### 已落地（分支 `codex/upstream-hardening-20261031`）

- 第一批（`4ba2df2e`）：P0-1 私钥/token 脱敏、P1-3 Guardian 审查载荷上限、P1-5 bash 命令替换摊开、
  P1-1 流式完成标记缺失检测；闸修（`5fadf40c` check-architecture HEAD 策略）。
- 第二批：P1-2 ask 绑定 run 生命周期（`bc71c867`）、P1-4 压缩摘要 usage/model 进账（`39e51bbb`）、
  P1-6 子代理停止交出部分产出（`9c47a852`）。
- 第三批（`8f8607c4`）：码点截断、摘要 max_tokens 夹紧、AskUserQuestion 校验、LSP 16MiB 帧上限、
  技能根逐个隔离 + 不完整披露。
- 全量 `npm run check` 绿（5997 passed / 7 skipped / 497 files）。

### 先取证再决定的三项：本轮**不做**，附触发条件（evidence-first）

1. **P1-7 append 写失败后的恢复偏移**（kimi `180b7f81e`）——**不做，留触发条件**。
   - 复核证据（`packages/core/src/session/storage/jsonl.ts` 本分支）：写失败 ⇒ `finally` 里
     `truncate(写前)`；**truncate 失败被吞掉**（注释：仍把原始写错误抛给调用方）。下一次 append 若发现
     末字节不是 `\n` 会补一个换行——残行因此变成**有换行的中间行**，`load` 按 spec fail loud
     ⇒ 会话永久不可读（不是「静默丢几条」）。
   - 发生条件罕见但后果重：`write/sync` 部分落盘（ENOSPC）**且** `truncate` 也失败（同为 ENOSPC/权限）。
     上游的「`{batch, encoded, baseLength}` + 下次 flush 逐字节比对磁盘多出字节是否 intended 前缀」
     还顺带解决「半批已落盘 + 调用方重试整批 ⇒ 重复事件」，是两件事。
   - **触发条件**：真出现一次「磁盘满后会话永久打不开」（有日志现场）⇒ 实现**恢复偏移**这半边，
     recovery 态按 `spec/in-process-state.md` 做进程内可丢弃运行态 + `spec/jsonl-store.md` 恢复纪律 +
     ENOSPC/半批变红用例。不预先做：这是唯一一条要动「事件落盘恢复语义」的项，没现场就写等于凭空造约束。
2. **冷恢复后重建 read-state**（ZCode `a60ba6a7`）——**不做，先量**。readSet 是进程内、按会话键存
   （`runner.ts:950-951` 取会话文件态），冷恢复（`--resume`）后新进程为空 ⇒ 编辑已读文件会被门拒。
   彻底修要动事件契约（把「读过哪些文件」变成可重放投影）。**触发条件**：量冷恢复后 read 门误拒频率
   （≥1 次真跑现场）⇒ 再动契约；现在做只是猜一个错误率。
3. **带图请求 413 降级钉住**（kimi `68a283894`）——**不做，先确认使用面**。daluo 把 413 归入 overflow；
   大图若落在 keep 窗口内，压完还在 ⇒ 反复 413 ⇒ 熔断优雅停。**触发条件**：`DALUO_LLM_VISION` 有真实
   使用面（真跑过一次带图请求）⇒ 再钉「413 二次确认 + 非图原因才进 overflow」。

### 未纳入批次、留作下一轮候选（报告 §3 P2 其余项）

web_fetch 超长页续读坐标、流式失败带部分产出、压缩摘要 nonce 围栏、grep 兜底 walker 跳过 `.daluo/`、
步骤准入集与执行面同源、临时目录解析器、MCP stdio 单次重连、写类审批展示将写内容——均未在本轮
三个批次内取用（报告 §5 的批次只点了其中五项）；需要时按「一次取证 / 一条判据」的老规矩单独排。
