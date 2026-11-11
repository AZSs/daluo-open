# 对标其它 agent 产品：可迁移机制、队列与最低优先级（2026-09-21）

> 状态：**proposed（待拍板）**。本文件是 11 份只读调研报告（`.scratch/agent-gap-research/`，A–K）的
> 归并产出，主素材 `J-master-inventory.md`（485 条总清单：G1–G10 分组 + 第 11 节 P0/P1/P2 +
> 第 12 节明确排除 + 第 13 节盲区）。**天枢不在本文范围**（它在 `E-tianshu-source-map.md` /
> `B-reality.md`，本文第 3 部分只一句话带过）。

---

## §0 去重说明（读前必看）

按任务要求，凡 J 判为「已有 spec 或已实现」的**不列为待办**；与既有 spec 决策冲突的**不入队**，
只在本节显式记账。以下 8 条经本机复核后**从待办里剔除**（每条给反证据）：

| 被剔除的 J 条目 | J 的判定 | 反证据（本机复核，2026-09-21） |
|---|---|---|
| P0-19 durable inbox | 「daluo 的输入队列是进程内运行态」 | **已实现**：`spec/input-queue.md:27`「队列是**日志里的事实**，不是内存结构」；事件在 `packages/core/src/session/event/schema.ts:617-637`（`inbox/queued`/`edited`/`removed`/`requeued`） |
| P0-08 压缩连续失败熔断 | 「daluo 的 compaction 无熔断」 | **已实现**：`spec/compaction-history.md:19`「breaker 上限 3（防连续压缩死循环）」；代码 `packages/core/src/session/scheduler/steps/overflow.ts:69`（注释点名 claudecode `MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3` 与 sirius `MAX_COMPACTION_FAILURES = 3`）+ `packages/core/src/agent/request-step.ts:255` |
| P0-24 / P1-14 两级工具结果预算 | 「缺单消息聚合」 | **已实现**：`spec/result-budget.md:34,51`（`MAX_BATCH_RESULTS_CHARS = 200_000` 每批聚合 + 「逐个落盘最大的直到落在限额内」= 最大块优先）。真缺口只剩「系统级硬顶与工具声明取 min 的显式规则」 |
| P0-24 溢出精确省略元数据（部分） | 「无 retention 抽象」 | **部分已实现**：`spec/result-budget.md:18,82` 的 persisted-output stub 已区分「输出过大」与「未落盘」；`truncated` 与权限失败是否分离**未核实** |
| P1-76 服务端队列语义（部分） | 「busy 入队 / abort 两级」 | **部分已实现**：`spec/input-queue.md:27` + `spec/web-transport.md:377`（`/events` 先按 seq 重放再跟随追加）；「在跑 vs 在队列」的 abort 两级语义**未核实** |
| P2-11 doom_loop 死循环检测 | 「不确定」 | **已有等价物**：`spec/policy.md:72`「拒绝熔断（denial-loop）」+ `packages/core/src/agent/denial.ts:19`（`DEFAULT_MAX_CONSECUTIVE_DENIALS = 3`）；`repeat-reminder` 阈值 [3,5,8]（`spec/policy.md:76-76`） |
| G2-13/P1-02 `apply_patch` | 「无」 | **已记 Out of Scope（按同口径降 P3，见第 3 部分）**：`spec/edit-tool.md:16,80`、`spec/compat-sirius.md:15`「apply_patch/notebook 不做（claudecode 亦无 MultiEdit，Edit replace_all 覆盖）」 |
| G2-46 孤儿进程清理 | 「不确定」 | **已记 Out of Scope（按同口径降 P3）**：`spec/bash-background-history.md:15`「孤儿进程清理（父进程退出时 OS 层）」 |

另有 2 条**并入 P3 最低优先级**（不排除，只排最后）：`spec/skill.md:97`（技能市场/远程分发/内置打包技能）、
`spec/workflow.md:34`（workflow 崩溃 resume / 嵌套 / 写集冲突检测明确 Out of Scope）。

---

## 第 1 部分 · 按产品分节

### dsh（deepseek-harness）：插件/服务模型、事件代际、增量投影、工具 catalog、postmortem（2026-09-21）

- [ ] **事件格式代际 + 相邻迁移链 + 整代独占发布**
  - **学什么**：把「会话格式」做成**可并存的代际**（v0→v1→v2→v3 各有独立迁移包），整代编码→校验→**独占发布**；
    已提交代际**永不重命名/覆盖/删除**。
  - **解决什么问题**：长期演进里「旧日志还能不能读、新代码会不会改写历史」现在没有答案；daluo 只有版本字段。
  - **daluo 现状**：J `G3-01` 判 `无`；本机复核**有 spec 但这层没实现**——`spec/jsonl-store.md:81` 把
    「schema 版本迁移」明确列在 Out of Scope（`spec/session-event.md:84` 有「契约演进法则」但不含代际文件）。
    **差在哪**：缺迁移链与「独占发布」语义，不是缺版本字段（版本头已在 `log-io.ts`）。
  - **参考实现**：dsh `packages/core/session/src/types.ts:88`（`SESSION_FORMAT_VERSION = 3`）、
    `packages/session/session-format-v0-to-v1/`（2,869 行）、
    `packages/session/session-persistence-jsonl/src/generation.ts:2`（`:114` 抛
    `historical session generation changed during migration`）、`docs/session-format-status.md`（F§2A1、F§3#2）
  - **判据**：造一份「老代际」日志 → 新代码能读出并迁移到当代；再对同一份日志重复迁移 → 逐字节一致（幂等）；
    已发布代际被改写时 fail loud（附一条「塞违规样本 → 变红」记录）。

- [x] **未知事件类型的方向感知拒绝 + `ignorable` 信封（「日志比代码新」这一维）** —— **已落（2026-09-21，`8b14294`）**：`ignorable` 可选字段（零迁移）+ `SessionFormatUnsupportedError` 具名方向感知拒绝 + 跳过如实报告；诊断收窄（type 缺失/非字符串仍报 corrupt）；连带把 seq 分配收敛到 `EventLog.nextSeq()`（改 19 处内联，修掉跳过留空档的撞号隐患）。判据 +7、变异 3
  - **学什么**：事件类型本构建不认识且信封未标 `ignorable: true` 时**拒绝解释整份日志**并提示
    「可能是更新的 harness 写的」；标了则当不透明记录保留。
  - **解决什么问题**：daluo 现在只有「日志比代码旧」——降级版本跑一次旧代码就会把不认识的事件当损坏，
    或反过来静默丢字段；这一维度完全没有处理（J `G3-02`）。
  - **daluo 现状**：J `G3-02` 判 `无`；本机复核 `spec/jsonl-store.md:78-83` 的 Out of Scope 未含此项，
    `spec/session-event.md:104` 的 Out of Scope 亦未含 → 真缺口（**非**「已有 spec 未实现」）。
  - **参考实现**：dsh `packages/session/session-persistence/src/storage-contract.ts:75`、
    `session-log-deepseek/src/index.ts:92`（F§2A2、F§3#1）
  - **判据**：未知类型 + 无标明 → 读日志抛具名错误（且错误文案里含「日志可能比代码新」）；
    未知类型 + `ignorable: true` → 打开成功且该事件不被 fold 消费（两条各一测）；J 的 P0-18 只要求先做这一半。

- [ ] **增量投影缝（可注册纯 fold 单元 + per-session watermark + 变更通知）**
  - **学什么**：框架提供 `ctx.sessionProjections`，插件注册**纯 fold 单元**，框架负责订阅、
    按 session 记 watermark 缓存与变更通知；carrier 只读快照。
  - **解决什么问题**：daluo 的 `fold` 是**全量重放**（`spec/fold.md:85-89` 的 Out of Scope 也只排到
    「compaction / snapshot / seq 间隙」，未含增量投影）——会话越长恢复越贵，且恢复成本没有可插的点。
  - **daluo 现状**：J `G3-03` 判 `无`；`spec/derived-index.md:104` 明确「具体索引的选型与实现归各功能 spec」，
    即增量投影**尚无归属 spec**；`spec/fold.md:85` 未排除、也未设计 → 真缺口。
  - **参考实现**：dsh `packages/session/session-projection/src/index.ts:1`（F§2A3）
  - **判据**：注册一个投影单元后，第 N 条事件到达只触发该单元增量计算（用计数探针量），
    watermark 命中时**不重放前缀**；且「增量结果 == 全量重放结果」有一条判据（对齐 `CLAUDE.md` 原则 1 的豁免口径）。

- [ ] **`ctx.subagents` 一个缝换掉整个委派世界（多 provider 同接口）**
  - **学什么**：in-process / spawn / fork / claude-code / codex / dsh-sdk / **acp** 七种 provider 走同一接口；
    `toolName`、模型选择、后台模式都是**装载期 config**，不是散点 if。
  - **解决什么问题**：daluo 的 subagent 是单一实现，无法「委派给别的 agent 产品」或换成外部进程，
    且与 `CLAUDE.md`「决策点可插拔」同源的能力面缺一个实例。
  - **daluo 现状**：J `P2-80/P2-81`；`spec/a3-subagent.md:96` 的 Out of Scope 含「子代理专门配置」，
    但**未含「多 provider」**；`spec/async-subagent.md:37` Out of Scope 只排「推送/并发上限」。
    即：这条不是被决策排除，而是从未立项；另有对照物 `context: 'fork'` 是**模型可见的诱饵参数**
    （D§17.1「最像半成品的 10 个点」#5：schema 暴露 enum，实际等价 fresh）。
  - **参考实现**：dsh `packages/subagent/`（F§2E22）+ `tool-subagent` 的装载期 config（F§1.1）
  - **判据**：至少两个 provider（in-process + 至少一个外部形态）走同一契约；
    `context:'fork'` 要么真实现、要么从模型可见面**移除**（当前形态会让模型误以为有继承）；
    每条 provider 各一条冒烟（key-gated）。

- [ ] **工具 schema 目录由真实 boot 生成 + completeness guard**
  - **学什么**：`docs/tool-catalog.md` 由**生成器在 boot 时**逐个 tool 插件读 `ctx.tools.schemas()` 产出
    （理由：tool schema 不是静态可知的），并加门：glob `packages/*/tool-*`，新 tool 包没进 manifest 即 FAIL。
  - **解决什么问题**：工具面靠人肉维护清单，新增工具容易漏（漏了不会红）。
  - **daluo 现状**：J `G2-26` 判 `无`；J `P1-20`；本机复核 daluo **已有**工具名结构门
    （`TODO.md:6` 记载 `tool-names.test.ts` 因 Windows 路径比较恒红后修好）→ 判 **有（浅）**：
    有「名字」的机检，缺「目录由真实装配生成 + 新鲜度门」。
  - **参考实现**：dsh `docs/tool-catalog.md` 生成器 + `scripts/verify-*`（60 个门，F§2I41）
  - **判据**：`npm run tool:catalog` 生成目录；手改一条 tool description 后门转红；
    加一个未登记的 tool 包 → 门报 FAIL（附退出码）。

- [x] **postmortem 体例（固定结构 + 事件日志 seq 作证据 + 归档冻结）** ✅ **已落（2026-10-13，`spec/postmortem.md`）** ——
  六段体例 + **时间线每条恰带一个可机验证据标记**（`log <path>#<seq>` / `commit <sha>` / `file <path>:<line>` /
  `证据缺失: <理由>`）+ 归档冻结（原文不改写、证据日志随篇入库）；首篇 `postmortem/0001-compaction-window-zero-writes.md`
  （时间线 8 条全可机验）；守卫 `scripts/postmortem-corpus.ts` + 判据 `core/test/scripts/postmortems.test.ts`（8 条）；
  体例进 `CLAUDE.md` 提交前清单第 5 条。**如实记**：本仓早期真跑的原始日志未留档 ⇒ 体例**允许**「证据缺失」
  （必须写理由）而不是逼人编一个 seq；「Agent Notes 2,206 篇」是上游体量，本仓对应物 = `spec/` 决策节 + 归档，不追篇数。
  - **学什么**：事故报告固定六段（Executive summary / Impact / Timeline**带事件日志 seq 号** /
    Root cause / Guardrails added / Lessons），并把「决策理由」沉淀成 Agent Notes（归档后冻结、不得当现行权威）。
  - **解决什么问题**：daluo 有 `spec/`（90 份）与 `TODO.md`（4,774 行 / 611,749 字节，本机实测），
    **唯独缺「失败叙事」这一种可查文体**——事故的教训现在散在注释与 TODO 里。
  - **daluo 现状**：J `G8-20/G10-11/P1-80` 判 `无`；`CLAUDE.md` 的硬要求里有「规则必红过（含退出码）」，
    但没有事故复盘体例 → 有相邻纪律、缺文书形态。
  - **参考实现**：dsh `docs/postmortem/0001-0004`（F§3#12、F§4.1：0003 的时间线全用 seq 号）、
    `.agents/notes/` 2,206 篇 + `packages/AGENTS.md`「归档笔记冻结」（F§2I40）
  - **判据**：把最近一次真实事故（例：`TODO.md` 记载的「窗口 64k 导致每轮压缩、200 轮写 0 个文件」）
    按六段体例补一篇，时间线每条都引日志 `file#seq`；体例本身进 `CLAUDE.md` 提交前清单。

