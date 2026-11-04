# 文件态快照 / rewind（影子 git）

> 状态：**三片已齐，`P0-8` 已完成**（引擎 / 变更前自动打点 / `daluo rewind` CLI——见「本片范围」）。
> 参考实读：sirius `packages/sirius/src/snapshot/index.ts:60`（独立 `--git-dir` 影子仓库、git 调用永不抛、
> per-key 串行、`\0` 分隔喂 stdin）+ `session/revert.ts`（消息级 revert）；opencode
> `packages/core/src/snapshot.ts:97-140,175-190`（体积上限、选择性 restore、`snapshot:false` 可关）。

## Problem Statement

daluo 有「对话时间线」（事件日志可重放、可续跑），**没有「文件时间线」**：agent 改坏了文件，
只能人肉 git（或凭记忆重写）。上游的共识做法是**影子仓库**——用一份**独立 `--git-dir`** 的 git
仓库记录工作区快照，既能回退，又**不碰用户的 `.git`**。

## 四条硬约束（都进判据）

1. **不污染用户的 `.git`**：所有 git 调用都带 `--git-dir=<影子> --work-tree=<workspace>`，
   用户仓库的 `log` / `refs` / `index` / `status` **逐字节不变**（判据里在真 git 仓库上验）。
2. **永不抛**：git 缺失、不是仓库、超时、锁冲突……一律 `ok:false + reason`。
   **快照不能成为会话的新故障点**（与「摘要失败回落规则摘要」「重注失败不影响压缩」同一纪律）。
   为让这条是**结构性质**而非「每行都写对」，`execFile` 回调体整体兜住——**回调里一旦抛出，
   promise 永不 settle ⇒ 调用方挂住**（比抛更糟；本笔变异 M-C 实测挂到 30s 超时才发现）。
3. **如实记账**：超上限被跳过的文件**必须列出来**（`skipped: {path, reason}[]`）。
   静默不记 = 用户以为能回滚，其实回不去。
4. **并发不丢也不串味**（2026-10-12 补，`G3-13` 第四条）：同一 workspace 上**并发打点**，每个快照都要
   真的落进影子仓库、且互不串味（`createCheckpoint` / `restoreCheckpoint` 按**影子仓库路径**串行）；
   打点失败**必须出声**（`sideChannelWarn`）——调用方丢弃返回值，不出声就等于「用户以为能回退，其实回不去」。

## 决策

- **位置**：影子仓库 `<workspace>/.daluo/snapshots/shadow.git`（与 `sessions/`、`tool-results/` 同族；
  路径助手 `shadowGitDirOf` 与它们同住 `session/project-paths.ts`）。用户仓库里 `.daluo/` 是**未跟踪目录**
  ——这与既有 sessions 目录同性质，**不是本笔新引入的污染**。
- **自包含防护**：`git add` 的 pathspec 恒带 `:(exclude).daluo`。不排它，影子仓库会**把自己也纳进快照**
  ——每打一次翻一倍，无限膨胀（变异 M-A 实测：不排会连带 3 条判据一起红）。
- **体积上限**：单文件 > `SNAPSHOT_MAX_FILE_BYTES`（2 MB，对齐 opencode 未跟踪文件那档）→ **排除 + 记账**。
  排除用 pathspec 的 `:(exclude)<path>`，**不是**先入 index 再撤（避免大文件进对象库）。
- **`git init` 幂等**：不做「先 rev-parse 探存在」那一趟（省一次 git 往返，也免掉路径含空格时的拆词坑）。
- **身份与环境隔离**：`-c user.name=daluo -c user.email=daluo@localhost -c commit.gpgsign=false
  -c core.hooksPath=/dev/null`——不读用户 config，也不因缺 `user.name` 而失败。
- **无变更不造空 commit**：返回 `unchanged: true`（如实的状态，不是失败），快照列表长度不变。
- **选择性 restore**：`restoreCheckpoint({ path })` 只回那一个路径（opencode 那档），其余改动保留。
- **尊重用户 `.gitignore`**：`ls-files --exclude-standard`——被 git 忽略的文件不进快照（与用户直觉一致）。
- **不落事件日志**：影子仓库是**工作区产物**，不是会话领域态（它记录的是磁盘当时的样子，**不能从事件日志推出**）。
  故不新增 `SessionEvent`、不进 fold；引擎经**内部出口**（`@daluo/core/internal`）暴露，不进策展 SDK 契约。
  （**2026-10-23 起这条的边界改为「写不进、读可进」**，见文末演进「外部落点 + 机器可读列表」。）

## 本片范围（已落 / 未落）

