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
  bash / 子代理写的文件也算**（2026-12-06 翻面：全量 diff 之后还要过一道「本次真改动」的过滤——新文件必须能
  归因到工具，否则构建产物会冒充「已编辑」，见「演进：只算本次真改动」与决策 98）**；没有（旧会话、或这一轮没跑到工具的批）⇒ 退回旧口径：只看这一轮成功改过
  文件的工具调用涉及的路径（`write`/`edit`/`multiedit` 的 `path`/`paths`），bash 重定向**不算**；
  两种口径都：工作区外路径丢弃、`.daluo/` 内部产物不算（不是用户文件）、**被 `.gitignore` 忽略的路径
  一律不算**（撤不回去，也不属于项目内容；实现是最后统一过一道 `被忽略的路径`，**2026-12-06 决策 99 翻面**——
  此前只排掉「新文件」，删除照算，于是被删的产物树又以 91 条 D 冒充「已编辑」）；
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

## 演进节（实测记录）

2026-12-06 起外置到 `spec/web-turn-changes-history.md`（正文体积闸分账；本文件只留口径、API、判据）。

## 边界（如实记）

1. **bash / 外部编辑**：有轮起点 ⇒ **算**（全量 diff，这是本节的修法）；没有轮起点（旧会话、这一轮没跑到工具）
   ⇒ 只算这一轮工具改过的路径。无论哪种，**被 `.gitignore` 忽略的新文件**都不进统计；
   **（2026-12-06 补充，决策 98）** 还要再过一道：**新文件**只认本轮工具写过的路径（零写工具的轮次除外）——
   否则构建产物会冒充「已编辑」；
2. **最后一轮 = 查询时刻的工作区**：同一路径在回合结束**之后**又被改过（别的会话/用户），那部分会算进这一轮
   的 +/−；回合刚结束时取到的就是终值（页面在不忙时才取）。更早的回合用「下一轮**轮起点**」收口；
3. **旧会话 / 手工打点**：既没有 `#seq=` 也没有 `#turn=` 的快照无法定位到回合 ⇒ 那一轮不显示卡
   （`checkpointCount` 给页面解释用）；
4. **被 `.gitignore` 忽略的路径**不进快照、也不进统计（快照引擎 `--exclude-standard` 同口径；
   卡片侧再过一道 `git check-ignore --no-index`，把「先被收录、后被忽略」的旧账也排掉）；
   **（2026-12-06 翻面，决策 99）** 这条原先写着「删除（D）是例外、如实算成改动」——那让删掉一棵旧产物树
   变成 91 条 D，用户当场追问「.scratch 这种临时文件为什么会展示」。现在 D 也一样排；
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
- server `packages/server/test/turn-changes.test.ts` 14 条（本机 Windows `core.autocrlf=true` 下「撤销按轮」那条
  的 CRLF 断言必红，HEAD 版同样红，属既有平台基线，不是本轮引入）：定位回合（key/seq 区间/路径/被拒数）、
  两轮各算各的、无快照如实 `ok:false`、工作区外不统计、撤销只最后一轮且真删新建文件；**轮起点口径 5 条**（零写工具、文件全是
  bash 写的 ⇒ 卡含真增删 / 子代理写的算发起的这一轮 / 有轮起点但无净改动 ⇒ 不画空卡 / 旧口径兼容不追溯 /
  撤销回到轮起点：改的恢复、新建的删掉）；**「本次真改动」口径 3 条（决策 98）**（用过写工具 ⇒ 产物不进卡、
  M/D 全算 / 零写工具 ⇒ 新文本照算、二进制不算 / 真轮次：bash 造产物、工具只写一个 ⇒ 卡上只报那两个）；
  **被忽略路径 1 条（决策 99）**（同一轮删掉被忽略的 `build/out.pak` 与没被忽略的 `gone.txt` ⇒ 卡上只剩后者，
  判据是 .gitignore 而不是「删除」；变异 `.filter(() => true)` 真红）；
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
