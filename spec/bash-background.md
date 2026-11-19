# bash 后台任务（工具对齐批次 5）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 sirius bash-background（`task_output`/`task_stop`）、claudecode `Bash run_in_background` + BashOutput/KillShell。**无新 SessionEvent**——后台任务进程是原则①豁免的「进程内运行态」。

## Problem Statement

agent 需要启动长任务（npm install / 测试 / 构建，几十秒到分钟级）并**异步等待**——不能同步阻塞（bash 同步等会撞 timeout）。需要三件套：`bash run_in_background` 启动后台任务返回 taskId → `task_output` 轮询输出/状态 → `task_stop` 停止。

## 关键决策

1. **后台任务 = 进程内运行态（原则①豁免）**：后台任务 registry（taskId → 子进程句柄 + 缓冲输出 + 状态）是「进程死即灭、不需冷恢复」的进程内运行态，**豁免进事件日志**——不复刻、不投影、不参与 fold/snapshot/compaction（对齐 CLAUDE.md 原则①豁免条款）。

2. **豁免边界（区分「豁免什么 / 不豁免什么」）**：豁免的是「进程句柄 + 输出缓冲」这个运行态；**工具调用真相仍进日志**——`bash run_in_background` 的 tool/result 记「已启动 taskId」、`task_output` 的 tool/result 记「当前输出」、`task_stop` 的 tool/result 记「已停止」。进程重启后日志重放会看到「已启动 taskId」但 registry 空 → `task_output` 返回「任务不存在」= 预期（后台任务不承诺跨进程恢复）。

3. **registry 模块级单例**（进程级共享，对齐 sandbox 的 `platformSandboxKind` 模块级 `cached` 先例）：bash/task_output/task_stop 三工具访问同一单例；暴露 `reset` 供测试隔离。taskId **进程级递增唯一**（`task-1`/`task-2`/…，非 `Date.now` 防同毫秒撞号）。

4. **bash 加 `run_in_background` 参数**（对齐 claudecode 参数名）：true 时 `spawn`（非 `execFile`——需流式收集输出 + 可 kill），立即返回 taskId；false（缺省）走现有同步路径。后台任务同样读 policy 注入的 `sandbox` 键走 `sandboxLaunch`（沙箱一致）。**后台任务不受 `timeoutMs` 约束**（长任务语义，靠 `task_stop` 停止）。

5. **`task_output`/`task_stop` 配套工具**：静态工具（访问单例），进 `daluoTools`（与 bash 同处装配）。`task_output({task_id})` 查状态 + 输出（running=增量 / 退出=全量 + exit code；不存在 → success + 提示 = 进程重启后的正常情况）；`task_stop({task_id})` kill **整个进程组**（spawn `detached` + `process.kill(-pid)`，含孙进程 npm/test 构建树，非只杀直接 shell）。参数名对齐 sirius `task_id`。

6. **输出缓冲有界**：spawn 流式收集 stdout/stderr 到内存缓冲，上限（缺省 256KB）超限截断尾部（保留最新——轮询关心最新进展）+ 尾注提示。

7. **主动引导**：`TOOL_PREFERENCE_SYSTEM` 加「长任务/耗时命令用 `run_in_background`」——bash 参数 description 只被动存在，system 引导让 agent 主动想起后台跑长任务（对齐 claudecode「For long-running commands use run_in_background」）。

8. **收尾即终止：进程寿命不由后台命令决定**（2026-11-19，GitHub issue #48）：**进程退出前**（`run` / `chat` /
   `daluo tui "<prompt>"` 的收尾、`daluo mcp` 的收尾、`serve` 的 `close()`、以及 `run` / `chat` 的 Ctrl-C 强退）
   调 `BackgroundRegistry.shutdown()` —— 对每个运行中任务发 SIGTERM 收进程组（等价于逐个 `task_stop`，
   同一段 `stop()`）、宽限期后补 SIGKILL，并 `unref()` 子进程与两条 stdio 管道。**为什么**：后台任务本就是
   进程内运行态（决策 1）——既然不跨进程续跑，会话收尾后继续等它没有任何收益；而「等」的代价是
   **进程寿命被任意一条后台命令的 timeout 决定**（实测：`duration_ms=118ms` 的 run 墙钟 **60388ms**，
   尾巴就是后台 `sleep 60` 的剩余寿命；真机 SWE-bench 一次 **200.9s 会话 / 356s 容器墙钟**）。外部按预算
   留余量的硬超时一旦 SIGKILL，收尾那一步（补丁导出 / 会话日志）被跳过 ⇒ 「停得下来」的收益当场作废。
   **不设逃生门**（如 `--keep-background`）：后台任务可丢弃。结构化输出用 `background_tasks_pending` 把
   「写出 `result` 那一刻」仍在跑的任务数外化给宿主（`spec/cli-structured-output.md` §2）；**日志里没有
   「被收尾终止」事件**（决策 1/2：后台任务不进事件日志），事后审计看那一帧与 stderr 那一行。
   长驻入口的请求之间**不**杀后台任务（`serve` 只在 `close()` 时收，`/tasks` 允许任务跨会话存活）。