**已落（第一片）**：引擎——`createCheckpoint` / `listCheckpoints` / `restoreCheckpoint` + **四条硬约束** +
自包含防护 + 体积上限 + 选择性 restore；判据 10 条（含校对补的 `paths: []` no-op）；变异 3 条。
（第二、三片见下。**三片齐 = 本条完成**。）

**第二片已落（2026-09-21）**：**变更前自动打点**——dispatch step 在 `executeCall` **之前**调
`checkpointBeforeMutation`（`workspace/mutation-checkpoint.ts`），这批要跑 `write_file`/`edit`/`multiedit`
就先把当前状态快照下来；`DALUO_SNAPSHOT=off` 可关；无 cwd / 关了 / 非文件类工具 → 静默 no-op。
顺带补齐 `env.cwd` 到 `tui.ts` / `server.ts`（此前不传 ⇒ 那两处会**静默不打点**）。

- **为什么是「变更之前」而不是「之后」**（想错会让整个功能没意义）：快照记录的是**那一时刻的磁盘**。
  打在之后，回退到它**撤销不了这次改动**（它本身就含改后内容）——而「改坏了要回退」正是本功能的全部意义。
  打在之前才有「撤销这一步」的语义；顺带还覆盖「工具写到一半失败」那种半成品。
  **判据就是钉这个**：★ 端到端跑一次真 `edit`，断言影子仓库里那个文件是**变更前**的内容。
- **落点为什么内联在 dispatch step**（不走插件/决策点）：先例是 `recordFileState`（同属 harness 内部行为，
  无第三方要拦它），内联一处比「新 entry + assembly 输入 + CLI 装配」三处小得多；且 `executeCall` 拿不到 cwd
  （它第一参是决策 Context），而 step 有 `ctx.workspace?.cwd`——这也决定了落点只能是 step。

**第三片已落（2026-09-21）**：**用户入口**——`daluo rewind`（CLI，`packages/cli/src/rewind.ts`）：
不带子命令或 `ls` = 列快照（短 hash + 时间 + label）；`to <hash>` = 整树回退；`to <hash> --path <p>` =
只回那一个路径。**不需要 LLM 凭证**（本地状态管理），与 `session`/`workspace` 同档，故在 `run.ts` 的
凭证引导之前分发。

- **子命令形状是被 CLI 解析器逼出来的**：`parseCliArgs` 把 `argv[0]` **原样**当 `command`
  （连 `--to` 也会被当成命令名）⇒ 选项必须落在子命令之后，`daluo rewind --to x` 这种写法**在本仓不存在**。
  故设计成 `rewind ls|to`（与 `session rename|fork` 同形）。
- **退出码分档有理由**：`2` = 用法/用户错误（没快照 / 缺 `<hash>` / `--path` 没跟 `to` / 不认识的子命令），
  `1` = 回退操作本身失败——**不把「hash 打错」与「环境坏了」都冒充成用法错误**（引擎只回 `ok:false + reason`，
  分不出来就别硬分），并给出下一步（`daluo rewind ls` 看一眼）。

**后续可做（不属本条必要部分）**：页面/轨迹里显示「这轮改了哪些文件、可回退」；`DALUO_SNAPSHOT=off`
的产品级开关（设置面板）。

## Testing Decisions

- 判据在 `core/test/workspace/snapshot.test.ts`（10 条），全部用**真 git + 真临时目录**：
  ★整树 restore 回内容 / ★选择性 restore 不连带 / **★不污染用户 .git**（在真仓库上比对
  `log`、`rev-parse --all`、`status --porcelain -uno`，并带阳性对照「我那次改动 git 确实看得见」）/
  ★自包含防护（`ls-tree` 里没有 `.daluo`）/ ★超限跳过且如实列出 / **★永不抛**（`PATH` 注入模拟无 git）/
  无变更不造空 commit / list 新→旧带 label 与时间 + 未建仓库 `ok:false` / `paths` 限定只快照指定路径 /
  **`paths: []` = 这批没有目标 → no-op，不退化成全树**。
  **断言口径的一处更正（如实记）**：「不污染用户 .git」原先用 `git log --oneline --all` 比对，全量跑时撞到
  `refs/notes/*` 里一条 `Notes added by 'git notes add'`（**本仓源码里没有任何 `git notes` 调用，来源未查明**）
  ⇒ `--all` 把**环境写的隐藏引用**也拉进来，断言太宽。现改为钉**我真正在意的性质**：`log --oneline`（HEAD 可达）
  + `rev-parse HEAD` + `for-each-ref refs/heads` 三项不变。
