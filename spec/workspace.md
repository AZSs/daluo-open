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
| `workspace/created` | `workspaceId`、`root`、`title` | `@Remote('create')`——"Create or **idempotently resolve** one Workspace over an existing directory"（`.scratch/dsh-latest/packages/api/workspace-controller/src/index.ts:53`；`@Remote('create')` 在 `:57`——**引用句子在 JSDoc，装饰器在其下一行**，自审核对后改正） |
| `workspace/renamed` | `workspaceId`、`title` | `@Remote('rename')`——"Rename one Workspace to a **unique non-blank** title"（同文件 `:63`；`@Remote('rename')` 在 `:67`） |
| `workspace/unregistered` | `workspaceId` | `@Remote('delete')`——"Remove one Workspace **registration while retaining files and Sessions**"（同文件 `:73`；`@Remote('delete')` 在 `:77`） |
| `workspace/reordered` | `workspaceId`、`before?` | `@Remote('insertBefore')`——"Move one Workspace within the registry display order"，返回**完整**顺序（同文件 `:83`；`@Remote('insertBefore')` 在 `:87`） |

**`unregistered` 是刻意选的名字**：dsh 的注释已经写明它只摘登记（文件与会话保留），
叫 `deleted` 会诱导调用方以为磁盘被动过。这是命名承载语义，不是措辞偏好。

### 决策 2：`root` 存 **realpath**，`create` 幂等，title 唯一且非空

- `root` 必须是**已存在的目录**（对齐 dsh "over an existing directory"）：不存在 → **fail loud**，
  不做「先登记后校验」（否则注册表里会出现指向空处的项，UI 侧要点开才发现）。
- 存 `realpath`：macOS 上 `/tmp` 与 `/private/tmp` 是同一处，只做字符串比较会**双登记**同一个项目。
  故**判重与存储同一口径**（都用 realpath）。代价如实写明：符号链接会折叠到真身。
- `create` **幂等**：同 root 再调 → 返回既有 `workspaceId`，不新增事件（`created: false`）。
  幂等命中时传入的 `title` **不生效**（核心层不为此改名是有意的）；CLI 层命中且传入 title 与既有不同
  **必须提示**（否则用户以为改名成功了）——改名走 `rename`。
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

**schema 管结构，fold 管语义**（自审发现后写死的一条边界）：schema 只回答「这一行能不能解析成一个已知工作区事件」；
**值合不合法（空 id / 空 root / 空 title / 空锚点）一律由 fold 判**。
自审实测过反例：把这些检查写在 schema 的 `min(1)` 里时，一条手写的 `title: ""` 会让 `restore` 直接抛
`corrupt workspace log at FILE:2`——**整个注册表不可读**（磁盘有、内存没有），正是本节要避免的那个更严重的失败。
故 `workspaceId`/`root`/`title`/`before` 在 schema 里都是 `z.string()`（不管长度），合法性只在 fold 里判一次。
**仍会 throw 的只剩「结构性损坏」**：非 JSON、未知 `type`——那种行 fold 无从下手，只能 fail loud（与会话日志同纪律）。

试折叠还顺手保证了**校验只有一份实现**——log 的预检查与 fold 的判定不会各写一套再漂移。
（自审当时点出过「同一件事有三处校验」：schema 的 `min(1)`、fold 的判空、`rename` 里的 `if (trimmed === '')`。
现在后两处已删，只剩 fold 一处。）

### 决策 5：`order` 由 fold 从 `reordered` 事件链算出，不存绝对序号

`before` 是**锚点语义**（dsh `insertBefore`），不是「设为第 N 位」：
把 `before` 省略定义为**移到末尾**，锚点为空/未知/自指则拒应用（决策 4）。
未移动过的工作区保持 `created` 序——即「显示顺序」= 初始序 + 显式移动，
重放任意次结果相同（三原则①的确定性纯函数要求）。

### 决策 6：并发边界**如实说明**，不假装安全

