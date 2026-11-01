import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

import { backgroundRegistry, resetBackgroundRegistry } from '../../src/agent/background.ts'
import { bashTool } from '../../src/agent/tools/index.ts'

/**
 * **超时转后台**（`G2-18`，spec/bash-background.md 演进节）。
 *
 * 判据钉的是那条承诺：**跑得比 timeout 长的命令不再等于丢掉这次运行** ——
 * 进程还活着、输出继续被收、模型拿到 taskId；随后 `task_list` 能查到它真跑完的那份输出。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-t2b-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  resetBackgroundRegistry()
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 提示 = (结果: { kind: string; output?: unknown }): string => String(结果.kind === 'success' ? 结果.output : JSON.stringify(结果))

describe('超时转后台（G2-18）', () => {
  it.skipIf(!有可用POSIX壳()) ('★ 超时 ⇒ **不杀**：交后台、回 taskId，随后查得到它真跑完的输出', async () => {
    const cwd = await tempDir()
    const 结果 = await bashTool.run(
      { command: 'echo 先吐一句; sleep 0.6; echo 最后一句', timeoutMs: 250, cwd },
      new AbortController().signal,
    )
    const 正文 = 提示(结果)
    expect(结果.kind, '不是 error —— 这次运行没丢').toBe('success')
    expect(正文).toContain('转后台')
    expect(正文).toMatch(/task-\d+/)
    const taskId = /task-\d+/.exec(正文)![0]
    expect(正文, '超时前已收到的输出要带回来').toContain('先吐一句')

    // 进程还活着（不是被收掉的孤儿，是**我们接管的任务**）
    expect(backgroundRegistry().get(taskId)?.status).toBe('running')
    // 等它自然跑完 ⇒ 输出由后台继续收齐（这一条才证明「不死进程」）
    let 状态 = 'running'
    for (let i = 0; i < 80; i += 1) {
      await new Promise((r) => setTimeout(r, 50))
      状态 = backgroundRegistry().get(taskId)?.status ?? '缺'
      if (状态 !== 'running') break
    }
    expect(状态).toBe('completed')
    expect(backgroundRegistry().get(taskId)?.output, '后台接着收到了最后那句').toContain('最后一句')
  }, 20_000)

  it('★ 转后台之后 `task_stop` 能停掉它（接管的不只是输出，进程所有权也接了）', async () => {
    const cwd = await tempDir()
    const 结果 = await bashTool.run({ command: 'sleep 30; echo 不该出现', timeoutMs: 200, cwd }, new AbortController().signal)
    const taskId = /task-\d+/.exec(提示(结果))![0]
    expect(backgroundRegistry().stop(taskId)).toEqual({ stopped: true })
    await new Promise((r) => setTimeout(r, 300))
    expect(backgroundRegistry().get(taskId)?.status).toBe('stopped')
    // 进程组真被收了（30s 的 sleep 不该还在）
    expect(backgroundRegistry().get(taskId)?.output ?? '').not.toContain('不该出现')
  }, 20_000)

  // 这条走「收树」路径（没有 cwd 时 taskkill 整棵进程树）；WSL 的 bash 起进程再收树在 Windows
  // 上会挂满 20s（2026-11-01 在 pre-commit 里实测），是机器条件不是被测语义 ⇒ 与上面同门跳过。
  it.skipIf(!有可用POSIX壳())('★ 没有 cwd（无归属）⇒ 退回「收树 + killed (timeout)」（现状保留）', async () => {
    const 结果 = await bashTool.run({ command: 'sleep 30', timeoutMs: 200 }, new AbortController().signal)
    expect(结果.kind).toBe('error')
    expect(JSON.stringify(结果)).toContain('killed (timeout)')
    expect(backgroundRegistry().list(), '没归属 ⇒ 不该进后台表').toEqual([])
  }, 20_000)
})
