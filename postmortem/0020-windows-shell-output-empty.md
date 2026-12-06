# 0020 — Windows 上命令输出恒空：`detached` 让控制台程序拿不到 std 句柄

> 冻结于 2026-12-06。用户贴来一份会话报告（模型自述「bash / powershell 工具 stdout/stderr 恒为空，
> 但命令确实在执行」），我先按报告在本机复现，修复由同日的提交 `78d5ab57` 落地。
> 体例见 `spec/postmortem.md`；本条属提交前清单第 5 条（用户踩到的缺陷）。

## Executive summary

在 Windows 上，`spawn(..., { detached: true })` 走 `DETACHED_PROCESS`，**控制台程序**（`powershell.exe`、
`C:\Windows\System32\bash.exe` 这个 WSL bash）在这种进程里拿不到可用的 std 句柄：管道永远收不到字节，
而退出码照回。于是两条 shell 工具（`bash` / `powershell`）的命令都**真跑了**——重定向写的文件内容正确、
`exit 3` 的码原样透传——但工具结果恒为 `(无输出)`。原生 `node.exe` 与 Git 带的 MSYS bash 不受影响，
所以「从 Git Bash 跑 CLI」一切正常；打包好的桌面端从 Explorer 起，PATH 里 `C:\Windows\system32` 排在 Git 前面，
`bash.exe` 解析成 WSL 的 bash ⇒ 两条 shell 工具同时变瞎。这是本仓第一次把「Windows 平台差异」记成一篇复盘：
此前 0003 记的是闸在 POSIX 上长歪，这次是**产品主路径**（模型的眼睛）在 Windows 上整条失效。

## Impact

- 影响面：Windows 桌面端（从 Explorer 启动）与任何 PATH 落到 WSL bash 的会话；POSIX 与 Git Bash 下的 CLI 不受影响。
- 严重度：**高**。模型失去全部命令输出 ⇒ 跑测试、看 `git status`、读日志、读构建报错全部不成立，
  只剩「读文件 + 猜退出码」，agent 的核心闭环（改 → 验）在 Windows 上直接断掉。
- 用户可见症状：工具卡显示 `(无输出)`（bash）或 `（没有输出，退出码 0）`（powershell），而同一条命令
  手动在终端里跑有输出；后台任务（`bash` 的 `run_in_background`）同样空。
- 未波及：事件契约、fold、调度器、LLM transport、权限判定；命令的**执行**与**退出码**一直是对的。

## Timeline

- 2026-12-06：用户贴来会话报告——`exit 3` 退出码回得来、`printf … > file` 文件内容正确，`printf 'OUT'; printf 'ERR' >&2` 的工具结果却是空；判据文件里逐字保留了这段报障原话。 [证据: file packages/core/test/agent/shell-output.test.ts:7]
- 同日：我在本机复现同一形态（`echo hi` / `git log` / `printf` 全空，而 `exit 3` 码对、重定向写盘对、后台任务也空）。 [证据缺失: 修复前的探针产物落在 gitignore 的 .daluo/ 与会话日志里，未入库；同形态已由 3 条判据固化]
- 同日：定位到 spawn 选项——Windows 的 `detached: true` 走 `DETACHED_PROCESS`，控制台程序拿不到可用 std 句柄；而 win32 收树本来靠 `taskkill /T`，`detached` 一分收益都没有。 [证据: file packages/core/src/agent/process-group.ts:151]
- 同日：修复落到前台与后台两处 spawn（`detached: process.platform !== 'win32'`，win32 加 `windowsHide`）。 [证据: commit 78d5ab57]
- 同日：补 3 条判据，并做变异验证（改回 `detached: true` ⇒ 前两条真红）。 [证据: file packages/core/test/agent/shell-output.test.ts:38]
- 同日：真跑对照通过（修复前 `(无输出)` / `（没有输出，退出码 0）`，修复后 `bash-中文ok` / `ps-中文ok`），并写进 spec 演进节。 [证据: file spec/bash-background.md:127]
- 同日：桌面端重打 0.6.2，把修复打进安装包。 [证据: commit 81690033]