append **串行化**（promise chain，`seq` 由 chain 内计算）——这是 `MemoryLog` 的做法
（`packages/core/src/memory/memory.ts:155-183`：先 fsync 落盘、后投影；IO 原语已在
`packages/core/src/session/storage/log-io.ts` 收成单一来源），本模块照抄。

**边界要说得比原来准（自审指出）**：串行化是**按实例**的——同一 `file` 必须共享**同一个** `WorkspaceLog` 实例
（`MemoryLog` 的类注释早就写明了这条，本模块初版漏写）。两个实例各持一份 events 数组时，各自算 `seq` 会撞号
（自审实测：两实例各 append 一次，磁盘上两条都是 `seq:1`）。
（会话日志今天也是这个边界：同一 logFile 由同一进程写。）

**跨进程并发写：2026-11-16 起**做**了（issue #40，见下方演进节）。改前这里写的是「同样不做保证」，
而且有真机现场：8 个目录并发 `daluo workspace add`（8 个进程，各持一份实例）落成
`seq = [1,2,3,4,4,4,5,6]` —— 两条重复 `seq` 让整份注册表 `restore` 判 corrupt，侧栏整个读不出来。
现在每个写方法在**实例内 chain** 之后再过一道**跨进程文件锁**（`file-lock.ts` 的 `带锁运行`：
`open(…,'wx')` 独占创建 + 按 pid 探活接管陈旧锁 + token 认主释放），进锁后**先按文件大小追平盘上事件**
（`追平盘上`）再算 `seq`。`seq` 取**末条 +1**（不是 `events.length + 1`）：日志被外部写坏留了跳号（`1,2,4`）时，
后者会造出重复 `seq`（自审实测）。这条同样是「外部写坏」边界上的防御，不是常态路径。

边界（如实记，与 #40 一起变）：锁是**建议性**的（不阻止绕过的人），且按 pid 判活（同机、非跨容器；
pid 复用理论上有极小概率误判为活着——那也只是多等一次，不会写坏日志）；等锁有上限（5s，超时抛
`锁占用错误`），「宁可失败也不无限等」。

### 决策 7：自动登记**只收非系统临时目录**；注销（`unregister`）接上 HTTP 面（2026-09-17）

**事故**：用户真实 `~/.config/daluo/workspaces.jsonl` 里攒了 **147 行 / 146 条登记，其中 143 条是
`daluo-status-*` 死根**（只有 2 条是活的：本项目 + changxi），侧栏被「（目录不在了）」铺满一屏
（用户截图问「这么丑的吗」）。根因两条，各有一条修法：

1. **一个 GET 在写用户配置**：`GET /workspaces` 与 `GET /sessions?grouped=1` 会调
   `ensureActiveRootRegistered(activeRoot)` 把活动根补进注册表；而测试拿 `mkdtemp()` 的临时目录起服务
   ⇒ **每跑一次测试就往用户真实注册表里写一个死根**（143 次）。临时目录登进去**注定**变死根（目录随测试消失）。
   **规则**：自动登记只收**非系统临时目录**的根（`tmpdir()` 之内一律不收）；
   **显式登记照收**（`POST /workspace` 是用户显式挑的项目——他要登记 /tmp 也是他的选择）。
   纯函数 `shouldAutoRegister(root, tmpRoots)`：**按路径段判，不按前缀子串**（`/tmpfoo` 不在 `/tmp` 里）。

   **2026-09-18 补**：临时根是**一组**，不是 `tmpdir()` 一个——macOS 上 `/tmp` 是**另一个目录**
   （realpath 后 `/private/tmp`），只认 `$TMPDIR` 时 `daluo serve --cwd /tmp/x` 这种自起的临时工作区
   照样进注册表（本机实测又攒了 4 条：`/private/tmp/daluo-{dock,git,planchip,nochip}-ws`，已按事件日志
   逐条剔除，295 → 291）。**老判据为什么绿**：事故当年的样本恰好是 `mkdtemp()`（走 `$TMPDIR`）——
   同一个规则的**另一半形状从来没有样本**。现在 `tempRoots()` = `realpath([tmpdir(), '/tmp'])`
   （`/var/tmp` **不收**：按 FHS 它跨重启保留，不属于「注定变死根」那一类），
   并补了一条**绕开 `tmpdir()`** 的真跑判据（详见 `spec/web-ui.md` 决策 61）。