### sirius（daluo 的前一代主仓）：撕裂 turn、按 token 预算的读、影子 git 快照（2026-09-21）

- [x] **撕裂 turn 的确定性 synthetic closer（语义级闭合，不只是字节级容错）** —— **已落（2026-09-21，`e67de10`）**：`closeInterruptedTurn`（幂等 + 确定性）挂在 run 开头；只发一个 `tool-outcome-unknown` code（本仓无法分辨「没开始」——见 `spec/session-lifecycle.md` 演进节）；中断提示对齐 codex `<turn_aborted>` 三条。判据 +8、变异 3
  - **学什么**：崩溃时对未闭合的 turn 生成 synthetic closer——有 tool-call 块无 `tool/call` → `TOOL_NOT_STARTED`；
    悬空 `tool/call` → `TOOL_OUTCOME_UNKNOWN`；未闭合 step/turn → 补 `step/end`/`turn/end`；
    **已平衡日志返回空数组（幂等）**。
  - **解决什么问题**：Ctrl+C / 崩溃 / 超时后，daluo 现在只能做**字节级** torn-tail 容错，
    读出来的会话里留着「半截工具调用」，续跑时的前提是错的（J `P0-02`）。
  - **daluo 现状**：J `G3-04` 判 `无`；本机复核 `spec/jsonl-store.md:81` 把「torn tail 物理截断修复」列为 Out of Scope
    （属**计划内未做**，非决策不做）；相邻能力是 `session/event-log.ts:125-147` 的**孤儿 tool/result 拒收**
    —— 是「拒绝」而不是「闭合」，且没有 `TOOL_OUTCOME_UNKNOWN` 这种「不知道」的语义档（D§19）。
  - **参考实现**：sirius-base `packages/sdk/src/event/interrupted-turn.ts:20`（F§2A4、F§3#19）
  - **判据**：三类撕裂样本各修一次，修复结果**逐字节确定**；对已平衡日志返回空数组（幂等）；
    修复后再续跑，请求可从日志独立重建（复用 `TODO.md` 末节已落的 `assertRequestRebuildable`）。

- [x] （**已具备，无需立项**）**durable inbox —— 输入队列也是事件**
  - **学什么**：双队列 next-turn/next-step，每次变更先归一化校验再落事件，构造时从 history 重放重建。
  - **daluo 现状**：**已实现**，且已写进 spec：`spec/input-queue.md:27`（决策 1「队列是**日志里的事实**」）；
    事件 `inbox/queued`/`inbox/edited`/`inbox/removed`/`inbox/requeued`
    （`packages/core/src/session/event/schema.ts:617-637`）；归一化对齐上游（负索引/NaN clamp、空变更不落事件）
    写在 `spec/input-queue.md` 演进节。J `P0-19` 的「进程内运行态」判定与实现**冲突**，以 spec/实现为准。
  - **参考实现**：sirius-base `packages/sdk/src/loop/inbox.ts:1`、`:54`（F§2A5、F§3#21）
  - **判据**：无需立项。若要做加固，判据是「kill -9 后重启能重建队列**且顺序逐条一致**」——本机**未核实**是否已有该用例。

- [x] （**已具备，无需立项**）**压缩连续失败熔断**
  - **学什么**：连续失败达阈值后跳过后续注定失败的 compaction LLM 调用；成功一次清零；
    key 用 `${sessionID}:${agentID}`；用 `Math.max(1, cfg ?? 3)` 做**防御性下限**（防 `max=0` 退化）。
  - **daluo 现状**：**已实现**：`spec/compaction-history.md:19`「breaker 上限 3（防连续压缩死循环）」，
    代码在 `packages/core/src/session/scheduler/steps/overflow.ts:69`（注释点名两家上游常量）
    与 `packages/core/src/agent/request-step.ts:255`。J `P0-08` 判 `无` 与本机实现**冲突**。
  - **参考实现**：sirius `packages/sirius/src/session/compaction-breaker.ts:33`、`:20`（F§2B9、F§3#15）
  - **判据**：无需立项。可补的判据只有一条：**per-session:agent 粒度**的 key 是否与上游一致（**未核实**）。

- [ ] **按 token 预算的读工具 + 精确续读坐标与全文 token 数**
  - **学什么**：超预算时按比例截断（`ratio * 0.95` 留余量）→ **退到最后一个换行**→ 返回
    `Read(path, offset=…)` 续读坐标与**全文 token 数**。
  - **解决什么问题**：daluo 的 read 截断后不给续读坐标，模型只能重试/瞎猜 offset（J `P1-15`、`G2-32`）。
  - **daluo 现状**：J `G2-32` 判 `无`；本机复核 `spec/result-budget.md:92` 确实给 read 补了**输出字符上限**
    与「引导缩小 offset/limit」的 error 文案 → **有（浅）**：有「缩小参数」的引导，缺**机器可用的续读坐标 + 全文规模自证**。
  - **参考实现**：sirius `packages/sirius/src/session/budgeted-read.ts`（F§2B10、F§3#17）
  - **判据**：截断结果里含 ①精确续读坐标 ②被截断部分的规模（行数/token 估算），且**退到行边界**（不切半行）；
    判据：模型按坐标二次读取能**无重叠无空洞**拼回全文（一条测试）。

- [ ] **影子 git 快照 + 消息级 revert（文件时间线）**
  - **学什么**：用**独立 `--git-dir`** 建影子仓库（不碰用户 `.git`）、per-key `Semaphore` 串行、
    路径列表用 `\0` 分隔喂 stdin、`git` 调用**永不抛**（catch 成普通结果）；
    另一侧提供 `revert`/`unrevert`/`cleanup` 消息级动作。
  - **解决什么问题**：daluo 有「对话时间线」（事件日志 + fold + session fork），
    **没有「文件时间线」**——改错了只能人肉 git（J `G3-12`，7 家在做）。
  - **daluo 现状**：J `G3-12/13/14` 判 `无`；本机复核 `spec/` 全目录 `rewind` **0 命中**，
    `spec/session-lifecycle.md:33` 的 fork 只复制**日志前缀**、不涉及文件态 → 真缺口（非决策不做）。
  - **参考实现**：sirius `packages/sirius/src/snapshot/index.ts:60`、`session/revert.ts`（F§2H35、F§3#18）；
    opencode `core/src/snapshot.ts:97-140`（另一套参数见第 1 部分 opencode 节）
  - **判据**：零依赖约束下用 git CLI：一次 run 前后各拍一次 → 能列出 diff → 能选择性 restore 单文件；
    全程不产生用户的 `.git` 对象（判据：跑完 `git status` 与 `git log` 逐字节不变）。

#### sirius 踩过、daluo 别重蹈的债（F§4.2 自认，逐条对照 daluo 现状）

- **「test 全绿才提交」退化为「不引入新 fail」**：sirius `TODO.md` 原话自认「铁律当前实际执行口径是
  『不引入新 fail』而非全绿」，基线一度 32 fail（F§4.2#1）。**daluo 现状**：`CLAUDE.md` 把「test 全绿才提交」
  写成硬要求 + pre-commit 强制；但 D§20 实测**唯一自动闸是本地 `.husky/pre-commit`**（CI 已按用户决定撤销），
  且冒烟被承认不稳定（`vitest.smoke.config.ts` 头注释、`TODO.md:2720`）→ **债的形状不同（本地闸 vs 基线腐坏），
  但「没有第二道自动闸」这一点同形**。
- **安全特性生效状态被夸大**：sirius `TODO.md` P1 明确要求区分「已生效防护」与「等沙箱激活 / 仅类型层」，
  并要求「状态标记与文档不得让后者产生『已完成防护』观感」（F§4.2#3）。**daluo 同类三处**（D§5.3/§6/§16.2）：
  guardian 的 `review` 结论被降级成 `{kind:'error'}`、escalation「临时提升」实为整会话有效、LSP 诊断 2.5s 超时静默返回 null。
  → 立一条**状态标记纪律**：凡「只在某些装配下生效」的防护，其 TODO/spec 文案必须写明生效条件。
- **文档/规格膨胀**：sirius `specs/` 186 篇 / 20.5k 行、`TODO.md` 252KB（F§4.2#9）。**daluo 实测**：
  `TODO.md` 611,749 字节 / 4,774 行（本机 `wc`），`spec/` 90 份。→ 债的**量级已经超过前一代**；
  建议给 TODO 立「章节索引 + 已完结章节归档」的机械约束（J `P1-78` 的「源码预算棘轮」同源）。
- **组合行为零 e2e 验证**：sirius 自认「各自有单测但组合行为无验证」是最大质量盲区（F§4.2#2）。
  **daluo 现状**：D§20 实测多域**只有 mock**（guardian / council / computer-use / skills-fs / auto-memory / TUI / plan-mode）
  → 同一形状。

### sirius-base（daluo 的直接前一代）：不变量注册表、完整度门、架构护栏、重放验收（2026-09-21）

- [ ] **每包自有的运行时不变量注册表（且「空 checker」被判非法）**
  - **学什么**：`ctx.invariants` 服务，每个包从 `./invariant` 伴生入口注册检查；
    `packages/AGENTS.md` 明确「空 checker、只查服务存在性/插件元数据/effect/固定示例的不变量都是无效的」；
    配置正则在**加载期**全量校验（空白/重复/非法正则立即抛，而不是静默跳过整个包）。
  - **解决什么问题**：daluo 已有 `agent/request-invariant.ts`（`TODO.md` 末节：请求可从日志独立重建），
    方向正确但只覆盖「请求」这一处；缺「每包都来注册、且空 checker 不算数」的机制与**否定判据**。
  - **daluo 现状**：J `P1-82/P2-82` 判 `无`（dsh 侧 `runtime-diagnostics/invariants/src/index.ts:70`；
    sirius-base 忠实移植 `src/invariants/index.ts:56`）；本机复核 daluo 无 `invariants` 包级注册面。
  - **参考实现**：dsh `packages/runtime-diagnostics/invariants/src/index.ts:70` + `packages/AGENTS.md`；
    sirius-base `packages/sdk/src/invariants/index.ts:56`（F§2G33、F§3#22）
  - **判据**：注册一个空 checker → 门转红；注册「只查服务存在性」的 checker → 门转红
    （这两条正是「闸必须自证能失败」的落地，附退出码）。

- [x] **完整度门（扫「留口 / 待实现 / 精简版 / stub」标记，声称完成却留口即 FAIL）** —— **已落（2026-09-21，`40c80ca`）**
  - **学什么**：`scripts/check-completeness.mjs` 扫 `src/` 找留口标记，命中即 FAIL（白名单仅 2 个文件）。
  - **解决什么问题**：`CLAUDE.md` 的提交前检查清单第 3 条是「无留口/stub 残留（**源码 grep 确认**）」
    ——**靠人跑**，而「靠自觉性的约束不可靠」正是本仓自己的教训。
  - **daluo 现状**：J `G10-08` 判 `无`；`CLAUDE.md` 有该条但**无机械实现**（本机 `scripts/` 下未见同类脚本）
    → 这是「已有纪律、缺机检」的最典型一条。
  - **参考实现**：sirius-base `scripts/check-completeness.mjs`（60 行，F§2I41）；dsh 60 个 `verify-*`（F§1.3）
  - **判据**：写一个 `check:completeness`；塞一条 `// TODO: 后续接` → 红（附退出码）；
    白名单必须显式且逐条带理由；扫描文件数下限（防「空集上的真命题」）。

