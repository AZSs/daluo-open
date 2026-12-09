# 0039 — 终端并发 send 覆盖共享等待

> 冻结于 2026-12-08。GitHub #139 用真实 PTY 稳定复现：并发两条 send，首条 1200ms timeout，
> 第二条提前 `stdin_read`，输出互相串收。体例见 `spec/postmortem.md`。

## Executive summary

`TerminalSession.send()` 每次调用都建一个等待，但会话只有一份 `active/sentinelWait`。两个 send 并发时，
第二个覆盖第一个的回调，两条命令又都写入同一 stdin，导致首条等满 timeout、第二条提前被共享哨兵结掉。
修复是在写入前加并发门：同一会话有在途 send/等待时，第二次立即抛 `TerminalSendBusyError`，tool 层转成
`kind:'error'`。同时拆开提示符与哨兵的等待：提示符只服务首屏/`waitForPrompt`，send 只认真哨兵；每 send 唯一 token，
只有匹配哨兵才结算对应操作。`waitForPrompt` 在 send 在飞时立即忙；send 等哨兵时禁用 idle 兜底；已退出会话 send/waitForPrompt 立即 session_exit；cancel 显式 cancelled 且带 owner 归属；
哨兵 token 随机不可猜，同块多枚都保留。

## Impact

- 影响面：任何对同一 TerminalSession 并发 send 的调用方（工具/脚本/多标签）。
- 严重度：高。结果归属错、输出串收、首条无故 timeout；用户会看到两条命令混在一起。
- 未波及：串行 send、write、signal、waitForPrompt、dispose；既有真 PTY 判据保持绿。

## Timeline

- 2026-12-07：GitHub #139 报告并发 send 首条 timeout、第二条 stdin_read。 [证据: file packages/terminal/test/session.test.ts:213]
- 同日：定位到 `send()` 无并发门，共享 `active/sentinelWait` 被第二次调用覆盖。 [证据: file packages/terminal/src/session.ts:670]
- 2026-12-08：加 `TerminalSendBusyError` 并发门；tool 捕获转 kind:error。 [证据: file packages/terminal/src/tool.ts:198]
- 同日：完整套件又暴露提示符标记误结 sentinel 等待；拆开两类等待。 [证据: file packages/terminal/src/session.ts:501]
- 同日：真 PTY session/tool 判据全绿；terminal 63/63，连跑 3 次。 [证据: file packages/terminal/test/terminal-tool.test.ts:194]

## Root cause

**共因一：共享等待结构没有并发约束。** `active/sentinelWait` 是单槽状态，但 `send()` 可以重入；第二个调用
覆盖第一个，两个命令又都写 stdin，结果既无法区分输出，也无法保证哪个哨兵属于哪条命令。

**共因二：提示符与哨兵两种语义混在一个等待上。** `ingest()` 在提示符分支也触发 `sentinelWait`。上一条命令
的提示符可能在本条 send 之后到达，于是本条 send 被提前结在半截回显上。规格本来就要求 send 认哨兵、不认
提示符；实现没有守住这条线。

为什么此前没抓到：既有测试都是串行 send，且多数在空闲时调用；没有在飞窗口，也没有在完整套件负载下让
上一条提示符迟到后紧接着发下一条。

## Guardrails added

- `send()` 写入前检查 `active !== null`，并发立即抛 `TerminalSendBusyError`，不写 stdin/哨兵。
- terminal tool 捕获该错误，模型面得到 `kind:'error'`，不是未分类异常。
- 提示符只结 `markerWait`（首屏/`waitForPrompt`）；send 的 `sentinelWait` 只由 token 匹配的真哨兵触发。
- `waitForPrompt` 在 `active !== null` 时抛 `TerminalSendBusyError`，不清 send 的共享等待。
- send 等真哨兵期间禁用 `inferred_idle`；已退出/关闭会话 send/waitForPrompt 立即 session_exit，不建空等待。
- `cancel()` 发 SIGINT 后立即以 `cancelled` 结算当前操作；owner 不匹配（旧句柄）返回 false。
- 哨兵 token 用随机值，命令无法伪造；sanitizer 同块多枚 token 全部保留。
- dispose 一开始就置 `closed`：即使宽限到期进程不吐 exit，send/waitForPrompt 也快返。
管道档 dispose 不因 `closed` 早退：内部 `deliverSignal(...,force=true)` 绕过 closed 强制发 SIGTERM/SIGKILL；
强制 `loadPty=null` + `exec sleep 60` 的真进程判据确认无孤儿（不靠 stdin EOF）；
PTY 宽限到期同样升级 SIGKILL，并在 kill 前快照全部后代；shell 与前台子进程都杀，不留孤儿。外部 SIGINT 立即 cancelled；`atPrompt` 让后到的 waitForPrompt 命中；
readOutput 以别的 token 哨兵的**归一化后**块内偏移为边界：同块（含 CRLF）也只留哨兵之后正文。
PTY 与管道 dispose 都先快照后代；shell 先退也补 SIGKILL，后台孤儿不残留。
- 判据：真 PTY 并发第二次立即拒；首条 `stdin_read` 且含 A、B 未执行；后续 C 可发；迟到哨兵不结下条；
  `waitForPrompt` 忙；长静默命令不被 idle 提前结；已退出 send/waitForPrompt 立即 session_exit；
  cancel 立即 cancelled 且旧句柄不打断新 send；伪造哨兵不能提前结；tool 面返回 error；
  sanitizer 保留多枚 token；PTY/管道 dispose 都真杀 shell 与前台子进程。
- `spec/web-terminal.md` 同步；TODO `U-62` 与本文留档。

## Lessons

1. **单槽等待必须有并发门**：没有门就一定会被第二个调用覆盖。
2. **写入 stdin 前拒绝**：并发检查必须在产生副作用之前，不能先写再报错。
3. **提示符与哨兵不是同一种就绪**：混用会产生跨命令的迟到串扰。
4. **完整套件负载能暴露时序 bug**：单跑绿不代表并发/调度下成立。
