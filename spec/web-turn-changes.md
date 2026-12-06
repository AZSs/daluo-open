# 回合文件改动卡（Codex 式）与「撤销这一轮」

> 模块 12（`spec/web-ui.md`）；用户 2026-11-04 定稿四答：**「按服务端算，只允许最后一轮，
> 放回合末尾，默认展开」**。原型 `packages/web/prototype/module12-file-changes.html`（5 卡）。

## 问题（用户原话）

会话流里只有**逐条工具行**（写入 / 编辑），想知道「这一轮到底改了哪些文件、加了多少行」得点开一条条数。
Codex 会在回合末尾给**一张聚合卡**：「已编辑 N 个文件 +X −Y」 ⇒ 用户问「为什么这里不展示文件有修改的文件呢，
类似 codex」。

## 决策（用户定稿，逐条对应）

| 问题 | 定稿 | 落地 |
|---|---|---|
| ①统计口径 | **按服务端算** | +/− 来自**影子快照的真 diff**（`git diff --numstat`），不是把 edit 输入的行数加起来——`write` 覆盖已有文件、`multiedit`、bash 里重定向都不在输入里 |
| ②撤销范围 | **只允许最后一轮** | 服务端与页面**都**按「这一轮是不是会话最后一轮」判；不是最后一轮 ⇒ 按钮不出现，直调 API ⇒ 409 |
| ③位置 | **回合末尾** | 与「✓ 已完成」同一落点（`回合收尾` 判据），不是每个工具一条 |
| ④默认展开 / 被拒写入 | **默认展开**；被拒写入**不并进 +/−**、底部单独一句如实注 | 卡默认 `open`（逐文件可见，可点标题栏收起）；`另有 N 个写入被拒绝（权限 / Guardian），未计入上面的增删` |

## 服务端口径（`packages/server/src/turn-changes.ts`）

**为什么不能客户端算**：`edit` 的 `old_string/new_string` 能数行，但 `write` 覆盖已有文件时算不出删行，
`multiedit` 与 bash 重定向更算不出。**真源 = 影子仓库**（`workspace/snapshot.ts`）：自动打点的 label 带
`#seq=<n>`（承载该批工具调用的 assistant 消息 seq），于是「这一轮从哪到哪」可以直接用 seq 对齐，
不需要另存一份真相（原则 1：日志之外不存真相；快照是文件时间线，不是会话真相）。

**一轮的边界**：

- `key` = 发起这一轮的用户消息 seq（会话开头没有用户消息的那一轮 = 0），与 `/thread` 投影的回合对齐；
- 助手 seq 区间 `[首个, 最后]`；`before` = 区间内**最早**的带 seq 快照；`after` = 全程**第一条** seq 更大的快照；
- 最后一轮没有 `after` ⇒ diff 到**当前工作区**（用临时 `GIT_INDEX_FILE` 把未跟踪的新文件也算进来，
  **不动影子仓库自己的 index**）；
- **基线优先用轮起点**（`#turn=`，见「演进：按轮起点对齐」一节）：有轮起点 ⇒ 整段**全量 diff**，
  bash / 子代理写的文件也算；没有（旧会话、或这一轮没跑到工具的批）⇒ 退回旧口径：只看这一轮成功改过
  文件的工具调用涉及的路径（`write`/`edit`/`multiedit` 的 `path`/`paths`），bash 重定向**不算**；
  两种口径都：工作区外路径丢弃、`.daluo/` 内部产物不算（不是用户文件）、被 `.gitignore` 忽略且不在任何
  快照里的文件不算（撤不回去，不编数字）；
- 被拒绝 / 失败的写文件工具调用只**计数**（`denied`），不并进 +/−；本轮没有任何净改动且无被拒 ⇒ 卡不出现。

## API

`GET /turn-changes?session=<会话文件名>`（auth: any；不是会话真相，是文件时间线派生）

```json
{
  "ok": true,
  "lastKey": 20,
  "checkpointCount": 25,
  "turns": [
    {
      "key": 1,
      "files": [
        { "path": "spec/a.md", "added": 77, "removed": 0, "status": "M" },
        { "path": "new.md", "added": 3, "removed": 0, "status": "A" },
        { "path": "old.md", "added": 0, "removed": 4, "status": "D" }
      ],
      "added": 80,
      "removed": 4,
      "denied": 3,
      "undoable": false
    }
  ]
}
```

- `ok:false + reason` = 快照不可用（`DALUO_SNAPSHOT=off` / git 不可用 / 工作区没有带 seq 的快照）：
  **页面不画卡**，不报 0 改动；