- [ ] **架构护栏测试（结构事实必须可执行）**
  - **学什么**：三类护栏——①剥注释后扫字面量（品牌/死代码残留）②双向依赖方向 ③锁定唯一构造点。
  - **解决什么问题**：`CLAUDE.md` 的「跨模块禁忌（架构红线）」目前靠评审读，没有断言；
    而仓库自己记载过 `check:erasable` 的 ROOTS 漏扫导致「能过闸却会运行时崩」。
  - **daluo 现状**：J `G10-12` 判 `不确定`；本机复核既有 `check:erasable`、`tool-names.test.ts`、
    `event-render-coverage` 等结构门（`TODO.md:6`、`TODO.md` 末节）→ **有（浅）**：有若干具体门，
    缺「依赖方向 / 唯一构造点」这类**架构级**断言。
  - **参考实现**：sirius `test/guard-no-opencode.test.ts`（剥注释扫字面量）、`guard-no-sdk-import.test.ts`（双向依赖方向）、
    `guard-unified-tool-context.test.ts`（锁定唯一构造点）（F§2I42）
  - **判据**：至少两条红线各一条可执行断言（例：`@daluo/cordis` 之外无第二套 DI 分发器；
    事件契约只有一处构造点）；每条附「塞违规样本 → 变红」记录。

#### sirius-base 踩过、daluo 别重蹈的债（`CLAUDE.md` 背离清单 + F§4.3，逐条对照现状）

- **loop 硬编码 overflow/compaction/fork/textLoop 分支**：前一代自己 `AGENTS.md` 写红线却违反（F§4.3#1）。
  daluo 对策「分支必须是 Step 不是 if」**已落地**（`spec/scheduler.md:1-3`）。→ 债已还，但要防回潮：
  判据是「新增一类 overflow/fork 处理时，`steps/` 目录外不得出现分支」（可做成第 3 条架构护栏）。
- **双 DI 体系**：sirius 主仓 Effect `Context.Service` + vendor Cordis 双栈桥接（`src/effect/` 1,532 行 + `src/plugin/cordis-ctx.ts`），
  sirius-base 用 npm cordis 却渗透成结构依赖（F§4.3#2）。daluo 对策：唯一 DI = fork 的 `@daluo/cordis`，
  已写进红线。→ 同上的护栏判据。
- **「能力吸收铁律」本身就是偷工减料的产物**：sirius-base 立了 8 条铁律（完整转换不是简化 / `N/10 = 未完成` /
  验收 = 逐项对照 + 规模证据…），且源码里留着反例（`A39 tool-bash` 终审抓 **P0 后台沙箱逃逸**：
  `run_in_background` 分流漏 confine）（F§4.3#6）。daluo 对策「先做最小可跑闭环，不铺空壳」。
  → 提醒：**「最小闭环」不能变成「简化版能力」**——本仓自己的「简化版 = 未完成」纪律要同步保留。
- **subagent 自审也会失守（要多轮才收敛）**：`A17 subprocess` 初审 FAIL、`A23 preset` 初轮抓 P0
  「session 落盘只写不读」、`A39 S1` 抓空串 callId seam（F§4.3#7）。daluo `CLAUDE.md` 把
  「subagent 独立自审」列为完成判据之一 → 本轮调研的提醒是：**自审一轮不算收敛**，
  判据里要写明「自审发现的 P0 必须修完并复跑」，而不是「自审已跑过」。
- **规格里的数字会腐坏**：`A39 S0` 专门写评估报告去修正「3945 → 53 无 OS exec」的陈旧口径，
  逐符号重估出 7S+2M+1L 真缺口（F§4.3#8）。daluo 同类证据（D「与自我认知一致性核对」）：
  **4 处注释/spec 与实现脱节**，其中 `spec/a4-memory-history.md:23,114,134` 把「有效性窗口 + invalidate-don't-delete」
  列为已实现，而两个写入者都不设置字段、全仓无 forget 工具（D§7.1、「最像半成品」#1）
  → 直接产出下面第 2 部分 P0 的一条。

### claudecode：缓存编辑式微压缩、缓存断裂归因、压缩后重注入矩阵、空结果占位符（2026-09-21）

- [ ] **显式缓存标记 + 缓存编辑式删除旧 tool_result（「压缩 ≠ 缓存全废」）**
  - **学什么**：①整条请求只放**一个** message 级 `cache_control` 标记（并论证为什么不是一个以上：
    放两个会让倒数第二个位置的 local attention 页多活一轮，而那个位置永远不会被续写）；
    ②微压缩时**不改本地消息**，只在 API 层插 `cache_edits{type:'delete', cache_reference}` 删旧工具结果；
    ③「缓存已冷就别做缓存编辑」的短路顺序；④把会破坏缓存的 system 段强制走
    `DANGEROUS_uncachedSystemPromptSection(name, compute, reason)`——**必须给理由**。
  - **解决什么问题**：daluo 的压缩＝摘要（`spec/compaction.md:12`），长会话里「一压缩缓存全废」是主要成本源；
    且 daluo 完全没有断点控制的机会（本机 `rg -c cache_control packages/*/src` **无输出**）。
  - **daluo 现状**：J `G1-02/G1-03` 判 `无`；本机复核：daluo **已有**静态/动态 system 分块
    （`spec/system-prompt.md:41,43`：环境信息属会话内不变 → 进静态；date 走动态块），
    **差在**「分块 → `cacheable` 标记 → `cache_control` content part」这一段与断点策略；
    另测得暖前缀摘要命中 67%/98.6%（D§12）→ 有度量基础、无控制面。
  - **参考实现**：claudecode `services/api/claude.ts:3063-3100`（断点 + 数量论证）、
    `services/compact/microCompact.ts:305,255-285`、`services/api/claude.ts:3127-3202`（cache_reference 回插）、
    `constants/systemPromptSections.ts:23-36`；opencode `packages/llm/src/cache-policy.ts:13-40`（默认断点位置 + 协议不支持则跳过）
  - **判据**：①请求体只在既定位置出现一个断点标记（一条快照测试）；②微压缩后**本地消息逐字节不变**、
    服务端前缀不被重写（用两轮请求的前缀比对）；③断点数量从 1 改 2 → 有一条测试解释并**红**
    （把「论证」变成可执行约束）。

- [ ] **缓存断裂归因（逐字段 hash diff 并落盘复盘）**
  - **学什么**：为每次请求保存 system / tools / cache_control / 每个工具 schema / betas / effort / extraBody 的
    hash 与工具名列表，与上一次请求 diff，把「哪个工具的 description 变了」落盘成 `cache-break-<rand>.diff`。
  - **解决什么问题**：daluo 有 67%/98.6% 的命中率数字，但**答不出「这次为什么没命中」**——
    归因能力缺失（J `G1-04`、`P1-32`）。
  - **daluo 现状**：J `G1-04` 判 `无`；本机复核 `spec/llm-transport-history.md:212-345` 的 Out of Scope 未含此项，
    `TODO.md` 末节那份「命中率 87% → 98%」的实测是**人工探针**，不是产品内建归因 → 真缺口。
  - **参考实现**：claudecode `services/api/promptCacheBreakDetection.ts:30-70`（G#3、G§3#9）
  - **判据**：连发两次请求、人工改动一个 tool description → 归因输出精确指出「字段 X 从 A 变 B」并落盘；
    归因本身**不改变**请求内容（判据：开启前后请求逐字节一致）。

- [x] **压缩后「谁重新注入 / 谁不重新注入」的显式清单与上限** —— **已落（2026-09-21，`9a3d91c`）**：明确「不需重注」的四类（静态 system / fold 自有字段 / 动态块自愈 / skill 列表，各带依据）+ 新增「最近读改文件正文」重注（预算 ≤5/≤8k/≤40k，字符口径）；失败如实记账。判据 +7、变异 3。见 `spec/compaction.md` 演进节
  - **学什么**：逐项列明压缩后哪些东西重新注入（项目文档/计划/最近读改的文件/已激活 skill 正文/后台任务…）、
    每项的 token 上限，以及**故意不重注**的理由（例：不重置 skill 列表，因为重注 ~4K token 纯属 `cache_creation`，
    而模型仍有 SkillTool schema）。
  - **解决什么问题**：用户最容易感知为「上下文莫名其妙丢了」——这是 daluo 压缩最缺的一层
    （J `G1-19`、`P0-11`；且 `TODO.md` 末节「如实记的代价①」已自认「块变化时会累积进历史直到被压缩遮蔽」）。
  - **daluo 现状**：J `G1-19` 判 `无`；本机复核 `spec/compaction.md:12,38`：压缩只携带
    `summary + keepMessages + shadowedToolCallIds`，**没有任何重注入清单** → 真缺口。
  - **参考实现**：claudecode `services/compact/postCompactCleanup.ts:35-77`（含 `:70-74` 的不重注理由）；
    对照 `spec/system-prompt.md:103`（daluo 已把 `AGENTS.md`/`CLAUDE.md` 放静态 system，属重注入面的既有成员）
  - **判据**：压缩后逐项断言「在 → 在 / 不在 → 不在」，每项各一条测试；**「故意不重注」的项必须带理由注释**
    且有一条测试钉住它（防以后被顺手改掉）。

- [x] **空工具结果注入占位符（真实事故：整回合零输出）** —— **已落（2026-09-21，`54a1725`）**：写入边界
  （`tool-result-budget.ts` 的 `normalizeToolResultOutput`，在预算之前）+ 投影边界
  （`to-llm.ts` 的 `toolResultContent`，兜旧日志）；文案带工具名、判定只针对顶层产物（`0`/`false`/`[]`/`{}`
  不算空）、有图无文字另给文案。判据 20 条 + 变异 2 条（退出码均 1）。见 `spec/tool-loop.md` Further Notes 演进 2。
  - **学什么**：空 tool_result 必须替换成 `(toolName completed with no output)` 一类占位符。
  - **解决什么问题**：空 `tool_result` 落在 prompt 尾部时，服务端不插 `\n\nAssistant:` 标记，
    裸 `</function_results>\n\n` 会被**模式匹配成回合边界**，导致某些模型**整回合零输出**（coinc-4586 级事故）。
  - **daluo 现状**：J `G2-17` 判 `无`；本机复核 `spec/result-budget.md` 只处理「超限」不处理「空」
    （全文 `占位符` 仅在 `spec/web-ui.md` 命中，且是 UI 语义）→ 真缺口，且**修复成本极低**。
  - **参考实现**：claudecode `utils/toolResultStorage.ts:266-284`（注释完整记录了触发条件、机制、受害模型、
    以及会合法产生空结果的工具清单）；同源 `G#11`、`G§3#21`
  - **判据**：三类合法空结果（静默成功的 shell / 返回 `content:[]` 的 MCP / 空 REPL 表达式）各一条测试，
    断言 tool 消息**非空**且占位符文案稳定。

- [ ] **bash 超时自动转后台（而不是把超时当失败）**
  - **学什么**：超时后把 task id + 输出文件绝对路径 + 通知机制回写，模型可继续；并提示「另起子代理更合适」。
  - **解决什么问题**：daluo 的 bash 超时（120s/600s）目前是**失败**，长命令被切断且拿不回来
    （J `G2-18`、`P1-03`）。
  - **daluo 现状**：J `G2-18` 判 `有（浅）`；本机复核 `spec/bash-background.md:1-2,33`：
    **已有**独立的后台模式（`run_in_background`），但「超时 → 转后台」这条连接不存在；
    且 Out of Scope 里有「任务队列 / 并发上限」「跨进程恢复」→ 差在哪很明确。
  - **参考实现**：claudecode `tools/BashTool/BashTool.tsx:57,600-612`（G#12、G§3#4）
  - **判据**：`timeoutMs` 到点后进程**不被杀**、结果里含 task id 与输出文件路径、随后能读到新增输出；
    与既有后台模式共用同一 registry（不得出现第二套任务表）。

- [ ] **命令退出码语义表（exit code 不是布尔）**
  - **学什么**：把常见命令的退出码语义写进 harness 常量——`grep` exit 1 = 「无匹配」而非失败。
  - **解决什么问题**：daluo 现在只有「killed (timeout)」一类粗判（J `G2-20`、`G#14`、`C§1.2`、`C§11.2`），
    模型会把「无匹配」当工具故障而重试。
  - **daluo 现状**：J `G2-20` 判 `无`；本机复核 `packages/core/src/agent/tools/bash.ts:52-113` 的注释与
    返回路径只区分成功/超时/abort → 真缺口。
  - **参考实现**：claudecode `tools/BashTool/commandSemantics.ts:1-40`
  - **判据**：`grep` 无匹配 → 结果标注为「无匹配（exit 1，非失败）」；失败判据（completion-guard 一类）
    **不得**把该情形计为验证失败——各一条测试。

