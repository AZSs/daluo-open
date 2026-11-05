# JSONL 落盘纪律：三种真相日志的同一套 IO

> 落 `TODO.md` 的 **`G3-30`（余两件）** 与 **`G3-09`**。上游出处：`G3-30` = `I#28` / `I§4#2-3`；
> `G3-09` = `F§3#20` / `D§19`。同源合集 **`P0-27`** = 上游「JSONL 崩溃安全的**四个细节**」
> （`spec/agent-parity.md:666-677`），四条到本片**全部有交代** —— ① header 与首事件同次 append = 本片；
> ② 分片为真相 = 本仓不适用（等价物 `spec/no-second-truth.md`）；③ 记录器不抛 = `G3-32`+`G8-24`（2026-10-10）；
> ④ 单事件体积上限 = `G3-34`（2026-10-09，同源 `P0-29`，已勾） ⇒ `P0-27` 本条**一并勾选**。

## Problem Statement

本仓有**三种独立的真相日志**（会话 / 记忆 / 工作区注册表），它们的 schema 与 fold 各自独立，
但「首行版本头 + append-only + fsync + 写失败回滚不留半行 + torn tail 隔离」与
「读侧：ENOENT → 空、超版本 fail loud、损坏行 throw、末行物理残行容忍丢弃」这**两段纪律是同一套**
（`log-io.ts:2-9` 自己写下的判断）。于是它被实现成了**两处**：

| | 会话日志 | 记忆 / 工作区注册表 |
|---|---|---|
| 模块 | `jsonl.ts` | `log-io.ts` |
| 写入口 | `appendEvent` / `appendEvents`（`jsonl.ts:144` / `:133`） | `appendEventLine`（`log-io.ts:26`） |
| 读入口 | `loadEvents` / `loadEventsDetailed`（`jsonl.ts:416` / `:295`） | `loadEventLines`（`log-io.ts:75`） |

而这两处**已经漂移**（勘察实测，2026-10-12）：

1. **版本头是两份实现**：`jsonl.ts:17` 的私有 `versionHeader()` 与 `log-io.ts:18` 的导出
   `versionHeaderLine()` 是同一句话的两次书写 —— 而 `log-io.ts:2` 恰恰自称「**同一 IO 纪律的单一来源**」。
2. **「版本头与首事件同次 append」只在会话那条路径成立**：
   - `jsonl.ts`：版本头（`:179`）、torn tail 补换行（`:185`）**并入同一个 payload**，`handle.write(...)` **一次**（`:188`）；
   - `log-io.ts`：版本头单独一次 `handle.write`（`:39`）、补换行单独一次（`:43`）、事件行再一次（`:45`）
     ⇒ **最多三次 write**。后果：空文件首次 append 存在「**只写了版本头就崩**」的窗口
     （留下一个 header-only 文件：有头无内容，且读侧会把它当「0 事件的空日志」**静默**接受）。
3. **失败路径的句柄纪律**：两处都是「`open` → `stat()` → `try{…}finally{close}`」的形态
   （`jsonl.ts:164-165`、`log-io.ts:30-36`）—— `stat()` 在 **try 之外** ⇒ 它抛错时句柄**不会被关闭**。
4. **`G3-09` 的两条性质全仓无判据**：「写失败回滚到写前 size」与「回滚失败不吞掉原始写错误」
   （`grep` 实测：`packages/*/test` 里 0 命中，只有 `jsonl.test.ts:162` 一句场景注释）。
   「torn tail 只容忍最后一行」**已覆盖**（`torn-tail.test.ts` 会话侧、`log-io.test.ts:76/82/99` 记忆侧）。

## 参考语义（逐条带 `文件:行号`）

1. **会话日志的落盘形态**（对的形态，本片以它为基准）：
   `jsonl.ts:158` `appendLines` → `:178-186` 把「版本头」「torn tail 分隔换行」并入 `payload`
   → `:188` **单次** `handle.write(payload + lines.join(''))` → `:189` **单次** `handle.sync()`
   → `:192-193` 回传 `{dev,ino,size}` 供下次校验。
2. **失败回滚**：`jsonl.ts:194-203` —— `finally` 里 `if (!success) await handle.truncate(before.size)`，
   回滚自身抛错被 `catch {}` 吞掉，**原始写错误照常向上抛**。`log-io.ts:48-57` 同形。
3. **记忆 / 工作区日志的落盘形态**（漂移处）：`log-io.ts:36` `stat()` → `:39` 写版本头 → `:43` 补换行
   → `:45` 写事件 → `:46` `sync()` → `:48-57` `finally` 回滚 + `close()`。
