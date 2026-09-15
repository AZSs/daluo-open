# workspace 实体（多工作区注册表）

> 状态：**proposed（2026-09-15）**。`TODO.md`「对齐 dsh Web 端」里程碑 **M1-2**。
> 这是「先宿主后 UI」（`spec/web-desktop.md` 排序节）的第一块：UI 的侧栏需要一份**工作区列表**，
> 而 daluo 今天没有这个实体——`workspace` 只是 `ctx.workspace.cwd`
> （`packages/core/src/agent/request-step.ts:104`：`...(ctx.workspace?.cwd ? { cwd: ctx.workspace.cwd } : {})`）。

## Problem Statement

Web/桌面端要画「工作区 → 会话」两层侧栏，第一步得有**工作区实体**：它是什么、有哪些、怎么排序、
怎么改名、怎么取消登记。daluo 缺这个实体，缺的**不是**一个字段，而是一条能满足既有铁律的落地方式：

1. **真相只有一份**（append-only JSONL + 纯函数 fold）：工作区在**多个项目之间**共享，
   不可能塞进某个会话的日志——那是拿一个会话当全局状态的宿主（会话删了/没打开就没有工作区列表）。
2. **不能新增第二份真相**：所以它必须是**第三种日志**（既有两种：会话日志、记忆日志），
   走同一套 `restore → fold → append` 闭环，而不是一个 JSON 配置文件。
3. **`delete` 不等于删文件**：工作区里装着用户的仓库。任何「删」在语义上只能是**取消登记**。

## Solution

### 决策 1：工作区 = 登记项（id + root + title + order），走**全局注册表日志**

新日志 `~/.config/daluo/workspaces.jsonl`（路径函数放 `packages/core/src/session/project-paths.ts`，
与 `globalMemoryFile()` 同处——那是「daluo 把状态放哪」的单一来源，`spec/derived-index.md` C4 精神同款）。

**为什么是全局而非项目内**：注册表要回答的问题正是「有哪些项目」——把答案放进其中一个项目里，
恰恰在你需要它的时候（还没打开任何项目）取不到。

**为什么必须是日志而不是 `workspaces.json`**：`spec/event-log.md` 的三原则①要求重放等价；
写成配置文件就出现了「可被外部编辑的第二真相」（谁来校验？并发改谁赢？历史去哪了？）。

事件（`seq` 从 1 单调、`ts` ISO 8601、文件首行 `$daluoFormat` 版本头——**逐字对齐** `MemoryLog` 的形状）：

| 事件 | 字段 | 对应 dsh verb（证据） |
|---|---|---|
| `workspace/created` | `workspaceId`、`root`、`title` | `@Remote('create')`——"Create or **idempotently resolve** one Workspace over an existing directory"（`.scratch/dsh-latest/packages/api/workspace-controller/src/index.ts:57`） |
| `workspace/renamed` | `workspaceId`、`title` | `@Remote('rename')`——"Rename one Workspace to a **unique non-blank** title"（同文件 `:67`） |
| `workspace/unregistered` | `workspaceId` | `@Remote('delete')`——"Remove one Workspace **registration while retaining files and Sessions**"（同文件 `:77`） |
| `workspace/reordered` | `workspaceId`、`before?` | `@Remote('insertBefore')`——"Move one Workspace within the registry display order"，返回**完整**顺序（同文件 `:87`） |

**`unregistered` 是刻意选的名字**：dsh 的注释已经写明它只摘登记（文件与会话保留），
叫 `deleted` 会诱导调用方以为磁盘被动过。这是命名承载语义，不是措辞偏好。

### 决策 2：`root` 存 **realpath**，`create` 幂等，title 唯一且非空

- `root` 必须是**已存在的目录**（对齐 dsh "over an existing directory"）：不存在 → **fail loud**，
  不做「先登记后校验」（否则注册表里会出现指向空处的项，UI 侧要点开才发现）。
- 存 `realpath`：macOS 上 `/tmp` 与 `/private/tmp` 是同一处，只做字符串比较会**双登记**同一个项目。
  故**判重与存储同一口径**（都用 realpath）。代价如实写明：符号链接会折叠到真身。
