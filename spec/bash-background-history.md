# bash-background.md 的演进记录（2026-11 从 `spec/bash-background.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进：退出码语义在后台同款（2026-09-21，G2-20）


**问题**：`run_in_background` 分支在前台那套退出码语义**之前**就返回了，于是同一个 `grep` 无匹配
（exit 1）：前台是成功 + 人话标签，后台是 `code === 0 ? 'completed' : 'error'` ⇒ 报「失败」。
同一笔里两套判据 = 漂移（本仓最忌的那种）。

**修法**：`child.on('close')` 复用**同一张表**（`interpretNonZeroExit(command, code)`）——命中否定 ⇒
`completed` + `exitLabel`（`BackgroundTask.exitLabel`，渲染时附在状态后：`[task-1] 已完成 exit 1｜无匹配…`），
否则照旧 `error`。**不新增状态字面量**：`BackgroundTaskStatus` 仍是四个
（`running/completed/stopped/error`），统一映射（`agent/task-status.ts`）不动——语义是**标签**，
不是第五个态（多一个态会逼所有 `Record<来源状态, TaskStatus>` 穷尽映射跟着改，收益却不值）。

**判据**：后台 `grep` 无匹配 → `task_list` **明细与列表行**都是「已完成」+ 标签（不得是「失败」）；
表外码（如 `grep` 对不存在的文件 = exit 2）仍是「失败」。**列表形态也要带 `exit N｜标签`**——
用户/运维看的是列表行，`已完成 exit 1` 单看会像故障（明细带标签而列表不带是漏）。

## 演进：前台命令的**进程树纪律**（2026-10-14，`G2-46`）


**实测缺口**（本片开工前的探针）：`bash -c 'sleep 25 & sleep 25'` 以 400ms 超时跑 —— 工具如实报
「killed (timeout)」，但**两个 `sleep 25` 都活着、PPID=1**（孤儿）：它们一直占着 CPU/端口/文件锁，
而没有任何一层知道。

**两处「只做一半」都不够**（都是实测出来的）：

1. **只杀直接子进程**（`execFile` 的 `timeout`）：那层 shell 死了，孙进程全留着；
2. **只杀进程组**：zsh 的 job control 会把 `cmd &` 那件放进**另一个进程组**（实测：shell 在 pgid 71927、
   后台作业在 pgid 71925）⇒ `kill(-shell)` 收不到它；而 shell 一死，孙进程就 re-parent 到 init、
   PPID 链断掉 —— 想再找它们**只能靠超时那一刻的快照**。

**落法**（`core/src/agent/process-group.ts`，`bash` 工具的前台那一路走它）：

- `detached: true` 起（自成进程组）+ **自己管截止时间**（不等 `execFile` 的 timeout —— 我们必须先做快照）；
- 超时 / 外部中断那一刻：**先快照子孙**（`ps -Ao pid=,ppid=` 自根 BFS），再 `SIGTERM` 全组 + 快照里的每个 pid；
- 宽限期（250ms）后 **`SIGKILL`** 再来一遍（有进程会挂空 SIGTERM —— 判据里就有一条专钉它）；
- **正常退出不碰孙子**：命令自己 `&` 起的后台件是有意为之，杀了是毁人家的工作；
- 抛出的 error 形状**逐字不变**（补 `killed`/`signal`，`code` 保持 `null`）⇒ 上层「killed (timeout)」的
  渲染、退出码语义表、假绿检测都不用改。

**边界（如实记）**：

- **不重定向的 `cmd &` 会吊住前台调用** —— 孙进程继承着我们的 stdout/stderr 管道，`execFile` 会等它们关闭
  （实测：10s 超时才回来）。要长期活着就重定向（`> /dev/null 2>&1 &`）或用 `run_in_background`；
  那一路（超时自动转后台）归 `G2-18`，本片不动它。
- 非 POSIX / 取不到 `ps` ⇒ **退化到只杀进程组**（快照为空），如实写在残余里 —— 不假装收干净了。
- 跨进程（daluo 自己被杀）留下的孤儿不在射程：那是 `G2-47`（下次启动收尸）要解决的事；本片之后，
  前台的孤儿来源只剩「整个 daluo 进程被 SIGKILL」这一类。

## 演进：**超时转后台**（2026-10-14，`G2-18`）