### codex：中段截断、Starlark 命令策略、shell 快照、审批缓存规范化（2026-09-21）

- [x] **中段截断（head+tail）+ 截断自证（原始 token 数 / 总行数）** —— **已落（2026-09-21，`544ecc9`）**：`truncateMiddle` 50/50 对分 + 两侧新行边界 + 中段省略量；stub 头部补总行数；`inlineElide` 自证四件 + 反推断警示。判据 +7、变异 3（退出码均 1）。见 `spec/result-budget.md` §4/§5
  - **学什么**：保留头与尾、丢中间并记账 `omitted_bytes`；截断后的内容自带证据头
    `Warning: truncated output (original token count: N) / Total output lines: M`；
    缓冲容量对半分给头尾，尾部用 `VecDeque` 保证丢最老的。
  - **解决什么问题**：日志类输出**尾部才是关键**（错误就在最后几行），而 daluo 是**头截断 + 落盘 + 预览**
    （J `G2-14`、`G#10`）；且模型不知道自己丢了什么。
  - **daluo 现状**：J `G2-14` 判 `有（浅）`；本机复核 `spec/result-budget.md:18` 的 stub 形态是
    「声明输出过大 + 绝对路径 + **前 N 字符预览**」→ 确认只有头；差在「head+tail」与「截断自证」。
  - **参考实现**：codex `utils/output-truncation/src/lib.rs:14-24`（证据头）、
    `:111-170`（逐字符/图片占预算）、`core/src/unified_exec/head_tail_buffer.rs:3-45`（对称 head/tail + `omitted_bytes`）
  - **判据**：构造「前 10 行正常 + 中间海量 + 后 5 行报错」的输出 → 尾部报错**必须在**返回内容里；
    截断头里含原始规模数字；有测试断言「中间被省略的字节数」准确。

- [ ] **命令策略的语言化（justification 随规则走 + 规则自带 match/not_match 单测 + 预检命令）**
  - **学什么**：`prefix_rule(pattern=…, decision=allow|prompt|forbidden, justification=…, match=…, not_match=…)`；
    `match/not_match` 在**载入时当单元测试**跑；`justification` 出现在审批提示与拒绝消息里；
    提供 `execpolicy check` 预检；文档显式声明当前只覆盖 prefix-rule 子集。
  - **解决什么问题**：daluo 的 bash 规则是 token 前缀 DSL（`spec/policy.md`），
    规则**无法自证**（改了不知道会不会误伤）、**无法解释**（为什么不许）——J `P1-04`。
  - **daluo 现状**：J `G6-16` 判 `有（浅）`；本机复核 `spec/policy.md:67-70` 的 Out of Scope 含
    「多策略组合框架」，但未含 justification/自测/预检 → 属可补的缺口。
  - **参考实现**：codex `execpolicy/README.md:6`（子集声明）、`G#18`、`C§2.3`、`C§2.10#1`、`C§11.3`
  - **判据**：规则文件里 `match/not_match` 不成立 → **载入即失败**（附「塞违规样本 → 变红」记录）；
    审批提示里出现该规则的 `justification`；`policy check <cmd>` 能给出命中规则与理由。

- [ ] **shell 快照（跨命令保留 alias/函数/export/setopt，且 state 与环境分离）**
  - **学什么**：把 shell 状态快照化，使跨命令的 `cd`/函数/别名可延续；`state` 与环境分离；
    能力不足时（如 Windows Cmd）**返回 `None`**，而不是给个半残快照。
  - **解决什么问题**：daluo 的 bash 每次独立进程，`cd`/env 不延续，模型被迫在每条命令里拼长串。
  - **daluo 现状**：J（G 篇 §3#13 / codex `shell_snapshot.rs`）判 `无`；本机复核
    `packages/core/src/agent/tools/bash.ts:52-113` 是单次 `execFile`，`spec/bash-background.md` 也未含
    → 真缺口（**未核实**是否在别处有等价物）。
  - **参考实现**：codex `shell-command/src/shell_snapshot.rs:14-31,40-90`（`Cmd` 不支持时返回 `None` 的理由见 G 篇）
  - **判据**：连续两条 bash 里第一条 `export FOO=1`、第二条能读到 `$FOO`；快照失败时**如实降级**
    （结果里标注「环境未延续」）而不是静默假装成功。

- [ ] **审批决策缓存 + 缓存命令规范化（宁可漏命中也不误判）**
  - **学什么**：按「序列化后的调用」缓存审批结论，重试时带 `retry_reason` 避免重问；
    把 `/bin/bash -lc` 与 `bash -lc` 归一；**无法安全还原的复杂脚本**改用哨兵前缀 + 原文。
  - **解决什么问题**：同一条命令会被反复询问；复杂脚本又无法稳定命中缓存（J `G6-21/G6-22`、`P1-06`）。
  - **daluo 现状**：J `G6-21/22` 判 `无`；本机复核：daluo 有 `denial.ts`（拒绝熔断，`DEFAULT_MAX_CONSECUTIVE_DENIALS = 3`）
    与 `repeat-reminder`，但**审批缓存本身未核实是否存在**（→ 标「未核实」，见第 4 部分）。
  - **参考实现**：codex `core/src/command_canonicalization.rs:11-45`（G§1.2#4、G§3#15）
  - **判据**：同一命令第二次不重问；`bash -lc 'x'` 与 `/bin/bash -lc x` 命中同一缓存条目；
    复杂脚本**命中失败**而不是命中错误条目（一次否例测试：两条语义不同的脚本**不得**同键）。

- [ ] **类型化 API 错误分类（映射到不同重试/降级策略）**
  - **学什么**：`ContextWindowExceeded` / `QuotaExceeded` / `Retryable{delay}` / `RateLimitExceeded{delay}` /
    `ServerOverloaded` / `CyberPolicy` / `Misalignment` 等分类，各自决定「重试 / 不重试 / 先压缩」。
  - **解决什么问题**：daluo 的重试只看 HTTP 状态（D§2.1-2.4），上下文溢出错会被当可重试错误**反复烧钱**。
  - **daluo 现状**：J `P1-21/P1-22` 判 `有（浅）`（D§2 只有状态码分类）；本机复核 `spec/llm-transport.md`
    的 Out of Scope 未含错误分类 → 真缺口。
  - **参考实现**：codex `codex-api/src/error.rs:9-45`（G#33）；天枢 `api/error-classifier.ts:11-37`（E§2#7，11 类）
  - **判据**：溢出类错误**不重试**而是先压缩（有一条测试断言「溢出错误 → 重试次数为 0」）；
    限流类尊重 `Retry-After`（daluo 已有，`retry.ts:84-97`）→ 新分类不得回退既有行为。

- [ ] （**与本仓既有决策冲突 → 不入队**）**`apply_patch` 多级模糊寻址（精确 → 行尾空白 → 两侧 trim → Unicode 标点归一）**
  - **学什么**：`seek_sequence` 四级降级寻址，行为对齐 `git apply` 的模糊语义；另有一处防御：
    `pattern` 比输入长时提前 `None`（注释记录 2025-04-12 修掉的越界 panic）。
  - **daluo 现状**：J `G2-07/G2-13`、`P1-02` 判 `有（浅）/无`；**但 `spec/edit-tool.md:16,80` 与
    `spec/compat-sirius.md:15` 明确「不做」**（理由：claudecode 亦无独立 MultiEdit，Edit `replace_all` 覆盖）。
    → 本条件**不列入第 2 部分队列**；要重启必须先改 spec 决策（`spec/` 与实现同 commit 的硬要求）。
  - **参考实现**：codex `apply-patch/src/seek_sequence.rs:29-120`（G#9、G§1.2#1、G§3#10）；
    opencode `opencode/src/tool/edit.ts:217-520`（见 opencode 节的 Replacer 条目）
  - **判据（若要重启）**：四级降级各有测试且**顺序固定**（先 trim/缩进/转义，最后才相似度兜底）；
    相似度兜底必须**报出命中的是哪一级**（否则无法解释「为什么改了这里」）。

### opencode：Context Epoch、影子快照 rewind、溢出正则表、Replacer 级联（2026-09-21）

- [ ] **Context Epoch + 增量 system message（基线冻结 + 只在安全边界采样）**
  - **学什么**：把「System Context 的不可变缓存基线（Baseline）」与其后的
    「Mid-Conversation System Message（增量更新）」分离；只在 **Safe Provider-Turn Boundary** 懒采样；
    同一边界内的多次变更**加载成一条**消息；基线与快照**原子推进**。
  - **解决什么问题**：daluo 的动态块每轮重建（现改为「渲染 → 与最后一条逐字比对 → 不同才 append」，
    `TODO.md` 末节），**没有「边界」概念**——块的适度变化会逐轮累积进历史（本仓自认的代价①）。
  - **daluo 现状**：J `G1-10/G1-11`（H#20/H#21）；本机复核 `spec/system-prompt.md:152-154,214`：
    daluo 已实现「动态块进日志 + 去重 + 走 user 侧」（明确与 opencode/sirius 的「走 system」路线不同）
    → 判 **有（浅）**：有去重与持久化，缺「边界/世代」与「多次变更合并成一条」。
  - **参考实现**：opencode `CONTEXT.md:1-35`（H 节 #2.1）
  - **判据**：一个 turn 内多次改动态块 → 日志里**只有一条**合并后的消息（有测试）；
    跨边界才追加新条；块未变时请求前缀逐字节复用（延续 `TODO.md` 末节那条判据）。

- [ ] **影子 git 快照 + 选择性 restore（与第 1 部分 sirius 条同源，此处是参数面）**
  - **学什么**：在 `global.data/snapshot/<projectId>/<hash(worktree)>` 建**独立 bare 仓库**
    （`seed: source` 复用对象）；只快照 Location 范围内的 **scoped 路径**；**未跟踪文件 > 2MB 不入快照**；
    提供 `files/diff/preview/restore/checkout` 做**选择性回滚**；restore 时逐路径校验不逃出项目根。
  - **解决什么问题**：同 sirius 条（文件时间线），但这条回答的是「**怎么不炸体积**」——
    这也是 daluo 零依赖约束下最现实的顾虑。
  - **daluo 现状**：同前（J `G3-12/13`、`P0-12`；`spec/` 全目录 `rewind` 0 命中）。
  - **参考实现**：opencode `core/src/snapshot.ts:97-140,175-190`（G 篇 §3#18）
  - **判据**：快照仓库不在用户 `.git` 内；> 2MB 未跟踪文件被跳过**且如实列出被跳过项**（不得静默少东西）；
    restore 单文件后其余文件逐字节不变。

- [ ] **provider 溢出/错误的多形态识别 + 判定溢出则不重试**
  - **学什么**：19 条 context-overflow 正则覆盖各家措辞（`prompt is too long` /
    `exceeds the available context size` / `model_context_window_exceeded`…），外加「400/413 且空 body」特例；
    判定为溢出则**不重试**（重试无意义，应先压缩）。
  - **解决什么问题**：daluo 只看 HTTP 状态 → 溢出错被当可重试错误重试到耗尽预算（同 codex 条，但这条给的是**表**）。
  - **daluo 现状**：J `G7-08` 判 `无`；本机复核 D§2 的浅点表（2.1-2.4）未含此项 → 真缺口。
  - **参考实现**：opencode `llm/src/provider-error.ts:3-25`（G#20、G§3#20）；重试延迟三形态在
    `opencode/src/session/retry.ts:33-64`（daluo 已有等价物：`retry.ts:84-97`）
  - **判据**：≥10 条真实措辞样本各一条测试命中溢出分类；溢出分类下重试次数为 0；
    新增正则时**误报**要有否例（普通 400 不得判溢出）。