- `create` **幂等**：同 root 再调 → 返回既有 `workspaceId`，不新增事件（`created: false`）。
- `title` 缺省取 root 的 basename；**非空 + 全局唯一**（对齐 dsh "unique non-blank"）。
  唯一性是**硬约束**，在 fold 层也校验（见决策 4）——不能只靠 service 把关（审计 A4 的同一条理由）。

### 决策 3：`workspaceId` 与 `root` **两个键都建索引**

- `workspaceId`：稳定引用键（dsh 的请求体都用 "Workspace identity"）。
- `root`：**解析键**——给一个 cwd 要能立刻问到「它属于哪个工作区」（会话日志落在 `<root>/.daluo/sessions`，
  这条查询是「由会话找工作区」的唯一入口）。
- 二者都由 `workspace/created` 一次写入；`workspaceId` 生成后**永不改**
  （改的是 title/order/登记状态），故 `rename` 不会断开引用。

### 决策 4：fold 层「拒应用 + 记录」，与 `FoldedTeam.failures` 同款

违规**不 throw**，而是**拒应用 + 记进 `failures`**：
- `rename`/`reorder`/`unregister` 指向未知 `workspaceId`；
- `reorder.before` 指向自己或未知 id；
- `title` 与既有工作区重复或为空。

**为什么不是 throw**：`EventLog` 的不变式是 `current === fold(events)` 恒成立；fold 对**已落盘**的事件抛错
会让「磁盘有、内存没有」——比事件本身违规更严重。这条原理在 `packages/core/src/session/fold.ts:64-75`
（`FoldedTeam.failures` 的注释）已经写死，本模块**照抄同款语义**，不另创一套。

**两层都要，不是二选一**（审计 A4 的同一条理由：写入方不止一个）：

- **落盘前**：`WorkspaceLog` 在写之前拿一份**克隆**试折叠一次，被拒即抛。
  没有这层就会出现「事件落盘了、投影却拒应用」——调用方收到成功、注册表没动（CLI 打印「已改名」而实际没改）。
- **投影期**：fold 侧的拒应用 + 记录保留，防的是**绕过 `WorkspaceLog`** 的写入（手写日志 / 别的进程 / 类型断言）。

试折叠还顺手保证了**校验只有一份实现**——log 的预检查与 fold 的判定不会各写一套再漂移。

### 决策 5：`order` 由 fold 从 `reordered` 事件链算出，不存绝对序号

`before` 是**锚点语义**（dsh `insertBefore`），不是「设为第 N 位」：
把 `before` 省略定义为**移到末尾**，锚点为空/未知/自指则拒应用（决策 4）。
未移动过的工作区保持 `created` 序——即「显示顺序」= 初始序 + 显式移动，
重放任意次结果相同（三原则①的确定性纯函数要求）。

### 决策 6：并发边界**如实说明**，不假装安全

同一进程内 append **串行化**（promise chain，`seq` 由 chain 内计算）——这是 `MemoryLog` 的做法
（`packages/core/src/memory/memory.ts:227-256`：先 fsync 落盘、后投影），本模块照抄。

**跨进程并发写同一注册表不做保证**：两个进程各自算 `seq` 会撞号。
不掩盖这一点——写进本文的 Out of Scope，并在 `WorkspaceLog` 的类注释里点名。
（会话日志今天也是这个边界：同一 logFile 由同一进程写。）

## Testing 判据

**单元（core）**
1. **重放等价**：同一事件序列两次 `restore` → 深比较相等；且 `restore(file)` 与「手工 fold 全量事件」等价
   （对齐 `MemoryLog` 的等价测试形状）。
2. **幂等 create**：同 root 第二次 → 不新增事件、`workspaceId` 相同、`created: false`。
3. **realpath 判重**：经符号链接指向同一目录的路径 → 判为同一工作区（真建软链）。
4. **title 约束**：空/全空白 → 拒；重名 → 拒；拒发生在**落盘前**（`safeParse` 先卡），
   fold 层对**手写进日志**的违规同样拒应用 + 记 `failures`。
