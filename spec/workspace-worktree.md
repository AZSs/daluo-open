# git worktree 隔离（`daluo worktree`）

> 状态：**引擎 + CLI 已落**（`G3-26`；`P0-13` 的**会话那一半**）。
> 参考实读：sirius `src/worktree/index.ts`（615 行，**六种具名错误** + `create`/`remove`/`reset`，
> `.scratch/agent-gap-research/F-dsh-sirius.md:105,199`）；claudecode `isolation: "worktree"`
> 作为子代理一等参数（`AgentTool.tsx:99,582`，G 篇 §3#30）；天枢文档把 git 列为
> 「能解锁**委派 worktree 隔离**」的前置（A 篇 §261）。

## Problem Statement

daluo 有「对话时间线」（事件日志）与「文件时间线」（影子 git 快照 / `daluo rewind`），
但**没有并行隔离**：两个会话、或一次委派里的两个子代理，可以同时改同一个工作树里的同一个文件
——后写的把先写的盖掉，日志里两笔改动都「成功」，**没有任何东西拦得住**。
这是路线图工作流④ 的第一条完成判据（「并行不会互相覆盖文件」）。

## 三条硬约束（都进判据）

1. **不污染用户的 `.git` / 分支表 / 工作树视图**：worktree 建在**仓内 `.daluo/worktrees/`**
   （`.daluo/` 是 daluo 自己的状态目录，见下「为什么不放仓外」）；默认 **detached**，
   **不造分支**。判据在真 git 仓库上验：在 worktree 里改/加文件 ⇒ 父仓同一文件**逐字节不变**、
   新文件根本不存在、`git status --porcelain -- <该文件>` 为空。
2. **永不抛**（同 `workspace/snapshot.ts` 的纪律）：git 缺失 / 不是仓库 / 同名冲突 / ref 打错 /
   dirty 拒删……一律返回**具名错误码** + 人话 `message`，由调用方（CLI / 将来的工具）给人话 + 稳定退出码。
3. **不静默丢工作**：`remove` 遇到未提交改动**拒删**（`worktree-dirty`），要删得显式 `--force`——
   拒删时**不丢任何东西**，文案里明说这一点与怎么强删。`reset` 是**唯一**会丢改动的操作，名字就直说「丢弃」。

## 决策

- **位置 `<cwd>/.daluo/worktrees/<name>`**（助手 `worktreesDirOf`，与 `shadowGitDirOf` 同住
  `session/project-paths.ts`）。**为什么不放仓外**：①`.daluo/` 已被本仓 `.gitignore` 忽略 ⇒
  父仓 `git status` 看不见它；②policy 的 bash 作用域是 **cwd 之内**（`inspectBashEscape` 的根 = `[cwd, ...readOnlyRoots]`）
  ⇒ 放仓外会让「在该 worktree 里跑 bash」被判成**路径逃逸**（这是本笔设计时先查过的一条真实约束）。
- **默认 detached**：分支是命名空间的副作用，用户没要求就不该出现在 `git branch` 里；
  想保工作就在那儿 `git switch -c <分支>`（CLI 会提示这一句）。
- **名字先校验**（`invalid-name`）：非空、无路径分隔符、不是 `.`/`..`、不以 `.` 开头、≤ 64 字符。
  这是**防路径逃逸的门**（`../escape` 这种名字若放过去，worktree 就建到仓外去了）——有判据，且判据同时断言
  「**没有在别处建出目录**」；变异实测：去掉校验 ⇒ 路径逃逸真的建出来了。
- **冲突自己判**（`name-conflict`）：先看目标目录是否已存在 / 是否已注册，**不解析 git 的 fatal**
  （解析别人的错误文案是脆的）。同理 `ref` 先 `rev-parse --verify`（`ref-not-found`），
  把「用户把 ref 打错」与「git 本身出错」（`git-failed`）分成两件事。
- **路径比较必须 realpath**：`git worktree list` 报**真路径**，而调用方的 cwd 可能带符号链接
  （macOS `/var` → `/private/var`）⇒ 同一目录字符串不等，比对全错。本笔**真踩过**：
  首轮三条判据报「明明建了却说没有」；修法是 `canonical()`（best-effort realpath，路径不存在时逐段回退）
  ——变异实测：把 `canonical` 退成恒等 ⇒ 三红。
