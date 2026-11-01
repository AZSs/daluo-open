# 0003 — Windows 上「唯一闸」是哑的：全量测试与结构闸长期只按 POSIX 成立

> 冻结于 2026-11-01。发现于一次「看下项目」的实话盘点：用户问「这个项目可用吗」，我按纪律不靠记忆，
> 在本机（Windows 11 + Node 24）真跑了一遍全量 —— 33 个文件 / 81 条红，并且前置闸 `typecheck` 本身起不来。

## Executive summary

在 Windows 开发机上，`npm run check`（本仓唯一的自动闸，CI 已于 2026-09-21 撤除）**跑不起来**：
`scripts/typecheck.ts` 用 `spawn('npx')`，Windows 只有 `npx.cmd`，Node 20+ 无 shell 拒绝 `.cmd` ⇒ ENOENT。
即便绕过它，全量 vitest 有 81 条红，其中至少 4 条是**产品缺陷**而不是测试断言问题：
JSONL 写失败回滚在 Windows 上被静默吞掉（残留半行）、external hook 硬编码 `/bin/sh`（Windows 上永远 spawn 失败）、
`listWorktrees` 用正斜杠前缀比较导致 `daluo ls` 说「还没有 worktree」、`terminal/session` 的 ConPTY 在无控制台时崩。
另有 4 道结构闸（architecture / structured-contracts / source-budget / api-surface）在 Windows 上
**要么报 200 条假红、要么从未真正执行过**。

## Impact

- 影响面：只在 Windows 上；macOS/Linux 的既有行为不变（本次所有修复都按「POSIX 分支逐字不变」审查）。
- 严重度：**高**（对 Windows 用户 = 产品边角不可用；对维护者 = 唯一的闸失去意义，红灯被当成环境噪音）。
- 用户可见症状：`daluo ls` 看不到刚创建的 worktree；`.daluo/hooks` 配置完全不生效；JSONL 写失败后残留半行，
  下次读日志可能把半行当 torn tail 隔离；`@daluo/cli` 0.1.4 在 Windows 上「装得上、核心能跑、边角不可用」。
- 未波及：事件契约、fold、调度器、工具主路径、LLM transport —— 81 条红里没有一条落在这些主路径上。

## Timeline

- 2026-11-01 17:5x：用户问「平心而论，你觉得这个项目可用吗」。按「断言先取源」，先实装 0.1.4 并实跑：安装通过、`daluo doctor` / `daluo tools` 有真实输出，但 `daluo --version` 报未知命令（exit 42）。 `[证据缺失: 安装探针目录 .scratch/_install-probe 为本地临时产物，已清理未入库]`
- 17:5x：`node scripts/typecheck.ts` → `daluo typecheck: 起不来 tsc —— spawn npx ENOENT`，exit 1。探针：`spawnSync('npx')` → ENOENT、`spawnSync('npx.cmd')` → EINVAL，而 PowerShell 里 `npx` 正常。 `[证据: file scripts/typecheck.ts:42]`
- 18:0x：`npx vitest run` 首轮 exit 1，145 条红；结尾 `Channel closed`（node-pty 的 ConPTY 助手在无控制台环境 `AttachConsole failed`，worker 死掉、拿不到汇总）。改逐文件单跑：33 个文件全部复现，81 条。 `[证据缺失: 首轮日志 .scratch/_full-test-2026-11-01.log 为本地临时产物、未入库]`
- 18:1x：`.gitattributes` 缺失 + `core.autocrlf=true` ⇒ 工作树全 CRLF，10+ 条文本断言与 `page.js` 快照红。 `[证据: file .gitattributes:1]`
- 18:3x–19:5x：分批修 —— B1 18 条、B2 12 条、B3 13 条、B4 12 条、B5 14 条、B6 6 条、B7 7 条、B8 若干；产品修复 4 处（见 Root cause），测试修复按「win32 才跳过 / 用产品同款函数生成期望 / fileURLToPath」三类。 `[证据: file scripts/blind-spot-registry.ts:115]`
- 20:1x：全量跑到 120–200 个文件就被 node-pty 崩溃打断；`packages/cli/test/tui-interactive-e2e.test.ts` 单跑 10 分钟无输出。按「无控制台就不跑 ConPTY」加平台门，并补上 13 个后加 describe 缺失的 skip 门。 `[证据: file packages/cli/test/tui-interactive-e2e.test.ts:82]`
- 20:3x：全量重跑（`.scratch/_full6.log`），结尾仍是 `Channel closed`；随后把 `terminal/session` 与 `terminal-tool` 的真 PTY 用例同样按控制台门跳过，并登记进 blind-spot 表。 `[证据: file scripts/blind-spot-registry.ts:121]`

