# W-03 S10 对抗审查记录（adv-s10f）

- 日期：2026-11-29；被审提交：`b6c56077`；审查者：claude-code `adv-s10f`（执行受限，静态推演）。
- 结论：核心契约干净；**1 阻塞**（verify.ts 第 10 个生产点）+ 7 非阻塞。

## 阻塞（已修）

- `verify.ts:239` 的 `subagent/report` 是第 10 个生产写入点，未带 status/failureKind；「全部 9 个」的
  完成声明失真，且验证者失败在 `trace-tree` 里被无条件显示成 ok。
  修：verify 失败 report 加 `status:'failed', failureKind:'subagent-error'` + 判据；
  `trace-tree` 改为按 `event.status` 映射（failed→failed / unverified→inconclusive / 缺省→ok），
  `workflow/end` 的 unverified 节点也映射 inconclusive；补 2 条判据。spec/TODO 的「9 个」改成
  「10 个（subagent 5 + workflow 4 + verifier 1）」。

## 非阻塞（处置）

- N1 后台/交接接管/续写/task/team 的 usage/cost 仍丢（后台交接不写 report 是有意）→ spec 边界写明。
- N2 `status` 语义 = 「子 run 没抛」；不看 `stopReason` ⇒ 预算/熔断优雅停仍是 completed → spec 边界写明
  （stopReason→unverified 归后续片，不在 S10 扩）。
- N3 `attempt` 目前只有 workflow 带且固定 1；普通子代理不带 → spec 写明「attempt 仅 workflow 有意义」。
- N4 判据：补「改过文件且验证通过 + 回复带前缀仍 completed」；A5 外层灾难 catch / A1 交接失败 /
  A2 看门狗的结构化断言仍未单列（覆盖缺口如实记）。
- N5 展示消费者已改为读 status（本批修）。
- N6 「老日志回退 result 前缀」目前是口头契约（仓内无消费方）；status 可选 + 前缀保留。
- N7 spec 行数 1021 vs 实际 1022（差 1，未改；ceiling 未违规）。