2. **死根没有移除入口** ⇒ 只能手改 jsonl。core 的 `WorkspaceLog.unregister`（`workspace/unregistered` 墓碑）
   早就存在，**属于「已实现未接线」**。接上 `POST /workspaces/unregister`：按 `workspaceId`；
   当前工作区 409 明拒（等于抹掉当前根）；未知/并发已注销 id 404、缺 id 400；
   `GET /workspaces` 现在**回 `workspaceId`**（菜单靠它认人；活动根那条是合成条目，id 是 `'active'`）。
   **注销是墓碑不是删除**：同 root 之后再登记得到新 id（决策 1 的口径，本面不另立语义）。

**配套（注入口扩到用户级目录）**：`DaluoServerOptions.configHome` 此前只覆盖凭证；
现在 `globalSettingsFile(dir)` / `globalWorkspaceRegistryFile(dir)` 都收这个入参，
服务端所有读写都走 `configDir()`（= `opts.configHome ?? userConfigDir(process.env)`）——
**用户级状态一个入口**，测试要能整套换根（这也是判据能把"往哪写"钉死的前提）。

**清理**（用产品自己的机制，不手改文件）：对 143 条 `daluo-status-*` 逐条 `unregister`（追加墓碑），
`146 → 3` 条活跃登记；备份在 `/tmp/workspaces.jsonl.bak-*`。

## Testing 判据

**单元（core）**
1. **重放等价**：同一事件序列两次 `restore` → 深比较相等；且 `restore(file)` 与「手工 fold 全量事件」等价
   （对齐 `MemoryLog` 的等价测试形状）。
2. **幂等 create**：同 root 第二次 → 不新增事件、`workspaceId` 相同、`created: false`。
3. **realpath 判重**：经符号链接指向同一目录的路径 → 判为同一工作区（真建软链）。
4. **title 约束**：空/全空白 → 拒；重名 → 拒。**两层分工要说清**：schema 管结构、fold 管值——
   所以「落盘前拒」是**试折叠**拒的（不是 schema），而**手写进日志**的空 title 走 fold 的
   「拒应用 + 记 failures」**且整表仍可读**（自审发现的反例：初版把判空放在 schema 的 `min(1)` 里，
   一条手写 `title: ""` 让 `restore` 抛 `corrupt` → 整个注册表不可读；已改成值只在 fold 判）。
   样本还包括：空 `workspaceId` / 空 `root` / 空 `before`。
5. **顺序**：`reordered(before=X)` 插到 X 前；省略 `before` → 末尾；非法锚点 → 拒 + 记。
6. **取消登记**：`unregistered` 后不出现在列表里、`root` 索引被清（同 root 不会再解析到墓碑）；
   再次 `create` 同 root → **新 `workspaceId`**（墓碑语义，理由见下节「取消登记的墓碑语义」）。
7. **版本头**：超版本 fail loud、ENOENT → 空注册表、**中间行**损坏 → throw（与 `MemoryLog` 三条同款）；
   **末行**残缺（torn tail，物理写一半）→ **容忍丢弃**——log-io 与会话存储 `jsonl.ts` 对齐同一套 IO 纪律
   （纪律全文见 `spec/jsonl-store.md` 演进节：append 前末字节无换行先补一个，把残行隔成独立行）。
   另加一条工程边界：日志被外部写坏留了 **seq 跳号**（`1,2,4`）→ 新事件取**末条 +1**（`5`），
   不重复既有 seq（自审发现初版用 `events.length + 1` 会撞号）。

**真跑（CLI）**
8. `daluo workspace add <dir>`（两个不同目录）→ `daluo workspace ls` 按序列出；
   `rename` / `move` 后再 `ls` 顺序与标题如期变化。
9. `daluo workspace remove <dir>` 后：**再 `ls` 不含它，且那个目录的 `.daluo/sessions/*.jsonl` 一个都没少**
   （这是 dsh "retaining files and Sessions" 的直接判据，必须真查文件数）。
