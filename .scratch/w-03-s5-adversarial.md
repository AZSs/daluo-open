# W-03 S5 对抗审查（adv-s5f）

- 被审 `d08d04a0`；静态推演；结论：内核 seam 正确，但「宿主可调」当时是空话（1 阻塞 + 4 非阻塞）。
- 阻塞：`deps.maxConcurrency` 无生产装配可达（runner/CLI 都不传）→ 已接线 `RunInput.workflowMaxConcurrency`
  + `DALUO_WORKFLOW_MAX_CONCURRENCY`（runner 统一解析）+ 配置注册表登记。
- N1 非法并发在 `workflow/start` 之后才抛 ⇒ 半截事件 → 校验前移到 annotate 前（共享 `maxConcurrencyRefusal`），
  判据断言零事件/零派发。
- N2 峰值判据没钉「5 个都跑了」→ 补调用次数与 5 条 completed。
- N3 缺 1/undefined/null/run+name 对照 → 补 env 解析、maxConcurrency 1、null fail loud（其余记边界）。
- N4 三个并发旋钮作用域 → spec 写明：只限 node 子 run，不含 node 内工具并发，不占后台 20 槽。
