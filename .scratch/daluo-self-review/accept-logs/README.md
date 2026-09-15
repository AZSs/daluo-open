# 真跑验收的证据留档（2026-09-15）

这些是 `verify_work` 那轮改动的**真跑证据**（真 CLI + 真 provider，最小工作区）。
保留它们是因为「我报的结论被证据打掉过两次」——留下原始件，后来的人不必靠我的转述。

| 文件 | 是什么 |
|---|---|
| `A-dedup.jsonl` / `B-truncation.jsonl` | 判据①/② 的第一轮**会话日志**（原始事件流） |
| `A-sample{1,2,3}.jsonl` | 同任务书再跑 3 次的会话日志（用于「nag 是否可复现」的测量） |
| `console-*.log` | 对应的 CLI 控制台输出（含模型的收尾文本与 harness 的终止说明） |
| `analyze-gate.mjs` | **用真实闸代码复核任意一份会话日志**的复核器（写它就是为了别再靠读控制台猜） |
| `../accept-run.sh` | 跑出这些日志的 harness（凭据从本机文件读、不入仓库） |
| `../accept-dedup.md` / `accept-truncation.md` | 两份任务书（可复跑） |

**两处要注意的**：

1. `console-vrun-A.log` 是**唯一**记录了那次「完成未被确认」nag 的文件——它的会话日志被我误删了
   （见 `spec/a2-plan-goal.md` 的「撤回」节：那条观察的诊断是错的，且其后连跑 4 次未复现）。
2. 判据②（截断）的两次运行都用 `DALUO_VERIFY_MAX_TURNS=1`，日志里能看到 `stopReason=budget-turns`。
