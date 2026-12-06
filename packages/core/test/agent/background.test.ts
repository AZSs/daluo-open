import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { backgroundRegistry, resetBackgroundRegistry, BACKGROUND_MAX_BUFFER_CHARS } from '../../src/agent/background.ts'
import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

// 下面几条要「真 spawn 一个 POSIX 壳、收得到 stdout」——机器条件不满足时如实跳过（理由见 helper 文件头）。
const 有壳 = 有可用POSIX壳()

/** 后台任务 registry（spec/bash-background.md）：真进程 spawn + 输出收集 + stop；进程内运行态豁免。 */

beforeEach(() => resetBackgroundRegistry())
afterEach(() => resetBackgroundRegistry())

async function waitFor(pred: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor 超时')
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe('BackgroundRegistry（进程内运行态）', () => {
  it.skipIf(!有壳)('spawn 返回 taskId；任务完成后 status=completed + exitCode + 全量输出', async () => {
    const reg = backgroundRegistry()
    const { taskId } = reg.spawn('echo hello')
    await waitFor(() => reg.get(taskId)?.status === 'completed')
    const task = reg.get(taskId)!
    expect(task.status).toBe('completed')
    expect(task.exitCode).toBe(0)
    expect(task.output).toContain('hello')
  })

  it.skipIf(!有壳)('运行中查询 → running；完成后 → 累积全量输出 + exit code', async () => {
    const reg = backgroundRegistry()
    const { taskId } = reg.spawn('echo start && sleep 0.3 && echo done')
    expect(reg.get(taskId)!.status).toBe('running') // spawn 后立即 running
    await waitFor(() => reg.get(taskId)?.status === 'completed')
    const task = reg.get(taskId)!
    expect(task.output).toContain('start')
    expect(task.output).toContain('done')
    expect(task.exitCode).toBe(0)
  })

  it('stop 运行中任务 → 进程真退出后 status=stopped（issue #57：不再「先置 stopped」）', async () => {
    const reg = backgroundRegistry()
    const { taskId } = reg.spawn('sleep 10')
    const { stopped } = reg.stop(taskId)
    expect(stopped).toBe(true)
    await waitFor(() => reg.get(taskId)?.status === 'stopped')
    expect(reg.list().some((t) => t.taskId === taskId && t.status === 'running')).toBe(false)
  })

  it.skipIf(!有壳)('★ 忽略 SIGTERM 的进程：宽限后被 SIGKILL 收掉；宽限期内不谎报 stopped（issue #57）', async () => {
    const reg = backgroundRegistry()
    // 父 shell 忽略 TERM 并在循环里续命（子 `sleep` 被 TERM 杀掉不影响循环）⇒ 只有 KILL 能收掉它。
    // **等 trap 装好再 stop**：spawn 返回时 shell 可能还没跑第一行，此时 TERM 会按默认处置直接杀掉它。
    const { taskId } = reg.spawn('trap "" TERM; echo ready; while true; do sleep 0.05; done')
    await waitFor(() => reg.get(taskId)!.output.includes('ready'))
    const 开始 = Date.now()
    expect(reg.stop(taskId).stopped).toBe(true)
    await new Promise((r) => setTimeout(r, 50))
    expect(reg.get(taskId)!.status, '宽限期内进程还活着 ⇒ 不许说已停').toBe('running')
    await waitFor(() => reg.get(taskId)?.status === 'stopped', 5_000)
    expect(Date.now() - 开始, 'TERM 被忽略 ⇒ 只能靠宽限后的 KILL').toBeGreaterThanOrEqual(200)
  })

  it.skipIf(!有壳)('非零 exit → status=error + exitCode', async () => {
    const reg = backgroundRegistry()
    const { taskId } = reg.spawn('exit 3')
    await waitFor(() => reg.get(taskId)?.status === 'error')
    expect(reg.get(taskId)!.exitCode).toBe(3)
  })

  it('不存在 taskId → undefined；stop 不存在 → stopped:false', () => {
    const reg = backgroundRegistry()
    expect(reg.get('task-999')).toBeUndefined()
    expect(reg.stop('task-999').stopped).toBe(false)
  })

  it('taskId 进程级递增唯一（task-1/task-2/…）', () => {
    const reg = backgroundRegistry()
    expect(reg.spawn('echo a').taskId).toBe('task-1')
    expect(reg.spawn('echo b').taskId).toBe('task-2')
  })

  it('stop 杀整个进程组——孙进程不残留（sleep 不继续执行）', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { existsSync } = await import('node:fs')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-bg-gc-'))
    const marker = join(dir, 'done')
    try {
      const reg = backgroundRegistry()
      /**
       * **命令里不许拼宿主绝对路径**（决策 104 的真凶就在这一行）：Windows 上 `C:\Users\…\done` 进了
       * POSIX 壳，反斜杠被转义吃掉、冒号被 MSYS 换成全角 `：`，文件就落到子进程 cwd（= 工作区根），
       * 名字长成 `C：Usersadmin…done`，还会被回合卡算成「这一轮新建的文件」。
       * 传 `cwd` + 相对名，两边都干净：壳只看到 `done`，判据仍用 Node 侧的 `marker`。
       */
      /**
       * **窗口必须比宽限期长得多**（决策 104 顺带修好的假绿）：Windows 上 `taskkill /T` 不带 `/F` 对控制台程序
       * 是**空转**（实测退出码 128「can only be terminated forcefully」），真正的收掉发生在
       * `进程组宽限毫秒`（250ms）之后的 `/F`。原来只 `sleep 0.4` + 等 700ms：TERM 空转的 150ms 里孙进程
       * 完全跑得完，机器一忙就翻红。现在给它 1.2 秒、等 1.5 秒 —— 「若杀不进子树，touch 一定已经执行」。
       */
      const { taskId } = reg.spawn('sleep 1.2 && touch done', { cwd: dir })
      await new Promise((r) => setTimeout(r, 100)) // 等孙进程 sleep 出生
      expect(reg.stop(taskId).stopped).toBe(true)
      await new Promise((r) => setTimeout(r, 1500)) // > sleep 1.2——若孙进程残留，touch 会执行
      expect(existsSync(marker)).toBe(false) // 孙进程被杀，未执行 touch
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it.skipIf(!有壳)('产出 >256KB → truncated=true + 滑动窗口保留最新（不冻结在首次溢出）', async () => {
    const reg = backgroundRegistry()
    // 产出 0..99999 递增数字（约 488KB > 256KB）
    const { taskId } = reg.spawn('node -e "for(let i=0;i<100000;i++)console.log(i)"')
    await waitFor(() => reg.get(taskId)?.status === 'completed', 15000)
    const task = reg.get(taskId)!
    expect(task.truncated).toBe(true)
    expect(task.output.length).toBeLessThanOrEqual(BACKGROUND_MAX_BUFFER_CHARS)
    // 滑动窗口保留最新：尾部含最后数字 99999；冻结（保留前 256KB）则不含 99999
    expect(task.output).toContain('99999')
  })
})

/**
 * **收尾终止进程内后台任务**（GitHub issue #48，spec/bash-background.md 决策 8）。
 *
 * 判据钉的是「杀掉 + 读数如实 + 幂等」；「进程不再被句柄吊住」是**事件循环的性质**，
 * 进程内断言不了（本进程本来就活着）⇒ 那条判据在 CLI 端到端（`background-exit-e2e.test.ts`，量墙钟）。
 */
describe('shutdown（收尾：终止进程内后台任务）', () => {
  /** 这个 pid 还活着吗（signal 0 只探测）。 */
  const 活着 = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  it('没有任务 ⇒ pending=0 / stopped=0；重复调用同样（幂等、不抛）', () => {
    const reg = backgroundRegistry()
    expect(reg.shutdown()).toEqual({ pending: 0, stopped: 0 })
    expect(reg.shutdown()).toEqual({ pending: 0, stopped: 0 })
  })

  it.skipIf(!有壳)('★ 终止运行中任务：读数如实、状态改 stopped、进程真的没了、二次调用幂等', async () => {
    const { mkdtemp, readFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-bg-shutdown-'))
    const pidFile = join(dir, 'bg.pid')
    try {
      const reg = backgroundRegistry()
      // `$$` = 那层 shell 自己的 pid（后台任务组长）——判据据此确认「进程真的死了」，
      // 而不是只看 registry 的状态字段（那可能只是在账上改了个字）。
      const { taskId } = reg.spawn(`echo $$ > '${pidFile}'; exec sleep 30`)
      let pid = 0
      await waitFor(() => {
        try {
          pid = Number(readFileSync(pidFile, 'utf8').trim())
        } catch {
          pid = 0
        }
        return pid > 0
      })
      expect(reg.get(taskId)!.status).toBe('running')

      expect(reg.shutdown(), '运行中 1 个：pending 与 stopped 都要数到').toEqual({ pending: 1, stopped: 1 })
      // issue #57：shutdown 只是**请求**停止；状态等进程真退出（宽限后可 KILL）再落 stopped，不许先改字。
      await waitFor(() => reg.get(taskId)?.status === 'stopped', 5000)
      await waitFor(() => !活着(pid), 5000)
      expect(活着(pid), '后台进程必须真被终止（不是只改状态）').toBe(false)
      expect(reg.shutdown(), '已经收过一遍 ⇒ 幂等').toEqual({ pending: 0, stopped: 0 })
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it.skipIf(!有壳)('已结束的任务不动：completed 不被改写、不进 pending', async () => {
    const reg = backgroundRegistry()
    const { taskId } = reg.spawn('echo done')
    await waitFor(() => reg.get(taskId)?.status === 'completed')
    expect(reg.shutdown()).toEqual({ pending: 0, stopped: 0 })
    expect(reg.get(taskId)!.status).toBe('completed')
    expect(reg.get(taskId)!.exitCode).toBe(0)
  })
})