10. 该命令**不需要 LLM 凭证**（与 `daluo ls` / `usage` 同组，放在凭据引导之前）——真跑验证无 key 可用。
11. **注册表本身读不了**（中间行损坏 / 超版本）→ CLI 给一行可读错误 + exit 42，**不是原始堆栈**
    （`WorkspaceLog.restore` 在 try 之外炸栈是缺陷——本地状态命令不该让用户看 Node stack）。
12. **跨进程（= 跨实例）8 个并发 `create`**：每个实例各持一份、同时 append ⇒ 磁盘上 `seq` 严格 `1..8`
    无重复、`list()` 八条全在、`state.failures` 为空（`workspace.test.ts` 的「★ 跨实例 8 个并发 add」）。
    这条是 issue #40 的判据：改前现场是 `[1,2,3,4,4,4,5,6]`（撞号 ⇒ 整表 corrupt）。

**变异记录**（本仓纪律：每条变异必须让某条测试**转红**，且用**断言式**工具——
命中必须恰好 1 次、还原后核 md5、结尾跑基线；三次「变异没生效 → 全绿 → 假记录」的教训见
`spec/web-transport.md` §5 末）：
**实测（2026-09-15，九条全部 exit=1、还原后核 md5、收尾基线 exit=0；①–⑤ 在自审修复后**重跑**过）**：
① 去掉 realpath → 1 红（软链判重）；② 去掉 `created` 的 title 唯一校验 → 2 红；③ `reordered` 忽略 `before` → **3 红**（自审复验时数出来的：除原有两条，新加的「空 before」回归样本也对这个变异敏感；初版记的 2 红是当时样本集的数）；
④ `remove` 顺手删掉该目录的 `.daluo` → 1 红（判据 9 的「文件一个都没少」）；⑤ 去掉 `create` 的幂等短路 → 2 红；
⑥ 去掉 fold 的空 `workspaceId` 校验 → 1 红；⑦ 去掉 fold 的空 `before` 校验（退化成「锚点不存在」文案）→ 1 红；
⑧ `seq` 改回 `events.length + 1`（跳号日志撞号）→ 1 红；⑨ CLI `--before` 缺值静默当末尾 → 1 红；
⑩ **`在锁内` 直通**（去掉跨进程锁）→ 判据 12 那条红（2026-11-16 真验；这是 #40 的变异）。
**⑤ 如实记**：它的红**不是**「写出了新 id」，而是 fold 的 root 判重把事件拒在落盘前（试折叠抛错）——
即防线不止一道（幂等短路是第一道，root 判重是第二道），这正是决策 4 想要的效果。

**取消登记的墓碑语义**（判据 6 的取舍）：`unregistered` 后 `root` 索引**清掉**（否则同 root 会解析到
已注销的 id），但 `workspaceId` 不复用（id 生成用随机/时间戳，不与既有 id 冲突）。
因此「重新 add 同一目录」得到**新 id**——这与判据 2 的幂等不矛盾（幂等只在**未注销**状态下成立）。
取这个语义是因为「注销 → 重新登记」在 UI 上是两件事（历史引用不该悄悄指向新登记项）。

## 独立自审（subagent）：fail 范围很窄，但有 1 条真行为缺陷

**判据与决策语义没有反例**：10 条判据与决策 1/2/3/5 逐条被独立复核（realpath 系列路径 `l1→l2→real` / `base/` /
`base//` / `base/./` / `base/sub/..` / 相对路径全部判同一项；墓碑不可被 CLI 寻址——`remove` 已注销项得
`找不到目标` + exit 42 而**不是**假成功；`foldWorkspaceRegistry` 两次折叠深比较相等、增量 fold 对 200 次
伪随机移动与全量 fold 深比较相等）。fail 在「spec 的承诺与同期代码不符」，其中一条是行为缺陷：