## Root cause

**共因：把 POSIX 的进程组语义当成跨平台前提。**

`detached: true` 在 POSIX 上买的是「自成进程组 ⇒ 超时/中断时能按组收」，而 Windows 上 Node 用它实现
`DETACHED_PROCESS`：子进程没有可继承的 console，**控制台子系统程序**（powershell.exe、WSL 的 bash.exe）
起自己的 console 时 std 句柄与父进程给的管道脱钩 ⇒ 父进程的 `stdio: ['ignore','pipe','pipe']` 一个字节都收不到。
退出码走的是 `WaitForSingleObject` + `ExitCode`，与句柄无关，所以「码对、输出空」这个组合恰好成立。

为什么此前没被抓到：

1. **产品主路径没有 Windows 的判据**：既有测试要么按 POSIX 写（`/bin/sh`），要么在 Git Bash 下跑（MSYS bash 不受影响），
   于是 `detached` 的副作用在开发环境里**不可见**。
2. **桌面端才暴露**：从 Explorer 启动时 PATH 先命中 `C:\Windows\system32`，`bash.exe` 被解析为 WSL bash
   （它就是控制台程序）；同一个仓库从 Git Bash 里跑 CLI 则一切正常——同一份代码、两种结果，正是「平台差异没进判据」的典型形态。
3. **收树机制与 detached 早已解耦**：`杀进程组` 在 win32 走 `taskkill /PID /T`（按父链），
   所以 `detached` 在 Windows 上**从来只是副作用**，没有一条收益能抵它。

## Guardrails added

- `packages/core/test/agent/shell-output.test.ts`（3 条）：成功路径有输出 / 非零退出时已产生的输出跟着 error 回来 /
  后台任务 `task.output` 有内容。成功路径的变异（改回 `detached: true`）**真红**，恢复即绿——判据不是「跑过」，
  是「能失败」。
- `process-group.ts:165` 与 `background.ts:148` 的 spawn 选项加注释，把「Windows 不许 detached」的**原因**写进代码
  （不是写「修复了 bug」，而是写清 `DETACHED_PROCESS` 与 std 句柄的关系、以及收树为什么不依赖它）。
- `spec/bash-background.md:127` 演进节：把这条平台约束记进 spec，避免下次「顺手加回 detached」。
- 本条复盘 `postmortem/0020` + `TODO.md` 的 `U-41` 条目（含残余两条：Windows 孤儿账本只能顺还连着的父链收；
  终端面板那条 spawn 仍 detached，因为它的 SIGINT/杀组语义依赖进程组）。
- 已存在的闸 `packages/core/test/scripts/postmortems.test.ts` 会自动核这篇复盘：六段齐全、编号连续、
  每条时间线恰一个可机验证据。

## Lessons

1. **「退出码对、输出空」是一个可定位的指纹**：它把范围一下缩到 std 句柄，而不是命令执行、权限、编码或沙箱。
   用户报障时给的三条对照（码回得来 / 重定向写得对 / 管道空）就是根因的钥匙——以后遇到「工具没输出」先要这三条。
2. **平台差异必须写成判据，不能写成注释**。这条洞能在开发机上完整存活，是因为开发机的运行形态（Git Bash / POSIX）
   恰好绕开了它；`detached` 这类「一个选项目标平台语义完全不同」的东西，只有判据能钉住。
3. **副作用要在目标平台上量一次收益**。`detached: true` 在 POSIX 有明确收益，在 Windows 只有副作用；
   按平台关掉它不需要「更聪明的抽象」，只需要一次真跑。
4. **产品层（桌面端）的启动环境是独立变量**：PATH 顺序变了，同一个 `bash.exe` 就成了另一个程序。
   桌面打包的冒烟应当从「用户的启动方式」起，而不是从开发者的 shell 起。
