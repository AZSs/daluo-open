# W-03 四边界收口对抗复审（adv-bounds）

- 被审 `9c2721bb`；静态推演；结论：不予整体签收（B1 spec 分叉 / B2 末波整波连坐 / B3 resume 误翻）。
- B1 spec 自相矛盾（旧文说只读 completed / fatal 不补 end / 不看 stopReason / unverified 只零事件）→
  已回改旧文 + 新节口径对齐（hasActivity 定义、barrier「一微任务+一宏任务」）。
- B2 `evaluateWaveGate` 的 `passed` 是整批合取 ⇒ 一红一绿整波连坐 → 改为按 `record.checks` 的命令
  归属，只翻声明失败命令的 node；补「一红一绿只翻红」判据。
- B3 resume 播种的 node 从不在 gate 批次 ⇒ 末波门会重跑上一轮 verify 并翻红，而下游已 completed →
  新增 `本次执行` 集合，末波待验只含本轮真执行过的 node；补 resume 上游不翻红判据。
- N1 hasActivity 对真实最小日志（必有 message/user）近乎恒真 → 收紧为 message/assistant/tool，并 spec
  如实写「主要抓截断/手改到只剩骨架的日志」。
- N2 verification-missing 例外补 2 条判据（mutated true ⇒ failed / false ⇒ completed 的已知洞）。
- N3 fatal 只认 WorkflowFatalError → 把 resumeFrom/run/末波门包进同一 try，catch 对任何 throw 补 end；
  补 resumeFrom 抛错也补 end 判据。
- N4 in-flight sibling 在 end 后继续落 report → 记为未决边界（日志可回放，end 不是最后一条）。
- N5 末波门 wave 编号 → 改用 waves.length - 1。
- N6 父 run 已中止仍跑末波门 → 加 signal.aborted 守卫。
- N7 非验证形状/带管道命令只留痕不执行 → spec 边界写明。
- N8 部分判据是回归护栏（旧实现也绿）/骨架用例非真实形态 → 如实记；关键新判据已补。
