# W-02 ②（工具错误结果化 / 注册表读失败）对抗审查记录

- 日期：2026-11-29；审查者：claude-code `adv-batch2`
- 执行受限：`dontAsk` 拒绝 bash；**正文报告未随完成通知完整回传**，只收到补充段。以下为可确认项。
- 结论：功能正确、回归面无破坏；唯一建议本批收口的阻塞项是 **B1（torn-tail 永久写坏注册表）**。

## B1（阻塞，已修）
`readWorkflowDefinitions` 用 `loadEventLines` 容忍末行残行但**不截断**；下一次
`appendEventLine` 会先补分隔换行 ⇒ 残行变**中间坏行** ⇒ 此后每次读都 throw，注册表永久打不开。
修法：新增 `loadEventLinesRepairing`（读侧容忍 + 立即 `repairTornTailRecorded`），注册表与工作区
读入口都改走它；判据：log-io 2 条 + registry 1 条（残行修复后再 define、再读仍成功）。

## 补充段确认
- **回归面无破坏**（静态扫 6 个 workflow 测试文件）：没有任何用例期望 `workflow.run()` reject；
  既有断言都是 `await tool.run(...)` + `kind==='error'`。
- **直跑路径 fail-loud 仍成立**：`workflow-direct-run.test.ts` 期望 `runRegisteredWorkflow` 抛，
  新 wrapper 下工具返回 error → `direct-run` 再抛，语义一致。
- **N6 文案**：直跑会把 wrapper 的「未崩溃」再抛成 CLI 错误，自相矛盾 ⇒ 已改为中性的
  「工具错误（已结果化）」。
