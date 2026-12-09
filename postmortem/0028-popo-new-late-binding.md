# 0028 — POPO 迟到回复在 /new 后恢复旧会话绑定

> 冻结于 2026-12-08。GitHub #150 用真实 `PopoBridge` + 延迟 `chat()` 稳定复现：`/new` 后状态为空，
> 旧回合 resolve 后又出现旧 `logFile`。体例见 `spec/postmortem.md`。

## Executive summary

`/new` 必须绕过每会话队列，才能在一个长回合进行中立刻清掉绑定；但普通消息回合结束时无条件把
`result.logFile` 写回 `state`。旧回合的迟到完成因此覆盖了 `/new` 刚清掉的状态，下一条消息继续旧会话。
修复是给每个 POPO 会话加 generation：回合开始时捕获，`/new` 递增，回合完成后代际变了就跳过写绑定；
写绑定之后也复核一次，防 `/new` 恰好插在 `state.put` 的异步写盘中间。

## Impact

- 影响面：POPO `/new` 与任何在途普通消息重叠的聊天；长回合越慢越容易命中。
- 严重度：高。用户明确要求开新会话，系统却恢复旧会话，导致上下文串线、旧会话继续增长。
- 未波及：普通消息串行队列、命令不被队列阻塞、审批/提问转发、旧回复投递。

## Timeline

- 2026-12-07：GitHub #150 报告 `/new` 后旧回合 resolve 又写回旧 `logFile`。 [证据: file packages/plugin-popo-channel/test/bridge.test.ts:204]
- 同日：定位到 `/new` 直接 remove，`process()` 无条件 put，二者没有代际检查。 [证据: file packages/plugin-popo-channel/src/bridge.ts:272]
- 2026-12-08：新增红测；修复为每会话 generation + 写前/写后复核。 [证据: file packages/plugin-popo-channel/src/bridge.ts:214]
- 同日：plugin-popo 全套 96/96 通过，README `/new` 语义同步。 [证据: file packages/plugin-popo-channel/README.md:20]

## Root cause

**共因：控制命令绕队列后，长回合的完成结果没有版本约束。** 绕过队列是 `/new` 能立即生效的必要条件，
但旧回合仍握有「写绑定」的权利；没有 generation，旧结果无法判断自己是否已被新命令作废。正确形态是：
每个会话有一个单调代际，所有会改绑定的异步回合都在完成时校验代际，控制命令递增代际。

为什么此前没抓到：既有 `/new` 判据只测「没有在途回合时清空 + 下一条开新会话」；没有覆盖命令与长回合重叠。

## Guardrails added

- 每会话 `generations` 单调递增；`process()` 开始时捕获代际。
- `/new` 先递增代际，再 remove 绑定。
- 回合完成后代际未变才 `state.put`；put 后再复核，若期间发生 `/new` 则 remove 回滚。
- `/new` 期间 `cleared` 标记隐藏旧内存绑定；立即 `stopWatch` + 清 pending；watcher 回调按 generation 拒绝旧事件。
- 判据：旧回合 pending 时 `/new`，迟到完成不恢复绑定；`remove` 未落盘窗口内新消息不续旧绑定；旧 watcher 迟到 ask 不吞新问题；下一条消息创建不同 `sessionFile`。
- README `/new` 说明同步；TODO `U-51` 与本文留档。

## Lessons

1. **绕队列的控制命令要和异步回合共享版本号**：否则旧结果会覆盖新命令。
2. **写状态前后都要复核代际**：异步写盘期间仍可能插入 `/new`。
3. **测试必须覆盖「命令与长回合重叠」**，只测串行顺序不能证明控制命令的即时语义。