**缺口**：跑得比 `timeoutMs` 长的命令此前只有一种结局 —— **被杀**（`G2-46` 把树收干净）。于是
「这次运行丢了」：模型拿到的是一句 `killed (timeout)`，命令真跑出来的东西一个字都没有，
要重跑只能从头再来（长任务重跑一遍可能又是几分钟）。

**落法**：到点了**先别杀**，把 child 交给后台 registry 接管（`backgroundRegistry().adopt`）：

- 前台把**已经收到的那部分输出**一起交出去（这也是为什么前台那一路从 `execFile` 换成 `spawn`
  自己收流 —— `execFile` 的输出只在退出时才给，交接就拿不到中途的）；
- 之后输出与状态由后台接着收（同一份有界滑动窗口、同一张退出码语义表 —— 接线共用 `接上()`，
  两处各写一遍必然漂）；
- 回给模型的结果：`已超过 Ns 还没结束 ⇒ 转后台：task-K` + `task_list task=bash:task-K` 查 /
  `task_stop` 停 + **超时前已收到的输出**；
- **没有 cwd**（后台任务没有归属可判）⇒ **退回 `G2-46` 的收树**，行为与从前逐字一致；
- 交接时把 `profilePath` 的清理责任**转给后台那侧**（它在 close 时删）—— 否则 `finally` 会在
  沙箱 profile 还在被用着的时候先删掉。

**设计代价（如实记）**：一件跑不完又没人停的任务会**一直跑到结束**（或下次启动收尸时被收）。
交换来的是「不再丢一次运行」，而模型手上有 `task_list` / `task_stop` 两个出口。

**判据**（`core/test/agent/bash-timeout-to-background.test.ts` 3 条）：超时 ⇒ 不杀、回 taskId、
**随后查得到它真跑完的那份输出**（`最后一句` 出现在后台任务里 —— 这一条才证明进程真的活着）／
转后台之后 `task_stop` 能停掉它／没有 cwd ⇒ 退回 `killed (timeout)` 且不进后台表。
**变异 5/5 真红**（不交接 / adopt 不接管输出 / adopt 不登记 children / 交接后还是杀 / 无 cwd 也转后台）。

## 演进：**run 收尾后进程被后台任务吊住**（2026-11-19，issue #48）

**缺口**：`daluo run` 已经收尾（结果已打、日志已落、结构化输出已写）**但进程不退出** —— 它会等被自动转后台
（`G2-18`）或 `run_in_background` 起的 bash 子进程跑完。于是平台侧看到的**容器墙钟**远大于产品自报的
`duration_ms`；若外部硬超时按「预算 + 20–30%」（`spec/budget.md` 决策 8）设，仍可能在这个尾巴里被 SIGKILL ——
而 SIGKILL 会跳过收尾（补丁导出 / 会话日志），把「停得下来」的收益当场作废。

**实测（本仓可复现的最小形态）**：mock LLM 让模型调 `bash run_in_background`（`sleep 60`），
`daluo run` 一轮就收尾：

| 项 | 修前 | 修后 |
|---|---|---|
| 结构化输出 `duration_ms` | 118ms | 122ms |
| **进程墙钟** | **60388ms** | **383ms** |
| 尾巴（墙钟 − `duration_ms`） | **60270ms** | 261ms（收尾开销） |
| 收尾时在跑的后台任务数 | 不可见 | `background_tasks_pending: 1` |
| 后台子进程 | 跑满 60s 后自然退出 | 被终止（pid 探测已消失） |

读数原文：`postmortem/logs/0011-issue48-probe-before.json` / `...-after.json`（同一探针、同一命令，只换了树）。

issue 正文的真机读数（SWE-bench `astropy__astropy-13398`，容器内）：产品会话跨度 200.9s /
`duration_ms` 200,883ms，而 **容器墙钟 356s**（+155s），尾段是 `timeout 120 python …` 被转后台那条。