- `status`：A 新增 / M 修改 / D 删除（`--no-renames`：重命名拆成 A+D）；二进制 `added/removed=0` 且
  `binary:true`（行数不可数就标「二进制」，不假装 0 行有改动）；
- `undoable` = `key === lastKey && files.length > 0`（服务端在撤销时**再校验一次**，不只信这个字段）。

`POST /turn-undo {session, key}`（auth: any）

- 200 `{ok:true, restored:[...], removed:[...]}`：`status !== 'A'` 的文件用 `restoreCheckpoint`（before 快照，
  按 path 选择性回退）；`status === 'A'` 的文件**真删掉**（before 里没有它，checkout 恢复不了/删不掉）；
- 409：`code:"busy"` 会话还在跑（撤销会覆盖正在写的文件）/ `code:"conflict"` 不是最后一轮、没有可撤的改动、
  没有 before 快照；`error` 人话原样带到卡上；
- 撤销**不写会话日志**（一条事件都不追加）：卡是投影的呈现；撤销后的「已撤销」态只在本页保留（刷新后该轮
  diff 已为空，卡不再出现）——这是如实边界，不伪造「撤销记录」进日志。

## 保护语义（确认条必须说清三件事）

1. **撤哪些文件**：本轮净改动的 N 个文件（卡上和确认条里同一个 N）；
2. **回到哪个时刻**：本轮**开始前**的快照（`before`），不是「反向再改一遍」——失败原因原样报；
3. **跨回合会怎样**：只允许最后一轮，所以不存在「把后面回合的改动也退掉」；但撤完之后**用户自己**再改同名文件
   仍会覆盖回快照内容（确认条原话：「之后若这些文件又被改过，也会退回那个快照的内容；对话记录不受影响」）。

## 演进：按轮起点对齐（2026-12-04，用户截图追问「为什么这里不展示修改的文件」）

**症状**（用户原话 + 两张截图）：daluo 暗色界面一次审计会话跑完，回合末尾只有「✓ 已完成」，
**没有任何文件改动卡**；而参考界面同一位置有「已编辑 6 个文件 `+35 −6`」。核实结果：

- 那次会话（`.daluo/sessions/s-1796349378877.jsonl`，830 KB）**74 次 `tool/intent`、零次
  `write`/`edit`/`multiedit`**——报告全是 18 个 `subagent` 与几十条 `bash` 写出来的；
- 该工程也没有 `.daluo/snapshots/`（自动打点只认文件类工具，所以一次都没打）⇒ `listCheckpoints` 返回 0
  ⇒ 服务端 `ok:false` ⇒ 页面静默不画卡。

**根因不是「没做这个卡」（`v0.6.0` 就有），是口径**：旧口径把「这一轮改了什么」等价成
「父会话文件类工具的入参路径」。这对 bash / 子代理写的文件**结构性失效**——它们压根不出现在任何工具入参里，
而「谁的入参」这件事本来就不该是改动归属的依据。

**新口径（本节的决策）**：改动归属从「工具的路径归因」改成「**回合时间窗内的真实文件时间线**」。
为此新增一种快照点：

| | `#seq=<assistant seq>`（旧） | `#turn=<user seq>`（新） |
|---|---|---|
| 何时打 | 这一批有文件类工具时，**变更前** | 这一轮**第一次**跑工具时（含 bash / 子代理派发批），**全部工具之前** |
| 范围 | 那批工具的 `paths` | **全树**（`allowEmpty`：树没变也落一格） |
| 用途 | 消息级回退（`session/revert.ts`）、旧口径 diff 基线 | 回合改动卡的基线（服务端按 `turn` 对齐） |
| 去重 | 每批一次 | 每 `会话#轮` 一次（进程内记录；漏记只多一条点，服务端取**最早**那条） |

实现落点：`workspace/snapshot.ts`（`checkpointLabelWithTurn`/`checkpointTurnOf`/`CheckpointInfo.turn`/
`createCheckpoint({turn, allowEmpty})`）、`workspace/mutation-checkpoint.ts`（`checkpointTurnStart`）、
`agent/tool-dispatch.ts`（每批在 `checkpointBeforeMutation` 之前调一次，`本轮key` = 本批之前最近的用户消息 seq）、
`server/turn-changes.ts`（有轮起点 ⇒ 全量 diff；窗口下界 = **本会话**下一个轮起点，无则到当前工作区）。

