import { execFileSync, spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'

import { bashTool } from '../../src/agent/tools/index.ts'
import { 子孙pid快照, 杀pid, 杀进程组 } from '../../src/agent/process-group.ts'

/**
 * 前台命令的**进程组 + 进程树**纪律（`G2-46`，spec/bash-background.md 演进节）。
 *
 * 实测背景（本片开工前的探针）：`bash -c 'sleep 25 & sleep 25'` 以 400ms 超时跑 —— 工具如实报
 * 「killed (timeout)」，但**两个 `sleep 25` 都活着、PPID=1**。**只杀进程组也不够**：zsh 的 job control
 * 会把 `&` 那件放进**另一个进程组**（实测 shell 在 pgid A、后台作业在 pgid B）⇒ 必须在超时的那一刻
 * 先做**子孙快照**（那层 shell 一死，孙进程就 re-parent 到 init、PPID 链断掉）。
 *
 * 判据是**外部可观测**的：跑完 / 杀完，`ps` 里还有没有那件。
 */

/** 用不会撞上别的进程的独特时长当标记（`sleep 1234567`）。 */
const 标记秒 = '1234567'

/** 现在还有几个带这个标记的进程在跑。 */
function 残留数(): number {
  let 出 = ''
  try {
    出 = execFileSync('ps', ['-Ao', 'pid=,command='], { encoding: 'utf8' })
  } catch {
    return 0
  }
  return 出.split('\n').filter((l) => l.includes(`sleep ${标记秒}`)).length
}

function 清残留(): void {
  try {
    execFileSync('pkill', ['-f', `sleep ${标记秒}`])
  } catch {
    /* 本来就没有 */
  }
}

const posix = it.skipIf(process.platform === 'win32')

describe('前台命令的进程树纪律（G2-46）', () => {
  posix('★ 超时 ⇒ **不留孤儿**（命令自己 `&` 起的孙子也收掉）', async () => {
    清残留()
    expect(残留数(), '起跑前该是干净的').toBe(0)
    const 结果 = await bashTool.run(
      { command: `sleep ${标记秒} & echo 起了; sleep ${标记秒}`, timeoutMs: 500 },
      new AbortController().signal,
    )
    // 工具语义不变：仍是「killed (timeout)」的 error（不是另一种错）
    expect(JSON.stringify(结果)).toContain('killed (timeout)')
    // 宽限期（250ms）+ 调度余量
    await new Promise((r) => setTimeout(r, 600))
    expect(残留数(), '超时之后 `ps` 里不该还有那件').toBe(0)
  }, 20_000)

  posix('★ 外部中断（abort）⇒ 同样不留孤儿', async () => {
    清残留()
    const ctrl = new AbortController()
    const 跑着 = bashTool.run({ command: `sleep ${标记秒} & sleep ${标记秒}`, timeoutMs: 60_000 }, ctrl.signal)
    await new Promise((r) => setTimeout(r, 300))
    expect(残留数(), '中断前确实起起来了').toBeGreaterThan(0)
    ctrl.abort()
    await 跑着.catch(() => undefined)
    await new Promise((r) => setTimeout(r, 600))
    expect(残留数(), '中断之后不该有残留').toBe(0)
  }, 20_000)

  posix('★ 正常退出**不碰**故意后台化的进程（用户自己重定向 = 有意为之）', async () => {
    清残留()
    // 为什么必须带重定向：不重定向时孙进程继承着我们的 stdout/stderr 管道，`execFile` 会**等它们关闭**
    // ⇒ 前台调用被吊住（实测：10s 超时才回来的那条）。重定向是「我要它长期活着」的正常写法，
    // 也是本判据要保护的形态。（不重定向那一路归 `G2-18`「超时自动转后台」，本片不动它。）
    const 结果 = await bashTool.run(
      { command: `sleep ${标记秒} > /dev/null 2>&1 & echo 起了`, timeoutMs: 10_000 },
      new AbortController().signal,
    )
    expect(JSON.stringify(结果)).toContain('起了')
    await new Promise((r) => setTimeout(r, 300))
    expect(残留数(), '命令自己留着的那件必须还在（杀了就是毁人家的工作）').toBeGreaterThan(0)
    清残留()
    await new Promise((r) => setTimeout(r, 200))
    expect(残留数()).toBe(0)
  }, 20_000)

  posix('★ 忽略 SIGTERM 的孙子也收得掉（SIGKILL 兜底那一段真的在）', async () => {
    清残留()
    // 子进程把 SIGTERM 挂空 ⇒ 只发 TERM 的话它会活下来（判据因此能分辨「有没有 KILL 兜底」）
    const 结果 = await bashTool.run(
      { command: `sh -c 'trap "" TERM; sleep ${标记秒}' & echo 起了; sleep ${标记秒}`, timeoutMs: 500 },
      new AbortController().signal,
    )
    expect(JSON.stringify(结果)).toContain('killed (timeout)')
    await new Promise((r) => setTimeout(r, 900)) // 宽限 250ms + SIGKILL 余量
    expect(残留数(), '无视 SIGTERM 的那件必须被 SIGKILL 收掉').toBe(0)
    清残留()
  }, 20_000)

  posix('子孙pid快照：能手到孙进程（那是 job-control 另开进程组的那些）', async () => {
    清残留()
    const 子 = spawn('/bin/zsh', ['-c', `sleep ${标记秒} & sleep ${标记秒}`], { detached: true, stdio: 'ignore' })
    try {
      await new Promise((r) => setTimeout(r, 300))
      expect(残留数()).toBeGreaterThan(0)
      const 子孙s = 子孙pid快照(子.pid!)
      expect(子孙s.length, '至少有后台那件与前台那件').toBeGreaterThan(0)
      杀进程组(子.pid!)
      for (const p of 子孙s) 杀pid(p)
      await new Promise((r) => setTimeout(r, 400))
      expect(残留数()).toBe(0)
    } finally {
      try { 杀进程组(子.pid!) } catch { /* 已退 */ }
      清残留()
    }
  }, 20_000)
})
