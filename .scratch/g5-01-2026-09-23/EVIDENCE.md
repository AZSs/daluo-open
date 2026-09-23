# G5-01 收口片 · 原始读数（2026-09-23）

判据与结论见 `spec/a3-subagent.md` 演进节与 `TODO-archive/2026-09.md`；这里只留**可复算的原始读数**。

## 1. 判据与变异

- 判据：`packages/core/test/agent/subagent-worker-session.test.ts` ⇒ **5 passed**（同族 7 文件 65 passed）。
- 变异：`node .scratch/g5-01-2026-09-23/mutation-harness.mjs` ⇒
  M1/M2/M3/M4 **全部真红**（退出码 1 + 目标测试跑过 + 有 `AssertionError` + 还原逐字节一致），备份残留 0。
- **假红（无效变异）**：`repro-m3.mjs` 复现「子代理写进父会话日志」——
  `Error: EventLog: 日志文件 … 已被外部改动（预期 size=11449，实际 size=22724）——继续写入会静默丢失已有历史…故拒收`
  ⇒ 崩出来的红、无 `AssertionError`，按纪律判无效变异（该性质由 M1 覆盖）。

## 2. 全量闸（09:50）

```
Test Files  287 passed | 1 skipped (288)
     Tests  3381 passed | 7 skipped (3388)
```

## 3. seatbelt 探针（09:51，**更正上午的定性**）

| # | 命令 | 退出码 | 报错/说明 |
|---|---|---|---|
| ① | `sandbox-exec -p '(version 1)(allow default)(deny network*)' /bin/echo` | **0** | 项目实际形态（`tools/sandbox.ts:542-560` 同型） |
| ② | `sandbox-exec -p '(version 1)(deny default)(allow file-read*)' /bin/echo` | **71** | `execvp() of '/bin/echo' failed: Operation not permitted` —— **profile 里缺 `process-exec`，apply 成功也必在 exec 阶段被拒** |
| ③ | `sandbox-exec -p '(version 1)(deny default)(allow process-exec)(allow file-read*)' /bin/echo` | **0** | 补上 `process-exec` 后**受限型也 apply 得上去** ⇒ ② 的 exit≠0 **不是**「系统拒绝 apply」 |

⇒ **本机 seatbelt 正常**。上午那 7 条红是**暂态嵌套**（当时报错出在 `sandbox_apply` 阶段，与现在 ② 的
`execvp` 阶段不同）；嵌套解除后三个被点名文件 09:51 跑出 **32 passed | 1 skipped**。
**教训**：判「能力是否存在」的探针必须带正例对照——一个无论如何都失败的命令不是探针。
