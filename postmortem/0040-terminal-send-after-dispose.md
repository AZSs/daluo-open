# 0040 — 终端 closed session send 等满 timeout

> 冻结于 2026-12-08。GitHub #138 用真实 TerminalSession 复现：dispose 后 send 等 401ms 才返回
> `session_exit`；缺省 30s timeout 时同样会空挂。体例见 `spec/postmortem.md`。

## Executive summary

`TerminalSession.send()` 在检查会话是否已关闭之前就创建了 `waitForReadiness()` 等待。`write()` 对 closed
会话静默 no-op，于是没有任何输出/哨兵来结算等待，只能等超时回调发现 `state.kind === 'exited'`。修复是在
建等待前检查 `closed`/`state != running`，立即返回 `session_exit`。该修复已随 #139 的 `be9721ee` 落地；
#138 补专项判据与归档。

## Impact

- 影响面：dispose/close 之后误调 `send()` 的所有调用方；默认 30s 下会挂满 30 秒。
- 严重度：中高。工具调用方可能无谓阻塞，且 `active` 被占用会挡住后续操作。
- 未波及：正常 send、dispose 本身、write、read、signal；关闭后 `waitForPrompt` 同样快返。

## Timeline

- 2026-12-07：GitHub #138 报告 dispose 后 send 等 401ms。 [证据: file packages/terminal/test/session.test.ts:357]
- 2026-12-08：#139 修复 `send()` 建等待前的 closed/exited 检查，随 `be9721ee` 合入。 [证据: file packages/terminal/src/session.ts:675]
- 2026-12-08：真实模块复现 `elapsed=0 / session_exit / exited`；补 #138/#139 专项断言。 [证据: file packages/terminal/test/session.test.ts:357]

## Root cause

**共因：闭会话的事实只在超时路径被观察。** `send()` 假定会话仍可写；但 `write()` 对 closed 静默返回，
而 `waitForReadiness()` 没有入口快路径。关闭状态本应在产生任何等待之前就成为返回值。

为什么此前没抓到：既有 dispose 用例只验证“之后再写没有输出”，没有对返回值/耗时做断言；调用方也默认
不会在关闭后 send，误用路径缺判据。

## Guardrails added

- `send()` 在创建等待前检查 `state.kind !== 'running' || closed`，立即返回 `session_exit`。
- `waitForPrompt()` 同样对已退出会话立即返回，不建空等待。
- 判据：显式 400ms timeout 与缺省 timeout 两次 send 均 <100ms；`sessionStatus.kind` 必须为 `exited`。
- `spec/web-terminal.md` 补“关闭后立即 session_exit”；TODO `U-63` 与本文留档。

## Lessons

1. **闭会话检查要放在建等待之前**：超时不是状态发现机制。
2. **静默 no-op 的写入口必须有配套的返回契约**：否则调用方只能等超时。
3. **误用路径也要有判据**：只测“没有再写”不足以证明“立即返回”。
4. **复现要量耗时与状态**：只断言 waitReason 会漏掉“等满 timeout 才得到它”。