- [ ] **Edit 的 Replacer 级联 + 相似度兜底（阈值 0.65）**
  - **学什么**：`Simple → LineTrimmed → BlockAnchor(Levenshtein) → WhitespaceNormalized → IndentationFlexible →
    EscapeNormalized` 的**固定顺序**级联，最后才用相似度兜底。
  - **解决什么问题**：daluo 的 `edit-core.ts` 是 39 行**精确匹配**（D§1），是最容易触发失败重试的点。
  - **daluo 现状**：J `G2-08` 判 `有（浅）`；`spec/edit-tool.md` 定位「简单精确替换」；
    → 与「不做 apply_patch」不同，**这条不违反既有决策**（它是同一工具的匹配质量问题），
    但要注意本仓已有三态守卫（old==new 拒 / 0 次 not found / 多次 ambiguous，`edit-core.ts:21-38`），
    级联不得削弱「多次命中必须 ambiguous 拒绝」。
  - **参考实现**：opencode `opencode/src/tool/edit.ts:217-246`（阈值 0.65）、`:244-520`（级联顺序）；
    codex `seek_sequence.rs:29-120`（另一套，见 codex 节）
  - **判据**：每一级各一条「只有该级能命中」的样本；**级联顺序固定**（打乱顺序必须有一条测试红）；
    报告里必须写明「命中级别 + 是否相似度兜底」（可解释性）。

- [ ] **压缩尾部保留的边界编码（`tail_start_id` 可寻址 + 倒挂处理）**
  - **学什么**：把尾巴起点编码进消息（`tail_start_id` / `tail_turns`，默认 ≈ usable 的 25%），
    使重放/续跑能按 `[compaction, summary, …tail…]` 重排；并处理「尾巴早于压缩点」这种**倒挂**；
    压缩时把工具输出替换成 `[Tool output truncated for compaction: omitted N chars]`。
  - **解决什么问题**：daluo 只有 `keepMessages`（`spec/compaction.md:12,38`），尾巴**不可寻址**、
    重排时只能按条数猜（J `G1-21`、`P1-30`）。
  - **daluo 现状**：J `G1-21` 判 `有（浅）`（D§12 `shadowedToolCallIds` + keepMessages=40）→ 差在「边界可寻址」。
  - **参考实现**：opencode `opencode/src/session/compaction.ts:82,193`、
    `opencode/src/session/message-v2.ts:545-585`、同文件 `:48-52`（G§3#17）
  - **判据**：两次连续压缩后重放，消息序列**逐条等于**在线时的序列（含倒挂样本一条）；
    截断的工具输出带省略量数字。

### pi / wave-agent：会话树、记忆两层、完美 fork、模式指令走消息通道（2026-09-21）

- [ ] **会话是「追加式 + 树」（`id/parentId`）+ 分支摘要（回退不是删除）**
  - **学什么**：会话格式从 v1 线性演进到 v2「加 `id/parentId` 树」（加载时自动迁移）；
    `branch()` / `branchWithSummary()` / `getChildren()`；切分支时对**被放弃的路径**生成摘要。
  - **解决什么问题**：daluo 的 fork 只复制日志前缀（`spec/session-lifecycle.md:33`），
    回退后**新分支不知道曾经发生过什么**（J `G3-22`、`P1-61`）。
  - **daluo 现状**：J `G3-22` 判 `有（浅）`（`D` 有 session fork，无分支摘要）；
    本机复核 `spec/session-lifecycle.md:33-53` 的 fork 语义与判据（前缀等价 / messages 等价）已落，
    **无分支摘要** → 差在哪明确。
  - **参考实现**：pi `packages/coding-agent/src/core/session-manager.ts:1360,1381,1210`、
    `packages/agent/src/harness/compaction/branch-summarization.ts:82,208`（H#29）
  - **判据**：从第 K 轮分支 → 新会话里有「被放弃路径」的摘要且能指回源会话 id/seq；
    源会话逐字节不变（一条测试）。

- [ ] （**与本仓既有决策冲突 → 先行改决策**）**记忆的「索引 + 主题文件」两层 + 注入硬预算**
  - **学什么**：`MEMORY.md` 是**索引不是记忆**（每条一行 <150 字符的指针，前 200 行注入），
    正文写**独立主题文件**（按主题而非时间组织），注入成本恒定。
  - **解决什么问题**：单一记忆文件随时间线性膨胀并被截断（daluo 现有 recall 上限硬编码 8 条 / 单条 400 字符，
    `spec/a4-memory.md`「recall 相关性排序 + 预算滤噪」节）——即现在的解法是**砍召回面**，
    而这条的思路是**分层**。
  - **daluo 现状**：J `G4-15`、`P1-38` 判 `无`；**但 `spec/a4-memory-history.md:17` 明确「亦不引 .md 文件形态」**
    → 结构（索引 + 正文分离）可借，**形态（md 文件）与既有决策冲突**，故不入第 2 部分队列。
    可考虑的中间形态：索引 = 一条 `MemoryEvent`（key + 一行 hook），正文 = 另一条事件（类型化），两者用 id 关联。
  - **参考实现**：wave-agent `packages/agent-sdk/src/prompts/autoMemoryExtraction.ts:99`、
    `services/memory.ts:80`（前 200 行注入，带缓存）、`prompts/autoMemory.ts:1`（H#1、H§2.2#2）
  - **判据（若改决策）**：注入体积与记忆总量**解耦**（加 100 条记忆，注入体量不变，有测试量测）；
    索引超限时写入仍成功但要求重写索引（对齐上游「超限提示」语义）。

- [ ] **记忆提取走「完美 fork」（同 system prompt / 工具集 / 模型 / 消息前缀）以复用 prompt 缓存**
  - **学什么**：后台提取子代理继承主会话的 system prompt、工具集、模型与消息前缀，只把提取指令追加在末尾
    ——用**结构换成本**（模型本身是 cache key 的一部分）；另加节流、手动写入互斥、并发保护，
    并在触发时就推进窗口游标；`maxTurns: 5` 防「验证兔子洞」。
  - **解决什么问题**：daluo 的 auto-memory 是「复用 run 的 llm 的单次提取器，**非 forked agent**」
    （`spec/a4-memory.md` Phase 4/5 节）→ 每次都重新处理一遍输入，长会话下成本不可忽略（J `G4-16`）。
  - **daluo 现状**：J `P1-39` 判 `无`；本机复核 spec 原文确认「非 forked agent」→ 真差异。
  - **参考实现**：wave-agent `services/autoMemoryService.ts:179,62`（`docs/specs/core/memory-management.md:78-100`
    把「模型是 cache key 一部分」的理由写清）（H#2）
  - **判据**：提取请求的前缀与主会话**逐字节同前缀**（一条断言）；开启后提取的
    `cache_read` 占比上升（可观测数字）；手动写入成功时**跳过**本轮提取，但**失败/被拒的写入不算手动写入**
    （对齐 H§4 的细节样本 1）。

- [ ] **记忆写入的安全区 + 越界拒绝**回灌**（拒绝但不崩）**
  - **学什么**：提取 fork 的工具闸门——读工具放行、写**仅限记忆目录内**、Bash **仅限只读命令**
    （复检写重定向/命令替换/`sed -i`/危险 `find`）；越界调用**不崩**，而是回灌一段拒绝说明让模型继续。
  - **解决什么问题**：daluo 的 `scrub.ts` 是 fail-closed **拒写**（D§7），没有「拒了之后怎么办」的语义
    → 模型可能因此空转或放弃整轮提取。
  - **daluo 现状**：J `G4-17` 判 `有（浅）`（D§7 scrub fail-closed）；本机复核无「拒绝回灌」证据 → 差在回灌。
  - **参考实现**：wave-agent `services/autoMemoryService.ts:227,259,29`（`DENIED_TOOL_MESSAGE`）（H#3）
  - **判据**：越界写入被拒后**本轮提取继续**（模型收到拒绝说明并改道），且结果里如实标明「有 N 次越界被拒」。

- [ ] **模式/状态指令走消息通道（`<system-reminder>`）而非 system prompt**
  - **学什么**：plan mode 一类模式指令包成 `<system-reminder>` 的 **user 消息**，避免每次模式切换
    导致整个 system prompt 缓存失效。
  - **解决什么问题**：与缓存条目同源；daluo 有 plan mode（`spec/plan-mode.md`、D§13），
    其指令落点**未核实**（本机 grep `system-reminder` 在 `spec/plan-mode.md` 无命中）。
  - **daluo 现状**：J `G1-11` 判 `不确定`；**本机未核实 plan 指令是进 system 还是消息通道** → 标「未核实」。
  - **参考实现**：wave-agent `prompts/planModeReminders.ts:13,18` +
    `docs/specs/core/prompt-cache-control.md:71-80`（验收标准）（H#21）
  - **判据**：进入/退出 plan mode 前后，**system prompt 逐字节不变**（一条直接断言）；
    模式切换只新增一条消息。

- [ ] **（P3 最低优先级，触发条件见 `spec/workflow.md:34`）workflow journal 精确 resume**
  - **学什么**：每个子 agent 的 prompt+opts+result 追加进 JSONL；resume 时按 `agentIndex` 直接返回缓存
    ——**标为 failed 的节点一律不返回缓存**（不把半成品当成功）。
  - **daluo 现状**：`spec/workflow.md:34` 明确把「异步续轮 / 进程崩溃 resume」列为 Out of Scope
    （理由：v1 foreground await）；J `G5-19`、`P1-49` 判 `有（浅）`。→ 有 spec、有理由，**不列为待办**；
    若将来重启，上游的「失败节点不缓存」是最值得照抄的一条。
  - **参考实现**：wave-agent `workflow/journal.ts:29,33-40`、`workflowApis.ts:83`；sirius `workflow/runtime.ts`（F§2E24）
  - **判据（若要重启）**：中断后已完成的 agent 全部命中缓存、失败节点全部重跑；journal 损坏行**跳过 + 告警不崩**
    （spica `engine/journal.ts:34-43` 同款）。

### spica / vega：未兑现承诺 ledger、漂移量化、世界状态注入、溯源准入（2026-09-21）

- [ ] **未兑现承诺的账本与断线检测（伏笔状态机的通用化）**
  - **学什么**：纯函数状态机 `advanceForeshadow` 三动作 `plant` / `resolve` / `checkBroken`；
    超阈值（默认 50 章）未回收标 `broken` 并**产出 `warn_broken` op**（副作用交编排层决定）；
    同 id 不覆盖、不存在的 id 无副作用（幂等）。
  - **解决什么问题**：把「伏笔」抽象掉就是「**任何被承诺但未完成的事**」——agent 在对话里许下的承诺、
    留下的 TODO、未验证的假设。daluo 有 goal/todo 工具，但**没有「承诺未回收就告警」的检测器**
    （J `G4-38`、`P2-60`；本机 grep `未兑现`/`伏笔` 在 `spec/` **0 命中**）。
  - **daluo 现状**：J 判 `无`；`spec/goal.md:31` 的 Out of Scope 含「goal 驱动的自动续跑/状态机」
    → 有相邻决策，但**本条是检测器不是驱动器**，二者不冲突（可挂在 `todo` 事件与 `plan-guard` 上）。
  - **参考实现**：spica `src/workflow/foreshadow-machine.ts:40,31,86,27-28`、
    `schemas/hook-ledger.ts:13`（`pending|resolved|broken` + 埋设/回收位置）（H#5、H§2.3#1、H§4#9）
  - **判据**：纯函数返回 `{state, ops}`（无副作用）；幂等两条（同 id / 不存在 id）各一测；
    超阈值产出新的**事件**而不是只写日志。

- [ ] **把主观质量变成可计算的漂移指标（零 LLM 特征 → 归一化 → 1−余弦 → 超阈值告警）**
  - **学什么**：6 个稳定特征（平均句长、短句占比、对话密度、平均段长、标点频次、叙事视角）→
    按经验上界归一化到 13 维 → 漂移度 = 1 − 余弦相似度 → 超 0.25 产 `[critical][style]` note；
    并**明确不存高频词**（跨章词表不稳）。
  - **解决什么问题**：「输出风格/行为前后不一致」现在只能靠人感觉——无法回归、无法告警、无法做闸。
  - **daluo 现状**：J `G4-40`、`P2-58` 判 `无`；本机复核 `spec/` 无对应物 → 真缺口。
    可迁移的指标形态：回复长度分布 / 工具使用分布 / 格式遵循率（H§5 的建议）。
  - **参考实现**：spica `src/workflow/style-fingerprint.ts:32,93,121,129`、
    `schemas/style-fingerprint.ts:18`（H#6、H§2.3#3）
  - **判据**：指标**零 LLM**（纯函数，可 TDD）；归一化的理由写进注释（各维量纲差异）；
    给一段刻意改变风格的输出，漂移度**必须越过阈值**（一条否例）；阈值本身可配。