**根因（不是「退出码/收尾顺序」问题，是事件循环的句柄）**：后台子进程用 `spawn(..., { detached: true })`
起（stdio 缺省即 pipe，见 `core/src/agent/background.ts`），父进程因此占**三个** libuv 句柄 ——
进程 handle（等退出）+ 两条 stdio 管道（socket）。只要其中任何一个还是 ref 着的，Node 的事件循环就不空，
`main()` 返回了也**不会退出**。`detached` 只影响进程组归属，**不**意味着父进程不再等它。修前
`background.ts` 既没有一处 `unref()`、也没有任何「收尾时停后台任务」的路径 —— 后台任务的生命周期
事实上由那条命令自己的 timeout 决定。（全仓别处有 `unref` 的用法，但都不是后台子进程的句柄/管道；
`ChildProcess.unref()` 本身也**不够** —— 它只管进程 handle，两条管道各算一个 ref。）

**为什么这是缺陷而不是特性**：`spec/bash-background.md` 决策 1 写明后台任务是**进程内运行态**
（进程死即灭、不承诺跨进程续跑）。既然不续跑，会话收尾后继续等它就没有任何收益。

**落法**：

- `BackgroundRegistry.shutdown()`（`core/src/agent/background.ts`）：对每个运行中任务 `stop()`（SIGTERM 收
  进程组，与 `task_stop` **同一段代码**）→ 宽限期后补 SIGKILL（有的进程挂空 SIGTERM；定时器 `unref`，
  不为本该退出的进程续命）→ `unref()` 子进程与两条 stdio 管道。返回 `{ pending, stopped }`，幂等。
- `unref` 那一步**才是「不再被吊住」的保证**：只杀不等死，某个子进程一时死不掉照样会把进程钉住；
  反过来只 `unref` 不杀，则是把「吊住进程」换成「留成孤儿」——两件都要做。
- 接线（一处消息、一种行为：`background-teardown.ts` 的 `收尾后台任务()`，`stopped > 0` 时出一声）：

  | 入口 | 位置 | 判据 |
  |---|---|---|
  | `daluo run` | `run.ts` 的 `finally` | e2e（墙钟 + pid 真消失 + 字段） |
  | `daluo run` Ctrl-C 强退（`process.exit` 跳过 `finally`） | `InterruptController.exit` | 接线（无独立判据，见边界） |
  | `daluo chat` | `chatLoop` 的 `finally` + 两处 Ctrl-C `exit` | `chat.test.ts` 1 条 |
  | `daluo tui "<prompt>"`（一次性 headless） | `tuiOnce` 的 `finally` | `tui-once.test.ts` 1 条 |
  | `daluo mcp`（`--all-tools` 含 bash） | `mcp.ts` 的 `finally` | 接线（无独立判据，见边界） |
  | `daluo serve` 关服务 | `server.ts` 的 `close()`（与 `terminals.closeAll()` 同址） | `server.test.ts` 1 条 |

- 结构化输出新增 `background_tasks_pending`（`>0` 才出现）：宿主据此知道「这次停止有没有留下尾巴」，
  口径同 `budget_ms`（**没有就不出现，不编造**）。它记的是**写出 `result` 那一刻**仍在跑的数量
  （`runningCount()`），`shutdown()` 随后几毫秒内终止它们 —— 两处读数理论上可以差一，如实记在 spec。
- 不给 `--keep-background` 逃生门：后台任务可丢弃，多一个开关只会多一条没人维护的路。

**判据**（先红后绿，全部真跑）：

- 先红（把实现整体退回到修前树、只留新判据）：e2e 两条主判据都红 —— 主路径
  `墙钟 60432ms 超过 duration_ms(127) + 10s`、转后台路径 `墙钟 60747ms 超过 duration_ms(790) + 10s`；
  原文 `postmortem/logs/0011-issue48-e2e-red.txt`。判据口径就是 issue 建议 4 的「`duration_ms` + 秒级」
  （取 +10s，在「等满后台命令」与「收尾开销」之间留出数量级差距，同时不把机器负载当回归）。
- `core/test/agent/background.test.ts` +3：空 registry 读数 / **运行中任务被终止且进程真的没了**
  （命令自己 `echo $$ > pidfile`，判据拿 pid 验而不是看状态字段）/ 已结束的任务不被改写
  （修前 `reg.shutdown is not a function` ⇒ 3 红）。
- `cli/test/background-exit-e2e.test.ts` +3（真起 `daluo run` + 真 mock LLM）：①`run_in_background` 路径
  —— 墙钟、后台 pid **真被终止**、`background_tasks_pending === 1`；②**前台超时自动转后台**（`G2-18`，
  issue 真机证据走的正是这条：`adopt()` 接管的 child，不是自己 spawn 的）—— 同一组三条断言；
  ③负控：没有后台任务时该字段**不存在**（不写 0）。