- 第二片判据 +5（`core/test/workspace/mutation-checkpoint.test.ts`）：开关口径（缺省开 / `off` 才关）/ 路径口径
  （write·edit 取 `path`、multiedit 取 `paths[]`、非文件类工具为空）/ 无 cwd·关了·非文件类 → no-op 且**不留痕** /
  **★ 端到端：真 `edit` 跑完后影子仓库里是「变更前」内容** / `DALUO_SNAPSHOT=off` 不打点但工具照常改文件。
  第二片变异：**M-A** 把打点从「变更前」挪到「变更后」（执行之后）⇒ **1 红**——正好是那条 ★ 语义判据；
  **M-B** 开关失效（`off` 也照打）⇒ **2 红**；**M-C** 去掉「无 cwd 不打点」守卫 ⇒ **2 红**。退出码均 1。
- 第三片判据 +7（`cli/test/rewind.test.ts`）：无快照 → **2** + 说清原因 / **★ 列表→整树回退（端到端走 CLI 面）** /
  **★ `--path` 只回那一个、别的改动保留** / 用法错误四种各 → **2** / hash 打错 → **1**（不冒充用法错误）。
  另有 usage 一致性判据（`rewind ls` / `rewind to <hash>`，且不出现解析器不支持的 `--to` 形态）与
  `to <hash> extra` → **2**（**不静默忽略多余位置参数**）。
  第三片变异：**M-A** 去掉「`--path` 必须跟 `to`」的用法门 ⇒ **1 红**；**M-B** 列表不显示 hash/label
  ⇒ **1 红**（★ 那条端到端——用户拿不到可回退的目标）。退出码均 1。
- 第一片变异（「规则必红过」）：**M-A** 去掉 `:(exclude).daluo` ⇒ **4 红**（影子仓库把自己吞了）；
  **M-B** 去掉体积上限 ⇒ **1 红**；**M-C** `runGit` 失败即抛 ⇒ **2 红**，但红法是**挂住 30s 超时**
  （promise 永不 settle）——据此加了回调体兜底，让「永不抛」成为结构性质。**如实记**：兜底之后
  M-C 不再能把这个实现弄红（它已被结构性免疫），这条变异的价值是**发现了挂住**，不是持续守门。

### 校对补记（2026-09-21）

全量校对抓到两处**行为级小洞**与一处 **usage 口径错误**（各补一条判据；三处变异退出码均 **1**）：

1. `createCheckpoint({ paths: [] })` 此前会退化成**全树快照**——`scope` 的 fallback 把「这批没有目标」
   误当成了「快照一切」。已改成 no-op（`{ ok:true, unchanged:true, files:0 }`），且**不建影子仓库**。
   变异：去掉该守卫 ⇒ 新判据红。
2. `daluo rewind to <hash> extra` 此前会**静默忽略**多余位置参数。已改成用法错误（exit **2**）并报出
   「多余的位置参数」。变异：去掉该守卫 ⇒ 新判据红。
3. `run.ts` 的总 usage 还写着旧形态 `daluo rewind [--to <hash>]`（与真实解析器/子命令不一致）⇒ 已改成
   `daluo rewind [ls|to <hash>]`，并补「总 usage 与真实子命令一致」的源一致性判据。变异：还原旧 usage ⇒ 新判据红。

### 第四片（2026-10-12）：并发不丢——“G3-13 第四条 per-key 串行”

**为什么补这一片**：前三条硬约束都有判据，第四条（参考实现 sirius `snapshot/index.ts:60` 的「per-key 串行」）
**只在文首当过一句参考提法**，实现与判据里都找不到。补前的实测（探针
`.scratch/g3-family-2026-10-12/probe-并发打点.ts`，6 并发、各 scoped 到自己的文件）：

```
并发 6 次：ok 1 / fail 5；串味 0 条    影子仓库里的快照条数 = 1
#0/#2..#5 失败原因：git init 失败：致命错误：无法拷贝 … shadow.git/info/exclude: File exists
```

**根因不是 `index.lock`**：是 `ensureShadowRepo` 的 `git init` 在**并发首次**时互相踩（后到的拷不进模板）。
而整条序列（init → `add` → `diff` → `commit` → `rev-parse`）没有任何互斥——就算 init 过了，
两条 `add` 也会撞 `index.lock`。**更糟的是**：`tool-dispatch.ts:567-571` 把
`checkpointBeforeMutation(...)` 的**返回值整个丢弃** ⇒ 这 5 次失败**完全无声**，用户以为能回退、其实回不去。

**落法**：

- **实现**：新模块 `packages/core/src/workspace/keyed-serial.ts` 的 `byKey(key, 任务)`（**进程内**按键串行）；
  `createCheckpoint` / `restoreCheckpoint` 改成薄入口，把原实现（`createCheckpointLocked` /
  `restoreCheckpointLocked`，body 一行未改）包进 `byKey(shadowGitDirOf(cwd), …)`。