| 自审发现 | 实质 | 修法 |
|---|---|---|
| **1a（真缺陷）** 手写 `title: ""` 让**整个注册表不可读** | schema 的 `min(1)` 在 `restore` 时抛 `corrupt workspace log`，把整表打成不可读——**正是决策 4 自己说更严重的那个失败** | schema 只管结构（`z.string()` 不顾长度），值合法性**只在 fold 判一次**（决策 4）；顺带删掉 `rename` 里的重复判空 |
| **1b** 「同一进程内串行化」说大了 | 串行化是**按实例**的：两实例 `restore` 同一文件 → 磁盘上两条 `seq:1` | 措辞改准（决策 6）+ 类注释写明「同 file 须共享同一实例」（`MemoryLog` 早有此约定，本模块初版漏写） |
| **②** `seq = events.length + 1` | 日志被写坏留跳号（`1,2,4`）→ 新事件撞号 | 改「末条 + 1」；`MemoryLog` 同款一并修 |
| **1d** CLI `move --before`（缺值）静默当「移到末尾」 | 与「锚点为空则拒」不符 | CLI 报错 + exit 42（新增判据） |
| **1e** CLI `add --title`（缺值/空串）静默回退 basename | 与 1d 同类漏网：显式给的空值被改写成「未传」，用户以为改了名 | CLI 报错 `--title 缺值` + exit 42（与 1d 对称的判据） |
| **1c** spec 引 `memory.ts:227-256` 已失效（**同一次迁移**造成） | 指针漂移 | 改为 `155-183`；dsh 指针也按自审核对改正到 JSDoc 行（引用句子在 JSDoc，`:N` 是其下的 `@Remote` 行） |

**自审同时证实的（独立于我的自述）**：IO 抽取**零行为漂移**——把迁移前实现从 `git show` 取出与新的
`log-io.ts` 做了 12 例差分（损坏行行号、超版本文案、ENOENT、空/仅版本头/无尾换行/空行夹杂、写路径字节对比、
父目录自愈），12/12 相同；**试折叠无漏洞**——`structuredClone` 真隔离（改克隆不动真状态）、被拒事件**字节级**确认未落盘、
单实例内 23 次交错 append 的磁盘 seq `1..23` 连续且与新实例重放深比较相等。

> 教训（写进 `MEMORY.md`）：**「值校验放 schema 还是放 fold」不是风格问题**——它决定坏数据是
> 「一条被拒 + 全表可读」还是「全表不可读」。凡有 fold 拒应用机制的日志，schema 就该只管结构。

## Out of Scope（本文不排，附理由）

1. **HTTP 端点**（`/workspaces` 的增删改查）：与 `spec/web-desktop.md` 的「API 面」一起做。
   理由：现在单做会得到半截 API（没有会话级接口、没有鉴权以外的权限模型），
   属 `spec/roadmap.md:18` / `CLAUDE.md:12` 的「不铺空壳」。
2. **会话级事实**（会话 rename / fork / archive / 排序）：M1-3。**边界写在这里**：
   dsh 把 `insertSessionBefore` / `archiveSession` 放在 workspace controller 里
   （`.scratch/dsh-latest/packages/api/workspace-controller/src/index.ts:97,107` = `@Remote` 行，已核对），
   但 daluo 的**单一真相原则**（每个实体一份日志）指向「会话的事实写会话日志」。
   今天 `daluo ls` 本来就对每个会话做全量 `EventLog.restore`（`packages/cli/src/ls.ts:51`），
   故把会话级事实留在会话日志**不新增**这类成本；真成了瓶颈，去处是派生索引
   （`spec/derived-index.md`），**不是**第二份真相。M1-3 落地时按此定案。
3. **多用户 / 权限分层**：注册表属于本机用户（`~/.config/daluo`），不引入账号体系。
4. **跨进程并发写**：2026-11-16 已做（issue #40，见决策 6）——剩下的边界是「锁是建议性的、按 pid 判活」，
   不是「不做」。
5. **目录不存在时替用户创建**：`create` 只登记**已存在**的目录（决策 2），不隐式建目录。
6. **watcher / 热更新**：注册表变更的通知走 M1-1b 已有的「按 seq 跟随」模式（`spec/web-transport.md` §5），
   本里程碑不做文件监听。