5. **顺序**：`reordered(before=X)` 插到 X 前；省略 `before` → 末尾；非法锚点 → 拒 + 记。
6. **取消登记**：`unregistered` 后不出现在列表里、`root` 索引被清（同 root 不会再解析到墓碑）；
   再次 `create` 同 root → **新 `workspaceId`**（墓碑语义，理由见下节「取消登记的墓碑语义」）。
7. **版本头**：超版本 fail loud、ENOENT → 空注册表、损坏行 → throw（与 `MemoryLog` 三条同款）。

**真跑（CLI）**
8. `daluo workspace add <dir>`（两个不同目录）→ `daluo workspace ls` 按序列出；
   `rename` / `move` 后再 `ls` 顺序与标题如期变化。
9. `daluo workspace remove <dir>` 后：**再 `ls` 不含它，且那个目录的 `.daluo/sessions/*.jsonl` 一个都没少**
   （这是 dsh "retaining files and Sessions" 的直接判据，必须真查文件数）。
10. 该命令**不需要 LLM 凭证**（与 `daluo ls` / `usage` 同组，放在凭据引导之前）——真跑验证无 key 可用。

**变异记录**（本仓纪律：每条变异必须让某条测试**转红**，且用**断言式**工具——
命中必须恰好 1 次、还原后核 md5、结尾跑基线；三次「变异没生效 → 全绿 → 假记录」的教训见
`spec/web-transport.md` §5 末）：
**实测（2026-09-15，全部 exit=1、还原后核 md5、收尾基线 exit=0）**：
① 去掉 realpath → 1 红（软链判重）；② 去掉 `created` 的 title 唯一校验 → 2 红；③ `reordered` 忽略 `before` → 2 红；
④ `remove` 顺手删掉该目录的 `.daluo` → 1 红（判据 9 的「文件一个都没少」）；⑤ 去掉 `create` 的幂等短路 → 2 红。
**⑤ 如实记**：它的红**不是**「写出了新 id」，而是 fold 的 root 判重把事件拒在落盘前（试折叠抛错）——
即防线不止一道（幂等短路是第一道，root 判重是第二道），这正是决策 4 想要的效果。

**取消登记的墓碑语义**（判据 6 的取舍）：`unregistered` 后 `root` 索引**清掉**（否则同 root 会解析到
已注销的 id），但 `workspaceId` 不复用（id 生成用随机/时间戳，不与既有 id 冲突）。
因此「重新 add 同一目录」得到**新 id**——这与判据 2 的幂等不矛盾（幂等只在**未注销**状态下成立）。
取这个语义是因为「注销 → 重新登记」在 UI 上是两件事（历史引用不该悄悄指向新登记项）。

## Out of Scope（本文不排，附理由）

1. **HTTP 端点**（`/workspaces` 的增删改查）：与 `spec/web-desktop.md` 的「API 面」一起做。
   理由：现在单做会得到半截 API（没有会话级接口、没有鉴权以外的权限模型），
   属 `spec/roadmap.md:18` / `CLAUDE.md:12` 的「不铺空壳」。
2. **会话级事实**（会话 rename / fork / archive / 排序）：M1-3。**边界写在这里**：
   dsh 把 `insertSessionBefore` / `archiveSession` 放在 workspace controller 里
   （`.scratch/dsh-latest/packages/api/workspace-controller/src/index.ts:97,107`），
   但 daluo 的**单一真相原则**（每个实体一份日志）指向「会话的事实写会话日志」。
   今天 `daluo ls` 本来就对每个会话做全量 `EventLog.restore`（`packages/cli/src/ls.ts:51`），
   故把会话级事实留在会话日志**不新增**这类成本；真成了瓶颈，去处是派生索引
   （`spec/derived-index.md`），**不是**第二份真相。M1-3 落地时按此定案。
3. **多用户 / 权限分层**：注册表属于本机用户（`~/.config/daluo`），不引入账号体系。
4. **跨进程并发写**：见决策 6。
5. **目录不存在时替用户创建**：`create` 只登记**已存在**的目录（决策 2），不隐式建目录。
6. **watcher / 热更新**：注册表变更的通知走 M1-1b 已有的「按 seq 跟随」模式（`spec/web-transport.md` §5），
   本里程碑不做文件监听。