- **为什么是排队而不是拒绝**：`session/writer-lock.ts` 那套「检测+拒绝」是给**会话级长事务**用的
  （等一轮结束不是一行代码该干的事）；快照是**毫秒级本地 git 操作** ⇒ 排队最不伤人（拒绝 = 丢快照，正是要修的病）。
- **为什么键是影子仓库路径**：争用面就在**一个影子仓库**内部，不同 workspace 各有各的 ⇒ 按它分键
  既不丢保护，也不让两个无关项目互相等。
- **`listCheckpoints` 不进锁**：只读 `git log`，不写 index；与 `commit` 撞上最多读到旧列表或一次
  `ok:false`（如实报出，不算丢东西）。
- **失败出声**：`checkpointBeforeMutation` 在 `ok:false` 时调 `sideChannelWarn`（旁路降级的**唯一出口**，
  `spec/side-channel-fail-safe.md`；前缀 `[side-channel]`），并支持注入 `warn` 供判据捕获。
  **`tool-dispatch.ts` 一个字未改**（它被 `docs/index.html` 按行号引用 ⇒ 绕路不走它）。

**边界（如实记）**：锁是**进程内**的（`Map` 在模块作用域）。跨进程并发打点（两个 daluo 进程指同一
workspace）不在射程——那条路由影子仓库自己的 `index.lock` 兜（退化成 `ok:false + reason`，且现在会出声）。

**判据**（第四片追加）：

- `core/test/workspace/keyed-serial.test.ts`（5 条，★4）：同 key 最大并发度恒为 1 且顺序 = 提交顺序 /
  不同 key 互不阻塞（甲挂着时乙照跑完）/ 前一个失败不阻断后一位且异常原样 / 返回值透明 /
  跑空即回收（`pendingKeys()` 归 0）。**这一格无先红**（新文件与新模块同生），红由变异证。
- `core/test/workspace/snapshot.test.ts` +2 条 ★：① 同一 workspace **8 并发**打点 ⇒ **全部成功**（一条都不丢）、
  **零串味**（第 i 次打点的 commit 里**有它自己的文件**、且**不含任何「排在它后面」的文件** —— 影子仓库的
  index 是**累积**的，`f_0..f_{i-1}` 出现在 `c_i` 里是正常的（那正是「文件时间线」）；「串味」指 `c_i` 被
  **后来的**任务污染）、影子仓库恰好 8 条且 label 两两不同；② **确定性**判据专门钉 `restoreCheckpoint` 也在
  同一把键上：直接**占住这把键**（键 = 影子仓库路径）——占着时**打点不许 commit**（`listCheckpoints` 仍只 1 条）、
  **回退不许把文件写回**（内容仍是改后值）；放开后两者都成、文件回到快照内容。**如实记（一处判据更正）**：②
  原来写成「并发『打点 + 回退』两侧都不失败」，首次验证时**变异 M5（`restoreCheckpoint` 不进锁）存活**
  —— 那种写法只在**真撞上** `index.lock` 时才红，靠不住 ⇒ 换成上面这条占住键 + 等一段 + 看副作用的确定性写法，
  M5 随即真红；**没有把判据改弱去迁就变异**，是补了缺的那一格。
- `core/test/workspace/mutation-checkpoint.test.ts` +1 条 ★：失败 ⇒ **恰一条** `[side-channel]` 出声；
  成功 ⇒ **不吵**（正控）。失败用「cwd 指向一个文件」造（`mkdir` 必 `ENOTDIR`）。
- **口径更正**：`三条硬约束` → `四条硬约束`（本片新增第 ④ 条），`snapshot.ts` 头注释与
  `snapshot.test.ts` 的概述行同步改。

### 第五片（2026-10-13）：**消息级回退**——快照记住它对应的会话位置（`G3-14`）

**上游条目**（`TODO.md:1411`，来源 `F§2H35`/`F§3#6`）：sirius `session/revert.ts` 的 **`revert` / `unrevert` / `cleanup`**
（消息级回滚）。对照七家之后，真缺口不是「回不到文件态」（第一片就有），而是**两条时间线各走各的、说不出一一对应**：

- 文件侧 `daluo rewind to <hash>` —— **hash 寻址**，用户说不出「哪条消息对应哪个 hash」；
- 对话侧 `daluo session fork --at <seq>` —— 只动对话，文件不动。

⇒ 用户要的「回到第 N 条消息」**没有任何一条命令能给**。本片把它补上，做法是**让快照记住自己对应会话的哪一刻**：

**决策 1：打点时把会话位置写进 label**（`#seq=<n>`，`workspace/snapshot.ts` 的 `checkpointLabelWithSeq` / `checkpointSeqOf`）。

- 位置 = **承载这批 tool-call 的 `message/assistant` 的 seq**（`tool-dispatch.ts` 里算一次，**同一个值两处用**：
  快照 label + 工具执行回执的「出处」——不重复查一遍）；