## Root cause

**共因：CI 撤除后（2026-09-21，见 `spec/tech-stack.md:311-351`），「唯一闸 = 本地 pre-commit」，而闸本身、
测试与结构检查都只在 POSIX 上写过、只在 POSIX 上跑过。** 具体四类：

1. **启动器把平台当常量**：`scripts/typecheck.ts` 用 `npx`；`packages/core/src/hooks/external.ts` 硬编码
   `spawn('/bin/sh')`；`packages/cli` 的 lsp 假 server 依赖 shebang + exec 位。
2. **路径语义混用**：`new URL(...).pathname`（得 `/D:/…`）、`relative()` 的反斜杠当 POSIX 分隔符
   （architecture / structured-contracts / source-budget / blind-spot 四道闸全中）、字符串前缀比较
   （`target.startsWith('/')`、`here.startsWith(root + '/')`）。
3. **POSIX 假设渗进产品路径**：JSONL 回滚依赖「以 `'a'` 打开的句柄可 `ftruncate`」——Windows 上 EPERM，
   而代码 `catch {}` 吞掉回滚失败；WSL 的 `bash.exe` 被当成 Git Bash 用（不认 `C:\…`）。
4. **平台门不完整**：`tui-interactive-e2e` 只有第一个 describe 有 `skipIf(pty === null)`，后加 13 个没有 ⇒
   没有 node-pty 的机器上会 `Cannot read properties of null`；而 Windows 有 node-pty 但无控制台时会挂死。

## Guardrails added

- `scripts/typecheck.ts:42`：`process.execPath` + 仓内 tsc 绝对路径；入口缺失时给「先 npm install」的明确报错。
  **红过**：塞 `packages/core/src/__tc_probe.ts`（`const probe: number = 'x'`）→ exit 2 + `error TS2322`；删除后 exit 0。
- `.gitattributes`：`* text=auto eol=lf` + 二进制白名单；工作树一次性归一（1132 个文本文件，内容 diff 为空）。
- `packages/core/src/session/storage/rollback.ts:17` `truncateForRollback`：句柄 `ftruncate` 失败（Windows EPERM）
  退回按路径 `truncate`，两条都失败才放弃 —— 语义仍是「回滚失败不吞原始写错误」。
- `packages/core/src/hooks/external.ts:174` `hookShell()`：win32 走 PATH 的 `sh`，POSIX 恒 `/bin/sh`；
  `:184` 超时杀 `taskkill /T` 整棵进程树（POSIX 仍 `SIGKILL`）。
- `packages/core/src/workspace/worktree.ts:240`：`relative()` + `isAbsolute()` 判「在 `.daluo/worktrees/` 下」。
- 4 道结构闸统一 `relative(...).split(sep).join('/')`（`scripts/check-architecture.ts`、`check-structured-contracts.ts`、
  `check-source-budget.ts`、`packages/core/test/no-second-truth.test.ts`）。
- 测试平台门统一收在 `packages/core/test/helpers/posix-shell.ts`（`有可用POSIX壳`）与 `real-verify-env.ts`（`能跑真verify命令`），
  全部登记进 `scripts/blind-spot-registry.ts`（仓库的「新跳过门必须登记」闸在本次真报过 `unregistered-skip`）。

## Lessons

- **「唯一闸」必须至少在一个 Windows 上真跑过一次**。闸的价值不在它写得多严，而在它**执行得起来**；
  执行不起来的闸与没有闸同价，还会制造「绿灯幻觉」。
- **`catch {}` 是跨平台缺陷的温床**：jsonl 回滚的 catch 在 POSIX 上永远不进，Windows 上天天进 —— 没人看见。
  写静默兜底时必须问一句「这条兜底在另一个平台会天天触发吗」。
- **测试里的字面量路径是隐含的平台断言**：`'/home/user/work'`、`'/ws'`、`'file://' + dir`、`toContain('a\\nb')`
  都在断言 POSIX。正确写法是**用产品同一个函数生成期望**（`resolve` / `join` / `pathToFileURL` / `JSON.stringify`）。
- **跳过门也要有闸**：没有 `blind-spot-registry`，这 40 多条 `skipIf` 会变成「谁也不知道为什么跳过」的黑洞。
- **先取源再断言**：如果按记忆回答「项目可用」，这 81 条红和 4 个产品缺陷都不会在今天暴露。