- **`reset` = `reset --hard <ref>` + `clean -fd`**：`checkout --detach` **不丢改动**（实测它只是把改动
  `M` 携带过去），所以必须用 `reset --hard`；`clean` **不带 `-x`**——被忽略的文件（`node_modules` 之类）
  留着，重装一遍的代价远大于「干净」的收益。
- **`list` 只列 daluo 管理的那些**（`<cwd>/.daluo/worktrees/` 下的）：主仓、以及用户自己在别处建的
  worktree 都不混进来（否则「并行清单」会被无关项灌满）。路径口径与 `create` **一致**（都按调用方 cwd 拼）。
- **CLI 形态**（`daluo worktree ls|create|reset|remove`，与 `daluo rewind` 同族）：**不需要 LLM 凭证**，
  在 `run.ts` 的凭证引导之前；退出码 **0** 成功 / **2** 用法错（含 `invalid-name`）/ **1** 环境与状态层面失败。
- **不落事件日志**：worktree 是**工作区产物**（磁盘当时的样子，不能从事件日志推出），与影子仓库同性质
  ——不新增 `SessionEvent`、不进 fold；引擎经内部出口（`@daluo/core/internal`）暴露。

## 本片范围（已落 / 未落）

**已落**：引擎 `workspace/worktree.ts`（`createWorktree` / `listWorktrees` / `resetWorktree` /
`removeWorktree` + 八类具名错误码）+ CLI `daluo worktree`（用法 / 人话输出 / 稳定退出码）+ `run.ts` 分发与 usage。

**子代理级隔离也已落**（2026-09-22，`G5-07`）：`subagent({ isolation: 'worktree' })`——
接线（工具层 cwd 覆盖 + `env.cwd` 两半都做）、生命周期（干净自动删 / 有改动保留并回传路径）、
fail loud。详见 `spec/a3-subagent.md` 的演进节。

**未落（如实记，都有对应 TODO 条目）**：
- 会话与目录绑定 / 「并行必须走 worktree」（`G3-25`，现状「不确定」）。
- 跨 worktree resume（`G3-20`）；记忆按 git common dir 归集（`G4-21`）。

## Testing Decisions

**16 条判据**（`core/test/workspace/worktree.test.ts` 9 条 + `cli/test/worktree.test.ts` 7 条），
全部在**真 git 仓库**上跑（`mkdtemp` + `git init` + 一个提交），不用注入 runner。

| # | 判据 | 要的性质 |
|---|---|---|
| 1 | ★ create：建在 `.daluo/worktrees/<name>`（detached）+ **父仓不受影响** | 隔离就是这条 |
| 2 | ★ create 可指定基线 ref | 从任意基线开工 |
| 3 | ★ 名字先校验（`../x`/`a/b`/空/`.hidden`）且**不在别处建出目录** | 防路径逃逸 |
| 4 | ★ 具名错误：非 git 仓库 / 同名冲突 / ref 不存在 | 「失败要能分辨是哪一类」 |
| 5 | ★ list 只列 daluo 管理的（主仓不在列表）+ 路径口径与 create 一致 | 清单不被灌满 / 口径不漂移 |
| 6 | ★ remove：dirty ⇒ 拒（`worktree-dirty` + 明说 `--force`），force 才删 | 不静默丢工作 |
| 7 | ★ remove 不存在的 ⇒ `worktree-not-found` | 不冒充成功 |
| 8 | ★ reset：改动与新增文件都丢、回到基线、**父仓不动** | 「重置」名副其实 |
| 9 | reset 不存在的 ⇒ `worktree-not-found`；名字非法 ⇒ `invalid-name` | 同 4/3 的两条轴 |
| 10 | usage 与真实子命令一致 | 用户第一眼学到的不能是错的 |
| 11 | ★ `run.ts` 总 usage 与真实子命令一致 | 同上（它才是第一眼） |
| 12 | 空清单 → 「还没有 worktree」+ 怎么建 | 不静默空列表 |
| 13 | ★ create 输出路径 + 「怎么保成果」；ls 能查到 | 用户下一步知道干什么 |
| 14 | ★ 缺 `<name>`/名字非法/未知子命令 ⇒ exit 42 | 用法错 = 42 |
| 15 | ★ dirty 拒删 ⇒ exit 1 + 「没丢东西」+ `--force`；force 后真删 | 退出码口径 + 文案 |
| 16 | ★ 非 git 仓库 ⇒ exit 1 | 环境层面 ≠ 用法错 |