**两个影子仓（`SnapshotStore`）**：轮起点是**全树**快照，它与 `#seq=` 的点**不放在同一个仓**里——
`mutation`（`.daluo/snapshots/shadow.git`，回退链路的 `#seq=`）与 `turn`（`shadow-turn.git`，本卡的 `#turn=`）。
理由是可复现的：提交的树是**整棵**的，而回退的恢复是整树 `git checkout <hash> -- .`；混在一个仓里，
回退会在恢复文件的同时把**全树快照收录的所有路径**写回去。实测（2026-12-04）`packages/core/test/session/`
两条判据当场红：会话日志就躺在 cwd 里、被全树快照收录，回退一次把它从 46379 字节截断回 20592 字节
（`revert-plan.test.ts`「回退不许改源日志一个字节」）。隔离之后回退链路看到的仓库与 `v0.6.0` 逐字节相同
（`revert-plan` 5/5 + `revert-message` 10/10 已复跑），卡片读自己那一份；撤销也按 `before库` 回同一个仓。

**为什么不复用 `#seq=`**：两者的锚是两条不同的消息（assistant / user）。混用一个后缀就得靠 label 文本猜语义，
而 `session/revert.ts` 按 `seq` 过滤——轮起点冒充 `seq` 会让「没改文件的一轮」被判成「有快照的改动轮」。
两个后缀互不包含，`checkpointLabelOf` 剥到不动为止（两者同时存在也能剥干净）。

**代价（有意接受，与「最后一轮」口径同源）**：窗口内**不是这一轮的工具**造成的改动（用户在编辑器里改了、
别的会话/进程改了）也会算进这一轮的 +/−。旧口径能挡住这种漂移，代价是 bash / 子代理的改动**永远**不进卡
（更常见的场景）。两害相权：宁可多算（用户能看见 diff 自己判断），不可少算到「明明改了却说没改」。

**兼容**：旧会话 / 手工打点没有 `#turn=` ⇒ 逐轮退回旧口径，行为与 `v0.6.0` 逐字相同（有判据钉住）。
每轮一次全树点已实测可接受：空改动 ~85ms，首次建影子仓索引才付一次全量（~2.7s / 2900 文件）。

## 演进：点一行就在右栏打开它（2026-12-06，决策 96）

**症状**（用户截图）：一整屏 `.scratch/*.png` 的「二进制」行，全是死的——想知道某一行到底改成了什么样，
只能点卡头的「查看变更 ↗」进右栏 `变更` 页签，再自己在一长串文件里找同一行；明明是文件列表，却点不动。
同一个 dock 早就有一条「打开某个文件」的通道（工具卡「看文件」/ 交付物行，`onOpenFile(path, line)` ⇒
App 开 dock 并切到「文件」页签），这张卡没接。

**根因**：行是纯展示的 `div`，`TurnChangesCard` 根本没接收 `onOpenFile`；而卡脚那句还写着「点「查看变更」」
——把「看文件」和「看这一轮的整轮 diff」两件事混在了同一个入口上。

**改法**：`Thread` 把 `onOpenFile` 传给卡；行在拿到通道时渲染成 `<button type="button">`（键盘 Enter/Space
也能开，`:focus-visible` 有描边），`title` 写「在右栏打开 <path>」。规则抽成纯函数
`点文件要打开什么(file)`（`turnChangesText.ts`）：**只要有路径就给**，行号恒 1（改动行不是文件行号，
猜一个只会滚错地方）；**二进制照给**——右栏预览自己对二进制有真分支（图片走 `/file/raw` 真渲染，其它如实写
「不内嵌、不当文本读」并给「用系统应用打开 / Finder 显示 / 复制路径」），在这里替用户判「没什么可看」
只会让截图里的 `.png` 点不开。没给通道时行仍是 `div`（不假装可点）。卡脚改成
「点任意一行 → 右栏打开这个文件；要整轮的 diff 点「查看变更」」。

**判据**：`packages/web/test/turnChangesOpen.test.ts` 3/3——纯规则（文本/二进制都返回、空路径 `null`）、
每行都是 `button.edit-row` 且 `title` 带路径、**没通道时不许出现 `button.edit-row`**；变异「`.png` 不给开」
⇒ ①真红，变异「无通道也渲染 button」⇒ ③真红。

**边界（如实记）**：本轮只做了渲染与规则的判据，**没有**在真机上点一次验证 dock 里真的打开了——通道本身
（App 侧 `setDockOpen` + `openFileSignal`）是工具卡「看文件」一直在用的同一条，复用的是既有实现；
`line` 恒为 1 意味着跳过去只看文件开头（不做「滚到改动处」——那要先从 diff 里算行号，本卡没有这份数据）。

## 边界（如实记）

1. **bash / 外部编辑**：有轮起点 ⇒ **算**（全量 diff，这是本节的修法）；没有轮起点（旧会话、这一轮没跑到工具）
   ⇒ 只算这一轮工具改过的路径。无论哪种，**被 `.gitignore` 忽略的新文件**都不进统计；
