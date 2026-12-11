# 0060 — 并发 queue add 写坏会话日志

> 冻结于 2026-12-08。GitHub #118 用同一会话 8 个并发 CLI `queue add` 进程复现：
> 日志出现重复 seq，`queue ls` 报 corrupt session。体例见 `spec/postmortem.md`。

## Executive summary

`daluo queue add/rm/steer` 只做 `liveWriterPid` 预检，然后在没有跨进程互斥的情况下各自
`EventLog.restore` 再 append。多个进程能同时通过预检、算出同一个下一 seq，把 JSONL 写成重复序号。
修复是用短临界区 `withFileLock` 串行化 queue 读改写，并在锁内检查 `liveWriterPid`；AgentRunner 只在 claim 写者锁的瞬间持同一 file-lock。

## Impact

- 影响面：并发 CLI queue 写入、脚本化批量入队；日志损坏后历史/队列都不可读。
- 严重度：高（会话真相损坏）。不是丢一条队列，而是整份 JSONL 被判 corrupt。
- 未波及：单进程 queue 操作、运行中 AgentRunner 写者锁、队列事件语义。

## Timeline

- 2026-12-07：GitHub #118 报告 8 进程并发 queue add 后日志重复 seq。 [证据: file packages/cli/test/queue.test.ts:105]
- 2026-12-08：定位只查 liveWriterPid、restore→append 无互斥。 [证据: file packages/cli/src/queue.ts:50]
- 2026-12-08：claimWriterLockOrThrow 包住读改写并 finally 释放。 [证据: file packages/cli/src/queue.ts:56]
- 2026-12-08：8 进程真 CLI 判据转绿；全量 8442 项（3 个并行抖动单跑 101/101 绿）。 [证据: file packages/cli/test/queue.test.ts:105]

## Root cause

**共因：把“检查有没有写者”当成“我自己占住了写者位”。** `liveWriterPid` 只是瞬时读锁文件；
两个进程都在对方建锁前读到空，于是各自 restore 并 append。EventLog 的进程内/同文件闸只能保护
同一进程内的实例，跨进程仍需写者锁做原子占位。

为什么此前没抓到：既有 queue 测试是顺序调用；跨进程写者用例是“先持锁再调用”，只验证拒绝，
没有让多个 queue 进程同时穿过预检。

## Guardrails added

- 新增 `withEventLogWriteLock`（fileLock→logLock，已持 log 锁则就地执行）与 `appendEventLocked`，所有直写点锁内取号。
- queue、服务端写路由与 TeamService 共用 file-lock；Runner 仅在 claim 时持它，边界按 `userSeq-1` 锚定。
- ls 拆到 `queue-view.ts`，replayFile 纯只读；memory 日志跳过 file-lock。
- 外部队列写遇到运行中 Runner → 原话 + exit 42 / HTTP 409；
  同 pid 只有 live 实例已发布（runningLogs.has）才允许，堵住 Runner 启动窗口。
- ls 用 replayFile 纯只读，残行不截断、不写 .repairs。
- memory: 日志跳过 file-lock，零磁盘嵌入会话在只读 cwd 也能跑。
- Runner 的 plan/user「取号→append」整体进 withLogLock，防止与 live /queue 抢号。
- 判据：8 add、8 ls、CLI↔serve、chat↔queue、Runner 启动窗口、ls 残行只读、
  runner 取号竞态、100 并发 appendEventLocked、锁内重入、team×queue；
  core+CLI+server+team 全量 8442 项（3 个并行抖动单跑 101/101 绿）。
- `spec/input-queue.md` 同步；TODO `U-83` 与本文留档。

## Lessons

1. **预检不是占位**：跨进程读改写必须原子拿锁。
2. **锁范围要覆盖 restore 到 append**：只锁 append 仍会算错 seq。
3. **失败要干净**：拿不到锁直接 42，不写半截。
4. **并发判据要用真进程**：同进程 Promise.all 测不出跨进程 TOCTOU。
