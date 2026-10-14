# 慢操作探针（同步热路径）

## Problem Statement

会话一大，`JSON.stringify(整段历史)` / 逐轮把历史投影成 provider 形状 / 逐个文件读盘哈希，都是**同步**跑在主线程上的。
`spec/stall-watchdog.md` 与 `spec/timeout-ladder.md` 能回答「**卡了**」（静默超阈、心跳硬顶），但答不出「**卡在谁身上**」——
归因信息就在调用栈里，缺的是一个「**只在真慢时才付代价**」的探针。

## 决策

1. **薄包装而不是全局猴子补丁**：`measureSync(label, fn)`（`packages/core/src/perf/slow.ts`）。不改 `JSON.stringify` /
   `readFileSync` 本身——那会把探针变成**所有人**的运行时依赖，且出问题时无法一眼定位来源。**调用点显式**才是可审计的。
2. **默认零开销**：缺省阈值 `Infinity` ⇒ `measureSync` 只做一次 `!==` 比较就直通，**连 `Date.now()` 都不调**
   （判据钉住这一点：默认路径下 `Date.now` 的 spy 调用次数为 0）。
3. **只在真慢时才构描述**：构字符串与读 `Error().stack` 本身不便宜 —— 上游那条纪律的原话是
   「少了任何一点，探针自己就变成要观测的那个问题」。所以 `ms < 阈值` 时**不读栈、不构记录**。
4. **重入守卫**：sink 触发的路径若又调进探针，直接跳过 —— 否则「日志慢 ⇒ 写日志 ⇒ 再测」会自激。
5. **坏配置不当 0**：`thresholdMs` 非有限或 ≤ 0 ⇒ 按「不测」处理（配错了应该什么都不报，而不是什么都报）。
6. **产物不进会话日志**：它是**运行期诊断**，不是会话语义（原则①：真相只有一份）。出口是 CLI 的
   `--debug`（stderr），与既有的调试行同一档 —— 也就**不会混进 stdout**。

## 阈值口径

- 缺省 `Infinity`（不测）；`--debug` 打开时缺省 **100ms**（`DALUO_SLOW_OP_MS` 可覆写）。
- **为什么不抄上游的 dev 20ms**：本仓界面是**行式输出**（不是 TUI 帧循环），几十毫秒的 stringify 谈不上「卡」；
  20ms 会把正常操作全报出来，噪声把真信号淹掉。100ms 是「人开始感觉到的」量级。

## 已接的调用点（每条都是真同步热路径）

| 调用点 | 为什么是热的 |
|---|---|
| `fingerprintPrompt`（`request-step`） | **每轮**把整段历史 + 工具面 `JSON.stringify` 一遍算指纹 |
| `foldToLlmMessages`（`request-step` 的 `buildMessages`） | 每轮把整段历史投影成 provider 形状（含逐条冻结） |
| `hashMutatedFiles`（`runner` 的 `subjectOf`） | 证据门逐个文件 `readFileSync` + 哈希，文件多/大时会卡 |

## 边界（如实记）

- **不是 profiler**：只报**单次**同步操作的耗时与**第一帧外部调用者**，不做采样、不做火焰图、不跨进程。
- **`--debug` 之外不开**：默认关，且已按 `G10-31` 在 `scripts/optin-registry.ts` 登记（证据档位 = 只有测试证据，
  触发条件 = 首个「卡住但说不出卡在哪」的真实现场）。
- **异步路径不覆盖**：`await` 链上的慢（网络、磁盘）不属于本探针 —— 那有 first-byte 预算与 timeout-ladder。

## Testing 判据（`packages/core/test/perf/slow.test.ts`）

1. 缺省：慢函数**不产生记录**，且 `Date.now` **一次都没被调**（零开销不是口号）；
2. 配了阈值：**只有超阈**的操作产生记录，带 label / 实测 ms / **第一帧非本文件的调用者**；
3. 重入：sink 里再调 `measureSync` **不递归**（记录数不增长）；
4. 坏配置（`NaN` / `0` / 负数）⇒ 回落到「不测」。