- `CheckpointInfo.seq` 由 label 解析；**旧快照没有后缀 ⇒ `undefined`**（零迁移：照读、照列，只是说不出位置）。
  `daluo rewind ls` 有位置就显示 `← 会话 seq N`，**没有就不编一个**。

**决策 2：`revertToMessage`（`session/revert.ts`）把两侧对齐**——规则一句话：

> 目标 `toSeq` 那一刻的文件状态 = **`seq > toSeq` 里「最早」的那条快照**的内容。

为什么是「之后最早」而不是「之前最近」：快照打在**变更之前**（第二片的取舍：打在之后 = 撤销不了这次改动），
所以「那批工具动手之前的磁盘」正是**会话走到那一刻时的磁盘**；而 `toSeq` 之前最近的那条快照，
反映的是**更早**的磁盘（可能早了一整轮）。**若 `toSeq` 之后一条快照都没有** ⇒ 没有文件类工具改过文件
⇒ 文件本就无需恢复 —— 返回 `fileRestoreSkipped` **如实说明**（不静默、也不假装恢复了）。

**决策 3：与上游的两处有意不同（都是本仓既有纪律推出来的）**

| 上游 | 本仓 | 理由 |
|---|---|---|
| `revert` **原地**回退（销毁后半段） | **把 `[1..toSeq]` 前缀 fork 成新会话**，源逐字节不动 | 真相是 append-only 事件日志（`spec/session-events.md`）——「已写事件永不改」不开第二个口子 |
| `unrevert` 反悔 | **不需要** | 没有东西被销毁：源会话原封不动，想回去继续用源就行（CLI 明说这一条） |
| `cleanup` 物理清理 | **不做** | 物理回收的通道是 compaction / reclaim（`spec/compaction.md`）——不在这里另开一条删历史的路 |

**决策 4：先校验、后副作用**（判据钉着）。`toSeq` 越界 / 不在回合边界上 ⇒ **一个字节都不动**：
不恢复文件、也不留半截新会话。用户错误不该以「世界被改了一半」收场。文件侧失败也不继续 fork（错误消息点明
「会话未分叉、文件保持原样」）。

**边界（如实记，防被当缺口）**：快照只覆盖**文件类工具**（闭集在 `mutation-checkpoint.ts`）。`bash` 命令、
手工编辑、别的进程改的文件**不在其中** —— 与 claude code / gemini 明写的同款边界（"rewind 覆盖不到 Bash 命令造成的改动"）。

**「重新提议原工具调用」（`G3-16` 的另一半，同片落地）**：快照记下的**会话位置**正好指向那条
`message/assistant`，于是 `revertToMessage` 能把「被撤销的那一步**原本要跑**的调用」回查出来
（`reproposed`：id / 工具名 / **原参数**），CLI 在回退输出里摆出来 —— 重跑 / 改参数 / 忽略 三个选项这才对用户真实存在
（契约细节与「本仓不自己执行工具」的理由见 `spec/session-lifecycle.md` 演进「把没跑完的调用摆到人类面前」）。

**判据**（`core/test/session/revert-message.test.ts` 9 条 + `cli/test/session.test.ts` 3 条 + `cli/test/rewind.test.ts` 1 条）：
真 runner + 真影子 git + 真会话日志，钉住「快照记位置 / 零迁移 / 文件回到那一刻 / 对话分叉成前缀 / 源逐字节未变 /
取**最早**后继快照（有多条时）/ 无后继 ⇒ 文件不动且如实说明 / 回合中间与越界 ⇒ 拒且文件未动 / CLI 三类用法错 ⇒ 42」。

**变异（真跑，四条全红）**：**M1** 后继取「最新」而非「最早」⇒ **1 红**（为此补了「多条后继」那一格——首版只造了单条后继，
M1 当场存活）；**M2** 打点不写会话位置 ⇒ **5 红**；**M3** 跳过回合边界校验 ⇒ **1 红**（为此把该格改成「有更晚快照」的夹具，
首版因候选快照恰好没有后继而不敏感）；**M4** `tool-dispatch` 不把 seq 传给打点 ⇒ **4 红**。
**两处判据都是被变异逼出来的**（不是把判据改弱去迁就变异）。

### 第六片（2026-10-13）：**代价可见**（`G3-17` 第三格）

**上游那句话是文档提示**（cline）：*超大仓库中 checkpoint 可能占用可观存储并拖慢编辑*。本仓此前
**一点可见面都没有** —— 用户既看不到影子仓库多大、也不知道 `DALUO_SNAPSHOT=off` 能关；
本仓的取舍是**把信息摆到用户真会看的两个地方**，而不是每次打点都刷一行（那只会变成噪音）：

