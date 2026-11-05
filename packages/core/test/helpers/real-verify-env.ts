/**
 * 「真跑验证命令」的机器条件探针（波间门 / 复现门 / policy 绕过三组用例共用）。
 *
 * 那三组用例的判据是「命令**真跑了**」：真 `AgentRunner` + 真 bash 工具 + 临时目录里的真标记文件，
 * 命令一律写成 `make -f <Makefile> verify-fixture`——`make` 必须落在**命令位**才命中形状表
 * （`packages/core/src/session/scheduler/steps/completion-guard.ts:58-64` 是词边界匹配）。
 *
 * 这带来两个**机器条件**（不是被测行为）：
 * - `make` 不在 PATH（Windows 默认没有）⇒ 命令 127，fixture 永远跑不起来；
 * - Windows 上 `bash.exe` 若是 WSL 的（`C:\Windows\system32\bash.exe`），它**不认** fixture 里的
 *   `C:\…` 绝对路径，shell 里也没有 `node` ⇒ 同样 127。产品口径是 PATH 里的 Git for Windows/MSYS
 *   bash（`packages/core/src/agent/tools/shell.ts:8-11`）。
 *
 * 条件不满足时如实**跳过**（跳过的原因写在这里，不把环境缺口伪造成红/绿）；macOS/Linux 恒跑。
 */
import { spawnSync } from 'node:child_process'

/** 本机能否真跑 `make -f … verify-fixture` 这类验证命令。 */
export function 能跑真verify命令(): boolean {
  if (process.platform !== 'win32') return true
  if (spawnSync('make', ['--version'], { stdio: 'ignore' }).status !== 0) return false
  // Git Bash 认得 Windows 绝对路径；WSL 的 bash 不认（`test -d 'C:\Windows'` 为假）。
  const 系统根 = process.env.SystemRoot ?? 'C:\\Windows'
  return spawnSync('bash.exe', ['-c', `test -d '${系统根}'`], { stdio: 'ignore' }).status === 0
}