4. **版本头语义**：`jsonl.ts:14` `DALUO_FORMAT_VERSION`、`:22` `parseVersionHeader`
   （导出、供 memory 层复用）；`jsonl-store.md` §1 定「首行不是事件」。
5. **读侧边界**：`jsonl.ts:295` `loadEventsDetailed`（`:220` 注释定容忍范围：仅末个有内容行 + JSON 解析失败 +
   前面已有完整事件作锚）、`log-io.ts:75` `loadEventLines`（`:63-69` 同口径）。
6. **`.repairs` 账本有意不叫 `*.jsonl`**：`jsonl.ts:698`（全仓 6 处按 `endsWith('.jsonl')` 枚举会话）。
7. **三种日志的路径来源**：`project-paths.ts:29` `sessionsDirOf` / `:39` `makeNewSessionLogFile`（会话）、
   `:46` `projectMemoryFile` / `:51` `globalMemoryFile`（记忆）、`:119` `globalWorkspaceRegistryFile`（工作区）。
8. **派生索引不是真相**：`spec/no-second-truth.md`（`G3-35`，`ca84b04`）—— 本片引用它、不重造。

## Solution

### 决策 1：落盘 = **一次 `write` + 一次 `sync`**（版本头与 torn-tail 分隔换行一律并入同一 payload）

两个写入口都必须遵守：`payload` 先拼好（版本头 / 分隔换行 / 事件行），再 `handle.write(payload)` 一次。
这条把「空文件首次 append」的崩溃窗口从「header-only 文件」缩到**不存在**
（进程若在那一次 write 中途死，落盘要么 0 字节、要么「头 + 完整事件」——两者读侧都有准确语义：
前者 = 空日志，后者 = 1 条事件；**不存在「有头无内容」这个第三态**）。

### 决策 2：版本头生成**单一来源** —— `jsonl.ts` 导出 `versionHeaderLine()`

`jsonl.ts:17` 的私有 `versionHeader` 改名为 `versionHeaderLine` 并加 `export`（**同行改、行数不变**——
该文件被 3 份 spec 按 `file:line` 引用，见「边界」）；`log-io.ts` **删掉自己那份**，改为从 `./jsonl.ts` 导入。
⇒ 「同一句话只写一次」，`log-io.ts:2` 的自述从此为真。

### 决策 3：`open` 成功之后的一切都在**同一个 `try/finally`** 里（失败必 `close`、必回滚）

把 `stat()`（以及 `jsonl.ts` 的身份校验分支）挪进 `try`，让 `finally` 的 `close()` 覆盖
「open 成功后的每一条失败路径」。⇒ 不存在「打开了却不关」的抛错路径。

### 决策 4：真相日志种类注册表 `JSONL_LOGS` + **双向穷尽**守卫

在 `log-io.ts` 里落一张 `JSONL_LOGS: readonly JsonlLog[]`，三条目（会话 / 记忆 / 工作区），每条含
`{ kind, pathSources, writeEntries, readEntries, disciplines }`；`disciplines` 是**七个纪律点逐条表态**：

| 纪律点 | 含义 |
|---|---|
| `headerInSameWrite` | 版本头与首事件在**同一次** write 里 |
| `singleWritePerAppend` | 一次 append 只有一次 write |
| `tailSeparatorInSameWrite` | torn-tail 分隔换行并入同一次 write |
| `rollbackOnFailure` | 写失败回滚到写前 size |
| `closeOnAnyFailure` | open 成功后任何失败都 close |
| `identityCheck` / `sizeLimit` | 有 / 无 + **理由**（本仓有意只在会话日志做的两件；上表共 6 行 = 7 个点） |

守卫（`packages/core/test/session/storage/jsonl-logs.test.ts`）做**两向相等**：
检测器从 `jsonl.ts` + `log-io.ts` 源码里实测出「`append*` / `load*` 形态的导出」⇄ 注册表里被认领的集合
——**漏一条即红、凭空多一条也即红**。这条防的是「以后又加第 4 种日志 / 又加一个写入口而没人给它表态」
（本片漂移的成因正是「第二处出现时没人对照第一处」）。

### 决策 5：`G3-09` 收口 —— 回滚与容忍边界**钉住**（判据为本片新增，**红由变异证**）

「回滚到写前 size」「回滚失败不吞原始写错误」「torn tail 只容忍最后一行」三条**性质本来就成立**
⇒ 本片不修它们，只**钉住**（两处路径各一条），并在「演进」节如实写明**这几条无先红**。