- [ ] **宿主主动注入世界状态（同一份结构化数据同时服务人与 agent）**
  - **学什么**：由 host 维护结构化状态（退场名单 + 在场 + 关系摘要），**主动**渲染成给 agent 的摘要片段；
    同一份数据另外渲染成人看的图（mermaid）；设计原则写明「不靠 writer 自读」。
  - **解决什么问题**：daluo 的动态上下文块已注入 gitStatus / 记忆（`spec/system-prompt.md` 决策 7），
    但内容的**组织方式**是按来源堆叠，不是「按状态分桶 → 摘要」。通用 agent 的「世界状态」同样需要
    主动注入而非按需检索（H§5 对照表）。
  - **daluo 现状**：J `G4-39`、`P2-73`；本机复核动态块机制**已实现**（`TODO.md` 末节）→
    判 **有（浅）**：有注入通道，缺「结构化状态 → 双受众渲染」这一层。
  - **参考实现**：spica `src/workflow/character-graph.ts:98,36`、`src/engine/chapter-truth.ts:105`（H#4、H§2.3#2）
  - **判据**：状态变化后**同一份数据**能渲染出 ①给 agent 的摘要（有 token 上限）②给人看的图；
    两者来自同一函数（防分叉）；摘要里**退场项必须在位**（这类遗漏正是该机制的动机）。

- [ ] **事实/偏好写入的「溯源即准入」（无源不写入）**
  - **学什么**：`Mention(doc_id, segment_id, char_start, char_end, text)` 是**冻结**的一等公民；
    每个属性值自带 `mentions[] + confidence`；纪律是「无溯源的字段不上画像」；
    冲突按来源新旧/置信度裁决。
  - **解决什么问题**：daluo 的 memory 已有 `source` 字段（`spec/a4-memory.md` Phase 1：
    `manual|auto|dream|consolidation`）与 `confidence`，**但 source 是「谁写的」不是「依据什么」**
    → 长期记忆里混入幻觉/过期信息时无法判可信度（J `G4-19`、`P0-17`）。
  - **daluo 现状**：J `P0-17` 判 `无`；本机复核 `spec/a4-memory.md` 的「核心维度」表确有 `confidence + source`，
    且 recall 只是「confidence 加权打分」→ **不阻止无源写入** → 差在**准入闸**（不是字段）。
  - **参考实现**：vega `src/vega/schemas/entity.py:15,28`、`schemas/profile.py:23`、
    `README.md`「核心纪律第 2 条」（H#7、H§2.4#1）
  - **判据**：来源 = 会话 id + seq + 时间（daluo 的天然形态）；缺来源的写入**被拒**（fail-closed）
    且**回灌拒绝原因**（与 wave-agent 的越界回灌同款）；冲突裁决有一条测试（同 key 不同来源 → 取新/取高置信）。

- [ ] **内核领域中立 + 领域插件注册表（entry points + 配置 + 热重载）**
  - **学什么**：内核契约文件里**禁止出现任何领域词**；领域插件抽象出固定切点（实体/关系词表、属性 schema、
    抽取 prompt、别名归一、分段策略、画像字段…）；注册表合并「内置 < entry points < 配置」（后者覆盖前者），
    并支持变更监听 → 热重载。
  - **解决什么问题**：daluo 的 skills 是「给 agent 的说明书」（文本），**没有「给内核的接口实现」（可编程）**
    这一档（H§5 对照表）；且「内核文件禁止出现领域词」这条纪律可直接搬到本仓 core 包治理。
  - **daluo 现状**：J `G4-46`、`P2-57` 判 `无`；**`spec/plugin-system.md:186-193` 已记 Out of Scope（按同口径降 P3）**
    「分层与补丁 / 热重载 / 组与隔离域」（理由：一份配置文件改就是了；重启进程是 v1 答案）
    → 本条**只借「内核领域中立」这一条纪律**（可做成架构护栏），**不借热重载与分层**。
  - **参考实现**：vega `src/vega/plugins/base.py:24`、`plugins/registry.py:36,70`、
    `schemas/entity.py:3`（「本文件不得出现任何领域词」）（H#9、H§2.4#3）
  - **判据**：一条可执行断言——`packages/core/src/` 下不得出现领域词表（词表本身写在断言文件里，
    附「塞违规样本 → 变红」记录）。热重载**不做**（与 `spec/plugin-system.md` 一致）。

### hicode-sandbox 栈（hicode-sandbox / sandbox-workbench / procode-ide）：远端沙箱、网关、ack RPC、worker 池、JSONL 崩溃安全（2026-09-21）

- [ ] **远端沙箱即服务 + 单端口反代 + 边缘鉴权网关（口令四通道 + Accept 分流）**
  - **学什么**：agent 会话跑在**远端进程**里，客户端只拿事件流；单端口反代把口令下沉到边缘，
    **四通道任选**（①口令页下发 cookie ②`?token=` 换 cookie ③`X-Sandbox-Token` 头 ④直连 `Authorization`）；
    未授权时按 `Accept` 分流（浏览器给 HTML 口令页、脚本给 JSON）；后端因此**可以不设口令、只监听内部端口**。
  - **解决什么问题**：托管平台上入站 `Authorization` 头会被**替换**，用它带口令在该平台永远 401（`I#2`）。
    daluo 已有「对外模式」（`spec/web-transport.md:371-374`：TLS 由平台反代终止、token = 身份、只有一个操作员）
    → 差在**四通道与 Accept 分流**这一层可用性设计。
  - **daluo 现状**：J `G9-34` 判 `无`（J 显式降级 P2：「整体属新架构」）；本机复核
    `spec/web-transport.md:369-377` 的 Out of Scope 含 TLS / 多用户 / 配额，**未含网关与口令通道**
    → 有（浅），可小步吸收。
  - **参考实现**：`deploy/proxy.mjs:1-40,88-110`（四通道 + 分流）、
    `:45-55`（**「以后端自报端口为准」**——上游 portfinder 会静默换端口，否则症状伪装成「口令怎么填都是 401」）
    （I#2/I#3、I§2.6）
  - **判据**：四通道各一条用例；后端换端口后网关自动跟上（有一条测试模拟静默换端口）；
    浏览器与脚本分别拿到 HTML / JSON 两种未授权响应。

- [ ] **ack RPC 统一壳 + payload 摘要化日志 + 断线后状态恢复**
  - **学什么**：①socket 事件统一包成带回调的 RPC，并把 payload **摘要化**记日志（截断深度 4、数组 > 20 只留预览、
    Buffer 只留字节数、高频事件降级 debug）；②节流 key 变化**先 flush 前一条**保证顺序、收尾**强制 flush** 尾包；
    ③大 payload 不上通道（只推摘要，全量用 seq 回查）；④断线重连后一次性拉回 `{queue, current}` 重建队列。
  - **解决什么问题**：daluo 的 `/events` 是 SSE（本机复核 `packages/server/src/server.ts:1665`），
    但**「断线重连后队列/当前消息恢复」与「大 payload 不上通道」**这两条**未核实**是否具备
    （`spec/web-transport.md:377` 已设计「先按 seq 重放再跟随追加」→ 方向一致）。
  - **daluo 现状**：J `G9-36/G9-40/G9-38`；J 判 `无`；本机复核有 SSE 与 seq 重放设计
    → 判 **有（浅）**，差在「payload 摘要化的统一日志面」与「队列状态的显式拉回」。
  - **参考实现**：`sandbox-server/src/utils/socket.ts:1-46,50-95`、
    `services/message-transport.ts:730-770,588-591`、`packages/sdk/src/modules/agent.ts:520-535`
    （IDE 侧用法 `procode-ide/.../stores/chat.ts:305-330`）（I#4、I#6、I§2.5）
  - **判据**：刷新页面/断线重连后，**排队中的条目仍在**（一条端到端）；日志里看不到超长 payload
    （有断言：单条日志体积上限）；节流下事件**顺序不乱、最后一帧不丢**。

- [ ] **abort 两级语义 + forceStop 先落盘 + 落盘串行化 + 状态唯一写入口**
  - **学什么**：①「正在跑」→ `abort()` 并 **await**；「还在队列」→ 只从队列**摘除**；
    且 `aborted` 状态**不被 finally 改回** `finished`；②`forceStopProcess()` = 清队列 → **同步落盘当前消息** → 再 abort，
    并用 `forceStoppedPersistedMessageId` 防 finally 重复落盘；③落盘串行化（`persistChain`）并显式注释
    「**不要 await 下一条，否则死锁**」；④状态**唯一写入口**（改状态即触发广播，二者不可分叉）。
  - **解决什么问题**：「停止」到底停谁（在跑 vs 排队）、以及**强停时消息会不会丢/落两次**——
    daluo 有 steps 调度器与 abort 透传（D§1），但这条语义**未核实**。
  - **daluo 现状**：J `G9-45/46/47/48`、`P1-76`；本机复核 `spec/input-queue.md:27`（队列是日志事实）
    已覆盖「队列持久」→ 判 **有（浅）**；「两级 abort / 先落盘再 abort / 串行化注释」**未核实**。
  - **参考实现**：`services/message-transport.ts:263-293,1260-1283,103,568-573,618-630,588-591`、
    `services/process-state-manager.ts:40-52`（I#9/10/11/12、I§4#4）
  - **判据**：对「在跑」与「在队列」两类各一条 abort 用例；强停后日志里**恰有一条**该消息；
    并发两次落盘不产生交叉损坏（一条压力用例）。

- [ ] **worker 池（fingerprint 分池 + session 亲和 + 活跃上限 + 空闲回收 + 隔离分级）**
  - **学什么**：按 fingerprint 分池，session **亲和**到 worker，每 worker 活跃会话上限（默认 8）、
    空闲 15s 回收；启动失败重试 3 次且**指数退避 + 抖动 + 全局错峰**（防多池同时重试打崩）；
    最关键的一条原则：**「探针健康 ≠ 执行健康」**——管理面失败只轮换 management transport（不打断在跑任务），
    执行面故障必须**等 lease 排空后换 worker**，不允许用一次健康 status 把执行面故障掩盖掉。
  - **解决什么问题**：daluo 目前是单进程单职责，没有「常驻执行体」这一层；
    但**「探针健康 ≠ 执行健康」现在就能用在 daluo 的工具可用性判定上**（J `P2-46`、I 篇 §5 的 P2 说明）。
  - **daluo 现状**：J `P2-46`、`G9-33`；J 显式降级 P2（「只有真要多会话并发/常驻服务端时才需要」）；
    本机复核 daluo 有 `terminal/registry.ts`（进程内注册表，D§18.3）与 `terminal/session.ts` → 无池化概念。
  - **参考实现**：`opencode-runtime/src/embedded-opencode-instance.ts:104-108,147-152,1001-1032,1053-1105,1082-1090,1413-1443`
    （I#14/15/16、I§5）
  - **判据**：整条线**不列入第 2 部分队列**（属新架构）；只先借一条原则：
    「工具可用性判定不得用一次健康探针代替真实执行」——给 daluo 的沙箱/LSP/MCP 各补一条
    「探针通过但真跑失败」的用例。

- [ ] **（P3 最低优先级，触发条件 = 真做常驻服务端）孤儿进程「下次启动先收尸」+ tree-kill**
  - **学什么**：宿主被 SIGKILL 时 finally 不执行 → 下次启动**先收尸**，判定**三重保守**
    （PPID=1 + 命令行特征 + cwd 归属），**绝不按端口盲杀**；Windows 走 CIM 而非 `ps`（`ps` 会抛错被吞 → 静默不回收）；
    另加 tree-kill（`spawn(shell:true)` 的孙进程用 `child.kill()` 杀不掉）。
  - **daluo 现状**：`spec/bash-background-history.md:15` 明确 Out of Scope「孤儿进程清理（父进程退出时 OS 层）」
    → **有 spec、有理由，不列为待办**。真机数据（3 天 39 个孤儿）说明上游为何要做，
    但 daluo 的后台任务本就是「进程死即灭」的豁免语义（`spec/bash-background.md:1-2`），命题不成立。
  - **参考实现**：`standalone/specs/spec-reap.ts:1-30,84-120,178-200` + `bin/standalone.ts:57-70`；
    tree-kill `sandbox-server/src/modules/exec.ts:12-24`（I#20/21、I§4#9）
  - **判据（若要重启）**：三重判定各一条否例（尤其「按端口杀」必须有一条测试证明**没**这么做）。