## 契约影响

**无新 SessionEvent**——后台任务豁免进日志（原则①豁免）；bash/task_output/task_stop 的调用真相经现有 `tool/result` 事件落日志（可重放，`fold` 无需改动）。

## Testing 判据

真进程 spawn：`run_in_background` 返回 taskId；`task_output` 运行中增量 / 退出全量 + exit code；`task_stop` kill 运行中任务；不存在 taskId → 提示；registry 豁免（EventLog snapshot 只有 tool/result，无后台任务事件）；prompt 引导词锁定（run_in_background）。

**收尾终止**（决策 8，issue #48）：`packages/core/test/agent/background.test.ts` 的 `shutdown` 三条（运行中任务被终止且**进程真的没了**〔用命令自己写下的 pid 验〕／已结束的任务不被改写／幂等与空 registry 读数）+ `packages/cli/test/background-exit-e2e.test.ts` 三条（真起 `daluo run`：**墙钟 < `duration_ms` + 10s** 而后台命令 `sleep 60`、且那个后台进程真被终止 —— 覆盖 `run_in_background` 与**前台超时自动转后台**两条真机路径；**没有**后台任务时结构化输出 `background_tasks_pending` **整块不出现**）+ 接线各一条（`chatLoop` / `tuiOnce` / `serve` 的 `close()`：退出后 registry 里不再有 running）。

## 演进：退出码语义在后台同款（2026-09-21，G2-20）

> 这一节已迁出（2026-11）：正文见 `bash-background-history.md`（同名小节）。


## 演进：前台命令的**进程树纪律**（2026-10-14，`G2-46`）

> 这一节已迁出（2026-11）：正文见 `bash-background-history.md`（同名小节）。


## 演进：**超时转后台**（2026-10-14，`G2-18`）

> 这一节已迁出（2026-11）：正文见 `bash-background-history.md`（同名小节）。

## Out of Scope

PTY / terminal 六件；后台任务跨进程恢复（豁免语义——进程死即灭）；孤儿进程清理（父进程退出时 OS 层；自己**挂空 SIGTERM** 的后台子进程在宽限期前本进程已退出时也不会被补杀，成了孤儿，归 `G2-47` 下次启动收尸）；任务队列 / 并发上限；task_output 流式推送（v1 轮询）；会话级任务隔离（v1 进程级共享，taskId 全局唯一不串号）。

## 演进：stop 只发**请求**，状态等进程退出（issue #57，2026-11-19）

**问题**：`stop()` 先 `task.status = 'stopped'` 再只发 `SIGTERM`——忽略/延迟 TERM 的进程（daemon、某些
语言运行时）还活着，`task_list`/`wait_agent`/TUI 面板却显示「已停止」= **状态撒谎**；后台槽位按 status
计数，于是可能出现「显示 0 个在跑、实际还在跑」。而前台 `process-group.ts` 早就有 TERM→宽限→KILL 的升级，
后台没跟上。

**做法**：
- `stop()` 对齐前台：`SIGTERM`（杀进程组）→ 宽限（`进程组宽限毫秒`）→ `SIGKILL`；**不先改状态**。
  重复 stop 幂等（不重复排 KILL）。
- `stopped` 由 `close` 事件在**确认进程退出后**落定（`stop` 请求过的才落 `stopped`；自然退出的照旧按
  exit code 语义判 completed/error）。宽限期内状态仍是 `running`——诚实优先于「立刻回执好看」。
- `task_stop` 工具回执改成「已请求停止（SIGTERM → 宽限后 SIGKILL；退出后 task_list 显示已停止）」，
  不再说「已停止」。
- `shutdown()`（进程收尾）只**请求**停止；它的判据同样等状态落定（真进程退出）再断言。

**边界（如实记）**：`stop` 之后到退出前存在一个短暂的 `running` 窗口（≤ 宽限期）——这是有意的；
「进程已退出但 close 尚未派发」的极短窗口里调 stop 会把一个刚自然结束的任务标成 `stopped`（概率极低，
不另建中间态——词表仍四个状态，页面/映射不用改）。

**测试**：`packages/core/test/agent/background.test.ts`（忽略 TERM 的 shell 在宽限后被 KILL、宽限期内不谎报
stopped；`shutdown` 等真退出），`bash-background.test.ts`（`task_stop` 回执措辞 + 等状态落定后 task_list 显示已停止）。
