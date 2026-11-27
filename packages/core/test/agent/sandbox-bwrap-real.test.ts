import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

import { hasActiveSandbox, sandboxAvailability, sandboxLaunch } from '../../src/agent/tools/sandbox.ts'

/**
 * **Linux bwrap 真跑**（spec/sandbox.md「排低」/ 审计 B5：`buildBwrapProfileArgs` 此前只有纯函数单测）。
 *
 * 本用例只做一件事：把 daluo 生成的 bwrap 参数**真交给内核跑**，验三条沙箱语义——
 * ① 沙箱内能正常执行命令；② workspace 内可写、**workspace 外不可写**；
 * ③ **出网默认放行**，`allowNetwork:false` 才隔离（`--unshare-net`）。
 * 纯函数单测只能证明「参数长这样」，证明不了「内核真按它约束」——本用例补的就是这一截。
 *
 * **执行环境**：非 Linux 平台自动跳过（本机 Windows → skip）；Linux 上还要求**探针通过**
 * （`hasActiveSandbox()`：容器/CI 里 userns 被禁时 bwrap 起不来 → 跳过**并打印原因**，
 * 让 CI 日志能区分「真跑了」和「因无后端跳过」——这正是沙箱探针化的意义）。
 *
 * **诚实标注**：本用例的首次真跑在 CI ubuntu（本机无 Linux 环境：docker daemon 未启、
 * WSL service 不可用）。首绿之后应回填「跑到了没有」的结论——若 CI runner 也禁 userns，
 * 用例会 skip 而非红，届时需要另找允许 userns 的 runner（TODO 已记）。
 */
const execFileAsync = promisify(execFile)

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
})

/** 沙箱里跑一段 bash（用与生产同一条装配：sandboxLaunch 的 command/args）。 */
async function runConfined(
  workspace: string,
  script: string,
  opts: { allowNetwork?: boolean } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const launch = await sandboxLaunch(workspace, opts)
  expect(launch.kind, '探针通过时 kind 必须是真后端').toBe('bwrap')
  return runRaw(launch.command, [...launch.args, '-c', script])
}

/** 跑一段命令并**同时拿 stdout/stderr/退出码**（判「连不出去」必须看 stderr，见网络项）。 */
async function runRaw(command: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, { timeout: 20_000 })
    return { code: 0, stdout, stderr }
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string }
    return { code: typeof e.code === 'number' ? e.code : 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }
  }
}

/** 「连得出去吗」——用 bash 的 /dev/tcp（无外部依赖）。 */
const CONNECT_SCRIPT = 'exec 3<>/dev/tcp/github.com/443'

describe.skipIf(process.platform !== 'linux')('Linux bwrap 真跑（内核级约束，非纯函数）', () => {
  it('★ 真跑：沙箱内可执行 + workspace 可写 + workspace 外写不进去 + 出网默认放行/可关', async () => {
    const availability = sandboxAvailability()
    if (!hasActiveSandbox()) {
      // 不是「悄悄绿」：把原因打进日志，CI 上一眼能看出是「没跑到」而不是「跑过了」
      console.warn(`[sandbox-bwrap-real] 跳过真跑：探针未通过 —— ${availability.detail}`)
      return
    }

    const workspace = await mkdtemp(join(tmpdir(), 'daluo-bwrap-ws-'))
    dirs.push(workspace)
    const outside = join(tmpdir(), `daluo-bwrap-outside-${Date.now()}.txt`)
    const inside = join(workspace, 'inside.txt')

    // ① 能执行
    const basic = await runConfined(workspace, 'echo SANDBOX_OK')
    expect(basic.code).toBe(0)
    expect(basic.stdout).toContain('SANDBOX_OK')

    // ②-a workspace 内可写（bind 进去的是可写挂载）
    const w = await runConfined(workspace, `echo IN > ${inside}`)
    expect(w.code).toBe(0)
    expect(await readFile(inside, 'utf8')).toContain('IN')

    // ②-b workspace 外不可写（白名单挂载：未挂载处根本不在沙箱里）
    await runConfined(workspace, `echo OUT > ${outside}`)
    const outsideExists = await readFile(outside, 'utf8').then(() => true).catch(() => false)
    expect(outsideExists, 'workspace 外的写入必须失败（文件不该存在）').toBe(false)

    // ③ 出网：默认放行；`allowNetwork:false` 才隔离（--unshare-net：新 netns 只有 lo，连不出去）
    //
    // **自带阳性对照**：先在沙箱外跑同一条命令。首版用「stdout 里有没有 /dev/tcp」判「shell 是否支持」，
    // 结果两种情形（不支持 / 被禁网）都走向「跳过」，**网络项从来没被断言过**——CI 日志里的
    // 「该 bash 不支持 /dev/tcp」就是它（这正是本仓反对的「空转绿」）。现在改成：
    // 沙箱外必须连得上（证明命令有效、网络确实通），沙箱内必须连不上（证明 --unshare-net 生效）。
    const control = await runRaw('/bin/bash', ['-c', CONNECT_SCRIPT])
    if (control.code !== 0) {
      console.warn(
        `[sandbox-bwrap-real] 阳性对照未连上 → 网络项未验证（stderr：${control.stderr.trim().split('\n').slice(-1)[0] ?? ''}）`,
      )
    } else {
      // 默认档：放行 ⇒ 连得上
      const confined = await runConfined(workspace, CONNECT_SCRIPT)
      expect(confined.code, `默认档沙箱内应当连得出去（stderr：${confined.stderr.trim().split('\n').slice(-1)[0] ?? ''}）`).toBe(0)
      // 显式关闭：`--unshare-net` ⇒ 连不出去
      const closed = await runConfined(workspace, CONNECT_SCRIPT, { allowNetwork: false })
      expect(closed.code, `allowNetwork:false 时必须连不出去（stderr：${closed.stderr.trim().split('\n').slice(-1)[0] ?? ''}）`).not.toBe(0)
    }

    await writeFile(join(workspace, 'marker.txt'), 'x', 'utf8') // 保留工作区供失败时排查
  }, 60_000)
})