**变异 7 条**（每条**真跑、退出码 1、还原后两个源文件 `shasum -a 256` 与原始逐一一致**）：

| 变异 | 结果 |
|---|---|
| M1 名字校验去掉 | **2 红**（含路径逃逸真的建出来） |
| M2 冲突预检去掉 | 1 红（落到 `git-failed`，具名错误丢失） |
| M3 dirty 拒删去掉 | **2 红**（库 + CLI 各一） |
| M4 `canonical()` 退成恒等 | **3 红**（正是本笔踩过的 `/var`→`/private/var` 坑） |
| M5 `reset` 退回 `checkout --detach` | 1 红（改动没丢） |
| M6 list 不过滤 | **2 红**（主仓被列进来） |
| M7 CLI 的 `--force` 读 `options` 而非 `flags` | 1 红（`parseCliArgs` 把布尔 flag 收进 `flags`——本笔踩过的第二个坑） |

**验证**：`npm run check` 退出码 **0**，全量 **3221 passed / 7 skipped**（本笔 +16）。

## 补记：git 调用**必须有超时**（2026-09-22，`35de715`）

**缺口**（本笔在做 `P0-03` 时发现、当时登记）：本文件的 git 调用此前**没有 `timeout`**——
而同族的 `git/facts.ts`（`GIT_TIMEOUT_MS = 8s`）与 `workspace/snapshot.ts`
（`SNAPSHOT_GIT_TIMEOUT_MS = 20s`）都有。**没有超时的内层 await 谁也约束不了**：
外层（停顿看门狗 / turn 心跳硬顶 / 超时阶梯）都只能干等它——`.git/index.lock` 被占、
超大仓库检出这类场面会让整轮**永久挂住**。

**做法**：`WORKTREE_GIT_TIMEOUT_MS = 60s`（比只读事实 8s / 影子仓库 20s 宽：worktree 可能要检出整棵树），
四个公开函数都收 `gitTimeoutMs?`（判据注入小值）；超时映射成**具名** `git-timeout`，
文案说清「超过多少毫秒、在干什么、常见原因」，**不冒充** `not-a-git-repo` / `git-failed`。

**判据（+1）**：★ PATH 上挂一个假 `git`（`#!/bin/sh` + `exec sleep 30`）造**真**超时 ⇒
`git-timeout` 且文案含毫秒数。判据 209ms 跑完。

**两处真踩到的坑（都留在注释里）**：
- `e.signal !== undefined` 会把**普通非零退出**也算成超时——Node 给的是 `signal: null`（不是 undefined）
  ⇒ 「非 git 仓库」被误报成超时（**既有判据当场抓到**）。只认 `killed === true` 或**字符串** signal。
- 假 git 脚本要先 `tempGitRepo()` 再挂 PATH：否则造仓库那几步（`git init/add/commit`）也走假 git，
  判据从 209ms 变成 30s（正是 vitest 的默认超时——被自己的探针埋了）。

**变异 3 条**（退出码均 1；还原后 `shasum -a 256` 与原始一致）：
**M1** 去掉 `timeout` ⇒ 1 红（判据超时：真挂 30s）；**M2** 退回 `signal !== undefined` ⇒ 1 红（误报）；
**M3** 超时冒充 `not-a-git-repo` ⇒ 1 红。

## 演进：跨 worktree 的会话寻址（2026-10-13，`TODO.md` 的 `G3-20`）

**问题**：会话日志**绑工作目录**（`cwd/.daluo/sessions`，`project-paths.ts`）。用 `git worktree` 并行干活时，
同一个仓库有**多个检出** —— 在主检出里聊过的会话，到了 worktree 里 `--resume` 就"找不到"，
用户得自己 `cd` 回去（或猜路径）。而 worktree 隔离本身本仓已经有了（`G3-26`），两件事撞在一起才显出这条缝。

