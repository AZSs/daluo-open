# workspace-rewind.md 的演进记录（2026-11 从 `spec/workspace-rewind.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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

1. **`paths` 里有还不存在的文件**（`write` 新建时打点在写之前）⇒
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

## 演进：symlink 别名让「界内文件」被静默剔除（2026-11-16，issue #37）

**真机现场**：macOS 上 `mkdtemp()` 给的是 `/var/folders/…`，而 `process.cwd()` 给的是
`/private/var/folders/…`（`/var` 是符号链接）。工具入参的绝对路径若是逻辑写法，`createCheckpoint`
里那句字符串 `relative(cwd, p)` 会算出 `../../../var/folders/…`，于是**界内文件被当成界外静默剔除**：
文件照常被改，`rewind` 里却没有可回退点——「用户以为能回退，其实回不去」的静默失败。

**修法**：路径归一提到**第一次 git 调用之前**（`canonicalizePath`，`bash-escape.ts` 的单一来源——
realpath 存在的部分 + 拼回不存在的尾段），交给 git 的一律是 workspace 相对路径（git 自己把 work-tree
解析到物理路径，两种写法都对得上）。顺带修掉第二个错法：改前界外路径会先被
`git ls-files -- /abs/path` 以 `fatal: … is outside repository` 拒掉，用户只看到一句 git 原文、
连「工作区之外」这条诊断都走不到；现在**界外一律 fail loud**（`ok:false` + 「输入路径在工作区之外」），
由 `mutation-checkpoint` 的 `sideChannelWarn` 如实告知。

判据（`snapshot-diff.test.ts`，12 条）：自造 symlink（`symlink(物理, 逻辑)`），覆盖
①cwd 物理 + path 逻辑 ②cwd 逻辑 + path 物理 ③`/etc/hosts` 必须 `ok:false` 且 reason 含「工作区之外」
④`restoreCheckpoint({cwd: 物理, …})` 之后内容真的回到旧值。变异两处（路径侧不归一 / cwd 侧不归一）
各自真红 4 条。

边界（如实记）：`canonicalizePath` 在 `bash-escape.ts` 里，名字带 `Path` 是因为 `internal.ts` 是
`export *`，而 `repeat-reminder.ts` 已有一个语义完全不同的 `canonicalize`（参数 key-sort 后 stringify）——
同名会让整包类型检查报 TS2308。

## 演进：**没有快照**是正常空态，不是故障（2026-11-16，issue #38）

`listCheckpoints` / `snapshotCost` 改前在两种**正常**情形下都返回 `ok:false`，reason 是 git 的 stderr
原文（中文环境里是「致命错误：不是 Git 仓库」）——新用户第一次 `daluo rewind` 就以为 rewind 坏了。
两种情形：①影子仓库还没建（从未产生过快照）；②建了但还没有首个提交。

**修法**：探测**不看 git 的文案**（随 locale 变，正是本仓反复吃亏的地方），只看三件结构事实
（`影子仓库空态`）：目录不存在 ⇒ 正常空态；目录在但 `rev-parse --git-dir` 失败 ⇒ 真故障；
仓库在但 `rev-parse --verify HEAD` 失败 ⇒ 还没有提交（正常空态）。正常空态返回
`ok:true + checkpoints: []`（「读得出来，只是 0 条」），真故障仍 `ok:false + reason`。

**消费方要跟着改**（这是这条演进最容易漏的一半）：`ok:true` 而表为空 ⇒ 对「算不算得出改动 / 能不能回文件」
来说**等价于不可用**（没有 before 基线），但**原因与文案必须分开**：

- `server/src/turn-changes.ts`：空表 ⇒ `ok:false` + 「还没有任何快照（这个项目还没打过点）」；
  改前会落进「快照里没有会话位置（旧快照/手工打点）」那条分支并返回 `ok:true`——**原因说错了**。
- `core/src/session/revert.ts`（两处）：空表 ⇒ `shadow-unavailable`，detail 说「还没有任何快照」
  而不是「这一条之后没有工具改过文件」——后者在从没打过点时是**假话**。
- `cli/src/rewind.ts`：空表 ⇒ 打印「（还没有快照）」+ exit 0；`ok:false` 才是真故障（exit 2）。
> 2026-12-11 更正：用法/用户错误实际走 `EXIT.input` = **42**（见 `spec/workspace-rewind.md` 当前契约）；上面 exit 2 是当时记录。

判据：`snapshot.test.ts` 两条既有用例**跟着契约改**（空态 `ok:true` + 0 条 + 0 字节 + **没有** reason），
并新增一条**阳性前提**用例（影子目录真的存在但不是 git 仓库 ⇒ `ok:false` + reason）——只断言空态那条，
「把探测写成恒 `empty:true`」也会绿；`revert-plan.test.ts` 与 `turn-changes.test.ts` 的既有用例继续钉
「没有快照 ⇒ 文件不动 + 如实说原因」。