## 边界（有意不做，逐条给理由）

- **`FileIdentity` 只属会话日志**：它的存在理由是「`EventLog` 是**长驻内存态**，磁盘被外部替换会造成
  内存/磁盘静默分叉」（`jsonl.ts:66-78`）。记忆 / 工作区注册表的写者是**一次性命令进程**（无长驻内存态可比对）
  ⇒ 登记 `identityCheck: '无：…'`（以「无：」开头的理由串），**不为对称而加**。
- **体积上限只属会话日志**：`assertEventSize`（`G3-34`，`spec/event-size-limit.md`）管的是「控制型 64 KiB /
  12 个载荷型 2 MiB」——那是**工具结果进日志**的面。记忆 / 工作区事件由各自 zod schema 天然有界
  ⇒ 登记 `sizeLimit: '无：…'`（以「无：」开头的理由串）。
- **`jsonl.ts` 必须零位移**：它被 `spec/repair-observability.md`（`:17/:21/:22/:35/:37/:38/:151/:159`）、
  `spec/session-replay.md`（`:22/:39/:40/:41/:81`）、`spec/session-log-inspect.md`（`:13/:31/:34/:37/:40/:41/:44`）
  按 `file:line` 引用 ⇒ 本片只动 `:17`（函数签名行）与 `:179`（调用点），**增删行数 = 0**。
  （`log-io.ts` **无任何** `file:line` 引用 ⇒ 可自由改。）
- **「恢复时以分片为真相、索引只当缓存」**（`G3-30` 余件②）**本仓不适用**：全仓无「分片 / 日志轮转」概念
  （一种日志 = 一个文件）。本仓的**等价物**是「派生索引不得进真相路径」，**已由 `G3-35`
  （`spec/no-second-truth.md`）的传递闭包守卫覆盖** ⇒ 如实登记不做，指路给已有守卫。
- **不改 `atomic-file.ts`**（`:68-90`）：那是「原子替换」，不是 append —— 语义不同、不该套这条纪律。
- **不改 `.repairs` 旁路账本**（`jsonl.ts:708-720`）：它是**旁路**（`G3-32` 已把它的失败语义收成
  `safeSideChannel`），本片不动。

## Testing Decisions（设计 17 项 ⇒ 实测 **24 条用例**，2 个新文件）

手法（**已实测**，见 `.scratch/g3-30-2026-10-12/勘察.md` 结论 5）：`node:fs/promises` **不导出**
`FileHandle`，但句柄实例的原型是**共享**的 ⇒ 用 `Object.getPrototypeOf(await open(p,'w'))` 取到原型、
对 `write` / `stat` / `close` 打**计数 + 故障注入**补丁，**不需要 mock 整个模块**。
补丁在 `afterEach` 还原（本仓「模块级接缝测试之间必须还原」纪律）。

### 文件 1 `packages/core/test/session/storage/jsonl-io-discipline.test.ts`

1. ★ 会话日志空文件首行 ⇒ 恰 **1** 次 write，且那一次的内容**同时含**版本头与事件行
2. ★ **记忆/工作区日志空文件首行 ⇒ 恰 1 次 write**（**本片先红**：现为 2 次）
3. ★ 有内容且末字节是换行 ⇒ 恰 1 次 write
4. ★ **torn tail（末字节无换行）⇒ 恰 1 次 write**（**本片先红**：现为 2 次）
5. ★ 批量 `appendEvents` 三行 ⇒ 恰 1 次 write（钉住既有形态，防将来「改回逐条」）
6. ★ write 失败 ⇒ 落盘内容**回滚到写前 size**（一个字都不留）、且抛出的是**原始写错误**
7. ★ sync 失败（write 已成功）⇒ 同样回滚到写前 size（写出去的字节被撤回）
8. ★ 回滚自身失败（`truncate` 抛）⇒ 仍抛**原始写错误**（不是回滚错误）
9. ★ **open 成功后 `stat` 抛 ⇒ 句柄必须被 close**（**本片先红**：两条路径都漏）
10. 成功路径 `close` 恰一次（不双关）
11. ★ **读侧容忍边界两路径一致**：同一批语料（末行残行 / 中间行损坏 / 末行 schema 非法）喂两条读路径，
    结论逐条一致（容忍 ⇄ 容忍、fail loud ⇄ fail loud）

### 文件 2 `packages/core/test/session/storage/jsonl-logs.test.ts`