- `cli/test/output.test.ts` +1（载荷层两档：`2` 写出 / **`0` 与缺省都不写字段**）；
  `cli/test/chat.test.ts` +1（`chatLoop` 退出后 registry 里不再有 running）；
  `cli/test/tui-once.test.ts` +1（一次性入口收尾后不再有 running）；
  `server/test/server.test.ts` +1（关服务把后台任务一起收，与终端 shell 同一条纪律）。
- 修后：core 11 / chat 15 / output 19 / e2e 3 / tui-once 2 / server 36 全绿；e2e 墙钟
  **465ms（主路径）/ 997ms（转后台路径）**，修前同一条 **60432ms / 60747ms**（`postmortem/logs/0011-issue48-e2e-green.txt`）。

**变异（证明判据真能红）**：

- M1 **不接线**（去掉 `run.ts` finally 的 `收尾后台任务()`）= 上面「先红」那一跑：两条主判据分别红在
  `expected 60432 to be less than 10127` / `expected 60747 to be less than 10790`。
- M2 **恒传**（`run.ts` 无条件传 `backgroundTasksPending` + 载荷层去掉 `> 0` 门槛）⇒ 负控红：
  `expected true to be false // Object.is equality`（「没有尾巴时不出现」这条判据真会拦）。
- M3 `shutdown` **只 `unref` 不 `stop()`** ⇒ core 那条红：`expected { pending: 1, stopped: +0 } to deeply
  equal { pending: 1, stopped: 1 }`。
- 如实记一条**没有**对应变异的实现细节：单独删掉子进程/管道的 `unref()` 不会让现有判据变红 ——
  正常子进程吃 SIGTERM 就退了、挂空 SIGTERM 的也在 250ms 后被补 KILL，两条路都不需要 `unref` 兜底。
  它的价值在「前两条路同时失败时进程仍能退出」，属于防御纵深、不是可判据的行为，故不为它造一条假判据。

**边界（如实记）**：

- **挂空 SIGTERM 的子进程**：本进程在宽限期（250ms）前已退出时，补发的 SIGKILL 不会发生 ⇒ 它成孤儿，
  归 `G2-47`「下次启动收尸」（**有 cwd 的那种**在起任务时记了账；`cwd` 缺省的 `run_in_background`
  本来就落不了账 —— 修前即如此，不是本条引入）。这是「不等待」的必然后果，不假装收干净了。
- **沙箱 profile 的临时文件**：清理挂在子进程 `close` 事件上。`run` 正常收尾时 `finally` 后面还有
  `assembly.close()` / `maybeAutoGc()` 的 await，close 来得及跑；但 **Ctrl-C 强退**（`process.exit`）
  可能留下一个 `/tmp/daluo-sandbox-*.sb`。如实记，不假装清干净了（下次 `daluo gc` 不扫这个目录）。
- **日志里没有「被收尾终止」事件**：后台任务按决策 1/2 不进事件日志 ⇒ 事后审计只能看结构化输出那一帧
  （`background_tasks_pending`）与 stderr 那一行，不能从 fold 里读出来。
- **`background_tasks_pending` 只在成功档**：`run` 中途异常走顶层 catch，结构化输出的是 `error` 对象
  （没有 `result` 帧），此时尾巴数只出现在 stderr 那行（`已终止 N 个…`）。加进 `error` 载荷要先回答
  「异常路径上『终止前』的数量由谁记」，未做。
- **交互式 `daluo tui`**（无 prompt）：退出走显式 `process.exit(0)`（`exitApp`），不会被吊住，但也不终止
  后台任务 —— 那批子进程成孤儿（同上归 `G2-47`）。本条接的是一次性入口 `tuiOnce`，不是交互面板。
- **`daluo mcp` 与 Ctrl-C 强退只接了线、没有独立判据**：两条的「真的不再吊住」未被单独量过；
  机制与 run/chat 同一条（同一个 `shutdown()`），但按本仓纪律，没量过的不写成已覆盖。
- **`serve` 的关服务不等于「进程退出」**：`close()` 收后台任务是因为它们属于**本服务实例**；长驻进程
  在请求之间**不**杀后台任务（那是产品语义：`/tasks` 允许任务跨会话存活）。
