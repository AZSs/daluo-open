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

  it('stop 运行中任务 → status=stopped（不等自然退出）', async () => {
    const reg = backgroundRegistry()
    const { taskId } = reg.spawn('sleep 10')
    const { stopped } = reg.stop(taskId)
    expect(stopped).toBe(true)
    expect(reg.get(taskId)!.status).toBe('stopped')
    await waitFor(() => !reg.list().some((t) => t.taskId === taskId && t.status === 'running'))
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
      const { taskId } = reg.spawn(`sleep 0.4 && touch ${marker}`)
      await new Promise((r) => setTimeout(r, 100)) // 等孙进程 sleep 出生
      expect(reg.stop(taskId).stopped).toBe(true)
      await new Promise((r) => setTimeout(r, 700)) // > sleep 0.4——若孙进程残留，touch 会执行
      expect(existsSync(marker)).toBe(false) // 孙进程被杀，未执行 touch
    } finally {
      await rm(dir, { recursive: true, force: true })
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