- **`snapshotCost({cwd})`**（`workspace/snapshot.ts`）：**现算**两个数 —— 快照条数
  （`git rev-list --count HEAD`）与影子仓库字节数（目录递归求和）。**永不抛**（与引擎同一条纪律），
  还没有提交时 `ok:false` + `reason`（**不假装「0 条所以没代价」**）。
- **`daluo rewind ls` 尾部两行**：`影子仓库：N 个快照 / X MB（.daluo/snapshots/shadow.git）` +
  「大仓里 agent 每改一次文件都会打点：占磁盘、也可能拖慢；不要就把 `DALUO_SNAPSHOT` 设成 off」。
- **`daluo rewind` usage 也写清代价**（不只在 spec 里）。

**为什么不做成「每次打点都提示」**：打点是**每批文件类工具**都发生的（一个回合可能好几次）——
每条都提示就是刷屏，而且**首次提示需要进程内一次性标记**，那要按 `G3-36` 登记进程内状态（为一个提示
不值得）。代价的可见面 = 两条只读命令 + usage 文案，读者是**正要看快照的人**。

**判据**：`core/test/workspace/snapshot.test.ts` +2（没打点 ⇒ `ok:false`/0/有理由；打过点 ⇒ 条数与字节都
量得出来，且随文件内容增长）；`cli/test/rewind.test.ts` +1（`ls` 输出含条数/体积/关停出口，usage 含「代价」）。
**变异（真跑，三条全红）**：**M1** 条数恒 0 ⇒ **1 红**；**M2** 字节恒 0 ⇒ **1 红**；**M3** 删掉关停出口那一行 ⇒ **1 红**。

## 演进：回退计划的**事先可查**（2026-10-14，`G3-44`）

**缺口**：消息级回退已经能做（`G3-14`），但用户**只能按下去才知道**能不能回 —— 越界、落在回合中间、
影子快照不可用，全都是**抛错**。上游把「能不能回 / 走哪条路」做成**闭集**先给调用方看
（`RewindTargetStatus` / `RewindStrategy`），本仓此前没有这一面。

**落法**：`session/revert.ts` 加两个**只读**函数（`revertToMessage` 一字未动，两者共用同一份
「边界 + 快照对齐」语义 —— 计划说会怎样，真回退就怎样）：

- `planRevert({ sourceFile, toSeq, cwd })` → 一条计划；
- `planRevertAnchors({ sourceFile, cwd })` → 逐条 seq 的计划（可回退锚点 + 为什么不是）。

**两个闭集（本仓口径）**：

| 字段 | 值 | 判据 |
|---|---|---|
| `status` | `boundary` / `mid-turn` / `out-of-range` | 与 `fork` 的门同源（`selfContainedBoundaries`）——**不另写一套边界算法** |
| `strategy`（文件侧） | `restore-to-checkpoint` / `no-file-change` / `shadow-unavailable` | 与 `revertToMessage` 的文件侧分支逐条对应（同一条快照挑选规则 `最早的后继快照`） |

**与上游闭集的对照（如实记）**：上游有 `covered_by_compact`（历史被压缩覆盖 ⇒ 回不去）这一态 —— 本仓
**不可达**：真相是 append-only、回退 = 前缀 fork，压缩只影响**投影**、不改历史。所以本仓三态里没有它。

**边界**：计划**永不抛**（不可回也是一种结果 —— 那正是要查的东西）；`mid-turn` 会附**最近的两个合法锚点**
（直接改 `--to` 就能用）；`shadow-unavailable` 与 `no-file-change` 分开报（一个是「影子仓库不可用」，
一个是「压根没有文件类工具改过」——用户的下一步动作不同）。

**消费方**：`daluo session revert <日志> [--to <seq>] --plan`（**只读**：不造新会话、不动文件；不给 `--to`
就列全部合法锚点）。Web 侧若要接，读的是**同一份** core 数据（不另算）。

**判据**：core 4 条（合法锚点 + 快照 / 越界与 mid-turn 是**状态**而不是抛错 / 影子不可用如实报 /
**只读**：查计划前后目录清单逐字相同）+ CLI 2 条（`--plan` 列锚点且**不造文件、不动工作区**；
`--plan` 也守用法错 ⇒ 42）。**变异 2/2 真红**（越界改成抛错 ⇒ 1 红；影子不可用错报成
`restore-to-checkpoint` ⇒ 1 红）。

---

### `G5-43` 工作区快照 / 确认 / 回滚三态（看标记文件而非结果文件是否存在）——**形态不同**（2026-10-14 第 116 批）

