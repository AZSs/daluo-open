# 会话工作目录（`G3-43`）

> 状态：**active（2026-10-14 落地）**。来源：dsh 深读（`packages/session/working-directory/src/index.ts` 的 `commit()`：append `working-directory/change` + `agent.inject(notice)`）。daluo 只做**能力语义对齐**，不复刻实现。

## 决策 1：cwd 有三个身份，必须分开说

此前本仓把「cwd」当一件事用（跑工具的目录 = 权限边界 = 提示里那行）。会话里能切目录之后，这三件事必须分开：

| 身份 | 谁定 | cwd 一变跟不跟 |
|---|---|---|
| **会话起点根**（`根`） | 本次 run 的 `env.cwd`（`runner.ts` 装配处） | **不跟** —— 权限边界、沙箱 `workspace`、逃逸判定、计划文件目录、静态 `env` 节都钉在它上面 |
| **当前工作目录** | 日志里最后一条 `working-directory/change`（fold 的 `state.workingDirectory`） | **跟** —— 相对路径解析基点、bash/只读工具的注入 cwd、变更前打点的目录 |
| **模型可见的目录** | 动态 context 块 `kind=workspace` | **跟**，但**不靠重写静态 system**：切过之后块里多一行「当前工作目录：X（自 seq N 起）」——内容变了就**新追一条**（既有「整块逐字去重」机制），前缀因此不被截断 |

**为什么边界不跟着切**：切目录回答的是「我接下来在哪干活」，不是「我能碰到什么」。若边界跟着走，模型一句 `working_directory /` 就把可及面扩到全盘 —— 那是**放宽权限面**，不是方便。越界的 `set` 一律**拒**（不静默夹到边界内）。

**为什么模型可见面走动态块**：静态 system 的判据是「会话内不变」（`request-step.ts` 的环境节注释），cwd 现在会变 ⇒ 它不再属于那一栏；而且那行「工作目录：X」本来就在动态块里重复了一次（`request-step.ts` 的 workspace 块）。

**为什么块里要带 `seq`**（这一条是**真跑逼出来的**）：块的去重口径是「与最近 5 条**相等或为其前缀**就跳过」（`context-block.ts`，为的是「提醒进出」不要来回各追一次）。切回一个**用过的**目录（含「目录没了自动回根」）产生的块与历史**逐字相同** ⇒ 被去重吞掉 ⇒ 模型一直以为自己在旧目录里。带上本次切换事件的 seq，块必然与历史不同 ⇒ **每次真变更都恰好一条可见通知**；同一目录不再变时 seq 不变，块照旧去重（不刷屏）。

## 决策 2：事件 + fold

`working-directory/change`（载荷 `cwd: string`，绝对路径）—— 元数据事件（同 `session/model-changed`）：fold 投影 `state.workingDirectory` 的**最新值**、**不进 messages**、compaction 不触碰（同 goal/todos/renamed 的既有约定）。派生规则：**某次工具调用生效的目录 = 它之前最后一条 `working-directory/change`**；一条都没有 = 起点根。落日志而不是装在运行态，理由与 `session/model-changed` 同款：切目录是**要能审计的事实**（「这条命令在哪个目录跑的」此后可从日志回答）。

## 决策 3：工具 `working_directory`

单工具三操作（同 `goal` 的形态）：`get`（当前 + 边界根）/ `set`（切到目标：须**存在**、是**目录**、且在边界内，`realpath` 后判定）/ `reset`（回起点根）。`readOnly: true`（只 append 事件、无外部副作用 —— 同 `goal` 工具的先例：plan 模式只读护栏放行）。`env.cwd` 缺席（无工作区的库调用）就**不注册**（无工作区就无目录可切）。

## 决策 4：policy 拿到的执行基点

`ToolPreExecution` 新增 `工作目录` 字段，由 `tool-dispatch` 从**会话日志的镜像**注入（与既有 `mode`（plan/normal）同款：都取自 fold，都不由调用方手填）。policy 用它作**执行基点**：bash 注入的 cwd、只读工具的注入 cwd、**相对路径的解析基点**都按它；而**边界判定仍按 `config.cwd`**（+`readOnlyRoots`）。候选不在边界内 ⇒ **fail-closed 落回边界根**（`执行基点()` 是纯函数，判据直测）。

## 决策 5：不跟的地方（如实记）

- **终端工具**（`terminal`）：常驻 shell 在装配时钉了起始目录，切目录**不跟**——会话里的长事务不该被一次远端动作搬走。同 `toolResultsDir` / `repo_graph` / `git_commit` 这些装配级注入。
- **子代理**：子 run 的 `env.cwd` 由派它的那一层给（缺省 = 父的**起点根**），它有自己的 cwd 账。
- **进程 cwd**：本产品**不改** `process.chdir()`（那是全局副作用，会串进并发会话）。

## 决策 6：目录没了自动回根（照 dsh 的 `ensure`）

切过的目录可能被**外部**删掉（worktree 被清理、临时目录被回收），而会话还在。不处理的话此后每条 bash 都 ENOENT，而模型看不出为什么。所以**每轮请求装配时**（`request-step`，只在「切过」时才做这一次 `stat`）：目录不在了 ⇒ **回起点根**并**落一条 `working-directory/change`**，不是只改内存 —— 否则重放同一份日志折出来的目录与当时看到的不一致。回退本身也走上面那条「块带 seq」的可见通知。


## 判据

`packages/core/test/session/working-directory.test.ts`（纯函数 + fold）、`packages/core/test/agent/working-directory-tool.test.ts`（工具三操作 + 真 runner 一轮：模型切目录 → 下一轮请求里看到新目录 → bash 真在那个目录跑）、`packages/core/test/agent/policy.test.ts`（越界候选 fail-closed）。
