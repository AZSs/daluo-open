# W-03 S12/S13/S14 对抗复审（adv-s12s14）

- 被审 `91bd082a`；静态推演；结论：S12 库内可签、S13/S14 不能签。
- S13-B1 断点续跑无生产入口 → 已接线 `RunInput.resumeWorkflow` + CLI `--resume-workflow` +
  `续跑结果自日志`（读最后一条 workflow/end 的 completed）。
- S13-N5 resume 集不向下闭合会与待重跑上游同批 → 已加依赖全 completed 校验。
- S13-N6 completed 无 result 会饿死下游 → seed 跳过无 result 条目。
- S14-B2 `resumeFrom` 误入 runSubagent 入参类型 → 已删（只留 WorkflowDeps）。
- S14-B3 父 messageInbox 被所有 node 共享（会抢父 steer）→ 已删该透传；node 用自己日志的缺省收件箱。
- S14-N9 cwd 被写成 per-node worktree → 改成「node 继承会话 cwd / 宿主可统一指定」。
- S12-N1 waves 无消费方 → trace-tree 的 workflow span 增 attrs.waves。
- S12-N2 判据只覆盖零依赖 → 补 diamond+并发 1 与 gate 逐波一致判据。
- 其余（resume 免检无标记、attempt 不进 start/end、adversarial 闸按路径 glob）记边界。