- [ ] **JSONL 崩溃安全的四个细节（旁路日志不能反过来害主流程）**
  - **学什么**：①**header 与首个事件写进同一次 append**（「任何时刻崩溃都不会产生『有事件但没 header』的分片」）；
    ②恢复时**以分片为真相、索引只当缓存**，并区分三种损坏（尾部半行 / seq 不连续 / 首行非 header），
    分别处理并记 `notes` + `repaired`；③**记录器绝不抛**（所有记录方法包 `safe()`，失败降级为 warn）；
    ④单事件体积上限（按类型可覆盖）+ 事件入队前 JSON 快照。
  - **解决什么问题**：daluo 已有「先落盘 fsync → 再投影」与写失败回滚（D§19，`log-io.ts:110-137`，
    且 `spec/jsonl-store.md` 演进节记了「IO 纪律收口」）——**方向一致**；差的是这四条硬化细节。
  - **daluo 现状**：J `P0-27/P0-29`、`G3-30/32/34`；本机复核 `spec/jsonl-store.md:81` 的 Out of Scope
    含「torn tail 物理截断修复、schema 版本迁移、**write-behind 批写**」→ 后三项属计划内未做；
    「记录器不抛」与「单事件上限」**未在 spec 出现** → 真缺口。
  - **参考实现**：`execution-log/src/jsonl-store.ts:124-131,160-167,215-240,395-475`、
    `session-log.ts:190-206,186-206,329-362`、`recorder.ts:1-10,537-545`（I#28/29/30/32、I§4#2/3）
  - **判据**：模拟「写 header 后立即 SIGKILL」→ 恢复不产生无 header 分片；三种损坏样本各一条用例
    且修复动作写进 `notes`（不静默）；注入一个会抛的日志后端 → agent run **仍然成功**（记录器不抛）。

---

## 第 2 部分 · 合并优先级队列（P0 / P1 / P2）

> 去重口径：第 1 部分的 48 条学项 + 8 条债合并去重后，下列 36 条入队。
> **P0 只留 8 条**（宁缺毋滥），判据沿用 J §0.4 的口径并加上「不破坏本仓既有决策」这一前置。

### P0（8 条）

| # | 条目 | 一句话为什么 | 归属产品 | 参考实现 | 判据 |
|---|---|---|---|---|---|
| P0-1 | **显式缓存标记 + 缓存编辑式删除旧 tool_result** ⏸ **缓做** | 长会话成本的第一杠杆：压缩不再等于缓存全废；但本仓实测 DeepSeek/MiniMax/gpt-5/GLM/kimi 均为自动前缀缓存，插断点无收益（见 `spec/llm-transport.md` 演进3） | claudecode（+opencode 断点位置、wave-agent cacheable 分块） | `claudecode/src/services/api/claude.ts:3063-3100`、`services/compact/microCompact.ts:305,255-285`；`opencode/packages/llm/src/cache-policy.ts:13-40` | 触发条件 = 真要指向 Anthropic 形状端点；届时请求体只在既定位置有一个断点，微压缩后本地消息逐字节不变 |
| P0-2 | **压缩后「谁重新注入 / 谁不重新注入」显式清单与上限** ✅ **已落（2026-09-21，`9a3d91c`）** | 用户感知最强的「上下文莫名丢了」；也是本仓自认代价①的正解 | claudecode | `services/compact/postCompactCleanup.ts:35-77`（含 `:70-74` 不重注理由） | 压缩前后逐项断言在/不在，每项一测；「故意不重注」项带理由且有测试钉住 |
| P0-3 | **空工具结果注入占位符** ✅ **已落（2026-09-21，`54a1725`）** | 有真实事故（空 tool_result 落 prompt 尾部 → 某些模型整回合零输出）；修复成本几十行 | claudecode | `utils/toolResultStorage.ts:266-284`（inc-4586） | 判据 20 条 + 变异 2 条（M-A 6 红 / M-B 5 红，退出码均 1）——`spec/tool-loop.md` Further Notes 演进 2 |
| P0-4 | **中段截断（head+tail）+ 截断自证** ✅ **已落（2026-09-21，`544ecc9`）** | 日志类输出尾部才是关键；模型必须知道自己丢了什么（当前只有头截断 + 预览，`spec/result-budget.md:18`） | codex | `utils/output-truncation/src/lib.rs:14-24`；`core/src/unified_exec/head_tail_buffer.rs:3-45` | 尾部报错必须在返回内容里；截断头含原始规模；省略字节数准确 |
| P0-5 | **撕裂 turn 的 synthetic closer + 中断语义显式化** ✅ **已落（2026-09-21，`e67de10`）** | 崩溃/中断后续跑的前提是错的；daluo 现在只有字节级 torn-tail 与「拒收孤儿」 | sirius-base（+codex 的中断注入） | `packages/sdk/src/event/interrupted-turn.ts:20`；`codex/codex-rs/core/src/context/turn_aborted.rs:10-11` | 悬空 tool-call 闭合为 `tool-outcome-unknown` 且幂等；闭合后每个 tool-call 都有响应；restore 重放同态；中断提示含三条要点 |
| P0-6 | **事件格式代际 + 未知类型方向感知拒绝（`ignorable` 信封）** ✅ **方向感知那半已落（2026-09-21，`8b14294`）**；代际迁移链未做（只 v1，触发条件见 spec） | 「日志比代码新」这一维现在完全没有处理，是会**静默丢数据**的方向 | dsh | `session-persistence/src/storage-contract.ts:75`；`session-persistence-jsonl/src/generation.ts:2` | 未知类型无标明 → 具名方向感知拒绝；标 `ignorable` → 跳过且如实报告、不进 fold；seq 空档不撞号 |
| P0-7 | **记忆失效写入口（forget / invalidate 工具）** ✅ **已落（2026-09-21，`a763d62`）** | 直接修一处 **spec 声称已实现、实现没有** 的脱节（`spec/a4-memory-history.md:23,114,134` vs D§7.1）；现状语义是「永远无法失效」 | 天枢语义（J `P0-16`）+ dsh `unified-memory` 的 supersede/invalidate | `packages/core/src/memory/memory.ts:28,74-80`（已有 fold 判据，缺写入口）；上游 `E§1.2(unified-memory.ts supersede/invalidate)` | ✅ 判据 +13 条 + 变异 3 条（M-A 6 红 / M-B 2 红 / M-C 2 红，退出码均 1）——`spec/a4-memory.md` 演进 Phase 1.5 |
| P0-8 | **文件态快照 / rewind（影子 git：独立 `--git-dir` + scoped 路径 + 体积上限 + 选择性 restore）** ✅ **已落（2026-09-21；`f6eafb8` + `9eef9b1` + `648d022`）** | daluo 有对话时间线、**没有文件时间线**；出错只能人肉 git（7 家在做，`spec/` 全目录 `rewind` 0 命中） | sirius（+opencode 参数面 / claudecode fileHistory） | `sirius/src/snapshot/index.ts:60`、`session/revert.ts`；`opencode/packages/core/src/snapshot.ts:97-140,175-190` | 不污染用户 `.git`；变更前自动打点；`daluo rewind ls|to`；选择性 restore；>2MB 跳过且如实列出 |

### P1（16 条）

| # | 条目 | 一句话为什么 | 归属产品 |
|---|---|---|---|
| P1-1 | 缓存断裂归因（逐字段 hash diff 落盘） | 有命中率数字、答不出「这次为什么没命中」 | claudecode |
| P1-2 | 静态/动态块的 `cacheable` 标记（补上 P0-1 的另一半） | daluo 已有静态/动态分块（`spec/system-prompt.md:41,43`），缺标记与映射 | wave-agent |
| P1-3 | provider 溢出正则表 + 判定溢出则不重试 | 溢出错现在被当可重试错误反复烧钱 | opencode（+codex 类型化错误） |
| P1-4 | Edit 的 Replacer 级联（先 trim/缩进/转义，最后相似度兜底 0.65） | 39 行精确匹配是最容易触发失败重试的点；不违反「不做 apply_patch」 | opencode |
| P1-5 | 按 token 预算的读 + 精确续读坐标与全文规模 | 现在截断后模型只能瞎猜 offset | sirius |
| P1-6 | bash 超时自动转后台（不是失败） | 修复已有后台模式与超时路径之间的缺口 | claudecode |
| P1-7 | 命令退出码语义表（exit code 不是布尔） | 「无匹配」被当失败会触发无谓重试与误判验证 | claudecode |
| P1-8 | 命令策略语言化（justification 随规则 + 载入期 match/not_match + 预检） | 规则无法自证、无法解释 | codex |
| P1-9 | shell 快照（state 与环境分离；能力不足时如实 `None`） | 每次独立进程使 cd/env 不延续 | codex |
| P1-10 | 事件通知/待办 ledger + 断线检测（把「伏笔」变成「未兑现承诺」） | 长期任务里「许过但没做」的事现在没人盯着 | spica |
| P1-11 | 记忆准入闸（fail-closed）+ 溯源即准入（来源 = 会话 id + seq + 时间） | 记忆是「写进去就永远在」，且 source 是「谁写的」不是「依据什么」 | vega + 天枢语义（J `P0-15/17`） |
| P1-12 | 记忆提取走「完美 fork」复用前缀缓存 + 越界拒绝回灌 | 用结构换成本；拒绝但不崩是子代理设计最实用的模式 | wave-agent |
| P1-13 | 会话树（`id/parentId`）+ 分支摘要（回退不是删除） | fork 已有，但被放弃的路径不留任何痕迹 | pi |
| P1-14 | 孤儿 tool/result 的**语义级**档位补齐 ✅ **已随 P0-5 落地（2026-09-21，`e67de10`）**（`TOOL_OUTCOME_UNKNOWN` 一类「不知道」） | 现在只有「拒收」，没有「说得出不知道」的档位（P0-5 的组件） | sirius-base |
| P1-15 | 完整度门 + 每包运行时不变量注册表（空 checker 判非法） | 把 `CLAUDE.md` 里两条**靠人跑**的纪律变成机械闸 | sirius-base |
| P1-16 | JSONL 崩溃安全四细节（header 与首事件同次 append / 分片为真相 / 记录器不抛 / 单事件上限） | 旁路日志不能反过来害主流程 | hicode-sandbox |

### P2（12 条）

| # | 条目 | 一句话为什么 | 归属产品 |
|---|---|---|---|
| P2-1 | `ctx.subagents` 多 provider 同接口（含把 `context:'fork'` 变成真的或移除） | 委派面只剩单一实现，且现有诱饵参数会误导模型 | dsh |
| P2-2 | 工具 schema 目录由真实 boot 生成 + completeness guard | 有名字级的门，缺目录生成与新鲜度门 | dsh |
| P2-3 | postmortem 体例（固定六段 + seq 作证据 + 归档冻结） | 缺「失败叙事」这一种可查文体 | dsh |
| P2-4 | 架构护栏测试（剥注释扫字面量 / 依赖方向 / 唯一构造点） | 架构红线现在只有评审没有断言 | sirius-base |
| P2-5 | mode/状态指令走消息通道（`<system-reminder>`） | 与缓存条目同源；plan 指令落点**未核实** | wave-agent |
| P2-6 | 记忆「索引 + 主题文件」两层（**需先改 `spec/a4-memory-history.md:17` 的形态决策**） | 注入成本与记忆总量解耦 | wave-agent |
| P2-7 | 压缩尾部边界编码（`tail_start_id` 可寻址 + 倒挂处理） | 现在尾巴不可寻址，重排只能按条数猜 | opencode |
| P2-8 | Context Epoch（基线冻结 + 只在安全边界采样增量） | daluo 已有去重与持久化，缺「边界」概念 | opencode |
| P2-9 | 漂移量化指标（零 LLM 特征 → 归一化 → 1−余弦 → 阈值告警） | 把「风格/行为不一致」从主观感觉变成可告警数字 | spica |
| P2-10 | 宿主主动注入世界状态（一份结构化数据同时服务人与 agent） | 有注入通道，缺「按状态分桶 → 双受众渲染」 | spica |
| P2-11 | 内核领域中立（可执行断言：core 不得出现领域词） | 只借纪律不借热重载（`spec/plugin-system.md:186-193` 已记 Out of Scope，降 P3） | vega |
| P2-12 | 远端沙箱整条线（沙箱即服务 / 边缘网关口令四通道 / ack RPC 壳 / worker 池） | 属新架构；**先只借两条**：「以后端自报端口为准」与「探针健康 ≠ 执行健康」 | hicode-sandbox |

---

## 第 3 部分 · 最低优先级与守住项（19 条）—— 不排除，只排最后

