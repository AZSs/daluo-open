# W-03 S3 对抗审查（adv-s3f）

- 被审 `f6d710c3`；静态推演；结论：主体成立，1 阻塞 + 4 非阻塞。
- 阻塞：`writes`/`retries` 的模型描述承诺了当时不存在的行为（S7/S8 未接线）→ **已由 S7/S8 落地**，
  描述现在为事实；另 `retries` 上界 10 已补。
- N1 显式 undefined 与注册表口径不一致 → parseSpec 改 `!== undefined`，SDK 直调等价「未声明」（判据）。
- N2 「零工具」只是零装配目录，不是最小权限（runner 仍注册 harness 工具）→ 记为边界。
- N3 旧文案/spec 仍说 `tools: []` error / min(1) → 三处已改。
- N4 判据：「非法字段」原用抛错 annotate 造成假判别 → 改为记录型并断言零事件/零派发；
  补事件契约往返（tools []/model/writes/retries）；补注册表零工具按名跑。