**落法**（`packages/cli/src/resume.ts`，接在 `run` / `chat` / `tui` 的 `--resume` 解析上）：

1. **本地优先**：当前目录里真有这个会话 ⇒ **行为逐字不变**（不因为"别处也有"而改指向）；
2. **同仓其它检出**（`git worktree list --porcelain`，**主检出也在里面**）：找到就**直接续**，并在 stderr 点名是哪个检出；
3. **注册过的别的项目**（`spec/workspace.md` 的工作区注册表，**墓碑不进**）：不在同仓 ⇒ **给可复制的 `cd` 指路**，不让人猜；
4. **谁都没有** ⇒ 返回原来的候选路径 —— 调用方的「文件不存在 → fail loud」**逐字不变**（本模块不替它决定宽容度）。

**三条边界（如实记）**：
- `git` 不可用 / 不是 git 仓库 ⇒ 第 2 步自然为空（**不报错**）；
- 明确给了路径（绝对路径或含分隔符）⇒ **原样返回**，不做任何跨目录猜测；
- 当前只接了 `--resume` 的三个交互入口（`run`/`chat`/`tui`）；`log`/`usage`/`session`/`queue` 仍走
  `resolveResumeTarget`（本地口径）——**未接**，如实记。

**判据**（`packages/cli/test/resume-across.test.ts`，真 git 两检出夹具，5 条）：① 本地优先（无 note）；
② 同仓另一检出 ⇒ 直接续 + 点名（且**反方向也成立**）；③ 谁都没有 ⇒ 原候选 + 无 note；④ 显式路径原样；
⑤ 非 git 目录不抛。

## 演进：隔离根**占用一览**（2026-10-13，`TODO.md` 的 `G3-23` 第四件）

上游（A§6.4「隔离根的占用一览与清理」）要的是：**看得见每个隔离根占多少，也看得见怎么清**。
本仓此前 `daluo worktree ls` 只给 `{name, head, path}`，**一个字节都不报**；清理出口倒是有
（`daluo worktree remove`，dirty 拒删、须 `--force`），但没在列表里指路。

### 落法：显式 `--usage` 才量，量的是**工作树目录本身**

```
daluo worktree ls --usage
```

- **量什么**：`<cwd>/.daluo/worktrees/<name>` 目录的**普通文件字节和**（递归；软链不计）——这才是
  「这个隔离根占了多少」。
- **如实记两件不计在内的东西**：① git 的**对象库与父仓共享**（多一个 worktree 不会让对象翻倍，
  硬摊到某个 worktree 头上就是编数）；② 父仓里的 `.git/worktrees/<name>/`（指针与元数据，通常几 KB）。
  CLI 输出里把第 ① 条**写在合计行上**，不让读者自己猜。
- **为什么缺省 `ls` 不量**：量一次要递归读目录，大仓里会慢 —— 不给最常用的那条路径加这份成本
  （与「缺省行为逐字不变」同一条纪律）。给了 `--usage` 才量；`--usage` 跟别的子命令用 ⇒ **exit 42**
  （静默忽略会让人以为量过了）。
- **单一实现**：目录字节统计抽成 `workspace/dir-size.ts` 的 `directoryBytes`（`snapshotCost` 的影子仓库体积
  与这里的隔离根占用**共用一份**），字节格式化 `formatBytes` 同样只写一份（`rewind ls` 与这里共用）。

**判据**：`core/test/workspace/worktree.test.ts` +3（占用量得出来且**合计 = 各项之和**；没有 worktree ⇒ ok/空表/0；
不是 git 仓库 ⇒ `ok:false` + 具名理由、永不抛）+ `cli/test/worktree.test.ts` +2（`--usage` 打印每个隔离根占用 + 合计 +
「对象库与父仓共享」+ 清理出口；**正控**：缺省 `ls` 不含占用行；`--usage` 配别的子命令 ⇒ 42）。
**变异（真跑，三条全红）**：**M1** 目录字节恒 0 ⇒ 1 红；**M2** 合计不算和（恒 0）⇒ 1 红；
**M3** 缺省 `ls` 也量（`if (flags.has('usage'))` → `if (true)`）⇒ **正控红**。