上游那三态是**轻量**形态：只在工作区里放**标记文件**，靠「标记在不在」判断某一步有没有产出。本仓要的是
**内容可回**：影子 git 快照（打点 → 改文件 → 整树或选择性 restore；判据 14 条）+ 快照与会话位置的绑定
（`revertToMessage`：文件与对话一起回到那条消息），再用**完成门/证据门**判「这一步算不算交付」。
「标记文件」表达不了「回哪一版」，所以不换。
**触发条件**：真出现「只需要知道某步有没有产出」的轻量场景 ⇒ 那时加一个**只读的存在性报告**（如实告知），
而不是把快照机制换掉。

---

## 演进：外部落点 + 机器可读列表（2026-10-23，GitHub issue #8）

**issue 原文三处缺口**：①宿主拿不到「能回到哪」的机器可读数据；②影子仓库只落
`<workspace>/.daluo/`，大仓/小盘的机器没法挪；③快照不说「这次改了哪些文件」。

| 项 | 处置 | 口径 |
|---|---|---|
| `rewind ls --json` | **采纳** | 单行 JSON；`ok` / `dir` / `total` / `snapshots[]` |
| 策展面导出 `listCheckpoints` / `snapshotCost` | **部分采纳：只给读** | 写路径（`createCheckpoint` / `restoreCheckpoint`）**仍只在 internal** |
| `--snapshot-dir` | **带两条隔离规则才采纳** | 按 workspace 分子目录 + **只读进程 env、不读项目 `.env`** |
| 落 `snapshot/taken` 事件 | **缓** | 见文末「不做的理由」 |

### 决策 1：`--snapshot-dir` 必须按 workspace 分子目录

一个 `shadow.git` 有**共享的** index / HEAD / refs。两个 workspace 共用一个目录时，`git add` 在一处、
`commit` 在另一处 ⇒ 串味是必然的（不是并发才有的概率问题）。故外部落点的形状是
`<root>/<workspace 名>-<绝对路径 sha1 前 8>/shadow.git`：
- 项目**名**让人看得懂（`basename`，非 `\w.-` 字符折成 `-`）；
- **路径 hash** 防同名撞车（`~/a/proj` 与 `~/b/proj` 是两个仓库）；
- 相对路径按 **cwd** 解析（用户给 `--snapshot-dir snap` 时想的是「这个项目下面」，不是「进程目录下面」）。

### 决策 2：只读**进程环境**，不读项目 `.env`

落点是**写盘位置**。项目 `.env` 是**仓库内容**——克隆一个不信任的仓库就能让快照写进 `~/.ssh` 之类的地方，
这是把「读一个仓库」变成「写你的家目录」。故 `resolveSnapshotDir` 只吃传入的 env（缺省 `process.env`），
**不加载**项目 `.env`；CLI 的 `--snapshot-dir` 也只是把值塞进这一次调用的 env（**唯一通道**，不新增平行的参数面——
两条路会漂移：`rewind ls` 看一个目录、自动打点写另一个）。
既有约定「项目 `.env` 可设 `DALUO_PROFILE` 等配置」不受影响：那些是**读行为**开关，不是写盘落点。

### 决策 3：策展面「读进、写不进」

原决策写着「不进策展 SDK 契约」，指的是**整族**。issue 的需求（宿主面板列快照）只要读，于是那条边界细化：
- **读**（`listCheckpoints` / `snapshotCost` + `CheckpointInfo` / `SnapshotCost` 类型）进 `index.ts`——
  宿主做「回到哪个快照」必须能读，否则只能 import internal（无兼容承诺）或自己跑 git；
- **写**（`createCheckpoint` / `restoreCheckpoint`）留在 internal：摆上契约会诱使嵌入方自己打点，
  与「改文件之前自动打点」的**单点真相**打架（同一件事两份实现，迟早不一致）。

### JSON 的形状与口径（`rewind ls --json`）

```
{"ok":true,"dir":"/…/shadow.git","total":{"checkpoints":12,"bytes":20480},
 "snapshots":[{"hash":"<40 位>","at":"2026-10-23T…","label":"before: edit a.txt","seq":7,"files":2}]}
```

- **单行**：消费方 `readline` 一次就 parse；`ok:false`（无快照）时也是单行
  `{ok:false, reason, dir, snapshots: []}`，**不往 stderr 混人话**（两路输出会让消费方必须拼）。
- **退出码与文本档一致**：有快照 `0`；无快照 `42`（`EXIT.input`）；回退失败 `1`。
- **`total` 与 `snapshots` 是两口径**：`total.checkpoints` 是影子仓库里的**全部**提交数，
  `snapshots` 是这一页（≤50 条，新 → 旧）。**不合并**成一个数——页大小与总量混在一起就没人能用。