> **口径（2026-09-21 用户拍板）**：本仓**不设「明确不做」**，只分优先级。下列各项一律排最后，不丢。
> 分两类落地形式：**守住项**（反模式/红线）的落地形式是**加一条会红的闸或断言**（防回退），不是新功能；
> **低优先级能力**是「他家的产品选择，我们暂不跟」，**带触发条件**——条件出现即升优先级。
> 判据来源：J 第 12 节（X-01…X-15，均有报告原文理由）+ 各产品报告里**带理由的「不做」** +
> 本仓 spec 里已记 Out of Scope 且有理由的项。**「报告没写」不算低优先级**（那进第 4 部分）。
> 可勾版本见 `TODO.md` 的 `### P3` 一节。

- **`apply_patch` / notebook 结构化编辑**：`spec/edit-tool.md:16,80`、`spec/compat-sirius.md:15`
  ——claudecode 亦无独立 MultiEdit，Edit `replace_all` 覆盖；要做先进第 4 部分的盲区。
- **opencode 不做 OS 沙箱**：「OpenCode does **not** sandbox the agent. The permission system exists as a
  **UX feature**…it is not designed to provide security isolation」（`opencode/SECURITY.md:17-33`）。
  daluo 立场相反（已做 seatbelt/bwrap 且如实标注 enforcement 档位，D§4）→ **不学它的立场**；
  但它的 out-of-scope 表（沙箱逃逸/MCP 行为/恶意配置不算漏洞）可作为「我们做沙箱时**要认的账**」参考。
- **opencode 的生成式流式客户端不自动重连 / `events.subscribe()` 不保证重放**（`opencode/CONTEXT.md:156,169`）：
  daluo 的立场是「会话真相 = JSONL + 纯函数 fold，断线重连 = 重放」（`spec/web-transport.md:375`）→ 相反。
- **opencode 的 `Session Drain` 故意没有持久身份**（`opencode/CONTEXT.md:104`）：
  daluo 的输入队列**是日志事实**（`spec/input-queue.md:27`，本机复核 `inbox/*` 事件在位）→ 立场相反。
- **opencode「provider 原生执行的工具结果不受通用输出预算约束」**（`opencode/CONTEXT.md:199`）：
  与 daluo「预算语义是上下文属性、只有统一出口能保证同一边界」的立场相反（`spec/result-budget.md:133`）。
- **pi 不做内置权限系统**（`pi/README.md`「Permissions & Containerization」：默认以启动用户权限运行，
  需要边界就上容器/micro-VM）：daluo 有权限三档 + OS 沙箱，**不学这种「把边界外包给容器」的立场**。
- **Aider 式自动 git 提交作为默认安全模型**（J `X-07`，`C§8.3`）：daluo 用权限三档 + 沙箱 + 审批兜底。
- **Amp 式默认不请求批准、权限完全交给插件**（J `X-08`，`C§9.3`、`C§9.10#1`、`C§11.8`）：立场相反。
- **「不强制 token 上限、只报告 provider 错误」**（J `X-09`，`C§8.1`、`C§10.19`）：daluo 做自动压缩。
- **把子代理变成人机对话入口**（J `X-10`，`C§4.5`）：daluo 的 escalation/subagent 走 fail-closed 回报。
- **云端会话分享默认公开**（J `X-11`，`C§3.4`）：daluo 本地优先，无 cloud 会话实体。
- **「换个位置的桥接层」假装去层**（J `X-12`，F§4.4#4：执行体 >80% 由深层服务承载 + 上层 pass-through = 换皮）
  ——这条是**判据**不是能力，写进不做清单以防被当成「重构成果」。
- **用「shadow 只观测」的遥测计为「已拦截」**（J `X-13`，B 主张3(d)）：本仓纪律是「不静默降级 / 如实标注」。
- **公开不可达的「实证/可复现」背书**（J `X-14`，A§13.2、B§6）：daluo 走「给不出证据就写未核实」。
- **孤儿进程清理**（`spec/bash-background-history.md:15`：「父进程退出时 OS 层」）——除非真做常驻服务端（见 P2-12）。
- **workflow 崩溃 resume / 嵌套 / 写集冲突检测**（`spec/workflow.md:34`：v1 foreground await）。
- **技能市场 / 远程分发 / 内置打包技能 / 技能 hooks**（`spec/skill.md:97`：无对应分发形态）。
- **插件分层与补丁 / 热重载 / 组与隔离域**（`spec/plugin-system.md:188-193`：一份配置文件改就是了；重启是 v1 答案）。
- **天枢查表式巨石（把复杂度堆进单文件 + 一张巨型表）**：J `G10-29` 记其账本化（`app.ts` 7,895 行、
  `session-manager` 6,239 行），E§4.1 的「源码预算棘轮（redline 800 行 + 52 个点名巨石 ceiling 只降不升）」
  正是**为记这种债而设**。daluo 已有同类苗头（`packages/server/src/server.ts` 3,955 行、路由迁移未完成，D§18.1）
  → **不学，且要把棘轮机制借来**（见 P1-15 / P2-4）。

---

## 第 4 部分 · 待核实（58 条）—— 先调研，再立项

> **同一口径**：这些**不是「不做」，是「还没查清所以还不能立项」**；每条本身就是一件可执行的事（调研动作）。
> 分两类：①**J 第 13 节（A/B/C 三类，共 58 条）的调研盲区**直接导致某条目无法判定；②本稿自己标了「未核实」的点。
> 每条写清「该查什么」。可勾版本见 `TODO.md` 的 `### 待核实` 一节。

- **C-13（方法论盲区，影响面最大）**：G 篇对 claudecode 的结论基于**泄露版源码**（2026-03-31 `.map`），
  与当前官方发行版可能不一致（G 篇对象说明）。→ 影响 **P0-1 / P0-2 / P0-3** 与 claudecode 全部条目。
  补调研：拿官方当前版本对齐一遍关键机制（缓存标记、`microCompact`、`postCompactCleanup`、空结果占位符）在不在。
- **B-10（跨产品文档盲区）**：「是否保留最近 N 轮」9 家几乎都没写；「prompt cache 处理」只有
  claudecode / Aider / Amp 有文档（C 附录 A.1）。→ 影响 **P0-2 / P2-7**（压缩保留策略的对标面不足）。
  补调研：逐家源码/实测，尤其 codex `rollout`、opencode `message-v2.ts`。
- **C-06（daluo 侧一致性盲区）**：`docs/` 站点与 `spec/`（90 份）只抽读了约 15 份。
  → 影响 **P1-15（完整度门）** 与「spec 与实现一致性核对」的**范围**。
  补调研：全量比对 90 份 spec 的「状态行 + Out of Scope」与实际代码（本稿已确认其中 1 处：
  `spec/a4-memory-history.md:23,114,134` vs 无 forget 工具）。
- **C-01 / C-02 / C-03**：codemap 图统计不可用（用文件数/LOC 替代）；真 key 冒烟未跑；
  cua-driver 真 SDK 未跑通（D 未核实项 #1/#2/#3）。→ 影响 **「关键域补真闭环」** 类条目
  （guardian / council / computer-use / skills-fs / auto-memory / TUI / plan-mode，D§20）能否立项：
  **在没有「真跑一次」的前提下，立项就是猜**。补调研：受控跑一次 `npm run test:smoke` 并记账。
- **C-04 / C-05**：Windows 路径与沙箱行为未核实（`SANDBOX_CHAINS.win32 = []` 是读代码结论）；
  `bwrap` 真跑被 skip（本机 macOS）。→ 影响 **`sandbox-windows-acl`**（`spec/sandbox.md` 已列为「排低」）
  与 bwrap 条目的**可行性**。补调研：Windows / Linux 各跑一次。
- **C-08**：daluo Guardian 的「自身不可作恶」构造约束是否成立（`toolAllowlist=[]` 类似层）**未核实**
  （F§2D20 + F 篇附注「需核实」）。→ 影响 **guardian 上下文完整性/声明驱动高风险集合** 条目立项。
  补调研：读 `packages/core/src/agent/guardian.ts` 的构造与注册路径（本稿未读该文件）。
- **C-16 / C-17**：hicode 的平台侧（billing/NASL Storage/doc-parse/snapshot API）已从仓库删除；
  procode-ide 的 `sandboxAPI.createSandbox/listSandboxes/checkSandboxReady` 是**注入接口**，
  真实实现不在仓库。→ 影响 **P2-12 远端沙箱整条线**：只看得到契约与客户端超时/重试策略。
  补调研：找平台侧代码或文档。
- **本稿自标的「未核实」（各 1 条，均不足以立项）**：
  - **daluo 是否有审批决策缓存**（等价于 codex `approvals.rs` 的 ReviewDecision 缓存）——影响 codex 节的
    审批缓存规范化条目。查：`packages/core/src/agent/policy.ts` 与 CLI 的 ask 路径。
  - **plan mode 指令的落点**（system prompt vs 消息通道）——影响 P2-5。查：`spec/plan-mode.md` 全文 + `agent/auto-plan.ts`。
  - **SSE 断线重连后是否真的恢复队列/当前消息**——影响 hicode 节第 2 条与 P1-16 的判据。
    查：`packages/server/src/server.ts` 的 `/events` 实现 + 前端消费端。
  - **worker 池是否需要**（daluo 目前单进程单职责，是否会出现多会话并发）——影响 P2-12 的范围。
    查：`spec/web-desktop.md` 的多会话规划。
  - **压缩熔断的 key 粒度**是否与上游一致的 per-`session:agent`——影响 `[x]` 那条加固项。
  - **`truncated` 字段是否已与权限失败/二进制缺失分离**——影响 J `P0-24` 的剩余部分。
    查：`spec/result-budget.md` 实现侧 `tool-result-budget.ts`。

---

## 计数（本稿自核）

| 部分 | 条目数 |
|---|---|
| 第 1 部分 · 条目总数（9 个产品节，每节 3–6 条） | **48**（= 待办 44 + 已具备/降 P3 共 4） |
| 　分布 | dsh 6 · sirius 5 · sirius-base 3 · claudecode 6 · codex 6 · opencode 5 · pi/wave 6 · spica/vega 5 · hicode 6 |
| 第 1 部分 · 「踩过别重蹈」的债（独立段落，不计入上表） | **9**（sirius 4 + sirius-base 5） |
| §0 去重说明 · 剔除的 J 条目 | **8** |
| 第 2 部分 · P0 / P1 / P2 | **8 / 16 / 12 = 36** |
| 第 3 部分 · 最低优先级与守住项 | **19** |
| 第 4 部分 · 盲区 | **14**（含 6 条自标「未核实」） |

> 复核命令（本文件所在目录）：
> `grep -c '^- \[ \]' L-todo-draft.md`（44）、`grep -c '^- \[x\]' L-todo-draft.md`（4）、
> `sed -n '/^## P0（8 条）/,/^## P1/p' L-todo-draft.md | grep -c '^| P0-'`（8）、
> `sed -n '/^## P1（16 条）/,/^## P2/p' L-todo-draft.md | grep -c '^| P1-'`（16）、
> `sed -n '/^## P2（12 条）/,/^---/p' L-todo-draft.md | grep -c '^| P2-'`（12）。

## 诚实边界（本稿的局限）

1. 本稿**只搬运** `J-master-inventory.md` 与 F/G/H/I/D 五份原始报告里真实存在的内容；
   凡我未在本机复核的 daluo 现状，一律写「未核实」而**不写成事实**（见第 4 部分）。
2. **J 报告有 8 条判定与本机实现/spec 冲突**（§0 表），已剔除；其中 3 条（durable inbox、压缩熔断、
   两级结果预算）属「J 判无、实际已有」，另 2 条（apply_patch、孤儿进程清理）属「J 判无、实际已记 Out of Scope（按同口径降 P3）」。
   → 建议：**先把这 8 条回灌给 J**（它是总清单，后续引用会扩散）。
3. 第 1 部分的 9 个产品节里，claudecode 一节的证据面**受泄露版版本漂移影响**（盲区 C-13），
   落地前需与官方当前版本对齐。
4. 本稿原为未落库草稿（`L-todo-draft.md`，已归档到 `.scratch/agent-gap-research/`），
   **2026-09-21 落为 `spec/agent-parity.md` 并在 `TODO.md` 追加 36 条可勾队列**；
   落地时若与本仓既有 spec 决策冲突，**以既有 spec 为准**并在本文件记一次改判。
