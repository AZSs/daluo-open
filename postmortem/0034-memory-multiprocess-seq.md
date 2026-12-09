# 0034 — 真实多进程记忆锁重复 seq

> 冻结于 2026-12-08。GitHub #144 用 8 个真实 Node 子进程并发写同一 `memory.jsonl`，多轮压力中稳定
> 捕获过 `seq: 1,2,3,4,4,5…` 的重复序号。体例见 `spec/postmortem.md`。

## Executive summary

这次实际上是**两层缺陷叠加**。第一层：记忆日志的跨进程锁是手写的 `open(<file>.lock,'wx') + mtime`，
“陈旧锁接管”和“持有者释放”之间存在误删窗口；改用 core 的 `withFileLock`（owner token、进程启动标识、
原子接管、只删自己锁）后锁本身不再互斥破坏。第二层（真正的 P0）：`MemoryLog.restore()` 先读日志、
后 `stat` 记录 `已知字节`；如果另一进程恰在两者之间追加，水位会包含未被 events 读入的行，下一次
`追平盘上()` 误判已同步，按旧末条算 seq。修复是把已知水位改成**读前** stat，读期间追加会在下一次追平重放。

## Impact

- 影响面：真实多进程共用同一项目记忆文件的并发写入；seq 重复破坏 append-only 唯一序号、稳定排序与审计。
- 严重度：高。事件不丢、key 都在，但日志顺序事实已损坏，且不易被普通业务判据发现。
- 未波及：同进程单实例 chain、单进程 remember/forget、读侧修复残行；判据保持绿。

## Timeline

- 2026-12-07：GitHub #144 报告 8 子进程压力下偶发重复 seq，日志保留现场。 [证据: file packages/memory/test/concurrency.test.ts:90]
- 同日：定位到记忆锁手写 `wx+mtime`，陈旧接管与 finally 无条件 unlink 可能互删。 [证据: file packages/memory/src/memory.ts:403]
- 2026-12-08：切换为 `withFileLock`；新增“活 pid 老 mtime 不接管”确定性判据。 [证据: file packages/memory/test/concurrency.test.ts:78]
- 同日：新增 8 个真实 Node 子进程各写 10 条的端到端判据；seq 1..80 唯一连续，memory 215/215。 [证据: file packages/memory/test/concurrency.test.ts:90]

## Root cause

**共因一：把 mtime 当成锁持有者已经死亡的证据，并且释放时不认锁的主人。** 正确形态是锁内容带 owner
token + pid/启动标识，只接管确定死亡的持有者，释放时 token 对得上才删——即 `withFileLock`。

**共因二：内存快照与“磁盘水位”不是同一次读。** `restore()` 读完 events 后再 stat，把读期间新增的字节
记成已读水位。追平逻辑以“当前 size == 已知字节”判断无需重放，于是跳过了真正的新行，按旧末条算 seq。
正确水位必须来自读**之前**；读期间发生的任何追加都应在下一次写前被检测并重放。

为什么此前没抓到：旧判据用同一进程内两个实例，锁生命周期与 restore 窗口都由同一条事件循环调度；
没有真实子进程压力，也没有“读后追加”的确定性样本。换锁后单独跑 8 子进程仍能复现，才把第二层挖出来。

## Guardrails added

- 记忆锁统一走 `withFileLock`：owner token、进程身份、原子接管目录、只删自己锁；活进程永不按 mtime 接管。
- 等待上限 5s（1s 在 macOS 的同步 ps 探活下会被拖穿），拿不到锁明确失败，不静默无锁写入。
- `loadEventLines` 返回快照实际覆盖字节（残行修复时是有效前缀，且含 BOM 字节）；`MemoryLog.restore` / `WorkspaceLog.restore`
  与 `追平盘上()` 的已知水位都用这个值，追加/截断必定在下次追平被重放。
- 判据 ①：当前活 pid 的锁即使 mtime 超 10s，也不接管；写入失败且一条不落。
- 判据 ②：8 个真实 Node 子进程各写 10 条 ⇒ 磁盘 80 条事件，`seq=1..80` 唯一连续、80 个 key 齐全（连跑 5 轮）。
- 判据 ③：mock 在 restore 读后、记水位前插入另一条 append ⇒ 后续 remember 仍得到唯一连续 seq。
- 判据 ④：mock 在 refresh 重放期间插入另一条 append ⇒ 后续 remember 仍得到唯一连续 seq。
- 判据 ⑤：残行修复后追加等长合法行，让文件大小回到读前值 ⇒ 仍必须重放，seq 唯一连续。
- 判据 ⑥：BOM + 残行时快照字节必须含 BOM，且等于修复后的真实文件大小。
- `spec/a4-memory.md` 同步锁语义；TODO `U-57` 与本文留档。

## Lessons

1. **mtime 不是死亡证明**：陈旧锁接管必须看持有者身份与启动标识。
2. **释放要认主**：无条件 unlink 同名锁会删掉接管者的新锁，形成级联双持。
3. **跨进程锁要用真实进程测**：同进程双实例覆盖不到锁文件生命周期与调度窗口。
4. **快照与水位必须同源**：读完再 stat 会把未读入的字节误记为已同步。
5. **并发正确性最终看磁盘不变量**：seq 唯一连续是比“每个调用都返回成功”更硬的判据。