12. ★ 双向穷尽：检测器实测的「`append*`/`load*` 导出」集合 ⇄ `JSONL_LOGS` 认领集合 **两向相等**
13. ★ 纪律点保真：**七个点每一条**都要表态；不做的值必须是**以「无：」开头的非空理由**（缺表态即红）
14. ★ 三条防塌陷自证：扫描面 ≥ 2 个模块 / 条目数 = 3 / 七个纪律点名齐全
15. 条目保真：`pathSources` 的函数名确实在 `project-paths.ts` 里导出；写/读入口名确实在指定模块里导出
16. 检测器自证 · 正例（喂一段合规模拟源码 ⇒ 认领集合正确）
17. 检测器自证 · 负例（喂一段多一个 `appendXxx` 的模拟源码 ⇒ **报得出**那一条）

## Out of Scope

- 「分片为真相」——本仓不适用（见「边界」），等价物由 `spec/no-second-truth.md` 承担。
- 记忆 / 工作区日志的**批量**写入口（现无消费方；出现时须回到本 spec 给 `singleWritePerAppend` 表态）。
- `log-io.ts` 与 `jsonl.ts` 的**代码合并**（合成一个模块）：两者的写入口参数面不同
  （会话侧有 `expected: FileIdentity` 与体积上限，两侧都真实存在）⇒ 合并会把「会话专有的两件」
  泄漏到记忆/工作区路径上。本片只收**版本头**这一处真正重复的语义。

## 演进

- **2026-11-01（Windows：回滚从「静默失败」变「必定落地」）**：`handle.truncate` 在 win32 上对**以追加模式
  （`'a'` / `'a+'`）打开的句柄**报 `EPERM`（探针实测：`a handle → EPERM`、`a+ handle → EPERM`、
  `a path → equal true`），而决策 5 的「回滚失败不吞原始写错误」让这个失败**被吞掉** ⇒ 写失败后残留半行，
  下次读日志会被当 torn tail 隔离。修法：回滚抽成 `session/storage/rollback.ts` 的
  `truncateForRollback(file, size, handle)` —— 先试句柄 `truncate`，失败退回**按路径** `truncate`
  （Windows 上实测可成，POSIX 行为不变），两条都失败才放弃；`jsonl.ts` 与 `log-io.ts` 同走这一处。
  **边界**：`repairTornTail`（`'r+'`）在 win32 上句柄 truncate 可用，未改。

- **2026-10-14（新建文件的权限位：同一种数据两条口径）**：`openForAppend` 用 `open(file,'a+')` ⇒ 新建时按
  `0o666 & ~umask`（通常 **0644**）落盘，而**同一个仓**里 `storage/atomic-file.ts:73` 与
  `session/writer-lock.ts:32` 早就是 `0o600` —— 于是**会话日志（真相）与旁路账本 `.repairs` 可被同机其它用户读**，
  一起落盘的原子文件却不行。修法：`openForAppend` 两处都带 `0o600`（`const FILE_MODE = 0o600`），
  一处覆盖所有走它的写入（会话日志 / 修复账本 / 旁路）。**边界（如实记）**：mode **只在建文件那一刻生效**
  —— 修复前写成 0644 的老日志**不追溯 chmod**（不静默改用户已有文件）。判据 +1（新建即 0600，**先红**）。

- **2026-10-12（本片，`G3-30` 余两件 + `G3-09`）**：`spec/jsonl-io-discipline.md`（新）。
  修 `log-io.ts` 的两次 write（决策 1）+ 版本头收成单一来源（决策 2）+ 失败必 close（决策 3）+
  落 `JSONL_LOGS` 注册表与双向穷尽守卫（决策 4）；`G3-09` 的「回滚」「容忍边界」由新增判据钉住（决策 5）。
  **先红读数**：`EXIT=1` / `Test Files 2 failed (2)` / `Tests 9 failed | 15 passed (24)` ——
  其中 **4 条**是本片真缺口（记忆侧 2 次 write ×2 + 句柄漏关 ×2），另 **5 条**来自尚为空的 `JSONL_LOGS` 桩
  （双向穷尽 / 逐条表态 / 防塌陷自证 / 条目保真 / 检测器负例）；**决策 5 的三条性质本就成立、无先红，
  红由变异证**（`G9-10` 先例：交付说明里必须点明）。判据实测 **24 条**（文件 1 17 + 文件 2 7）、
  变异 **10/10 真红**（kill matrix：每条至少打红一条判据、零存活）。
