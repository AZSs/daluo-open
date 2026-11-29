# W-03 S8/S11 对抗复审（adv-s8s11）

- 被审 `91bd082a`；静态推演；结论：S8/S11 各 2 阻塞。
- S8-B1 重试日志命名对 `(nodeId, attempt)` 不单射（`a#attempt-2` 与 node `a#attempt-2` 撞名）→
  已修：`nodeLogFileName(id, attempt)` 对 `JSON.stringify([id,attempt])` 哈希；判据 1 条。
- S8-B2 真实 runner 的 nodeSignal 中断是**优雅返回**，证据门会判 completed（用例里 stub 主动 throw 是假语义）
  → 已修：run 返回后先看合并 signal.aborted ⇒ failed；补「优雅中止」判据。
- S8-N1 复现记录跨 attempt 累积 → 改为按 node 取最后一次（Map）。
- S8-N2 重试隔离无判据 → 补「attempt1 写证据后失败、attempt2 空日志 ⇒ unverified」判据。
- S8-N4 父级中断不阻止重试 → 重试判断同时看 workflow signal。
- S11-B3 直跑退出码只认 failed ⇒ unverified 变 exit 0 → 抽出 `cli/src/workflow-exit.ts` 并含 unverified，
  补 3 条判据。
- S11-B4 spec/判定表仍写零事件 failed → 已改为 unverified；task-status 字面量数改 4。
- 其余（attempt 不进 start/end、unverified 真实可达性、skipped→ok）记为边界。