- **`label` 是剥掉 `#seq=` 后缀的干净标签**（`checkpointLabelOf`），位置单独在 `seq`；
  剥与解是**同一个锚**（`checkpointLabelOf` / `checkpointSeqOf` 都认「至少一个空白 + `#seq=<n>` 结尾」）
  ——不共用锚会出现「解得出位置、后缀却抹不掉」的半修状态（第二片那个 `'cp1 '` 尾随空格就是这么冒出来的）。
- **`files` = 相对上一个快照的改动文件数**（`git log --numstat` 的行数；二进制也算一行；根快照是全部入树文件）。
  只在 `--json` 这档算——人读的列表不需要它；**不开就不写这个键**（少给 ≠ 猜 `0`）。

### 判据与变异

core 6 条（外部落点真打点且项目里不建 `.daluo` / 同名两 workspace 互不串味 / 相对路径按 cwd /
阴性对照：不设变量仍落 `.daluo/snapshots/shadow.git` / 项目 `.env` 里的 `DALUO_SNAPSHOT_DIR` **不生效** /
`dir` 回当前生效落点 + `withFiles` 数改动文件数、不开就不写键）+ CLI 6 条（JSON 形状与两字段 /
无快照单行 + 42 + stderr 干净 / `to --json` 是用法错 / `--snapshot-dir` 看与回同一落点 / 缺值 42 /
usage 列出两选项）+ 1 条 label 同锚。

**变异 6/6 真红**（脚本 `assert 旧串 in 源码` 防假变异，每次跑完恢复并复跑全绿）：
①`影子目录` 忽略外部落点 ⇒ core 与 CLI 各 1 红；②workspace 键丢掉路径 hash ⇒ 串味那 1 红；
③相对路径改按 `process.cwd()` ⇒ 那 1 红（并在仓库根漏下 `snap-root/`，反向证明变异真生效）；
④`files` 恒 0 ⇒ JSON 的 2 与 1 断言红；⑤`checkpointLabelOf` 用半开锚 ⇒ label 同锚 + JSON 各 1 红；
⑥JSON 档也往 stderr 写一句 ⇒「stderr 干净」那 1 红。

### 不做的理由

- **`snapshot/taken` 事件**（issue 第 4 点）：缓。理由：事件日志是**会话**真相，快照是**工作区**产物
  （本节开头的决策），打点频率 = 每次文件类工具调用前，落事件会让日志体积翻倍；而「这次打点了没」
  现在由 `rewind ls` 与 JSON 面回答得更好。真出现「实时订阅打点」的消费方（面板要边跑边画）再说，
  那时也要先想清楚**节流**（不然一千次编辑就是一千条事件）。

## 演进：自动打点碰上的两个真失败（2026-11-04，模块 12 回合文件改动卡）

做「回合文件改动卡」时，快照引擎不再只被单测喂**已存在、根目录**的文件——真实工具调用会给出
「绝对路径 / 点目录路径 / 还没创建的新文件」，于是两个原本静默或只在真机出现的问题变成必现：

1. **`paths` 里有还不存在的文件**（`write_file` 新建时打点在写之前）⇒
   `git add -A -- <不存在且未跟踪>` 整体报 `fatal: pathspec ... did not match any files`，
   `createCheckpoint` 返回 `ok:false`：这一轮**连 before 快照都没有**（回合卡缺卡、`rewind` 少一格）。
   修法：先把 `paths` 归一成 workspace 相对路径（工具可能给绝对路径），再过滤——
   已跟踪的保留（工作区已删要如实记录删除）、不存在且未跟踪的不进 add 范围（没内容可快照）。
   判据：`snapshot-diff.test.ts`「paths 里有『还不存在』的新文件」——去掉过滤即红（`ok:false`）。
2. **pathspec `:(exclude).daluo` + 点目录 + 新影子仓库**：`git add -A -- .scratch/x.md ':(exclude).daluo'`
   **静默什么都不加**（`exit 0`、index 不生成）；同样的根目录文件则直接报 `paths are ignored: .daluo`。
   于是新 workspace 的首个自动打点可能整批不落盘。修法：`ensureShadowRepo` 在影子仓库写
   `info/exclude`（`.daluo/`），`git add` 不再带 `:(exclude).daluo` —— 与路径形状、HEAD 有无都无关；
   `diffSnapshots` 的工作区档同理。判据：`snapshot-diff.test.ts`「点目录里的文件（首个快照）」——
   去掉 `info/exclude` 并把 exclude magic 加回 add 即红（`unchanged:true`）。

两处都按「闸必红过」留了变异记录（见引入模块 12 的 commit message）。注意：`git diff --cached`
在**无 HEAD** 时并不为空（实测：先 `git add -A -- a.txt` 再 `git diff --cached --name-only` 回 `a.txt`），
所以不要为「首个快照」另加 HEAD 兜底——真正的坑是上面第 2 条。
