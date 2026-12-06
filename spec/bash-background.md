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

## 演进：完成通知在**请求边界**注入（`N-01`，2026-11-26）

**缺口**：后台任务跑完之后，模型只能**主动** `task_list` 才知道结果——多一次往返，而且它常常想不起来查
（「起了个后台任务」≈「把结果丢进黑洞」）。

**落法**：在**下一次请求**的上下文里注入一条完成通知（`background-notice.ts`，`[context:background-done]`）。
四条纪律：

1. **只通知本会话的**：后台 registry 是**进程内共享**的（服务器一个进程跑多个会话），不按归属过滤就会把
   别的会话的命令文本漏进这里。`BackgroundTask` 因此补 `sessionId` / `cwd`，由 `bash` 工具在起任务/接管时
   写入（`provenanceScoped` 把会话 id 注进工具入参）。**没有归属的历史任务不通知**（宁可漏，不可错发）。
2. **只通知「已结束且还没通知过」的**：`running` 不通知（还没结果）；通知过的记进程内集合（已登记
   `IN_PROCESS_STATE`）——同一件事只说一次；进程死即灭（后台任务本身也不跨进程续跑）。
3. **只给摘要**：状态 + 退出码（含 `exitLabel`）+ **首个非空行** + 「要看全量用 `task_list task=bash:<id>`」。
   输出可能有几十 MB，通知不是日志。
4. **有界**：一次最多 5 条（再多只说「还有 N 条」），单行命令/输出截断 120 字符。

**第二扇门（`task_list` / `task_wait` 也要按会话收窄）**：通知把模型导向 `task_list`，而它此前**不按会话过滤**
——A 会话能读出 B 会话的命令与输出（第一轮审查 P1）。`createTaskSources(enableSubagent, sessionId)` 现在按
`sessionId` 收窄；**不给 sessionId 就不过滤**（库调用 / 旧装配零回归）。

**状态措辞走唯一来源**（`task-status.ts` 的 `FROM_BACKGROUND` + `statusLabel`）：第一版自己写「已结束」三分支，
于是 `error`（失败）与 `completed` 在通知里长得一样——而「告诉模型状态」正是这条能力的目的。

**通知里显示的是用户那条命令**（第二轮审查 H1）：`bash` 为 `S-01` 在**执行串**前面加 shell 快照 prelude，
但用户写的是后一半。`spawn` 因此收 `displayCommand`（记账/通知用原文，执行用带 prelude 的那条）——
否则通知里会出现 `[ -r ... ] && . ...`，模型会以为「我起的是这条」。

**「已通知」的键带 `startedAt`**（H5）：registry 重置后 taskId 从头编号，只用 id 会把新任务当成「已通知」静默吞掉。

**判据**（`core/test/agent/background-notice.test.ts` 11 条 + `task-list.test.ts` 1 条）：摘要形状（首行取首个非空 / 被停止 / 无退出码 /
截断各有说法）；归属性（**别的会话的任务不出现**、无归属不通知）；只通知已结束；**只说一次**；条数上限；
零回归；**端到端**：第一轮起后台 `echo` + 前台等一下 ⇒ **第二轮请求体**里出现通知、带 taskId、并说明不用轮询；
第二轮之后纯函数入口再问就是空。

**边界（如实记）**：通知只在**下一次请求**发生——如果之后不再发请求，模型就不会看到它（这是「请求边界」的定义，
不是遗漏）；`task_list` 仍是读全量输出的入口，本刀没有替代它。

## 演进：**命令的输出不许凭空消失** —— Windows 上别用 `detached`（`U-41`，2026-12-06 用户报障）

**症状**（用户贴来的一份会话报告，原话）：「bash / powershell 工具在当前机器上 stdout/stderr 恒为空，
但命令确实在执行」。证据链齐得可怕：`exit 3` 退出码回得来，`printf 'probe-ok\n' > ./.daluo/probe-shell.txt`
文件内容正确，可 `printf 'OUT'; printf 'ERR' >&2` 的工具结果就是**空**；后台任务 `printf 'BGOK\n'`
同样空。模型于是只能读文件、猜退出码，`git status` / 跑测试 / 读日志全部失效。

**根因不在 shell、不在解码、也不在模型**：`spawn(..., { detached: true })` 在 Windows 走
`DETACHED_PROCESS`，而**控制台程序**在这种进程里拿不到可用的 std 句柄 —— `powershell.exe -Command
'Write-Output hello'`、`C:\Windows\System32\bash.exe -c 'printf ok'`（WSL 的 bash）**输出全空**，
退出码却照回。原生 `node.exe` 与 Git 的 MSYS bash 不受影响，于是这个洞的表现很挑环境：
从 Git Bash 里跑 CLI 一切正常，**从 Explorer 起的桌面端** PATH 先撞上 `C:\Windows\system32`
⇒ `bash.exe` 解析成 WSL bash ⇒ 两条 shell 工具**同时变瞎**（本机就是这样，`where bash.exe` 现对得上）。

**改法**（两处，各一行）：`前台执行`（`packages/core/src/agent/process-group.ts`）与后台 registry
（`packages/core/src/agent/background.ts`）的 spawn 从 `detached: true` 改成
**`detached: process.platform !== 'win32'`**，win32 顺带 `windowsHide: true`（原来 `DETACHED_PROCESS`
会为每条命令新开一个 console，一闪一个黑框）。

**为什么这一改是安全的**：Windows 收树从来不用进程组 —— `杀进程组` 在 win32 分支走
`taskkill /PID <pid> /T`（按父链遍历，与 detached 无关），所以「超时/中断不留孤儿」这条纪律一分没退。
POSIX 侧完全不变（`kill(-pid)` 那一套照旧）。

**判据**：`packages/core/test/agent/shell-output.test.ts` 3 条（成功路径 stdout 有内容 / 非零退出时
已产生的输出跟着 error 回来 / 后台任务 `task.output` 有内容）。**变异验证**：把两处改回 `detached: true`
⇒ 前两条真红（EXIT=1），恢复即绿。

**真跑证据**（本机，PATH 换成机器的默认 PATH，即桌面端的情形）：
`bash.exe` 解析到 `C:\Windows\System32\bash.exe`；修复前 bash 工具回 `(无输出)`、
powershell 回 `（没有输出，退出码 0）`；修复后两者都回 `bash-中文ok` / `ps-中文ok`（中文也对）。

**边界（如实记）**：
1. **孤儿账本在 Windows 上仍然是「父链还在才收得干净」**：`子孙pid快照` 依赖 `ps`（win32 没有）⇒ 快照为空，
   `taskkill /T` 只能顺着**还连着的**父链收。shell 先死、命令自己 `&` 出去的件，Windows 上没法找回来
   （POSIX 有 `ps` 快照兜底）。这一条与本次改动无关，是既有的平台残余。
2. **终端面板那条 spawn 没动**：`packages/terminal` 的管道档仍写 `detached: true`，但它自己的
   SIGINT/杀组语义依赖进程组，且 Windows 上它本来就靠 PTY 或不可用；要改得连 killing 路径一起改，
   属于另一件事（别顺手改）。
