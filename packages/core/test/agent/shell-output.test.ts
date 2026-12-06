import { describe, expect, it } from 'vitest'

import { backgroundRegistry, resetBackgroundRegistry } from '../../src/agent/background.ts'
import { 前台执行 } from '../../src/agent/process-group.ts'

/**
 * **命令的输出不许凭空消失**（`U-41`，2026-12-06 用户报障）。
 *
 * 报障原话（一份会话报告）：「bash / powershell 工具在当前机器上 stdout/stderr 恒为空，但命令确实在执行」
 * —— 证据链齐得可怕：`exit 3` 退出码回得来、`printf … > file` 文件内容正确，可 `printf 'OUT'; printf 'ERR' >&2`
 * 的工具结果就是空。模型于是只能靠读文件、猜退出码干活。
 *
 * 根因不在 shell、也不在解码：`spawn(..., { detached: true })` 在 Windows 走 `DETACHED_PROCESS`，
 * **控制台程序**（`powershell.exe`、WSL 的 `C:\Windows\System32\bash.exe`）在这种进程里拿不到可用的
 * std 句柄 ⇒ 管道上永远收不到字节。原生 `node.exe` 与 Git 的 MSYS bash 不受影响，所以
 * 「从 Git Bash 里跑 CLI」看着正常，而**从 Explorer 起的桌面端** PATH 先撞上 `C:\Windows\system32`
 * ⇒ 两条 shell 工具同时变瞎。收树的真正依据是 `taskkill /T`（win32 分支），detached 一分钱没帮上。
 *
 * 判据只用「一定会打印的命令」：Windows 用 `powershell.exe`（每台 Windows 都有），POSIX 用 `/bin/sh`。
 */
const win = process.platform === 'win32'

/** 「打印这枚标记」这条命令在各平台上的写法（测试里不再分叉）。 */
const 打印 = (标记: string): { file: string; args: string[] } =>
  win
    ? { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', `Write-Output ${标记}`] }
    : { file: '/bin/sh', args: ['-c', `printf ${标记}`] }

/** 打印之后再以非零退出（验「失败路径也得把已经产生的输出带回来」）。 */
const 打印后失败 = (标记: string): { file: string; args: string[] } =>
  win
    ? { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', `Write-Output ${标记}; exit 3`] }
    : { file: '/bin/sh', args: ['-c', `printf ${标记}; exit 3`] }

const 跑 = (目标: { file: string; args: string[] }) =>
  前台执行(目标.file, 目标.args, { timeoutMs: 30_000, maxBuffer: 1 << 20, env: process.env })

describe('[U-41] 前台命令：输出必须回得来（Windows 上也不许空）', () => {
  it('★ 成功路径：stdout 里有命令真的打印的内容', async () => {
    const r = await 跑(打印('probe-ok'))
    expect(r.stdout).toContain('probe-ok')
  }, 40_000)

  it('★ 失败路径：非零退出时，已经产生的输出跟着 error 一起回来（不许只剩一句 Command failed）', async () => {
    // eslint 无关：这里就是要拿**抛出来的形状**（与 `execFile` 对齐的 code/stdout），不是拿结果对象
    const 错误 = (await 跑(打印后失败('before-fail')).then(
      () => null,
      (e: unknown) => e,
    )) as { code?: number; stdout?: string } | null
    expect(错误, '非零退出必须 reject').not.toBeNull()
    expect(错误?.code, '退出码要如实回').toBe(3)
    expect(错误?.stdout ?? '', '已经打印出来的那部分不许丢').toContain('before-fail')
  }, 40_000)
})

describe('[U-41] 后台任务：输出必须回得来', () => {
  /**
   * 后台 registry 统一按 `<前缀…> -c <command>` 起进程（前缀给沙箱包装用），所以这里只换壳、
   * 命令仍是 POSIX 那句：Windows 用 PATH 里的 `bash.exe`（Git for Windows / WSL 都有），POSIX 用 `/bin/sh`。
   * **PATH 落到 WSL 的 bash 时，这条在修复前必红** —— 本机就是这么露出来的。
   */
  it('★ 起一个会打印的后台任务，task.output 里能看到它打印的东西', async () => {
    resetBackgroundRegistry()
    const reg = backgroundRegistry()
    const { taskId } = reg.spawn('printf bg-ok', { launch: { command: win ? 'bash.exe' : '/bin/sh', args: [] } })
    const 截止 = Date.now() + 30_000
    while (reg.get(taskId)?.status === 'running' && Date.now() < 截止) {
      await new Promise((r) => setTimeout(r, 20))
    }
    const task = reg.get(taskId)
    expect(task?.status, `任务没收尾：${JSON.stringify(task)}`).toBe('completed')
    expect(task?.output).toContain('bg-ok')
    resetBackgroundRegistry()
  }, 60_000)
})
