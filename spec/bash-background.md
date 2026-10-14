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

## 契约影响

**无新 SessionEvent**——后台任务豁免进日志（原则①豁免）；bash/task_output/task_stop 的调用真相经现有 `tool/result` 事件落日志（可重放，`fold` 无需改动）。

## Testing 判据

真进程 spawn：`run_in_background` 返回 taskId；`task_output` 运行中增量 / 退出全量 + exit code；`task_stop` kill 运行中任务；不存在 taskId → 提示；registry 豁免（EventLog snapshot 只有 tool/result，无后台任务事件）；prompt 引导词锁定（run_in_background）。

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

## Out of Scope

PTY / terminal 六件；后台任务跨进程恢复（豁免语义——进程死即灭）；孤儿进程清理（父进程退出时 OS 层）；任务队列 / 并发上限；task_output 流式推送（v1 轮询）；会话级任务隔离（v1 进程级共享，taskId 全局唯一不串号）。