2. **最后一轮 = 查询时刻的工作区**：同一路径在回合结束**之后**又被改过（别的会话/用户），那部分会算进这一轮
   的 +/−；回合刚结束时取到的就是终值（页面在不忙时才取）。更早的回合用「下一轮**轮起点**」收口；
3. **旧会话 / 手工打点**：既没有 `#seq=` 也没有 `#turn=` 的快照无法定位到回合 ⇒ 那一轮不显示卡
   （`checkpointCount` 给页面解释用）；
4. **被 `.gitignore` 忽略的新文件**既不进快照也不进统计（快照引擎 `--exclude-standard` 同口径）；
5. **撤销态不持久**：本页保留「已撤销」卡（审计事实：确实改过又撤了），刷新后该轮 diff 为空 ⇒ 卡消失；
   不往事件日志里写「撤销」事件（原则 1：卡不是会话真相）；
6. **不做 per-file 撤销**（CLI `daluo rewind to <hash> --path <p>` 有；页面本轮只做「撤整轮」）。

## 快照引擎的同批修复（`spec/workspace-rewind.md` 演进节）

本卡把两个原本被掩住的真问题暴露成必现，同 commit 修掉（详见该 spec 演进节）：

1. `write` 新建文件时打点在写之前，`paths` 里有**还不存在**的路径 ⇒ 整批 `git add` 报
   `pathspec did not match`、这一轮连 before 快照都没有；做法：这类路径不进 add 范围（已跟踪但工作区已删的
   保留，要如实记删除）；
2. pathspec 带 `:(exclude).daluo` 时，**点目录里的文件**（`.scratch/x.md`）+ 新影子仓库（无 HEAD）会让
   `git add` **静默什么都不加**（根目录文件则直接报「paths are ignored: .daluo」）；改成影子仓库自己的
   `info/exclude` 挡 `.daluo/`，`git add` 不再带 exclude magic——与路径形状无关。

## 判据

- core `packages/core/test/workspace/snapshot-diff.test.ts` 11/11：真 git 临时仓（A/M/D 真算、`paths` 限定、
  工作区未跟踪、二进制、git 不可用、首个快照、点目录首快照、还不存在的新文件、被忽略文件不进统计）；
- server `packages/server/test/turn-changes.test.ts` 10/10：定位回合（key/seq 区间/路径/被拒数）、两轮各算各的、
  无快照如实 `ok:false`、工作区外不统计、撤销只最后一轮且真删新建文件；**轮起点口径 5 条**（零写工具、文件全是
  bash 写的 ⇒ 卡含真增删 / 子代理写的算发起的这一轮 / 有轮起点但无净改动 ⇒ 不画空卡 / 旧口径兼容不追溯 /
  撤销回到轮起点：改的恢复、新建的删掉）；
- core `packages/core/test/session/revert-plan.test.ts` + `revert-message.test.ts` 15/15：两个库隔离之后，
  回退链路（`#seq=` 口径）逐条复跑仍绿——这是「轮起点不污染回退」的判据，不是回归验证的附注；
- core `packages/core/test/workspace/turn-start-checkpoint.test.ts` 6/6：`#turn=` 拼解（`x#turn=3` 不算）、
  两种后缀都剥干净、`createCheckpoint({turn})` ⇒ `listCheckpoints().turn`（且不冒充 `seq`）、
  全树入树（不在任何工具入参里的文件也在）、同轮去重/换轮换会话再打、关掉 / 无 cwd / 说不清轮 ⇒ 静默 no-op；
- core `packages/core/test/agent/turn-checkpoint-e2e.test.ts` 1/1：真 runner + 真 dispatch 跑**只有 bash** 的一轮
  ⇒ 留下恰一条 `#turn=`、位置 = 发起该轮的用户消息 seq，且该轮**一条 `#seq=` 都没有**（这就是旧口径下卡为空的机制证据）；
- web `packages/web/test/turnChangesText.test.ts` 5/5：标题/增删分段/二进制/撤销文案/被拒文案；
- web `packages/web/test/turnChangesOpen.test.ts` 3/3（决策 96）：点一行要交给右栏的是什么、行是可点的 button、无通道时不假装可点；
- 活体 CDP（真 serve + 真影子仓，1440×900）：卡「已编辑 2 个文件」+5、默认展开逐文件（`.add` 色
  `rgb(18,161,80)`）、`查看变更` ⇒ dock「改动」tab active、折叠/展开往返、撤销确认条三件事、确认后卡变
  「已撤销本轮 2 个文件的改动」、磁盘文件真回到 before（新建文件已删）、撤销后 `/turn-changes` ⇒ `turns: []`、
  乱 key 的 `POST /turn-undo` ⇒ 409 `code:"conflict"`。
