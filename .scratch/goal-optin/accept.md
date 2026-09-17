# 验收：目标模式的开关（2026-09-16 真跑，真 provider / 真 CLI）

问题（用户实测）：「为什么我直接输入会话，他走的就是 goal 模式」。
判据：**缺省跑一轮普通任务，日志里 `goal/set` 必须是 0**；把开关打开，同一份任务书必须真的能建目标。

## 协议

- 任务书：`task.md`（同目录）——写 `notes.txt` + 写 `check.mjs` + 跑 `node check.mjs` 确认 `OK`；
  第 4 步明确要求：**有 `goal` 工具就建目标并表态，没有就原样写一句「本次环境没有 goal 工具」**。
- 同一份任务书、同一模型、同一 CLI（`packages/cli/dist/run.js`，`--trust`），只差一个环境变量。
- 判据不是 grep，而是**用真实代码回放日志**：`EventLog.restore` + `log.state.goal`
  （脚本见本文件末尾；`goal/set` / `[system 纠正]` / `verify/verdict` 都按事件类型取）。

## 结果（A 缺省 / B `DALUO_GOAL=1`）

| 项 | A（缺省）`logs/A-goal-off.jsonl` | B（`DALUO_GOAL=1`）`logs/B-goal-on.jsonl` |
|---|---|---|
| 事件数 | 22 | 23 |
| `goal/set` | **0** | **2**（`g-mu4ul5yr`：`active` → `blocked`） |
| `g-auto-*` 代建 | 0 | 0 |
| `state.goal` | `null` | `{goalId: g-mu4ul5yr, objective: 「按 task.md 要求创建 notes.txt 与 check.mjs…」, status: blocked, criteria: …}` |
| `[system 纠正]` | 1 条 | 0 条 |
| 那条纠正说什么 | **独立验证**（A2b-5：「你改过文件，但只有自验证…请用 verify_work 起独立验证者」）——**一个字都没提目标** | — |
| `verify/verdict` | `verified` | 无（B 没跑到独立验证） |
| 模型对第 4 步的回答 | 「我的工具列表里没有 `goal` 工具」+ 指定句子「本次环境没有 goal 工具」 | 「本环境的工具列表里有 `goal` 工具」，并真的 `goal create` →（因执行被拦）`goal update status=blocked` |

**结论**：开关闭合与打开都是真的——关着的时候工具不在、日志里零目标事件、提醒只剩验证那一条；
开着的时候模型能建目标，且**代建（`g-auto-`）已经不出现**（目标由模型自己建，id 是 `g-…` 不是 `g-auto-…`）。

## 两次运行里各有一处**环境侧**的差异（如实记，不当作本改动的证据）

1. **首次 A 跑的任务书在沙箱允许目录之外**（任务书放在仓库 `.scratch/`，工作区是 `/tmp/goal-off`）——
   模型**没有**绕过路径门（没软链、没 `../`），而是如实报告被拦 + `declare_unverifiable(environment)`。
   这条与目标模式无关，但它顺带证明了路径门在这个入口确实生效（该轮日志已丢弃，未入档）。
2. **Guardian 对「执行工作区内 .mjs」的判定两次不一致**：A 跑放行了 `node check.mjs` 并拿到 `OK`；
   B 跑连着两次拒（提示「执行工作区中的 check.mjs 属于任意代码执行…需人工确认」），
   于是 B 的目标最终停在 `blocked`（模型如实说「没拿到输出就不假装通过」）。
   这是**审查者判定的抖动**，不是目标模式的差别；B 的目标建/改事件因此仍是完整可见的。

## 回放脚本（真实代码判据）

```js
import { EventLog } from '<repo>/packages/core/src/session/event-log.ts'
const log = await EventLog.restore(process.argv[2])
const ev = log.snapshot()
console.log({
  goalSet: ev.filter((e) => e.type === 'goal/set').map((g) => [g.goalId, g.status]),
  autoCreated: ev.filter((e) => e.type === 'goal/set' && e.goalId.startsWith('g-auto-')).length,
  corrections: ev.filter((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]')).length,
  stateGoal: log.state.goal ?? null,
})
```

凭据纪律：日志入仓库前扫过——`DALUO_LLM_API_KEY` 值、`sk-` 模式、`DALUO_LLM_BASE_URL` 值在两条日志里命中数都是 **0**。
